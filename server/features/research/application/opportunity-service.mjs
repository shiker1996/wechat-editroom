import crypto from 'node:crypto';
import { getAccountContext } from '../../../platform/application/account-context-service.mjs';

const ACCOUNT_ID = 'default';
const RULE_VERSION = 'opportunity-rules-v5';
const TEMPLATE_VERSION = 'research-v1';
const sha = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const parseJson = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const uniq = (values) => [...new Set(values.filter(Boolean))];
const round1 = (value) => Math.round(value * 10) / 10;
const clamp = (value, min = 0, max = 100) => Math.min(max, Math.max(min, value));
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

export const BOARD_DEFINITIONS = Object.freeze({
  latest: { label: '最新', weights: null },
  hot: { label: '当前热门', weights: { H: 0.7, V: 0.2, N: 0.1 }, required: ['H'] },
  rising: { label: '快速上升', weights: { V: 0.6, N: 0.25, H: 0.15 }, required: ['V'] },
  major: { label: '重大进展', weights: { D: 0.6, I: 0.25, N: 0.15 }, required: ['D', 'I'] },
  picked: { label: '账号精选', weights: { A: 0.35, I: 0.25, D: 0.2, E: 0.1, U: 0.1 }, required: ['A', 'I'] },
  potential: { label: '低热度潜力', weights: { A: 0.35, I: 0.3, U: 0.2, D: 0.15 }, required: ['A', 'I', 'E', 'H'] },
  followup: { label: '值得跟进', weights: { D: 0.45, I: 0.25, A: 0.2, N: 0.1 }, required: ['D', 'A'] },
});
const WINDOW_HOURS = Object.freeze({ '24h': 24, '72h': 72, '7d': 168, '30d': 720, all: null });
const WINDOW_LABELS = Object.freeze({ '24h': '近24小时', '72h': '近3天', '7d': '近7天', '30d': '近30天', all: '全部时间' });
const DEFAULT_SETTINGS = {
  modelEnhancement: { enabled: false, provider: '', dailyCalls: 0, dailyTokens: 0 },
  autoResearch: { enabled: false, provider: '', dailyQuestions: 0, dailyCalls: 0, dailyTokens: 0, dailySearchCalls: 0 },
  manualResearch: { provider: '', dailyCalls: 0, dailyTokens: 0, dailySearchCalls: 0 },
  boards: { rankingSize: 10, activeWindowDays: 30 },
};
const AFFECTED_TERMS = ['开发者', '用户', '企业', '个人', '创作者', '消费者', '玩家', '行业', '团队', '学生', '商家', '员工', '客户', '读者', '工作者'];
const IMPACT_TERMS = ['涨', '降', '免费', '收费', '成本', '节省', '提升', '提高', '下降', '补贴', '罚款', '裁员', '收益', '额度', '价格', '变更'];
const DEADLINE_TERMS = ['生效', '截止', '期限', '将于', '日起', '前完成', '下月', '本月底', '之前', '即将'];
const ACTION_TERMS = ['升级', '迁移', '申请', '停止', '开通', '注册', '调整', '核对', '联系', '备份', '更新', '切换', '报名', '检查'];
const READER_TERMS = ['开发者', '技术', '工具', '职场', '效率', 'ai', '人工智能', '开源', '产品', '行业', '企业', '个人', '工作者', '受众', '读者', '成长', '分析', '策略', '商业', '代码', '工程', '科技', '工作'];

function tokensOf(text) {
  return uniq((String(text || '').toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fff]{2,}/g) || [])).filter((token) => token.length >= 2 && token.length <= 40);
}
function hitTerms(text, terms) { return terms.filter((term) => text.includes(term)); }
function occurredOf(evidence) {
  const published = Date.parse(evidence.published_at || '');
  if (Number.isFinite(published)) return published;
  const observed = Date.parse(evidence.observed_at || '');
  return Number.isFinite(observed) ? observed : null;
}

export class OpportunityService {
  constructor({ store, config = null, trackedEvents = null, models = null } = {}) {
    this.store = store;
    this.config = config;
    this.trackedEvents = trackedEvents;
    this.models = models;
    this.repo = store.repositories.opportunities;
    this.workspaceRoot = config?.workspaceRoot || process.cwd();
    this.lastAnalysisError = '';
    this.timer = null;
    this.busy = false;
    this.researchBusy = false;
  }
  get(sql, ...params) { return this.repo.get(sql, ...params); }
  all(sql, ...params) { return this.repo.all(sql, ...params); }
  run(sql, ...params) { return this.repo.run(sql, ...params); }
  tx(fn) { return this.repo.tx(fn); }
  start(intervalMs = 15000, refresh = () => this.analyzeAll()) {
    if (this.timer) return;
    this.timer = setInterval(async () => {
      if (this.busy) return;
      this.busy = true;
      try {
        const analysis = await refresh();
        this.lastAnalysisError = analysis?.persistenceWarning || '';
        // 研究任务执行在后台小批量消费，模型调用在写事务外；并发保护避免重叠领取。
        if (!this.researchBusy) {
          this.researchBusy = true;
          void this.processResearchTasks({ limit: 2 })
            .catch((error) => { this.lastResearchError = String(error?.message || error); })
            .finally(() => { this.researchBusy = false; });
        }
      } catch (error) { this.lastAnalysisError = String(error?.message || error); }
      finally { this.busy = false; }
    }, intervalMs);
    this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); this.timer = null; }
  dayOf(ms = Date.now()) { return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(ms)); }
  startOfDayMs(ms = Date.now()) {
    const day = this.dayOf(ms);
    return Date.parse(`${day}T00:00:00+08:00`);
  }
  providerAvailable(provider) {
    if (!provider) return false;
    const providers = this.models?.config?.providers;
    return Boolean(providers && Object.hasOwn(providers, provider));
  }
  poolSettings(pool) { return pool === 'auto' ? this.settings().autoResearch : this.settings().manualResearch; }
  budgetSpent(pool, day = this.dayOf(), accountId = ACCOUNT_ID) {
    return this.get(
      `SELECT COALESCE(SUM(CASE WHEN status='released' THEN 0 WHEN status='settled' THEN settled_calls ELSE MAX(reserved_calls, settled_calls) END),0) AS calls,
              COALESCE(SUM(CASE WHEN status='released' THEN 0 WHEN status='settled' THEN settled_tokens ELSE MAX(reserved_tokens, settled_tokens) END),0) AS tokens,
              COALESCE(SUM(CASE WHEN status='released' THEN 0 WHEN status='settled' THEN settled_search_calls ELSE MAX(reserved_search_calls, settled_search_calls) END),0) AS searchCalls
       FROM research_usage_ledger WHERE account_id=? AND day=? AND pool=?`, accountId, day, pool,
    ) || { calls: 0, tokens: 0 };
  }
  budgetRemaining(pool, day = this.dayOf(), accountId = ACCOUNT_ID) {
    const config = this.poolSettings(pool);
    const spent = this.budgetSpent(pool, day, accountId);
    return {
      configured: Boolean(config.dailyCalls && config.dailyTokens),
      calls: Math.max(0, Number(config.dailyCalls || 0) - Number(spent.calls || 0)),
      tokens: Math.max(0, Number(config.dailyTokens || 0) - Number(spent.tokens || 0)),
      searchCalls: Math.max(0, Number(config.dailySearchCalls || 0) - Number(spent.searchCalls || 0)),
      spent, limits: { calls: Number(config.dailyCalls || 0), tokens: Number(config.dailyTokens || 0), searchCalls: Number(config.dailySearchCalls || 0) }, pool,
    };
  }
  estimatedResearchTokens(mode = 'quick') { return mode === 'deep' ? 12000 : 8000; }
  reserveResearchBudget({ pool, taskId, provider, day = this.dayOf(), attempt = 1, mode = 'quick' }) {
    return this.tx(() => {
      const config = this.poolSettings(pool);
      const reserveTokens = this.estimatedResearchTokens(mode);
      const searchRequired = mode === 'deep' ? 1 : 0;
      let callKey = `${pool}:${taskId}:attempt:${attempt}`;
      const prior = this.get('SELECT * FROM research_usage_ledger WHERE call_key=?', callKey);
      if (prior?.status === 'reserved') return { ok: true, callKey, reused: true, reservedTokens: prior.reserved_tokens, reservedSearchCalls: prior.reserved_search_calls || 0 };
      // 已释放/已结算的旧尝试记录绝不复用，重新执行必须生成新的预留行并重新占用额度。
      if (prior) callKey = `${pool}:${taskId}:attempt:${attempt}:rerun:${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`;
      const remaining = this.budgetRemaining(pool, day);
      if (!remaining.configured || remaining.calls < 1 || remaining.tokens < reserveTokens) return { ok: false, reason: 'BUDGET_EXHAUSTED', remaining };
      if (remaining.searchCalls < searchRequired) return { ok: false, reason: 'SEARCH_BUDGET_EXHAUSTED', remaining };
      const now = Date.now();
      this.run(
        `INSERT INTO research_usage_ledger(account_id,day,pool,task_id,call_key,reserved_tokens,reserved_calls,settled_tokens,settled_calls,reserved_search_calls,settled_search_calls,status,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,0,0,?,0,'reserved',?,?)`,
        ACCOUNT_ID, day, pool, taskId, callKey, reserveTokens, 1, searchRequired, now, now,
      );
      return { ok: true, callKey, reservedTokens: reserveTokens, reservedSearchCalls: searchRequired };
    });
  }
  settleResearchBudget({ callKey, usage, day }) {
    const row = this.get('SELECT * FROM research_usage_ledger WHERE call_key=?', callKey);
    if (!row) return;
    const input = Number(usage?.prompt_tokens ?? usage?.input_tokens);
    const output = Number(usage?.completion_tokens ?? usage?.output_tokens);
    const total = Number(usage?.total_tokens);
    const used = Number.isFinite(total) && total > 0 ? total : (Number.isFinite(input) || Number.isFinite(output) ? (Number(input) || 0) + (Number(output) || 0) : 0);
    const known = used > 0;
    this.run(
      "UPDATE research_usage_ledger SET settled_calls=1,settled_tokens=?,settled_search_calls=reserved_search_calls,status=?,settled_day=?,updated_at=? WHERE call_key=?",
      known ? used : row.reserved_tokens, known ? 'settled' : 'unknown', day || row.day, Date.now(), callKey,
    );
  }

  settings() {
    const stored = parseJson(this.get('SELECT value_json FROM opportunity_settings WHERE id=1')?.value_json || '{}', {});
    return {
      ...DEFAULT_SETTINGS, ...stored,
      modelEnhancement: { ...DEFAULT_SETTINGS.modelEnhancement, ...(stored.modelEnhancement || {}) },
      autoResearch: { ...DEFAULT_SETTINGS.autoResearch, ...(stored.autoResearch || {}) },
      manualResearch: { ...DEFAULT_SETTINGS.manualResearch, ...(stored.manualResearch || {}) },
      boards: { ...DEFAULT_SETTINGS.boards, ...(stored.boards || {}) },
    };
  }
  updateSettings(patch = {}) {
    const current = this.settings();
    const next = {
      ...current, ...patch,
      modelEnhancement: { ...current.modelEnhancement, ...(patch.modelEnhancement || {}) },
      autoResearch: { ...current.autoResearch, ...(patch.autoResearch || {}) },
      manualResearch: { ...current.manualResearch, ...(patch.manualResearch || {}) },
      boards: { ...current.boards, ...(patch.boards || {}) },
    };
    for (const [name, pool] of [['modelEnhancement', next.modelEnhancement], ['autoResearch', next.autoResearch], ['manualResearch', next.manualResearch]]) {
      for (const key of ['dailyCalls', 'dailyTokens', 'dailyQuestions', 'dailySearchCalls']) {
        if (pool[key] !== undefined && (!Number.isSafeInteger(pool[key]) || pool[key] < 0)) throw httpError(422, `${name}.${key} 必须是非负整数`);
      }
      if (pool.enabled && (!String(pool.provider || '').trim() || !pool.dailyCalls || !pool.dailyTokens)) throw httpError(422, `${name} 启用前必须设置服务商、每日调用数和 Token 上限`);
    }
    if (next.autoResearch.enabled && !next.autoResearch.dailyQuestions) throw httpError(422, '自动研究启用前必须设置每日问题数');
    if (next.boards.rankingSize !== undefined && (!Number.isSafeInteger(next.boards.rankingSize) || next.boards.rankingSize < 1 || next.boards.rankingSize > 100)) throw httpError(422, 'rankingSize 必须在 1–100');
    this.run('INSERT INTO opportunity_settings(id,value_json) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value_json=excluded.value_json', JSON.stringify(next));
    return next;
  }
  profile() {
    let context = {};
    try { context = getAccountContext({ workspaceRoot: this.workspaceRoot }); } catch {}
    const pillars = Array.isArray(context.contentPillars) ? context.contentPillars.map(String) : [];
    const readerText = [context.readerProfile, context.description].filter(Boolean).join(' ');
    const readerTokens = uniq([...tokensOf(readerText), ...hitTerms(readerText.toLowerCase(), READER_TERMS)]).slice(0, 80);
    const profile = { pillars, readerText, readerTokens, description: String(context.description || ''), name: String(context.name || '') };
    return { ...profile, signature: sha(JSON.stringify({ pillars, readerTokens })) };
  }

  loadEvidence() {
    const rows = this.all(
      `SELECT l.event_id,e.evidence_id,e.origin_key,e.published_at,e.observed_at,e.content_hash,e.canonical_url,e.source_key,e.source_name,e.title,e.snapshot_json
       FROM event_evidence_links l JOIN event_evidence e ON e.evidence_id=l.evidence_id WHERE l.valid_to IS NULL`,
    );
    const map = new Map();
    for (const row of rows) { if (!map.has(row.event_id)) map.set(row.event_id, []); map.get(row.event_id).push(row); }
    return map;
  }
  loadClaims() {
    const claims = this.all('SELECT event_id,claim_id,predicate,value,unit,scope,status,supersedes_id FROM event_claims');
    const sourceRows = this.all('SELECT claim_id,evidence_id,stance,origin_group FROM event_claim_sources');
    const sources = new Map();
    for (const row of sourceRows) { if (!sources.has(row.claim_id)) sources.set(row.claim_id, []); sources.get(row.claim_id).push(row); }
    const map = new Map();
    for (const claim of claims) { if (!map.has(claim.event_id)) map.set(claim.event_id, []); map.get(claim.event_id).push({ ...claim, sources: sources.get(claim.claim_id) || [] }); }
    return map;
  }
  loadLatestChanges() {
    return new Map(this.all('SELECT c.* FROM event_changes c WHERE c.seq=(SELECT MAX(seq) FROM event_changes WHERE event_id=c.event_id)').map((row) => [row.event_id, { ...row, payload: parseJson(row.payload_json, {}) }]));
  }
  loadWorks() {
    const rows = this.all(
      `SELECT event_id,COUNT(DISTINCT candidate_id) AS works,MAX(created_at) AS latest_at FROM (
         SELECT r.event_id,c.id AS candidate_id,c.created_at FROM event_batch_refs r JOIN candidate_hotspots ch ON ch.hotspot_id=r.hotspot_id JOIN candidates c ON c.id=ch.candidate_row_id
         UNION
         SELECT r.event_id,c.id AS candidate_id,c.created_at FROM event_batch_refs r JOIN candidates c ON c.batch_id=r.batch_id AND c.hotspot_id=r.hotspot_id
       ) GROUP BY event_id`,
    );
    return new Map(rows.map((row) => [row.event_id, row]));
  }
  followedEventIds() {
    return new Set([
      ...this.all("SELECT object_id FROM event_follows WHERE account_id=? AND object_type='event'", ACCOUNT_ID).map((row) => row.object_id),
      ...this.all("SELECT DISTINCT l.event_id FROM event_follows f JOIN event_topic_links l ON l.topic_id=f.object_id WHERE f.account_id=? AND f.object_type='topic'", ACCOUNT_ID).map((row) => row.event_id),
    ]);
  }

  analyzeEventBase(event, context) {
    const { evidence, claims, latestChange: latestChanges, works, followedIds, profile, asOfMs } = context;
    // context.latestChange 是 eventId→最新变化 的 Map；这里取当前事件的最新变化（此前直接把 Map 当对象用，导致 D 永远为 0、重大进展榜永远为空）。
    const latestChange = latestChanges?.get?.(event.id) || null;
    const eventClaims = claims.get(event.id) || [];
    const ev = evidence.get(event.id) || [];
    const normalized = parseJson(event.normalized_json, {});
    const activeClaims = eventClaims.filter((claim) => !['superseded', 'retracted'].includes(claim.status));
    const disputes = activeClaims.filter((claim) => claim.status === 'disputed');
    const text = [event.title, normalized.topicLabel, normalized.objectLabel, normalized.description, ...(normalized.keywords || []), ...eventClaims.map((claim) => `${claim.value} ${claim.scope} ${claim.predicate}`)].join(' ').toLowerCase();
    const occurredTimes = ev.map((row) => occurredOf(row)).filter(Number.isFinite);
    const latestEvidenceAt = occurredTimes.length ? Math.max(...occurredTimes) : null;
    const effectiveMs = (() => { const t = Date.parse(event.last_progress_at || ''); if (Number.isFinite(t)) return t; return latestEvidenceAt ?? Date.parse(event.last_seen_at || event.created_at || '') ?? asOfMs; })();
    const ageHoursRaw = (asOfMs - effectiveMs) / 3600000;
    const futureAnomaly = ageHoursRaw < -1;
    const ageHours = Math.max(0, ageHoursRaw);
    const N = round1(clamp(100 * (2 ** (-ageHours / 24))));
    const sourceGroups = (windowStart, windowEnd) => new Set(ev.filter((row) => { const at = occurredOf(row); return Number.isFinite(at) && at >= windowStart && at <= windowEnd; }).map((row) => row.content_hash || row.evidence_id)).size;
    const sources24 = sourceGroups(asOfMs - 24 * 3600000, asOfMs);
    const sources3 = sourceGroups(asOfMs - 3 * 3600000, asOfMs);
    const sourcesPrev9 = sourceGroups(asOfMs - 12 * 3600000, asOfMs - 3 * 3600000);
    const allIndependent = new Set(ev.map((row) => row.content_hash || row.evidence_id)).size;
    const growth = (sources3 - sourcesPrev9 / 3) / (sourcesPrev9 / 3 + 2);
    const totalClaims = eventClaims.filter((claim) => claim.status !== 'superseded' && claim.status !== 'retracted');
    let D = 0, dReason = '尚无明确事实变化';
    if (latestChange) {
      const kind = latestChange.kind;
      if (['correction', 'manual_correction'].includes(kind)) { D = 100; dReason = '明确更正或人工核验改变事实'; }
      else if (kind === 'progress') { D = 80; dReason = '出现新动作或新条件'; }
      else if (['new_event', 'first_report'].includes(kind)) { D = totalClaims.length ? 60 : 40; dReason = totalClaims.length ? '首次形成明确事实' : '首次报道，尚无可比事实快照'; }
      else if (kind === 'manual_correction_undo') { D = 60; dReason = '人工撤销更正后恢复旧事实'; }
      else if (kind === 'source_added') { D = 0; dReason = '仅新增出处或转载，无事实增量'; }
      else if (kind === 'dispute') { D = 60; dReason = '出现不同说法，需要核验'; }
      else if (kind === 'backfill_report') { D = 0; dReason = '历史补录，不视为新近进展'; }
    }
    const pillarTokens = uniq(profile.pillars.flatMap((pillar) => tokensOf(pillar)));
    const pillarHits = pillarTokens.filter((token) => text.includes(token));
    const readerHits = profile.readerTokens.filter((token) => text.includes(token));
    const isFollowed = followedIds.has(event.id);
    const A = round1((pillarHits.length ? 50 : 0) + (readerHits.length ? 30 : 0) + (isFollowed ? 20 : 0));
    const aReason = `内容支柱命中 ${pillarHits.slice(0, 3).join('、') || '无'}；读者场景命中 ${readerHits.slice(0, 3).join('、') || '无'}；${isFollowed ? '已关注' : '未关注'}`;
    const affectedHits = hitTerms(text, AFFECTED_TERMS), impactHits = hitTerms(text, IMPACT_TERMS), deadlineHits = hitTerms(text, DEADLINE_TERMS), actionHits = hitTerms(text, ACTION_TERMS);
    const I = round1((affectedHits.length ? 25 : 0) + (impactHits.length ? 25 : 0) + (deadlineHits.length ? 25 : 0) + (actionHits.length ? 25 : 0));
    const iReason = `受影响人群 ${affectedHits[0] || '待查'}；成本收益 ${impactHits[0] || '待查'}；行动期限 ${deadlineHits[0] || '待查'}；可执行动作 ${actionHits[0] || '待查'}`;
    const locatable = ev.some((row) => /^https?:\/\//i.test(String(row.canonical_url || '')));
    const independentGroups = allIndependent;
    const citedClaims = eventClaims.filter((claim) => claim.sources?.length).length;
    const dated = ev.some((row) => Number.isFinite(Date.parse(row.published_at || '')));
    let E = (locatable ? 40 : 0) + (independentGroups >= 2 ? 25 : 0) + (citedClaims > 0 ? 25 : 0) + (dated ? 10 : 0);
    if (disputes.length) E = Math.min(E, 50);
    const eReason = `可定位出处 ${locatable ? 40 : 0}；独立佐证 ${independentGroups >= 2 ? 25 : 0}；关键说法有引用 ${citedClaims > 0 ? 25 : 0}；日期适用 ${dated ? 10 : 0}${disputes.length ? '；存在未决争议，上限50' : ''}`;
    const workInfo = works.get(event.id);
    const workCount = Number(workInfo?.works || 0);
    let U, uReason;
    if (!workCount) { U = 100; uReason = '尚无关联作品'; }
    else if (event.last_progress_at && workInfo.latest_at && event.last_progress_at > workInfo.latest_at) { U = 80; uReason = '已有作品后发生实质更新'; }
    else { U = 0; uReason = '相同事实已有作品覆盖'; }
    const hasImage = ev.some((row) => /"image"\s*:\s*"https?:\/\//i.test(row.snapshot_json || ''));
    const hasRights = ev.some((row) => /"imageRights"\s*:\s*"(?:cc|owned|authorized|public-domain)"/i.test(row.snapshot_json || ''));
    const comparable = activeClaims.length >= 2 || (ev.length >= 2 && ev[0].content_hash !== ev[1].content_hash);
    const stepwise = /步骤|教程|指南|如何|操作|配置|安装/.test(text);
    const M = (hasImage ? 25 : 0) + (comparable ? 25 : 0) + (stepwise ? 25 : 0) + (hasRights ? 25 : 0);
    const mMissing = [];
    if (!hasImage) mMissing.push('无可用截图或图片引用');
    if (hasImage && !hasRights) mMissing.push('图片权利状态未记录');
    if (!comparable) mMissing.push('暂无可比较结构或对照信息');
    if (!stepwise) mMissing.push('文本不适合分步表达');
    const missing = {};
    if (!allIndependent) { missing.H = '无有效出处'; missing.V = '无有效出处'; }
    if (!profile.pillars.length) missing.A = '账号画像未配置内容支柱';
    if (!locatable) missing.E = '缺少可定位原始出处';
    if (mMissing.length) missing.M = mMissing.join('；');
    const sortedEvidence = [...ev].sort((a, b) => String(b.published_at || b.observed_at || '').localeCompare(String(a.published_at || a.observed_at || '')));
    const snapshots = sortedEvidence.map((row) => { try { return JSON.parse(row.snapshot_json || '{}'); } catch { return {}; } });
    const sourcesBrief = sortedEvidence.slice(0, 3).map((row, index) => { const snap = snapshots[index] || {}; return { title: String(snap.title || row.title || '').trim(), sourceName: String(snap.sourceName || row.source_name || '').trim(), url: String(row.canonical_url || snap.url || snap.canonicalUrl || '').trim(), publishedAt: row.published_at || snap.publishedAt || null }; }).filter((item) => item.title || item.sourceName);
    const latestSummary = snapshots.map((snap) => String(snap.summary || '').trim()).find(Boolean) || '';
    const whenRaw = sourcesBrief[0]?.publishedAt || normalized.publishedAt || '';
    const whenMs = Date.parse(whenRaw);
    const whenValue = Number.isFinite(whenMs) ? new Date(whenMs).toISOString() : String(normalized.timeWindow || '').trim();
    const whereRaw = [normalized.where, normalized.region, normalized.location].find((value) => typeof value === 'string' && value.trim());
    const whereValue = whereRaw ? whereRaw.trim() : (sourcesBrief[0]?.sourceName ? `范围未明确（信息源：${sourcesBrief[0].sourceName}）` : '范围未明确');
    const brief = {
      summary: String(normalized.description || normalized.topicLabel || latestSummary || '').trim(),
      headline: sourcesBrief[0]?.title || '',
      // 5W1H：Who 主体 / What 最新报道事实 / When 报道时间 / Where 范围 / Why 为什么值得看 / How 报道摘要中的经过
      what: sourcesBrief[0]?.title || '',
      when: whenValue,
      where: whereValue,
      why: String(normalized.description || normalized.topicLabel || '').trim(),
      how: latestSummary,
      who: String(normalized.whoLabel || normalized.whoKey || '').trim(),
      action: String(normalized.actionLabel || normalized.actionType || event.action_type || '').trim(),
      object: String(normalized.objectLabel || normalized.objectKey || '').trim(),
      topic: String(normalized.topicLabel || '').trim(),
      reader: hitTerms(text, AFFECTED_TERMS)[0] || hitTerms(text, READER_TERMS)[0] || '',
      sources: sourcesBrief,
      verifiedFacts: activeClaims.filter((claim) => claim.status === 'verified').slice(0, 3).map((claim) => ({ scope: claim.scope || '', predicate: claim.predicate || '', value: claim.value, unit: claim.unit || '' })),
    };
    return {
      eventId: event.id, title: event.title, eventRev: event.event_rev, factRev: event.fact_rev,
      event, normalized, evidence: ev, claims: eventClaims, activeClaims, disputes, workCount, isFollowed,
      metrics: { N, H: null, V: null, D, A, I, E, U, M },
      missing, reasons: { N: `最近有效进展 ${new Date(effectiveMs).toISOString()}，ageHours=${round1(ageHours)}${futureAnomaly ? '（未来时间异常）' : ''}`, D: dReason, A: aReason, I: iReason, E: eReason, U: uReason, M: mMissing.join('；') || '视觉素材要素齐全' },
      brief,
      raw: { effectiveMs, futureAnomaly, sources24, sources3, sourcesPrev9, allIndependent, growth, latestEvidenceAt, hasImage, hasRights, comparable, stepwise, pillarHits, readerHits },
    };
  }

  applyPercentiles(baseItems) {
    // Each comparison pool shares one distribution. Equal values retain their midrank.
    const distributions = new Map();
    const midranks = (pool, field) => {
      const counts = new Map();
      for (const { raw } of pool) counts.set(raw[field], (counts.get(raw[field]) || 0) + 1);
      let less = 0;
      for (const value of [...counts.keys()].sort((a, b) => a - b)) {
        const equal = counts.get(value);
        counts.set(value, Number.isFinite(value) ? round1(((less + equal / 2) / pool.length) * 100) : null);
        less += equal;
      }
      return counts;
    };
    const groupsByCategory = new Map();
    for (const item of baseItems) { const key = item.event.action_type || '其他'; if (!groupsByCategory.has(key)) groupsByCategory.set(key, []); groupsByCategory.get(key).push(item); }
    for (const item of baseItems) {
      const sameCategory = groupsByCategory.get(item.event.action_type || '其他') || [];
      const pool = sameCategory.length >= 30 ? sameCategory : baseItems;
      if (!distributions.has(pool)) distributions.set(pool, [midranks(pool, 'sources24'), midranks(pool, 'growth')]);
      const [sourceCounts, growthValues] = distributions.get(pool);
      if (item.raw.allIndependent > 0) {
        item.metrics.H = sourceCounts.get(item.raw.sources24);
        item.reasons.H = `近24小时独立原始出处 ${item.raw.sources24}；可比样本 ${pool.length}${sameCategory.length >= 30 ? '（同类别）' : '（全库回退）'}`;
        item.metrics.V = growthValues.get(item.raw.growth);
        item.reasons.V = `近3小时新增独立出处 ${item.raw.sources3}；此前9小时折算3小时均值 ${round1(item.raw.sourcesPrev9 / 3)}；增速 ${round1(item.raw.growth)}；可比样本 ${pool.length}`;
      } else {
        delete item.metrics.H; delete item.metrics.V;
      }
      item.raw.hasSubstantiveChange = ['correction', 'manual_correction', 'progress', 'new_event', 'first_report', 'dispute', 'manual_correction_undo'].includes(item.raw.latestKind || '');
    }
  }

  formsFor(item) {
    const m = item.metrics;
    const articleFit = round1(m.E * 0.3 + m.I * 0.25 + m.D * 0.2 + m.A * 0.25);
    const latestClaim = item.activeClaims.find((claim) => claim.status !== 'disputed') || item.activeClaims[0] || item.claims[0];
    const verifiedClaim = item.activeClaims.find((claim) => claim.status === 'verified' && claim.value != null);
    // 结构化断言可能来自单一来源且抽取噪声较大（例如把价格/单位误挂到无关事件）。只有已验证(multi-source)且谓词可读时才拼进问题；否则问题只要求核验，不把原始值当结论。
    const PREDICATE_LABELS = { price: '价格', cost: '成本', fee: '费用', quota: '额度', rate: '费率', amount: '金额', date: '日期', deadline: '截止时间', version: '版本', model_release: '模型发布', feature: '功能', funding: '融资', users: '用户规模', response: '回应' };
    const predicateRaw = String(verifiedClaim?.predicate || '').trim();
    const predicateLabel = PREDICATE_LABELS[predicateRaw.toLowerCase()] || (/^[\u4e00-\u9fff]{2,10}$/.test(predicateRaw) ? predicateRaw : '');
    const scopeLabel = verifiedClaim?.scope ? `${verifiedClaim.scope}的` : '';
    const valueLabel = verifiedClaim ? `${verifiedClaim.value}${verifiedClaim.unit ? ` ${verifiedClaim.unit}` : ''}` : '';
    const claimQuestion = verifiedClaim && predicateLabel ? `「${item.title}」中${scopeLabel}${predicateLabel}为 ${valueLabel}，会影响哪些读者、需要满足什么条件？` : '';
    const targetReader = item.brief?.reader || '目标读者';
    const contextHint = String(item.brief?.summary || item.brief?.headline || '').trim().slice(0, 120);
    const defaultQuestion = claimQuestion || `「${item.title}」${contextHint ? `（${contextHint}）` : ''}目前有哪些可以核实的事实与关键变化？会影响${targetReader}的哪些选择、成本或行动，还需要核实什么？`;
    const articleReasons = [`证据充分度 ${m.E}`, `读者影响 ${m.I}`, `信息增量 ${m.D}`, `账号匹配 ${m.A}`];
    const articleGaps = [];
    if (m.I < 50) articleGaps.push('受影响人群、成本收益、期限或可执行动作仍待补');
    if (m.E < 40) articleGaps.push('缺少可定位原始出处或关键引用');
    if (!item.activeClaims.length) articleGaps.push('尚无可核验的结构化事实');
    const cardsFit = round1(m.M * 0.5 + m.E * 0.2 + m.N * 0.2 + m.A * 0.1);
    const cardsGaps = [];
    if (m.M < 50) cardsGaps.push('缺少可用图片或图片权利状态未明确');
    if (!item.raw.comparable && !item.raw.stepwise) cardsGaps.push('缺少对比结构或可拆解步骤');
    const shortFit = round1(m.N * 0.3 + m.D * 0.35 + m.A * 0.2 + m.E * 0.15);
    const shortOutline = verifiedClaim && predicateLabel
      ? `事实要点：${item.title}；${verifiedClaim.scope ? `${verifiedClaim.scope} ` : ''}${predicateLabel}=${verifiedClaim.value}${verifiedClaim.unit || ''}（多来源核实）。`
      : `事实要点：${item.title}。当前结构化说法尚未形成多来源核实，引用具体数字前请回看原始证据。`;
    return {
      questions: [
        { id: 'main', question: defaultQuestion, reason: '基于当前卡的最新结构化说法，可核验且有明确对象' },
        ...(item.activeClaims.length >= 2 ? [{ id: 'impact', question: `这些变化对${hitTerms(item.title.toLowerCase(), AFFECTED_TERMS)[0] || '目标读者'}的成本、选择或行动有什么影响？`, reason: '已有多个事实点，可进一步追问读者影响' }] : []),
        ...(item.disputes.length ? [{ id: 'verify', question: '当前存在哪些相互冲突的说法？各自依据和适用条件是什么？', reason: '存在未决争议，应先核验' }] : []),
      ],
      forms: [
        { format: 'article', label: '深度文章', fit: articleFit, suitable: articleFit >= 50 && m.E >= 40, reasons: articleReasons, gaps: articleGaps, question: defaultQuestion, nextStep: articleGaps.length ? '先补证或核对证据，再进入文章研判' : '可进入现有文章批次或人工选题入口' },
        { format: 'social_cards', label: '图文卡片', fit: cardsFit, suitable: cardsFit >= 50 && m.E >= 30, reasons: [`视觉素材 ${m.M}`, `证据充分度 ${m.E}`, `新鲜度 ${m.N}`, `账号匹配 ${m.A}`], gaps: cardsGaps, question: '哪些变更/步骤或对比值得做成图解？', nextStep: cardsGaps.length ? '补充有授权的图片或整理对比结构' : '可进入现有图文入口' },
        { format: 'short_post', label: '快速短帖', fit: shortFit, suitable: shortFit >= 45 && (item.activeClaims.length > 0 || item.evidence.length > 0), reasons: [`新鲜度 ${m.N}`, `信息增量 ${m.D}`, `账号匹配 ${m.A}`, `证据充分度 ${m.E}`], gaps: item.raw.comparable ? [] : ['缺少一句话可说明的事实或对比'], question: '用一句话说清变化及来源', nextStep: '可复制事实提纲；本阶段不自动生成平台草稿或发布', outline: shortOutline },
      ],
    };
  }

  coverageFor(weights, metrics) {
    const keys = Object.keys(weights);
    const known = keys.filter((key) => Number.isFinite(metrics[key]));
    const knownWeight = known.reduce((total, key) => total + weights[key], 0);
    const totalWeight = keys.reduce((total, key) => total + weights[key], 0);
    return { coverage: round1((totalWeight ? knownWeight / totalWeight : 0) * 100) / 100, score: known.length ? round1(known.reduce((total, key) => total + weights[key] * metrics[key], 0) / knownWeight) : null, contributions: Object.fromEntries(keys.map((key) => [key, Number.isFinite(metrics[key]) ? round1(weights[key] * metrics[key]) : null])) };
  }

  scoreBoards(item) {
    const m = item.metrics, boards = {};
    for (const [board, def] of Object.entries(BOARD_DEFINITIONS)) {
      if (board === 'latest') { boards[board] = { eligible: true, score: null, contributions: {}, coverage: 1 }; continue; }
      const knownRequired = (def.required || []).every((key) => Number.isFinite(m[key]));
      if (!knownRequired) { boards[board] = { eligible: false, reasonCode: 'LOW_COVERAGE', score: null, coverage: this.coverageFor(def.weights, m).coverage }; continue; }
      const calc = this.coverageFor(def.weights, m);
      let eligible = calc.coverage >= 0.7, reasonCode = eligible ? '' : 'LOW_COVERAGE';
      if (eligible) {
        if (board === 'rising' && !(Number.isFinite(m.V) && item.raw.sources3 >= 2 && item.raw.growth > 0)) { eligible = false; reasonCode = 'NOT_RISING'; }
        if (board === 'major' && !(m.D >= 80 && item.raw.hasSubstantiveChange)) { eligible = false; reasonCode = 'NO_MAJOR_CHANGE'; }
        // H/V 是全库百分位：近24h内只要有 1 个独立出处，H 就会落在约 93–100；旧阈值 H<50 在实时窗口下永远为空。
        // 因此潜力榜用窗口内相对低热度（H≤95）且账号匹配/证据达标的定义，避免空榜。
        if (board === 'potential' && !(Number.isFinite(m.H) && m.H <= 95 && m.A >= 65 && m.E >= 40)) { eligible = false; reasonCode = 'NOT_POTENTIAL'; }
        if (board === 'picked' && !(m.A >= 65 && m.I >= 50 && m.E >= 40)) { eligible = false; reasonCode = 'NOT_ACCOUNT_FIT'; }
        if (board === 'followup' && !((item.isFollowed || item.workCount > 0) && m.D >= 40)) { eligible = false; reasonCode = 'NOT_FOLLOWED'; }
      }
      boards[board] = { eligible, score: calc.score, contributions: calc.contributions, coverage: calc.coverage, reasonCode };
    }
    return boards;
  }

  analyzeAll({ asOf = Date.now(), persist = true } = {}) {
    const asOfMs = typeof asOf === 'number' ? asOf : Date.parse(asOf);
    if (!Number.isFinite(asOfMs)) throw httpError(422, 'asOf 时间无效');
    const profile = this.profile();
    const maxSeq = String(this.get('SELECT COALESCE(MAX(seq),0) AS seq FROM event_changes')?.seq || 0);
    const timeBucket = Math.floor(asOfMs / (15 * 60000));
    const settings = this.settings();
    const settingsSignature = sha(JSON.stringify(settings));
    // 关注状态会改变账号精选/值得跟进与“关注中”列表；纳入缓存键，关注/取消后同 asOf 也重新分析。
    const followSignature = sha(JSON.stringify([...this.followedEventIds()].sort()));
    const cacheKey = `${ACCOUNT_ID}:${profile.signature}:${settingsSignature}:${maxSeq}:${timeBucket}:${followSignature}:${RULE_VERSION}`;
    if (persist) {
      // The research worker owns a single hot result. Respect invalidation by other connections.
      if (this.hotAnalysis?.key === cacheKey &&
          this.get('SELECT 1 FROM opportunity_cache WHERE cache_key=? AND created_at=?', cacheKey, this.hotAnalysis.createdAt)) {
        return { ...this.hotAnalysis.result, cached: true };
      }
      const cached = this.get('SELECT payload_json,created_at FROM opportunity_cache WHERE cache_key=?', cacheKey);
      if (cached) {
        const payload = parseJson(cached.payload_json, null);
        if (payload && Array.isArray(payload.items)) {
          const result = { ...payload, rankings: this.rankItems(payload.items), cached: true, persisted: true };
          if (this.keepHot) this.hotAnalysis = { key: cacheKey, createdAt: cached.created_at, result };
          return result;
        }
      }
    }
    const events = this.all("SELECT * FROM tracked_events WHERE status='active' AND merged_into IS NULL ORDER BY id");
    const context = {
      evidence: this.loadEvidence(), claims: this.loadClaims(), latestChange: this.loadLatestChanges(),
      works: this.loadWorks(), followedIds: this.followedEventIds(), profile, asOfMs,
    };
    const base = events.map((event) => {
      const item = this.analyzeEventBase(event, context);
      item.raw.latestKind = context.latestChange.get(event.id)?.kind || '';
      return item;
    });
    this.applyPercentiles(base);
    const latestReports = new Map();
    for (const report of this.all('SELECT event_id,id,version,fact_rev,valid FROM event_research_reports ORDER BY version DESC')) {
      if (!latestReports.has(report.event_id)) latestReports.set(report.event_id, report);
    }
    const topicsByEvent = new Map();
    for (const row of this.all('SELECT l.event_id,t.id,t.name FROM event_topic_links l JOIN event_topics t ON t.id=l.topic_id')) {
      if (!topicsByEvent.has(row.event_id)) topicsByEvent.set(row.event_id, []);
      topicsByEvent.get(row.event_id).push({ id: row.id, name: row.name });
    }
    const items = base.map((item) => {
      const { forms, questions } = this.formsFor(item);
      const boards = this.scoreBoards(item);
      const inputDigest = sha(JSON.stringify({ eventRev: item.eventRev, factRev: item.factRev, profile: profile.signature, rule: RULE_VERSION, metrics: item.metrics, forms }));
      const reportSummary = latestReports.get(item.eventId);
      let researchStatus;
      if (reportSummary && Number(reportSummary.valid)) {
        researchStatus = Number(reportSummary.fact_rev) === Number(item.factRev)
          ? { state: 'researched', reportId: reportSummary.id, version: reportSummary.version, reasonCode: 'ALREADY_RESEARCHED', reason: '已有当前事实版本的研究报告' }
          : { state: 'stale', reportId: reportSummary.id, version: reportSummary.version, reasonCode: 'FACT_CHANGED', reason: '研究依据的事实版本已过期，请复核' };
      } else {
        researchStatus = { state: 'not_researched', reasonCode: 'BUDGET_EXHAUSTED', reason: settings.autoResearch.enabled ? '尚未派发自动研究' : '自动研究默认关闭；可人工指定问题' };
      }
      const topics = topicsByEvent.get(item.eventId) || [];
      const opportunity = {
        eventId: item.eventId, eventRev: item.eventRev, factRev: item.factRev, title: item.title, actionType: item.event.action_type,
        whoKey: item.event.who_key, objectKey: item.event.object_key, lastProgressAt: item.event.last_progress_at || item.event.last_seen_at,
        lastSeenAt: item.event.last_seen_at, effectiveAt: new Date(item.raw.effectiveMs).toISOString(), futureAnomaly: item.raw.futureAnomaly,
        evidenceCount: item.evidence.length, independentSources: item.raw.allIndependent, works: item.workCount, followed: item.isFollowed, brief: item.brief,
        topics: topics.map((topic) => ({ id: topic.id, name: topic.name })),
        metrics: item.metrics, missing: item.missing, reasons: item.reasons, forms, questions, coverageByBoard: {},
        boards, researchStatus, asOf: new Date(asOfMs).toISOString(), ruleVersion: RULE_VERSION, inputDigest,
        facts: { claims: item.activeClaims.length, disputes: item.disputes.length, unverified: item.activeClaims.filter((claim) => claim.status === 'source_statement').length },
      };
      for (const [board, value] of Object.entries(boards)) opportunity.coverageByBoard[board] = value.coverage;
      opportunity.coverage = boards.picked?.coverage ?? 1;
      return opportunity;
    });
    let persisted = false, persistenceWarning = null;
    const nowMs = Date.now();
    if (persist) {
      try {
        const payload = JSON.stringify({ asOf: new Date(asOfMs).toISOString(), profile, items });
        const prior = new Map(this.all('SELECT event_id,input_digest FROM account_opportunities WHERE account_id=?', ACCOUNT_ID).map(row => [row.event_id, row.input_digest]));
        const features = new Map(this.all('SELECT event_id,event_rev,fact_rev FROM opportunity_features').map(row => [row.event_id, row]));
        this.tx(() => {
          if (String(this.get('SELECT COALESCE(MAX(seq),0) AS seq FROM event_changes').seq) !== maxSeq) {
            throw new Error('事件已更新，等待下一轮刷新');
          }
          for (const item of items) {
            if (prior.get(item.eventId) !== item.inputDigest) this.run(
              `INSERT INTO account_opportunities(account_id,event_id,profile_signature,input_digest,event_rev,fact_rev,metrics_json,missing_json,reasons_json,forms_json,questions_json,coverage_json,computed_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(account_id,event_id) DO UPDATE SET profile_signature=excluded.profile_signature,input_digest=excluded.input_digest,event_rev=excluded.event_rev,fact_rev=excluded.fact_rev,metrics_json=excluded.metrics_json,missing_json=excluded.missing_json,reasons_json=excluded.reasons_json,forms_json=excluded.forms_json,questions_json=excluded.questions_json,coverage_json=excluded.coverage_json,computed_at=excluded.computed_at,updated_at=excluded.updated_at
               WHERE account_opportunities.input_digest<>excluded.input_digest`,
              ACCOUNT_ID, item.eventId, profile.signature, item.inputDigest, item.eventRev, item.factRev, JSON.stringify(item.metrics), JSON.stringify(item.missing), JSON.stringify(item.reasons), JSON.stringify(item.forms), JSON.stringify(item.questions), JSON.stringify(item.coverageByBoard), nowMs, nowMs,
            );
            const feature = features.get(item.eventId);
            if (feature?.event_rev === item.eventRev && feature.fact_rev === item.factRev) continue;
            this.run('INSERT OR IGNORE INTO opportunity_features(event_id,event_rev,fact_rev,rule_version,metrics_json,missing_json,reasons_json,computed_at) VALUES(?,?,?,?,?,?,?,?)',
              item.eventId, item.eventRev, item.factRev, RULE_VERSION, JSON.stringify(item.metrics), JSON.stringify(item.missing), JSON.stringify(item.reasons), nowMs);
            this.run('UPDATE opportunity_features SET event_rev=?,fact_rev=?,rule_version=?,metrics_json=?,missing_json=?,reasons_json=?,computed_at=? WHERE event_id=? AND (event_rev<>? OR fact_rev<>?)',
              item.eventRev, item.factRev, RULE_VERSION, JSON.stringify(item.metrics), JSON.stringify(item.missing), JSON.stringify(item.reasons), nowMs, item.eventId, item.eventRev, item.factRev);
          }
          this.run("INSERT INTO opportunity_offsets(name,cursor,updated_at) VALUES('event_changes',?,?) ON CONFLICT(name) DO UPDATE SET cursor=excluded.cursor,updated_at=excluded.updated_at", String(this.get('SELECT COALESCE(MAX(seq),0) AS seq FROM event_changes')?.seq || 0), nowMs);
          this.run('INSERT INTO opportunity_cache(cache_key,payload_json,created_at) VALUES(?,?,?) ON CONFLICT(cache_key) DO UPDATE SET payload_json=excluded.payload_json,created_at=excluded.created_at', cacheKey, payload, nowMs);
          // Retire obsolete analyses gradually. Frozen pages live in opportunity_snapshots.
          this.run('DELETE FROM opportunity_cache WHERE rowid IN (SELECT rowid FROM opportunity_cache WHERE cache_key LIKE ? ORDER BY created_at DESC LIMIT 2 OFFSET 2)', ACCOUNT_ID + ':%');
        });
        persisted = true;
        this.lastAnalysisError = '';
      } catch (error) {
        // 不静默吞掉持久化失败：返回警告并由指标接口暴露，页面不会把临时计算结果误当成已落库。
        this.lastAnalysisError = String(error?.message || error);
        persistenceWarning = this.lastAnalysisError;
      }
    }
    const result = { asOf: new Date(asOfMs).toISOString(), profile, items, rankings: this.rankItems(items), persisted, persistenceWarning, cached: false };
    if (persisted && this.keepHot) this.hotAnalysis = { key: cacheKey, createdAt: nowMs, result };
    return result;
  }
  rankItems(items) {
    const rankings = {};
    for (const board of Object.keys(BOARD_DEFINITIONS)) {
      let list = items.filter((item) => item.boards[board]?.eligible);
      if (board === 'latest') list = [...items];
      else list.sort((left, right) => Number(right.boards[board]?.score || 0) - Number(left.boards[board]?.score || 0) || String(right.lastProgressAt || '').localeCompare(String(left.lastProgressAt || '')) || right.eventId.localeCompare(left.eventId));
      if (board === 'latest') list.sort((left, right) => String(right.effectiveAt).localeCompare(String(left.effectiveAt)) || right.eventId.localeCompare(left.eventId));
      rankings[board] = list;
    }
    rankings.all = [...items].sort((left, right) => String(right.lastProgressAt || '').localeCompare(String(left.lastProgressAt || '')) || right.eventId.localeCompare(left.eventId));
    return rankings;
  }

  boardView(opportunity, board, rank) {
    const scoreInfo = opportunity.boards[board] || {};
    return {
      eventId: opportunity.eventId, title: opportunity.title, rank, score: board === 'latest' || board === 'all' ? null : scoreInfo.score,
      board, coverage: board === 'latest' || board === 'all' ? 1 : scoreInfo.coverage, contributions: scoreInfo.contributions || {},
      metrics: opportunity.metrics, missing: opportunity.missing, reasons: opportunity.reasons,
      forms: opportunity.forms, questions: opportunity.questions, researchStatus: opportunity.researchStatus,
      lastProgressAt: opportunity.lastProgressAt, effectiveAt: opportunity.effectiveAt, futureAnomaly: opportunity.futureAnomaly,
      eventRev: opportunity.eventRev, factRev: opportunity.factRev, evidenceCount: opportunity.evidenceCount, independentSources: opportunity.independentSources,
      works: opportunity.works, followed: opportunity.followed, topics: opportunity.topics, brief: opportunity.brief || null, facts: opportunity.facts, coverageByBoard: opportunity.coverageByBoard,
    };
  }
  listOpportunities({ board = 'picked', limit = 10, cursor = '0', asOf = null, topicId = '', format = '', q = '', followed = '', window = 'all' } = {}) {
    const validBoards = [...Object.keys(BOARD_DEFINITIONS), 'all'];
    if (!validBoards.includes(board)) throw httpError(422, `未知榜单：${board}`);
    const size = Math.min(100, Math.max(1, Number(limit) || 10));
    const offset = Math.max(0, Number(cursor) || 0);
    const windowKey = Object.hasOwn(WINDOW_HOURS, window) ? window : 'all';
    const windowHours = WINDOW_HOURS[windowKey];
    const filterDigest = sha(JSON.stringify({ topicId, format, q: String(q || '').trim().toLowerCase(), followed: followed === true || followed === '1' || followed === 'true' ? '1' : '', window: windowKey }));
    let snapshot = null;
    if (asOf) {
      const stored = this.get('SELECT payload_json FROM opportunity_snapshots WHERE snapshot_key=?', `${board}:${asOf}:${filterDigest}`);
      snapshot = stored ? parseJson(stored.payload_json, null) : null;
    }
    if (!snapshot) {
      const analysis = this.analyzeAll({ asOf: asOf ?? Date.now(), persist: true });
      let list = analysis.rankings[board] || [];
      const allCount = analysis.items.length;
      const eligibleCount = (analysis.rankings[board] || []).length;
      const windowSinceMs = windowHours ? Date.parse(analysis.asOf) - windowHours * 3600000 : null;
      if (windowHours) list = list.filter((item) => Date.parse(item.effectiveAt) >= windowSinceMs);
      if (topicId) list = list.filter((item) => item.topics.some((topic) => topic.id === topicId));
      if (format) list = list.filter((item) => item.forms.some((form) => form.format === format && form.suitable));
      if (followed === true || followed === '1' || followed === 'true') list = list.filter((item) => item.followed);
      if (q) {
        const needle = String(q).trim().toLowerCase();
        if (needle) list = list.filter((item) => `${item.title} ${JSON.stringify(item.reasons || {})} ${JSON.stringify(item.questions || [])} ${JSON.stringify(item.forms || [])}`.toLowerCase().includes(needle));
      }
      const items = list.map((item, index) => this.boardView(item, board, index + 1));
      snapshot = {
        board, boardLabel: board === 'all' ? '全部机会' : BOARD_DEFINITIONS[board].label, asOf: analysis.asOf,
        window: windowKey, windowLabel: WINDOW_LABELS[windowKey], windowSince: windowSinceMs ? new Date(windowSinceMs).toISOString() : null,
        boardVersion: `${RULE_VERSION}:${analysis.asOf}`, ruleVersion: RULE_VERSION,
        total: items.length, allEvents: allCount, eligible: eligibleCount, items,
        coverageNote: '规则结果基于当前可见证据；信息不足或低覆盖的指标已标为缺失，不填零、不参与自动派发。',
        persisted: analysis.persisted !== false, persistenceWarning: analysis.persistenceWarning || null, cached: Boolean(analysis.cached),
      };
      try {
        this.run('INSERT OR REPLACE INTO opportunity_snapshots(snapshot_key,account_id,board,as_of,created_at,payload_json) VALUES(?,?,?,?,?,?)', `${board}:${analysis.asOf}:${filterDigest}`, ACCOUNT_ID, board, analysis.asOf, Date.now(), JSON.stringify(snapshot));
        this.run('DELETE FROM opportunity_snapshots WHERE created_at<?', Date.now() - 2 * 86400000);
      } catch (error) {
        snapshot.persistenceWarning = `榜单快照未保存：${String(error?.message || error)}`;
      }
    }
    const page = snapshot.items.slice(offset, offset + size);
    return { ...snapshot, items: page, cursor: String(offset), nextCursor: offset + size < snapshot.items.length ? String(offset + size) : null, filteredTotal: snapshot.items.length };
  }
  opportunityDetail(eventId, { asOf = null } = {}) {
    const resolvedId = this.trackedEvents?.resolveEventId ? this.trackedEvents.resolveEventId(eventId) : eventId;
    if (asOf) {
      const stored = this.get('SELECT payload_json FROM opportunity_snapshots WHERE snapshot_key=?', `detail:${resolvedId}:${asOf}`);
      if (stored) { const frozen = parseJson(stored.payload_json, null); if (frozen) return { ...frozen, frozen: true }; }
    }
    const analysis = this.analyzeAll({ asOf: asOf ?? Date.now(), persist: true });
    const opportunity = analysis.items.find((item) => item.eventId === resolvedId);
    if (!opportunity) throw httpError(404, '事件不存在或没有机会分析');
    const tracked = this.trackedEvents?.eventDetail ? this.trackedEvents.eventDetail(resolvedId) : null;
    const reports = this.all('SELECT id,version,research_key,fact_rev,event_rev,question,status,valid,cost_json,created_at,superseded_by FROM event_research_reports WHERE event_id=? ORDER BY version DESC LIMIT 20', resolvedId);
    const settings = this.settings();
    const evidence = tracked?.evidence?.filter((row) => row.valid_to === null || !row.valid_to).map((row) => ({
      evidenceId: row.evidence_id, title: row.title, sourceName: row.source_name, url: row.canonical_url, publishedAt: row.published_at, observedAt: row.observed_at, relation: row.relation, contentHash: row.content_hash,
    })) || [];
    const result = {
      ...opportunity, works: tracked?.works || [], worksCount: opportunity.works, asOf: analysis.asOf, canonicalId: resolvedId !== String(eventId) ? resolvedId : null,
      evidence, card: tracked?.currentCard ? { cardRev: tracked.cardRev, title: tracked.currentCard.title, facts: tracked.currentCard.facts, disputes: tracked.currentCard.disputes, sourceStatements: tracked.currentCard.sourceStatements, timeline: tracked.currentCard.timeline } : null,
      reports: reports.map((report) => ({ ...report, cost: parseJson(report.cost_json, {}) })),
      researchBudget: { auto: settings.autoResearch, manual: settings.manualResearch, note: settings.autoResearch.enabled || settings.manualResearch.dailyCalls ? '自动研究按分组预算派发，人工研究使用独立额度；未配置额度或未启用时不会隐式调用模型。' : '自动与人工研究均默认关闭；本阶段只提供预算预览，不隐式借用打标或其他额度。' },
      previousResearch: opportunity.researchStatus,
    };
    try {
      this.run('INSERT OR REPLACE INTO opportunity_snapshots(snapshot_key,account_id,board,as_of,created_at,payload_json) VALUES(?,?,?,?,?,?)', `detail:${resolvedId}:${analysis.asOf}`, ACCOUNT_ID, 'detail', analysis.asOf, Date.now(), JSON.stringify(result));
    } catch (error) {
      result.persistenceWarning = `详情快照未保存：${String(error?.message || error)}`;
    }
    return result;
  }
  recordFeedback(input = {}) {
    const eventId = String(input.eventId || '');
    const action = String(input.action || '');
    if (!['viewed', 'selected', 'saved_for_later', 'ignored', 'dismissed', 'researched'].includes(action)) throw httpError(422, '反馈动作无效');
    const event = this.get('SELECT id FROM tracked_events WHERE id=?', eventId);
    if (!event) throw httpError(404, '事件不存在');
    const info = this.run('INSERT INTO opportunity_feedback(account_id,event_id,board,snapshot,action,reason,created_at) VALUES(?,?,?,?,?,?,?)', ACCOUNT_ID, eventId, String(input.board || ''), String(input.snapshot || ''), action, String(input.reason || ''), Date.now());
    return { ok: true, id: Number(info.lastInsertRowid) };
  }
  metrics() {
    const events = this.get("SELECT count(*) AS count FROM tracked_events WHERE status='active' AND merged_into IS NULL")?.count || 0;
    const analyzed = this.get('SELECT count(*) AS count FROM account_opportunities WHERE account_id=?', ACCOUNT_ID)?.count || 0;
    const stale = this.get(
      `SELECT count(*) AS count FROM tracked_events e LEFT JOIN account_opportunities a ON a.event_id=e.id AND a.account_id=?
       WHERE e.status='active' AND e.merged_into IS NULL AND (a.event_id IS NULL OR a.event_rev<>e.event_rev OR a.fact_rev<>e.fact_rev)`, ACCOUNT_ID,
    )?.count || 0;
    const jobs = this.all('SELECT state,count(*) AS count FROM opportunity_jobs GROUP BY state');
    const feedback = this.all('SELECT action,count(*) AS count FROM opportunity_feedback GROUP BY action');
    const tasks = this.all('SELECT status,count(*) AS count FROM event_research_tasks GROUP BY status');
    const reports = this.get('SELECT count(*) AS count FROM event_research_reports WHERE valid=1')?.count || 0;
    const features = Object.fromEntries(['H', 'V', 'A', 'I', 'E', 'U', 'M'].map((key) => [key, this.get(`SELECT count(*) AS count FROM account_opportunities WHERE json_extract(metrics_json,'$.${key}') IS NOT NULL`)?.count || 0]));
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
    const ledger = this.all('SELECT pool,SUM(reserved_calls) reservedCalls,SUM(settled_calls) settledCalls,SUM(reserved_tokens) reservedTokens,SUM(settled_tokens) settledTokens FROM research_usage_ledger WHERE account_id=? AND day=? GROUP BY pool', ACCOUNT_ID, today);
    const oldest = this.get("SELECT MIN(created_at) AS oldest FROM opportunity_jobs WHERE state IN ('pending','running')")?.oldest || null;
    return {
      events, analyzed, stale, coverage: { totalEvents: events, analyzed, stale, fieldsKnown: features },
      backlog: Object.fromEntries(jobs.map((job) => [job.state, job.count])), oldestPendingAt: oldest, oldestWaitSec: oldest ? Math.round((Date.now() - oldest) / 1000) : 0,
      feedback: Object.fromEntries(feedback.map((row) => [row.action, row.count])), researchTasks: Object.fromEntries(tasks.map((row) => [row.status, row.count])), validReports: reports,
      usageToday: ledger, ruleVersion: RULE_VERSION, modelEnhancement: this.settings().modelEnhancement, autoResearch: this.settings().autoResearch,
      analysisLatencyP95Ms: null, lastAutoDispatchAt: null, lastAnalysisError: this.lastAnalysisError || null,
      lastResearchError: this.lastResearchError || null,
    };
  }

  planPreview(input = {}) {
    const settings = this.settings();
    const budget = { ...settings.autoResearch, ...(input.budget || {}) };
    const analysis = this.analyzeAll({ asOf: input.asOf ?? Date.now(), persist: false });
    const groups = [['picked', 0.3], ['rising', 0.2], ['potential', 0.2], ['major', 0.15], ['followup', 0.05], ['explore', 0.1]];
    const dailyQuestions = budget.dailyQuestions || 0;
    const quota = groups.map(([board, ratio]) => ({ board, quota: Math.floor(dailyQuestions * ratio), remainder: dailyQuestions * ratio - Math.floor(dailyQuestions * ratio) }));
    let remaining = dailyQuestions - quota.reduce((total, item) => total + item.quota, 0);
    for (const item of [...quota].sort((a, b) => b.remainder - a.remainder)) { if (remaining <= 0) break; item.quota += 1; remaining -= 1; }
    const selected = [], seenEvent = new Set(), seenQuestion = new Set();
    for (const { board, quota: count } of quota) {
      if (board === 'explore') {
        const explore = analysis.items.filter((item) => !seenEvent.has(item.eventId) && item.metrics.A >= 65 && item.metrics.I >= 40 && item.facts.claims > 0 && item.facts.disputes === 0 && item.evidenceCount > 0 && item.researchStatus.state === 'not_researched').sort((a, b) => String(a.lastProgressAt || '').localeCompare(String(b.lastProgressAt || '')));
        let taken = 0;
        for (const item of explore) { if (taken >= count) break; const question = item.questions[0]; if (!question || seenQuestion.has(question.question)) continue; seenEvent.add(item.eventId); seenQuestion.add(question.question); selected.push({ eventId: item.eventId, eventTitle: item.title, summary: item.brief?.summary || '', board: 'explore', questionKey: sha(question.question), question: question.question, reason: item.brief?.summary || '长期未曝光但有明确读者场景的探索机会' }); taken += 1; }
        continue;
      }
      const list = analysis.rankings[board] || [];
      let taken = 0;
      for (const item of list) {
        if (taken >= count) break;
        if (seenEvent.has(item.eventId)) continue;
        const question = item.questions[0]; if (!question) continue;
        if (board === 'potential' && !(Number.isFinite(item.metrics.H) && item.metrics.H < 50 && item.metrics.A >= 65 && item.metrics.E >= 40)) continue;
        if (!(item.facts.claims > 0 && item.facts.disputes === 0 && item.evidenceCount > 0 && item.researchStatus.state === 'not_researched')) continue;
        seenEvent.add(item.eventId); seenQuestion.add(question.question); selected.push({ eventId: item.eventId, eventTitle: item.title, summary: item.brief?.summary || '', board, questionKey: sha(question.question), question: question.question, reason: item.brief?.summary || item.reasons.D || item.reasons.A });
        taken += 1;
      }
    }
    const previewHash = sha(JSON.stringify({ date: input.date || null, dailyQuestions, calls: budget.dailyCalls || 0, tokens: budget.dailyTokens || 0, selected: selected.map((item) => [item.eventId, item.board, item.questionKey]) }));
    return {
      enabled: Boolean(budget.enabled), dailyQuestions, provider: budget.provider || '', estimated: { questions: selected.length, callsMin: selected.length, callsMax: selected.length * 6, tokensMin: selected.length * 1200, tokensMax: selected.length * 12000, cost: 'unknown', note: '模型价格或用量未知时费用不显示为零；仅预览，不调用模型、不写入任务。' },
      groups: quota, selected, skipped: analysis.items.length - seenEvent.size, previewHash, strategyVersion: RULE_VERSION,
      reason: budget.enabled ? '' : '自动研究默认关闭；本预览不派发任务。',
    };
  }
  runPlan(input = {}) {
    const settings = this.settings();
    if (!input.requestId) throw httpError(422, '缺少 requestId');
    const existing = this.get('SELECT * FROM research_plans WHERE request_id=?', String(input.requestId));
    if (existing) {
      if (existing.preview_hash !== String(input.previewHash || '')) throw httpError(409, '同一 requestId 的计划参数已变化', { code: 'IDEMPOTENCY_CONFLICT' });
      return { ...parseJson(existing.result_json, {}), planId: existing.id, status: existing.status, replayed: true };
    }
    if (!settings.autoResearch.enabled || !settings.autoResearch.provider || !settings.autoResearch.dailyQuestions || !settings.autoResearch.dailyCalls || !settings.autoResearch.dailyTokens) throw httpError(409, '自动研究未启用或预算不完整', { code: 'AUTO_DISABLED' });
    const preview = this.planPreview(input);
    if (preview.previewHash !== input.previewHash) throw httpError(409, '计划参数或证据版本已变化，请重新预览', { code: 'PREVIEW_CONFLICT' });
    const planId = `plan_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const now = Date.now();
    const today = this.dayOf(now);
    return this.tx(() => {
      this.run('INSERT INTO research_plans(id,plan_date,strategy_version,budget_json,preview_hash,status,request_id,result_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)', planId, today, RULE_VERSION, JSON.stringify(settings.autoResearch), preview.previewHash, 'ran', String(input.requestId), '{}', now);
      const usedQuestions = Number(this.get("SELECT count(*) AS count FROM event_research_tasks WHERE account_id=? AND mode='auto' AND created_at>=? AND status<>'cancelled'", ACCOUNT_ID, this.startOfDayMs(now))?.count || 0);
      const remainingQuestions = Math.max(0, Number(settings.autoResearch.dailyQuestions || 0) - usedQuestions);
      const tasks = [];
      let budgetStopped = false;
      preview.selected.forEach((item, index) => {
        const base = { planId, eventId: item.eventId, board: item.board, rank: index + 1, group: item.board, questionKey: item.questionKey };
        if (index >= remainingQuestions) {
          this.run('INSERT OR REPLACE INTO research_plan_items(plan_id,event_id,board,rank,group_name,selected,reason_code,question_key) VALUES(?,?,?,?,?,0,?,?)', planId, item.eventId, item.board, index + 1, item.board, 'BUDGET_EXHAUSTED', item.questionKey);
          return;
        }
        if (budgetStopped) {
          this.run('INSERT OR REPLACE INTO research_plan_items(plan_id,event_id,board,rank,group_name,selected,reason_code,question_key) VALUES(?,?,?,?,?,0,?,?)', planId, item.eventId, item.board, index + 1, item.board, 'BUDGET_EXHAUSTED', item.questionKey);
          return;
        }
        const event = this.get('SELECT * FROM tracked_events WHERE id=?', item.eventId);
        if (!event) {
          this.run('INSERT OR REPLACE INTO research_plan_items(plan_id,event_id,board,rank,group_name,selected,reason_code,question_key) VALUES(?,?,?,?,?,0,?,?)', planId, item.eventId, item.board, index + 1, item.board, 'EVENT_GONE', item.questionKey);
          return;
        }
        const taskPreview = this.researchPreview({ eventId: item.eventId, question: item.question, factRev: event.fact_rev }, { pool: 'auto' });
        if (taskPreview.reuse?.type === 'report' || taskPreview.reuse?.type === 'task') {
          this.run('INSERT OR REPLACE INTO research_plan_items(plan_id,event_id,board,rank,group_name,selected,reason_code,question_key) VALUES(?,?,?,?,?,1,?,?)', planId, item.eventId, item.board, index + 1, item.board, taskPreview.reuse.type === 'report' ? 'ALREADY_RESEARCHED' : 'IN_FLIGHT', item.questionKey);
          tasks.push({ ...base, ...(taskPreview.reuse.type === 'report' ? { reportId: taskPreview.reuse.reportId } : { taskId: taskPreview.reuse.taskId, status: taskPreview.reuse.status }), reused: true });
          return;
        }
        if (taskPreview.evidenceGaps.length) {
          this.run('INSERT OR REPLACE INTO research_plan_items(plan_id,event_id,board,rank,group_name,selected,reason_code,question_key) VALUES(?,?,?,?,?,0,?,?)', planId, item.eventId, item.board, index + 1, item.board, 'EVIDENCE_GAP', item.questionKey);
          tasks.push({ ...base, status: 'skipped', reasonCode: 'EVIDENCE_GAP' });
          return;
        }
        const created = this.createAutoTask(taskPreview, {
          planId, eventId: item.eventId, board: item.board, questionKey: item.questionKey,
          requestId: `auto:${planId}:${item.board}:${item.eventId}:${item.questionKey}`,
          provider: String(settings.autoResearch.provider || ''),
        });
        tasks.push({ ...base, ...created });
        if (created.status === 'waiting_budget') budgetStopped = true;
        this.run(
          'INSERT OR REPLACE INTO research_plan_items(plan_id,event_id,board,rank,group_name,selected,reason_code,question_key) VALUES(?,?,?,?,?,?,?,?)',
          planId, item.eventId, item.board, index + 1, item.board, created.status === 'queued' ? 1 : 0, created.status === 'queued' ? 'SELECTED' : 'BUDGET_EXHAUSTED', item.questionKey,
        );
      });
      const result = {
        planId, status: 'ran', previewHash: preview.previewHash,
        selected: tasks.filter((task) => task.status === 'queued' || task.reused).length,
        queued: tasks.filter((task) => task.status === 'queued').length,
        reused: tasks.filter((task) => task.reused).length,
        waitingBudget: tasks.filter((task) => task.status === 'waiting_budget').length,
        tasks, dailyQuestions: settings.autoResearch.dailyQuestions, remainingQuestionsAfterRun: Math.max(0, remainingQuestions - tasks.filter((task) => task.taskId).length),
      };
      this.run('UPDATE research_plans SET result_json=? WHERE id=?', JSON.stringify(result), planId);
      return result;
    });
  }
  createAutoTask(preview, { requestId, provider }) {
    const taskId = `research_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const now = Date.now();
    const eventRow = this.get('SELECT event_rev FROM tracked_events WHERE id=?', preview.eventId);
    this.run(
      `INSERT INTO event_research_tasks(id,request_id,research_key,mode,account_id,event_id,event_rev,fact_rev,question,question_norm,profile_signature,config_signature,template_version,evidence_ids_json,frozen_input_json,status,preview_hash,pool,provider,due_at,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      taskId, requestId, preview.researchKey, 'auto', ACCOUNT_ID, preview.eventId, eventRow?.event_rev || 1, preview.factRev,
      preview.question, preview.questionNorm, preview.profileSignature, preview.configSignature, TEMPLATE_VERSION,
      JSON.stringify(preview.evidenceIds), JSON.stringify({ question: preview.question, factRev: preview.factRev, evidenceIds: preview.evidenceIds, mode: preview.mode || 'quick' }), 'queued', preview.previewHash, 'auto', provider, 0, now, now,
    );
    const reserved = preview.canStart ? this.reserveResearchBudget({ pool: 'auto', taskId, provider, attempt: 1, mode: preview.mode || 'quick' }) : { ok: false, reason: preview.reasonCode || 'BUDGET_EXHAUSTED' };
    if (!reserved.ok) {
      this.run("UPDATE event_research_tasks SET status='waiting_budget',error_code=?,current_step='preflight' WHERE id=?", reserved.reason || 'BUDGET_EXHAUSTED', taskId);
      return { taskId, status: 'waiting_budget', reused: false, reasonCode: reserved.reason || 'BUDGET_EXHAUSTED' };
    }
    return { taskId, status: 'queued', reused: false, reasonCode: '' };
  }
  researchPreview(input = {}, { pool = 'manual' } = {}) {
    const eventId = String(input.eventId || '');
    const question = String(input.question || '').trim();
    if (!eventId || !question) throw httpError(422, '需要事件与问题');
    const resolvedId = this.trackedEvents?.resolveEventId ? this.trackedEvents.resolveEventId(eventId) : eventId;
    const event = this.get('SELECT * FROM tracked_events WHERE id=?', resolvedId);
    if (!event) throw httpError(404, '事件不存在');
    const factRev = Number(input.factRev ?? event.fact_rev);
    if (factRev !== Number(event.fact_rev)) throw httpError(409, '事件事实版本已变化，请刷新', { code: 'FACT_VERSION_CONFLICT' });
    const questionNorm = question.normalize('NFKC').replace(/\s+/g, ' ').replace(/[，。！？；：,.!?;:]+/g, ' ').trim().toLowerCase();
    const researchMode = input.mode === 'deep' || input.researchMode === 'deep' ? 'deep' : 'quick';
    const settings = this.settings();
    const activeEvidence = this.all('SELECT e.evidence_id FROM event_evidence_links l JOIN event_evidence e ON e.evidence_id=l.evidence_id WHERE l.event_id=? AND l.valid_to IS NULL', resolvedId).map((row) => row.evidence_id);
    const evidenceIds = Array.isArray(input.evidenceIds) && input.evidenceIds.length ? uniq(input.evidenceIds.map(String)) : activeEvidence;
    if (evidenceIds.some((id) => !activeEvidence.includes(id))) throw httpError(422, '证据不属于当前事件版本');
    const profile = this.profile();
    const poolSettings = pool === 'auto' ? settings.autoResearch : settings.manualResearch;
    const provider = String(poolSettings.provider || '');
    // 研究配置签名覆盖账号画像、服务商、模板版本、研究池与可用搜索工具；证据范围单独进入研究键。
    const configSignature = sha(JSON.stringify({ provider, profile: profile.signature, template: TEMPLATE_VERSION, pool, mode: researchMode, search: Boolean(poolSettings.dailySearchCalls) }));
    const evidenceDigest = sha(evidenceIds.slice().sort().map((id) => [id, this.get('SELECT content_hash FROM event_evidence WHERE evidence_id=?', id)?.content_hash || '']));
    const researchKey = sha(JSON.stringify({ account: ACCOUNT_ID, eventId: resolvedId, factRev, questionNorm, evidenceDigest, configSignature, template: TEMPLATE_VERSION }));
    const activeTask = this.get("SELECT * FROM event_research_tasks WHERE research_key=? AND status IN ('queued','running','waiting_budget','needs_evidence','retry_wait','reconciling')", researchKey);
    const report = this.get('SELECT * FROM event_research_reports WHERE research_key=? AND valid=1 ORDER BY version DESC LIMIT 1', researchKey);
    const gaps = [];
    if (!evidenceIds.length) gaps.push('缺少可定位证据');
    if (!this.get("SELECT 1 FROM event_claims WHERE event_id=? AND status NOT IN ('superseded','retracted') LIMIT 1", resolvedId)) gaps.push('当前事实版本没有结构化事实，需先补证或核验');
    if (this.get("SELECT 1 FROM event_claims WHERE event_id=? AND status='disputed' LIMIT 1", resolvedId)) gaps.push('存在未决争议，应派发核验问题而非结论');
    const remaining = this.budgetRemaining(pool);
    const providerReady = this.providerAvailable(provider);
    const searchRequired = researchMode === 'deep' ? 1 : 0;
    const searchReady = remaining.searchCalls >= searchRequired;
    const canStart = Boolean(remaining.configured && providerReady && remaining.calls >= 1 && remaining.tokens >= this.estimatedResearchTokens(researchMode) && searchReady);
    const previewHash = sha(JSON.stringify({ researchKey, evidenceIds: [...evidenceIds].sort(), gaps }));
    const reasonCode = report ? 'ALREADY_RESEARCHED' : activeTask ? 'IN_FLIGHT' : gaps.length ? 'EVIDENCE_GAP' : !remaining.configured ? 'BUDGET_EXHAUSTED' : !providerReady ? 'MODEL_UNAVAILABLE' : !searchReady ? 'SEARCH_BUDGET_EXHAUSTED' : !canStart ? 'BUDGET_EXHAUSTED' : '';
    return {
      eventId: resolvedId, factRev, evidenceIds, question, questionNorm, researchKey, previewHash,
      pool, provider, configSignature, profileSignature: profile.signature, evidenceDigest, mode: researchMode,
      modeLabel: researchMode === 'deep' ? '深度研究（尝试联网搜索补充原始出处/反方观点，成本更高）' : '快速分析（只用已有冻结证据）',
      reuse: report ? { type: 'report', reportId: report.id, version: report.version } : activeTask ? { type: 'task', taskId: activeTask.id, status: activeTask.status } : null,
      evidenceGaps: gaps, budget: { ...poolSettings, configured: Boolean(remaining.configured && providerReady), remainingCalls: remaining.calls, remainingTokens: remaining.tokens, remainingSearchCalls: remaining.searchCalls, searchRequired, spent: remaining.spent, reserveTokens: this.estimatedResearchTokens(researchMode) },
      estimate: researchMode === 'deep'
        ? { callsMin: 1, callsMax: 8, tokensMin: 2000, tokensMax: 30000, cost: 'unknown', note: '深度研究会尝试联网搜索补充出处与反方观点，费用与耗时高于快速分析；模型价格或用量未知时不显示为零。' }
        : { callsMin: 1, callsMax: 1, tokensMin: 1200, tokensMax: 12000, cost: 'unknown', note: '快速分析只基于冻结证据的一次模型调用；模型价格或用量未知时不显示费用为零。' },
      canStart: canStart && gaps.length === 0,
      reasonCode,
      reason: report ? '已有相同问题、证据范围与配置的有效报告，可直接复用' : activeTask ? '已有相同研究键的在途任务，重复提交会复用' : gaps.length ? gaps[0] : canStart ? '可进入研究队列并预留首步预算' : !remaining.configured ? '研究额度未配置；问题可暂存，不影响查看已有材料与规则榜' : !providerReady ? '所选模型服务商不可用' : !searchReady ? '今日联网搜索次数额度不足；深度研究任务会保留为 waiting_budget，快速分析不受影响' : '今日研究调用或 Token 剩余额度不足；任务会保留为 waiting_budget',
    };
  }
  createResearchTask(input = {}) {
    const requestId = String(input.requestId || '').trim();
    if (!requestId) throw httpError(422, '缺少 requestId');
    const existing = this.get('SELECT * FROM event_research_tasks WHERE request_id=?', requestId);
    if (existing) {
      if (existing.preview_hash !== String(input.previewHash || '')) throw httpError(409, '同一 requestId 的参数已变化');
      return { taskId: existing.id, status: existing.status, replayed: true };
    }
    const preview = this.researchPreview(input, { pool: 'manual' });
    if (preview.previewHash !== String(input.previewHash || '')) throw httpError(409, '预览已失效，请重新预览', { code: 'PREVIEW_CONFLICT' });
    if (preview.reuse?.type === 'report') return { reportId: preview.reuse.reportId, status: 'completed', reused: true };
    if (preview.reuse?.type === 'task') return { taskId: preview.reuse.taskId, status: preview.reuse.status, reused: true };
    const taskId = `research_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    let status = preview.canStart ? 'queued' : preview.evidenceGaps.length ? 'needs_evidence' : 'waiting_budget';
    return this.tx(() => {
      const settings = this.settings();
      const provider = String(settings.manualResearch.provider || '');
      const now = Date.now();
      const eventRow = this.get('SELECT event_rev FROM tracked_events WHERE id=?', preview.eventId);
      this.run(
        `INSERT INTO event_research_tasks(id,request_id,research_key,mode,account_id,event_id,event_rev,fact_rev,question,question_norm,profile_signature,config_signature,template_version,evidence_ids_json,frozen_input_json,status,preview_hash,pool,provider,due_at,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        taskId, requestId, preview.researchKey, 'manual', ACCOUNT_ID, preview.eventId, eventRow?.event_rev || 1, preview.factRev,
        preview.question, preview.questionNorm, preview.profileSignature, preview.configSignature, TEMPLATE_VERSION, JSON.stringify(preview.evidenceIds), JSON.stringify({ question: preview.question, factRev: preview.factRev, evidenceIds: preview.evidenceIds, mode: preview.mode }), status, input.previewHash, 'manual', provider, 0, now, now,
      );
      if (status === 'queued') {
        const reserved = this.reserveResearchBudget({ pool: 'manual', taskId, provider, attempt: 1, mode: preview.mode });
        if (!reserved.ok) {
          status = 'waiting_budget';
          this.run("UPDATE event_research_tasks SET status='waiting_budget',error_code='BUDGET_EXHAUSTED',current_step='preflight' WHERE id=?", taskId);
        }
      } else {
        this.run('UPDATE event_research_tasks SET error_code=?,current_step=? WHERE id=?', status === 'needs_evidence' ? 'EVIDENCE_GAP' : 'BUDGET_EXHAUSTED', 'preflight', taskId);
      }
      return { taskId, status, reused: false, reasonCode: preview.reasonCode };
    });
  }
  getResearchTask(taskId) {
    const task = this.get('SELECT * FROM event_research_tasks WHERE id=?', taskId);
    if (!task) throw httpError(404, '研究任务不存在');
    return { ...task, evidenceIds: parseJson(task.evidence_ids_json, []), frozenInput: parseJson(task.frozen_input_json, {}), usage: parseJson(task.usage_json, {}) };
  }
  cancelResearchTask(taskId) {
    const task = this.get('SELECT * FROM event_research_tasks WHERE id=?', taskId);
    if (!task) throw httpError(404, '研究任务不存在');
    if (task.status === 'cancelled') return this.getResearchTask(taskId);
    if (['completed', 'failed'].includes(task.status)) throw httpError(409, '任务已结束，不能取消');
    const wasRunning = task.status === 'running';
    this.run("UPDATE event_research_tasks SET status='cancelled',current_step='cancelled',error_code='CANCELLED',lease_token=NULL,lease_until=0,due_at=0,updated_at=? WHERE id=?", Date.now(), taskId);
    // 尚未发出的排队任务确认可释放预留；已发出的模型调用由执行器返回后按实际/未知用量结算。
    if (!wasRunning) this.run("UPDATE research_usage_ledger SET status='released',updated_at=? WHERE task_id=? AND status='reserved'", Date.now(), taskId);
    return this.getResearchTask(taskId);
  }
  retryResearchTask(taskId, input = {}) {
    const task = this.get('SELECT * FROM event_research_tasks WHERE id=?', taskId);
    if (!task) throw httpError(404, '研究任务不存在');
    if (['queued', 'running', 'completed'].includes(task.status)) return this.getResearchTask(taskId);
    const event = this.get('SELECT * FROM tracked_events WHERE id=?', task.event_id);
    if (!event || Number(event.fact_rev) !== Number(task.fact_rev)) throw httpError(409, '事实版本已变化，旧任务不能直接重试，请重新预览');
    const pool = task.pool || (task.mode === 'auto' ? 'auto' : 'manual');
    const frozen = parseJson(task.frozen_input_json, {});
    const preview = this.researchPreview({ eventId: task.event_id, question: task.question, factRev: task.fact_rev, evidenceIds: parseJson(task.evidence_ids_json, []), mode: frozen.mode || 'quick' }, { pool });
    if (preview.researchKey !== task.research_key) throw httpError(409, '研究配置、证据范围或问题已变化，请重新创建研究任务', { code: 'RESEARCH_KEY_CHANGED' });
    let status = preview.canStart ? 'queued' : preview.evidenceGaps.length ? 'needs_evidence' : 'waiting_budget';
    if (status === 'queued') {
      const nextAttempt = Number(task.attempts || 0) + 1;
      const reserved = this.reserveResearchBudget({ pool, taskId, provider: task.provider || this.poolSettings(pool).provider, attempt: nextAttempt, mode: preview.mode });
      if (!reserved.ok) status = 'waiting_budget';
    }
    this.run(
      "UPDATE event_research_tasks SET status=?,error_code=?,current_step=?,lease_token=NULL,lease_until=0,due_at=0,updated_at=? WHERE id=?",
      status, status === 'queued' ? null : status === 'needs_evidence' ? 'EVIDENCE_GAP' : 'BUDGET_EXHAUSTED', status === 'queued' ? 'queued' : 'preflight', Date.now(), taskId,
    );
    return this.getResearchTask(taskId);
  }
  getResearchReport(reportId) {
    const report = this.get('SELECT * FROM event_research_reports WHERE id=?', reportId);
    if (!report) throw httpError(404, '研究报告不存在');
    return { ...report, evidenceManifest: parseJson(report.evidence_manifest_json, []), content: parseJson(report.content_json, {}), cost: parseJson(report.cost_json, {}) };
  }
  listResearchTasks({ limit = 50, status = '' } = {}) {
    const rows = this.all('SELECT t.*, e.title AS event_title FROM event_research_tasks t LEFT JOIN tracked_events e ON e.id=t.event_id ORDER BY t.created_at DESC, t.id DESC LIMIT ?', Math.max(1, Math.min(200, Number(limit) || 50)));
    return { items: rows.filter((row) => !status || row.status === status).map((row) => {
      const report = this.get('SELECT id,version,valid,status FROM event_research_reports WHERE event_id=? AND question=? ORDER BY version DESC LIMIT 1', row.event_id, row.question);
      return { id: row.id, eventId: row.event_id, eventTitle: row.event_title || row.event_id, question: row.question, mode: parseJson(row.frozen_input_json, {}).mode || 'quick', pool: row.pool || (row.mode === 'auto' ? 'auto' : 'manual'), status: row.status, errorCode: row.error_code || '', currentStep: row.current_step || '', factRev: row.fact_rev, reportId: report?.id || null, reportVersion: report?.version || null, reportValid: report ? Boolean(report.valid) : null, createdAt: row.created_at, updatedAt: row.updated_at };
    }) };
  }
  listResearchReports({ limit = 30 } = {}) {
    const rows = this.all('SELECT r.id,r.version,r.event_id,r.fact_rev,r.question,r.status,r.valid,r.superseded_by,r.created_at,e.title AS event_title FROM event_research_reports r LEFT JOIN tracked_events e ON e.id=r.event_id ORDER BY r.created_at DESC, r.version DESC LIMIT ?', Math.max(1, Math.min(100, Number(limit) || 30)));
    return { items: rows.map((row) => ({ id: row.id, version: row.version, eventId: row.event_id, eventTitle: row.event_title || row.event_id, factRev: row.fact_rev, question: row.question, status: row.status, valid: Boolean(row.valid), supersededBy: row.superseded_by || null, createdAt: row.created_at })) };
  }

  async processResearchTasks({ limit = 2, now = Date.now() } = {}) {
    const results = [];
    if (!this.models?.complete) return { processed: 0, results, reason: 'MODEL_UNAVAILABLE' };
    // 进程中断/超时：过期租约回收为可重试，保留已预留额度，等待下一次领取。
    this.run(
      "UPDATE event_research_tasks SET status='retry_wait',lease_token=NULL,lease_until=0,due_at=?,error_code='LEASE_EXPIRED',current_step='recovered',updated_at=? WHERE status='running' AND lease_until<=?",
      now, now, now,
    );
    const candidates = this.all(
      "SELECT * FROM event_research_tasks WHERE status='queued' OR (status='retry_wait' AND due_at<=?) ORDER BY created_at,id LIMIT ?",
      now, Math.max(1, Number(limit) || 2),
    );
    for (const task of candidates) {
      const lease = `research_lease_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const claimed = this.run(
        "UPDATE event_research_tasks SET status='running',lease_token=?,lease_until=?,attempts=attempts+1,current_step='prepare',updated_at=? WHERE id=? AND (status='queued' OR (status='retry_wait' AND due_at<=?))",
        lease, now + 300000, Date.now(), task.id, now,
      ).changes;
      if (!claimed) continue;
      const pool = task.pool || (task.mode === 'auto' ? 'auto' : 'manual');
      const attemptNumber = Number(task.attempts || 0) + 1;
      const researchMode = parseJson(task.frozen_input_json, {}).mode === 'deep' ? 'deep' : 'quick';
      const attemptPrefix = `${pool}:${task.id}:attempt:${attemptNumber}`;
      // 只复用本任务本次尝试“仍处于 reserved”的预留行；已释放/已结算的旧记录只留作审计。
      let ledger = this.get("SELECT * FROM research_usage_ledger WHERE task_id=? AND pool=? AND status='reserved' AND call_key LIKE ? ORDER BY id DESC LIMIT 1", task.id, pool, `${attemptPrefix}%`);
      let callKey = ledger?.call_key || attemptPrefix;
      let callStarted = false, attemptUsage = null;
      try {
        if (!ledger) {
          const reserved = this.reserveResearchBudget({ pool, taskId: task.id, provider: task.provider, attempt: attemptNumber, mode: researchMode });
          if (!reserved.ok) {
            this.run("UPDATE event_research_tasks SET status='waiting_budget',error_code='BUDGET_EXHAUSTED',current_step='budget',lease_token=NULL,lease_until=0,updated_at=? WHERE id=? AND lease_token=?", Date.now(), task.id, lease);
            results.push({ taskId: task.id, status: 'waiting_budget', reasonCode: 'BUDGET_EXHAUSTED' });
            continue;
          }
          callKey = reserved.callKey;
          ledger = this.get('SELECT * FROM research_usage_ledger WHERE call_key=?', callKey);
        }
        const event = this.get('SELECT * FROM tracked_events WHERE id=?', task.event_id);
        if (!event || Number(event.fact_rev) !== Number(task.fact_rev)) {
          this.run("UPDATE event_research_tasks SET status='superseded',error_code='FACT_CHANGED',current_step='stale',lease_token=NULL,lease_until=0,updated_at=? WHERE id=?", Date.now(), task.id);
          if (ledger?.status === 'reserved') this.run("UPDATE research_usage_ledger SET status='released',updated_at=? WHERE call_key=?", Date.now(), callKey);
          results.push({ taskId: task.id, status: 'superseded', reasonCode: 'FACT_CHANGED' });
          continue;
        }
        const existingReport = this.get('SELECT * FROM event_research_reports WHERE research_key=? AND valid=1 ORDER BY version DESC LIMIT 1', task.research_key);
        if (existingReport) {
          this.run("UPDATE event_research_tasks SET status='completed',current_step='reused',lease_token=NULL,lease_until=0,updated_at=? WHERE id=?", Date.now(), task.id);
          if (ledger?.status === 'reserved') this.run("UPDATE research_usage_ledger SET status='released',updated_at=? WHERE call_key=?", Date.now(), callKey);
          results.push({ taskId: task.id, status: 'completed', reportId: existingReport.id, reused: true });
          continue;
        }
        const evidenceIds = parseJson(task.evidence_ids_json, []);
        const allowed = new Set(evidenceIds);
        const evidenceRows = [];
        for (const evidenceId of evidenceIds) {
          const evidence = this.get(
            `SELECT e.* FROM event_evidence_links l JOIN event_evidence e ON e.evidence_id=l.evidence_id
             WHERE l.event_id=? AND l.evidence_id=? AND l.valid_to IS NULL`, task.event_id, evidenceId,
          );
          if (evidence) evidenceRows.push(evidence);
        }
        const claims = this.all("SELECT claim_id,predicate,value,unit,scope,status FROM event_claims WHERE event_id=? AND status NOT IN ('superseded','retracted') ORDER BY observed_at DESC", task.event_id);
        const modelEvidence = evidenceRows.map((evidence) => {
          const snapshot = parseJson(evidence.snapshot_json, {});
          return {
            evidenceId: evidence.evidence_id, title: evidence.title, sourceName: evidence.source_name, sourceType: evidence.source_type,
            publishedAt: evidence.published_at, url: evidence.canonical_url,
            excerpt: String(snapshot.summary || snapshot.content || '').slice(0, 1600),
          };
        });
        const systemPrompt = [
          researchMode === 'deep'
            ? '你是见字工作台的深度研究员。可以使用联网搜索查找原始出处、补充缺失证据、查找反方观点或更正；先基于冻结证据，再标注联网找到的新线索。'
            : '你是见字工作台的快速分析员。只根据提供的冻结证据作答，不得使用证据外的数字、引语或来源。',
          '每条 finding 必须给出至少一个存在于输入 evidence 列表中的 frozen evidenceId；不要编造 evidenceId。',
          researchMode === 'deep'
            ? '联网找到的新来源不能进入 findings 的 evidenceIds；请写入 supplementalSources([{title,url,publisher,publishedAt,excerpt,usedFor}])，并在 counterEvidence/evidenceGaps 中说明它们补充或反驳了什么。每条结论若有联网来源支撑也只能作为线索，需标注待人工核验。'
            : '快速分析不调用联网搜索；不清楚的内容写入 unknowns 与 evidenceGaps。',
          '如果证据不足、存在争议或无法核验，明确写入 unknowns、counterEvidence 与 evidenceGaps，不得把推断写成已核实事实。',
          '只输出 JSON 对象，字段为：summary(string)、findings([{statement,evidenceIds,confidence}])、counterEvidence(string[])、unknowns(string[])、suggestedAngles(string[])、evidenceGaps(string[])' + (researchMode === 'deep' ? '、supplementalSources([{title,url,publisher,publishedAt,excerpt,usedFor}])' : '') + '。',
        ].join('\n');
        const userPrompt = JSON.stringify({
          question: task.question, factRev: task.fact_rev, event: { id: event.id, title: event.title, whoKey: event.who_key, objectKey: event.object_key },
          researchMode, claims: claims.map((claim) => ({ claimId: claim.claim_id, predicate: claim.predicate, value: claim.value, unit: claim.unit, scope: claim.scope, status: claim.status })),
          evidence: modelEvidence,
        });
        const provider = task.provider || this.poolSettings(pool).provider || this.models.config?.defaultProvider;
        this.run("UPDATE event_research_tasks SET current_step='model',updated_at=? WHERE id=? AND lease_token=?", Date.now(), task.id, lease);
        callStarted = true;
        const result = await this.models.complete({
          provider, purpose: 'event-research', jsonMode: true, temperature: 0.2, maxOutputTokens: researchMode === 'deep' ? 2200 : 1600,
          ...(researchMode === 'deep' ? { webSearch: true } : {}),
          messages: [{ role: 'system', content: systemPrompt, protected: true }, { role: 'user', content: userPrompt, protected: true }],
        });
        attemptUsage = result?.usage || null;
        let parsed = null;
        try {
          const text = String(result?.content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
          parsed = JSON.parse(text);
        } catch {}
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Object.assign(new Error('模型未返回有效的 JSON 研究报告'), { code: 'INVALID_OUTPUT' });
        const rawFindings = Array.isArray(parsed.findings) ? parsed.findings : [];
        const findings = [], droppedInvalidCitations = [];
        for (const item of rawFindings) {
          const statement = String(item?.statement ?? item?.claim ?? '').trim();
          const allCited = Array.isArray(item?.evidenceIds) ? [...new Set(item.evidenceIds.map(String))] : [];
          const cited = allCited.filter((id) => allowed.has(id));
          const invalid = allCited.filter((id) => !allowed.has(id));
          if (invalid.length) droppedInvalidCitations.push({ statement, evidenceIds: invalid });
          if (!statement || !cited.length) continue;
          findings.push({ statement, evidenceIds: cited, confidence: String(item.confidence || 'source_statement') });
        }
        const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
        // 没有一条带有效冻结证据引用的 finding 时，摘要再完整也不能成为正式研究结果。
        if (!findings.length) throw Object.assign(new Error('研究报告没有带有效证据引用的结论'), { code: 'INVALID_OUTPUT' });
        // 模型返回后、提交报告前重新核对任务状态、租约与事实版本；取消/替代/更正期间的结果只结算费用，不落有效报告。
        const latestTask = this.get('SELECT * FROM event_research_tasks WHERE id=?', task.id);
        const latestEvent = this.get('SELECT * FROM tracked_events WHERE id=?', task.event_id);
        if (!latestTask || latestTask.status !== 'running' || latestTask.lease_token !== lease
          || !latestEvent || latestEvent.status !== 'active' || Number(latestEvent.fact_rev) !== Number(task.fact_rev)) {
          this.settleResearchBudget({ callKey, usage: result?.usage, day: this.dayOf() });
          if (latestTask && latestTask.status === 'running' && latestTask.lease_token === lease) {
            this.run(
              "UPDATE event_research_tasks SET status='superseded',error_code=?,current_step='stale',lease_token=NULL,lease_until=0,updated_at=? WHERE id=? AND lease_token=?",
              latestEvent && latestEvent.status === 'active' ? 'FACT_CHANGED' : 'EVENT_UNAVAILABLE', Date.now(), task.id, lease,
            );
          }
          results.push({ taskId: task.id, status: latestTask?.status === 'cancelled' ? 'cancelled' : 'superseded', aborted: true, reasonCode: 'RESULT_DISCARDED' });
          continue;
        }
        // 最终复核每条被选证据仍有效归属于本事件，且内容摘要与调用前一致；人工拆分/解除归属或改稿都使结果失效。
        let staleEvidenceCode = null;
        for (const priorEvidence of evidenceRows) {
          const currentEvidence = this.get(
            `SELECT e.content_hash FROM event_evidence_links l JOIN event_evidence e ON e.evidence_id=l.evidence_id
             WHERE l.event_id=? AND l.evidence_id=? AND l.valid_to IS NULL`,
            task.event_id, priorEvidence.evidence_id,
          );
          if (!currentEvidence) { staleEvidenceCode = 'EVIDENCE_DETACHED'; break; }
          if (String(currentEvidence.content_hash || '') !== String(priorEvidence.content_hash || '')) { staleEvidenceCode = 'EVIDENCE_CHANGED'; break; }
        }
        if (staleEvidenceCode) {
          this.settleResearchBudget({ callKey, usage: result?.usage, day: this.dayOf() });
          this.run(
            "UPDATE event_research_tasks SET status='superseded',error_code=?,current_step='stale',lease_token=NULL,lease_until=0,updated_at=? WHERE id=? AND lease_token=? AND status='running'",
            staleEvidenceCode, Date.now(), task.id, lease,
          );
          results.push({ taskId: task.id, status: 'superseded', aborted: true, reasonCode: staleEvidenceCode });
          continue;
        }
        const strings = (value) => Array.isArray(value) ? value.map((item) => String(item)).filter(Boolean).slice(0, 12) : [];
        const generatedAt = new Date().toISOString();
        const usage = result?.usage || {};
        const actualTokens = Number(usage.total_tokens) || ((Number(usage.prompt_tokens ?? usage.input_tokens) || 0) + (Number(usage.completion_tokens ?? usage.output_tokens) || 0));
        const reportId = `report_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
        const version = Number(this.get('SELECT COALESCE(MAX(version),0)+1 AS version FROM event_research_reports WHERE research_key=?', task.research_key)?.version || 1);
        const manifest = evidenceRows.map((evidence) => ({
          evidenceId: evidence.evidence_id, title: evidence.title, sourceName: evidence.source_name, url: evidence.canonical_url,
          publishedAt: evidence.published_at, contentHash: evidence.content_hash,
        }));
        const supplementalSources = researchMode === 'deep' && Array.isArray(parsed.supplementalSources)
          ? parsed.supplementalSources.filter((item) => /^https?:\/\//i.test(String(item?.url || ''))).slice(0, 10).map((item) => ({
            title: String(item.title || '').slice(0, 200), url: String(item.url), publisher: String(item.publisher || '').slice(0, 160),
            publishedAt: item.publishedAt ? String(item.publishedAt).slice(0, 40) : null, excerpt: String(item.excerpt || '').slice(0, 600),
            usedFor: String(item.usedFor || '').slice(0, 300), verification: 'lead_unverified',
          }))
          : [];
        const content = {
          question: task.question, summary, findings, counterEvidence: strings(parsed.counterEvidence), unknowns: strings(parsed.unknowns),
          suggestedAngles: strings(parsed.suggestedAngles), evidenceGaps: strings(parsed.evidenceGaps), evidenceIds,
          claimsSnapshot: claims,
          supplementalSources, researchMode, webSearchRequested: researchMode === 'deep',
          droppedInvalidCitations, model: result?.model || provider, templateVersion: TEMPLATE_VERSION, generatedAt, usage,
        };
        const cost = { calls: 1, tokens: actualTokens || null, usageKnown: actualTokens > 0, reservedTokens: ledger?.reserved_tokens || 0, model: result?.model || provider };
        const nowDone = Date.now();
        this.tx(() => {
          this.run('UPDATE event_research_reports SET valid=0,superseded_by=? WHERE research_key=? AND valid=1', reportId, task.research_key);
          this.run(
            `INSERT INTO event_research_reports(id,research_key,version,account_id,event_id,event_rev,fact_rev,question,evidence_manifest_json,content_json,status,valid,cost_json,created_at,superseded_by)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`,
            reportId, task.research_key, version, ACCOUNT_ID, task.event_id, task.event_rev, task.fact_rev, task.question,
            JSON.stringify(manifest), JSON.stringify(content), 'completed', 1, JSON.stringify(cost), nowDone,
          );
          this.run("UPDATE event_research_tasks SET status='completed',current_step='completed',lease_token=NULL,lease_until=0,error_code=NULL,usage_json=?,updated_at=? WHERE id=? AND lease_token=?",
            JSON.stringify({ calls: 1, tokens: actualTokens || null, usageKnown: actualTokens > 0, reportId, version }), nowDone, task.id, lease);
          this.run('DELETE FROM opportunity_cache');
        });
        this.settleResearchBudget({ callKey, usage, day: this.dayOf() });
        results.push({ taskId: task.id, status: 'completed', reportId, reportVersion: version });
      } catch (error) {
        const message = String(error?.message || error);
        const authFailure = /401|403|API key|AUTH_REQUIRED/i.test(message);
        const attempts = Number(task.attempts || 0) + 1;
        const finalFailure = authFailure || attempts >= 3;
        const nextStatus = finalFailure ? 'failed' : 'retry_wait';
        const delay = attempts === 1 ? 60000 : attempts === 2 ? 300000 : 1800000;
        const errorCode = authFailure ? 'AUTH_REQUIRED' : String(error?.code || 'MODEL_ERROR');
        // 本次尝试独立结算：已发出的模型调用按实际/未知用量占用额度，未发出则释放；重试会另起预留键。
        if (callStarted) this.settleResearchBudget({ callKey, usage: attemptUsage || undefined, day: this.dayOf() });
        else if (ledger?.status === 'reserved') this.run("UPDATE research_usage_ledger SET status='released',updated_at=? WHERE call_key=?", Date.now(), callKey);
        const stateChanged = this.run(
          "UPDATE event_research_tasks SET status=?,error_code=?,current_step='error',lease_token=NULL,lease_until=0,due_at=?,updated_at=? WHERE id=? AND lease_token=? AND status='running'",
          nextStatus, errorCode, finalFailure ? 0 : Date.now() + delay, Date.now(), task.id, lease,
        ).changes;
        if (!stateChanged) {
          // 任务在模型调用期间已被取消、替代或租约丢失，不覆盖其状态。
          results.push({ taskId: task.id, status: 'aborted', aborted: true, errorCode });
          continue;
        }
        if (authFailure && pool === 'auto') {
          const current = this.settings();
          this.updateSettings({ autoResearch: { ...current.autoResearch, enabled: false } });
        }
        results.push({ taskId: task.id, status: nextStatus, errorCode });
      }
    }
    return { processed: results.length, results };
  }

  reportImportPreview(reportId) {
    const report = this.get('SELECT * FROM event_research_reports WHERE id=?', reportId);
    if (!report) throw httpError(404, '研究报告不存在');
    const detail = this.trackedEvents?.eventDetail ? this.trackedEvents.eventDetail(report.event_id) : null;
    if (!detail) throw httpError(404, '报告关联事件不存在');
    const content = parseJson(report.content_json, {});
    const manifest = parseJson(report.evidence_manifest_json, []);
    const activeRows = this.all(
      'SELECT l.evidence_id,e.title,e.content_hash FROM event_evidence_links l JOIN event_evidence e ON e.evidence_id=l.evidence_id WHERE l.event_id=? AND l.valid_to IS NULL',
      report.event_id,
    );
    const active = new Map(activeRows.map((row) => [row.evidence_id, row]));
    const evidenceStatus = manifest.map((item) => {
      const now = active.get(String(item.evidenceId));
      return { evidenceId: String(item.evidenceId), title: item.title || '', active: Boolean(now), contentChanged: Boolean(now && String(now.content_hash || '') !== String(item.contentHash || '')), currentTitle: now?.title || null };
    });
    const missingEvidence = evidenceStatus.filter((item) => !item.active).map((item) => item.evidenceId);
    const changedEvidence = evidenceStatus.filter((item) => item.contentChanged).map((item) => item.evidenceId);
    const stale = Number(report.fact_rev) !== Number(detail.factRev);
    const reportClaims = Array.isArray(content.claimsSnapshot) ? content.claimsSnapshot : [];
    const currentClaims = this.all("SELECT claim_id,predicate,value,unit,scope,status FROM event_claims WHERE event_id=? AND status NOT IN ('superseded','retracted') ORDER BY observed_at DESC", report.event_id);
    const claimKey = (claim) => `${claim.predicate || ''}|${claim.scope || ''}|${claim.unit || ''}`;
    const reportByKey = new Map(reportClaims.map((claim) => [claimKey(claim), claim]));
    const currentByKey = new Map(currentClaims.map((claim) => [claimKey(claim), claim]));
    const changed = [];
    for (const [key, now] of currentByKey) {
      const old = reportByKey.get(key);
      if (old && (String(old.value) !== String(now.value) || String(old.status || '') !== String(now.status || ''))) changed.push({ key, before: old, after: now });
    }
    const added = currentClaims.filter((claim) => !reportByKey.has(claimKey(claim)));
    const removed = reportClaims.filter((claim) => !currentByKey.has(claimKey(claim)));
    const canImport = missingEvidence.length === 0 && changedEvidence.length === 0;
    const requiresConfirmation = canImport && stale;
    const previewHash = sha(JSON.stringify({ reportId: report.id, reportVersion: report.version, reportFactRev: report.fact_rev, currentFactRev: detail.factRev, evidenceStatus }));
    return {
      reportId: report.id, reportVersion: report.version, eventId: report.event_id, question: report.question,
      reportFactRev: report.fact_rev, currentFactRev: detail.factRev, stale, requiresConfirmation, canImport,
      previewHash, diff: { changed, added, removed, reportClaims, currentClaims }, evidenceStatus, missingEvidence, changedEvidence,
      summary: content.summary || '', reportValid: Boolean(report.valid),
      recommendation: missingEvidence.length || changedEvidence.length ? '部分证据已移除或内容变化，不能导入旧报告；请重新研究或显式另选当前仍有效的证据。' : stale ? '事实版本已更新：请查看新旧差异，确认使用历史版本，或重新研究当前版本。' : '报告与当前事实一致，可直接建批。',
    };
  }
  importResearchReport(reportId, input = {}) {
    const report = this.get('SELECT * FROM event_research_reports WHERE id=?', reportId);
    if (!report) throw httpError(404, '研究报告不存在');
    if (!Number(report.valid)) throw httpError(409, '研究报告已失效或被替代，不能导入', { code: 'REPORT_SUPERSEDED' });
    const requestId = String(input.requestId || '').trim();
    if (!requestId) throw httpError(422, '缺少 requestId');
    if (!this.trackedEvents?.importEvent) throw httpError(503, '事件建批服务不可用');
    const preview = this.reportImportPreview(reportId);
    if (!preview.canImport) throw httpError(409, '报告部分证据已移除或内容变化，请重新研究后再建批', { code: 'REPORT_EVIDENCE_STALE', preview });
    if (preview.requiresConfirmation && !(input.confirmStale === true && input.previewHash === preview.previewHash)) {
      throw httpError(409, '事实版本已更新，建批前必须预览差异并明确确认使用历史版本', { code: 'STALE_REPORT_CONFIRMATION_REQUIRED', preview });
    }
    const manifest = parseJson(report.evidence_manifest_json, []);
    const manifestIds = manifest.map((item) => String(item.evidenceId)).filter(Boolean);
    const requested = Array.isArray(input.evidenceIds) && input.evidenceIds.length ? uniq(input.evidenceIds.map(String)) : manifestIds;
    const invalid = requested.filter((id) => !manifestIds.includes(id));
    if (invalid.length) throw httpError(422, `证据不属于该报告版本：${invalid.join(',')}`);
    const detail = this.trackedEvents.eventDetail(report.event_id);
    if (!detail) throw httpError(404, '报告关联事件不存在');
    const imported = this.trackedEvents.importEvent({
      eventId: report.event_id, requestId: `report:${report.id}:${requestId}`,
      cardRev: detail.cardRev, evidenceIds: requested, date: input.date, maxAgeHours: input.maxAgeHours ?? 168,
    });
    const hotspots = this.all('SELECT id FROM hotspots WHERE batch_id=?', imported.batchId);
    for (const hotspot of hotspots) {
      this.run('INSERT OR IGNORE INTO research_batch_refs(report_id,batch_id,hotspot_id,created_at) VALUES(?,?,?,?)', report.id, imported.batchId, hotspot.id, Date.now());
    }
    const stale = preview.stale;
    const confirmedStale = stale && input.confirmStale === true && input.previewHash === preview.previewHash;
    return {
      ...imported, reportId: report.id, reportVersion: report.version, factRev: report.fact_rev, stale, confirmedStale,
      warning: stale ? (confirmedStale ? '已明确确认使用历史事实版本报告建立批次，不代表当前结论，请复核并更新' : '') : '',
    };
  }
}
