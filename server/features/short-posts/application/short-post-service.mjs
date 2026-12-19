import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createZip } from '../../../shared/domain/zip-builder.mjs';
import { buildMaterialSourceSnapshot } from '../../materials/application/material-source-snapshot.mjs';

const ACCOUNT_ID = 'default';
const CHANNELS = { toutiao_micro: { label: '微头条', limit: null }, weibo: { label: '微博', limit: null }, x: { label: 'X', limit: 280 } };
const RULES_VERSION = 'short-post-rules-v1';
const sha = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const bufferSha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const parseJson = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const nowMs = () => Date.now();
const makeId = (prefix) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

// X 加权字符近似：URL 统一 23；CJK/全角及 emoji 记 2，其余记 1。规则版本随 findings 记录，需在真实账号灰度前用 twitter-text 复核。
export function xWeightedLength(text) {
  const normalized = String(text || '').replace(/https?:\/\/[^\s]+/gu, 'x'.repeat(23));
  let total = 0;
  for (const char of normalized) {
    const code = char.codePointAt(0);
    if ((code >= 0x1100 && code <= 0x11ff) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7af) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xffef) || code > 0x1f000) total += 2;
    else total += 1;
  }
  return total;
}

export class ShortPostService {
  constructor({ store, library, trackedEvents = null, opportunities = null, config = null } = {}) {
    this.store = store; this.library = library; this.trackedEvents = trackedEvents; this.opportunities = opportunities; this.config = config;
    this.repo = store.repositories.shortPosts;
    this.exportRoot = path.join(config?.workspaceRoot || process.cwd(), 'data', 'short-post-exports');
  }
  get(sql, ...params) { return this.repo.get(sql, ...params); }
  all(sql, ...params) { return this.repo.all(sql, ...params); }
  run(sql, ...params) { return this.repo.run(sql, ...params); }
  tx(fn) { return this.repo.tx(fn); }

  operation(operation, requestId, params, fn) {
    const key = String(requestId || '').trim();
    if (!key) return fn();
    const hash = sha(params);
    const prior = this.get('SELECT * FROM short_post_operations WHERE account_id=? AND operation=? AND request_id=?', ACCOUNT_ID, operation, key);
    if (prior) {
      if (prior.params_hash !== hash) throw httpError(409, '同一 requestId 的参数已变化', { code: 'IDEMPOTENCY_CONFLICT' });
      return { ...parseJson(prior.result_json, {}), replayed: true };
    }
    const result = fn();
    this.run('INSERT INTO short_post_operations(account_id,operation,request_id,params_hash,status,result_json,created_at) VALUES(?,?,?,?,?,?,?)', ACCOUNT_ID, operation, key, hash, 'done', JSON.stringify(result), nowMs());
    return result;
  }

  project(id) {
    const project = this.get('SELECT * FROM short_post_projects WHERE id=? AND account_id=?', String(id), ACCOUNT_ID);
    if (!project) throw httpError(404, '短帖项目不存在');
    return project;
  }
  variantRow(id) {
    const row = this.get('SELECT v.*,p.label,p.archived_at FROM short_post_variants v JOIN short_post_projects p ON p.id=v.project_id WHERE v.id=? AND p.account_id=?', String(id), ACCOUNT_ID);
    if (!row) throw httpError(404, '短帖渠道稿不存在');
    return row;
  }
  revision(variantId, rev) {
    const row = this.get('SELECT * FROM short_post_revisions WHERE variant_id=? AND rev=?', String(variantId), Number(rev));
    if (!row) throw httpError(404, '短帖修订不存在');
    return this.revisionView(row);
  }
  revisionView(row) {
    return { rev: row.rev, body: row.body, topics: parseJson(row.topics_json, []), images: this.normalizeImages(parseJson(row.images_json, [])), sourceIds: parseJson(row.source_ids_json, []), manifestIds: parseJson(row.manifest_ids_json, []), contentHash: row.content_hash, baseVariantId: row.base_variant_id || null, baseRev: row.base_rev ?? null, editKind: row.edit_kind, createdAt: row.created_at };
  }
  contentHash({ body, topics = [], images = [], sourceIds = [] }) { return sha(JSON.stringify({ body: String(body ?? ''), topics, images, sourceIds })); }
  firstLine(body, label = '') { return (String(body || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || label || '空白短帖').slice(0, 60); }

  listProjects(filter = {}) {
    const size = Math.min(100, Math.max(1, Number(filter.limit) || 30));
    const offset = Math.max(0, Number(filter.cursor) || 0);
    const where = ['p.account_id=?']; const params = [ACCOUNT_ID];
    if (filter.archived === true || filter.archived === 'true' || filter.archived === '1') where.push('p.archived_at IS NOT NULL'); else if (filter.archived !== 'all') where.push('p.archived_at IS NULL');
    if (filter.channel) { where.push('EXISTS(SELECT 1 FROM short_post_variants v WHERE v.project_id=p.id AND v.channel=?)'); params.push(String(filter.channel)); }
    if (filter.q) { const like = `%${String(filter.q).trim().toLowerCase()}%`; where.push("EXISTS(SELECT 1 FROM short_post_variants v JOIN short_post_revisions r ON r.variant_id=v.id AND r.rev=v.current_rev WHERE v.project_id=p.id AND (lower(r.body) LIKE ? OR lower(p.label) LIKE ?))"); params.push(like, like); }
    const base = `FROM short_post_projects p WHERE ${where.join(' AND ')}`;
    const total = this.get(`SELECT count(*) AS count ${base}`, ...params).count;
    const rows = this.all(`SELECT p.* ${base} ORDER BY p.updated_at DESC,p.id DESC LIMIT ? OFFSET ?`, ...params, size, offset);
    const items = rows.map((project) => {
      const variants = this.all('SELECT v.*,r.body,r.created_at AS revision_created_at FROM short_post_variants v JOIN short_post_revisions r ON r.variant_id=v.id AND r.rev=v.current_rev WHERE v.project_id=? ORDER BY v.updated_at DESC', project.id);
      const channels = variants.map((variant) => ({
        id: variant.id, channel: variant.channel, currentRev: variant.current_rev, firstLine: this.firstLine(variant.body, project.label), savedAt: variant.updated_at,
        pendingReview: this.get("SELECT count(*) AS count FROM library_reviews WHERE account_id=? AND manifest_id IN (SELECT value FROM json_each(?)) AND status='open'", ACCOUNT_ID, JSON.stringify(parseJson(variant.library_bindings_json, []).map((item) => item.manifestId))).count,
        lastExportRev: this.get('SELECT MAX(rev) AS rev FROM short_post_exports WHERE variant_id=?', variant.id)?.rev || null,
      }));
      return { id: project.id, label: project.label, archived: Boolean(project.archived_at), updatedAt: project.updated_at, createdAt: project.created_at, channels };
    });
    return { items, total, cursor: String(offset), nextCursor: offset + size < total ? String(offset + size) : null };
  }

  resolveSources(projectId, sources = []) {
    const created = [];
    for (const input of Array.isArray(sources) ? sources : []) {
      const originKind = String(input.originKind || 'manual'); const originId = String(input.originId || makeId('src')); const anchorHash = String(input.anchorHash || sha(input.quote || input.excerpt || originId).slice(0, 16));
      const existing = this.get('SELECT * FROM short_post_sources WHERE project_id=? AND origin_kind=? AND origin_id=? AND origin_rev=? AND anchor_hash=?', projectId, originKind, originId, String(input.originRev ?? ''), anchorHash);
      if (existing) { created.push(existing.id); continue; }
      let originRev = String(input.originRev ?? ''); let snapshot = {}; let evidenceLevel = 'reference';
      if (originKind === 'material') {
        if (!this.library) throw httpError(503, '素材服务不可用');
        const material = this.library.getItem(Number(originId), { rev: input.originRev ? Number(input.originRev) : undefined });
        originRev = String(material.revision.rev);
        snapshot = buildMaterialSourceSnapshot({ library: this.library, materialId: material.id, revision: material.revision.rev });
        evidenceLevel = material.revision.evidenceLevel;
      } else if (originKind === 'event') {
        const detail = this.trackedEvents?.eventDetail ? this.trackedEvents.eventDetail(originId) : null;
        if (!detail) throw httpError(404, `来源事件不存在：${originId}`);
        const currentFactRev = Number(detail.factRev ?? detail.event?.fact_rev ?? 0);
        if (input.originRev !== undefined && input.originRev !== null && String(input.originRev) !== String(currentFactRev)) throw httpError(409, '来源事件事实版本已变化，请重新选择', { code: 'SOURCE_CHANGED', currentFactRev });
        originRev = String(currentFactRev);
        const active = (detail.evidence || []).filter((row) => row.valid_to === null || row.valid_to === undefined);
        snapshot = { sourceType: 'event', eventId: originId, factRev: currentFactRev, cardRev: detail.cardRev, title: detail.currentCard?.title || detail.event?.title || `事件 ${originId}`, excerpt: String(input.quote || detail.currentCard?.summary || '').slice(0, 1200), evidenceIds: active.map((row) => row.evidence_id).slice(0, 20), claims: (detail.claims || []).filter((claim) => !['superseded', 'retracted'].includes(claim.status)).map((claim) => ({ claimId: claim.claim_id, predicate: claim.predicate, value: claim.value, unit: claim.unit, scope: claim.scope, status: claim.status })), capturedAt: new Date().toISOString() };
        evidenceLevel = 'event_card';
      } else if (originKind === 'report') {
        const report = this.opportunities?.getResearchReport ? this.opportunities.getResearchReport(originId) : null;
        if (!report) throw httpError(404, '来源研究报告不存在');
        if (!Number(report.valid)) throw httpError(409, '来源研究报告已失效或被替代', { code: 'SOURCE_CHANGED' });
        const meta = this.opportunities.reportImportPreview ? this.opportunities.reportImportPreview(originId) : null;
        originRev = String(report.version);
        snapshot = { sourceType: 'report', reportId: report.id, version: report.version, factRev: report.fact_rev, title: `研究报告：${report.question}`, excerpt: String(input.quote || report.content?.summary || '').slice(0, 1200), findings: report.content?.findings || [], needsReview: Boolean(meta?.stale || (meta && !meta.canImport)), capturedAt: new Date().toISOString() };
        evidenceLevel = snapshot.needsReview ? 'report_stale' : 'report';
      } else if (originKind === 'article') {
        const doc = this.store.getDocumentById ? this.store.getDocumentById(Number(originId)) : null;
        if (!doc) throw httpError(404, '来源文章不存在');
        originRev = String(input.originRev || doc.updated_at);
        snapshot = { sourceType: 'article', documentId: doc.id, revision: originRev, title: doc.title || '', excerpt: String(input.quote || String(doc.content || '').slice(0, 1200)).slice(0, 1200), capturedAt: new Date().toISOString() };
        evidenceLevel = 'article_excerpt';
      } else {
        originId === String(input.originId || originId); originRev = String(input.originRev ?? '1');
        snapshot = { sourceType: originKind, title: String(input.title || ''), excerpt: String(input.excerpt || input.quote || ''), url: input.url || null, capturedAt: new Date().toISOString() };
        evidenceLevel = 'manual_reference';
      }
      const id = makeId('sps');
      this.run('INSERT INTO short_post_sources(id,project_id,account_id,origin_kind,origin_id,origin_rev,anchor_hash,snapshot_json,evidence_level,captured_at) VALUES(?,?,?,?,?,?,?,?,?,?)', id, projectId, ACCOUNT_ID, originKind, originId, originRev, anchorHash, JSON.stringify(snapshot), evidenceLevel, nowMs());
      created.push(id);
    }
    return created;
  }

  createProject(input = {}) {
    const channel = String(input.channel || 'toutiao_micro');
    if (!CHANNELS[channel]) throw httpError(422, '渠道无效，仅支持 toutiao_micro、weibo、x');
    const requestId = String(input.requestId || '').trim();
    return this.operation('createProject', requestId, { ...input, requestId: undefined }, () => this.tx(() => {
      const now = nowMs(); const projectId = makeId('sp'); const variantId = makeId('spv');
      const body = String(input.body || ''); const topics = Array.isArray(input.topics) ? input.topics.map(String).filter(Boolean).slice(0, 10) : [];
      this.run('INSERT INTO short_post_projects(id,account_id,label,created_at,updated_at) VALUES(?,?,?,?,?)', projectId, ACCOUNT_ID, String(input.label || this.firstLine(body)).slice(0, 120), now, now);
      this.run('INSERT INTO short_post_variants(id,project_id,channel,current_rev,updated_at) VALUES(?,?,?,1,?)', variantId, projectId, channel, now);
      const sourceIds = this.resolveSources(projectId, input.sources || []);
      const hash = this.contentHash({ body, topics, images: [], sourceIds });
      this.run('INSERT INTO short_post_revisions(variant_id,rev,body,topics_json,images_json,source_ids_json,manifest_ids_json,content_hash,edit_kind,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)', variantId, 1, body, JSON.stringify(topics), '[]', JSON.stringify(sourceIds), '[]', hash, 'blank', now);
      return { project: this.getProject(projectId), variant: this.getVariant(variantId) };
    }));
  }
  getProject(id) {
    const project = this.project(id);
    const variants = this.all('SELECT * FROM short_post_variants WHERE project_id=? ORDER BY updated_at DESC', project.id);
    const sources = this.all('SELECT * FROM short_post_sources WHERE project_id=? ORDER BY captured_at,id', project.id).map((row) => ({ ...row, snapshot: parseJson(row.snapshot_json, {}), originKind: row.origin_kind, originId: row.origin_id, originRev: row.origin_rev, evidenceLevel: row.evidence_level, capturedAt: row.captured_at }));
    return { id: project.id, label: project.label, archived: Boolean(project.archived_at), archivedAt: project.archived_at || null, createdAt: project.created_at, updatedAt: project.updated_at, variants: variants.map((variant) => this.getVariant(variant.id, { skipProject: true })), sources };
  }
  patchProject(id, input = {}) {
    const project = this.project(id);
    const now = nowMs(); const label = input.label !== undefined ? String(input.label).trim().slice(0, 120) : project.label;
    const archivedAt = input.archived === true ? (project.archived_at || now) : input.archived === false ? null : project.archived_at;
    this.run('UPDATE short_post_projects SET label=?,archived_at=?,updated_at=? WHERE id=?', label, archivedAt, now, project.id);
    return this.getProject(id);
  }
  getVariant(id, options = {}) {
    const row = this.variantRow(id); const revision = this.revision(id, row.current_rev);
    const project = options.skipProject ? null : this.project(row.project_id);
    const sources = this.all('SELECT * FROM short_post_sources WHERE project_id=? ORDER BY captured_at,id', row.project_id).map((source) => ({ ...source, snapshot: parseJson(source.snapshot_json, {}), originKind: source.origin_kind, originId: source.origin_id, originRev: source.origin_rev, evidenceLevel: source.evidence_level }));
    return { id: row.id, projectId: row.project_id, channel: row.channel, channelLabel: CHANNELS[row.channel]?.label || row.channel, currentRev: row.current_rev, updatedAt: row.updated_at, revision, libraryBindings: parseJson(row.library_bindings_json, []), sources: sources.filter((source) => revision.sourceIds.includes(source.id)), allSources: sources, project, checks: this.get('SELECT * FROM short_post_checks WHERE variant_id=? AND rev=?', id, row.current_rev) || null, exports: this.all('SELECT id,variant_id,rev,mode,status,created_at,copied_at FROM short_post_exports WHERE variant_id=? ORDER BY created_at DESC', id) };
  }
  shortPostTargetRevision(row) {
    return sha(JSON.stringify({ type: 'short_post', id: row.id, currentRev: row.current_rev, contentHash: row.content_hash || '', updatedAt: row.updated_at || '', bindings: parseJson(row.library_bindings_json, []) })).slice(0, 20);
  }
  // 跨渠道复制时为目标稿创建独立冻结清单与使用记录；复制不共享/不改写源清单，目标平台授权由后续检查按当前权利重新判定。
  copyFrozenBindingsForVariant({ sourceVariant, baseRevision, targetVariantId, targetChannel, projectLabel }) {
    const now = nowMs(); const nowIso = new Date(now).toISOString();
    // 以被复制的具体修订为唯一依据：只根据该 rev 的 images 与 sourceIds 重建目标清单。
    // 历史清单仅用于查询出处/角色（以及 copiedFrom 审计），绝不把已移除图片或已被替换的旧素材带入目标稿。
    const historicalManifestIds = [...new Set(baseRevision.manifestIds || [])];
    const priorItemsByMaterial = new Map();
    for (const manifestId of historicalManifestIds) {
      const rows = this.library.all('SELECT * FROM library_manifest_items WHERE manifest_id=? ORDER BY position', manifestId);
      for (const row of rows) {
        const key = `${row.material_id}:${row.revision}`;
        if (!priorItemsByMaterial.has(key)) priorItemsByMaterial.set(key, row);
      }
    }
    const items = []; const seen = new Set();
    const addItem = ({ materialId, revision, role, note = '', caption = '', usage = 'selected', material = null }) => {
      const key = `${materialId}:${revision}:${role}`;
      if (seen.has(key)) return; seen.add(key);
      let current = material; if (!current) { try { current = this.library.getItem(Number(materialId), { rev: Number(revision) }); } catch {} }
      if (!current) return;
      items.push({
        materialId: current.id, revision: current.revision.rev, role, note, caption, usage,
        snapshot: { title: current.revision.title, excerpt: current.revision.excerpt, contentHash: current.revision.contentHash, evidenceLevel: current.revision.evidenceLevel, kind: current.kind, blobId: current.revision.blobId || null, source: current.revision.snapshot || {} },
        rightsSnapshot: current.currentRights,
      });
    };
    // 1) 当前修订实际采用的图片（顺序、图注、alt 均来自该修订）。
    for (const image of baseRevision.images || []) {
      // 当前修订的正式配图固定按 illustration；用户主动清空图注/alt 后保留空字符串，仅字段缺失才置空，绝不回退历史图注。
      addItem({ materialId: image.materialId, revision: image.revision, role: 'illustration', note: image.alt !== undefined && image.alt !== null ? String(image.alt) : '', caption: image.caption !== undefined && image.caption !== null ? String(image.caption) : '', usage: 'selected' });
    }
    // 2) 当前修订实际引用的素材来源（仅 sourceType=material 的引用可进入素材清单；事件/报告等仍由短帖来源池保存）。
    for (const sourceId of baseRevision.sourceIds || []) {
      const source = this.get('SELECT * FROM short_post_sources WHERE id=? AND project_id=?', sourceId, sourceVariant.project_id);
      if (!source) continue;
      const snap = parseJson(source.snapshot_json, {});
      if (snap.sourceType !== 'material' || !snap.materialId) continue;
      const materialId = Number(snap.materialId); const revision = Number(snap.revision);
      if (items.some((item) => item.materialId === materialId && item.revision === revision)) continue;
      // 仅来源池引用的参考图保持 reference_image；其余素材来源为 evidence。历史角色不能覆盖当前用途。
      const role = snap.kind === 'image' ? 'reference_image' : 'evidence';
      addItem({ materialId, revision, role, note: '', caption: '', usage: 'selected' });
    }
    if (!items.length) return { newBindings: [], newManifestIds: [] };
    const newManifestId = `manifest_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const targetTitle = this.firstLine(baseRevision.body, projectLabel || '');
    const copiedFrom = { variantId: sourceVariant.id, channel: sourceVariant.channel, sourceRevision: baseRevision.rev, historicalManifestIds };
    const snapshot = { target: { kind: 'short_post', id: targetVariantId, revision: '' }, targetTitle, copiedFrom, warnings: ['跨渠道复制：按该修订当前实际采用的素材重建清单；目标平台授权与来源事实需按当前稿重新检查'], createdAt: nowIso };
    const previewHash = sha(JSON.stringify({ copiedFrom, targetVariantId, items: items.map((item) => [item.materialId, item.revision, item.role, item.caption]) }));
    this.library.run('INSERT INTO library_manifests(id,account_id,request_id,target_kind,target_id,target_revision,set_id,set_rev,previous_manifest_id,status,snapshot_json,preview_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', newManifestId, 'default', null, 'short_post', targetVariantId, '', null, null, null, 'bound', JSON.stringify(snapshot), previewHash, now, now);
    items.forEach((item, index) => {
      this.library.run('INSERT INTO library_manifest_items(manifest_id,position,member_id,material_id,revision,role,note,caption,usage,snapshot_json,rights_snapshot_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)', newManifestId, index, null, item.materialId, item.revision, item.role, item.note, item.caption, item.usage, JSON.stringify(item.snapshot), JSON.stringify(item.rightsSnapshot));
      this.library.run('INSERT INTO library_usages(account_id,manifest_id,material_id,revision,target_kind,target_id,location,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)', 'default', newManifestId, item.materialId, item.revision, 'short_post', targetVariantId, item.role, 'adopted', now, now);
    });
    const newBindings = [{ manifestId: newManifestId, targetKind: 'short_post', channel: targetChannel, revision: 1, items: items.map((item) => ({ materialId: item.materialId, revision: item.revision, role: item.role, caption: item.caption || '', blobId: item.snapshot.blobId || null })), copiedFrom, boundAt: nowIso }];
    return { newBindings, newManifestIds: [newManifestId] };
  }

  createVariant(projectId, input = {}) {
    const project = this.project(projectId); const channel = String(input.channel || '');
    if (!CHANNELS[channel]) throw httpError(422, '渠道无效');
    const existing = this.get('SELECT id FROM short_post_variants WHERE project_id=? AND channel=?', project.id, channel);
    if (existing) return { variant: this.getVariant(existing.id), existing: true };
    return this.operation('createVariant', String(input.requestId || ''), { ...input, projectId }, () => this.tx(() => {
      const now = nowMs(); const variantId = makeId('spv');
      let base = null; let editKind = 'blank';
      if (input.fromVariantId) {
        const from = this.variantRow(input.fromVariantId); if (from.project_id !== project.id) throw httpError(422, '只能从同一项目的其他渠道版本复制');
        base = this.revision(from.id, input.fromRev ?? from.current_rev); editKind = 'copy';
      }
      const body = base?.body || ''; const topics = base?.topics || []; const images = base?.images || []; const sourceIds = base?.sourceIds || [];
      this.run('INSERT INTO short_post_variants(id,project_id,channel,current_rev,updated_at) VALUES(?,?,?,1,?)', variantId, project.id, channel, now);
      const hash = this.contentHash({ body, topics, images, sourceIds });
      this.run('INSERT INTO short_post_revisions(variant_id,rev,body,topics_json,images_json,source_ids_json,manifest_ids_json,content_hash,base_variant_id,base_rev,edit_kind,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', variantId, 1, body, JSON.stringify(topics), JSON.stringify(images), JSON.stringify(sourceIds), '[]', hash, input.fromVariantId || null, base?.rev ?? null, editKind, now);
      if (base && input.fromVariantId) {
        const from = this.variantRow(input.fromVariantId);
        const copied = this.copyFrozenBindingsForVariant({ sourceVariant: from, baseRevision: base, targetVariantId: variantId, targetChannel: channel, projectLabel: project.label });
        if (copied.newManifestIds.length) {
          this.run('UPDATE short_post_revisions SET manifest_ids_json=? WHERE variant_id=? AND rev=1', JSON.stringify(copied.newManifestIds), variantId);
          this.run('UPDATE short_post_variants SET library_bindings_json=? WHERE id=?', JSON.stringify(copied.newBindings), variantId);
          const updatedRow = this.get('SELECT v.*,r.content_hash FROM short_post_variants v JOIN short_post_revisions r ON r.variant_id=v.id AND r.rev=v.current_rev WHERE v.id=?', variantId);
          const targetRevision = this.shortPostTargetRevision(updatedRow);
          for (const manifestId of copied.newManifestIds) {
            const manifest = this.library.get('SELECT snapshot_json FROM library_manifests WHERE id=?', manifestId);
            const manifestSnapshot = parseJson(manifest?.snapshot_json, {}); manifestSnapshot.target = { kind: 'short_post', id: variantId, revision: targetRevision };
            this.library.run('UPDATE library_manifests SET target_revision=?,snapshot_json=?,updated_at=? WHERE id=?', targetRevision, JSON.stringify(manifestSnapshot), nowMs(), manifestId);
          }
        }
      }
      return { variant: this.getVariant(variantId), existing: false };
    }));
  }
  validateImages(images = []) {
    if (!Array.isArray(images)) throw httpError(422, 'images 必须为数组');
    if (images.length > 9) throw httpError(422, '首版最多 9 张图片');
    return images.map((image, index) => {
      const materialId = Number(image.materialId); const revision = Number(image.revision);
      let blobId = null;
      try { const material = this.library.getItem(materialId, { rev: revision }); blobId = material.revision.blobId || null; } catch {}
      return { materialId, revision, blobId, caption: String(image.caption || '').slice(0, 300), alt: String(image.alt || '').slice(0, 300), order: index };
    });
  }
  normalizeImages(images = []) {
    return (Array.isArray(images) ? images : []).map((image, index) => {
      let blobId = image.blobId || null;
      if (!blobId) { try { const material = this.library.getItem(Number(image.materialId), { rev: Number(image.revision) }); blobId = material.revision.blobId || null; } catch {} }
      return { ...image, materialId: Number(image.materialId), revision: Number(image.revision), blobId, order: index };
    });
  }
  saveVariant(id, input = {}) {
    const row = this.variantRow(id);
    const expectedRev = Number(input.expectedRev);
    if (!Number.isFinite(expectedRev)) throw httpError(422, '缺少 expectedRev');
    if (expectedRev !== Number(row.current_rev)) throw httpError(409, '短帖已在其他窗口更新，请对比后重试', { code: 'REVISION_CONFLICT', currentRev: row.current_rev, current: this.getVariant(id) });
    const body = input.body !== undefined ? String(input.body) : this.revision(id, row.current_rev).body;
    const topics = input.topics !== undefined ? [...new Set((Array.isArray(input.topics) ? input.topics : []).map((topic) => String(topic).replace(/^#+|#+$/g, '').trim()).filter(Boolean))].slice(0, 10) : this.revision(id, row.current_rev).topics;
    const images = input.images !== undefined ? this.validateImages(input.images) : this.revision(id, row.current_rev).images;
    if (images.some((image) => !Number.isFinite(image.materialId) || !Number.isFinite(image.revision))) throw httpError(422, '图片项需要 materialId 与 revision');
    const current = this.revision(id, row.current_rev);
    const sourceIds = input.sourceIds !== undefined ? [...new Set((Array.isArray(input.sourceIds) ? input.sourceIds : []).map(String))].filter((sourceId) => this.get('SELECT 1 FROM short_post_sources WHERE id=? AND project_id=?', sourceId, row.project_id)) : current.sourceIds;
    const hash = this.contentHash({ body, topics, images, sourceIds });
    if (hash === current.contentHash) return { variant: this.getVariant(id), changed: false };
    return this.tx(() => {
      const now = nowMs(); const nextRev = Number(row.current_rev) + 1;
      this.run('INSERT INTO short_post_revisions(variant_id,rev,body,topics_json,images_json,source_ids_json,manifest_ids_json,content_hash,base_variant_id,base_rev,edit_kind,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', id, nextRev, body, JSON.stringify(topics), JSON.stringify(images), JSON.stringify(sourceIds), JSON.stringify(current.manifestIds || []), hash, id, row.current_rev, 'manual', now);
      this.run('UPDATE short_post_variants SET current_rev=?,updated_at=? WHERE id=?', nextRev, now, id);
      this.run('UPDATE short_post_projects SET updated_at=? WHERE id=?', now, row.project_id);
      return { variant: this.getVariant(id), changed: true };
    });
  }
  listRevisions(id) {
    this.variantRow(id);
    return { items: this.all('SELECT * FROM short_post_revisions WHERE variant_id=? ORDER BY rev DESC', id).map((row) => ({ ...this.revisionView(row), bodyPreview: String(row.body || '').slice(0, 120) })) };
  }
  restoreVariant(id, input = {}) {
    const row = this.variantRow(id); const expectedRev = Number(input.expectedRev);
    if (Number.isFinite(expectedRev) && expectedRev !== Number(row.current_rev)) throw httpError(409, '短帖已变化，请刷新后再恢复', { code: 'REVISION_CONFLICT', currentRev: row.current_rev });
    const target = this.revision(id, input.rev); if (!Number.isFinite(Number(input.rev))) throw httpError(422, '缺少要恢复的 rev');
    return this.tx(() => {
      const now = nowMs(); const nextRev = Number(row.current_rev) + 1;
      this.run('INSERT INTO short_post_revisions(variant_id,rev,body,topics_json,images_json,source_ids_json,manifest_ids_json,content_hash,base_variant_id,base_rev,edit_kind,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', id, nextRev, target.body, JSON.stringify(target.topics), JSON.stringify(target.images), JSON.stringify(target.sourceIds), JSON.stringify(target.manifestIds || []), target.contentHash, id, target.rev, 'restore', now);
      this.run('UPDATE short_post_variants SET current_rev=?,updated_at=? WHERE id=?', nextRev, now, id);
      return { variant: this.getVariant(id), restoredFrom: target.rev };
    });
  }

  originChainFindings(origins = [], evidenceIds = [], sourceId = null) {
    const findings = [];
    for (const origin of Array.isArray(origins) ? origins : []) {
      if (origin.originKind === 'event' && origin.originId && this.trackedEvents?.eventDetail) {
        const detail = this.trackedEvents.eventDetail(origin.originId);
        if (!detail) { findings.push({ code: 'EVENT_UNAVAILABLE', severity: 'blocker', message: `素材原始事件不可用：${origin.originId}`, sourceId }); continue; }
        if (Number(detail.factRev) !== Number(origin.originRev)) findings.push({ code: 'FACT_CHANGED', severity: 'blocker', message: `素材引用的原始事件事实版本已变化（${origin.originRev} → ${detail.factRev}），作为当前事实交付前需更新或标为历史`, sourceId, originEventId: origin.originId });
        if (Array.isArray(evidenceIds) && evidenceIds.length) {
          const active = new Set((detail.evidence || []).filter((row) => row.valid_to === null || row.valid_to === undefined).map((row) => String(row.evidence_id)));
          const missing = evidenceIds.filter((evidenceId) => !active.has(String(evidenceId)));
          if (missing.length) findings.push({ code: 'EVIDENCE_DETACHED', severity: 'blocker', message: `素材原始事件的部分证据已被移除/改归属：${missing.join(',')}`, sourceId, originEventId: origin.originId });
        }
      } else if (origin.originKind === 'report' && origin.originId && this.opportunities?.getResearchReport) {
        try {
          const report = this.opportunities.getResearchReport(origin.originId);
          if (!report || !Number(report.valid)) findings.push({ code: 'REPORT_STALE', severity: 'blocker', message: '素材原始研究报告已失效或被替代', sourceId });
          else if (this.opportunities.reportImportPreview) { const meta = this.opportunities.reportImportPreview(origin.originId); if (meta.stale || !meta.canImport) findings.push({ code: 'REPORT_STALE', severity: 'blocker', message: '素材原始研究报告事实已过期或证据失效', sourceId }); }
        } catch { findings.push({ code: 'REPORT_STALE', severity: 'blocker', message: '素材原始研究报告不可验证', sourceId }); }
      }
    }
    return findings;
  }
  channelRightsCode(rights, channel) {
    if (!rights || !this.library.rightsDeliverable(rights)) return 'RIGHTS_UNAVAILABLE';
    if (rights.status === 'self_owned') return '';
    if (rights.status !== 'authorized') return 'RIGHTS_UNAVAILABLE';
    // 结构化渠道授权是唯一可靠的跨平台判断依据。
    const structured = Array.isArray(rights.channels) ? rights.channels : [];
    if (structured.length) return structured.includes(channel) ? '' : 'CROSS_PLATFORM_RIGHTS_UNVERIFIED';
    // 历史自由文本只接受“精确等于已知渠道/通用范围”的白名单值；任何句子、否定、歧义、未授权说明都要求补录结构化 channels。
    const raw = String(rights.scope || '').trim().toLowerCase();
    if (!raw) return 'RIGHTS_SCOPE_UNVERIFIED';
    if (['全部', '全平台', '通用', 'all'].includes(raw)) return '';
    const exact = { weibo: ['微博', 'weibo'], x: ['x', 'twitter', '推特'], toutiao_micro: ['微头条', '头条', 'toutiao'] };
    for (const [key, values] of Object.entries(exact)) {
      if (values.includes(raw)) return key === channel ? '' : 'CROSS_PLATFORM_RIGHTS_UNVERIFIED';
    }
    return 'RIGHTS_SCOPE_UNVERIFIED';
  }
  imageInfo(image, channel = null) {
    let material;
    try { material = this.library.getItem(image.materialId, { rev: image.revision }); } catch { return { ...image, missing: true, rightsCode: 'IMAGE_MISSING', rightsAllowed: false, rights: { status: 'missing' }, blob: null }; }
    if (material.kind !== 'image') return { ...image, materialId: material.id, revision: material.revision.rev, missing: false, rightsCode: 'NOT_IMAGE', rightsAllowed: false, rights: material.currentRights, blob: null };
    const rights = material.currentRights; const blob = this.library.blobUsable(material.revision.blobId);
    let code = this.channelRightsCode(rights, channel);
    if (!code && !blob.usable) code = 'IMAGE_BLOB_MISSING';
    const blobRow = material.revision.blobId ? this.get('SELECT mime,size,digest FROM library_blobs WHERE id=? AND account_id=?', material.revision.blobId, ACCOUNT_ID) : null;
    return { ...image, materialId: material.id, revision: material.revision.rev, blobId: material.revision.blobId || null, title: material.revision.title, kind: material.kind, rights, rightsCode: code, rightsAllowed: !code, blob: blobRow };
  }

  renderPost({ channel, body, topics = [], images = [] }) {
    const tags = (Array.isArray(topics) ? topics : []).filter(Boolean).map((topic) => channel === 'weibo' ? `#${topic}#` : `#${topic}`);
    let text = String(body ?? '').replace(/\r\n/g, '\n').trimEnd();
    const missing = tags.filter((tag) => !text.includes(tag) && !text.includes(tag.replace(/#/g, '')));
    if (missing.length) text = `${text}${text ? '\n\n' : ''}${missing.join(' ')}`;
    const resolvedImages = (Array.isArray(images) ? images : []).map((image, index) => this.imageInfo(image, channel)).map((image, index) => ({ ...image, order: index }));
    return { channel, channelLabel: CHANNELS[channel]?.label || channel, text, xWeightedLength: channel === 'x' ? xWeightedLength(text) : null, images: resolvedImages };
  }
  checkVariant(id) {
    const variant = this.getVariant(id); const rev = variant.revision; const findings = [];
    const add = (code, severity, message, extra = {}) => findings.push({ code, severity, message, ruleId: RULES_VERSION, ...extra });
    if (!rev.body.trim()) add('EMPTY_BODY', 'blocker', '正文为空，无法交付', { field: 'body' });
    const render = this.renderPost({ channel: variant.channel, body: rev.body, topics: rev.topics, images: rev.images });
    if (variant.channel === 'x' && render.xWeightedLength > 280) add('X_WEIGHTED_LIMIT', 'blocker', `X 单条加权计数 ${render.xWeightedLength} 超过 280`, { field: 'body', actual: render.xWeightedLength, limit: 280 });
    if (variant.channel === 'x') add('platform_limit_unverified:x:r1', 'warning', 'X 单条按 280 加权字符近似计数；实际账号能力与 twitter-text 规则需上线前复核', { requiresAcknowledgement: true });
    if (variant.channel === 'weibo') add('platform_limit_unverified:weibo:r1', 'warning', '微博字数与图片限制未核实到目标账号，请平台端核对', { requiresAcknowledgement: true });
    if (variant.channel === 'toutiao_micro') add('platform_limit_unverified:toutiao:r1', 'warning', '微头条字数与图片限制需按目标账号在平台端核对', { requiresAcknowledgement: true });
    for (const image of render.images) {
      if (image.rightsCode) add(image.rightsCode, 'blocker', image.rightsCode === 'CROSS_PLATFORM_RIGHTS_UNVERIFIED' ? `素材 #${image.materialId} 授权范围未覆盖本渠道` : image.rightsCode === 'RIGHTS_SCOPE_UNVERIFIED' ? `素材 #${image.materialId} 授权范围未填写，不能推断跨平台许可` : `图片素材 #${image.materialId} 不可交付（${image.rightsCode}）`, { materialId: image.materialId, revision: image.revision });
    }
    const sources = variant.sources || [];
    for (const source of sources) {
      const snapshot = source.snapshot || {};
      if (snapshot.sourceType === 'material') findings.push(...this.originChainFindings(snapshot.origins || [], snapshot.upstreamEvidenceIds || [], source.id));
      if (snapshot.sourceType === 'event' && this.trackedEvents?.eventDetail) {
        const current = this.trackedEvents.eventDetail(snapshot.eventId);
        if (!current || Number(current.factRev) !== Number(snapshot.factRev)) add('FACT_CHANGED', 'blocker', `来源事件已更新（事实版本 ${snapshot.factRev} → ${current?.factRev ?? '不可用'}），作为当前事实交付前需更新或标为历史`, { sourceId: source.id });
      }
      if (snapshot.sourceType === 'report' && this.opportunities?.reportImportPreview) {
        try { const meta = this.opportunities.reportImportPreview(snapshot.reportId); if (meta.stale || !meta.canImport) add('REPORT_STALE', 'blocker', '来源研究报告已过期或证据失效，需复核后使用', { sourceId: source.id }); } catch { add('REPORT_STALE', 'blocker', '来源研究报告当前不可验证', { sourceId: source.id }); }
      }
    }
    if (sources.length && sources.every((source) => ['manual_reference', 'manual'].includes(source.snapshot?.sourceType))) add('SINGLE_SOURCE', 'warning', '当前仅有单一来源/参考线索，请核对出处与关键数字', { requiresAcknowledgement: true });
    const inputHash = sha(JSON.stringify({ variantId: variant.id, rev: rev.rev, render, rights: render.images.map((image) => ({ materialId: image.materialId, revision: image.revision, rightsId: image.rights?.id || null, status: image.rights?.status || '', scope: image.rights?.scope || '', attribution: image.rights?.attribution || '', validUntil: image.rights?.valid_until || null, deliverable: image.rightsAllowed })), sources: sources.map((source) => [source.id, source.originRev, source.snapshot?.factRev ?? null]), rulesVersion: RULES_VERSION, platform: { xLimit: 280, rulesVersion: RULES_VERSION } }));
    const checkHash = sha({ inputHash, findings: findings.map((item) => [item.code, item.severity, item.requiresAcknowledgement ? 1 : 0]) });
    this.run('INSERT INTO short_post_checks(variant_id,rev,input_hash,rules_version,findings_json,ack_json,checked_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(variant_id,rev) DO UPDATE SET input_hash=excluded.input_hash,rules_version=excluded.rules_version,findings_json=excluded.findings_json,ack_json=excluded.ack_json,checked_at=excluded.checked_at', variant.id, rev.rev, inputHash, RULES_VERSION, JSON.stringify(findings), '[]', nowMs());
    return { variantId: variant.id, rev: rev.rev, checkHash, inputHash, rulesVersion: RULES_VERSION, render, findings, blockers: findings.filter((item) => item.severity === 'blocker'), warnings: findings.filter((item) => item.severity === 'warning') };
  }

  createExport(variantId, input = {}) {
    const requestId = String(input.requestId || '').trim(); if (!requestId) throw httpError(422, '缺少 requestId');
    return this.operation('createExport', requestId, { ...input, requestId: undefined }, () => {
      const variant = this.getVariant(variantId); const expectedRev = Number(input.expectedRev);
      if (!Number.isFinite(expectedRev) || expectedRev !== Number(variant.currentRev)) throw httpError(409, '短帖修订已变化，请重新检查并导出', { code: 'REVISION_CONFLICT', currentRev: variant.currentRev });
      const check = this.checkVariant(variantId);
      if (input.checkHash !== check.checkHash) throw httpError(409, '检查结果已失效（内容、授权、来源或规则变化），请重新检查后再导出', { code: 'CHECK_STALE', check });
      if (check.blockers.length) throw httpError(422, '存在阻断项，不能导出', { code: 'DELIVERY_BLOCKED', findings: check.findings });
      const acknowledgements = Array.isArray(input.acknowledgements) ? input.acknowledgements.map(String) : [];
      const missingAck = check.findings.filter((item) => item.requiresAcknowledgement && !acknowledgements.includes(item.code));
      if (missingAck.length) throw httpError(422, '存在需人工确认的提示项，请逐项确认', { code: 'ACKNOWLEDGEMENT_REQUIRED', findings: missingAck });
      const mode = ['copy', 'images', 'bundle'].includes(input.mode) ? input.mode : 'bundle';
      const exportId = makeId('spe'); const project = this.project(variant.projectId); const channel = variant.channel; const rev = variant.revision.rev;
      const now = nowMs();
      this.run("INSERT INTO short_post_exports(id,account_id,variant_id,rev,mode,request_id,snapshot_json,digest,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)", exportId, ACCOUNT_ID, variantId, rev, mode, requestId, '{}', '', 'preparing', now);
      try {
        const snapshot = { exportId, variantId, projectId: project.id, channel, rev, mode, text: check.render.text, images: check.render.images.map((image) => ({ materialId: image.materialId, revision: image.revision, blobId: image.blobId, caption: image.caption, alt: image.alt, order: image.order, mime: image.blob?.mime || null, size: image.blob?.size || null, digest: image.blob?.digest || null, rights: { id: image.rights?.id || null, status: image.rights?.status || '', scope: image.rights?.scope || '', channels: image.rights?.channels || [], attribution: image.rights?.attribution || '', validUntil: image.rights?.valid_until || null } })), sources: (variant.sources || []).map((source) => ({ id: source.id, originKind: source.originKind, originId: source.originId, originRev: source.originRev, snapshot: source.snapshot })), acknowledgements, checkHash: check.checkHash, rulesVersion: RULES_VERSION, platformLimitUnverified: variant.channel !== 'x', createdAt: new Date(now).toISOString() };
        if (mode !== 'copy') {
          fs.mkdirSync(this.exportRoot, { recursive: true });
          const fileRoot = path.join(this.exportRoot, project.id, channel, `rev-${rev}`, exportId);
          const tempDir = path.join(this.exportRoot, '.tmp', `${exportId}-${crypto.randomUUID()}`);
          fs.mkdirSync(path.join(tempDir, 'images'), { recursive: true });
          fs.writeFileSync(path.join(tempDir, 'post.txt'), `${snapshot.text}\n`, 'utf8');
          const entries = [{ name: 'post.txt', data: Buffer.from(`${snapshot.text}\n`, 'utf8') }];
          snapshot.images.forEach((image, index) => { const source = this.library.assetFile(image.blobId); const ext = image.mime === 'image/png' ? 'png' : image.mime === 'image/webp' ? 'webp' : 'jpg'; const relative = `images/${String(index + 1).padStart(2, '0')}.${ext}`; const bytes = fs.readFileSync(source.absolute); fs.writeFileSync(path.join(tempDir, relative), bytes); image.file = relative; entries.push({ name: relative, data: bytes }); });
          const manifest = { exportId, channel, rev, text: snapshot.text, images: snapshot.images.map(({ file, digest, size, mime, order, caption, alt }) => ({ file, digest, size, mime, order, caption, alt })) };
          const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
          fs.writeFileSync(path.join(tempDir, 'manifest.json'), manifestBytes);
          entries.push({ name: 'manifest.json', data: manifestBytes });
          const zipBytes = createZip(entries);
          fs.writeFileSync(path.join(tempDir, 'bundle.zip'), zipBytes);
          snapshot.zipFile = 'bundle.zip'; snapshot.digest = bufferSha(zipBytes);
          fs.mkdirSync(path.dirname(fileRoot), { recursive: true }); fs.renameSync(tempDir, fileRoot);
        } else snapshot.digest = sha(snapshot.text);
        this.run("UPDATE short_post_exports SET snapshot_json=?,digest=?,status='ready' WHERE id=?", JSON.stringify(snapshot), snapshot.digest, exportId);
        return { exportId, mode, status: 'ready', text: snapshot.text, images: snapshot.images.map((image) => ({ order: image.order, file: image.file || null, mime: image.mime, size: image.size, materialId: image.materialId })), zipFile: snapshot.zipFile || null, checkHash: check.checkHash };
      } catch (error) {
        this.run("UPDATE short_post_exports SET status='failed',snapshot_json=? WHERE id=?", JSON.stringify({ error: String(error?.message || error) }), exportId);
        throw error;
      }
    });
  }
  exportRow(id) { const row = this.get('SELECT * FROM short_post_exports WHERE id=? AND account_id=?', String(id), ACCOUNT_ID); if (!row) throw httpError(404, '导出记录不存在'); return row; }
  getExport(id) { const row = this.exportRow(id); return { ...row, variantId: row.variant_id, snapshot: parseJson(row.snapshot_json, {}), publications: this.all('SELECT * FROM short_post_publications WHERE export_id=?', id) }; }
  recheckExport(id) {
    const row = this.exportRow(id);
    if (row.status === 'failed' || row.status === 'preparing') throw httpError(409, '导出未成功或仍在准备，请重试', { code: 'EXPORT_NOT_READY' });
    const variant = this.getVariant(row.variant_id);
    const snapshot = parseJson(row.snapshot_json, {});
    // 旧导出按其自身修订快照重验当前权利/来源/文件，不依赖当前稿是否已被改到新修订。
    const findings = [];
    for (const image of snapshot.images || []) {
      try { const material = this.library.getItem(image.materialId, { rev: image.revision }); const code = this.channelRightsCode(material.currentRights, variant.channel); if (code) findings.push({ code, message: `导出图片 #${image.materialId} rev ${image.revision} 当前不可交付（${code}）`, materialId: image.materialId, revision: image.revision }); const blob = this.library.blobUsable(material.revision.blobId); if (blob.usable === false) findings.push({ code: 'IMAGE_BLOB_MISSING', message: `导出图片 #${image.materialId} rev ${image.revision} 文件缺失或损坏`, materialId: image.materialId, revision: image.revision }); } catch { findings.push({ code: 'IMAGE_MISSING', message: `导出图片 #${image.materialId} rev ${image.revision} 已不存在`, materialId: image.materialId, revision: image.revision }); }
    }
    for (const source of snapshot.sources || []) {
      const saved = source.snapshot || {};
      if (saved.sourceType === 'material') findings.push(...this.originChainFindings(saved.origins || [], saved.upstreamEvidenceIds || [], source.id));
      if (saved.sourceType === 'event' && this.trackedEvents?.eventDetail) { const current = this.trackedEvents.eventDetail(saved.eventId); if (!current || Number(current.factRev) !== Number(saved.factRev)) findings.push({ code: 'FACT_CHANGED', message: `来源事件事实版本已变化（${saved.factRev} → ${current?.factRev ?? '不可用'}）`, sourceId: source.id }); }
      if (saved.sourceType === 'report' && this.opportunities?.reportImportPreview) { try { const meta = this.opportunities.reportImportPreview(saved.reportId); if (meta.stale || !meta.canImport) findings.push({ code: 'REPORT_STALE', message: '来源研究报告已过期或证据失效', sourceId: source.id }); } catch { findings.push({ code: 'REPORT_STALE', message: '来源研究报告不可验证', sourceId: source.id }); } }
    }
    if (findings.length) throw httpError(409, '当前授权、来源或文件已变化，禁止重新分发该导出', { code: 'EXPORT_BLOCKED', findings });
    if (row.mode !== 'copy') {
      const root = path.join(this.exportRoot, variant.projectId, variant.channel, `rev-${row.rev}`, row.id);
      const zipName = snapshot.zipFile || 'bundle.zip';
      if (!fs.existsSync(path.join(root, 'post.txt')) || !fs.existsSync(path.join(root, zipName))) throw httpError(409, '导出文件缺失或未就绪', { code: 'EXPORT_FILE_MISSING' });
      if (bufferSha(fs.readFileSync(path.join(root, zipName))) !== snapshot.digest) throw httpError(409, '导出 ZIP 文件摘要不一致，文件可能已损坏或被替换，请重新生成', { code: 'EXPORT_FILE_CORRUPT' });
      if (fs.readFileSync(path.join(root, 'post.txt'), 'utf8') !== `${snapshot.text}\n`) throw httpError(409, '导出正文文件与快照不一致，请重新生成', { code: 'EXPORT_FILE_CORRUPT' });
      for (const image of snapshot.images || []) {
        if (!image.file || !fs.existsSync(path.join(root, image.file))) throw httpError(409, '导出图片缺失，禁止重新分发', { code: 'EXPORT_FILE_MISSING' });
        if (image.digest && bufferSha(fs.readFileSync(path.join(root, image.file))) !== image.digest) throw httpError(409, `导出图片 ${image.file} 摘要不一致，文件可能已损坏或被替换`, { code: 'EXPORT_FILE_CORRUPT' });
      }
      return { row, variant, snapshot, root, zipName };
    }
    return { row, variant, snapshot, root: null };
  }
  downloadExport(id) {
    const { row, variant, snapshot, root, zipName } = this.recheckExport(id);
    if (row.mode === 'copy') return { kind: 'text', text: snapshot.text || '', fileName: `post-${variant.channel}-rev${row.rev}.txt`, mime: 'text/plain; charset=utf-8' };
    const zipPath = path.join(root, zipName); const buffer = fs.readFileSync(zipPath);
    return { kind: 'file', path: zipPath, buffer, fileName: `short-post-${variant.channel}-rev${row.rev}.zip`, mime: 'application/zip' };
  }
  downloadExportImage(id, index) {
    const { row, snapshot, root } = this.recheckExport(id);
    if (row.mode === 'copy') throw httpError(409, '文本导出不包含图片', { code: 'NO_IMAGES' });
    const image = (snapshot.images || [])[Number(index)];
    if (!image || !image.file) throw httpError(404, '导出图片不存在');
    const absolute = path.join(root, image.file);
    const ext = path.extname(image.file).replace('.', '') || 'png';
    return { path: absolute, buffer: fs.readFileSync(absolute), fileName: `short-post-${row.variant_id}-rev${row.rev}-${String(Number(index) + 1).padStart(2, '0')}.${ext}`, mime: image.mime || 'application/octet-stream' };
  }
  markCopied(id) { const row = this.exportRow(id); if (row.status !== 'ready' && row.status !== 'copied') throw httpError(409, '导出未成功，不能记为已复制'); this.run('UPDATE short_post_exports SET copied_at=COALESCE(copied_at,?) WHERE id=?', nowMs(), row.id); return { ...this.getExport(id), copied: true }; }

  createPublication(exportId, input = {}) {
    const row = this.recheckExport(exportId);
    if (row.row.status === 'failed') throw httpError(409, '导出未成功，不能记录发布');
    const existing = this.get('SELECT * FROM short_post_publications WHERE export_id=?', exportId);
    if (existing && !existing.revoked_at) return existing;
    const id = existing?.id || makeId('spp'); const now = nowMs();
    this.run('INSERT INTO short_post_publications(id,export_id,confirmed_at,platform_url,note,revoked_at) VALUES(?,?,?,?,?,NULL) ON CONFLICT(export_id) DO UPDATE SET confirmed_at=excluded.confirmed_at,platform_url=excluded.platform_url,note=excluded.note,revoked_at=NULL', id, exportId, now, String(input.platformUrl || ''), String(input.note || ''));
    return this.get('SELECT * FROM short_post_publications WHERE export_id=?', exportId);
  }
  revokePublication(exportId, input = {}) {
    const existing = this.get('SELECT * FROM short_post_publications WHERE export_id=?', exportId);
    if (!existing) throw httpError(404, '发布记录不存在');
    this.run('UPDATE short_post_publications SET revoked_at=?,note=? WHERE export_id=?', nowMs(), String(input.note || existing.note || ''), exportId);
    return this.get('SELECT * FROM short_post_publications WHERE export_id=?', exportId);
  }
}
