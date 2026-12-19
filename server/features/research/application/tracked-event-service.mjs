import crypto from 'node:crypto';
import { buildEventTitle, normalizedReport, relationTypeForMatch, structuredMatch } from '../domain/event-resolution-shadow.mjs';
import { EVENT_RESOLUTION_POLICY } from '../domain/event-resolution-policy.mjs';

const ALGORITHM_VERSION = 'tracked-v1';
const TEMPLATE_VERSION = 'deterministic-v1';
const ACCOUNT_ID = 'default';
const nowIso = () => new Date().toISOString();
const uid = (prefix) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const sha = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const parseJson = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const clip = (value, max = 4000) => String(value ?? '').slice(0, max);
const uniq = (values) => [...new Set(values.filter(Boolean))];

function extractAmount(text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value) return null;
  const currency = (token, symbol = '') => {
    if (/^(美元|USD|\$)$/i.test(token || symbol)) return 'USD';
    return 'CNY';
  };
  const fromTo = value.match(/(?:从|由|原价|原先|此前|原来)[^。；;]{0,48}?(?:上涨|下降|上调|下调|涨|降|调整|改|变更)?(?:到|至|为)\s*([¥￥$])?\s*(\d+(?:\.\d+)?)\s*(元|美元|块|USD|CNY)?(?:\s*\/\s*(月|年|次|人))?/i);
  if (fromTo) return { amount: fromTo[2], unit: currency(fromTo[3], fromTo[1]), period: fromTo[4] || '', strength: 3 };
  const verb = value.match(/(?:涨至|涨到|上调至|上调到|调至|调整为|调整至|改为|更正为|纠正为|修改为|降至|降到|下调至|下调到|定价为|售价为|价格为|月费为|年费为|订阅费为)\s*([¥￥$])?\s*(\d+(?:\.\d+)?)\s*(元|美元|块|USD|CNY)?(?:\s*\/\s*(月|年|次|人))?/i);
  if (verb) return { amount: verb[2], unit: currency(verb[3], verb[1]), period: verb[4] || '', strength: 2 };
  const symbol = value.match(/([¥￥$])\s*(\d+(?:\.\d+)?)(?:\s*\/\s*(月|年|次|人))?/);
  if (symbol) return { amount: symbol[2], unit: currency('', symbol[1]), period: symbol[3] || '', strength: 2 };
  const plain = value.match(/(\d+(?:\.\d+)?)\s*(元|美元|块|USD|CNY)(?:\s*\/\s*(月|年|次|人))?/i);
  if (plain) return { amount: plain[1], unit: currency(plain[2]), period: plain[3] || '', strength: 1 };
  return null;
}

function detectPeriod(text) {
  if (/每年|年费|年付|年订|年度/.test(text)) return '年';
  if (/每月|月费|月付|月订|月度|包月/.test(text)) return '月';
  if (/每次|单次/.test(text)) return '次';
  if (/每人|每位/.test(text)) return '人';
  return '';
}

function detectPlan(text) {
  const found = ['专业版', '个人版', '团队版', '企业版', '旗舰版', '标准版', '基础版', '免费版', '教育版', '开发者版'].find((name) => text.includes(name));
  if (found) return found;
  if (/订阅/.test(text)) return '订阅';
  return '';
}

function extractClaims(snapshot, report) {
  const texts = [];
  if (snapshot.title) texts.push({ locator: 'title', text: String(snapshot.title) });
  if (snapshot.summary) texts.push({ locator: 'summary', text: String(snapshot.summary) });
  const slots = new Map();
  const add = (predicate, scope, unit, value, source, { strength = 1, effectiveAt = null, subject = report.whoKey || '' } = {}) => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    const key = `${predicate}|${scope}|${unit}`;
    const spec = { subject, predicate, value: text, unit, scope, effectiveAt, excerpt: clip(source.text, 300), locator: source.locator, strength };
    const existing = slots.get(key);
    if (!existing || strength > existing.strength) slots.set(key, spec);
  };
  const amountUnit = (raw) => {
    const text = String(raw || '').trim();
    if (/^(亿元人民币|亿元)$/.test(text)) return '亿元';
    if (/亿美元|亿美金/.test(text)) return '亿美元';
    if (/万美元/.test(text)) return '万美元';
    if (/万元/.test(text)) return '万元';
    if (/美元|USD/i.test(text)) return '美元';
    if (/元|CNY/i.test(text)) return '元';
    return text;
  };
  const modelPattern = /(GPT|Claude|Gemini|DeepSeek|Qwen|Llama|Kimi|GLM|MiniMax|Grok|Doubao|ERNIE|Sora|Mistral|FLUX|文心|通义|豆包|混元|星火|盘古|智谱)[\s\-]?[A-Za-z0-9.\-]*/i;
  const versionPattern = /\b(?:v(?:ersion)?\s*)?(\d+\.\d+(?:\.\d+)?)\b/i;
  const responseWords = [
    [/否认/, 'deny'], [/致歉|道歉/, 'apologize'], [/撤回|撤下/, 'retract'], [/承认/, 'admit'],
    [/澄清/, 'clarify'], [/反驳/, 'rebut'], [/补偿|赔付/, 'compensate'], [/回应/, 'responded'], [/声明/, 'statement'],
  ];
  for (const source of texts) {
    const text = source.text;
    const amount = extractAmount(text);
    if (amount) {
      const period = amount.period || detectPeriod(text);
      const plan = detectPlan(text);
      const unit = `${amount.unit}${period ? `/${period}` : ''}`;
      const numeric = Number(amount.amount);
      if (Number.isFinite(numeric)) add('price', plan, unit, String(numeric), source, { strength: amount.strength });
    }
    // 融资、估值、并购交易金额。
    const fundingPatterns = [
      /(?:融资|获投|获得|完成|募集|估值|投资)[^。；;，,]{0,20}?(\d+(?:\.\d+)?)\s*(亿元人民币|亿元|万美元|亿美元|万元|美元|元)(?:[^。；;，,]{0,16}?(天使轮|种子轮|Pre-[A-Za-z]轮|[A-Fa-f]\+?轮|战略融资|战略投资|IPO))?/i,
      /(天使轮|种子轮|Pre-[A-Za-z]轮|[A-Fa-f]\+?轮|战略融资|战略投资)[^。；;，,]{0,20}?(\d+(?:\.\d+)?)\s*(亿元人民币|亿元|万美元|亿美元|万元|美元|元)/i,
    ];
    for (const pattern of fundingPatterns) {
      const match = text.match(pattern);
      if (!match) continue;
      const secondOrder = /轮|融资|投资|IPO/.test(match[1] || '');
      const number = secondOrder ? match[2] : match[1];
      const rawUnit = secondOrder ? match[3] : match[2];
      const round = secondOrder ? match[1] : (match[3] || '融资');
      if (Number.isFinite(Number(number))) { add('funding', String(round || '融资'), amountUnit(rawUnit), String(Number(number)), source, { strength: 2 }); break; }
    }
    const deal = text.match(/(?:收购|并购|斥资)[^。；;，,]{0,20}?(\d+(?:\.\d+)?)\s*(亿元人民币|亿元|万美元|亿美元|万元|美元|元)/i)
      || text.match(/(?:以|斥资|作价)\s*(\d+(?:\.\d+)?)\s*(亿元人民币|亿元|万美元|亿美元|万元|美元|元)[^。；;，,]{0,12}?(?:收购|并购)/i);
    if (deal && Number.isFinite(Number(deal[1]))) add('acquisition', report.objectLabel || '并购', amountUnit(deal[2]), String(Number(deal[1])), source, { strength: 2 });
    // 模型发布、产品版本迭代、开源项目发布。
    const modelMatch = text.match(modelPattern)?.[0]?.replace(/[\s\-]+/g, ' ').trim().toLowerCase();
    const versionMatch = text.match(versionPattern)?.[1] || '';
    const releaseVerb = /发布|推出|上线|开源|升级到|升级至|升级为|更新到|更新至|迭代到|迭代至|亮相/.test(text);
    if (releaseVerb && (modelMatch || versionMatch)) {
      const modelName = modelMatch || report.objectLabel || report.objectKey || '模型';
      const value = [modelName, versionMatch && !modelName.includes(versionMatch) ? versionMatch : ''].filter(Boolean).join(' ').trim();
      add('model_release', modelMatch ? modelMatch.split(/\s/)[0] : (report.objectLabel || report.objectKey || '模型'), '', value, source, { strength: 2 });
      if (/开源/.test(text)) add('open_source', report.objectLabel || report.objectKey || '', '', value, source, { strength: 2 });
    }
    // 产品功能更新。
    const featureMatch = text.match(/(?:新增|上线|推出|支持|开放)(?:了)?\s*((?:[^，。；,;]{1,24}?)(?:功能|能力|特性|模式|接口|插件|协议|系统))/)
      || text.match(/(?:新增|上线|开放)(?:了)?\s*([A-Za-z0-9+\-_.\u4e00-\u9fa5]{2,24})/);
    if (featureMatch && /新增|上线|推出|支持|开放/.test(text)) add('feature', report.objectLabel || report.objectKey || '', '', featureMatch[1], source, { strength: 1 });
    // 政策、法规与生效期。
    if (/政策|新规|条例|法规|法案|监管|规定|指导意见|办法/.test(text) && /发布|实施|施行|生效|征求/.test(text)) {
      const documentName = text.match(/《([^》]{2,48})》/)?.[1] || report.objectLabel || report.topicLabel || '政策变化';
      const effective = text.match(/(\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日|\d{1,2}\s*月\s*\d{1,2}\s*日)\s*(?:起)?\s*(?:施行|实施|生效)/)?.[1]?.replace(/\s+/g, '') || '';
      add('policy', effective || '现行', effective ? 'effective' : 'announced', documentName, source, { strength: 1, effectiveAt: effective || null });
    }
    // 性能与评测指标。
    const metricPattern = /(准确率|正确率|通过率|得分|跑分|胜率|成功率|延迟|首字延迟|吞吐|速度|内存占用|推理成本|训练成本|性能提升|性能)[^。；，,]{0,12}?(?:达到|提升至|提高到|提升|提高|降低|下降|为|至|到|达)?\s*(\d+(?:\.\d+)?)\s*(%|个百分点|毫秒|ms|秒|s\b|tokens\/s|tokens每?秒|倍|x\b|TFLOPS|GB|MB)/gi;
    for (const match of text.matchAll(metricPattern)) {
      const unit = String(match[3] || '').toLowerCase() === 'ms' ? 'ms' : String(match[3] || '').replace(/^s$/i, 's').replace(/^x$/i, 'x');
      add(`benchmark:${match[1]}`, report.objectLabel || report.objectKey || '', unit, String(Number(match[2])), source, { strength: 1 });
    }
    // 官方回应与争议进展。
    for (const [pattern, stance] of responseWords) {
      if (pattern.test(text)) { add('response', report.objectLabel || report.whoKey || '', '', stance, source, { strength: 1 }); break; }
    }
  }
  return [...slots.values()].map(({ strength, ...claim }) => claim).slice(0, 8);
}

function timeForEvidence(evidence, snapshot) {
  const published = evidence.published_at || snapshot.publishedAt || '';
  const parsed = Date.parse(published);
  if (Number.isFinite(parsed)) {
    const hasTime = /\d{1,2}:\d{2}/.test(String(published));
    return { occurredAt: new Date(parsed).toISOString(), precision: hasTime ? 'datetime' : 'day', basis: 'published' };
  }
  // 旧批次回填的 readhub 等来源没有发布日期。origin_key 带批次日期（batch:YYYY-MM-DD-...），
  // 若观察到的时间晚于批次日期，说明是历史报道在今天被补录，绝不能把 observed_at 当发生时间，否则旧闻会变成今日进展。
  const batchDate = String(evidence.origin_key || '').match(/^batch:(\d{4}-\d{2}-\d{2})-/)?.[1] || '';
  const observedDate = String(evidence.observed_at || '').slice(0, 10);
  if (batchDate && (!observedDate || batchDate < observedDate)) {
    const ms = Date.parse(`${batchDate}T00:00:00.000Z`);
    if (Number.isFinite(ms)) return { occurredAt: new Date(ms).toISOString(), precision: 'batch_day', basis: 'batch', backfillSource: true };
  }
  return { occurredAt: evidence.observed_at || nowIso(), precision: 'discovered', basis: 'discovered' };
}

export class TrackedEventService {
  constructor({ store, config = null } = {}) {
    this.store = store;
    this.repo = store.repositories.trackedEvents;
    this.config = config;
    this.timer = null;
    this.busy = false;
    this.lastError = '';
  }
  get(sql, ...params) { return this.repo.get(sql, ...params); }
  all(sql, ...params) { return this.repo.all(sql, ...params); }
  run(sql, ...params) { return this.repo.run(sql, ...params); }
  tx(fn) { return this.repo.tx(fn); }

  start(intervalMs = 15000, maintain = () => this.maintain()) {
    if (this.timer) return;
    this.timer = setInterval(async () => {
      if (this.busy) return;
      this.busy = true;
      try { await maintain(); this.lastError = ''; }
      catch (error) { this.lastError = String(error?.message || error); }
      finally { this.busy = false; }
    }, intervalMs);
    this.timer.unref();
  }
  stop() { clearInterval(this.timer); this.timer = null; }
  maintain({ backfillLimit = 100, jobLimit = 30 } = {}) {
    const enqueued = this.enqueueBackfill({ limit: backfillLimit });
    const processed = this.processJobs({ limit: jobLimit });
    return { enqueued, processed };
  }

  enqueueInboxRevision(itemId, revision, now = Date.now()) {
    this.repo?.enqueueJob('inbox_evidence', `live:${itemId}:${revision}`, { itemId: Number(itemId), revision: Number(revision) }, now);
  }
  enqueueBatchMapping(batchId, hotspotId, itemId, revision, now = Date.now()) {
    this.repo.enqueueJob('batch_mapping', `batch:${batchId}:${hotspotId}:live:${itemId}:${revision}`, { batchId, hotspotId: Number(hotspotId), itemId: Number(itemId), revision: Number(revision) }, now);
  }
  enqueueHotspotEvidence(batchId, hotspotId, now = Date.now()) {
    this.repo.enqueueJob('hotspot_evidence', `batch:${batchId}:${hotspotId}`, { batchId, hotspotId: Number(hotspotId) }, now);
  }
  enqueueBackfill({ limit = 100, now = Date.now() } = {}) {
    let enqueued = 0;
    const inbox = this.all(
      `SELECT i.id,i.revision FROM collection_inbox i
       WHERE EXISTS (SELECT 1 FROM collection_tag_jobs j WHERE j.item=i.id AND j.rev=i.revision AND j.state='done' AND j.tags IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM event_evidence e WHERE e.origin_key='live:'||i.id||':'||i.revision)
       ORDER BY i.id ASC,i.revision ASC LIMIT ?`, limit,
    );
    for (const row of inbox) { this.enqueueInboxRevision(row.id, row.revision, now); enqueued += 1; }
    const mappings = this.all(
      `SELECT imp.batch AS batch_id,ci.hotspot,ci.item,ci.rev FROM collection_import_items ci
       JOIN collection_imports imp ON imp.request=ci.request
       LEFT JOIN event_batch_refs r ON r.hotspot_id=ci.hotspot AND r.batch_id=imp.batch
       WHERE r.id IS NULL AND ci.hotspot IS NOT NULL LIMIT ?`, limit,
    );
    for (const row of mappings) {
      this.enqueueBatchMapping(row.batch_id, row.hotspot, row.item, row.rev, now);
      const key = `batch:${row.batch_id}:${row.hotspot}:live:${row.item}:${row.rev}`;
      this.run("UPDATE event_jobs SET state='pending',due_at=0,updated_at=? WHERE kind='batch_mapping' AND input_key=? AND state='done'", now, key);
      enqueued += 1;
    }
    // 旧批次热点（没有收件箱导入映射）按“已打标且尚无任务”对账，不使用单调 ID 游标：
    // 之前缺标签的热点之后补标成功，会因为没有对应 job 而被重新发现。
    const legacy = this.all(
      `SELECT h.id,h.batch_id FROM hotspots h
       WHERE h.raw_json LIKE '%"aiTags"%'
         AND NOT EXISTS (SELECT 1 FROM collection_import_items ci WHERE ci.hotspot=h.id)
         AND NOT EXISTS (SELECT 1 FROM event_batch_refs r WHERE r.hotspot_id=h.id)
         AND NOT EXISTS (SELECT 1 FROM event_jobs j WHERE j.kind='hotspot_evidence' AND j.input_key='batch:'||h.batch_id||':'||h.id)
       ORDER BY h.id LIMIT ?`, limit,
    );
    for (const row of legacy) { this.enqueueHotspotEvidence(row.batch_id, row.id, now); enqueued += 1; }
    return enqueued;
  }

  processJobs({ limit = 30, now = Date.now() } = {}) {
    const candidates = this.all("SELECT * FROM event_jobs WHERE state IN ('pending','retry') AND due_at<=? ORDER BY due_at,id LIMIT ?", now, limit);
    let done = 0, waiting = 0, failed = 0;
    for (const job of candidates) {
      const token = uid('lease');
      const claimed = this.run(
        "UPDATE event_jobs SET state='running',lease_token=?,lease_until=?,attempts=attempts+1,updated_at=? WHERE id=? AND state IN ('pending','retry') AND due_at<=?",
        token, now + 120000, now, job.id, now,
      ).changes;
      if (!claimed) continue;
      try {
        const result = this.runJob(job, now);
        if (result.waiting) {
          waiting += 1;
          this.run("UPDATE event_jobs SET state='waiting_tags',lease_token=NULL,lease_until=0,error_code=NULL,updated_at=? WHERE id=? AND lease_token=?", now, job.id, token);
        } else {
          done += 1;
          this.run("UPDATE event_jobs SET state='done',lease_token=NULL,lease_until=0,error_code=NULL,updated_at=? WHERE id=? AND lease_token=?", now, job.id, token);
        }
      } catch (error) {
        const attempts = Number(job.attempts || 0) + 1;
        const nextState = attempts >= 4 ? 'failed' : 'retry';
        const delay = [60000, 300000, 1800000][Math.min(2, attempts - 1)];
        if (nextState === 'failed') failed += 1;
        this.run(
          "UPDATE event_jobs SET state=?,due_at=?,lease_token=NULL,lease_until=0,error_code=?,updated_at=? WHERE id=? AND lease_token=?",
          nextState, nextState === 'retry' ? now + delay : 0, clip(error?.code || error?.message || 'EVENT_JOB_ERROR', 100), now, job.id, token,
        );
      }
    }
    return { done, waiting, failed };
  }
  runJob(job, now) {
    const payload = parseJson(job.payload_json || '{}', {});
    if (job.kind === 'inbox_evidence') return this.ingestInboxRevision(payload.itemId, payload.revision, { now });
    if (job.kind === 'batch_mapping') return this.mapBatchHotspot(payload, { now });
    if (job.kind === 'hotspot_evidence') return this.ingestBatchHotspot(payload, { now });
    throw Object.assign(new Error('未知事件任务'), { code: 'EVENT_JOB_UNKNOWN' });
  }

  snapshotFor(payload, tags) {
    const raw = payload && typeof payload === 'object' ? payload : {};
    return {
      title: raw.title || '', url: raw.url || '', canonicalUrl: raw.canonicalUrl || '', summary: raw.summary || '',
      author: raw.author || '', publishedAt: raw.publishedAt || null, sourceKey: raw.sourceKey || '',
      sourceName: raw.sourceName || '', sourceType: raw.sourceType || '', sourceGroup: raw.sourceGroup || '',
      externalId: raw.externalId || '', content: clip(raw.content || '', 8000), image: raw.image || '',
      metrics: raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : undefined,
      aiTags: tags || null,
    };
  }
  reportFor(snapshot, { id = '', createdAt = '' } = {}) {
    const report = normalizedReport({
      id, title: snapshot.title || '', raw_json: JSON.stringify(snapshot),
      published_at: snapshot.publishedAt || null, created_at: createdAt || snapshot.publishedAt || null,
    });
    const parts = snapshot.aiTags?.eventParts || {};
    return { ...report, whoLabel: String(parts.who || '').trim() || report.whoKey, actionLabel: String(parts.actionType || '').trim() || report.actionType };
  }
  contentHash(snapshot) {
    // 内容摘要只取报道内容，不取 URL/来源/标签；URL 仅用于召回和原文定位。
    return sha([snapshot.title, snapshot.summary, snapshot.author, snapshot.publishedAt, snapshot.content].map((value) => String(value ?? '')));
  }

  ingestInboxRevision(itemId, revision, { now = Date.now() } = {}) {
    return this.tx(() => {
      const item = this.get('SELECT * FROM collection_inbox WHERE id=? AND revision=?', itemId, revision);
      if (!item) return { skipped: true, stale: true };
      const tagJob = this.get("SELECT * FROM collection_tag_jobs WHERE item=? AND rev=? AND state='done' AND tags IS NOT NULL ORDER BY finished DESC LIMIT 1", itemId, revision);
      if (!tagJob) return { waiting: true };
      const payload = parseJson(item.payload || '{}', {});
      const tags = parseJson(tagJob.tags || 'null', null);
      if (!tags) return { waiting: true };
      const originKey = `live:${itemId}:${revision}`;
      let evidence = this.get('SELECT * FROM event_evidence WHERE origin_key=?', originKey);
      if (!evidence) {
        const prior = this.get('SELECT evidence_id FROM event_evidence WHERE inbox_item_id=? AND inbox_revision<? ORDER BY inbox_revision DESC LIMIT 1', itemId, revision);
        const version = this.get('SELECT created FROM collection_versions WHERE item=? AND rev=?', itemId, revision);
        const observedAt = new Date(version?.created || item.last_seen || now).toISOString();
        const snapshot = this.snapshotFor(payload, tags);
        const evidenceId = uid('ev');
        this.run(
          `INSERT INTO event_evidence(evidence_id,origin_key,canonical_url,content_hash,snapshot_json,published_at,observed_at,prior_evidence_id,inbox_item_id,inbox_revision,title,source_key,source_name,source_type,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          evidenceId, originKey, payload.canonicalUrl || payload.url || '', this.contentHash(snapshot), JSON.stringify(snapshot),
          payload.publishedAt || null, observedAt, prior?.evidence_id || null, itemId, revision, payload.title || '', payload.sourceKey || '',
          payload.sourceName || '', payload.sourceType || '', nowIso(),
        );
        evidence = this.get('SELECT * FROM event_evidence WHERE evidence_id=?', evidenceId);
      }
      const active = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', evidence.evidence_id);
      if (active) return { evidenceId: evidence.evidence_id, eventId: active.event_id, existing: true };
      const review = this.get("SELECT id FROM event_review_items WHERE evidence_id=? AND status='open'", evidence.evidence_id);
      if (review) return { evidenceId: evidence.evidence_id, reviewId: review.id, existing: true };
      const snapshot = parseJson(evidence.snapshot_json, {});
      const report = this.reportFor(snapshot, { id: itemId, createdAt: new Date(item.first_seen || now).toISOString() });
      return this.assignEvidence(evidence, report, { now });
    });
  }

  matchCandidates(report) {
    // 先按事件键/主体/对象/实体关键词索引召回，再对候选做完整 structuredMatch 精确比较。
    // 不再全表扫描并排序所有活跃事件；召回词覆盖结构化匹配会用到的 who/object/trigger/entity/keyword。
    const terms = uniq([
      report.eventKey, report.whoKey, report.objectKey, report.triggerKey,
      ...(Array.isArray(report.entityKeys) ? report.entityKeys : []),
      ...(Array.isArray(report.keywords) ? report.keywords : []),
    ].map((value) => String(value ?? '').trim().toLowerCase()).filter((value) => value && value.length <= 200)).slice(0, 80);
    const clauses = [], params = [];
    if (report.eventKey) { clauses.push('e.event_key=?'); params.push(report.eventKey); }
    if (report.whoKey) { clauses.push('e.who_key=?'); params.push(report.whoKey); }
    if (report.objectKey) { clauses.push('e.object_key=?'); params.push(report.objectKey); }
    if (terms.length) {
      clauses.push(`e.id IN (SELECT t.event_id FROM tracked_event_terms t WHERE t.term IN (${terms.map(() => '?').join(',')}))`);
      params.push(...terms);
    }
    if (!clauses.length) return [];
    const rows = this.all(
      `SELECT e.* FROM tracked_events e WHERE e.status='active' AND e.merged_into IS NULL AND (${clauses.join(' OR ')}) ORDER BY e.id`,
      ...params,
    );
    const matches = [];
    for (const row of rows) {
      const normalized = parseJson(row.normalized_json, {});
      if (!normalized || typeof normalized !== 'object') continue;
      const match = structuredMatch(report, { entityKeys: [], ...normalized });
      matches.push({ event: row, match, relationType: relationTypeForMatch(match) });
    }
    matches.sort((left, right) => Number(right.match.score || 0) - Number(left.match.score || 0));
    return matches;
  }
  assignEvidence(evidence, report, { now = Date.now(), manualEventId = null } = {}) {
    const candidates = this.matchCandidates(report);
    let chosen = null;
    if (manualEventId) {
      const event = this.get('SELECT * FROM tracked_events WHERE id=? AND status=\'active\'', manualEventId);
      if (!event) throw httpError(404, '目标事件不存在');
      chosen = { event, match: { score: 1, method: 'manual' }, relationType: 'SAME_OCCURRENCE' };
    } else {
      const strong = candidates.filter((candidate) => Number(candidate.match.score || 0) >= EVENT_RESOLUTION_POLICY.autoMergeScore);
      if (strong.length >= 2) return this.createReview(evidence, 'multiple_strong_candidates', strong, now);
      if (strong.length === 1) chosen = strong[0];
      else if (candidates[0] && Number(candidates[0].match.score || 0) >= EVENT_RESOLUTION_POLICY.reviewScore) {
        return this.createReview(evidence, 'ambiguous_candidate', candidates.slice(0, 5), now);
      }
    }
    if (!chosen) {
      const event = this.createEvent(report, evidence, now);
      return this.attachEvidence(event, evidence, report, { method: 'new_event', score: 0, relationType: 'UNRELATED', first: true, now });
    }
    return this.attachEvidence(chosen.event, evidence, report, { method: chosen.match.method, score: chosen.match.score, relationType: chosen.relationType, now });
  }
  createReview(evidence, reason, candidates, now) {
    const existing = this.get('SELECT * FROM event_review_items WHERE evidence_id=?', evidence.evidence_id);
    const payload = candidates.map((candidate) => ({ eventId: candidate.event.id, title: candidate.event.title, score: candidate.match.score, method: candidate.match.method, relationType: candidate.relationType }));
    if (existing) {
      this.run("UPDATE event_review_items SET event_id=?,reason=?,candidates_json=?,status='open',resolved_at=NULL WHERE id=?", candidates[0]?.event?.id || null, reason, JSON.stringify(payload), existing.id);
      return { review: true, reviewId: existing.id, evidenceId: evidence.evidence_id };
    }
    const info = this.run(
      'INSERT INTO event_review_items(evidence_id,event_id,reason,candidates_json,status,created_at) VALUES(?,?,?,?,?,?)',
      evidence.evidence_id, candidates[0]?.event?.id || null, reason, JSON.stringify(payload), 'open', nowIso(),
    );
    return { review: true, reviewId: Number(info.lastInsertRowid), evidenceId: evidence.evidence_id };
  }
  createEvent(report, evidence, now) {
    const id = uid('E');
    const snapshot = parseJson(evidence.snapshot_json, {});
    const title = buildEventTitle({ ...report, whoLabel: report.whoLabel || report.whoKey });
    const prior = this.get(
      "SELECT id FROM tracked_events WHERE status='active' AND who_key=? AND object_key=? AND occurrence_key<>? ORDER BY COALESCE(last_progress_at,last_seen_at,created_at) DESC LIMIT 1",
      report.whoKey || '', report.objectKey || '', report.timeWindow || '',
    );
    const related = prior ? [prior.id] : [];
    const observedAt = evidence.observed_at || nowIso();
    this.run(
      `INSERT INTO tracked_events(id,title,who_key,action_type,object_key,occurrence_key,event_key,status,event_rev,fact_rev,first_seen_at,last_seen_at,last_progress_at,created_at,updated_at,normalized_json,related_event_ids_json,aliases_json,rule_version)
       VALUES(?,?,?,?,?,?,?,'active',0,0,?,?,?,?,?,?,?,?,?)`,
      id, title, report.whoKey || '', report.actionType || '其他', report.objectKey || '', report.timeWindow || '', report.eventKey || '',
      observedAt, observedAt, null, nowIso(), nowIso(), JSON.stringify(report), JSON.stringify(related), '[]', ALGORITHM_VERSION,
    );
    this.linkAutoTopic(id, report, now);
    this.syncEventTerms(id, report);
    return this.get('SELECT * FROM tracked_events WHERE id=?', id);
  }
  syncEventTerms(eventId, report) {
    const terms = uniq([
      report.eventKey, report.whoKey, report.objectKey, report.triggerKey,
      ...(Array.isArray(report.entityKeys) ? report.entityKeys : []),
      ...(Array.isArray(report.keywords) ? report.keywords : []),
    ].map((value) => String(value ?? '').trim().toLowerCase()).filter((value) => value && value.length <= 200)).slice(0, 80);
    for (const term of terms) {
      const kind = term === String(report.eventKey || '').toLowerCase() ? 'event_key'
        : term === String(report.whoKey || '').toLowerCase() ? 'who'
          : term === String(report.objectKey || '').toLowerCase() ? 'object'
            : term === String(report.triggerKey || '').toLowerCase() ? 'trigger' : 'entity';
      this.run('INSERT OR IGNORE INTO tracked_event_terms(event_id,term,kind) VALUES(?,?,?)', eventId, term, kind);
    }
    if (report.eventKey) this.run("UPDATE tracked_events SET event_key=? WHERE id=? AND event_key=''", report.eventKey, eventId);
  }
  linkAutoTopic(eventId, report, now = Date.now()) {
    const key = String(report.whoKey || report.objectLabel || '').trim();
    if (!key) return null;
    let topic = this.get('SELECT * FROM event_topics WHERE name=?', key);
    if (!topic) {
      const id = uid('topic');
      this.run('INSERT INTO event_topics(id,name,aliases_json,description,created_at,updated_at) VALUES(?,?,?,?,?,?)', id, key, '[]', `自动按照主体「${key}」归纳的话题`, nowIso(), nowIso());
      topic = this.get('SELECT * FROM event_topics WHERE id=?', id);
    }
    this.run('INSERT OR IGNORE INTO event_topic_links(topic_id,event_id,created_at) VALUES(?,?,?)', topic.id, eventId, nowIso());
    return topic;
  }
  addClaimSource(claimId, evidence, stance, spec) {
    const snapshot = parseJson(evidence.snapshot_json, {});
    const originGroup = () => { try { return new URL(snapshot.canonicalUrl || snapshot.url || '').hostname.toLowerCase(); } catch { return snapshot.sourceKey || snapshot.sourceName || evidence.source_key || 'unknown'; } };
    // 同内容跨源转载共享一个内容摘要，不按转载次数放大独立来源数。
    const group = evidence.content_hash || originGroup();
    this.run(
      'INSERT OR IGNORE INTO event_claim_sources(claim_id,evidence_id,stance,excerpt,locator,origin_group,created_at) VALUES(?,?,?,?,?,?,?)',
      claimId, evidence.evidence_id, stance, clip(spec.excerpt || '', 500), spec.locator || '', group, nowIso(),
    );
  }
  isCorrection(evidence, event, latestClaim) {
    const snapshot = parseJson(evidence.snapshot_json, {});
    const text = `${snapshot.title || ''} ${snapshot.summary || ''}`;
    if (/更正|纠正|修正|澄清|撤回|致歉|撤销|撤下|correction|corrected/i.test(text)) return true;
    if (evidence.prior_evidence_id) {
      const prior = this.get('SELECT canonical_url,content_hash FROM event_evidence WHERE evidence_id=?', evidence.prior_evidence_id);
      if (prior?.canonical_url && prior.canonical_url === evidence.canonical_url && prior.content_hash !== evidence.content_hash) return true;
    }
    if (evidence.canonical_url) {
      const rows = this.all(
        `SELECT e.canonical_url,e.content_hash FROM event_claim_sources s JOIN event_evidence e ON e.evidence_id=s.evidence_id WHERE s.claim_id=?`, latestClaim.claim_id,
      );
      if (rows.some((row) => row.canonical_url && row.canonical_url === evidence.canonical_url && row.content_hash !== evidence.content_hash)) return true;
    }
    return false;
  }
  findNodeForClaim(eventId, claimId) {
    const row = this.get("SELECT node_id FROM event_timeline WHERE event_id=? AND claim_ids_json LIKE ? ORDER BY occurred_at DESC,node_id DESC LIMIT 1", eventId, `%${claimId}%`);
    return row?.node_id || null;
  }
  attachEvidence(event, evidence, report, { method = 'structured', score = 0, relationType = 'UNRELATED', first = false, now = Date.now() } = {}) {
    return this.tx(() => {
      const current = this.get('SELECT * FROM tracked_events WHERE id=?', event.id);
      if (!current || current.status !== 'active') throw httpError(409, '事件状态已变化');
      const snapshot = parseJson(evidence.snapshot_json, {});
      const isFirst = Boolean(first) || !this.get('SELECT 1 FROM event_evidence_links WHERE event_id=? AND valid_to IS NULL LIMIT 1', current.id);
      const specs = extractClaims(snapshot, report);
      const time = timeForEvidence(evidence, snapshot);
      const previousNodes = this.all('SELECT node_id,occurred_at FROM event_timeline WHERE event_id=? ORDER BY occurred_at DESC,node_id DESC', current.id);
      // 旧批次来源且无发布日期的报道按补录处理：保留时间线，但不得当作今天的新进展/新事实增量。
      const historicalBackfill = (time.backfillSource && previousNodes.length > 0) || (previousNodes.length > 0 && new Date(time.occurredAt).getTime() < new Date(previousNodes[0].occurred_at).getTime());
      let claimChanged = false, correction = false, dispute = false, progressive = false;
      const touchedClaims = [];
      let priorNodeForCorrection = null;
      for (const spec of specs) {
        const open = this.all(
          "SELECT * FROM event_claims WHERE event_id=? AND predicate=? AND scope=? AND unit=? AND status NOT IN ('superseded','retracted') ORDER BY observed_at DESC,claim_id DESC",
          current.id, spec.predicate, spec.scope, spec.unit,
        );
        let same = open.find((claim) => claim.value === spec.value);
        if (!same && historicalBackfill) {
          same = this.get(
            "SELECT * FROM event_claims WHERE event_id=? AND predicate=? AND scope=? AND unit=? AND value=? ORDER BY observed_at DESC,claim_id DESC LIMIT 1",
            current.id, spec.predicate, spec.scope, spec.unit, spec.value,
          ) || null;
        }
        if (same) {
          const beforeOrigins = this.get('SELECT count(DISTINCT origin_group) AS count FROM event_claim_sources WHERE claim_id=?', same.claim_id)?.count || 0;
          this.addClaimSource(same.claim_id, evidence, 'supports', spec);
          const afterOrigins = this.get('SELECT count(DISTINCT origin_group) AS count FROM event_claim_sources WHERE claim_id=?', same.claim_id)?.count || 0;
          if (!historicalBackfill && same.status === 'source_statement' && beforeOrigins < 2 && afterOrigins >= 2) {
            this.run("UPDATE event_claims SET status='verified',updated_at=? WHERE claim_id=?", nowIso(), same.claim_id);
            claimChanged = true;
          }
          touchedClaims.push(same.claim_id);
          continue;
        }
        if (historicalBackfill) continue;
        const latest = open[0] || null;
        const claimId = uid('claim');
        if (latest) {
          const progressiveClaim = /^(model_release|feature|open_source|funding|acquisition|policy|benchmark:|response)/.test(spec.predicate);
          if (progressiveClaim) {
            // 版本/功能/融资/政策/评测等可发展事实：新值作为新进展保留，不把旧报道标成争议或已撤回。
            progressive = true; claimChanged = true;
            this.run(
              "INSERT INTO event_claims(claim_id,event_id,subject,predicate,value,unit,scope,effective_at,status,supersedes_id,observed_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
              claimId, current.id, spec.subject, spec.predicate, spec.value, spec.unit, spec.scope, spec.effectiveAt, 'source_statement', null, evidence.observed_at, nowIso(),
            );
            this.addClaimSource(claimId, evidence, 'states', spec);
          } else if (this.isCorrection(evidence, current, latest)) {
            correction = true; claimChanged = true;
            priorNodeForCorrection = this.findNodeForClaim(current.id, latest.claim_id) || priorNodeForCorrection;
            this.run("UPDATE event_claims SET status='superseded',updated_at=? WHERE event_id=? AND predicate=? AND scope=? AND unit=? AND status NOT IN ('superseded','retracted')", nowIso(), current.id, spec.predicate, spec.scope, spec.unit);
            this.run(
              "INSERT INTO event_claims(claim_id,event_id,subject,predicate,value,unit,scope,effective_at,status,supersedes_id,observed_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
              claimId, current.id, spec.subject, spec.predicate, spec.value, spec.unit, spec.scope, spec.effectiveAt, 'source_statement', latest.claim_id, evidence.observed_at, nowIso(),
            );
            this.addClaimSource(claimId, evidence, 'corrects', spec);
          } else {
            dispute = true; claimChanged = true;
            this.run("UPDATE event_claims SET status='disputed',updated_at=? WHERE event_id=? AND predicate=? AND scope=? AND unit=? AND status NOT IN ('superseded','retracted')", nowIso(), current.id, spec.predicate, spec.scope, spec.unit);
            this.run(
              "INSERT INTO event_claims(claim_id,event_id,subject,predicate,value,unit,scope,effective_at,status,supersedes_id,observed_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
              claimId, current.id, spec.subject, spec.predicate, spec.value, spec.unit, spec.scope, spec.effectiveAt, 'disputed', null, evidence.observed_at, nowIso(),
            );
            this.addClaimSource(claimId, evidence, 'disputes', spec);
          }
        } else {
          claimChanged = true;
          this.run(
            "INSERT INTO event_claims(claim_id,event_id,subject,predicate,value,unit,scope,effective_at,status,supersedes_id,observed_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            claimId, current.id, spec.subject, spec.predicate, spec.value, spec.unit, spec.scope, spec.effectiveAt, 'source_statement', null, evidence.observed_at, nowIso(),
          );
          this.addClaimSource(claimId, evidence, 'states', spec);
        }
        touchedClaims.push(claimId);
      }
      let kind;
      if (isFirst) kind = 'first_report';
      else if (correction) kind = 'correction';
      else if (dispute) kind = 'dispute';
      else if (claimChanged) kind = 'progress';
      else if (relationType === 'SAME_STORY') kind = 'progress';
      else kind = 'source_added';
      if (historicalBackfill) kind = 'backfill_report';
      const latestNodeId = previousNodes[0]?.node_id || null;
      const isBackfill = historicalBackfill;
      let nodeId = null;
      if (kind !== 'source_added') {
        nodeId = uid('node');
        const priorNodeId = kind === 'correction' ? (priorNodeForCorrection || latestNodeId) : latestNodeId;
        const text = String(snapshot.title || evidence.title || '').slice(0, 300);
        const claimIds = touchedClaims.filter((claimId) => this.get('SELECT 1 FROM event_claims WHERE claim_id=? AND event_id=?', claimId, current.id));
        this.run(
          `INSERT INTO event_timeline(node_id,event_id,kind,occurred_at,time_precision,observed_at,fact_rev,change_key,prior_node_id,text,claim_ids_json,evidence_ids_json,is_backfill,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          nodeId, current.id, kind, time.occurredAt, time.precision, evidence.observed_at, current.fact_rev, `${evidence.evidence_id}:${kind}`, priorNodeId, text,
          JSON.stringify(uniq(claimIds)), JSON.stringify([evidence.evidence_id]), isBackfill ? 1 : 0, nowIso(),
        );
      }
      const linkRelation = isFirst ? 'primary' : kind === 'correction' ? 'correction' : kind === 'source_added' ? 'duplicate' : 'update';
      this.run(
        `INSERT INTO event_evidence_links(event_id,evidence_id,relation,method,score,reason_json,rule_version,valid_from,valid_to,created_at)
         VALUES(?,?,?,?,?,?,?,?,NULL,?)`,
        current.id, evidence.evidence_id, linkRelation, method || '', Number(score || 0), JSON.stringify({ relationType, kind, method, score, backfill: isBackfill }), ALGORITHM_VERSION, nowIso(), nowIso(),
      );
      const factChanged = isFirst || claimChanged;
      this.syncEventTerms(current.id, report);
      const factRev = Number(current.fact_rev || 0) + (factChanged ? 1 : 0);
      const observedAt = evidence.observed_at || nowIso();
      const lastSeen = !current.last_seen_at || observedAt > current.last_seen_at ? observedAt : current.last_seen_at;
      const progressAt = kind !== 'source_added' && !isBackfill && (!current.last_progress_at || time.occurredAt > current.last_progress_at) ? time.occurredAt : current.last_progress_at;
      this.run(
        'UPDATE tracked_events SET event_rev=event_rev+1,fact_rev=?,last_seen_at=?,last_progress_at=COALESCE(?,last_progress_at),updated_at=? WHERE id=?',
        factRev, lastSeen, progressAt || null, nowIso(), current.id,
      );
      let cardRev = this.get('SELECT MAX(card_rev) AS rev FROM event_card_versions WHERE event_id=?', current.id)?.rev || 0;
      if (factChanged) cardRev = this.generateCard(current.id, nowIso());
      const changeKind = isFirst ? 'new_event' : kind;
      const changePayload = { eventId: current.id, eventRev: Number(current.event_rev || 1) + 1, factRev, cardRev, evidenceId: evidence.evidence_id, occurredAt: time.occurredAt, timePrecision: time.precision, backfill: isBackfill, relationType };
      this.run(
        'INSERT INTO event_changes(event_id,kind,target_id,created_at,progress,payload_json) VALUES(?,?,?,?,?,?)',
        current.id, changeKind, evidence.evidence_id, nowIso(), kind === 'source_added' || historicalBackfill ? 0 : 1, JSON.stringify(changePayload),
      );
      return { evidenceId: evidence.evidence_id, eventId: current.id, kind: changeKind, factRev, cardRev, isBackfill };
    });
  }

  generateCard(eventId, createdAt = nowIso()) {
    const event = this.get('SELECT * FROM tracked_events WHERE id=?', eventId);
    if (!event) return 0;
    const claims = this.all('SELECT * FROM event_claims WHERE event_id=? ORDER BY observed_at,claim_id', eventId);
    const claimViews = [];
    for (const claim of claims) {
      const sources = this.all('SELECT evidence_id,stance,origin_group,excerpt,locator FROM event_claim_sources WHERE claim_id=? ORDER BY created_at', claim.claim_id);
      const originGroups = uniq(sources.map((source) => source.origin_group));
      claimViews.push({
        id: claim.claim_id, subject: claim.subject, predicate: claim.predicate, value: claim.value, unit: claim.unit, scope: claim.scope,
        status: claim.status, supersedesId: claim.supersedes_id, evidenceIds: uniq(sources.map((source) => source.evidence_id)),
        sourceCount: sources.length, independentSources: originGroups.length, sources,
      });
    }
    const facts = [], disputes = [], sourceStatements = [], unverified = [];
    for (const claim of claimViews) {
      if (['superseded', 'retracted'].includes(claim.status)) continue;
      if (claim.status === 'disputed') { disputes.push(claim); continue; }
      if (claim.status === 'verified' || claim.independentSources >= 2) facts.push({ ...claim, status: 'verified' });
      else { sourceStatements.push(claim); unverified.push({ claimId: claim.id, reason: '仅单一独立来源，待核实', value: claim.value, unit: claim.unit }); }
    }
    const nodes = this.all('SELECT * FROM event_timeline WHERE event_id=? ORDER BY occurred_at,node_id', eventId).map((node) => ({
      id: node.node_id, kind: node.kind, occurredAt: node.occurred_at, timePrecision: node.time_precision, observedAt: node.observed_at,
      factRev: node.fact_rev, priorNodeId: node.prior_node_id, text: node.text, claimIds: parseJson(node.claim_ids_json, []),
      evidenceIds: parseJson(node.evidence_ids_json, []), isBackfill: Boolean(node.is_backfill),
    }));
    const evidenceRows = this.all(
      `SELECT e.*,l.relation,l.method FROM event_evidence_links l JOIN event_evidence e ON e.evidence_id=l.evidence_id
       WHERE l.event_id=? AND l.valid_to IS NULL ORDER BY e.observed_at,e.evidence_id`, eventId,
    );
    const sources = evidenceRows.map((evidence) => ({
      evidenceId: evidence.evidence_id, originKey: evidence.origin_key, title: evidence.title, sourceName: evidence.source_name,
      url: evidence.canonical_url, publishedAt: evidence.published_at, observedAt: evidence.observed_at, relation: evidence.relation,
      method: evidence.method, contentHash: evidence.content_hash,
    }));
    const topics = this.all('SELECT t.id,t.name FROM event_topic_links l JOIN event_topics t ON t.id=l.topic_id WHERE l.event_id=? ORDER BY t.name', eventId);
    const works = this.worksForEvent(eventId);
    const relatedEventIds = parseJson(event.related_event_ids_json, []);
    const normalized = parseJson(event.normalized_json, {});
    const manifest = evidenceRows.map((evidence) => ({
      evidenceId: evidence.evidence_id, originKey: evidence.origin_key, title: evidence.title, sourceName: evidence.source_name,
      url: evidence.canonical_url, publishedAt: evidence.published_at, observedAt: evidence.observed_at, contentHash: evidence.content_hash,
    }));
    const inputHash = sha(JSON.stringify({
      title: event.title,
      claims: claims.map((claim) => [claim.claim_id, claim.value, claim.unit, claim.scope, claim.status, claim.supersedes_id]),
      timeline: nodes.map((node) => [node.id, node.kind, node.occurredAt, node.claimIds]),
      evidence: manifest.map((item) => [item.evidenceId, item.contentHash]),
      topics: topics.map((topic) => topic.id),
    }));
    const latest = this.get('SELECT * FROM event_card_versions WHERE event_id=? ORDER BY card_rev DESC LIMIT 1', eventId);
    if (latest && Number(latest.fact_rev) === Number(event.fact_rev) && latest.input_hash === inputHash) return Number(latest.card_rev);
    const cardRev = Number(latest?.card_rev || 0) + 1;
    const body = {
      eventId: event.id, eventRev: event.event_rev, factRev: event.fact_rev, cardRev, title: event.title,
      subject: normalized.whoLabel || normalized.whoKey || '', actionType: event.action_type, objectLabel: normalized.objectLabel || '',
      facts, disputes, sourceStatements, unverified, claims: claimViews, timeline: nodes, sources, topics, relatedEventIds, works,
      templateVersion: TEMPLATE_VERSION, generatedAt: createdAt,
      note: evidenceRows.length <= 1 ? '据该来源称，尚无独立来源交叉印证。' : '',
    };
    this.run(
      `INSERT INTO event_card_versions(event_id,card_rev,fact_rev,input_hash,template_version,body_json,evidence_manifest,review_state,created_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
      eventId, cardRev, event.fact_rev, inputHash, TEMPLATE_VERSION, JSON.stringify(body), JSON.stringify(manifest), 'template', createdAt,
    );
    return cardRev;
  }
  worksForEvent(eventId) {
    const candidates = this.all(
      `SELECT DISTINCT c.id,c.batch_id,c.candidate_id,c.hotspot_titles,c.thesis,c.status,c.created_at FROM event_batch_refs r
  JOIN candidate_hotspots ch ON ch.hotspot_id=r.hotspot_id JOIN candidates c ON c.id=ch.candidate_row_id WHERE r.event_id=?
       UNION
       SELECT DISTINCT c.id,c.batch_id,c.candidate_id,c.hotspot_titles,c.thesis,c.status,c.created_at FROM event_batch_refs r
       JOIN candidates c ON c.batch_id=r.batch_id AND c.hotspot_id=r.hotspot_id WHERE r.event_id=?
  LIMIT 100`, eventId, eventId,
    ).map((row) => ({ ...row, kind: 'candidate', kindLabel: '批次作品/候选' }));
    // 短帖来源快照记录 origin_kind='event'：直接反查事件，统一出现在事件“已有创作记录”，不修改事件事实时间线。
    const shortPosts = this.all(
      `SELECT p.id AS project_id, p.label AS title, p.created_at, p.archived_at, GROUP_CONCAT(DISTINCT v.channel) AS channels
       FROM short_post_sources s JOIN short_post_projects p ON p.id=s.project_id
       LEFT JOIN short_post_variants v ON v.project_id=p.id
       WHERE s.origin_kind='event' AND s.origin_id=? GROUP BY p.id ORDER BY p.created_at DESC LIMIT 100`, eventId,
    ).map((row) => ({ id: `short:${row.project_id}`, kind: 'short_post', kindLabel: '短帖项目', projectId: row.project_id, title: row.title || '未命名短帖', channels: row.channels ? String(row.channels).split(',') : [], status: row.archived_at ? 'archived' : 'draft', created_at: row.created_at ? new Date(Number(row.created_at)).toISOString() : null }));
    return [...shortPosts, ...candidates];
  }

  resolveEventId(eventId) {
    let id = String(eventId || '');
    for (let index = 0; index < 8; index += 1) {
      const redirect = this.get('SELECT new_event_id FROM event_redirects WHERE old_event_id=?', id);
      if (!redirect) break;
      id = redirect.new_event_id;
    }
    return id;
  }
  getEvent(eventId) {
    const id = this.resolveEventId(eventId);
    const row = this.get('SELECT * FROM tracked_events WHERE id=?', id);
    if (!row) return null;
    const normalized = parseJson(row.normalized_json, {});
    return {
      ...row,
      canonicalId: id !== String(eventId) ? id : null,
      normalized,
      relatedEventIds: parseJson(row.related_event_ids_json, []),
      aliases: parseJson(row.aliases_json, []),
    };
  }
  listEvents({ q = '', topicId = '', followed = '', status = '', since = '', cursor = '', limit = 30 } = {}) {
    const size = Math.min(100, Math.max(1, Number(limit) || 30));
    const where = ["e.status NOT IN ('merged')"], params = [];
    if (status) { where.push('e.status=?'); params.push(status); } else where.push("e.status='active'");
    if (topicId) { where.push('EXISTS (SELECT 1 FROM event_topic_links tl WHERE tl.topic_id=? AND tl.event_id=e.id)'); params.push(topicId); }
    if (followed === '1' || followed === 'true') {
      where.push("EXISTS (SELECT 1 FROM event_follows f WHERE f.account_id=? AND f.object_type='event' AND f.object_id=e.id)");
      params.push(ACCOUNT_ID);
    }
    if (since) { const sinceIso = new Date(Number(since) || since).toISOString(); where.push('COALESCE(e.last_progress_at,e.last_seen_at,e.created_at)>=?'); params.push(sinceIso); }
    if (q) {
      where.push("(instr(lower(e.title),lower(?))>0 OR instr(lower(e.normalized_json),lower(?))>0 OR EXISTS (SELECT 1 FROM event_evidence_links l JOIN event_evidence ev ON ev.evidence_id=l.evidence_id WHERE l.event_id=e.id AND l.valid_to IS NULL AND (instr(lower(ev.title),lower(?))>0 OR instr(lower(ev.snapshot_json),lower(?))>0)))");
      params.push(q, q, q, q);
    }
    if (cursor) {
      const cursorRow = this.get('SELECT last_progress_at,last_seen_at,created_at,id FROM tracked_events WHERE id=?', cursor);
      if (cursorRow) {
        const sort = cursorRow.last_progress_at || cursorRow.last_seen_at || cursorRow.created_at;
        where.push("(COALESCE(e.last_progress_at,e.last_seen_at,e.created_at)<? OR (COALESCE(e.last_progress_at,e.last_seen_at,e.created_at)=? AND e.id<?))");
        params.push(sort, sort, cursorRow.id);
      }
    }
    const rows = this.all(`SELECT e.* FROM tracked_events e WHERE ${where.join(' AND ')} ORDER BY COALESCE(e.last_progress_at,e.last_seen_at,e.created_at) DESC,e.id DESC LIMIT ?`, ...params, size + 1);
    const nextCursor = rows.length > size ? rows[size - 1].id : null;
    const items = rows.slice(0, size).map((row) => this.eventSummary(row));
    return { items, nextCursor };
  }
  eventSummary(row) {
    const claims = this.all('SELECT status,count(*) AS count FROM event_claims WHERE event_id=? GROUP BY status', row.id);
    const countOf = (status) => claims.filter((claim) => claim.status === status).reduce((total, claim) => total + Number(claim.count), 0);
    const evidenceCount = this.get(
      "SELECT count(DISTINCT COALESCE(e.content_hash,e.evidence_id)) AS count FROM event_evidence_links l JOIN event_evidence e ON e.evidence_id=l.evidence_id WHERE l.event_id=? AND l.valid_to IS NULL",
      row.id,
    )?.count || 0;
    const linkedEvidenceCount = this.get('SELECT count(*) AS count FROM event_evidence_links WHERE event_id=? AND valid_to IS NULL', row.id)?.count || 0;
    const latestCard = this.get('SELECT card_rev,fact_rev,created_at FROM event_card_versions WHERE event_id=? ORDER BY card_rev DESC LIMIT 1', row.id);
    const normalized = parseJson(row.normalized_json, {});
    const topics = this.all('SELECT t.id,t.name FROM event_topic_links l JOIN event_topics t ON t.id=l.topic_id WHERE l.event_id=? ORDER BY t.name', row.id);
    return {
      id: row.id, title: row.title, whoKey: row.who_key, actionType: row.action_type, objectKey: row.object_key,
      occurrenceKey: row.occurrence_key, status: row.status, eventRev: row.event_rev, factRev: row.fact_rev,
      firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at, lastProgressAt: row.last_progress_at, createdAt: row.created_at, updatedAt: row.updated_at,
      cardRev: latestCard?.card_rev || 0, cardAt: latestCard?.created_at || null, evidenceCount: linkedEvidenceCount,
      independentSources: evidenceCount, disputedCount: countOf('disputed'), unverifiedCount: countOf('source_statement'),
      followed: Boolean(this.get("SELECT 1 FROM event_follows WHERE account_id=? AND object_type='event' AND object_id=?", ACCOUNT_ID, row.id)),
      topics, normalized,
    };
  }
  eventDetail(eventId) {
    const event = this.getEvent(eventId);
    if (!event) return null;
    const card = this.get('SELECT * FROM event_card_versions WHERE event_id=? ORDER BY card_rev DESC LIMIT 1', event.id);
    const links = this.all(
      `SELECT l.link_id,l.relation,l.method,l.score,l.reason_json,l.rule_version,l.valid_from,l.valid_to,e.*
       FROM event_evidence_links l JOIN event_evidence e ON e.evidence_id=l.evidence_id WHERE l.event_id=? ORDER BY e.observed_at,l.link_id`, event.id,
    ).map((row) => ({ ...row, snapshot: parseJson(row.snapshot_json, {}), reason: parseJson(row.reason_json, {}) }));
    const claims = this.all('SELECT * FROM event_claims WHERE event_id=? ORDER BY observed_at,claim_id', event.id).map((claim) => ({
      ...claim, sources: this.all('SELECT evidence_id,stance,excerpt,locator,origin_group FROM event_claim_sources WHERE claim_id=?', claim.claim_id),
    }));
    const reviews = this.all("SELECT id,evidence_id,reason,candidates_json FROM event_review_items WHERE event_id=? AND status='open'", event.id);
    const topics = this.all('SELECT t.* FROM event_topic_links l JOIN event_topics t ON t.id=l.topic_id WHERE l.event_id=? ORDER BY t.name', event.id)
      .map((topic) => ({ ...topic, aliases: parseJson(topic.aliases_json, []) }));
    const aliases = event.aliases;
    let currentCard = null;
    if (card) {
      const body = parseJson(card.body_json, {});
      const liveClaims = claims.map((claim) => {
        const originGroups = uniq(claim.sources.map((source) => source.origin_group));
        return {
          id: claim.claim_id, subject: claim.subject, predicate: claim.predicate, value: claim.value, unit: claim.unit, scope: claim.scope,
          status: claim.status, supersedesId: claim.supersedes_id, evidenceIds: uniq(claim.sources.map((source) => source.evidence_id)),
          sourceCount: claim.sources.length, independentSources: originGroups.length, sources: claim.sources,
        };
      });
      const facts = [], disputes = [], sourceStatements = [], unverified = [];
      for (const claim of liveClaims) {
        if (['superseded', 'retracted'].includes(claim.status)) continue;
        if (claim.status === 'disputed') { disputes.push(claim); continue; }
        if (claim.status === 'verified' || claim.independentSources >= 2) facts.push({ ...claim, status: 'verified' });
        else { sourceStatements.push(claim); unverified.push({ claimId: claim.id, reason: '仅单一独立来源，待核实', value: claim.value, unit: claim.unit }); }
      }
      const liveSources = links.filter((link) => link.valid_to === null).map((evidence) => ({
        evidenceId: evidence.evidence_id, originKey: evidence.origin_key, title: evidence.title, sourceName: evidence.source_name,
        url: evidence.canonical_url, publishedAt: evidence.published_at, observedAt: evidence.observed_at, relation: evidence.relation,
        method: evidence.method, contentHash: evidence.content_hash,
      }));
      const liveNodes = this.all('SELECT * FROM event_timeline WHERE event_id=? ORDER BY occurred_at,node_id', event.id).map((node) => ({
        id: node.node_id, kind: node.kind, occurredAt: node.occurred_at, timePrecision: node.time_precision, observedAt: node.observed_at,
        factRev: node.fact_rev, priorNodeId: node.prior_node_id, text: node.text, claimIds: parseJson(node.claim_ids_json, []),
        evidenceIds: parseJson(node.evidence_ids_json, []), isBackfill: Boolean(node.is_backfill),
      }));
      currentCard = {
        ...body, claims: liveClaims, facts, disputes, sourceStatements, unverified, sources: liveSources, timeline: liveNodes,
        topics: topics.map((topic) => ({ id: topic.id, name: topic.name })),
        relatedEventIds: event.relatedEventIds, works: this.worksForEvent(event.id),
        note: liveSources.length <= 1 ? '据该来源称，尚无独立来源交叉印证。' : '',
      };
    }
    return {
      event: this.eventSummary(this.get('SELECT * FROM tracked_events WHERE id=?', event.id)),
      canonicalId: event.canonicalId, title: event.title, eventRev: event.event_rev, factRev: event.fact_rev, cardRev: card?.card_rev || 0,
      card: card ? { ...card, body: parseJson(card.body_json, {}), evidenceManifest: parseJson(card.evidence_manifest, []) } : null,
      currentCard,
      evidence: links, claims, reviews, topics, aliases, relatedEventIds: event.relatedEventIds,
      works: this.worksForEvent(event.id),
      reviewItems: reviews.map((review) => ({ id: review.id, evidenceId: review.evidence_id, reason: review.reason, candidates: parseJson(review.candidates_json, []) })),
    };
  }
  eventTimeline(eventId, { limit = 50, cursor = '' } = {}) {
    const event = this.getEvent(eventId);
    if (!event) throw httpError(404, '事件不存在');
    const size = Math.min(100, Math.max(1, Number(limit) || 50));
    const where = ['event_id=?'], params = [event.id];
    if (cursor) {
      const node = this.get('SELECT occurred_at,node_id FROM event_timeline WHERE node_id=? AND event_id=?', cursor, event.id);
      if (node) { where.push('(occurred_at>? OR (occurred_at=? AND node_id>?))'); params.push(node.occurred_at, node.occurred_at, node.node_id); }
    }
    const rows = this.all(`SELECT * FROM event_timeline WHERE ${where.join(' AND ')} ORDER BY occurred_at,node_id LIMIT ?`, ...params, size + 1);
    const nextCursor = rows.length > size ? rows[size - 1].node_id : null;
    return {
      eventId: event.id, eventRev: event.event_rev,
      items: rows.slice(0, size).map((row) => ({
        id: row.node_id, kind: row.kind, occurredAt: row.occurred_at, timePrecision: row.time_precision, observedAt: row.observed_at,
        factRev: row.fact_rev, changeKey: row.change_key, priorNodeId: row.prior_node_id, text: row.text,
        claimIds: parseJson(row.claim_ids_json, []), evidenceIds: parseJson(row.evidence_ids_json, []), isBackfill: Boolean(row.is_backfill),
      })),
      nextCursor,
    };
  }
  eventCard(eventId, rev, compareRev = null) {
    const event = this.getEvent(eventId);
    if (!event) throw httpError(404, '事件不存在');
    const card = this.get('SELECT * FROM event_card_versions WHERE event_id=? AND card_rev=?', event.id, Number(rev));
    if (!card) throw httpError(404, '卡片版本不存在');
    const latestRev = this.get('SELECT MAX(card_rev) AS rev FROM event_card_versions WHERE event_id=?', event.id)?.rev || 0;
    const out = { ...card, body: parseJson(card.body_json, {}), evidenceManifest: parseJson(card.evidence_manifest, []), stale: Number(rev) < Number(latestRev) };
    if (compareRev != null && compareRev !== '') {
      const other = this.get('SELECT * FROM event_card_versions WHERE event_id=? AND card_rev=?', event.id, Number(compareRev));
      if (!other) throw httpError(404, '对比卡片版本不存在');
      const left = out.body, right = parseJson(other.body_json, {});
      out.compare = {
        withRev: Number(compareRev),
        addedClaims: (left.claims || []).filter((claim) => !(right.claims || []).some((old) => old.id === claim.id)),
        removedClaims: (right.claims || []).filter((claim) => !(left.claims || []).some((old) => old.id === claim.id)),
        changedClaims: (left.claims || []).filter((claim) => { const old = (right.claims || []).find((item) => item.id === claim.id); return old && old.status !== claim.status; }),
      };
    }
    return out;
  }
  listReviews({ status = 'open', limit = 50 } = {}) {
    const rows = this.all('SELECT * FROM event_review_items WHERE status=? ORDER BY created_at,id LIMIT ?', status, Math.min(100, Math.max(1, Number(limit) || 50)));
    return {
      items: rows.map((row) => {
        const evidence = this.get('SELECT * FROM event_evidence WHERE evidence_id=?', row.evidence_id);
        return {
          id: row.id, evidenceId: row.evidence_id, eventId: row.event_id, reason: row.reason, status: row.status, createdAt: row.created_at,
          candidates: parseJson(row.candidates_json, []),
          evidence: evidence ? { evidenceId: evidence.evidence_id, title: evidence.title, sourceName: evidence.source_name, canonicalUrl: evidence.canonical_url, publishedAt: evidence.published_at, observedAt: evidence.observed_at, snapshot: parseJson(evidence.snapshot_json, {}) } : null,
        };
      }),
    };
  }
  metrics() {
    const jobs = this.all('SELECT state,count(*) AS count,MIN(created_at) AS oldest FROM event_jobs GROUP BY state');
    const jobMap = Object.fromEntries(jobs.map((job) => [job.state, job.count]));
    const oldest = this.get("SELECT MIN(created_at) AS oldest FROM event_jobs WHERE state IN ('pending','retry')")?.oldest || null;
    const cards = this.get('SELECT count(*) AS count FROM event_card_versions')?.count || 0;
    const events = this.get("SELECT count(*) AS count FROM tracked_events WHERE status='active'")?.count || 0;
    const reviews = this.get("SELECT count(*) AS count FROM event_review_items WHERE status='open'")?.count || 0;
    // 只统计实时事件变更驱动的最新卡，且窗口限定最近 7 天；历史回填和主动人工纠正不计入实时卡片延迟。
    const cardLatency = this.all(
      `SELECT CAST((julianday(c.created_at)-julianday(ev.observed_at))*86400000 AS INTEGER) AS ms
       FROM event_changes ch
       JOIN event_card_versions c ON c.event_id=ch.event_id AND c.card_rev=CAST(json_extract(ch.payload_json,'$.cardRev') AS INTEGER)
       JOIN event_evidence ev ON ev.evidence_id=json_extract(ch.payload_json,'$.evidenceId')
       WHERE ch.progress=1 AND COALESCE(json_extract(ch.payload_json,'$.backfill'),0)=0
         AND c.card_rev=(SELECT MAX(card_rev) FROM event_card_versions WHERE event_id=ch.event_id)
         AND c.created_at>=?`,
      new Date(Date.now() - 7 * 86400000).toISOString(),
    )
      .map((row) => Number(row.ms)).filter(Number.isFinite).sort((a, b) => a - b);
    const p95 = cardLatency.length ? cardLatency[Math.min(cardLatency.length - 1, Math.ceil(cardLatency.length * 0.95) - 1)] : null;
    return {
      events, cards, reviews, backlog: jobMap, oldestPendingAt: oldest, oldestWaitSec: oldest ? Math.max(0, Math.round((Date.now() - Number(oldest)) / 1000)) : 0,
      cardLatencyP95Ms: p95, cardLatencyWindowDays: 7, cardLatencySampleSize: cardLatency.length,
      modelBudget: { enabled: false, calls: 0, tokens: 0 }, lastError: this.lastError,
      algorithmVersion: ALGORITHM_VERSION, templateVersion: TEMPLATE_VERSION,
    };
  }

  // ---------- 话题 ----------
  listTopics() {
    return { items: this.all('SELECT * FROM event_topics ORDER BY name').map((topic) => ({ ...topic, aliases: parseJson(topic.aliases_json, []), eventIds: this.all('SELECT event_id FROM event_topic_links WHERE topic_id=?', topic.id).map((row) => row.event_id), followed: Boolean(this.get("SELECT 1 FROM event_follows WHERE account_id=? AND object_type='topic' AND object_id=?", ACCOUNT_ID, topic.id)) })) };
  }
  createTopic(input = {}) {
    const name = String(input.name || '').trim();
    if (!name) throw httpError(422, '话题名称不能为空');
    if (this.get('SELECT 1 FROM event_topics WHERE name=?', name)) throw httpError(409, '话题名称已存在');
    const id = uid('topic');
    const now = nowIso();
    this.run('INSERT INTO event_topics(id,name,aliases_json,description,created_at,updated_at) VALUES(?,?,?,?,?,?)', id, name, JSON.stringify(Array.isArray(input.aliases) ? input.aliases.map(String) : []), String(input.description || ''), now, now);
    if (Array.isArray(input.eventIds)) this.updateTopic(id, { eventIds: input.eventIds, expectedVersions: input.expectedVersions || {} });
    return this.getTopic(id);
  }
  getTopic(id) {
    const topic = this.get('SELECT * FROM event_topics WHERE id=?', id);
    if (!topic) return null;
    return { ...topic, aliases: parseJson(topic.aliases_json, []), eventIds: this.all('SELECT event_id FROM event_topic_links WHERE topic_id=?', id).map((row) => row.event_id) };
  }
  updateTopic(id, input = {}) {
    const topic = this.get('SELECT * FROM event_topics WHERE id=?', id);
    if (!topic) throw httpError(404, '话题不存在');
    const now = nowIso();
    return this.tx(() => {
      if (input.name !== undefined) {
        const name = String(input.name).trim(); if (!name) throw httpError(422, '话题名称不能为空');
        const duplicate = this.get('SELECT id FROM event_topics WHERE name=? AND id<>?', name, id);
        if (duplicate) throw httpError(409, '话题名称已存在');
        this.run('UPDATE event_topics SET name=?,updated_at=? WHERE id=?', name, now, id);
      }
      if (input.aliases !== undefined) this.run('UPDATE event_topics SET aliases_json=?,updated_at=? WHERE id=?', JSON.stringify(uniq((Array.isArray(input.aliases) ? input.aliases : []).map(String))), now, id);
      if (input.description !== undefined) this.run('UPDATE event_topics SET description=?,updated_at=? WHERE id=?', String(input.description || ''), now, id);
      const linkIds = input.linkEventIds || input.eventIds || [];
      const unlinkIds = input.unlinkEventIds || [];
      for (const eventId of linkIds) {
        const event = this.get('SELECT * FROM tracked_events WHERE id=?', eventId);
        if (!event) throw httpError(404, `事件不存在：${eventId}`);
        const expected = input.expectedVersions?.[eventId];
        if (expected !== undefined && Number(expected) !== Number(event.event_rev)) throw httpError(409, `事件版本已变化：${eventId}`, { code: 'VERSION_CONFLICT' });
        this.run('INSERT OR IGNORE INTO event_topic_links(topic_id,event_id,created_at) VALUES(?,?,?)', id, eventId, now);
      }
      for (const eventId of unlinkIds) {
        this.run('DELETE FROM event_topic_links WHERE topic_id=? AND event_id=?', id, eventId);
      }
      return this.getTopic(id);
    });
  }

  // ---------- 关注与更新 ----------
  latestSeq() { return Number(this.get('SELECT COALESCE(MAX(seq),0) AS seq FROM event_changes')?.seq || 0); }
  follow(objectType, objectId, input = {}) {
    if (!['event', 'topic'].includes(objectType)) throw httpError(422, '仅支持关注事件或话题');
    const exists = objectType === 'event' ? this.get("SELECT id FROM tracked_events WHERE id=? AND status='active'", objectId) : this.get('SELECT id FROM event_topics WHERE id=?', objectId);
    if (!exists) throw httpError(404, '关注对象不存在');
    const now = nowIso();
    const existing = this.get('SELECT * FROM event_follows WHERE account_id=? AND object_type=? AND object_id=?', ACCOUNT_ID, objectType, objectId);
    if (!existing) {
      const seq = input.seq != null ? Math.min(this.latestSeq(), Math.max(0, Number(input.seq) || 0)) : this.latestSeq();
      this.run('INSERT INTO event_follows(account_id,object_type,object_id,follow_seq,created_at,updated_at) VALUES(?,?,?,?,?,?)', ACCOUNT_ID, objectType, objectId, seq, now, now);
    }
    return this.get('SELECT * FROM event_follows WHERE account_id=? AND object_type=? AND object_id=?', ACCOUNT_ID, objectType, objectId);
  }
  unfollow(objectType, objectId) {
    this.run('DELETE FROM event_follows WHERE account_id=? AND object_type=? AND object_id=?', ACCOUNT_ID, objectType, objectId);
    return { ok: true };
  }
  followedEventIds() {
    const direct = this.all("SELECT object_id FROM event_follows WHERE account_id=? AND object_type='event'", ACCOUNT_ID).map((row) => row.object_id);
    const viaTopics = this.all("SELECT DISTINCT l.event_id FROM event_follows f JOIN event_topic_links l ON l.topic_id=f.object_id WHERE f.account_id=? AND f.object_type='topic'", ACCOUNT_ID).map((row) => row.event_id);
    return uniq([...direct, ...viaTopics]);
  }
  updates({ since = 0, limit = 100 } = {}) {
    const size = Math.min(200, Math.max(1, Number(limit) || 100));
    const ids = this.followedEventIds();
    if (!ids.length) return { items: [], nextSeq: Number(since) || 0, latestSeq: this.latestSeq(), follows: this.listFollows() };
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.all(`SELECT * FROM event_changes WHERE seq>? AND event_id IN (${placeholders}) ORDER BY seq LIMIT ?`, Number(since) || 0, ...ids, size);
    const items = rows.map((row) => {
      const event = this.get('SELECT id,title,event_rev,fact_rev FROM tracked_events WHERE id=?', row.event_id);
      return { seq: row.seq, eventId: row.event_id, eventTitle: event?.title || row.event_id, kind: row.kind, targetId: row.target_id, createdAt: row.created_at, progress: Boolean(row.progress), payload: parseJson(row.payload_json, {}) };
    });
    return { items, nextSeq: items.at(-1)?.seq || Number(since) || 0, latestSeq: this.latestSeq(), follows: this.listFollows() };
  }
  listFollows() {
    return this.all('SELECT * FROM event_follows WHERE account_id=? ORDER BY object_type,object_id', ACCOUNT_ID).map((follow) => {
      let title = follow.object_id;
      if (follow.object_type === 'event') title = this.get('SELECT title FROM tracked_events WHERE id=?', follow.object_id)?.title || follow.object_id;
      else title = this.get('SELECT name FROM event_topics WHERE id=?', follow.object_id)?.name || follow.object_id;
      const changes = follow.object_type === 'event'
        ? this.get('SELECT count(*) AS count FROM event_changes WHERE event_id=? AND seq>?', follow.object_id, follow.follow_seq)?.count || 0
        : this.get('SELECT count(*) AS count FROM event_changes c JOIN event_topic_links l ON l.event_id=c.event_id WHERE l.topic_id=? AND c.seq>?', follow.object_id, follow.follow_seq)?.count || 0;
      return { ...follow, title, unread: changes };
    });
  }
  markRead(input = {}) {
    const latest = this.latestSeq();
    const items = Array.isArray(input.items) ? input.items : [{ objectType: input.objectType || input.kind, objectId: input.objectId || input.id, seq: input.seq }];
    return this.tx(() => {
      let updated = 0;
      for (const item of items) {
        const type = item.objectType; const id = item.objectId; const seq = Number(item.seq);
        if (!['event', 'topic'].includes(type) || !id || !Number.isFinite(seq)) throw httpError(422, '已读参数无效');
        const follow = this.get('SELECT * FROM event_follows WHERE account_id=? AND object_type=? AND object_id=?', ACCOUNT_ID, type, id);
        if (!follow) throw httpError(404, '尚未关注该对象');
        const target = Math.min(latest, Math.max(0, Math.floor(seq)));
        if (target > Number(follow.follow_seq)) {
          this.run("UPDATE event_follows SET follow_seq=?,updated_at=? WHERE account_id=? AND object_type=? AND object_id=?", target, nowIso(), ACCOUNT_ID, type, id);
          updated += 1;
        }
      }
      return { updated, latestSeq: latest };
    });
  }

  // ---------- 批次映射 ----------
  mapBatchHotspot({ batchId, hotspotId, itemId, revision }, { now = Date.now() } = {}) {
    let eventId = null;
    let evidence = this.get('SELECT * FROM event_evidence WHERE origin_key=?', `live:${itemId}:${revision}`);
    if (!evidence) {
      const result = this.ingestInboxRevision(itemId, revision, { now });
      if (result.waiting) return { waiting: true };
      evidence = this.get('SELECT * FROM event_evidence WHERE origin_key=?', `live:${itemId}:${revision}`);
      eventId = result.eventId || null;
    }
    if (!evidence) return { skipped: true };
    const link = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', evidence.evidence_id);
    if (!link) return { skipped: true, unassigned: true };
    eventId = link.event_id;
    const local = this.get('SELECT event_id FROM event_hotspots WHERE batch_id=? AND hotspot_id=? LIMIT 1', batchId, hotspotId);
    this.run(
      'INSERT OR IGNORE INTO event_batch_refs(batch_id,local_event_id,hotspot_id,event_id,evidence_id,created_at) VALUES(?,?,?,?,?,?)',
      batchId, local?.event_id || '', hotspotId, eventId, evidence.evidence_id, nowIso(),
    );
    return { eventId, evidenceId: evidence.evidence_id };
  }
  ingestBatchHotspot({ batchId, hotspotId }, { now = Date.now() } = {}) {
    const hotspot = this.get('SELECT * FROM hotspots WHERE id=? AND batch_id=?', hotspotId, batchId);
    if (!hotspot) return { skipped: true };
    const raw = parseJson(hotspot.raw_json || '{}', {});
    const snapshot = {
      title: hotspot.title, url: hotspot.url || '', canonicalUrl: hotspot.url || '', summary: raw.summary || raw.description || '',
      author: raw.author || '', publishedAt: hotspot.published_at || raw.publishedAt || null, sourceKey: hotspot.source || '', sourceName: hotspot.source_name || hotspot.source || '',
      sourceType: hotspot.source_type || '', sourceGroup: hotspot.source_group || '', externalId: hotspot.external_id || '',
      content: clip(raw.content || raw.text || '', 8000), aiTags: raw.aiTags || null,
    };
    const contentHash = this.contentHash(snapshot);
    const originKey = `batch:${batchId}:${hotspotId}:${contentHash}`;
    let evidence = this.get('SELECT * FROM event_evidence WHERE origin_key=?', originKey);
    if (!evidence) {
      const evidenceId = uid('ev');
      // 观察时间记录工作台登记证据的时间；发布时间仍保存在 published_at，历史补录不使用旧发布时间计算处理延迟。
      const observedAt = new Date(now).toISOString();
      this.run(
        `INSERT INTO event_evidence(evidence_id,origin_key,canonical_url,content_hash,snapshot_json,published_at,observed_at,inbox_item_id,inbox_revision,title,source_key,source_name,source_type,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        evidenceId, originKey, snapshot.canonicalUrl, contentHash, JSON.stringify(snapshot), snapshot.publishedAt, observedAt, null, null,
        snapshot.title, snapshot.sourceKey, snapshot.sourceName, snapshot.sourceType, nowIso(),
      );
      evidence = this.get('SELECT * FROM event_evidence WHERE evidence_id=?', evidenceId);
    }
    let link = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', evidence.evidence_id);
    if (!link) {
      const report = this.reportFor(snapshot, { id: hotspotId, createdAt: hotspot.created_at });
      const assigned = this.assignEvidence(evidence, report, { now });
      link = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', evidence.evidence_id);
      if (!link) return assigned;
    }
    const local = this.get('SELECT event_id FROM event_hotspots WHERE batch_id=? AND hotspot_id=? LIMIT 1', batchId, hotspotId);
    this.run('INSERT OR IGNORE INTO event_batch_refs(batch_id,local_event_id,hotspot_id,event_id,evidence_id,created_at) VALUES(?,?,?,?,?,?)', batchId, local?.event_id || '', hotspotId, link.event_id, evidence.evidence_id, nowIso());
    return { eventId: link.event_id, evidenceId: evidence.evidence_id };
  }

  // ---------- 人工纠错：重建、快照与决定 ----------
  rebuildEventFromEvidence(eventId, { now = Date.now() } = {}) {
    return this.tx(() => {
      const event = this.get('SELECT * FROM tracked_events WHERE id=?', eventId);
      if (!event) throw httpError(404, '事件不存在');
      const links = this.all('SELECT * FROM event_evidence_links WHERE event_id=? AND valid_to IS NULL ORDER BY evidence_id', eventId);
      this.run('DELETE FROM event_claim_sources WHERE claim_id IN (SELECT claim_id FROM event_claims WHERE event_id=?)', eventId);
      this.run('DELETE FROM event_claims WHERE event_id=?', eventId);
      this.run('DELETE FROM event_timeline WHERE event_id=?', eventId);
      this.run('DELETE FROM event_evidence_links WHERE event_id=? AND valid_to IS NULL', eventId);
      let index = 0;
      for (const link of links) {
        const evidence = this.get('SELECT * FROM event_evidence WHERE evidence_id=?', link.evidence_id);
        if (!evidence) continue;
        const snapshot = parseJson(evidence.snapshot_json, {});
        const report = this.reportFor(snapshot, { id: evidence.inbox_item_id || evidence.evidence_id, createdAt: evidence.observed_at });
        const reason = parseJson(link.reason_json, {});
        this.attachEvidence(event, evidence, report, {
          method: link.method || 'manual', score: link.score, relationType: reason.relationType || 'SAME_OCCURRENCE', first: index === 0, now,
        });
        index += 1;
      }
      if (!links.length) this.generateCard(eventId, nowIso());
      return this.get('SELECT * FROM tracked_events WHERE id=?', eventId);
    });
  }
  snapshotState({ eventIds = [], evidenceIds = [] } = {}) {
    const events = uniq(eventIds.map(String));
    const evidence = uniq(evidenceIds.map(String));
    const inEvents = (column, values) => (values.length ? `${column} IN (${values.map(() => '?').join(',')})` : '0');
    const snapshot = {
      eventIds: events, evidenceIds: evidence,
      events: [], links: [], claims: [], claimSources: [], timeline: [], cards: [], topicLinks: [], batchRefs: [], follows: [], redirects: [], reviews: [],
    };
    if (events.length) {
      const ph = events.map(() => '?').join(',');
      snapshot.events = this.all(`SELECT * FROM tracked_events WHERE id IN (${ph})`, ...events);
      snapshot.links = this.all(
        `SELECT * FROM event_evidence_links WHERE event_id IN (${ph})${evidence.length ? ` OR evidence_id IN (${evidence.map(() => '?').join(',')})` : ''}`,
        ...events, ...evidence,
      );
      snapshot.claims = this.all(`SELECT * FROM event_claims WHERE event_id IN (${ph})`, ...events);
      const claimIds = snapshot.claims.map((claim) => claim.claim_id);
      if (claimIds.length) snapshot.claimSources = this.all(`SELECT * FROM event_claim_sources WHERE claim_id IN (${claimIds.map(() => '?').join(',')})`, ...claimIds);
      snapshot.timeline = this.all(`SELECT * FROM event_timeline WHERE event_id IN (${ph})`, ...events);
      snapshot.cards = this.all(`SELECT * FROM event_card_versions WHERE event_id IN (${ph})`, ...events);
      snapshot.topicLinks = this.all(`SELECT * FROM event_topic_links WHERE event_id IN (${ph})`, ...events);
      snapshot.batchRefs = this.all(`SELECT * FROM event_batch_refs WHERE event_id IN (${ph})`, ...events);
      snapshot.follows = this.all(`SELECT * FROM event_follows WHERE object_type='event' AND object_id IN (${ph})`, ...events);
      snapshot.redirects = this.all(`SELECT * FROM event_redirects WHERE old_event_id IN (${ph}) OR new_event_id IN (${ph})`, ...events, ...events);
    }
    if (evidence.length) {
      const ph = evidence.map(() => '?').join(',');
      if (!events.length) snapshot.links = this.all(`SELECT * FROM event_evidence_links WHERE evidence_id IN (${ph})`, ...evidence);
      snapshot.reviews = this.all(`SELECT * FROM event_review_items WHERE evidence_id IN (${ph})`, ...evidence);
    } else if (events.length) {
      snapshot.reviews = this.all(`SELECT * FROM event_review_items WHERE event_id IN (${events.map(() => '?').join(',')})`, ...events);
    }
    return snapshot;
  }
  restoreState(snapshot, { dropEventIds = [] } = {}) {
    const dropEvents = uniq([...(snapshot.eventIds || []), ...dropEventIds].map(String));
    const evidence = uniq((snapshot.evidenceIds || []).map(String));
    if (evidence.length) {
      const ph = evidence.map(() => '?').join(',');
      this.run(`DELETE FROM event_review_items WHERE evidence_id IN (${ph})`, ...evidence);
    }
    if (dropEvents.length) {
      const ph = dropEvents.map(() => '?').join(',');
      this.run(`DELETE FROM event_review_items WHERE event_id IN (${ph})`, ...dropEvents);
      this.run(`DELETE FROM event_claim_sources WHERE claim_id IN (SELECT claim_id FROM event_claims WHERE event_id IN (${ph}))`, ...dropEvents);
      this.run(`DELETE FROM event_claims WHERE event_id IN (${ph})`, ...dropEvents);
      this.run(`DELETE FROM event_timeline WHERE event_id IN (${ph})`, ...dropEvents);
      this.run(`DELETE FROM event_card_versions WHERE event_id IN (${ph})`, ...dropEvents);
      this.run(`DELETE FROM event_topic_links WHERE event_id IN (${ph})`, ...dropEvents);
      this.run(`DELETE FROM event_batch_refs WHERE event_id IN (${ph})`, ...dropEvents);
      this.run(`DELETE FROM event_follows WHERE object_type='event' AND object_id IN (${ph})`, ...dropEvents);
      this.run(`DELETE FROM event_redirects WHERE old_event_id IN (${ph}) OR new_event_id IN (${ph})`, ...dropEvents, ...dropEvents);
      this.run(`DELETE FROM event_evidence_links WHERE event_id IN (${ph})`, ...dropEvents);
      this.run(`DELETE FROM tracked_events WHERE id IN (${ph})`, ...dropEvents);
    }
    if (evidence.length) this.run(`DELETE FROM event_evidence_links WHERE evidence_id IN (${evidence.map(() => '?').join(',')})`, ...evidence);
    for (const eventId of snapshot.events || []) {
      const exists = this.get('SELECT 1 FROM tracked_events WHERE id=?', eventId.id);
      if (!exists) {
        const cols = Object.keys(eventId);
        this.run(`INSERT INTO tracked_events(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...cols.map((col) => eventId[col]));
      } else {
        const cols = Object.keys(eventId).filter((col) => col !== 'id');
        this.run(`UPDATE tracked_events SET ${cols.map((col) => `${col}=?`).join(',')} WHERE id=?`, ...cols.map((col) => eventId[col]), eventId.id);
      }
    }
    const insertRows = (table, rows) => {
      for (const row of rows || []) {
        const cols = Object.keys(row);
        this.run(`INSERT OR REPLACE INTO ${table}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...cols.map((col) => row[col]));
      }
    };
    insertRows('event_evidence_links', snapshot.links);
    insertRows('event_claims', snapshot.claims);
    insertRows('event_claim_sources', snapshot.claimSources);
    insertRows('event_timeline', snapshot.timeline);
    insertRows('event_card_versions', snapshot.cards);
    insertRows('event_topic_links', snapshot.topicLinks);
    insertRows('event_batch_refs', snapshot.batchRefs);
    insertRows('event_follows', snapshot.follows);
    insertRows('event_redirects', snapshot.redirects);
    insertRows('event_review_items', snapshot.reviews);
  }
  normalizeDecision(input = {}) {
    const operation = String(input.operation || '').toLowerCase();
    if (!['merge', 'split', 'attach', 'detach', 'correct', 'undo'].includes(operation)) throw httpError(422, '不支持的决定操作');
    if (operation === 'merge') return { operation, keepEventId: String(input.keepEventId || ''), mergeEventIds: uniq((input.mergeEventIds || []).map(String)) };
    if (operation === 'split') return { operation, eventId: String(input.eventId || ''), evidenceIds: uniq((input.evidenceIds || []).map(String)), newTitle: String(input.newTitle || ''), followNew: Boolean(input.followNew) };
    if (operation === 'attach' || operation === 'detach') return { operation, evidenceId: String(input.evidenceId || ''), ...(operation === 'attach' ? { eventId: String(input.eventId || '') } : {}) };
    if (operation === 'correct') return { operation, claimId: String(input.claimId || ''), status: input.status ? String(input.status) : undefined, value: input.value !== undefined ? String(input.value) : undefined };
    return { operation, decisionId: Number(input.decisionId) };
  }
  analyzeDecision(input = {}) {
    const params = this.normalizeDecision(input);
    const eventIds = [], evidenceIds = [];
    const addEvent = (id) => { if (id && !eventIds.includes(id)) eventIds.push(id); };
    const addEvidence = (id) => { if (id && !evidenceIds.includes(id)) evidenceIds.push(id); };
    let impact = {};
    if (params.operation === 'merge') {
      if (!params.keepEventId || !params.mergeEventIds.length) throw httpError(422, '合并需要保留事件与被合并事件');
      const keep = this.get('SELECT * FROM tracked_events WHERE id=?', params.keepEventId);
      if (!keep || keep.status !== 'active') throw httpError(404, '保留事件不存在或已不可用');
      for (const id of params.mergeEventIds) {
        if (id === params.keepEventId) continue;
        const event = this.get('SELECT * FROM tracked_events WHERE id=?', id);
        if (!event || event.status !== 'active') throw httpError(404, `待合并事件不存在：${id}`);
        addEvent(id); addEvent(params.keepEventId);
        for (const row of this.all('SELECT evidence_id FROM event_evidence_links WHERE event_id=? AND valid_to IS NULL', id)) addEvidence(row.evidence_id);
      }
      addEvent(params.keepEventId);
      impact = { keepEventId: params.keepEventId, mergedEventIds: params.mergeEventIds.filter((id) => id !== params.keepEventId), movingEvidence: evidenceIds.length };
    } else if (params.operation === 'split') {
      if (!params.eventId || !params.evidenceIds.length) throw httpError(422, '拆分需要事件与证据集');
      const event = this.get('SELECT * FROM tracked_events WHERE id=?', params.eventId);
      if (!event || event.status !== 'active') throw httpError(404, '事件不存在');
      for (const evidenceId of params.evidenceIds) {
        const link = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND event_id=? AND valid_to IS NULL', evidenceId, event.id);
        if (!link) throw httpError(422, `证据不属于该事件：${evidenceId}`);
        addEvidence(evidenceId);
      }
      addEvent(event.id);
      const remaining = this.get('SELECT count(*) AS count FROM event_evidence_links WHERE event_id=? AND valid_to IS NULL', event.id)?.count || 0;
      impact = { eventId: event.id, movingEvidence: params.evidenceIds.length, remainingEvidence: remaining - params.evidenceIds.length, newTitle: params.newTitle || `${event.title}（拆分）`, followNew: params.followNew };
    } else if (params.operation === 'attach') {
      if (!params.evidenceId || !params.eventId) throw httpError(422, '关联需要证据与目标事件');
      const evidence = this.get('SELECT * FROM event_evidence WHERE evidence_id=?', params.evidenceId);
      const event = this.get("SELECT * FROM tracked_events WHERE id=? AND status='active'", params.eventId);
      if (!evidence || !event) throw httpError(404, '证据或目标事件不存在');
      const active = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', params.evidenceId);
      addEvent(event.id); addEvidence(params.evidenceId);
      if (active?.event_id) addEvent(active.event_id);
      impact = { evidenceId: params.evidenceId, eventId: event.id, previousEventId: active?.event_id || null };
    } else if (params.operation === 'detach') {
      const active = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', params.evidenceId);
      if (!active) throw httpError(404, '证据当前没有有效归属');
      addEvent(active.event_id); addEvidence(params.evidenceId);
      impact = { evidenceId: params.evidenceId, previousEventId: active.event_id };
    } else if (params.operation === 'correct') {
      const claim = this.get('SELECT * FROM event_claims WHERE claim_id=?', params.claimId);
      if (!claim) throw httpError(404, '说法不存在');
      if (!['source_statement', 'verified', 'disputed', 'retracted', 'superseded'].includes(params.status) && params.status !== undefined) throw httpError(422, '说法状态无效');
      addEvent(claim.event_id);
      impact = { claimId: claim.claim_id, eventId: claim.event_id, oldValue: claim.value, newValue: params.value ?? claim.value, oldStatus: claim.status, newStatus: params.status || (params.value !== undefined ? 'verified' : claim.status) };
    } else {
      const decision = this.get('SELECT * FROM event_decisions WHERE id=?', params.decisionId);
      if (!decision) throw httpError(404, '决定不存在');
      const before = parseJson(decision.before_json, {});
      const after = parseJson(decision.after_json, {});
      const affected = uniq([...(before.eventIds || []), ...(after.affectedEventIds || [])].map(String));
      for (const id of affected) addEvent(id);
      for (const id of before.evidenceIds || []) addEvidence(id);
      impact = { decisionId: decision.id, operation: decision.operation, restoresEvents: affected.length, conflicts: this.undoConflicts(params.decisionId) };
    }
    for (const evidenceId of [...evidenceIds]) {
      const evidence = this.get('SELECT prior_evidence_id FROM event_evidence WHERE evidence_id=?', evidenceId);
      if (evidence?.prior_evidence_id) addEvidence(evidence.prior_evidence_id);
    }
    const expectedVersions = {};
    for (const id of eventIds) {
      const event = this.get('SELECT event_rev,status FROM tracked_events WHERE id=?', id);
      if (event && event.status !== 'merged') expectedVersions[id] = event.event_rev;
    }
    return { ...params, eventIds, evidenceIds, impact, expectedVersions, previewHash: sha(JSON.stringify({ operation: params.operation, params })) };
  }
  undoConflicts(decisionId) {
    const decision = this.get('SELECT * FROM event_decisions WHERE id=?', decisionId);
    if (!decision) return [];
    const mine = new Set([...parseJson(decision.before_json, {}).eventIds || [], ...parseJson(decision.after_json, {}).affectedEventIds || []]);
    const conflicts = [];
    for (const later of this.all('SELECT id,operation,after_json FROM event_decisions WHERE id>? ORDER BY id', decisionId)) {
      const affected = parseJson(later.after_json, {}).affectedEventIds || [];
      if (affected.some((id) => mine.has(id))) conflicts.push({ decisionId: later.id, operation: later.operation });
    }
    return conflicts;
  }
  previewDecision(input = {}) {
    const analysis = this.analyzeDecision(input);
    return { operation: analysis.operation, previewHash: analysis.previewHash, impact: analysis.impact, expectedVersions: analysis.expectedVersions, conflicts: analysis.impact?.conflicts || [] };
  }
  applyDecision(input = {}) {
    const requestId = String(input.requestId || '').trim();
    if (!requestId) throw httpError(422, '缺少 requestId');
    const analysis = this.analyzeDecision(input);
    const existing = this.get('SELECT * FROM event_decisions WHERE request_id=?', requestId);
    if (existing) {
      if (existing.preview_hash !== analysis.previewHash) throw httpError(409, '同一 requestId 的参数已变化', { code: 'IDEMPOTENCY_CONFLICT' });
      const after = parseJson(existing.after_json, {});
      return { decisionId: existing.id, ...(after.result || {}), replayed: true };
    }
    const expectedVersions = input.expectedVersions && typeof input.expectedVersions === 'object' ? input.expectedVersions : {};
    for (const [eventId, rev] of Object.entries(analysis.expectedVersions)) {
      if (expectedVersions[eventId] === undefined) throw httpError(409, `缺少事件版本：${eventId}`, { code: 'VERSION_REQUIRED', expectedVersions: analysis.expectedVersions });
      if (Number(expectedVersions[eventId]) !== Number(rev)) throw httpError(409, `事件版本已变化：${eventId}`, { code: 'VERSION_CONFLICT', expectedVersions: analysis.expectedVersions });
    }
    if (analysis.operation === 'undo' && analysis.impact?.conflicts?.length) throw httpError(409, '存在后续重叠操作，请重新预览', { code: 'UNDO_CONFLICT', conflicts: analysis.impact.conflicts });
    const now = nowIso();
    return this.tx(() => {
      const before = this.snapshotState({ eventIds: [...analysis.eventIds, ...(analysis.operation === 'undo' ? [] : [])], evidenceIds: analysis.evidenceIds });
      const decisionInfo = this.run(
        'INSERT INTO event_decisions(request_id,operation,reason,actor,preview_hash,before_json,after_json,changes_json,inverse_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
        requestId, analysis.operation, String(input.reason || ''), String(input.actor || 'local'), analysis.previewHash, JSON.stringify(before), '{}', '{}', '{}', now,
      );
      const decisionId = Number(decisionInfo.lastInsertRowid);
      const evidenceIds = [...analysis.evidenceIds];
      let result = {}, createdEventIds = [], redirects = [];
      const linkSnapshot = (link) => ({
        evidence_id: link.evidence_id, event_id: link.event_id, relation: link.relation, method: link.method,
        score: link.score, reason_json: link.reason_json, rule_version: link.rule_version,
      });
      const inverse = { type: analysis.operation, redirects };
      if (analysis.operation === 'merge') {
        const keepId = analysis.keepEventId; const mergedIds = analysis.mergeEventIds.filter((id) => id !== keepId);
        const activeBefore = (before.links || []).filter((link) => link.valid_to === null);
        inverse.keepEventId = keepId; inverse.mergeEventIds = mergedIds;
        inverse.oldLinks = Object.fromEntries(mergedIds.map((id) => [id, activeBefore.filter((link) => link.event_id === id).map(linkSnapshot)]));
        inverse.oldTopics = Object.fromEntries(mergedIds.map((id) => [id, (before.topicLinks || []).filter((link) => link.event_id === id).map((link) => link.topic_id)]));
        inverse.keepTopics = (before.topicLinks || []).filter((link) => link.event_id === keepId).map((link) => link.topic_id);
        inverse.oldFollows = (before.follows || []).filter((follow) => mergedIds.includes(follow.object_id));
        inverse.keepFollows = (before.follows || []).filter((follow) => follow.object_id === keepId);
        inverse.oldReviews = (before.reviews || []).filter((review) => mergedIds.includes(review.event_id)).map((review) => ({ ...review }));
        inverse.oldBatchRefs = (before.batchRefs || []).filter((ref) => mergedIds.includes(ref.event_id)).map((ref) => ({ ...ref }));
        inverse.aliasAdds = mergedIds.flatMap((id) => { const row = (before.events || []).find((event) => event.id === id); return row ? [row.title, row.id] : [id]; });
        inverse.relatedAdds = mergedIds.flatMap((id) => { const row = (before.events || []).find((event) => event.id === id); return [id, ...parseJson(row?.related_event_ids_json, [])]; });
      } else if (analysis.operation === 'split') {
        inverse.eventId = analysis.eventId; inverse.movedEvidenceIds = [...analysis.evidenceIds]; inverse.followNew = analysis.followNew;
        inverse.originalLinks = (before.links || []).filter((link) => link.valid_to === null && link.event_id === analysis.eventId && analysis.evidenceIds.includes(link.evidence_id)).map(linkSnapshot);
      } else if (analysis.operation === 'attach' || analysis.operation === 'detach') {
        inverse.evidenceId = analysis.evidenceId;
        inverse.targetEventId = analysis.operation === 'attach' ? analysis.eventId : null;
        const previousLink = (before.links || []).find((link) => link.valid_to === null && link.evidence_id === analysis.evidenceId) || null;
        inverse.previousLink = previousLink ? linkSnapshot(previousLink) : null;
        inverse.previousEventId = previousLink?.event_id || null;
        inverse.reviewBefore = (before.reviews || []).find((review) => review.evidence_id === analysis.evidenceId) || null;
      } else if (analysis.operation === 'correct') {
        inverse.claimId = analysis.claimId;
        inverse.beforeClaim = (before.claims || []).find((claim) => claim.claim_id === analysis.claimId) || null;
      }
      if (analysis.operation === 'merge') {
        const keepId = analysis.keepEventId; const mergedIds = analysis.mergeEventIds.filter((id) => id !== keepId);
        for (const oldId of mergedIds) {
          this.run("UPDATE event_evidence_links SET event_id=? WHERE event_id=? AND valid_to IS NULL", keepId, oldId);
          this.run('UPDATE event_claims SET event_id=? WHERE event_id=?', keepId, oldId);
          this.run('UPDATE event_timeline SET event_id=? WHERE event_id=?', keepId, oldId);
          this.run('UPDATE OR IGNORE event_follows SET object_id=? WHERE object_type=\'event\' AND object_id=?', keepId, oldId);
          this.run("DELETE FROM event_follows WHERE object_type='event' AND object_id=?", oldId);
          this.run('INSERT OR IGNORE INTO event_topic_links(topic_id,event_id,created_at) SELECT topic_id,?,? FROM event_topic_links WHERE event_id=?', keepId, now, oldId);
          this.run('DELETE FROM event_topic_links WHERE event_id=?', oldId);
          this.run('UPDATE event_batch_refs SET event_id=? WHERE event_id=?', keepId, oldId);
          this.run('UPDATE event_review_items SET event_id=? WHERE event_id=?', keepId, oldId);
          const oldEvent = this.get('SELECT * FROM tracked_events WHERE id=?', oldId);
          const keepEvent = this.get('SELECT * FROM tracked_events WHERE id=?', keepId);
          const aliases = uniq([...parseJson(keepEvent.aliases_json, []), oldEvent.title, oldEvent.id]);
          const related = uniq([...parseJson(keepEvent.related_event_ids_json, []), ...parseJson(oldEvent.related_event_ids_json, []), oldId]).filter((id) => id !== keepId);
          this.run('UPDATE tracked_events SET aliases_json=?,related_event_ids_json=?,updated_at=? WHERE id=?', JSON.stringify(aliases), JSON.stringify(related), now, keepId);
          this.run("UPDATE tracked_events SET status='merged',merged_into=?,event_rev=event_rev+1,updated_at=? WHERE id=?", keepId, now, oldId);
          this.run('INSERT OR REPLACE INTO event_redirects(old_event_id,new_event_id,decision_id,created_at) VALUES(?,?,?,?)', oldId, keepId, decisionId, now);
          redirects.push({ oldEventId: oldId, newEventId: keepId });
        }
        const rebuilt = this.rebuildEventFromEvidence(keepId);
        result = { keepEventId: keepId, mergedEventIds: mergedIds, eventRev: rebuilt?.event_rev, factRev: rebuilt?.fact_rev, cardRev: this.get('SELECT MAX(card_rev) AS rev FROM event_card_versions WHERE event_id=?', keepId)?.rev || 0 };
      } else if (analysis.operation === 'split') {
        const old = this.get('SELECT * FROM tracked_events WHERE id=?', analysis.eventId);
        const newId = uid('E');
        this.run(
          `INSERT INTO tracked_events(id,title,who_key,action_type,object_key,occurrence_key,event_key,status,event_rev,fact_rev,first_seen_at,last_seen_at,last_progress_at,created_at,updated_at,normalized_json,related_event_ids_json,aliases_json,rule_version)
           VALUES(?,?,?,?,?,?,?,'active',0,0,?,?,?,?,?,?,?,?,?)`,
          newId, analysis.newTitle || `${old.title}（拆分）`, old.who_key, old.action_type, old.object_key, old.occurrence_key, old.event_key || parseJson(old.normalized_json, {}).eventKey || '',
          now, now, now, now, now, old.normalized_json || '{}', JSON.stringify([old.id]), '[]', ALGORITHM_VERSION,
        );
        createdEventIds.push(newId);
        inverse.newEventId = newId;
        for (const evidenceId of analysis.evidenceIds) {
          this.run('UPDATE event_evidence_links SET valid_to=? WHERE event_id=? AND evidence_id=? AND valid_to IS NULL', now, old.id, evidenceId);
          this.run(
            `INSERT INTO event_evidence_links(event_id,evidence_id,relation,method,score,reason_json,rule_version,valid_from,valid_to,created_at)
             VALUES(?,?,'primary','manual-split',1,?,?,?,NULL,?)`,
            newId, evidenceId, JSON.stringify({ reason: 'manual_split', sourceEventId: old.id }), ALGORITHM_VERSION, now, now,
          );
        }
        this.rebuildEventFromEvidence(old.id);
        this.rebuildEventFromEvidence(newId);
        if (analysis.followNew) this.follow('event', newId);
        const oldAfter = this.get('SELECT * FROM tracked_events WHERE id=?', old.id);
        const newAfter = this.get('SELECT * FROM tracked_events WHERE id=?', newId);
        result = { eventId: old.id, newEventId: newId, movedEvidenceIds: analysis.evidenceIds, eventRev: oldAfter.event_rev, newEventRev: newAfter.event_rev };
      } else if (analysis.operation === 'attach') {
        const active = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', analysis.evidenceId);
        const previousEventId = active?.event_id || null;
        if (active) this.run('UPDATE event_evidence_links SET valid_to=? WHERE link_id=?', now, active.link_id);
        const event = this.get('SELECT * FROM tracked_events WHERE id=?', analysis.eventId);
        this.run(
          `INSERT INTO event_evidence_links(event_id,evidence_id,relation,method,score,reason_json,rule_version,valid_from,valid_to,created_at)
           VALUES(?,?,'update','manual-attach',1,?,?,?,NULL,?)`,
          event.id, analysis.evidenceId, JSON.stringify({ reason: 'manual_attach', previousEventId }), ALGORITHM_VERSION, now, now,
        );
        const review = this.get("SELECT * FROM event_review_items WHERE evidence_id=? AND status='open'", analysis.evidenceId);
        if (review) this.run("UPDATE event_review_items SET status='resolved',resolved_at=?,resolution_decision_id=? WHERE id=?", now, decisionId, review.id);
        this.rebuildEventFromEvidence(event.id);
        if (previousEventId && previousEventId !== event.id) this.rebuildEventFromEvidence(previousEventId);
        const after = this.get('SELECT * FROM tracked_events WHERE id=?', event.id);
        result = { evidenceId: analysis.evidenceId, eventId: event.id, previousEventId, eventRev: after.event_rev };
      } else if (analysis.operation === 'detach') {
        const active = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', analysis.evidenceId);
        this.run('UPDATE event_evidence_links SET valid_to=? WHERE link_id=?', now, active.link_id);
        const existingReview = this.get('SELECT * FROM event_review_items WHERE evidence_id=?', analysis.evidenceId);
        const candidates = [{ eventId: active.event_id, title: this.get('SELECT title FROM tracked_events WHERE id=?', active.event_id)?.title || '' }];
        if (existingReview) this.run("UPDATE event_review_items SET event_id=NULL,reason='manual_detach',candidates_json=?,status='open',resolved_at=NULL,resolution_decision_id=NULL WHERE id=?", JSON.stringify(candidates), existingReview.id);
        else this.run('INSERT INTO event_review_items(evidence_id,event_id,reason,candidates_json,status,created_at) VALUES(?,NULL,?,?,?,?)', analysis.evidenceId, 'manual_detach', JSON.stringify(candidates), 'open', now);
        this.rebuildEventFromEvidence(active.event_id);
        const after = this.get('SELECT * FROM tracked_events WHERE id=?', active.event_id);
        result = { evidenceId: analysis.evidenceId, previousEventId: active.event_id, eventRev: after.event_rev };
      } else if (analysis.operation === 'correct') {
        const claim = this.get('SELECT * FROM event_claims WHERE claim_id=?', analysis.claimId);
        let newClaimId = claim.claim_id;
        inverse.valueChanged = analysis.value !== undefined && analysis.value !== claim.value;
        if (analysis.value !== undefined && analysis.value !== claim.value) {
          newClaimId = uid('claim');
          this.run("UPDATE event_claims SET status='superseded',updated_at=? WHERE claim_id=?", now, claim.claim_id);
          this.run(
            "INSERT INTO event_claims(claim_id,event_id,subject,predicate,value,unit,scope,effective_at,status,supersedes_id,observed_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            newClaimId, claim.event_id, claim.subject, claim.predicate, analysis.value, claim.unit, claim.scope, claim.effective_at,
            analysis.status || 'verified', claim.claim_id, now, now,
          );
        } else if (analysis.status !== undefined) {
          this.run('UPDATE event_claims SET status=?,updated_at=? WHERE claim_id=?', analysis.status, now, claim.claim_id);
        }
        this.run('UPDATE tracked_events SET fact_rev=fact_rev+1,event_rev=event_rev+1,updated_at=? WHERE id=?', now, claim.event_id);
        const cardRev = this.generateCard(claim.event_id, now);
        const event = this.get('SELECT * FROM tracked_events WHERE id=?', claim.event_id);
        this.run('INSERT INTO event_changes(event_id,kind,target_id,created_at,progress,payload_json) VALUES(?,?,?,?,1,?)', claim.event_id, 'manual_correction', newClaimId, now, JSON.stringify({ decisionId, claimId: newClaimId, cardRev, factRev: event.fact_rev }));
        inverse.newClaimId = newClaimId;
        result = { claimId: newClaimId, eventId: claim.event_id, factRev: event.fact_rev, cardRev, status: analysis.status || 'verified' };
      } else {
        const decision = this.get('SELECT * FROM event_decisions WHERE id=?', analysis.decisionId);
        const beforeSnapshot = parseJson(decision.before_json, {});
        const after = parseJson(decision.after_json, {});
        const storedInverse = parseJson(decision.inverse_json, {});
        if (['merge', 'split', 'attach', 'detach', 'correct'].includes(storedInverse.type)) {
          result = this.undoSurgical(decision, storedInverse, { nowMs: Date.now(), nowIsoValue: now });
        } else {
          // 兼容早期决定记录：它们没有保存可逆操作，只能恢复操作前快照。
          const created = after.createdEventIds || [];
          this.restoreState(beforeSnapshot, { dropEventIds: [...analysis.eventIds, ...created] });
          if (created.length) this.run(`DELETE FROM event_changes WHERE event_id IN (${created.map(() => '?').join(',')})`, ...created);
          result = { undoneDecisionId: analysis.decisionId, restoredEventIds: beforeSnapshot.eventIds || [] };
        }
        for (const eventId of uniq([...(beforeSnapshot.eventIds || []), ...(result.restoredEventIds || []), ...(result.keepEventId ? [result.keepEventId] : [])])) {
          if (this.get('SELECT 1 FROM tracked_events WHERE id=?', eventId)) {
            this.run('INSERT INTO event_changes(event_id,kind,target_id,created_at,progress,payload_json) VALUES(?,?,?,?,1,?)', eventId, 'undo', String(decisionId), now, JSON.stringify({ undoneDecisionId: decisionId }));
          }
        }
      }
      const after = { result, affectedEventIds: uniq([...analysis.eventIds, ...createdEventIds]), createdEventIds };
      this.run('UPDATE event_decisions SET after_json=?,changes_json=?,inverse_json=? WHERE id=?', JSON.stringify(after), JSON.stringify({ affectedEventIds: after.affectedEventIds, createdEventIds }), JSON.stringify(inverse), decisionId);
      return { decisionId, ...result };
    });
  }

  restoreRow(table, row) {
    if (!row) return;
    const columns = Object.keys(row);
    this.run(`INSERT OR REPLACE INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`, ...columns.map((column) => row[column]));
  }

  // 撤销只逆向本决定改动的数据和关系，不整块恢复快照，避免吞掉合并后新增的关注、证据、批次关联。
  undoSurgical(decision, inverse, { nowMs = Date.now(), nowIsoValue = nowIso() } = {}) {
    return this.tx(() => {
      const now = nowIsoValue;
      if (inverse.type === 'merge') {
        const keepId = inverse.keepEventId; const mergedIds = inverse.mergeEventIds || [];
        for (const oldId of mergedIds) {
          for (const original of inverse.oldLinks?.[oldId] || []) {
            const current = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', original.evidence_id);
            if (!current || current.event_id !== keepId) continue;
            this.run('UPDATE event_evidence_links SET event_id=?,relation=?,method=?,score=?,reason_json=?,rule_version=?,valid_from=? WHERE link_id=?',
              oldId, original.relation, original.method, original.score, original.reason_json, original.rule_version, now, current.link_id);
          }
          const keepOriginalTopics = new Set(inverse.keepTopics || []);
          for (const topicId of inverse.oldTopics?.[oldId] || []) {
            if (!keepOriginalTopics.has(topicId)) this.run('DELETE FROM event_topic_links WHERE topic_id=? AND event_id=?', topicId, keepId);
            this.run('INSERT OR IGNORE INTO event_topic_links(topic_id,event_id,created_at) VALUES(?,?,?)', topicId, oldId, now);
          }
          for (const review of (inverse.oldReviews || []).filter((item) => item.event_id === oldId)) {
            this.run('UPDATE event_review_items SET event_id=? WHERE id=?', oldId, review.id);
          }
          for (const ref of (inverse.oldBatchRefs || []).filter((item) => item.event_id === oldId)) {
            this.run('UPDATE event_batch_refs SET event_id=? WHERE id=?', oldId, ref.id);
          }
          this.run("UPDATE tracked_events SET status='active',merged_into=NULL,event_rev=event_rev+1,updated_at=? WHERE id=?", now, oldId);
          this.run('DELETE FROM event_redirects WHERE old_event_id=? AND new_event_id=?', oldId, keepId);
        }
        const keepOriginalFollow = (inverse.keepFollows || []).find((follow) => follow.object_id === keepId);
        for (const follow of inverse.oldFollows || []) {
          const existing = this.get('SELECT 1 FROM event_follows WHERE account_id=? AND object_type=? AND object_id=?', follow.account_id, follow.object_type, follow.object_id);
          if (!existing) this.run('INSERT INTO event_follows(account_id,object_type,object_id,follow_seq,created_at,updated_at) VALUES(?,?,?,?,?,?)',
            follow.account_id, follow.object_type, follow.object_id, follow.follow_seq, follow.created_at, follow.updated_at);
          if (!keepOriginalFollow) {
            const keepFollow = this.get("SELECT * FROM event_follows WHERE account_id=? AND object_type='event' AND object_id=?", follow.account_id, keepId);
            if (keepFollow && Number(keepFollow.follow_seq) === Number(follow.follow_seq)) {
              this.run("DELETE FROM event_follows WHERE account_id=? AND object_type='event' AND object_id=?", follow.account_id, keepId);
            }
          }
        }
        const keep = this.get('SELECT * FROM tracked_events WHERE id=?', keepId);
        if (keep) {
          const aliasAdds = new Set(inverse.aliasAdds || []); const relatedAdds = new Set(inverse.relatedAdds || []);
          this.run('UPDATE tracked_events SET aliases_json=?,related_event_ids_json=?,updated_at=? WHERE id=?',
            JSON.stringify(parseJson(keep.aliases_json, []).filter((value) => !aliasAdds.has(value))),
            JSON.stringify(parseJson(keep.related_event_ids_json, []).filter((value) => !relatedAdds.has(value))), now, keepId);
        }
        for (const oldId of mergedIds) this.rebuildEventFromEvidence(oldId, { now: nowMs });
        this.rebuildEventFromEvidence(keepId, { now: nowMs });
        return { undoneDecisionId: decision.id, restoredEventIds: mergedIds, keepEventId: keepId };
      }
      if (inverse.type === 'split') {
        const oldId = inverse.eventId; const newId = inverse.newEventId;
        for (const original of inverse.originalLinks || []) {
          const current = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', original.evidence_id);
          if (!current || current.event_id !== newId) continue;
          this.run('UPDATE event_evidence_links SET event_id=?,relation=?,method=?,score=?,reason_json=?,rule_version=?,valid_from=? WHERE link_id=?',
            oldId, original.relation, original.method, original.score, original.reason_json, original.rule_version, now, current.link_id);
        }
        const remaining = Number(this.get('SELECT count(*) AS count FROM event_evidence_links WHERE event_id=? AND valid_to IS NULL', newId)?.count || 0);
        if (remaining === 0) {
          this.run("INSERT OR IGNORE INTO event_follows(account_id,object_type,object_id,follow_seq,created_at,updated_at) SELECT account_id,object_type,?,follow_seq,created_at,updated_at FROM event_follows WHERE object_type='event' AND object_id=?", oldId, newId);
          this.run('UPDATE event_review_items SET event_id=? WHERE event_id=?', oldId, newId);
          this.run('INSERT OR IGNORE INTO event_topic_links(topic_id,event_id,created_at) SELECT topic_id,?,? FROM event_topic_links WHERE event_id=?', oldId, now, newId);
          this.run('DELETE FROM event_topic_links WHERE event_id=?', newId);
          this.run('UPDATE OR IGNORE event_batch_refs SET event_id=? WHERE event_id=?', oldId, newId);
          this.run('DELETE FROM event_batch_refs WHERE event_id=?', newId);
          this.run('DELETE FROM event_claim_sources WHERE claim_id IN (SELECT claim_id FROM event_claims WHERE event_id=?)', newId);
          this.run('DELETE FROM event_claims WHERE event_id=?', newId);
          this.run('DELETE FROM event_timeline WHERE event_id=?', newId);
          this.run('DELETE FROM event_card_versions WHERE event_id=?', newId);
          this.run('DELETE FROM event_evidence_links WHERE event_id=?', newId);
          this.run("DELETE FROM event_follows WHERE object_type='event' AND object_id=?", newId);
          this.run('DELETE FROM event_changes WHERE event_id=?', newId);
          this.run('DELETE FROM event_review_items WHERE event_id=?', newId);
          this.run('DELETE FROM tracked_events WHERE id=?', newId);
        }
        this.rebuildEventFromEvidence(oldId, { now: nowMs });
        if (remaining > 0) this.rebuildEventFromEvidence(newId, { now: nowMs });
        return { undoneDecisionId: decision.id, restoredEventIds: [oldId], deletedEventId: remaining === 0 ? newId : null };
      }
      if (inverse.type === 'attach') {
        const evidenceId = inverse.evidenceId; const targetId = inverse.targetEventId; const previousId = inverse.previousEventId;
        const current = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', evidenceId);
        if (current && current.event_id === targetId) {
          if (inverse.previousLink) {
            const original = inverse.previousLink;
            this.run('UPDATE event_evidence_links SET event_id=?,relation=?,method=?,score=?,reason_json=?,rule_version=?,valid_from=? WHERE link_id=?',
              previousId, original.relation, original.method, original.score, original.reason_json, original.rule_version, now, current.link_id);
          } else {
            this.run('UPDATE event_evidence_links SET valid_to=? WHERE link_id=?', now, current.link_id);
          }
        }
        if (inverse.reviewBefore) {
          this.run('DELETE FROM event_review_items WHERE evidence_id=?', evidenceId);
          this.restoreRow('event_review_items', inverse.reviewBefore);
        }
        this.rebuildEventFromEvidence(targetId, { now: nowMs });
        if (previousId && previousId !== targetId) this.rebuildEventFromEvidence(previousId, { now: nowMs });
        return { undoneDecisionId: decision.id, restoredEventIds: [targetId, previousId].filter(Boolean), evidenceId };
      }
      if (inverse.type === 'detach') {
        const evidenceId = inverse.evidenceId; const original = inverse.previousLink;
        if (!original) throw httpError(409, '缺少可恢复的原归属');
        const current = this.get('SELECT * FROM event_evidence_links WHERE evidence_id=? AND valid_to IS NULL', evidenceId);
        if (!current) {
          this.run(
            `INSERT INTO event_evidence_links(event_id,evidence_id,relation,method,score,reason_json,rule_version,valid_from,valid_to,created_at)
             VALUES(?,?,?,?,?,?,?,?,NULL,?)`,
            original.event_id, evidenceId, original.relation, original.method, original.score, original.reason_json, original.rule_version, now, now,
          );
        }
        if (inverse.reviewBefore) {
          this.run('DELETE FROM event_review_items WHERE evidence_id=?', evidenceId);
          this.restoreRow('event_review_items', inverse.reviewBefore);
        } else {
          this.run("DELETE FROM event_review_items WHERE evidence_id=? AND status='open' AND reason='manual_detach'", evidenceId);
        }
        this.rebuildEventFromEvidence(original.event_id, { now: nowMs });
        return { undoneDecisionId: decision.id, restoredEventIds: [original.event_id], evidenceId };
      }
      if (inverse.type === 'correct') {
        const beforeClaim = inverse.beforeClaim;
        if (!beforeClaim) throw httpError(409, '缺少可恢复的说法');
        const eventId = beforeClaim.event_id;
        if (inverse.valueChanged && inverse.newClaimId && inverse.newClaimId !== beforeClaim.claim_id) {
          const newClaim = this.get('SELECT * FROM event_claims WHERE claim_id=?', inverse.newClaimId);
          if (newClaim) {
            this.run('UPDATE OR IGNORE event_claim_sources SET claim_id=? WHERE claim_id=?', beforeClaim.claim_id, inverse.newClaimId);
            this.run('DELETE FROM event_claim_sources WHERE claim_id=?', inverse.newClaimId);
            this.run('DELETE FROM event_claims WHERE claim_id=?', inverse.newClaimId);
          }
          this.run('UPDATE event_claims SET value=?,unit=?,scope=?,subject=?,predicate=?,effective_at=?,status=?,supersedes_id=?,updated_at=? WHERE claim_id=?',
            beforeClaim.value, beforeClaim.unit, beforeClaim.scope, beforeClaim.subject, beforeClaim.predicate, beforeClaim.effective_at, beforeClaim.status, beforeClaim.supersedes_id, now, beforeClaim.claim_id);
        } else {
          this.run('UPDATE event_claims SET status=?,updated_at=? WHERE claim_id=?', beforeClaim.status, now, beforeClaim.claim_id);
        }
        this.run('UPDATE tracked_events SET fact_rev=fact_rev+1,event_rev=event_rev+1,updated_at=? WHERE id=?', now, eventId);
        const cardRev = this.generateCard(eventId, now);
        this.run('INSERT INTO event_changes(event_id,kind,target_id,created_at,progress,payload_json) VALUES(?,?,?,?,1,?)', eventId, 'manual_correction_undo', beforeClaim.claim_id, now, JSON.stringify({ decisionId: decision.id, cardRev }));
        return { undoneDecisionId: decision.id, restoredEventIds: [eventId], claimId: beforeClaim.claim_id, cardRev };
      }
      throw httpError(409, '该决定暂不支持撤销');
    });
  }

  // ---------- 从全局事件快照建批 ----------
  importEvent(eventInput = {}) {
    const eventId = String(eventInput.eventId || '');
    const requestId = String(eventInput.requestId || '').trim();
    const date = String(eventInput.date || '');
    const maxAgeHours = Number(eventInput.maxAgeHours || 168);
    const cardRev = Number(eventInput.cardRev);
    if (!requestId || !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) || !new Date(date).toISOString().startsWith(date) || ![24, 48, 72, 120, 168].includes(maxAgeHours)) throw httpError(422, '建批参数无效');
    const event = this.getEvent(eventId);
    if (!event) throw httpError(404, '事件不存在');
    const latestCard = this.get('SELECT card_rev,evidence_manifest FROM event_card_versions WHERE event_id=? ORDER BY card_rev DESC LIMIT 1', event.id);
    if (!latestCard || !Number.isFinite(cardRev) || Number(latestCard.card_rev) !== cardRev) throw httpError(409, '卡片版本已变化，请刷新', { code: 'CARD_VERSION_CONFLICT', latestCardRev: latestCard?.card_rev || 0 });
    const activeEvidence = this.all('SELECT e.evidence_id FROM event_evidence_links l JOIN event_evidence e ON e.evidence_id=l.evidence_id WHERE l.event_id=? AND l.valid_to IS NULL', event.id).map((row) => row.evidence_id);
    const evidenceIds = Array.isArray(eventInput.evidenceIds) && eventInput.evidenceIds.length ? uniq(eventInput.evidenceIds.map(String)) : activeEvidence;
    const invalid = evidenceIds.filter((id) => !activeEvidence.includes(id));
    if (invalid.length) throw httpError(422, `证据不属于当前事件版本：${invalid.join(',')}`);
    const digest = sha(JSON.stringify({ eventId: event.id, cardRev, date, maxAgeHours, evidenceIds: [...evidenceIds].sort() }));
    const existing = this.get('SELECT * FROM event_imports WHERE request_id=?', requestId);
    if (existing) {
      if (existing.digest !== digest) throw httpError(409, '同一 requestId 的建批参数已变化');
      return parseJson(existing.result_json, {});
    }
    return this.tx(() => {
      const batchId = this.store.repositories.batches.create({ date, note: '来自全局事件快照' });
      const excluded = [];
      let count = 0;
      for (const evidenceId of evidenceIds) {
        const evidence = this.get('SELECT * FROM event_evidence WHERE evidence_id=?', evidenceId);
        const snapshot = parseJson(evidence?.snapshot_json, {});
        if (!snapshot.title || !(snapshot.url || snapshot.canonicalUrl)) { excluded.push(evidenceId); continue; }
        const sourceKey = snapshot.sourceKey || evidence.source_key || 'event';
        const group = sourceGroupForType(snapshot.sourceType || evidence.source_type || 'rsshub');
        const item = {
          ...snapshot, sourceKey, sourceName: snapshot.sourceName || evidence.source_name || sourceKey, sourceType: snapshot.sourceType || evidence.source_type || 'rsshub',
          sourceGroup: group, originEventId: event.id, originEvidenceId: evidence.evidence_id, originCardRev: cardRev,
        };
        this.store.addHotspots(batchId, group, [item]);
        const hotspot = this.get('SELECT id FROM hotspots WHERE batch_id=? AND source=? AND title=? ORDER BY id DESC LIMIT 1', batchId, sourceKey, snapshot.title);
        if (hotspot) {
          this.run('INSERT OR IGNORE INTO event_batch_refs(batch_id,local_event_id,hotspot_id,event_id,evidence_id,created_at) VALUES(?,?,?,?,?,?)', batchId, '', hotspot.id, event.id, evidenceId, nowIso());
          count += 1;
        }
      }
      this.store.updateBatch(batchId, { status: 'review', stage: 'synthesis', max_age_hours: maxAgeHours });
      const result = { batchId, count, eventId: event.id, cardRev, evidenceIds: evidenceIds.filter((id) => !excluded.includes(id)), excluded };
      this.run('INSERT INTO event_imports(request_id,digest,batch_id,result_json,created_at) VALUES(?,?,?,?,?)', requestId, digest, batchId, JSON.stringify(result), nowIso());
      return result;
    });
  }
}

function sourceGroupForType(type) {
  return ['direct', 'rsshub', 'twitter'].includes(type) ? 'rsshub' : type;
}
