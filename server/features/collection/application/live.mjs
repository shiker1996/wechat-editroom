import { randomUUID, createHash } from 'node:crypto';
import { CollectionRunner, isSourceLocked } from './collection-runner.mjs';
import { canonicalCollectedUrl, filterCollectedItems } from '../domain/collection-quality.mjs';
import { createCollectorRuntime } from '../../../platform/collectors/runtime-registry.mjs';
import { ExtensionConfigurationService } from '../../../platform/extensions/configuration-service.mjs';
import { accountAwareTagPrompt, buildTaggingInput, normalizeTagResult } from '../../research/llm/tasks.mjs';
import { selectionPrompt } from '../../../platform/skills/skill-prompt.mjs';
import { getAccountContext } from '../../../platform/application/account-context-service.mjs';
import { editorialCategoryConfigFor } from '../../research/domain/editorial-categories.mjs';
import { parseModelJson } from '../../../platform/llm/model-json.mjs';

const hash = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const day = (ms = Date.now()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(ms));
const check = (ok, message = '参数无效', status = 400) => {
  if (!ok) throw Object.assign(new Error(message), { status });
};
const signature = (s) => hash([s.plugin_id, s.source_key, s.config]);
// 可直接轮询的 API/RSS 类来源。会话型（Reddit）和浏览器型来源需要按账户/预算单独分组，不在这里自动启用。
const POLLABLE_SOURCE_TYPES = new Set(['direct', 'rsshub', 'twitter', 'wechat', 'github', 'paper', 'x']);
const pollable = (s) => Boolean(s?.enabled && !s.dismissed && POLLABLE_SOURCE_TYPES.has(s.source_type));
const DEFAULT_INTERVAL_SEC = Object.freeze({ direct: 300, rsshub: 600, twitter: 1800, wechat: 1800, github: 3600, paper: 3600, x: 1800 });
const recommendedIntervalSec = (s) => DEFAULT_INTERVAL_SEC[s?.source_type] || 900;
const sourceGroupFor = (type) => (['direct', 'rsshub', 'twitter'].includes(type) ? 'rsshub' : type);
const defaults = { enabled: false, tagging: false, calls: 0, tokens: 0, provider: '' };
const POLL_INTERVAL_MS = 15000;
const MAX_CONCURRENT_POLLS = 2;
const LEASE_MS = 180000;
const POLL_TIMEOUT_MS = 330000;
const TAG_PROFILE_VERSION = 'live-tag-v2';
const cleanText = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().normalize('NFKC');
const sourceDomain = (s) => {
  const candidate = s.config?.url || s.config?.endpoint || s.config?.baseUrl || '';
  if (candidate) {
    try { return new URL(candidate).hostname.toLowerCase(); } catch {}
  }
  // 没有单条 URL 的路由/搜索类来源按插件归并，避免同时打满同一个上游服务。
  return s.plugin_id || s.source_key || String(s.id);
};

export class LiveCollection {
  constructor(store, config, models) {
    Object.assign(this, {
      store,
      config,
      models,
      db: store.db,
      sources: store.repositories.collectionSources,
      inflight: new Map(),
      timer: null,
      stopping: false,
      storageBlocked: false,
      tagBusy: false,
      budgetNotice: '',
    });
    this.backfillCanonical();
  }
  get(sql, ...a) { return this.db.prepare(sql).get(...a); }
  all(sql, ...a) { return this.db.prepare(sql).all(...a); }
  run(sql, ...a) { return this.db.prepare(sql).run(...a); }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const x = fn(); this.db.exec('COMMIT'); return x; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  backfillCanonical() {
    try {
      const rows = this.all("SELECT id,payload FROM collection_inbox WHERE canonical_url IS NULL OR canonical_url=''");
      for (const row of rows) {
        let p = {}; try { p = JSON.parse(row.payload); } catch {}
        const url = canonicalCollectedUrl(p.url || '') || '';
        this.run('UPDATE collection_inbox SET canonical_url=? WHERE id=?', url, row.id);
      }
      // 旧版数据没有 is_baseline / archived_at 时补一次可推导的无害默认值，不改变已读与归档。
      this.run('UPDATE collection_inbox SET is_baseline=1 WHERE is_baseline=0 AND seen>=revision AND revision=1 AND archived=0 AND EXISTS (SELECT 1 FROM collection_tag_jobs j WHERE j.item=collection_inbox.id AND j.rev=1 AND j.state=\'baseline\')');
      this.run('UPDATE collection_inbox SET archived_at=last_seen WHERE archived=1 AND archived_at IS NULL');
    } catch {}
  }
  settings() { return { ...defaults, ...JSON.parse(this.get('SELECT value FROM live_settings WHERE id=1')?.value || '{}') }; }
  save(value) { this.run('INSERT OR REPLACE INTO live_settings VALUES(1,?)', JSON.stringify(value)); }

  start() {
    if (this.timer) return;
    this.stopping = false;
    try {
      const now = Date.now();
      for (const row of this.all('SELECT source_id,next_due FROM collection_schedules WHERE interval_sec>0 AND next_due<=?', now)) {
        const offset = Number.parseInt(hash(['stagger', row.source_id]).slice(0, 8), 16) % 30000;
        this.run('UPDATE collection_schedules SET next_due=? WHERE source_id=? AND next_due<=?', now + offset, row.source_id, now);
      }
    } catch {}
    this.timer = setInterval(() => {
      this.poll().catch((e) => console.error('后台采集', 'poll', e?.code || e?.name || e?.message));
      if (this.tagBusy) return;
      this.tagBusy = true;
      this.tag()
        .catch((e) => console.error('后台采集', 'tag', e?.code || e?.name || e?.message))
        .finally(() => { this.tagBusy = false; });
    }, POLL_INTERVAL_MS);
    this.timer.unref();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.stopping = true;
    for (const task of this.inflight.values()) { try { task.controller.abort(); } catch {} }
  }
  storageWritable() {
    try { this.tx(() => {}); this.storageBlocked = false; return true; } catch { return false; }
  }

  async fetchSource(s, signal, options = {}) {
    const config = this.config, root = config.workspaceRoot;
    const service = new ExtensionConfigurationService({ root, repository: this.store.repositories.extensionSettings });
    const registry = await createCollectorRuntime({
      root, config,
      configurationResolver: (manifest) => service.resolve({ extensionType: 'collector', extensionId: manifest.id, manifest }),
    });
    const runner = new CollectionRunner({ registry: { get: (id) => registry.get(id) }, sourceRepository: { listEnabled: () => [s] } });
    const r = await runner.run({
      batchId: 'live-' + randomUUID(), sourceIds: [s.id], signal,
      limits: { maxItems: 100 },
      httpValidators: options.validators || null, liveInbox: true,
    });
    if (r.status !== 'ok') {
      const e = r.results[0]?.error;
      throw Object.assign(new Error(e?.message || '读取失败'), { code: e?.code, retryAfterMs: e?.retryAfterMs });
    }
    return { items: r.items, provenance: r.results[0]?.result?.provenance || {} };
  }

  async poll() {
    if (this.stopping) return;
    if (!this.settings().enabled) return;
    if (this.storageBlocked && !this.storageWritable()) return;
    if (this.inflight.size >= MAX_CONCURRENT_POLLS) return;
    const now = Date.now();
    const entries = this.all(
      'SELECT * FROM collection_schedules WHERE interval_sec>0 AND next_due<=? AND until_ms<=? ORDER BY next_due LIMIT 50',
      now, now,
    );
    const usedDomains = new Set([...this.inflight.values()].map((task) => task.domain));
    const launched = [];
    for (const entry of entries) {
      if (this.inflight.size >= MAX_CONCURRENT_POLLS) break;
      if (this.inflight.has(entry.source_id)) continue;
      const s = this.sources.get(entry.source_id);
      if (!s) { this.run('DELETE FROM collection_schedules WHERE source_id=?', entry.source_id); continue; }
      if (!pollable(s)) continue; // 来源停用或未开放的采集类型只跳过，保留周期配置。
      const sig = signature(s);
      if (entry.paused_reason && entry.paused_signature === sig) continue; // 失败时的配置签名一致才继续暂停；配置变化后允许重新尝试。
      if (isSourceLocked(s.source_key)) {
        this.run('UPDATE collection_schedules SET next_due=? WHERE source_id=? AND interval_sec>0 AND next_due<=?', now + 15000, entry.source_id, now);
        continue;
      }
      const domain = sourceDomain(s);
      if (usedDomains.has(domain)) continue;
      const lease = randomUUID();
      const changed = this.run(
        'UPDATE collection_schedules SET lease=?,until_ms=? WHERE source_id=? AND until_ms<=? AND interval_sec>0 AND next_due<=?',
        lease, now + LEASE_MS, entry.source_id, now, now,
      ).changes;
      if (!changed) continue;
      usedDomains.add(domain);
      launched.push(this.launchPoll(entry, lease, s, now));
    }
    await Promise.all(launched);
  }
  launchPoll(entry, lease, s, started) {
    const controller = new AbortController();
    const record = { domain: sourceDomain(s), controller };
    const promise = this.executePoll(entry, lease, s, started, controller)
      .catch((e) => console.error('后台采集', 'poll', e?.code || e?.name || e?.message))
      .finally(() => { if (this.inflight.get(entry.source_id) === record) this.inflight.delete(entry.source_id); });
    record.promise = promise;
    this.inflight.set(entry.source_id, record);
    return promise;
  }
  async executePoll(entry, lease, s, started, controller) {
    const heartbeat = setInterval(() => {
      try { this.run('UPDATE collection_schedules SET until_ms=? WHERE source_id=? AND lease=? AND until_ms>0', Date.now() + LEASE_MS, entry.source_id, lease); } catch {}
    }, 30000);
    heartbeat.unref();
    try {
      const sameConfig = entry.signature === signature(s);
      const validators = sameConfig && (entry.etag || entry.last_modified) ? { etag: entry.etag || '', lastModified: entry.last_modified || '' } : null;
      let fetched = null, errorCode = null, retryAfterMs = 0;
      try { fetched = await this.fetchSource(s, AbortSignal.any([controller.signal, AbortSignal.timeout(POLL_TIMEOUT_MS)]), { validators }); }
      catch (e) {
        if (controller.signal.aborted || this.stopping) errorCode = 'CANCELLED';
        else {
          errorCode = e?.code && /^[A-Z_]{2,40}$/.test(e.code) ? e.code : 'NETWORK_ERROR';
          retryAfterMs = Number(e?.retryAfterMs) || 0;
        }
      }
      const items = Array.isArray(fetched) ? fetched : (fetched?.items || []);
      const provenance = fetched?.provenance || {};
      if (errorCode === 'CANCELLED') {
        this.tx(() => {
          if (!this.get('SELECT 1 FROM collection_schedules WHERE lease=? AND until_ms>?', lease, Date.now())) return;
          this.run('UPDATE collection_schedules SET lease=NULL,until_ms=0 WHERE source_id=? AND lease=?', entry.source_id, lease);
          if (this.stopping) {
            const end = Date.now();
            this.run(
              'INSERT INTO collection_poll_runs(source_id,started,ended,status,count,changed,scheduled_for,delay_ms,duration_ms,error_code) VALUES(?,?,?,?,?,?,?,?,?,?)',
              entry.source_id, started, end, 'interrupted', 0, 0, entry.next_due, Math.max(0, started - entry.next_due), end - started, 'CANCELLED',
            );
          }
        });
        return;
      }
      this.commitPoll(entry, lease, s, started, items, provenance, errorCode, retryAfterMs);
    } catch (e) {
      this.storageBlocked = true;
      console.error('后台采集写入失败', e?.message || e);
    } finally { clearInterval(heartbeat); }
  }
  commitPoll(entry, lease, s, started, rows, provenance, errorCode, retryAfterMs) {
    const end = Date.now();
    this.tx(() => {
      if (!this.get('SELECT 1 FROM collection_schedules WHERE lease=? AND until_ms>?', lease, end)) return;
      const current = this.sources.get(entry.source_id);
      if (!current || !pollable(current) || signature(current) !== signature(s) || !this.settings().enabled) {
        this.run('UPDATE collection_schedules SET lease=NULL,until_ms=0 WHERE source_id=? AND lease=?', entry.source_id, lease);
        return;
      }
      const sig = signature(current);
      const baseline = entry.signature !== sig;
      const profile = this.safeProfile();
      const profileKey = profile?.key || '';
      let changed = 0;
      let sawKnown = false;
      const quality = filterCollectedItems(rows);
      for (const item of quality.kept) {
        const url = canonicalCollectedUrl(item.url);
        const canonical = canonicalCollectedUrl(item.url) || '';
        const identity = hash([s.source_key, item.externalId || item.url || item.title]);
        const sourceType = item.sourceType || s.source_type;
        const raw = item.raw && typeof item.raw === 'object' ? item.raw : {};
        const payload = {
          ...raw,
          ...(item.metrics && typeof item.metrics === 'object' ? { metrics: item.metrics } : {}),
          sourceKey: s.source_key,
          sourceName: s.label,
          sourceType,
          sourceGroup: item.sourceGroup || sourceGroupFor(sourceType),
          title: item.title,
          url: item.url,
          canonicalUrl: canonical,
          summary: item.summary || '',
          author: item.author || '',
          publishedAt: item.publishedAt || null,
          content: item.content ?? raw.content ?? '',
          image: item.image ?? raw.image ?? '',
          externalId: item.externalId || '',
        };
        const digest = hash([
          cleanText(payload.title), canonical, cleanText(payload.summary), cleanText(payload.author),
          payload.publishedAt || '', cleanText(payload.content), cleanText(payload.image),
        ]);
        // 兼容原型阶段未经规范化的旧摘要，避免升级后把所有现有条目误判为新版本。
        const legacyDigest = hash([
          payload.title, payload.url || url, payload.summary, payload.author, payload.publishedAt, payload.content, payload.image,
        ]);
        const old = this.get('SELECT * FROM collection_inbox WHERE identity=?', identity);
        if (old?.digest === digest || old?.digest === legacyDigest) {
          sawKnown = true;
          this.run('UPDATE collection_inbox SET last_seen=?, canonical_url=COALESCE(NULLIF(canonical_url,\'\'),?) WHERE id=?', end, canonical, old.id);
          continue;
        }
        if (old) sawKnown = true;
        const rev = (old?.revision || 0) + 1;
        const data = JSON.stringify(payload);
        let itemId;
        if (old) {
          itemId = old.id;
          this.run(
            'UPDATE collection_inbox SET revision=?,payload=?,digest=?,last_seen=?,canonical_url=?,source_id=?,seen=?,is_baseline=? WHERE id=?',
            rev, data, digest, end, canonical, entry.source_id, baseline ? rev : old.seen, old.is_baseline || (baseline ? 1 : 0), old.id,
          );
        } else {
          const info = this.run(
            `INSERT INTO collection_inbox(identity,source_id,revision,payload,digest,first_seen,last_seen,seen,archived,canonical_url,is_baseline)
             VALUES(?,?,?,?,?,?,?,?,0,?,?)`,
            identity, entry.source_id, rev, data, digest, end, end, baseline ? rev : 0, canonical, baseline ? 1 : 0,
          );
          itemId = Number(info.lastInsertRowid);
        }
        this.run('INSERT INTO collection_versions VALUES(?,?,?,?)', itemId, rev, data, end);
        this.run("UPDATE collection_tag_jobs SET state='obsolete',lease=NULL WHERE item=? AND rev<>? AND state!='done'", itemId, rev);
        const inputDigest = hash(this.taggingInputFor(payload, itemId));
        this.run(
          `INSERT INTO collection_tag_jobs(item,rev,profile,state,due,digest,attempts,lease,tags,error,created,finished,usage)
           VALUES(?,?,?,?,?,?,0,NULL,NULL,NULL,?,NULL,NULL)
           ON CONFLICT(item,rev,profile) DO UPDATE SET state=excluded.state,due=excluded.due,digest=excluded.digest,attempts=0,lease=NULL,tags=NULL,error=NULL,created=excluded.created,finished=NULL,usage=NULL`,
          itemId, rev, profileKey, baseline ? 'baseline' : 'pending', end, inputDigest, end,
        );
        if (!baseline) this.store.repositories.trackedEvents?.enqueueJob('inbox_evidence', `live:${itemId}:${rev}`, { itemId, revision: rev }, Date.now());
        changed++;
      }
      const truncated = Boolean(provenance.truncated);
      const notModified = Boolean(provenance.notModified);
      const filtered = Number.isFinite(Number(provenance.filtered)) ? Number(provenance.filtered) : quality.dropped.length;
      const possiblyMissed = truncated && !sawKnown ? 1 : 0;
      if (errorCode) {
        const failures = (Number(entry.failures) || 0) + 1;
        const exponential = Math.min(21600, entry.interval_sec * (2 ** Math.min(8, failures)));
        const waitSec = Math.max(exponential, retryAfterMs > 0 ? Math.min(86400, Math.ceil(retryAfterMs / 1000)) : 0);
        const pausedReason = ['AUTH_REQUIRED', 'INVALID_SOURCE_CONFIG'].includes(errorCode) ? errorCode : '';
        const nextDue = pausedReason ? end + 60000 : end + Math.min(86400, waitSec) * 1000;
        const pausedSignature = pausedReason ? sig : '';
        this.run(
          `UPDATE collection_schedules SET lease=NULL,until_ms=0,failures=?,next_due=?,error=?,paused_reason=?,paused_signature=?,last_filtered=?,last_truncated=?,possibly_missed=?
           WHERE source_id=? AND lease=?`,
          failures, nextDue, errorCode, pausedReason, pausedSignature, filtered, truncated ? 1 : 0, possiblyMissed, entry.source_id, lease,
        );
        this.run(
          `INSERT INTO collection_poll_runs(source_id,started,ended,status,count,changed,scheduled_for,delay_ms,duration_ms,filtered,truncated,possibly_missed,error_code,not_modified)
           VALUES(?,?,?,?,?,0,?,?,?,?,?,?,?,0)`,
          entry.source_id, started, end, errorCode, rows.length, entry.next_due, Math.max(0, started - entry.next_due), end - started,
          filtered, truncated ? 1 : 0, possiblyMissed, errorCode,
        );
      } else {
        const validators = provenance.validators || {};
        const jitterMs = Number.parseInt(hash(['jitter', entry.source_id, end]).slice(0, 8), 16) % Math.max(1000, Math.floor(entry.interval_sec * 100));
        this.run(
          `UPDATE collection_schedules SET lease=NULL,until_ms=0,failures=0,next_due=?,error='',success=?,signature=?,paused_reason='',paused_signature='',etag=?,last_modified=?,
           last_count=?,last_changed=?,last_filtered=?,last_truncated=?,possibly_missed=? WHERE source_id=? AND lease=?`,
          end + entry.interval_sec * 1000 + jitterMs, end, sig, validators.etag || '', validators.lastModified || '',
          rows.length, changed, filtered, truncated ? 1 : 0, possiblyMissed, entry.source_id, lease,
        );
        this.run(
          `INSERT INTO collection_poll_runs(source_id,started,ended,status,count,changed,scheduled_for,delay_ms,duration_ms,filtered,truncated,possibly_missed,error_code,not_modified)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)`,
          entry.source_id, started, end, 'ok', rows.length, changed, entry.next_due, Math.max(0, started - entry.next_due), end - started,
          filtered, truncated ? 1 : 0, possiblyMissed, notModified ? 1 : 0,
        );
      }
      this.run('DELETE FROM collection_poll_runs WHERE ended<?', end - 2592000000);
    });
  }

  safeProfile() { try { return this.profile(); } catch { return null; } }
  profile() {
    const workspaceRoot = this.config.workspaceRoot;
    const categories = JSON.stringify(editorialCategoryConfigFor(getAccountContext({ workspaceRoot })));
    const basePrompt = selectionPrompt({ workspaceRoot, skillName: 'hotspot-tagging' }).prompt;
    const prompt = accountAwareTagPrompt({ workspaceRoot, basePrompt }) + '\n每项另返回 entities 数组和 occurredAt，未知时间填 null。';
    return { prompt, categories, key: hash([TAG_PROFILE_VERSION, categories, prompt]) };
  }
  taggingInputFor(payload, id) {
    return buildTaggingInput({
      ...payload, id, source_group: payload.sourceGroup, source_name: payload.sourceName,
      published_at: payload.publishedAt, raw_json: JSON.stringify(payload),
    });
  }

  async tag() {
    const cfg = this.settings();
    if (!cfg.tagging) return;
    const now = Date.now(), lease = randomUUID(), date = day();
    this.run("UPDATE collection_tag_jobs SET state='pending',lease=NULL,due=? WHERE state='running' AND due<=?", now, now);
    const profile = this.profile();
    const selected = this.all(
      `SELECT j.item AS item,j.rev AS rev,j.profile AS profile,j.attempts AS attempts,j.due AS due,j.digest AS digest,i.payload AS payload
       FROM collection_tag_jobs j JOIN collection_inbox i ON i.id=j.item AND i.revision=j.rev
       WHERE j.state='pending' AND j.due<=? AND j.profile=? ORDER BY j.due,j.item LIMIT 10`,
      now, profile.key,
    );
    const rows = [];
    const input = [];
    for (const row of selected) {
      let payload; try { payload = JSON.parse(row.payload); } catch { continue; }
      const built = this.taggingInputFor(payload, row.item);
      if (hash(built) !== row.digest) {
        this.run("UPDATE collection_tag_jobs SET state='stale' WHERE item=? AND rev=? AND profile=? AND state='pending'", row.item, row.rev, row.profile);
        continue;
      }
      rows.push(row);
      input.push(built);
    }
    if (!rows.length) return;
    const provider = cfg.provider || this.models.config.defaultProvider;
    let cost, messages, maxOutputTokens;
    while (rows.length) {
      messages = [
        { role: 'system', content: profile.prompt, protected: true },
        { role: 'user', content: JSON.stringify(input), protected: true },
      ];
      maxOutputTokens = Math.min(600 + rows.length * 850, this.models.config.providers[provider]?.maxOutputTokens || 4096);
      cost = Buffer.byteLength(JSON.stringify(messages)) + maxOutputTokens + 256;
      if (cost <= cfg.tokens) break;
      rows.pop(); input.pop();
    }
    if (!rows.length) { this.budgetNotice = '单条预留量超过每日预算'; return; }
    const reserved = this.tx(() => {
      this.run('INSERT OR IGNORE INTO collection_budget(day,calls,tokens) VALUES(?,0,0)', date);
      if (rows.some((r) => !this.get("SELECT 1 FROM collection_tag_jobs WHERE item=? AND rev=? AND profile=? AND state='pending'", r.item, r.rev, r.profile))) return false;
      if (!this.run(
        'UPDATE collection_budget SET calls=calls+1,tokens=tokens+? WHERE day=? AND calls<? AND tokens+?<=?',
        cost, date, cfg.calls, cost, cfg.tokens,
      ).changes) return false;
      for (const r of rows) this.run(
        "UPDATE collection_tag_jobs SET state='running',attempts=attempts+1,lease=?,due=? WHERE item=? AND rev=? AND profile=? AND state='pending'",
        lease, now + 600000, r.item, r.rev, r.profile,
      );
      return true;
    });
    this.budgetNotice = reserved ? '' : '预算不足或任务已变化';
    if (!reserved) return;
    let tags = [], error = 'INVALID_OUTPUT', usage = null;
    try {
      const result = await this.models.complete({
        provider, purpose: 'hotspot-tagging', jsonMode: true, messages, maxOutputTokens,
      });
      const inputTokens = Number(result.usage?.prompt_tokens ?? result.usage?.input_tokens);
      const outputTokens = Number(result.usage?.completion_tokens ?? result.usage?.output_tokens);
      const totalTokens = Number(result.usage?.total_tokens) || (Number.isFinite(inputTokens) || Number.isFinite(outputTokens) ? (Number(inputTokens) || 0) + (Number(outputTokens) || 0) : 0);
      usage = { inputTokens: Number.isFinite(inputTokens) ? inputTokens : null, outputTokens: Number.isFinite(outputTokens) ? outputTokens : null, totalTokens: totalTokens || null, reserved: cost };
      if (totalTokens > 0) {
        this.run(
          'UPDATE collection_budget SET tokens=tokens+?,input_tokens=input_tokens+?,output_tokens=output_tokens+? WHERE day=?',
          totalTokens - cost, Number.isFinite(inputTokens) ? inputTokens : 0, Number.isFinite(outputTokens) ? outputTokens : 0, date,
        );
      } else {
        this.run('UPDATE collection_budget SET unknown_usage=unknown_usage+1 WHERE day=?', date);
      }
      const parsed = parseModelJson(result, { store: this.store, label: '热点语义打标' });
      if (Array.isArray(parsed.items)) tags = parsed.items;
    } catch (e) {
      error = /401|403|API key/i.test(String(e?.message || '')) ? 'AUTH_REQUIRED' : 'MODEL_ERROR';
    }
    this.tx(() => {
      if (error === 'AUTH_REQUIRED') this.save({ ...this.settings(), tagging: false });
      for (const r of rows) {
        const t = tags.find((x) => Number(x?.id) === r.item);
        const normalized = normalizeTagResult(t, profile.categories);
        const data = normalized ? JSON.stringify(normalized) : null;
        const attempts = Number(r.attempts || 0) + 1;
        const final = !data && attempts >= 4;
        const errorCode = data ? null : (t ? 'INVALID_OUTPUT' : error);
        this.run(
          `UPDATE collection_tag_jobs SET state=?,tags=?,error=?,due=?,lease=NULL,finished=?,usage=?
           WHERE item=? AND rev=? AND profile=? AND lease=? AND state='running'`,
          data ? 'done' : final ? 'failed' : 'pending', data, errorCode,
          now + 60000 * (1 << Math.min(6, attempts)), data ? now : final ? now : null,
          usage ? JSON.stringify({ ...usage, known: Boolean(usage.totalTokens) }) : null,
          r.item, r.rev, r.profile, lease,
        );
        if (data) this.store.repositories.trackedEvents?.enqueueJob('inbox_evidence', `live:${r.item}:${r.rev}`, { itemId: r.item, revision: r.rev }, Date.now());
      }
    });
  }

  jobView(row, profileKey, inputDigest) {
    const jobs = this.all('SELECT * FROM collection_tag_jobs WHERE item=? AND rev=? ORDER BY created DESC', row.id, row.revision);
    const current = profileKey ? jobs.find((job) => job.profile === profileKey) : jobs[0];
    let state, rawTags = null, error = null, stale = false;
    if (current) {
      state = current.state;
      rawTags = current.tags;
      error = current.error || null;
      stale = state === 'done' && Boolean(current.digest) && current.digest !== inputDigest;
      if (stale) error = 'INPUT_CHANGED';
    } else {
      const done = jobs.find((job) => job.state === 'done' && job.tags);
      const baseline = jobs.find((job) => job.state === 'baseline');
      const failed = jobs.find((job) => job.state === 'failed');
      if (done) { state = 'stale'; rawTags = done.tags; error = 'PROFILE_CHANGED'; stale = true; }
      else if (baseline) state = 'baseline';
      else if (failed) { state = 'failed'; error = failed.error || null; }
      else if (jobs.some((job) => job.state === 'running')) state = 'running';
      else if (jobs.some((job) => job.state === 'pending')) state = 'stale';
      else state = 'stale';
    }
    let tags = null;
    if (rawTags) { try { tags = JSON.parse(rawTags); } catch {} }
    return { state, tags, error, stale };
  }
  relatedFor(row) {
    if (!row.canonical_url) return [];
    return this.all(
      'SELECT i.id,i.source_id,i.revision,i.payload,i.first_seen,i.last_seen FROM collection_inbox i WHERE i.canonical_url=? AND i.id<>? ORDER BY i.id DESC LIMIT 10',
      row.canonical_url, row.id,
    ).map((other) => {
      let p = {}; try { p = JSON.parse(other.payload); } catch {}
      return {
        id: other.id, sourceId: other.source_id, sourceName: p.sourceName || '', revision: other.revision,
        firstSeen: other.first_seen, lastSeen: other.last_seen,
        uses: this.get('SELECT count(*) n FROM collection_import_items WHERE item=?', other.id).n,
      };
    });
  }
  listInbox(q) {
    if (q.get('count') === '1') return { count: this.get('SELECT count(*) count FROM collection_inbox WHERE archived=0 AND seen<revision').count };
    const where = ['1'], params = [];
    if (q.get('id')) { where.push('i.id=?'); params.push(Number(q.get('id'))); }
    if (q.get('view') === 'unread') where.push('i.seen<i.revision AND i.archived=0');
    else if (q.get('view') === 'archive' || q.get('view') === 'archived') where.push('i.archived=1');
    if (q.get('source')) { const n = Number(q.get('source')); if (Number.isFinite(n)) { where.push('i.source_id=?'); params.push(n); } }
    if (q.get('from')) { const n = Number(q.get('from')); if (Number.isFinite(n)) { where.push('i.first_seen>=?'); params.push(n); } }
    if (q.get('to')) { const n = Number(q.get('to')); if (Number.isFinite(n)) { where.push('i.first_seen<=?'); params.push(n); } }
    if (q.get('before')) {
      const before = Number(q.get('before'));
      const cursor = Number.isFinite(before) ? this.get('SELECT id,first_seen FROM collection_inbox WHERE id=?', before) : null;
      if (cursor) { where.push('(i.first_seen<? OR (i.first_seen=? AND i.id<?))'); params.push(cursor.first_seen, cursor.first_seen, cursor.id); }
    }
    const rows = this.all(`SELECT i.* FROM collection_inbox i WHERE ${where.join(' AND ')} ORDER BY i.first_seen DESC,i.id DESC`, ...params);
    const profile = this.safeProfile();
    const profileKey = profile?.key || null;
    const stateFilter = q.get('state') || '';
    const category = q.get('category') || '', marketScope = q.get('marketScope') || q.get('market') || '';
    const risk = q.get('risk') || q.get('riskLevel') || '', keyword = q.get('keyword') || '';
    const search = String(q.get('q') || '').toLowerCase();
    const items = [];
    for (const row of rows) {
      let payload = {}; try { payload = JSON.parse(row.payload); } catch {}
      const inputDigest = hash(this.taggingInputFor(payload, row.id));
      const view = this.jobView(row, profileKey, inputDigest);
      if (stateFilter === 'stale' && !view.stale) continue;
      if (stateFilter && stateFilter !== 'stale' && view.state !== stateFilter) continue;
      const tags = view.tags;
      if (category && tags?.category !== category) continue;
      if (marketScope && tags?.marketScope !== marketScope) continue;
      if (risk && tags?.riskLevel !== risk) continue;
      if (keyword) {
        const list = Array.isArray(tags?.keywords) ? tags.keywords : [];
        if (!list.some((item) => String(item).toLowerCase().includes(keyword.toLowerCase()))) continue;
      }
      if (search && !(`${row.payload || ''} ${tags ? JSON.stringify(tags) : ''}`.toLowerCase().includes(search))) continue;
      const { payload: _payload, identity: _identity, ...rest } = row;
      const { sourceKey: _sourceKey, ...safe } = payload;
      const uses = this.get('SELECT count(*) n FROM collection_import_items WHERE item=?', row.id).n;
      items.push({ ...rest, ...safe, tags: view.tags, state: view.state, error: view.error, stale: view.stale, uses, related: this.relatedFor(row) });
      if (items.length >= 50) break;
    }
    return { items };
  }

  importBatch(b) {
    const { requestId, date, maxAgeHours = 168 } = b;
    check(
      typeof requestId === 'string' && requestId.length > 0 && requestId.length <= 128 &&
      /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) &&
      [24, 48, 72, 120, 168].includes(maxAgeHours),
    );
    check(Array.isArray(b.items) && b.items.length && b.items.length <= 200);
    const normalized = [...new Map(b.items.map((x) => [`${Number(x?.id)}:${Number(x?.revision)}`, { id: Number(x?.id), revision: Number(x?.revision) }])).values()]
      .filter((x) => Number.isSafeInteger(x.id) && Number.isSafeInteger(x.revision))
      .sort((a, c) => a.id - c.id || a.revision - c.revision);
    check(normalized.length && normalized.length === new Set(b.items.map((x) => `${Number(x?.id)}:${Number(x?.revision)}`)).size);
    const digest = hash([date, maxAgeHours, normalized.map((x) => [x.id, x.revision])]);
    return this.tx(() => {
      const old = this.get('SELECT * FROM collection_imports WHERE request=?', requestId);
      if (old) {
        check(old.digest === digest, '请求参数已变化', 409);
        return JSON.parse(old.result);
      }
      const groups = new Map(), titles = new Set();
      for (const x of normalized) {
        const r = this.get('SELECT * FROM collection_inbox WHERE id=?', x.id);
        check(r && r.revision === x.revision, '热点版本已变化，请刷新', 409);
        const p = JSON.parse(r.payload);
        const key = r.canonical_url || canonicalCollectedUrl(p.url) || r.identity;
        if (!groups.has(key)) {
          const title = hash([p.sourceKey, p.title]);
          check(!titles.has(title), '同源同标题链接不同，请分批导入', 409);
          titles.add(title);
          groups.set(key, { p, rows: [] });
        }
        groups.get(key).rows.push({ ...r, payload: r.payload });
      }
      const profile = this.safeProfile();
      const batchId = this.store.repositories.batches.create({ date, note: '从待处理区导入' });
      let reused = 0;
      for (const { p, rows } of groups.values()) {
        this.store.addHotspots(batchId, 'rsshub', [p]);
        const { id } = this.get('SELECT id FROM hotspots WHERE batch_id=? AND source=? AND title=?', batchId, p.sourceKey, p.title);
        let reusable = null;
        if (profile) {
          for (const r of rows) {
            const job = this.get(
              "SELECT * FROM collection_tag_jobs WHERE item=? AND rev=? AND profile=? AND state='done' AND tags IS NOT NULL",
              r.id, r.revision, profile.key,
            );
            if (!job) continue;
            let parsed; try { parsed = JSON.parse(job.tags); } catch { continue; }
            if (parsed.editorialCategorySignature !== profile.categories) continue;
            let rowPayload = p; try { rowPayload = JSON.parse(r.payload); } catch {}
            if (job.digest && job.digest !== hash(this.taggingInputFor(rowPayload, r.id))) continue;
            const validated = normalizeTagResult(parsed, profile.categories);
            if (!validated) continue;
            reusable = validated;
            break;
          }
        }
        for (const r of rows) {
          this.run('INSERT OR IGNORE INTO collection_import_items(request,item,rev,hotspot,snapshot) VALUES(?,?,?,?,?)', requestId, r.id, r.revision, id, r.payload);
          this.run('UPDATE collection_inbox SET seen=revision WHERE id=?', r.id);
          this.store.repositories.trackedEvents?.enqueueJob('batch_mapping', `batch:${batchId}:${id}:live:${r.id}:${r.revision}`, { batchId, hotspotId: id, itemId: r.id, revision: r.revision }, Date.now());
        }
        if (reusable) { this.store.updateHotspotTags(id, reusable); reused++; }
      }
      this.store.updateBatch(batchId, { status: 'review', stage: 'synthesis', max_age_hours: maxAgeHours });
      const result = { batchId, count: groups.size, reused };
      this.run('INSERT INTO collection_imports(request,digest,batch,result,created_at) VALUES(?,?,?,?,?)', requestId, digest, batchId, JSON.stringify(result), Date.now());
      return result;
    });
  }

  retry(items) {
    check(Array.isArray(items) && items.length <= 200);
    const profile = this.profile();
    let queued = 0, reused = 0, skipped = 0;
    this.tx(() => {
      for (const x of items) {
        const row = this.get('SELECT * FROM collection_inbox WHERE id=?', Number(x.id));
        if (!row || row.revision !== Number(x.revision)) { skipped++; continue; }
        let payload; try { payload = JSON.parse(row.payload); } catch { skipped++; continue; }
        const digest = hash(this.taggingInputFor(payload, row.id));
        const existing = this.get('SELECT * FROM collection_tag_jobs WHERE item=? AND rev=? AND profile=?', row.id, row.revision, profile.key);
        if (existing && ['pending', 'running'].includes(existing.state)) { reused++; continue; }
        if (existing) {
          this.run(
            "UPDATE collection_tag_jobs SET state='pending',due=0,attempts=0,lease=NULL,tags=NULL,error=NULL,digest=?,usage=NULL,finished=NULL,created=? WHERE item=? AND rev=? AND profile=?",
            digest, Date.now(), row.id, row.revision, profile.key,
          );
        } else {
          this.run(
            "INSERT INTO collection_tag_jobs(item,rev,profile,state,due,digest,attempts,created) VALUES(?,?,?,?,0,?,0,?)",
            row.id, row.revision, profile.key, 'pending', digest, Date.now(),
          );
        }
        queued++;
      }
    });
    return { queued, reused, skipped };
  }

  metrics(q) {
    const hours = Math.min(720, Math.max(1, Math.round(Number(q.get('hours')) || 168)));
    const now = Date.now(), since = now - hours * 3600000;
    const runs = this.all('SELECT * FROM collection_poll_runs WHERE started>=? ORDER BY started', since);
    const pct = (values, p) => {
      const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
      if (!sorted.length) return null;
      return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
    };
    const sum = (list, key) => list.reduce((total, row) => total + (Number(row[key]) || 0), 0);
    const summarize = (list) => {
      const ok = list.filter((row) => row.status === 'ok');
      const durations = list.map((row) => row.duration_ms).filter(Number.isFinite);
      const delays = list.map((row) => row.delay_ms).filter(Number.isFinite);
      return {
        runs: list.length, success: ok.length, failed: list.length - ok.length,
        successRate: list.length ? Number((ok.length / list.length).toFixed(4)) : null,
        delayP95Ms: pct(delays, 0.95), delayMaxMs: delays.length ? Math.max(...delays) : null,
        avgDurationMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
        returned: sum(list, 'count'), changed: sum(list, 'changed'), filtered: sum(list, 'filtered'),
        truncated: list.filter((row) => row.truncated).length, notModified: list.filter((row) => row.not_modified).length,
        possiblyMissed: sum(list, 'possibly_missed'),
      };
    };
    const sources = [];
    const bySource = new Map();
    for (const run of runs) { if (!bySource.has(run.source_id)) bySource.set(run.source_id, []); bySource.get(run.source_id).push(run); }
    for (const [id, list] of bySource) {
      const source = this.sources.get(id);
      sources.push({ id, label: source?.label || `来源 ${id}`, ...summarize(list) });
    }
    const budgets = this.all('SELECT * FROM collection_budget WHERE day>=?', day(since));
    const jobs = this.all('SELECT state,count(*) count FROM collection_tag_jobs WHERE created>=? GROUP BY state', since);
    const latencies = this.all("SELECT created,finished FROM collection_tag_jobs WHERE state='done' AND finished IS NOT NULL AND finished>=? AND created>0", since)
      .map((job) => job.finished - job.created).filter(Number.isFinite);
    const oldest = this.get("SELECT MIN(created) oldest FROM collection_tag_jobs WHERE state='pending'")?.oldest;
    let dbBytes = null;
    try { dbBytes = (this.get('PRAGMA page_count')?.page_count || 0) * (this.get('PRAGMA page_size')?.page_size || 0); } catch {}
    return {
      windowHours: hours, generatedAt: new Date(now).toISOString(), dbBytes,
      polls: summarize(runs),
      sources,
      tagging: {
        calls: sum(budgets, 'calls'), tokens: sum(budgets, 'tokens'), inputTokens: sum(budgets, 'input_tokens'),
        outputTokens: sum(budgets, 'output_tokens'), unknownUsage: sum(budgets, 'unknown_usage'),
        queue: Object.fromEntries(jobs.map((row) => [row.state, row.count])),
        completed: latencies.length, latencyAvgMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
        latencyP95Ms: pct(latencies, 0.95),
        oldestPendingAt: oldest || null, oldestWaitSec: oldest ? Math.max(0, Math.round((now - oldest) / 1000)) : 0,
      },
    };
  }

  matches(path) {
    return /^\/api\/collection\/(schedules(\/(global|\d+))?|tagging(\/retry)?|metrics|inbox(\/(import|\d+))?)$/.test(path);
  }

  route(method, path, q, b) {
    const [, kind, id] = path.slice('/api/collection'.length).split('/');
    const cfg = this.settings();
    const action = method + ' ' + kind;
    if (action === 'GET metrics' && !id) return this.metrics(q);
    if (action === 'GET schedules' && !id) {
      return {
        enabled: cfg.enabled,
        items: this.sources.list().filter(pollable).map((s) => ({
          id: s.id, label: s.label, sourceType: s.source_type, pluginId: s.plugin_id, recommendedIntervalSec: recommendedIntervalSec(s),
          ...this.get(
            'SELECT interval_sec,next_due,success,error,failures,paused_reason,paused_signature,last_count,last_changed,last_filtered,last_truncated,possibly_missed,etag,last_modified FROM collection_schedules WHERE source_id=?',
            s.id,
          ),
        })),
      };
    }
    if (action === 'PATCH schedules' && id) {
      check(typeof b.enabled === 'boolean');
      if (id === 'global') {
        this.save({ ...cfg, enabled: b.enabled });
        if (!b.enabled) {
          for (const task of this.inflight.values()) { try { task.controller.abort(); } catch {} }
          this.run('UPDATE collection_schedules SET lease=NULL,until_ms=0');
        }
      } else {
        const source = this.sources.get(+id);
        const n = b.intervalSec ?? recommendedIntervalSec(source);
        check(pollable(source) && Number.isInteger(n) && n >= 300 && n <= 86400);
        this.run(
          `INSERT INTO collection_schedules(source_id,interval_sec,next_due,lease,until_ms,failures,error,paused_reason,paused_signature) VALUES(?,?,?,NULL,0,0,'','','')
           ON CONFLICT(source_id) DO UPDATE SET interval_sec=excluded.interval_sec,next_due=excluded.next_due,lease=NULL,until_ms=0,failures=0,error='',paused_reason='',paused_signature=''`,
          +id, b.enabled ? n : 0, Date.now(),
        );
      }
      return { ok: true };
    }
    if (action === 'GET tagging' && !id) {
      const profile = this.safeProfile();
      const queue = {};
      if (profile) {
        for (const row of this.all(
          `SELECT j.state AS state,count(*) AS count FROM collection_tag_jobs j JOIN collection_inbox i ON i.id=j.item AND i.revision=j.rev
           WHERE j.profile=? GROUP BY j.state`, profile.key,
        )) queue[row.state] = row.count;
        const stale = this.get(
          `SELECT count(*) n FROM collection_tag_jobs j JOIN collection_inbox i ON i.id=j.item AND i.revision=j.rev
           WHERE j.state='done' AND j.profile<>?`, profile.key,
        ).n;
        if (stale) queue.stale = stale;
      }
      const pending = this.get("SELECT MIN(created) AS oldest,count(*) AS count FROM collection_tag_jobs WHERE state='pending'");
      const running = this.get("SELECT count(*) AS count FROM collection_tag_jobs WHERE state='running'");
      const usage = this.get('SELECT * FROM collection_budget WHERE day=?', day()) || { day: day(), calls: 0, tokens: 0, input_tokens: 0, output_tokens: 0, unknown_usage: 0 };
      return {
        ...cfg, notice: this.budgetNotice || '', providers: Object.keys(this.models.config.providers), usage, queue,
        backlog: { pending: pending?.count || 0, running: running?.count || 0, oldestPendingAt: pending?.oldest || null, oldestWaitSec: pending?.oldest ? Math.max(0, Math.round((Date.now() - pending.oldest) / 1000)) : 0 },
      };
    }
    if (action === 'PATCH tagging' && !id) {
      const { tagging, calls, tokens, provider = '' } = b;
      check(
        typeof tagging === 'boolean' &&
        [calls, tokens].every((n) => Number.isSafeInteger(n) && n >= 0) &&
        (!tagging || (calls && tokens)) &&
        (!provider || Object.hasOwn(this.models.config.providers, provider)),
        '请设置有效的模型与每日预算',
      );
      this.save({ ...cfg, tagging, calls, tokens, provider });
      return { ok: true };
    }
    if (action === 'POST tagging' && id === 'retry') return this.retry(b.items);
    if (action === 'POST inbox' && id === 'import') return this.importBatch(b);
    if (action === 'PATCH inbox' && +id) {
      check(typeof b.archived === 'boolean' || b.read === true);
      const archived = b.archived == null ? null : Number(b.archived);
      check(
        this.run(
          `UPDATE collection_inbox SET archived=COALESCE(?,archived),
             archived_at=CASE WHEN ? IS NULL THEN archived_at WHEN ?=1 THEN ? ELSE NULL END,
             seen=CASE WHEN ? THEN revision ELSE seen END
           WHERE id=? AND revision=?`,
          archived, archived, archived, Date.now(), Number(b.read === true), +id, b.revision,
        ).changes,
        '请刷新版本', 409,
      );
      return { ok: true };
    }
    if (action === 'GET inbox') {
      if (id) return { items: this.listInbox(new URLSearchParams([['id', String(id)]])).items };
      return this.listInbox(q);
    }
    check(false, '不支持的操作', 405);
  }
}
