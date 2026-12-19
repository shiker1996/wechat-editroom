import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { markdownVisibleChars } from '../../../shared/domain/markdown-visible-chars.mjs';
import { extractLibraryReferenceBlocks } from '../../../shared/domain/library-reference-block.mjs';
import { buildMaterialSourceSnapshot } from './material-source-snapshot.mjs';

const ACCOUNT_ID = 'default';
const sha = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const parseJson = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const uniq = (values) => [...new Set(values.filter((value) => value !== undefined && value !== null && value !== ''))];
const nowMs = () => Date.now();
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const ROLES = new Set(['evidence', 'background', 'opinion', 'counter', 'reference_image', 'illustration']);
const RIGHTS_STATUSES = new Set(['self_owned', 'authorized', 'internal_reference', 'unknown', 'expired', 'prohibited']);
const RIGHTS_DELIVERABLE = new Set(['self_owned', 'authorized']);
const TARGET_KINDS = new Set(['article', 'social_cards', 'short_post']);
const SHORT_POST_CHANNELS = { toutiao_micro: '微头条', weibo: '微博', x: 'X' };

export class LibraryService {
  constructor({ store, trackedEvents = null, opportunities = null, config = null } = {}) {
    this.store = store;
    this.trackedEvents = trackedEvents;
    this.opportunities = opportunities;
    this.config = config;
    this.repo = store.repositories.library;
    this.assetRoot = path.join(config?.workspaceRoot || process.cwd(), 'data', 'material-assets');
  }
  get(sql, ...params) { return this.repo.get(sql, ...params); }
  all(sql, ...params) { return this.repo.all(sql, ...params); }
  run(sql, ...params) { return this.repo.run(sql, ...params); }
  tx(fn) { return this.repo.tx(fn); }

  operation(requestKey, operation, params, fn) {
    const key = String(requestKey || '').trim();
    const paramsHash = sha(params);
    if (key) {
      const prior = this.get('SELECT * FROM library_operations WHERE account_id=? AND request_key=?', ACCOUNT_ID, key);
      if (prior) {
        if (prior.params_hash !== paramsHash) throw httpError(409, '同一 requestId 的参数已变化', { code: 'IDEMPOTENCY_CONFLICT' });
        return { ...parseJson(prior.result_json, {}), replayed: true };
      }
    }
    const result = fn();
    if (key) this.run('INSERT OR IGNORE INTO library_operations(account_id,request_key,operation,params_hash,result_json,created_at) VALUES(?,?,?,?,?,?)', ACCOUNT_ID, key, operation, paramsHash, JSON.stringify(result), nowMs());
    return result;
  }

  normalizeTags(tags) { return uniq((Array.isArray(tags) ? tags : []).map((tag) => String(tag || '').trim().toLowerCase()).filter(Boolean)).slice(0, 20); }
  attachTags(materialId, tags) {
    for (const name of this.normalizeTags(tags)) {
      this.run('INSERT OR IGNORE INTO library_tags(account_id,name,display_name) VALUES(?,?,?)', ACCOUNT_ID, name, name);
      const tag = this.get('SELECT id FROM library_tags WHERE account_id=? AND name=?', ACCOUNT_ID, name);
      if (tag) this.run('INSERT OR IGNORE INTO library_tag_links(material_id,tag_id) VALUES(?,?)', materialId, tag.id);
    }
  }
  latestRights(materialId, revision) {
    return this.get('SELECT * FROM library_rights WHERE account_id=? AND material_id=? AND rev=? ORDER BY id DESC LIMIT 1', ACCOUNT_ID, materialId, revision)
      || { status: 'unknown', scope: '', attribution: '', evidence_ref: '', valid_until: null, note: '' };
  }
  rightsDeliverable(rights, at = nowMs()) {
    return RIGHTS_DELIVERABLE.has(String(rights?.status || '')) && (!rights?.valid_until || Number(rights.valid_until) > at);
  }
  requiresRightsCheck(kind, role) {
    return kind === 'image' || role === 'illustration' || role === 'reference_image';
  }
  blobUsable(blobId) {
    if (!blobId) return { usable: false, reason: 'BLOB_MISSING' };
    const blob = this.get('SELECT * FROM library_blobs WHERE id=? AND account_id=?', String(blobId), ACCOUNT_ID);
    if (!blob || blob.state !== 'ready') return { usable: false, reason: 'BLOB_MISSING' };
    const base = path.resolve(this.assetRoot);
    const absolute = path.resolve(base, blob.storage_key);
    if (!absolute.startsWith(base + path.sep) || !fs.existsSync(absolute)) return { usable: false, reason: 'BLOB_MISSING' };
    return { usable: true, blobId: blob.id };
  }

  listItems(filter = {}) {
    const size = Math.min(100, Math.max(1, Number(filter.limit) || 30));
    const offset = Math.max(0, Number(filter.cursor) || 0);
    const where = ['m.account_id=?']; const params = [ACCOUNT_ID];
    if (filter.kind) { where.push('m.kind=?'); params.push(String(filter.kind)); }
    if (filter.q) { const like = `%${String(filter.q).trim().toLowerCase()}%`; where.push("(lower(r.title) LIKE ? OR lower(r.excerpt) LIKE ? OR exists(SELECT 1 FROM library_revisions rr WHERE rr.material_id=m.id AND lower(rr.snapshot_json) LIKE ?))"); params.push(like, like, like); }
    if (filter.favorite === true || filter.favorite === 'true' || filter.favorite === '1') where.push('m.favorite=1');
    if (filter.favorite === false || filter.favorite === 'false' || filter.favorite === '0') where.push('m.favorite=0');
    if (filter.state === 'archived') where.push('m.archived_at IS NOT NULL');
    else if (filter.state === 'active' || !filter.state) where.push('m.archived_at IS NULL');
    if (filter.originKind) { where.push('EXISTS(SELECT 1 FROM library_origins o WHERE o.material_id=m.id AND o.origin_kind=?)'); params.push(String(filter.originKind)); }
    if (filter.eventId) { where.push("EXISTS(SELECT 1 FROM library_origins o WHERE o.material_id=m.id AND o.origin_kind='event' AND o.origin_id=?)"); params.push(String(filter.eventId)); }
    if (filter.tag) { where.push('EXISTS(SELECT 1 FROM library_tag_links l JOIN library_tags t ON t.id=l.tag_id WHERE l.material_id=m.id AND t.name=?)'); params.push(String(filter.tag).trim().toLowerCase()); }
    if (filter.used === true || filter.used === 'true') where.push('EXISTS(SELECT 1 FROM library_usages u WHERE u.material_id=m.id AND u.status<>\'removed\')');
    if (filter.used === false || filter.used === 'false') where.push('NOT EXISTS(SELECT 1 FROM library_usages u WHERE u.material_id=m.id AND u.status<>\'removed\')');
    if (filter.from) { where.push('m.updated_at>=?'); params.push(Number(filter.from) || Date.parse(filter.from)); }
    if (filter.to) { where.push('m.updated_at<=?'); params.push(Number(filter.to) || Date.parse(filter.to)); }
    if (filter.rights) {
      where.push('(SELECT status FROM library_rights lr WHERE lr.material_id=m.id AND lr.rev=m.current_rev ORDER BY id DESC LIMIT 1)=?'); params.push(String(filter.rights));
    }
    const base = `FROM library_materials m JOIN library_revisions r ON r.material_id=m.id AND r.rev=m.current_rev WHERE ${where.join(' AND ')}`;
    const total = this.get(`SELECT count(*) AS count ${base}`, ...params)?.count || 0;
    const rows = this.all(`SELECT m.*,r.title,r.excerpt,r.content_hash,r.evidence_level,r.blob_id,r.created_at AS revision_created_at ${base} ORDER BY m.updated_at DESC,m.id DESC LIMIT ? OFFSET ?`, ...params, size, offset);
    const items = rows.map((row) => this.itemSummary(row));
    return { items, total, cursor: String(offset), nextCursor: offset + size < total ? String(offset + size) : null };
  }
  itemSummary(row) {
    const tags = this.all('SELECT t.name,t.display_name FROM library_tag_links l JOIN library_tags t ON t.id=l.tag_id WHERE l.material_id=? ORDER BY t.name', row.id);
    const origins = this.all('SELECT origin_kind,origin_id,origin_rev,anchor_hash,rev,role FROM library_origins WHERE material_id=? ORDER BY id', row.id);
    const rights = this.latestRights(row.id, row.current_rev);
    return {
      id: row.id, kind: row.kind, currentRev: row.current_rev, title: row.title, excerpt: row.excerpt, contentHash: row.content_hash,
      evidenceLevel: row.evidence_level, favorite: Boolean(row.favorite), archived: Boolean(row.archived_at), archivedAt: row.archived_at || null,
      rowVersion: row.row_version, createdAt: row.created_at, updatedAt: row.updated_at, blobId: row.blob_id || null,
      tags: tags.map((tag) => tag.name), origins, rights: { status: rights.status, validUntil: rights.valid_until || null, deliverable: this.rightsDeliverable(rights) },
      thumbnailBlobId: row.blob_id && ['image', 'screenshot', 'artifact'].includes(row.kind) ? row.blob_id : null,
    };
  }

  createItem(input = {}) {
    const kind = ['text', 'link'].includes(input.kind) ? input.kind : null;
    if (!kind) throw httpError(422, '仅支持手动文字或链接素材');
    const body = String(input.body ?? input.text ?? '').trim();
    const url = String(input.url ?? '').trim();
    if (kind === 'text' && !body && !String(input.excerpt || '').trim()) throw httpError(422, '文字素材需要正文');
    if (kind === 'link' && !/^https?:\/\//i.test(url)) throw httpError(422, '链接素材需要 http(s) URL');
    const title = String(input.title || (body ? body.split(/\r?\n/)[0].slice(0, 80) : url)).trim().slice(0, 200);
    const excerpt = String(input.excerpt || body || input.note || '').trim().slice(0, 2000);
    const requestKey = input.requestId ? `item:${input.requestId}` : '';
    return this.operation(requestKey, 'createItem', { ...input, requestId: undefined }, () => this.tx(() => {
      const now = nowMs();
      const snapshot = { sourceType: kind === 'link' ? 'link' : 'manual_text', url: url || null, body: body || null, note: String(input.note || ''), tags: this.normalizeTags(input.tags), capturedAt: new Date(now).toISOString() };
      const contentHash = sha({ title, excerpt, snapshot });
      const info = this.run('INSERT INTO library_materials(account_id,kind,current_rev,favorite,row_version,created_at,updated_at) VALUES(?,?,1,0,1,?,?)', ACCOUNT_ID, kind, now, now);
      const materialId = Number(info.lastInsertRowid);
      this.run('INSERT INTO library_revisions(material_id,rev,title,excerpt,content_hash,snapshot_json,evidence_level,created_at) VALUES(?,?,?,?,?,?,?,?)', materialId, 1, title, excerpt, contentHash, JSON.stringify(snapshot), kind === 'link' ? 'link_reference' : 'user_note', now);
      this.run('INSERT INTO library_origins(account_id,origin_kind,origin_id,origin_rev,anchor_hash,material_id,rev,role,created_at) VALUES(?,?,?,?,?,?,?,?,?)', ACCOUNT_ID, kind === 'link' ? 'link' : 'manual', kind === 'link' ? url : `material:${materialId}`, '1', sha({ excerpt, url }).slice(0, 16), materialId, 1, 'source', now);
      this.attachTags(materialId, input.tags);
      if (input.rights) this.insertRights(materialId, 1, input.rights);
      return { material: this.getItem(materialId), reused: false };
    }));
  }

  insertRights(materialId, rev, rights = {}) {
    const status = String(rights.status || 'unknown');
    if (!RIGHTS_STATUSES.has(status)) throw httpError(422, '权利状态无效');
    const allowedChannels = ['toutiao_micro', 'weibo', 'x'];
    const channels = Array.isArray(rights.channels) ? [...new Set(rights.channels.map(String).filter((channel) => allowedChannels.includes(channel)))] : [];
    const now = nowMs();
    const validUntil = rights.validUntil || rights.valid_until ? Number(rights.validUntil || rights.valid_until) : null;
    const info = this.run(
      'INSERT INTO library_rights(account_id,material_id,rev,status,scope,attribution,evidence_ref,valid_from,valid_until,note,channels_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      ACCOUNT_ID, materialId, rev, status, String(rights.scope || ''), String(rights.attribution || ''), String(rights.evidenceRef || rights.evidence_ref || ''), null, validUntil, String(rights.note || ''), JSON.stringify(channels), now,
    );
    return Number(info.lastInsertRowid);
  }

  getItem(id, { rev = null } = {}) {
    const materialId = Number(id);
    const material = this.get('SELECT * FROM library_materials WHERE id=? AND account_id=?', materialId, ACCOUNT_ID);
    if (!material) throw httpError(404, '素材不存在');
    const revisionNumber = rev === null || rev === undefined ? material.current_rev : Number(rev);
    const revision = this.get('SELECT * FROM library_revisions WHERE material_id=? AND rev=?', materialId, revisionNumber);
    if (!revision) throw httpError(404, '素材版本不存在');
    const tags = this.all('SELECT t.id,t.name,t.display_name FROM library_tag_links l JOIN library_tags t ON t.id=l.tag_id WHERE l.material_id=? ORDER BY t.name', materialId);
    const origins = this.all('SELECT * FROM library_origins WHERE material_id=? AND rev=? ORDER BY id', materialId, revisionNumber);
    const rights = this.all('SELECT * FROM library_rights WHERE material_id=? AND rev=? ORDER BY id DESC', materialId, revisionNumber);
    const rightsRows = rights.map((right) => ({ ...right, channels: parseJson(right.channels_json, []) }));
    const currentRights = rightsRows[0] || { status: 'unknown', scope: '', attribution: '', evidence_ref: '', valid_until: null, note: '', channels: [] };
    const sets = this.all('SELECT DISTINCT s.id,s.title,s.current_rev FROM library_set_members m JOIN library_sets s ON s.id=m.set_id AND s.current_rev=m.set_rev WHERE m.material_id=? ORDER BY s.id DESC', materialId);
    return {
      id: material.id, kind: material.kind, currentRev: material.current_rev, favorite: Boolean(material.favorite), archived: Boolean(material.archived_at), archivedAt: material.archived_at || null,
      rowVersion: material.row_version, createdAt: material.created_at, updatedAt: material.updated_at,
      revision: { rev: revision.rev, title: revision.title, excerpt: revision.excerpt, contentHash: revision.content_hash, snapshot: parseJson(revision.snapshot_json, {}), evidenceLevel: revision.evidence_level, blobId: revision.blob_id || null, createdAt: revision.created_at, isHistorical: revision.rev !== material.current_rev },
      tags, origins, rights: rightsRows, currentRights: { ...currentRights, deliverable: this.rightsDeliverable(currentRights) }, sets,
    };
  }

  patchItem(id, input = {}) {
    const material = this.get('SELECT * FROM library_materials WHERE id=? AND account_id=?', Number(id), ACCOUNT_ID);
    if (!material) throw httpError(404, '素材不存在');
    const expected = input.rowVersion ?? input.expectedRowVersion;
    if (expected === undefined || Number(expected) !== Number(material.row_version)) throw httpError(409, '素材元数据已变化，请刷新后重试', { code: 'ROW_VERSION_CONFLICT', latestRowVersion: material.row_version });
    return this.tx(() => {
      const sets = [], params = [];
      if (input.favorite !== undefined) { sets.push('favorite=?'); params.push(input.favorite ? 1 : 0); }
      if (input.archived !== undefined) { sets.push('archived_at=?'); params.push(input.archived ? nowMs() : null); }
      sets.push('row_version=row_version+1', 'updated_at=?'); params.push(nowMs(), Number(id), ACCOUNT_ID);
      this.run(`UPDATE library_materials SET ${sets.join(',')} WHERE id=? AND account_id=?`, ...params);
      if (Array.isArray(input.tags)) {
        this.run('DELETE FROM library_tag_links WHERE material_id=?', Number(id));
        this.attachTags(Number(id), input.tags);
      }
      return this.getItem(Number(id));
    });
  }

  appendRevision(id, input = {}) {
    const material = this.get('SELECT * FROM library_materials WHERE id=? AND account_id=?', Number(id), ACCOUNT_ID);
    if (!material) throw httpError(404, '素材不存在');
    const baseRev = Number(input.baseRev ?? input.rev);
    if (!Number.isFinite(baseRev) || baseRev !== Number(material.current_rev)) throw httpError(409, '素材已有新版本，请先查看差异', { code: 'REVISION_CONFLICT', currentRev: material.current_rev });
    const current = this.getItem(Number(id));
    const title = String(input.title ?? current.revision.title).trim().slice(0, 200);
    const excerpt = String(input.excerpt ?? input.body ?? current.revision.excerpt).trim().slice(0, 4000);
    if (!title) throw httpError(422, '素材标题不能为空');
    return this.tx(() => {
      const now = nowMs(); const nextRev = Number(material.current_rev) + 1;
      const snapshot = { ...current.revision.snapshot, ...(input.snapshot && typeof input.snapshot === 'object' ? input.snapshot : {}), editedAt: new Date(now).toISOString() };
      if (input.body !== undefined) snapshot.body = String(input.body);
      const contentHash = sha({ title, excerpt, snapshot });
      this.run('INSERT INTO library_revisions(material_id,rev,title,excerpt,content_hash,snapshot_json,evidence_level,blob_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)', Number(id), nextRev, title, excerpt, contentHash, JSON.stringify(snapshot), current.revision.evidenceLevel, input.blobId ?? current.revision.blobId ?? null, now);
      // 追加版本继承原始来源记录（保留 origin_rev 原始事实版本与锚点），使新版本仍可追溯到原事件/报告并参与递归事实复核。
      const inheritedOrigins = this.all('SELECT * FROM library_origins WHERE material_id=? AND rev=? ORDER BY id', Number(id), baseRev);
      for (const origin of inheritedOrigins) {
        this.run('INSERT OR IGNORE INTO library_origins(account_id,origin_kind,origin_id,origin_rev,anchor_hash,material_id,rev,role,created_at) VALUES(?,?,?,?,?,?,?,?,?)', ACCOUNT_ID, origin.origin_kind, origin.origin_id, origin.origin_rev, origin.anchor_hash, Number(id), nextRev, origin.role || 'source', now);
      }
      // 纯元数据/文字修订继承原文件关联与当前权利；新权利可在同一请求显式覆盖。
      if (input.rights) this.insertRights(Number(id), nextRev, input.rights);
      else if (current.currentRights?.status) this.insertRights(Number(id), nextRev, { status: current.currentRights.status, scope: current.currentRights.scope, attribution: current.currentRights.attribution, evidenceRef: current.currentRights.evidence_ref, validUntil: current.currentRights.valid_until, note: current.currentRights.note, channels: current.currentRights.channels || parseJson(current.currentRights.channels_json, []) });
      this.run('UPDATE library_materials SET current_rev=?,row_version=row_version+1,updated_at=? WHERE id=? AND account_id=?', nextRev, now, Number(id), ACCOUNT_ID);
      if (Array.isArray(input.tags)) { this.run('DELETE FROM library_tag_links WHERE material_id=?', Number(id)); this.attachTags(Number(id), input.tags); }
      return this.getItem(Number(id));
    });
  }

  recordRights(id, input = {}) {
    const material = this.get('SELECT * FROM library_materials WHERE id=? AND account_id=?', Number(id), ACCOUNT_ID);
    if (!material) throw httpError(404, '素材不存在');
    const rev = Number(input.rev ?? material.current_rev);
    if (!this.get('SELECT 1 FROM library_revisions WHERE material_id=? AND rev=?', Number(id), rev)) throw httpError(404, '素材版本不存在');
    this.insertRights(Number(id), rev, input);
    return this.getItem(Number(id), { rev });
  }

  // ---------- captures (inbox / hotspot / event / report -> immutable material revision) ----------
  capturePreview(input = {}) {
    const originKind = String(input.originKind || 'event');
    const originId = String(input.originId || '').trim();
    if (!originId) throw httpError(422, '缺少来源 ID');
    let originRev = '', anchorHash = '', title = '', excerpt = '', snapshot = {}, evidenceLevel = 'reference', risks = [], warnings = [], kind = 'text';
    const anchor = (quote, fallback) => { const value = String(quote || '').trim(); anchorHash = sha(value || fallback).slice(0, 16); return value; };
    if (originKind === 'event') {
      const detail = this.trackedEvents?.eventDetail ? this.trackedEvents.eventDetail(originId) : null;
      if (!detail) throw httpError(404, '事件不存在');
      const factRev = Number(detail.factRev ?? detail.event?.fact_rev ?? 0);
      const cardRev = Number(detail.cardRev ?? detail.currentCard?.cardRev ?? 0);
      if (input.originRev !== undefined && input.originRev !== null && String(input.originRev) !== String(factRev)) throw httpError(409, '事件事实版本已变化，请预览后确认', { code: 'SOURCE_CHANGED', current: { factRev, cardRev } });
      const active = (detail.evidence || []).filter((row) => row.valid_to === null || row.valid_to === undefined);
      const evidenceIds = Array.isArray(input.evidenceIds) && input.evidenceIds.length ? uniq(input.evidenceIds.map(String)) : active.map((row) => row.evidence_id);
      const invalidEvidence = evidenceIds.filter((evidenceId) => !active.some((row) => row.evidence_id === evidenceId));
      if (invalidEvidence.length) throw httpError(422, `证据不属于当前事件版本：${invalidEvidence.join(',')}`);
      const allClaims = (detail.claims || []).filter((claim) => !['superseded', 'retracted'].includes(claim.status));
      const claimIds = Array.isArray(input.claimIds) && input.claimIds.length ? uniq(input.claimIds.map(String)) : allClaims.map((claim) => claim.claim_id);
      const claims = allClaims.filter((claim) => claimIds.includes(claim.claim_id));
      const quote = anchor(input.quote, JSON.stringify({ evidenceIds, claimIds }));
      title = String(detail.currentCard?.title || detail.event?.title || detail.title || `事件 ${originId}`).slice(0, 200);
      excerpt = String(quote || claims.map((claim) => `${claim.predicate || ''} ${claim.value ?? ''}${claim.unit || ''}`.trim()).filter(Boolean).join('；') || detail.currentCard?.summary || '').slice(0, 2000);
      originRev = String(factRev);
      snapshot = { sourceType: 'event', eventId: originId, factRev, cardRev, evidenceIds, claimIds: claims.map((claim) => claim.claim_id), claims: claims.map((claim) => ({ claimId: claim.claim_id, predicate: claim.predicate, value: claim.value, unit: claim.unit, scope: claim.scope, status: claim.status })), evidence: active.filter((row) => evidenceIds.includes(row.evidence_id)).map((row) => ({ evidenceId: row.evidence_id, title: row.title, sourceName: row.source_name, url: row.canonical_url, publishedAt: row.published_at, contentHash: row.content_hash })), evidenceLevel: 'event_card', capturedAt: new Date().toISOString() };
      evidenceLevel = 'event_card'; kind = 'event';
      const disputes = claims.filter((claim) => claim.status === 'disputed');
      if (disputes.length) warnings.push('所选事实包含未决争议，作为结论依据前需核验');
      if (claims.some((claim) => claim.status !== 'verified' && !(claim.sources?.length >= 2))) warnings.push('部分说法仅单一来源，尚未达到可核实标准');
    } else if (originKind === 'report') {
      if (!this.opportunities?.getResearchReport) throw httpError(503, '研究报告服务不可用');
      const report = this.opportunities.getResearchReport(originId);
      if (!report) throw httpError(404, '研究报告不存在');
      if (!Number(report.valid)) throw httpError(409, '研究报告已失效或被替代，仅可留作审计', { code: 'REPORT_SUPERSEDED' });
      const meta = this.opportunities.reportImportPreview(originId);
      if (input.originRev !== undefined && input.originRev !== null && String(input.originRev) !== String(report.version)) throw httpError(409, '研究报告版本已变化，请预览后确认', { code: 'SOURCE_CHANGED', current: { version: report.version } });
      const content = report.content || {};
      const findings = Array.isArray(content.findings) ? content.findings : [];
      const indexes = Array.isArray(input.findingIndexes) && input.findingIndexes.length ? uniq(input.findingIndexes.map(Number)).filter((index) => Number.isInteger(index) && index >= 0 && index < findings.length) : findings.map((_, index) => index);
      const selected = indexes.map((index) => ({ index, ...findings[index] }));
      if (!selected.length) throw httpError(422, '报告没有可收藏的有效结论');
      const quote = anchor(input.quote, JSON.stringify(indexes));
      title = `研究报告：${String(report.question || '').slice(0, 180)}`;
      excerpt = String(quote || selected.map((finding) => finding.statement).join('；') || content.summary || '').slice(0, 2000);
      originRev = String(report.version);
      const needsReview = Boolean(meta.stale || !meta.canImport);
      snapshot = { sourceType: 'report', reportId: report.id, version: report.version, question: report.question, factRev: report.fact_rev, evidenceIds: (report.evidenceManifest || []).map((item) => item.evidenceId), findings: selected, summary: content.summary || '', counterEvidence: content.counterEvidence || [], unknowns: content.unknowns || [], evidenceGaps: content.evidenceGaps || [], supplementalSources: content.supplementalSources || [], researchMode: content.researchMode || 'quick', claimsSnapshot: content.claimsSnapshot || [], needsReview, stale: Boolean(meta.stale), capturedAt: new Date().toISOString() };
      evidenceLevel = needsReview ? 'report_stale' : 'report'; kind = 'report';
      if (meta.stale) risks.push('事实版本已更新，旧报告只能作为历史资料，不能当作当前核实事实交付');
      if (!meta.canImport) risks.push('报告部分证据已移除或内容变化，只能作为待复核资料保存');
      if (content.researchMode === 'deep') warnings.push('深度研究中的联网补充线索为未核验线索，不构成本次冻结证据');
    } else if (originKind === 'inbox') {
      const row = this.get('SELECT * FROM collection_inbox WHERE id=?', Number(originId));
      if (!row) throw httpError(404, '收件箱条目不存在');
      if (input.originRev !== undefined && input.originRev !== null && String(input.originRev) !== String(row.revision)) throw httpError(409, '收件箱条目已有新修订，请预览后确认', { code: 'SOURCE_CHANGED', current: { revision: row.revision } });
      const payload = parseJson(row.payload, {});
      const quote = anchor(input.quote, payload.summary || payload.content || row.digest || String(row.id));
      title = String(payload.title || payload.name || `收件箱条目 ${row.id}`).slice(0, 200);
      const fullText = String(payload.summary || payload.content || payload.description || '').slice(0, 2000);
      if (quote && fullText && !fullText.includes(quote)) throw httpError(422, '所选摘录不在该收件箱版本中');
      excerpt = String(quote || fullText).slice(0, 2000);
      originRev = String(row.revision);
      snapshot = { sourceType: 'inbox', inboxId: row.id, revision: row.revision, identity: row.identity, digest: row.digest, url: payload.url || payload.link || null, payload: { title, summary: fullText, publishedAt: payload.publishedAt || payload.published_at || null, sourceName: payload.sourceName || payload.source_name || '' }, evidenceLevel: 'inbox_item', capturedAt: new Date().toISOString() };
      evidenceLevel = 'inbox_item'; kind = 'hotspot';
    } else if (originKind === 'hotspot') {
      const row = input.batchId ? this.get('SELECT * FROM hotspots WHERE id=? AND batch_id=?', Number(originId), String(input.batchId)) : this.get('SELECT * FROM hotspots WHERE id=?', Number(originId));
      if (!row) throw httpError(404, '批次热点不存在');
      const raw = parseJson(row.raw_json, {});
      const rawHash = sha(JSON.stringify(raw)).slice(0, 16);
      if (input.originRev !== undefined && input.originRev !== null && String(input.originRev) !== rawHash) throw httpError(409, '热点内容已变化，请预览后确认', { code: 'SOURCE_CHANGED', current: { originRev: rawHash } });
      const quote = anchor(input.quote, row.url || row.title);
      title = String(row.title || `热点 ${row.id}`).slice(0, 200);
      excerpt = String(quote || raw.summary || raw.content || raw.description || '').slice(0, 2000);
      originRev = rawHash;
      snapshot = { sourceType: 'hotspot', hotspotId: row.id, batchId: row.batch_id, source: row.source, externalId: row.external_id || null, url: row.url || null, publishedAt: row.published_at || null, rawHash, evidenceLevel: 'batch_hotspot', capturedAt: new Date().toISOString() };
      evidenceLevel = 'batch_hotspot'; kind = 'hotspot';
    } else {
      throw httpError(422, `不支持的来源类型：${originKind}`);
    }
    const originKey = `${originKind}:${originId}:${originRev}:${anchorHash}`;
    const contentHash = sha({ originKey, title, excerpt });
    const previewHash = sha({ originKey, contentHash, evidenceLevel });
    const existing = this.get('SELECT * FROM library_origins WHERE account_id=? AND origin_kind=? AND origin_id=? AND origin_rev=? AND anchor_hash=? ORDER BY id LIMIT 1', ACCOUNT_ID, originKind, originId, originRev, anchorHash);
    return { originKind, originId, originRev, anchorHash, originKey, previewHash, contentHash, kind, title, excerpt, evidenceLevel, snapshot, risks, warnings, existingMaterialId: existing?.material_id || null, existingRev: existing?.rev || null };
  }

  capture(input = {}) {
    const requestId = String(input.requestId || '').trim();
    if (!requestId) throw httpError(422, '缺少 requestId');
    const { requestId: _omit, previewHash, ...params } = input;
    return this.operation(`capture:${requestId}`, 'capture', params, () => {
      const preview = this.capturePreview(params);
      if (!previewHash || previewHash !== preview.previewHash) throw httpError(409, '来源版本或选区已变化，请重新预览并确认', { code: 'CAPTURE_PREVIEW_CONFLICT', preview });
      if (preview.existingMaterialId) return { material: this.getItem(preview.existingMaterialId), reused: true, preview };
      return this.tx(() => {
        const now = nowMs();
        const info = this.run('INSERT INTO library_materials(account_id,kind,current_rev,favorite,row_version,created_at,updated_at) VALUES(?,?,1,0,1,?,?)', ACCOUNT_ID, preview.kind, now, now);
        const materialId = Number(info.lastInsertRowid);
        this.run('INSERT INTO library_revisions(material_id,rev,title,excerpt,content_hash,snapshot_json,evidence_level,created_at) VALUES(?,?,?,?,?,?,?,?)', materialId, 1, preview.title, preview.excerpt, preview.contentHash, JSON.stringify({ ...preview.snapshot, risks: preview.risks, warnings: preview.warnings }), preview.evidenceLevel, now);
        this.run('INSERT INTO library_origins(account_id,origin_kind,origin_id,origin_rev,anchor_hash,material_id,rev,role,created_at) VALUES(?,?,?,?,?,?,?,?,?)', ACCOUNT_ID, preview.originKind, preview.originId, preview.originRev, preview.anchorHash, materialId, 1, 'source', now);
        this.attachTags(materialId, input.tags);
        if (input.rights) this.insertRights(materialId, 1, input.rights);
        const material = this.getItem(materialId);
        return { material, reused: false, preview };
      });
    });
  }

  // ---------- images / controlled assets ----------
  uploadAsset(input = {}) {
    const requestId = String(input.requestId || '').trim();
    return this.operation(requestId ? `asset:${requestId}` : '', 'uploadAsset', { ...input, requestId: undefined }, () => {
      const raw = String(input.base64 || '').replace(/^data:[^;]+;base64,/, '');
      if (!raw) throw httpError(422, '缺少图片内容');
      let buffer;
      try { buffer = Buffer.from(raw, 'base64'); } catch { throw httpError(422, '图片编码无效'); }
      if (buffer.length > 20 * 1024 * 1024) throw httpError(413, '图片超过 20 MiB 上限');
      let mime = '', ext = '', width = null, height = null;
      if (buffer.length >= 24 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
        mime = 'image/png'; ext = 'png'; width = buffer.readUInt32BE(16); height = buffer.readUInt32BE(20);
      } else if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        mime = 'image/jpeg'; ext = 'jpg';
        let offset = 2;
        while (offset + 9 < buffer.length) {
          if (buffer[offset] !== 0xff) break;
          const marker = buffer[offset + 1]; if (marker >= 0xc0 && marker <= 0xc3) { height = buffer.readUInt16BE(offset + 5); width = buffer.readUInt16BE(offset + 7); break; }
          const length = buffer.readUInt16BE(offset + 2); if (length < 2) break; offset += 2 + length;
        }
      } else if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
        mime = 'image/webp'; ext = 'webp';
      } else throw httpError(422, '仅支持真实 JPEG / PNG / WebP 图片，拒绝伪装文件与 SVG');
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width > 8000 || height > 8000 || width * height > 40_000_000) {
        if (mime === 'image/webp') { width = null; height = null; } else throw httpError(422, '图片尺寸无效或超过 4000 万像素上限');
      }
      const digest = crypto.createHash('sha256').update(buffer).digest('hex');
      const existing = this.get('SELECT * FROM library_blobs WHERE account_id=? AND digest=? AND size=?', ACCOUNT_ID, digest, buffer.length);
      let blob = existing;
      if (!blob) {
        const blobId = `blob_${digest.slice(0, 20)}`;
        const storageKey = `${ACCOUNT_ID}/${digest.slice(0, 2)}/${digest}.${ext}`;
        const absolute = path.join(this.assetRoot, storageKey);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        const temp = `${absolute}.${crypto.randomUUID()}.tmp`;
        fs.writeFileSync(temp, buffer, { mode: 0o600 });
        try { fs.renameSync(temp, absolute); } catch (error) { try { fs.unlinkSync(temp); } catch {} throw error; }
        try {
          this.run('INSERT INTO library_blobs(id,account_id,digest,size,mime,width,height,storage_key,state,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)', blobId, ACCOUNT_ID, digest, buffer.length, mime, width, height, storageKey, 'ready', nowMs());
        } catch (error) { try { fs.unlinkSync(absolute); } catch {} throw error; }
        blob = this.get('SELECT * FROM library_blobs WHERE id=?', blobId);
      } else if (blob.state !== 'ready') {
        const absolute = path.join(this.assetRoot, blob.storage_key);
        fs.mkdirSync(path.dirname(absolute), { recursive: true }); fs.writeFileSync(absolute, buffer, { mode: 0o600 });
        this.run("UPDATE library_blobs SET state='ready' WHERE id=?", blob.id); blob.state = 'ready';
      }
      const title = String(input.title || input.fileName || '图片素材').slice(0, 200);
      const caption = String(input.caption || '').slice(0, 500);
      const now = nowMs();
      return this.tx(() => {
        const info = this.run('INSERT INTO library_materials(account_id,kind,current_rev,favorite,row_version,created_at,updated_at) VALUES(?,?,1,0,1,?,?)', ACCOUNT_ID, 'image', now, now);
        const materialId = Number(info.lastInsertRowid);
        const snapshot = { sourceType: 'local_image', originalFileName: String(input.fileName || '').slice(0, 200), caption, digest, mime, width, height, size: buffer.length, capturedAt: new Date(now).toISOString() };
        this.run('INSERT INTO library_revisions(material_id,rev,title,excerpt,content_hash,snapshot_json,evidence_level,blob_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)', materialId, 1, title, caption, digest, JSON.stringify(snapshot), 'local_asset', blob.id, now);
        this.run("INSERT INTO library_origins(account_id,origin_kind,origin_id,origin_rev,anchor_hash,material_id,rev,role,created_at) VALUES(?,?,?,?,?,?,?,?,?)", ACCOUNT_ID, 'blob', blob.id, '1', digest.slice(0, 16), materialId, 1, 'source', now);
        this.attachTags(materialId, input.tags);
        this.insertRights(materialId, 1, input.rights || { status: 'unknown', note: '上传时未声明授权范围' });
        return { blob: { id: blob.id, digest: blob.digest, size: blob.size, mime: blob.mime, width: blob.width, height: blob.height }, material: this.getItem(materialId) };
      });
    });
  }

  assetFile(blobId) {
    const blob = this.get('SELECT * FROM library_blobs WHERE id=? AND account_id=?', String(blobId), ACCOUNT_ID);
    if (!blob) throw httpError(404, '文件资产不存在');
    if (blob.state !== 'ready') throw httpError(404, '文件资产不可用', { code: 'BLOB_NOT_READY' });
    const base = path.resolve(this.assetRoot);
    const absolute = path.resolve(base, blob.storage_key);
    if (!absolute.startsWith(base + path.sep) || !fs.existsSync(absolute)) {
      this.run("UPDATE library_blobs SET state='missing' WHERE id=?", blob.id);
      throw httpError(404, '原文件缺失或路径无效', { code: 'BLOB_MISSING' });
    }
    return { absolute, mime: blob.mime, size: blob.size, digest: blob.digest, blobId: blob.id };
  }

  // ---------- sets ----------
  setMemberInputs(items = []) {
    return items.map((item, index) => ({
      materialId: Number(item.materialId ?? item.material_id), revision: item.revision === undefined ? null : Number(item.revision), role: String(item.role || 'background'),
      note: String(item.note || ''), caption: String(item.caption || ''), position: index,
    }));
  }
  validateSetMembers(items) {
    for (const item of items) {
      if (!Number.isFinite(item.materialId)) throw httpError(422, '素材集成员缺少 materialId');
      if (!ROLES.has(item.role)) throw httpError(422, `不支持的素材角色：${item.role}`);
      const material = this.get('SELECT * FROM library_materials WHERE id=? AND account_id=?', item.materialId, ACCOUNT_ID);
      if (!material) throw httpError(404, `素材 ${item.materialId} 不存在`);
      const rev = item.revision === null ? material.current_rev : item.revision;
      if (!this.get('SELECT 1 FROM library_revisions WHERE material_id=? AND rev=?', item.materialId, rev)) throw httpError(404, `素材 ${item.materialId} 版本 ${rev} 不存在`);
      item.revision = rev;
    }
    const seen = new Set();
    for (const item of items) { const key = `${item.materialId}:${item.revision}:${item.role}`; if (seen.has(key)) throw httpError(422, '同一素材版本与角色不能重复加入素材集'); seen.add(key); }
  }
  getSet(id) {
    const set = this.get('SELECT * FROM library_sets WHERE id=? AND account_id=?', Number(id), ACCOUNT_ID);
    if (!set) throw httpError(404, '素材集不存在');
    const members = this.all(
      `SELECT m.id AS member_id,m.position,m.material_id,m.revision,m.role,m.note,m.caption,mat.kind,mat.current_rev,r.title,r.excerpt,r.content_hash,r.evidence_level,r.blob_id
       FROM library_set_members m JOIN library_materials mat ON mat.id=m.material_id JOIN library_revisions r ON r.material_id=m.material_id AND r.rev=m.revision
       WHERE m.set_id=? AND m.set_rev=? ORDER BY m.position`, Number(id), set.current_rev,
    ).map((row) => ({ ...row, memberId: row.member_id, materialId: row.material_id, revision: row.revision, currentRev: row.current_rev, staleRevision: row.revision !== row.current_rev }));
    return { id: set.id, title: set.title, description: set.description, currentRev: set.current_rev, rowVersion: set.row_version, createdAt: set.created_at, updatedAt: set.updated_at, members, memberCount: members.length };
  }
  listSets() {
    return { items: this.all('SELECT s.*, (SELECT count(*) FROM library_set_members m WHERE m.set_id=s.id AND m.set_rev=s.current_rev) AS member_count FROM library_sets s WHERE s.account_id=? ORDER BY s.updated_at DESC,s.id DESC', ACCOUNT_ID).map((set) => ({ id: set.id, title: set.title, description: set.description, currentRev: set.current_rev, rowVersion: set.row_version, memberCount: set.member_count, updatedAt: set.updated_at })) };
  }
  createSet(input = {}) {
    const title = String(input.title || '').trim().slice(0, 200);
    if (!title) throw httpError(422, '素材集标题不能为空');
    const items = this.setMemberInputs(input.items || []);
    return this.operation(input.requestId ? `set:${input.requestId}` : '', 'createSet', { ...input, requestId: undefined }, () => {
      this.validateSetMembers(items);
      return this.tx(() => {
        const now = nowMs();
        const info = this.run('INSERT INTO library_sets(account_id,title,description,current_rev,row_version,created_at,updated_at) VALUES(?,?,?,1,1,?,?)', ACCOUNT_ID, title, String(input.description || ''), now, now);
        const setId = Number(info.lastInsertRowid);
        this.run('INSERT INTO library_set_revisions(set_id,rev,title,description,created_at) VALUES(?,?,?,?,?)', setId, 1, title, String(input.description || ''), now);
        for (const item of items) this.run('INSERT INTO library_set_members(set_id,set_rev,position,material_id,revision,role,note,caption) VALUES(?,?,?,?,?,?,?,?)', setId, 1, item.position, item.materialId, item.revision, item.role, item.note, item.caption);
        return this.getSet(setId);
      });
    });
  }
  updateSet(id, input = {}) {
    const set = this.get('SELECT * FROM library_sets WHERE id=? AND account_id=?', Number(id), ACCOUNT_ID);
    if (!set) throw httpError(404, '素材集不存在');
    const expected = Number(input.expectedRev ?? input.setRev);
    if (!Number.isFinite(expected) || expected !== Number(set.current_rev)) throw httpError(409, '素材集已有新版本，请查看差异后重试', { code: 'SET_REV_CONFLICT', currentRev: set.current_rev, latest: this.getSet(Number(id)) });
    const items = this.setMemberInputs(input.items ?? this.getSet(Number(id)).members);
    this.validateSetMembers(items);
    const title = String(input.title ?? set.title).trim().slice(0, 200);
    if (!title) throw httpError(422, '素材集标题不能为空');
    return this.tx(() => {
      const now = nowMs(); const nextRev = Number(set.current_rev) + 1;
      this.run('INSERT INTO library_set_revisions(set_id,rev,title,description,created_at) VALUES(?,?,?,?,?)', Number(id), nextRev, title, String(input.description ?? set.description), now);
      for (const item of items) this.run('INSERT INTO library_set_members(set_id,set_rev,position,material_id,revision,role,note,caption) VALUES(?,?,?,?,?,?,?,?)', Number(id), nextRev, item.position, item.materialId, item.revision, item.role, item.note, item.caption);
      this.run('UPDATE library_sets SET title=?,description=?,current_rev=?,row_version=row_version+1,updated_at=? WHERE id=? AND account_id=?', title, String(input.description ?? set.description), nextRev, now, Number(id), ACCOUNT_ID);
      return this.getSet(Number(id));
    });
  }

  // ---------- selections / manifests ----------
  selectionInputs(input = {}) {
    let base = [];
    if (Array.isArray(input.items) && input.items.length) base = input.items;
    if (input.setId) {
      const set = this.getSet(input.setId);
      if (input.setRev !== undefined && Number(input.setRev) !== Number(set.currentRev)) throw httpError(409, '素材集版本已变化，请刷新后重新选择', { code: 'SET_REV_CONFLICT', currentRev: set.currentRev });
      if (!base.length) base = set.members.map((member) => ({ materialId: member.materialId, revision: member.revision, role: member.role, note: member.note, caption: member.caption }));
    }
    if (!Array.isArray(base) || !base.length) throw httpError(422, '请选择至少一项素材');
    const excluded = new Set((Array.isArray(input.excludeMaterialIds) ? input.excludeMaterialIds : []).map(Number));
    return this.setMemberInputs(base.filter((item) => !excluded.has(Number(item.materialId ?? item.material_id)))).map((item) => ({ ...item, usage: String(base.find((raw) => Number(raw.materialId ?? raw.material_id) === item.materialId)?.usage || 'selected') }));
  }
  targetRevision(kind, row) {
    if (kind === 'article') return sha(JSON.stringify({ type: 'article', id: row.id, title: row.title || '', contentHash: sha(row.content || ''), status: row.status || '', updatedAt: row.updated_at || '', bindings: parseJson(row.library_bindings_json, []) })).slice(0, 20);
    if (kind === 'short_post') return sha(JSON.stringify({ type: 'short_post', id: row.id, currentRev: row.current_rev, contentHash: row.content_hash || '', updatedAt: row.updated_at || '', bindings: parseJson(row.library_bindings_json, []) })).slice(0, 20);
    return sha(JSON.stringify({ type: 'social_cards', id: row.candidate_row_id, updatedAt: row.updated_at || '', planHash: sha(row.card_plan_json || '[]'), bindings: parseJson(row.library_bindings_json, []) })).slice(0, 20);
  }
  targetView(kind, row) {
    if (kind === 'article') return { kind: 'article', id: String(row.id), title: row.title || '', revision: this.targetRevision('article', row), updatedAt: row.updated_at, kindLabel: '文章草稿', batchId: row.batch_id, candidateRowId: row.candidate_row_id };
    if (kind === 'short_post') {
      const firstLine = String(row.body || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || row.label || '空白短帖';
      return { kind: 'short_post', id: String(row.id), title: row.label || firstLine.slice(0, 48), revision: this.targetRevision('short_post', row), updatedAt: row.updated_at, kindLabel: `短帖 · ${SHORT_POST_CHANNELS[row.channel] || row.channel}`, channel: row.channel, projectId: row.project_id, currentRev: row.current_rev };
    }
    return { kind: 'social_cards', id: String(row.candidate_row_id), title: row.candidate_title || row.code || `图文 ${row.candidate_row_id}`, revision: this.targetRevision('social_cards', row), updatedAt: row.updated_at, kindLabel: '图文故事板', batchId: row.batch_id, candidateId: row.code || '' };
  }
  listTargets() {
    const articles = this.all("SELECT * FROM documents WHERE kind IN ('draft','daily-draft') ORDER BY updated_at DESC,id DESC LIMIT 50").map((row) => this.targetView('article', row));
    const socials = this.all("SELECT s.*,c.candidate_id AS code,c.hotspot_titles AS candidate_title,c.batch_id FROM card_editorial_sessions s JOIN candidates c ON c.id=s.candidate_row_id ORDER BY s.updated_at DESC,s.candidate_row_id DESC LIMIT 50").map((row) => this.targetView('social_cards', row));
    const shortPosts = this.all("SELECT v.*,p.label,p.archived_at,r.body,r.topics_json,r.images_json,r.source_ids_json,r.content_hash FROM short_post_variants v JOIN short_post_projects p ON p.id=v.project_id JOIN short_post_revisions r ON r.variant_id=v.id AND r.rev=v.current_rev WHERE p.account_id=? AND p.archived_at IS NULL ORDER BY v.updated_at DESC,v.id DESC LIMIT 100", ACCOUNT_ID).map((row) => this.targetView('short_post', row));
    return { items: [...articles, ...socials, ...shortPosts], note: '仅已存在的文章草稿、图文故事板或短帖渠道稿可绑定；提交时必须携带这里返回的当前 revision。' };
  }
  getTargetContent(kind, id) {
    let row = null;
    if (kind === 'article') {
      row = this.store.getDocumentById ? this.store.getDocumentById(Number(id)) : this.get('SELECT * FROM documents WHERE id=?', Number(id));
      if (!row) throw httpError(404, '目标文章草稿不存在', { code: 'TARGET_NOT_FOUND' });
    } else if (kind === 'short_post') {
      row = this.get('SELECT v.*,p.label,p.archived_at,r.body,r.topics_json,r.images_json,r.source_ids_json,r.content_hash FROM short_post_variants v JOIN short_post_projects p ON p.id=v.project_id JOIN short_post_revisions r ON r.variant_id=v.id AND r.rev=v.current_rev WHERE v.id=? AND p.account_id=?', String(id), ACCOUNT_ID);
      if (!row) throw httpError(404, '目标短帖渠道稿不存在', { code: 'TARGET_NOT_FOUND' });
    } else if (kind === 'social_cards') {
      row = this.get('SELECT s.*,c.candidate_id AS code,c.hotspot_titles AS candidate_title,c.batch_id FROM card_editorial_sessions s JOIN candidates c ON c.id=s.candidate_row_id WHERE s.candidate_row_id=?', Number(id));
      if (!row) throw httpError(404, '目标图文故事板不存在', { code: 'TARGET_NOT_FOUND' });
    } else throw httpError(422, '不支持的目标类型');
    const target = this.targetView(kind, row);
    const manifests = this.all('SELECT id,target_revision,status,snapshot_json,created_at,updated_at FROM library_manifests WHERE account_id=? AND target_kind=? AND target_id=? ORDER BY created_at DESC,id DESC', ACCOUNT_ID, kind, target.id).map((manifest) => ({ id: manifest.id, status: manifest.status, targetRevision: manifest.target_revision, boundTargetRevision: parseJson(manifest.snapshot_json, {}).bound?.revision || null, createdAt: manifest.created_at }));
    if (kind === 'short_post') return { target, libraryBindings: parseJson(row.library_bindings_json, []), manifests };
    if (kind === 'article') {
      const content = String(row.content || '');
      const blocks = extractLibraryReferenceBlocks(content);
      return { target, content, boundBlocks: blocks, libraryBindings: parseJson(row.library_bindings_json, []), manifests };
    }
    return { target, libraryBindings: parseJson(row.library_bindings_json, []), manifests };
  }
  resolveTarget(target = {}) {
    const kind = String(target.kind || '');
    if (!kind) throw httpError(422, '缺少目标类型');
    if (!TARGET_KINDS.has(kind)) throw httpError(422, `不支持的目标类型：${kind}`);
    const id = String(target.id ?? '').trim();
    if (!id) throw httpError(422, '缺少目标 ID');
    let row = null;
    if (kind === 'article') {
      row = this.store.getDocumentById ? this.store.getDocumentById(Number(id)) : this.get('SELECT * FROM documents WHERE id=?', Number(id));
      if (!row) throw httpError(404, '目标文章草稿不存在', { code: 'TARGET_NOT_FOUND' });
      if (!['draft', 'daily-draft'].includes(row.kind)) throw httpError(409, '只能向文章草稿绑定素材，不能直接改写终稿', { code: 'TARGET_NOT_DRAFT' });
    } else if (kind === 'short_post') {
      row = this.get('SELECT v.*,p.label,p.archived_at,r.body,r.topics_json,r.images_json,r.source_ids_json,r.content_hash FROM short_post_variants v JOIN short_post_projects p ON p.id=v.project_id JOIN short_post_revisions r ON r.variant_id=v.id AND r.rev=v.current_rev WHERE v.id=? AND p.account_id=?', String(id), ACCOUNT_ID);
      if (!row) throw httpError(404, '目标短帖渠道稿不存在', { code: 'TARGET_NOT_FOUND' });
    } else {
      row = this.get('SELECT s.*,c.candidate_id AS code,c.hotspot_titles AS candidate_title,c.batch_id FROM card_editorial_sessions s JOIN candidates c ON c.id=s.candidate_row_id WHERE s.candidate_row_id=?', Number(id));
      if (!row) throw httpError(404, '目标图文故事板不存在', { code: 'TARGET_NOT_FOUND' });
    }
    const current = this.targetView(kind, row);
    if (!String(target.revision || '').trim()) throw httpError(422, '缺少目标修订号 revision；请先调用 /api/library/targets 获取当前作品修订', { code: 'MISSING_TARGET_REVISION', target: current });
    if (String(target.revision) !== current.revision) throw httpError(409, '目标作品在预览后已变化，请刷新后重新选择', { code: 'TARGET_REVISION_CONFLICT', target: current, current });
    return { ...current, row };
  }
  renderBindingBlock(manifestId, items) {
    const lines = items.map((item) => `- [${item.role}] ${item.title}${item.caption ? `（图注：${item.caption}）` : ''}\n  > ${String(item.excerpt || '').replace(/\r?\n/g, '\n  > ').slice(0, 600)}\n  来源：素材中心 #${item.materialId} rev ${item.revision}${item.blobId ? ` · blob ${item.blobId}` : ''}${item.role === 'illustration' ? ' · 可交付图片' : ''}`);
    return `<!-- library-manifest:${manifestId} -->\n\n### 素材引用\n\n${lines.join('\n')}\n`;
  }
  bindTarget(manifestId, preview) {
    if (preview.target.kind === 'article') {
      const resolved = this.resolveTarget(preview.target);
      const doc = resolved.row;
      // 与图文故事板采用一致设计：文章绑定只写 documents.library_bindings_json，不改正文、不新增正文修订、不影响审核/排版哈希。
      const bindings = parseJson(doc.library_bindings_json, []);
      const nowIso = new Date().toISOString();
      if (!bindings.some((item) => item.manifestId === manifestId)) {
        bindings.push({ manifestId, targetKind: 'article', items: preview.items.map((item) => ({ materialId: item.materialId, revision: item.revision, role: item.role, caption: item.caption || '', blobId: item.blobId || null })), boundAt: nowIso });
        this.run('UPDATE documents SET library_bindings_json=?,updated_at=? WHERE id=?', JSON.stringify(bindings), nowIso, doc.id);
      }
      const saved = this.store.getDocumentById(doc.id);
      if (!saved || !parseJson(saved.library_bindings_json, []).some((item) => item.manifestId === manifestId)) throw httpError(500, '目标文章写入后未确认绑定记录');
      return { revision: this.targetRevision('article', saved), boundAt: nowIso, marker: `library_bindings:${manifestId}`, documentId: saved.id };
    }
    if (preview.target.kind === 'short_post') {
      const resolved = this.resolveTarget(preview.target);
      const variant = resolved.row;
      const bindings = parseJson(variant.library_bindings_json, []);
      const nowIso = new Date().toISOString();
      if (!bindings.some((item) => item.manifestId === manifestId)) {
        // 素材交付进入短帖：同一事务内创建新修订，写入图片、来源、清单引用并更新当前修订。
        const existingRevision = this.get('SELECT * FROM short_post_revisions WHERE variant_id=? AND rev=?', variant.id, variant.current_rev);
        const oldImages = parseJson(existingRevision.images_json, []);
        const byKey = new Map(oldImages.map((image) => [`${image.materialId}:${image.revision}`, image]));
        let order = oldImages.length;
        for (const item of preview.items) {
          if (item.kind !== 'image' || item.role === 'reference_image') continue;
          const key = `${item.materialId}:${item.revision}`;
          if (byKey.has(key)) { const currentImage = byKey.get(key); if (item.caption) currentImage.caption = item.caption; continue; }
          byKey.set(key, { materialId: item.materialId, revision: item.revision, blobId: item.blobId || null, caption: item.caption || '', alt: item.note || '', order: order++ });
        }
        const images = [...byKey.values()].map((image, index) => ({ ...image, order: index }));
        const oldSourceIds = parseJson(existingRevision.source_ids_json, []);
        const sourceIds = [...oldSourceIds];
        for (const item of preview.items) {
          if (item.kind === 'image' && item.role !== 'reference_image') continue;
          const anchorHash = sha(`${item.materialId}:${item.revision}`).slice(0, 16);
          let source = this.get("SELECT * FROM short_post_sources WHERE project_id=? AND origin_kind='material' AND origin_id=? AND origin_rev=? AND anchor_hash=?", variant.project_id, String(item.materialId), String(item.revision), anchorHash);
          if (!source) {
            const sourceId = `sps_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
            const rights = { ...item.rights }; delete rights.deliverable;
            const snapshot = buildMaterialSourceSnapshot({ library: this, materialId: item.materialId, revision: item.revision, rights });
            this.run('INSERT INTO short_post_sources(id,project_id,account_id,origin_kind,origin_id,origin_rev,anchor_hash,snapshot_json,evidence_level,captured_at) VALUES(?,?,?,?,?,?,?,?,?,?)', sourceId, variant.project_id, 'default', 'material', String(item.materialId), String(item.revision), anchorHash, JSON.stringify(snapshot), item.evidenceLevel || 'material', nowMs());
            sourceIds.push(sourceId);
          } else if (!sourceIds.includes(source.id)) sourceIds.push(source.id);
        }
        const oldManifestIds = parseJson(existingRevision.manifest_ids_json, []);
        const manifestIds = [...new Set([...oldManifestIds, manifestId])];
        const topics = parseJson(existingRevision.topics_json, []);
        const body = existingRevision.body;
        const contentHash = sha(JSON.stringify({ body, topics, images, sourceIds }));
        const nextRev = Number(variant.current_rev) + 1;
        this.run('INSERT INTO short_post_revisions(variant_id,rev,body,topics_json,images_json,source_ids_json,manifest_ids_json,content_hash,base_variant_id,base_rev,edit_kind,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', variant.id, nextRev, body, JSON.stringify(topics), JSON.stringify(images), JSON.stringify(sourceIds), JSON.stringify(manifestIds), contentHash, variant.id, variant.current_rev, 'library_binding', nowMs());
        bindings.push({ manifestId, targetKind: 'short_post', channel: variant.channel, revision: nextRev, items: preview.items.map((item) => ({ materialId: item.materialId, revision: item.revision, role: item.role, caption: item.caption || '', blobId: item.blobId || null })), boundAt: nowIso });
        this.run('UPDATE short_post_variants SET current_rev=?,library_bindings_json=?,updated_at=? WHERE id=?', nextRev, JSON.stringify(bindings), nowIso, variant.id);
        this.run('UPDATE short_post_projects SET updated_at=? WHERE id=?', nowIso, variant.project_id);
      }
      const updated = this.get('SELECT v.*,p.label,r.body,r.topics_json,r.images_json,r.source_ids_json,r.content_hash FROM short_post_variants v JOIN short_post_projects p ON p.id=v.project_id JOIN short_post_revisions r ON r.variant_id=v.id AND r.rev=v.current_rev WHERE v.id=?', variant.id);
      if (!updated || !parseJson(updated.library_bindings_json, []).some((item) => item.manifestId === manifestId)) throw httpError(500, '目标短帖写入后未确认绑定记录');
      return { revision: this.targetRevision('short_post', updated), boundAt: nowIso, marker: `library_bindings:${manifestId}`, targetId: updated.id, shortPostRev: updated.current_rev };
    }
    const resolved = this.resolveTarget(preview.target);
    const row = resolved.row;
    const bindings = parseJson(row.library_bindings_json, []);
    if (!bindings.some((item) => item.manifestId === manifestId)) {
      bindings.push({ manifestId, targetKind: 'social_cards', items: preview.items.map((item) => ({ materialId: item.materialId, revision: item.revision, role: item.role, caption: item.caption || '', blobId: item.blobId || null })), boundAt: new Date().toISOString() });
      const updatedAt = new Date().toISOString();
      this.run('UPDATE card_editorial_sessions SET library_bindings_json=?,updated_at=? WHERE candidate_row_id=?', JSON.stringify(bindings), updatedAt, Number(preview.target.id));
    }
    const updated = this.get('SELECT s.*,c.candidate_id AS code,c.hotspot_titles AS candidate_title,c.batch_id FROM card_editorial_sessions s JOIN candidates c ON c.id=s.candidate_row_id WHERE s.candidate_row_id=?', Number(preview.target.id));
    if (!parseJson(updated?.library_bindings_json, []).some((item) => item.manifestId === manifestId)) throw httpError(500, '目标图文故事板写入后未确认绑定记录');
    return { revision: this.targetRevision('social_cards', updated), boundAt: new Date().toISOString(), marker: `library_bindings:${manifestId}`, targetId: String(updated.candidate_row_id) };
  }

  previewSelection(input = {}) {
    const targetInfo = this.resolveTarget(input.target || {});
    const target = { kind: targetInfo.kind, id: targetInfo.id, revision: targetInfo.revision };
    let set = null;
    if (input.setId) set = this.get('SELECT * FROM library_sets WHERE id=? AND account_id=?', Number(input.setId), ACCOUNT_ID);
    const items = this.selectionInputs(input);
    this.validateSetMembers(items);
    const blockers = [], warnings = [], resolved = [];
    for (const item of items) {
      const material = this.getItem(item.materialId, { rev: item.revision });
      const rights = material.currentRights;
      const snapshot = material.revision.snapshot || {};
      const delivery = item.role === 'illustration' || item.role === 'reference_image' || (material.kind === 'image') || item.usage === 'deliver';
      const requiresRights = this.requiresRightsCheck(material.kind, item.role);
      let sourceNeedsReview = Boolean(snapshot.needsReview);
      if (!sourceNeedsReview && snapshot.sourceType === 'report' && snapshot.reportId && this.opportunities?.reportImportPreview) {
        try { const meta = this.opportunities.reportImportPreview(snapshot.reportId); if (meta.stale || !meta.canImport) sourceNeedsReview = true; } catch { sourceNeedsReview = true; }
      }
      if (!sourceNeedsReview && snapshot.sourceType === 'event' && snapshot.eventId && this.trackedEvents?.eventDetail) {
        const currentEvent = this.trackedEvents.eventDetail(snapshot.eventId);
        if (!currentEvent || Number(currentEvent.factRev) !== Number(snapshot.factRev)) sourceNeedsReview = true;
      }
      if (requiresRights && !this.rightsDeliverable(rights)) {
        blockers.push({ materialId: item.materialId, revision: item.revision, code: 'RIGHTS_UNAVAILABLE', message: `图片权利为 ${rights.status}${rights.valid_until && Number(rights.valid_until) <= nowMs() ? '（已过期）' : ''}，不能作为可交付图片使用` });
      }
      if (requiresRights && (material.kind === 'image' || material.revision.blobId)) {
        const blob = this.blobUsable(material.revision.blobId);
        if (!blob.usable) blockers.push({ materialId: item.materialId, revision: item.revision, code: 'BLOB_MISSING', message: '图片文件缺失、未就绪或关联丢失，不能交付' });
      }
      if (sourceNeedsReview && (item.role === 'evidence' || item.usage === 'deliver')) {
        blockers.push({ materialId: item.materialId, revision: item.revision, code: 'SOURCE_NEEDS_REVIEW', message: '该研究报告已过期或证据失效，只能作为历史/待复核资料，不能当作当前核实事实交付' });
      }
      if (snapshot.sourceType === 'report' && snapshot.researchMode === 'deep') warnings.push({ materialId: item.materialId, message: '报告含联网未核验线索，已单列，不作为冻结证据' });
      if (delivery && material.kind !== 'image') warnings.push({ materialId: item.materialId, message: `素材类型 ${material.kind} 将仅传递文本快照，不嵌入原文件` });
      resolved.push({
        materialId: item.materialId, memberId: item.memberId || null, revision: item.revision, role: item.role, position: item.position, note: item.note, caption: item.caption, usage: item.usage,
        title: material.revision.title, excerpt: material.revision.excerpt, kind: material.kind, contentHash: material.revision.contentHash, evidenceLevel: material.revision.evidenceLevel,
        blobId: material.revision.blobId || null, source: snapshot, sourceNeedsReview, rights: { ...rights, deliverable: this.rightsDeliverable(rights) },
      });
    }
    const previewHash = sha(JSON.stringify({
      target, setId: input.setId || null, setRev: set?.current_rev || null,
      items: resolved.map((item) => [item.materialId, item.revision, item.role, item.note, item.caption, item.usage, item.contentHash, item.blobId, item.sourceNeedsReview,
        item.rights.id || null, item.rights.status || 'unknown', item.rights.scope || '', item.rights.attribution || '', item.rights.evidence_ref || '', item.rights.valid_until || null, item.rights.note || '', item.rights.deliverable]),
    }));
    return { target, targetTitle: targetInfo.title, targetKindLabel: targetInfo.kindLabel, setId: input.setId || null, setRev: set?.current_rev || null, items: resolved, blockers, warnings, canConfirm: blockers.length === 0, previewHash };
  }
  createSelection(input = {}) {
    const requestId = String(input.requestId || '').trim();
    if (!requestId) throw httpError(422, '缺少 requestId');
    return this.operation(`selection:${requestId}`, 'createSelection', { ...input, requestId: undefined }, () => {
      const preview = this.previewSelection(input);
      if (input.previewHash !== preview.previewHash) throw httpError(409, '目标修订、成员版本、权利或来源有效性在预览后变化，请重新预览', { code: 'SELECTION_PREVIEW_CONFLICT', preview });
      if (!preview.canConfirm) throw httpError(409, '交付清单存在阻断项，请先调整选择或补充授权', { code: 'DELIVERY_BLOCKED', preview });
      const now = nowMs(); const manifestId = `manifest_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const previous = this.get('SELECT id FROM library_manifests WHERE account_id=? AND target_kind=? AND target_id=? ORDER BY created_at DESC,id DESC LIMIT 1', ACCOUNT_ID, preview.target.kind, preview.target.id);
      const baseSnapshot = { target: preview.target, targetTitle: preview.targetTitle, setId: preview.setId, setRev: preview.setRev, warnings: preview.warnings, createdAt: new Date(now).toISOString() };
      // 清单、明细、使用记录、目标写入与绑定状态在同一个 SQLite 事务中：任何一步失败整体回滚，不出现“文章已改但记录失败”。
      return this.tx(() => {
        this.run(
          'INSERT INTO library_manifests(id,account_id,request_id,target_kind,target_id,target_revision,set_id,set_rev,previous_manifest_id,status,snapshot_json,preview_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          manifestId, ACCOUNT_ID, requestId, preview.target.kind, preview.target.id, preview.target.revision, preview.setId, preview.setRev, previous?.id || null, 'pending', JSON.stringify(baseSnapshot), preview.previewHash, now, now,
        );
        preview.items.forEach((item, index) => {
          this.run('INSERT INTO library_manifest_items(manifest_id,position,member_id,material_id,revision,role,note,caption,usage,snapshot_json,rights_snapshot_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)', manifestId, index, item.memberId || null, item.materialId, item.revision, item.role, item.note, item.caption, item.usage, JSON.stringify({ title: item.title, excerpt: item.excerpt, contentHash: item.contentHash, evidenceLevel: item.evidenceLevel, kind: item.kind, blobId: item.blobId, source: item.source }), JSON.stringify(item.rights));
          this.run('INSERT INTO library_usages(account_id,manifest_id,material_id,revision,target_kind,target_id,location,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)', ACCOUNT_ID, manifestId, item.materialId, item.revision, preview.target.kind, preview.target.id, item.role, 'pending', now, now);
        });
        const bound = this.bindTarget(manifestId, preview);
        const doneAt = nowMs();
        this.run("UPDATE library_manifests SET status='bound',snapshot_json=?,updated_at=? WHERE id=?", JSON.stringify({ ...baseSnapshot, bound }), doneAt, manifestId);
        this.run("UPDATE library_usages SET status='adopted',updated_at=? WHERE manifest_id=?", doneAt, manifestId);
        return { manifest: this.getManifest(manifestId), reused: false, bound };
      });
    });
  }
  getManifest(id) {
    const manifest = this.get('SELECT * FROM library_manifests WHERE id=? AND account_id=?', String(id), ACCOUNT_ID);
    if (!manifest) throw httpError(404, '交付清单不存在');
    const items = this.all('SELECT * FROM library_manifest_items WHERE manifest_id=? ORDER BY position', manifest.id).map((item) => ({ ...item, materialId: item.material_id, snapshot: parseJson(item.snapshot_json, {}), rightsSnapshot: parseJson(item.rights_snapshot_json, {}) }));
    const snapshot = parseJson(manifest.snapshot_json, {});
    return { id: manifest.id, targetKind: manifest.target_kind, targetId: manifest.target_id, targetRevision: manifest.target_revision, boundTargetRevision: snapshot.bound?.revision || null, setId: manifest.set_id, setRev: manifest.set_rev, previousManifestId: manifest.previous_manifest_id, status: manifest.status, snapshot, previewHash: manifest.preview_hash, createdAt: manifest.created_at, updatedAt: manifest.updated_at, items };
  }
  itemUsages(id) {
    const material = this.get('SELECT * FROM library_materials WHERE id=? AND account_id=?', Number(id), ACCOUNT_ID);
    if (!material) throw httpError(404, '素材不存在');
    const usages = this.all('SELECT * FROM library_usages WHERE account_id=? AND material_id=? ORDER BY id DESC', ACCOUNT_ID, Number(id));
    const sets = this.all('SELECT DISTINCT s.id,s.title,s.current_rev FROM library_set_members m JOIN library_sets s ON s.id=m.set_id AND s.current_rev=m.set_rev WHERE m.material_id=?', Number(id));
    return { materialId: Number(id), usages, sets, reviewCount: this.get("SELECT count(*) AS count FROM library_reviews WHERE account_id=? AND material_id=? AND status='open'", ACCOUNT_ID, Number(id))?.count || 0 };
  }
  itemImpact(id) {
    const { usages, sets, reviewCount } = this.itemUsages(id);
    return { materialId: Number(id), usageCount: usages.length, manifests: uniq(usages.map((usage) => usage.manifest_id)), targets: usages.map((usage) => ({ kind: usage.target_kind, id: usage.target_id, location: usage.location })), sets, reviewCount, cleanup: { retainsHistoricalManifests: true, deletesOriginalFile: false } };
  }

  syncReviews() {
    const rows = this.all(
      `SELECT mi.manifest_id,mi.material_id,mi.revision,mi.role,mi.usage,m.target_kind,m.target_id,mat.kind FROM library_manifest_items mi JOIN library_manifests m ON m.id=mi.manifest_id JOIN library_materials mat ON mat.id=mi.material_id WHERE m.account_id=?`, ACCOUNT_ID,
    );
    let created = 0;
    for (const row of rows) {
      const origin = this.get('SELECT * FROM library_origins WHERE material_id=? AND rev=? ORDER BY id LIMIT 1', row.material_id, row.revision);
      const snapshot = parseJson(origin?.origin_kind === 'report' ? this.get('SELECT snapshot_json FROM library_revisions WHERE material_id=? AND rev=?', row.material_id, row.revision)?.snapshot_json : null, {});
      const revision = this.get('SELECT snapshot_json FROM library_revisions WHERE material_id=? AND rev=?', row.material_id, row.revision);
      const revSnapshot = parseJson(revision?.snapshot_json, {});
      const triggers = [];
      if (origin?.origin_kind === 'event' && this.trackedEvents?.eventDetail) {
        const detail = this.trackedEvents.eventDetail(origin.origin_id);
        if (!detail) triggers.push({ reason: 'EVENT_UNAVAILABLE', risk: 'high', triggerKind: 'event', triggerRev: 'missing' });
        else if (Number(detail.factRev) !== Number(origin.origin_rev)) triggers.push({ reason: 'FACT_CHANGED', risk: 'high', triggerKind: 'event', triggerRev: String(detail.factRev) });
      } else if (origin?.origin_kind === 'report' && this.opportunities?.reportImportPreview) {
        try {
          const meta = this.opportunities.reportImportPreview(origin.origin_id);
          if (meta.stale) triggers.push({ reason: 'REPORT_STALE', risk: 'high', triggerKind: 'report', triggerRev: String(meta.currentFactRev) });
          if (!meta.canImport) triggers.push({ reason: 'REPORT_EVIDENCE_INVALID', risk: 'high', triggerKind: 'report', triggerRev: String(meta.currentFactRev) });
        } catch { triggers.push({ reason: 'REPORT_UNAVAILABLE', risk: 'high', triggerKind: 'report', triggerRev: 'missing' }); }
      }
      const rights = this.latestRights(row.material_id, row.revision);
      // 与交付预览共用同一权利校验规则：只要素材是图片（无论角色为 illustration / reference_image / background），或角色要求图片交付，就检查权利。
      if (this.requiresRightsCheck(row.kind, row.role) && !this.rightsDeliverable(rights)) triggers.push({ reason: 'RIGHTS_UNAVAILABLE', risk: 'high', triggerKind: 'rights', triggerRev: `${rights.id || 0}:${rights.status || 'unknown'}:${rights.valid_until || ''}` });
      for (const trigger of triggers) {
        const dedupeKey = `${row.manifest_id}:${row.material_id}:${row.revision}:${trigger.reason}:${trigger.triggerRev}`;
        const info = this.run(
          'INSERT OR IGNORE INTO library_reviews(account_id,material_id,manifest_id,target_kind,target_id,reason,risk,status,resolution,trigger_kind,trigger_rev,dedupe_key,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          ACCOUNT_ID, row.material_id, row.manifest_id, row.target_kind, row.target_id, trigger.reason, trigger.risk, 'open', '', trigger.triggerKind, trigger.triggerRev, dedupeKey, nowMs(), nowMs(),
        );
        if (Number(info.changes || 0) > 0) created += 1;
      }
    }
    return { scanned: rows.length, created };
  }
  manifestDiff(id) {
    const manifest = this.getManifest(id);
    this.syncReviews();
    const items = manifest.items.map((item) => {
      const material = this.get('SELECT * FROM library_materials WHERE id=? AND account_id=?', item.material_id, ACCOUNT_ID);
      const currentRevision = material ? this.get('SELECT * FROM library_revisions WHERE material_id=? AND rev=?', item.material_id, material.current_rev) : null;
      const currentRights = material ? this.latestRights(item.material_id, material.current_rev) : { status: 'missing' };
      const rightsRequired = this.requiresRightsCheck(material?.kind, item.role);
      const blobOk = !rightsRequired || this.blobUsable(currentRevision?.blob_id).usable;
      const rightsOk = !rightsRequired || this.rightsDeliverable(currentRights);
      const contentChanged = !currentRevision || currentRevision.content_hash !== item.snapshot.contentHash;
      const currentSnapshot = parseJson(currentRevision?.snapshot_json, {});
      const sourceNeedsReview = Boolean(currentSnapshot.needsReview);
      return {
        position: item.position, materialId: item.material_id, revision: item.revision, role: item.role, title: item.snapshot.title,
        recorded: { contentHash: item.snapshot.contentHash, rights: item.rightsSnapshot, evidenceLevel: item.snapshot.evidenceLevel },
        current: { currentRev: material?.current_rev || null, title: currentRevision?.title || null, contentHash: currentRevision?.content_hash || null, contentChanged, rights: currentRights, rightsDeliverable: rightsOk, sourceNeedsReview, archived: Boolean(material?.archived_at) },
        changed: contentChanged || Number(material?.current_rev) !== Number(item.revision), needsReview: contentChanged || sourceNeedsReview || !rightsOk || !blobOk,
      };
    });
    const reviews = this.all("SELECT * FROM library_reviews WHERE manifest_id=? AND status='open' ORDER BY id", manifest.id);
    return { manifestId: manifest.id, targetKind: manifest.target_kind, targetId: manifest.target_id, items, changedCount: items.filter((item) => item.changed).length, reviewCount: reviews.length, reviews };
  }
  listReviews(filter = {}) {
    this.syncReviews();
    const status = String(filter.status || 'open');
    const rows = status === 'all'
      ? this.all('SELECT * FROM library_reviews WHERE account_id=? ORDER BY id DESC LIMIT ?', ACCOUNT_ID, Math.min(200, Number(filter.limit) || 100))
      : this.all('SELECT * FROM library_reviews WHERE account_id=? AND status=? ORDER BY id DESC LIMIT ?', ACCOUNT_ID, status, Math.min(200, Number(filter.limit) || 100));
    return { items: rows.map((row) => ({ ...row, materialId: row.material_id, manifestId: row.manifest_id, targetKind: row.target_kind, targetId: row.target_id })) };
  }
  resolveReview(id, input = {}) {
    const review = this.get('SELECT * FROM library_reviews WHERE id=? AND account_id=?', Number(id), ACCOUNT_ID);
    if (!review) throw httpError(404, '复核项不存在');
    const action = String(input.action || input.resolution || 'resolved');
    const allowed = ['replace', 'supplement', 'keep_historical', 'unlink', 'dismissed', 'resolved'];
    if (!allowed.includes(action)) throw httpError(422, '复核处理动作无效');
    if (input.expectedUpdatedAt && Number(input.expectedUpdatedAt) !== Number(review.updated_at)) throw httpError(409, '复核项已被其他人处理', { code: 'REVIEW_CONFLICT' });
    this.run("UPDATE library_reviews SET status='resolved',resolution=?,updated_at=? WHERE id=? AND account_id=?", JSON.stringify({ action, note: String(input.note || ''), resolvedAt: new Date().toISOString() }), nowMs(), Number(id), ACCOUNT_ID);
    return { ...this.get('SELECT * FROM library_reviews WHERE id=?', Number(id)), resolution: parseJson(this.get('SELECT resolution FROM library_reviews WHERE id=?', Number(id)).resolution, {}) };
  }
  metrics() {
    return {
      materials: this.get('SELECT count(*) AS count FROM library_materials WHERE account_id=?', ACCOUNT_ID)?.count || 0,
      active: this.get("SELECT count(*) AS count FROM library_materials WHERE account_id=? AND archived_at IS NULL", ACCOUNT_ID)?.count || 0,
      archived: this.get("SELECT count(*) AS count FROM library_materials WHERE account_id=? AND archived_at IS NOT NULL", ACCOUNT_ID)?.count || 0,
      revisions: this.get('SELECT count(*) AS count FROM library_revisions WHERE material_id IN (SELECT id FROM library_materials WHERE account_id=?)', ACCOUNT_ID)?.count || 0,
      sets: this.get('SELECT count(*) AS count FROM library_sets WHERE account_id=?', ACCOUNT_ID)?.count || 0,
      manifests: this.get('SELECT count(*) AS count FROM library_manifests WHERE account_id=?', ACCOUNT_ID)?.count || 0,
      usages: this.get('SELECT count(*) AS count FROM library_usages WHERE account_id=?', ACCOUNT_ID)?.count || 0,
      blobs: this.get('SELECT count(*) AS count FROM library_blobs WHERE account_id=?', ACCOUNT_ID)?.count || 0,
      blobBytes: this.get("SELECT COALESCE(SUM(size),0) AS bytes FROM library_blobs WHERE account_id=? AND state='ready'", ACCOUNT_ID)?.bytes || 0,
      missingBlobs: this.get("SELECT count(*) AS count FROM library_blobs WHERE account_id=? AND state<>'ready'", ACCOUNT_ID)?.count || 0,
      openReviews: this.get("SELECT count(*) AS count FROM library_reviews WHERE account_id=? AND status='open'", ACCOUNT_ID)?.count || 0,
      pendingJobs: this.get("SELECT count(*) AS count FROM library_jobs WHERE account_id=? AND status IN ('queued','running')", ACCOUNT_ID)?.count || 0,
      schemaVersion: 58,
    };
  }
}
