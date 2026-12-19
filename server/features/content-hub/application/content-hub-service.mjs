import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sha = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const parseJson = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const makeId = (prefix) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const isoOf = (ms) => (ms ? new Date(Number(ms)).toISOString() : null);
const firstLine = (text, max = 80) => String(text || '').split(/\n+/).map((line) => line.trim()).find(Boolean)?.slice(0, max) || '';
const CHANNEL_LABELS = { wechat: '公众号', xiaohongshu: '小红书', toutiao_micro: '微头条', weibo: '微博', x: 'X' };
const FORM_LABELS = { article: '文章', social_card: '图文卡片', short_post: '短帖' };
const STATUS_LABELS = { draft: '草稿', review: '待复核', final: '已定稿', delivered: '已交付', archived: '已归档', published: '已发布' };
const DELIVERY_ARTIFACT_KINDS = new Set(['排版 HTML', '排版 HTML 初稿', '图文卡片 PNG', 'AI 视觉 PNG', '文章终稿']);

export class ContentHubService {
  constructor({ store, shortPosts, config = {} } = {}) { this.store = store; this.db = store.db; this.shortPosts = shortPosts; this.config = config; this.workspaceRoot = config.workspaceRoot || process.cwd(); }
  get(sql, ...params) { return this.db.prepare(sql).get(...params); }
  all(sql, ...params) { return this.db.prepare(sql).all(...params); }
  run(sql, ...params) { return this.db.prepare(sql).run(...params); }
  tx(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const result = fn(); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; } }

  settings() {
    const row = this.get('SELECT * FROM content_hub_settings WHERE id=1');
    const fallback = Date.now();
    return { enabled: row ? Boolean(row.enabled) : true, activatedAt: Number(row?.activated_at || fallback), updatedAt: row?.updated_at || null };
  }
  updateSettings(input = {}) {
    const current = this.settings(); const enabled = input.enabled === undefined ? current.enabled : input.enabled === true;
    this.run('UPDATE content_hub_settings SET enabled=?,updated_at=? WHERE id=1', enabled ? 1 : 0, Date.now());
    return this.settings();
  }

  rebuildIndex({ trigger = 'manual' } = {}) {
    const settings = this.settings(); if (!settings.enabled) throw httpError(409, '统一内容索引已关闭；原编辑器仍可独立使用', { code: 'INDEX_DISABLED' });
    const activatedAt = settings.activatedAt; const cutoffIso = new Date(activatedAt).toISOString(); const startedAt = Date.now(); const now = Date.now();
    const items = []; let skippedLegacy = 0; const byType = { article: 0, social_card: 0, short_post: 0 };
    const add = (item) => { items.push(item); byType[item.contentType] += 1; };
    // 短帖：仅启用后新项目的各渠道当前版本（独立作品，不跨项目归并）。
    const projects = this.all('SELECT * FROM short_post_projects ORDER BY created_at,id');
    for (const project of projects) {
      if (Number(project.created_at) < activatedAt) { skippedLegacy += 1; continue; }
      const variants = this.all('SELECT * FROM short_post_variants WHERE project_id=? ORDER BY channel', project.id);
      for (const variant of variants) {
        const revision = this.get('SELECT * FROM short_post_revisions WHERE variant_id=? AND rev=?', variant.id, variant.current_rev);
        if (!revision) continue;
        const title = String(project.label || '').trim() || firstLine(revision.body) || `未命名短帖 · ${CHANNEL_LABELS[variant.channel] || variant.channel}`;
        add({ contentType: 'short_post', sourceId: variant.id, workId: `short_post:${project.id}`, accountId: project.account_id || 'default', title, channel: variant.channel, status: project.archived_at ? 'archived' : 'draft', editRoute: 'short-posts', sourcePath: '', batchId: null, editRef: { variantId: variant.id, projectId: project.id, channel: variant.channel }, fingerprint: sha(JSON.stringify({ rev: variant.current_rev, hash: revision.content_hash, label: project.label || '', archived: project.archived_at || null })), createdAt: Number(project.created_at), updatedAt: Number(project.updated_at || project.created_at) });
      }
    }
    // 文章：仅启用后新批次内的文档；同一 candidate 的 final 优先，其次最新 draft（不跨批次、不按标题归并）。
    const docs = this.all('SELECT d.id,d.batch_id,d.candidate_row_id,d.kind,d.title,d.status,d.file_path,d.created_at,d.updated_at,b.created_at AS batch_created_at,b.title AS batch_title FROM documents d JOIN batches b ON b.id=d.batch_id ORDER BY d.created_at DESC, d.id DESC');
    const grouped = new Map();
    for (const doc of docs) {
      const created = Date.parse(doc.created_at || '') || Number(doc.created_at) || 0; const batchCreated = Date.parse(doc.batch_created_at || '') || 0;
      if (created < activatedAt || batchCreated < activatedAt) { skippedLegacy += 1; continue; }
      const key = `${doc.batch_id}:${doc.candidate_row_id ?? ''}`;
      if (!grouped.has(key)) grouped.set(key, []); grouped.get(key).push(doc);
    }
    for (const rows of grouped.values()) {
      const chosen = rows.slice().sort((a, b) => { const af = String(a.kind || '').includes('final') ? 1 : 0; const bf = String(b.kind || '').includes('final') ? 1 : 0; return bf - af || (Date.parse(b.updated_at || b.created_at) || 0) - (Date.parse(a.updated_at || a.created_at) || 0); })[0];
      const created = Date.parse(chosen.created_at || '') || Number(chosen.created_at) || activatedAt; const updated = Date.parse(chosen.updated_at || chosen.created_at || '') || created;
      const rawStatus = String(chosen.status || 'draft'); const status = ['final', 'finalized'].includes(rawStatus) ? 'final' : ['review', 'needs_review'].includes(rawStatus) ? 'review' : 'draft';
      const title = String(chosen.title || '').trim() || String(chosen.batch_title || '').trim() || '未命名文章';
      add({ contentType: 'article', sourceId: String(chosen.id), workId: `article:${chosen.batch_id}:${chosen.candidate_row_id ?? ''}`, accountId: 'default', title, channel: 'wechat', status, editRoute: 'editorial', sourcePath: chosen.file_path || '', batchId: chosen.batch_id, editRef: { batchId: chosen.batch_id, candidateRowId: chosen.candidate_row_id ?? null, documentId: chosen.id, kind: chosen.kind }, fingerprint: sha(JSON.stringify({ id: chosen.id, updated: chosen.updated_at, status: chosen.status, title })), createdAt: created, updatedAt: updated });
    }
    // 图文卡片：仅启用后新目录；保留目录原位置，不重写任何产物。
    const socialRoot = path.join(this.workspaceRoot, 'social-cards');
    if (fs.existsSync(socialRoot)) {
      for (const entry of fs.readdirSync(socialRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(socialRoot, entry.name); let stat; try { stat = fs.statSync(dir); } catch { continue; }
        if (Number(stat.mtimeMs) < activatedAt) { skippedLegacy += 1; continue; }
        const readText = (name) => { try { return fs.readFileSync(path.join(dir, name), 'utf8').replace(/^\uFEFF/, ''); } catch { return ''; } };
        const plan = parseJson(readText('card-plan.json'), {}); const gate = parseJson(readText('ai-beautified-delivery-gate.json'), {});
        const title = readText('publish-title.txt').trim() || String(plan.pages?.[0]?.title || plan.topic || '').trim() || `未命名图文卡片`;
        const channel = ['wechat', 'xiaohongshu'].includes(plan.channel_mode) ? plan.channel_mode : 'wechat';
        const candidateMatch = entry.name.match(/-c(\d+)$/); const candidateId = candidateMatch ? Number(candidateMatch[1]) : null;
        add({ contentType: 'social_card', sourceId: entry.name, workId: `social_card:${entry.name}`, accountId: 'default', title, channel, status: gate.status === 'passed' ? 'delivered' : 'draft', editRoute: 'social-editor', sourcePath: path.join('social-cards', entry.name), batchId: null, editRef: { dirName: entry.name, candidateId }, fingerprint: sha(JSON.stringify({ title, channel, gate: gate.status || '', mtime: stat.mtimeMs })), createdAt: Number(stat.birthtimeMs || stat.mtimeMs), updatedAt: Number(stat.mtimeMs) });
      }
    }
    const seen = new Set(items.map((item) => `${item.contentType}:${item.sourceId}`));
    let removed = 0; let runId = null;
    this.tx(() => {
      for (const item of items) {
        this.run(`INSERT INTO content_hub_index(content_type,source_id,work_id,account_id,title,channel,status,edit_route,source_path,batch_id,edit_ref_json,fingerprint,created_at,updated_at,indexed_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(content_type,source_id) DO UPDATE SET work_id=excluded.work_id,account_id=excluded.account_id,title=excluded.title,channel=excluded.channel,status=excluded.status,edit_route=excluded.edit_route,source_path=excluded.source_path,batch_id=excluded.batch_id,edit_ref_json=excluded.edit_ref_json,fingerprint=excluded.fingerprint,created_at=excluded.created_at,updated_at=excluded.updated_at,indexed_at=excluded.indexed_at`,
          item.contentType, item.sourceId, item.workId, item.accountId, item.title, item.channel, item.status, item.editRoute, item.sourcePath, item.batchId, JSON.stringify(item.editRef), item.fingerprint, item.createdAt, item.updatedAt, now);
      }
      for (const row of this.all('SELECT id,content_type,source_id FROM content_hub_index')) {
        if (!seen.has(`${row.content_type}:${row.source_id}`)) { this.run('DELETE FROM content_hub_index WHERE id=?', row.id); removed += 1; }
      }
      const run = this.run('INSERT INTO content_hub_index_runs(trigger,started_at,finished_at,indexed,skipped_legacy,removed,summary_json) VALUES(?,?,?,?,?,?,?)', trigger, startedAt, Date.now(), items.length, skippedLegacy, removed, JSON.stringify({ byType, activatedAt }));
      runId = Number(run.lastInsertRowid);
    });
    return { runId, indexed: items.length, byType, skippedLegacy, removed, activatedAt, cutoff: cutoffIso };
  }

  originOf(row) {
    try {
      if (row.content_type === 'article') {
        const ws = this.get('SELECT mode,report_id FROM event_workspaces WHERE batch_id=? LIMIT 1', row.batch_id);
        if (ws) return ws.mode === 'report' ? { origin: 'report', originLabel: '报告来源草稿' } : ws.mode === 'aggregate' ? { origin: 'aggregate', originLabel: '多事件聚合草稿' } : { origin: 'event', originLabel: '单事件草稿' };
        return { origin: 'batch', originLabel: '批次/其他文章' };
      }
      if (row.content_type === 'short_post') {
        const ref = parseJson(row.edit_ref_json, {});
        const source = ref.projectId ? this.get("SELECT origin_id AS event_id FROM short_post_sources WHERE project_id=? AND origin_kind='event' AND origin_id!='' LIMIT 1", ref.projectId) : null;
        return source ? { origin: 'event', originLabel: '事件来源短帖' } : { origin: 'direct', originLabel: '直接创作短帖' };
      }
      if (row.content_type === 'social_card') {
        const ref = parseJson(row.edit_ref_json, {});
        const candidate = ref.candidateId ? this.get('SELECT batch_id FROM candidates WHERE id=?', Number(ref.candidateId)) : null;
        const ws = candidate ? this.get('SELECT mode FROM event_workspaces WHERE batch_id=? LIMIT 1', candidate.batch_id) : null;
        if (ws) return { origin: ws.mode === 'report' ? 'report' : ws.mode === 'aggregate' ? 'aggregate' : 'event', originLabel: ws.mode === 'report' ? '报告来源图文' : ws.mode === 'aggregate' ? '多事件聚合图文' : '单事件图文' };
        return { origin: 'direct', originLabel: '工具/自定义/事件图文' };
      }
    } catch {}
    return { origin: 'direct', originLabel: '直接创作' };
  }
  itemView(row, { publications = [], feedback = [] } = {}) {
    const pub = publications.find((entry) => !entry.revoked_at && entry.content_type === row.content_type && entry.source_id === row.source_id) || null;
    const displayStatus = row.status === 'archived' ? 'archived' : (pub ? 'published' : row.status);
    return { id: row.id, contentType: row.content_type, formLabel: FORM_LABELS[row.content_type] || row.content_type, ...this.originOf(row), sourceId: row.source_id, workId: row.work_id, title: row.title, accountId: row.account_id, channel: row.channel, channelLabel: CHANNEL_LABELS[row.channel] || row.channel, status: row.status, displayStatus, statusLabel: STATUS_LABELS[displayStatus] || displayStatus, editRoute: row.edit_route, sourcePath: row.source_path || '', batchId: row.batch_id || null, editRef: parseJson(row.edit_ref_json, {}), createdAt: isoOf(row.created_at), updatedAt: isoOf(row.updated_at), published: Boolean(pub), publication: pub ? this.publicationView(pub) : null, publicationCount: publications.filter((entry) => !entry.revoked_at && entry.content_type === row.content_type && entry.source_id === row.source_id).length, feedbackCount: feedback.filter((entry) => entry.content_type === row.content_type && entry.source_id === row.source_id).length };
  }
  publicationView(row) { return { id: row.id, contentType: row.content_type, sourceId: row.source_id, accountId: row.account_id, channel: row.channel, channelLabel: CHANNEL_LABELS[row.channel] || row.channel, platformUrl: row.platform_url || '', publishedAt: row.published_at, note: row.note || '', revokedAt: row.revoked_at || null, createdAt: isoOf(row.created_at) }; }
  publicationRows() { return this.all('SELECT * FROM content_hub_publications WHERE revoked_at IS NULL ORDER BY created_at DESC'); }
  confirmedFeedbackRows() { return this.all("SELECT * FROM content_hub_feedback WHERE state='confirmed' ORDER BY metric_date DESC, created_at DESC"); }

  listItems(filters = {}) {
    const settings = this.settings(); if (!settings.enabled) return { enabled: false, items: [], total: 0, activatedAt: settings.activatedAt };
    this.rebuildIndex({ trigger: 'auto-list' });
    const pubs = this.publicationRows(); const feedback = this.confirmedFeedbackRows();
    const form = String(filters.form || filters.contentType || '').trim(); const account = String(filters.account || filters.accountId || '').trim(); const channel = String(filters.channel || '').trim(); const status = String(filters.status || '').trim(); const origin = String(filters.origin || '').trim(); const q = String(filters.q || '').trim().toLowerCase();
    let items = this.all('SELECT * FROM content_hub_index ORDER BY updated_at DESC, id DESC').map((row) => this.itemView(row, { publications: pubs, feedback }));
    if (form) items = items.filter((item) => item.contentType === form);
    if (account) items = items.filter((item) => item.accountId === account);
    if (channel) items = items.filter((item) => item.channel === channel);
    if (status) items = items.filter((item) => item.displayStatus === status);
    if (origin) items = items.filter((item) => item.origin === origin);
    if (q) items = items.filter((item) => `${item.title}\n${item.sourceId}\n${item.workId}`.toLowerCase().includes(q));
    const total = items.length; const limit = Math.max(1, Math.min(200, Number(filters.limit) || 50)); const offset = Math.max(0, Number(filters.offset) || 0);
    return { enabled: true, activatedAt: settings.activatedAt, cutoff: new Date(settings.activatedAt).toISOString(), total, items: items.slice(offset, offset + limit), filters: { forms: Object.entries(FORM_LABELS).map(([value, label]) => ({ value, label })), origins: [['event', '单事件草稿'], ['report', '报告来源'], ['aggregate', '多事件聚合'], ['batch', '批次/其他文章'], ['direct', '直接创作']].map(([value, label]) => ({ value, label })), channels: [...new Set(items.map((item) => item.channel))].map((value) => ({ value, label: CHANNEL_LABELS[value] || value })), statuses: ['draft', 'review', 'final', 'delivered', 'published', 'archived'].map((value) => ({ value, label: STATUS_LABELS[value] || value })) } };
  }

  summary() {
    const settings = this.settings(); const generatedAt = Date.now();
    if (!settings.enabled) return { enabled: false, activatedAt: settings.activatedAt, activatedAtIso: isoOf(settings.activatedAt), generatedAt: isoOf(generatedAt), notice: '统一内容索引已关闭；原编辑器、素材中心与导出不受影响。', newHotspots: 0, drafts: 0, pendingUpdates: 0, pendingFeedback: 0, eventUpdates: 0, recentDeliveries: [], recentDrafts: [], recentPublications: [] };
    this.rebuildIndex({ trigger: 'auto-summary' });
    const cutoff = new Date(settings.activatedAt).toISOString();
    const hotspots = this.all('SELECT h.id,h.title,h.created_at,h.batch_id,b.title AS batch_title FROM hotspots h LEFT JOIN batches b ON b.id=h.batch_id WHERE h.created_at >= ? ORDER BY h.created_at DESC, h.id DESC', cutoff);
    const eventUpdateRow = this.get("SELECT COUNT(DISTINCT eh.event_id) AS count FROM event_hotspots eh JOIN hotspots h ON h.id=eh.hotspot_id WHERE h.created_at >= ? AND eh.relation IN ('update','correction')", cutoff);
    const eventUpdates = Number(eventUpdateRow?.count || 0);
    const drafts = this.all("SELECT * FROM content_hub_index WHERE status IN ('draft','review') ORDER BY updated_at DESC, id DESC");
    const pubs = this.publicationRows(); const feedback = this.confirmedFeedbackRows(); const pendingFeedback = Number(this.get("SELECT COUNT(*) AS count FROM content_hub_feedback WHERE state='pending'")?.count || 0);
    const recentDrafts = drafts.slice(0, 6).map((row) => this.itemView(row, { publications: pubs, feedback }));
    const deliveries = [];
    for (const row of this.all('SELECT e.id,e.variant_id,e.rev,e.mode,e.created_at,v.channel,p.label FROM short_post_exports e JOIN short_post_variants v ON v.id=e.variant_id JOIN short_post_projects p ON p.id=v.project_id WHERE e.created_at >= ? ORDER BY e.created_at DESC LIMIT 10', settings.activatedAt)) {
      const label = String(row.label || '').trim() || `短帖 · ${CHANNEL_LABELS[row.channel] || row.channel}`;
      deliveries.push({ type: 'short_post_export', id: row.id, variantId: row.variant_id, label: `${label}（${CHANNEL_LABELS[row.channel] || row.channel} rev ${row.rev} · ${row.mode}）`, time: Number(row.created_at), timeIso: isoOf(row.created_at) });
    }
    for (const row of this.all('SELECT id,kind,name,batch_id,modified_at FROM artifacts WHERE modified_at >= ? ORDER BY modified_at DESC LIMIT 80', cutoff)) {
      if (!DELIVERY_ARTIFACT_KINDS.has(row.kind)) continue;
      const time = Date.parse(row.modified_at) || 0;
      deliveries.push({ type: row.kind.includes('图文') ? 'social_artifact' : 'article_artifact', id: String(row.id), label: `${row.name || row.kind}（${row.kind}）`, kind: row.kind, batchId: row.batch_id || null, time, timeIso: row.modified_at });
    }
    deliveries.sort((a, b) => b.time - a.time);
    const recentPublications = this.all('SELECT * FROM content_hub_publications WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 6').map((pub) => { const item = this.get('SELECT title FROM content_hub_index WHERE content_type=? AND source_id=?', pub.content_type, pub.source_id); return { ...this.publicationView(pub), title: item?.title || '' }; });
    return { enabled: true, activatedAt: settings.activatedAt, activatedAtIso: cutoff, generatedAt: isoOf(generatedAt), notice: '仅统计启用后新产生的伪实时数据；历史批次热点与文章不做归并、不回填。', newHotspots: hotspots.length, drafts: drafts.length, pendingUpdates: eventUpdates + pendingFeedback, eventUpdates, pendingFeedback, recentDeliveries: deliveries.slice(0, 8), recentDrafts, recentPublications, recentHotspots: hotspots.slice(0, 6).map((row) => ({ id: row.id, title: row.title, batchId: row.batch_id, createdAt: row.created_at })) };
  }

  resolveIndexItem(contentType, sourceId) {
    if (!contentType || !sourceId) return null;
    this.rebuildIndex({ trigger: 'auto-resolve' });
    return this.get('SELECT * FROM content_hub_index WHERE content_type=? AND source_id=?', String(contentType), String(sourceId)) || null;
  }
  createPublication(input = {}) {
    if (!this.settings().enabled) throw httpError(409, '统一内容索引已关闭', { code: 'INDEX_DISABLED' });
    const requestId = String(input.requestId || '').trim(); if (!requestId) throw httpError(422, '缺少 requestId', { code: 'REQUEST_ID_REQUIRED' });
    const contentType = String(input.contentType || '').trim(); const sourceId = String(input.sourceId || '').trim(); if (!contentType || !sourceId) throw httpError(422, '缺少作品类型或来源 ID', { code: 'WORK_REQUIRED' });
    const item = this.resolveIndexItem(contentType, sourceId); if (!item) throw httpError(404, '作品版本不在新数据索引中；历史数据不进入发布记录', { code: 'WORK_NOT_FOUND' });
    const accountId = String(input.accountId || item.account_id || 'default'); if (accountId !== item.account_id) throw httpError(422, '账号与作品版本不匹配', { code: 'ACCOUNT_MISMATCH' });
    const channel = String(input.channel || item.channel); if (channel !== item.channel) throw httpError(422, '发布渠道必须与平台版本渠道一致', { code: 'CHANNEL_MISMATCH', expected: item.channel });
    const platformUrl = String(input.platformUrl || '').trim(); if (platformUrl && !/^https?:\/\//i.test(platformUrl)) throw httpError(422, '平台链接必须是 http(s) URL', { code: 'INVALID_URL' });
    const publishedAt = input.publishedAt ? new Date(input.publishedAt) : new Date(); if (Number.isNaN(publishedAt.getTime())) throw httpError(422, '发布时间无效', { code: 'INVALID_DATE' });
    const note = String(input.note || '').trim().slice(0, 500);
    // 未显式给出发布时间时，服务端时间只用于落库，不参与幂等参数比较（避免跨毫秒重放被误判为异参）。
    const normalized = { accountId, contentType, sourceId, channel, platformUrl, publishedAt: input.publishedAt ? publishedAt.toISOString() : null, note }; const paramsHash = sha(JSON.stringify(normalized));
    const existing = this.get('SELECT * FROM content_hub_publications WHERE account_id=? AND request_id=?', accountId, requestId);
    if (existing) { if (existing.params_hash !== paramsHash) throw httpError(409, '同一 requestId 的发布参数已变化', { code: 'IDEMPOTENCY_CONFLICT' }); return { ...this.publicationView(existing), title: item.title, replayed: true }; }
    const id = makeId('chp'); const now = Date.now();
    this.run('INSERT INTO content_hub_publications(id,account_id,content_type,source_id,channel,platform_url,published_at,note,request_id,params_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, accountId, contentType, sourceId, channel, platformUrl, publishedAt.toISOString(), note, requestId, paramsHash, now);
    return { ...this.publicationView(this.get('SELECT * FROM content_hub_publications WHERE id=?', id)), title: item.title, replayed: false };
  }
  revokePublication(id) {
    const row = this.get('SELECT * FROM content_hub_publications WHERE id=?', String(id)); if (!row) throw httpError(404, '发布记录不存在', { code: 'PUBLICATION_NOT_FOUND' });
    if (!row.revoked_at) this.run('UPDATE content_hub_publications SET revoked_at=? WHERE id=?', new Date().toISOString(), row.id);
    const item = this.get('SELECT title FROM content_hub_index WHERE content_type=? AND source_id=?', row.content_type, row.source_id);
    return { ...this.publicationView(this.get('SELECT * FROM content_hub_publications WHERE id=?', row.id)), title: item?.title || '' };
  }

  metric(value, field) {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value); if (!Number.isFinite(number) || number < 0 || !Number.isInteger(number)) throw httpError(422, `指标 ${field} 必须是非负整数或留空（未知）`, { code: 'INVALID_METRIC', field });
    return number;
  }
  feedbackView(row) {
    const item = row.content_type && row.source_id ? this.get('SELECT title,work_id FROM content_hub_index WHERE content_type=? AND source_id=?', row.content_type, row.source_id) : null;
    return { id: row.id, accountId: row.account_id, contentType: row.content_type || null, sourceId: row.source_id || null, title: item?.title || '', publicationId: row.publication_id || null, channel: row.channel || '', channelLabel: CHANNEL_LABELS[row.channel] || row.channel || '', metricDate: row.metric_date, exposure: row.exposure ?? null, reads: row.reads ?? null, interactions: row.interactions ?? null, state: row.state, pendingReason: row.pending_reason || '', raw: parseJson(row.raw_json, {}), createdAt: isoOf(row.created_at), updatedAt: isoOf(row.updated_at) };
  }
  addFeedback(input = {}) {
    if (!this.settings().enabled) throw httpError(409, '统一内容索引已关闭', { code: 'INDEX_DISABLED' });
    const rows = Array.isArray(input.rows) ? input.rows : (input.row ? [input.row] : []); if (!rows.length) throw httpError(422, '缺少反馈数据行', { code: 'ROWS_REQUIRED' }); if (rows.length > 500) throw httpError(422, '单次最多导入 500 行', { code: 'TOO_MANY_ROWS' });
    this.rebuildIndex({ trigger: 'auto-feedback' });
    const created = []; let confirmed = 0; let pending = 0; const now = Date.now();
    const pubs = this.publicationRows();
    for (const rawRow of rows) {
      if (!rawRow || typeof rawRow !== 'object') throw httpError(422, '反馈行格式无效', { code: 'INVALID_ROW' });
      const accountInput = String(rawRow.accountId || input.accountId || 'default'); const metricDate = String(rawRow.metricDate || rawRow.date || new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })).trim(); if (!/^\d{4}-\d{2}-\d{2}$/.test(metricDate) || Number.isNaN(Date.parse(`${metricDate}T00:00:00Z`))) throw httpError(422, 'metricDate 必须是 YYYY-MM-DD', { code: 'INVALID_DATE' });
      const exposure = this.metric(rawRow.exposure, 'exposure'); const reads = this.metric(rawRow.reads, 'reads'); const interactions = this.metric(rawRow.interactions, 'interactions');
      const explicitType = rawRow.contentType ? String(rawRow.contentType) : ''; const explicitSource = rawRow.sourceId ? String(rawRow.sourceId) : ''; const explicitPub = rawRow.publicationId ? String(rawRow.publicationId) : ''; const platformUrl = String(rawRow.platformUrl || '').trim(); const channelInput = String(rawRow.channel || '').trim();
      let item = explicitType && explicitSource ? this.get('SELECT * FROM content_hub_index WHERE content_type=? AND source_id=?', explicitType, explicitSource) : null;
      let pub = explicitPub ? pubs.find((entry) => entry.id === explicitPub) : null;
      let state = 'confirmed'; let reason = ''; let resolvedChannel = channelInput; let resolvedAccount = accountInput;
      if (explicitPub && !pub) { state = 'pending'; reason = 'PUBLICATION_NOT_FOUND'; }
      if (!explicitType && !explicitSource && !explicitPub) {
        if (platformUrl) { const matches = pubs.filter((entry) => entry.platform_url && entry.platform_url === platformUrl); if (matches.length === 1) pub = matches[0]; else if (matches.length > 1) { state = 'pending'; reason = 'AMBIGUOUS_PUBLICATION'; } else { state = 'pending'; reason = 'MISSING_WORK'; } }
        else { state = 'pending'; reason = 'MISSING_WORK'; }
      }
      if (state === 'confirmed' && explicitType && explicitSource && !item) { state = 'pending'; reason = 'WORK_NOT_FOUND'; }
      if (state === 'confirmed' && pub) {
        const pubItem = this.get('SELECT * FROM content_hub_index WHERE content_type=? AND source_id=?', pub.content_type, pub.source_id);
        if (!pubItem) { state = 'pending'; reason = 'WORK_NOT_FOUND'; }
        else if (item && (item.content_type !== pub.content_type || item.source_id !== pub.source_id)) { state = 'pending'; reason = 'WORK_PUBLICATION_MISMATCH'; }
        else { item = pubItem; resolvedChannel = pub.channel; resolvedAccount = pub.account_id; if (channelInput && channelInput !== pub.channel) { state = 'pending'; reason = 'CHANNEL_MISMATCH'; } }
      }
      if (state === 'confirmed' && item) {
        if (explicitType && explicitSource && pub && (pub.content_type !== item.content_type || pub.source_id !== item.source_id)) { state = 'pending'; reason = 'WORK_PUBLICATION_MISMATCH'; }
        else if (channelInput && channelInput !== item.channel) { state = 'pending'; reason = 'CHANNEL_MISMATCH'; }
        else { resolvedChannel = item.channel; resolvedAccount = item.account_id; if (explicitPub && pub && pub.account_id !== item.account_id) { state = 'pending'; reason = 'ACCOUNT_MISMATCH'; } }
      }
      const id = makeId('chf');
      const linkedType = state === 'confirmed' && item ? item.content_type : (explicitType || null); const linkedSource = state === 'confirmed' && item ? item.source_id : (explicitSource || null); const linkedPub = state === 'confirmed' && pub ? pub.id : null;
      this.run('INSERT INTO content_hub_feedback(id,account_id,content_type,source_id,publication_id,channel,metric_date,exposure,reads,interactions,raw_json,state,pending_reason,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, resolvedAccount, linkedType, linkedSource, linkedPub, resolvedChannel, metricDate, exposure, reads, interactions, JSON.stringify(rawRow), state, reason, now, now);
      if (state === 'confirmed') confirmed += 1; else pending += 1;
      created.push(this.feedbackView(this.get('SELECT * FROM content_hub_feedback WHERE id=?', id)));
    }
    return { created: created.length, confirmed, pending, rows: created };
  }
  listFeedback(filters = {}) {
    const settings = this.settings(); if (!settings.enabled) return { enabled: false, items: [], pendingCount: 0 };
    this.rebuildIndex({ trigger: 'auto-feedback-list' });
    let rows = this.all('SELECT * FROM content_hub_feedback ORDER BY created_at DESC, id DESC');
    if (filters.status) rows = rows.filter((row) => row.state === filters.status);
    if (filters.contentType) rows = rows.filter((row) => row.content_type === filters.contentType);
    if (filters.sourceId) rows = rows.filter((row) => row.source_id === filters.sourceId);
    if (filters.channel) rows = rows.filter((row) => row.channel === filters.channel);
    const pendingCount = Number(this.get("SELECT COUNT(*) AS count FROM content_hub_feedback WHERE state='pending'")?.count || 0);
    return { enabled: true, items: rows.map((row) => this.feedbackView(row)), pendingCount };
  }
  linkFeedback(id, input = {}) {
    const row = this.get('SELECT * FROM content_hub_feedback WHERE id=?', String(id)); if (!row) throw httpError(404, '反馈记录不存在', { code: 'FEEDBACK_NOT_FOUND' });
    let pub = input.publicationId ? this.get('SELECT * FROM content_hub_publications WHERE id=?', String(input.publicationId)) : null; if (input.publicationId && !pub) throw httpError(404, '发布记录不存在', { code: 'PUBLICATION_NOT_FOUND' });
    let item = null;
    if (pub) item = this.resolveIndexItem(pub.content_type, pub.source_id);
    else { const type = String(input.contentType || row.content_type || ''); const source = String(input.sourceId || row.source_id || ''); if (!type || !source) throw httpError(422, '请指定作品版本或发布记录', { code: 'WORK_REQUIRED' }); item = this.resolveIndexItem(type, source); }
    if (!item) throw httpError(404, '作品版本不在新数据索引中，不能关联', { code: 'WORK_NOT_FOUND' });
    if (pub && (pub.content_type !== item.content_type || pub.source_id !== item.source_id)) throw httpError(422, '发布记录与作品版本不匹配', { code: 'WORK_PUBLICATION_MISMATCH' });
    const channel = pub ? pub.channel : item.channel; if (input.channel && input.channel !== channel) throw httpError(422, '渠道与作品版本不匹配', { code: 'CHANNEL_MISMATCH' });
    const account = pub ? pub.account_id : item.account_id;
    this.run("UPDATE content_hub_feedback SET account_id=?,content_type=?,source_id=?,publication_id=?,channel=?,state='confirmed',pending_reason='',updated_at=? WHERE id=?", account, item.content_type, item.source_id, pub?.id || null, channel, Date.now(), row.id);
    return this.feedbackView(this.get('SELECT * FROM content_hub_feedback WHERE id=?', row.id));
  }
  rejectFeedback(id) {
    const row = this.get('SELECT * FROM content_hub_feedback WHERE id=?', String(id)); if (!row) throw httpError(404, '反馈记录不存在', { code: 'FEEDBACK_NOT_FOUND' });
    this.run("UPDATE content_hub_feedback SET state='rejected',pending_reason='',updated_at=? WHERE id=?", Date.now(), row.id);
    return this.feedbackView(this.get('SELECT * FROM content_hub_feedback WHERE id=?', row.id));
  }
}
