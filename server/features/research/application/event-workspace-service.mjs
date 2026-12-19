import crypto from 'node:crypto';
import { socialRouteForContentType } from '../../social-cards/domain/social-routing.mjs';

const makeId = (prefix) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const DAY = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
const KIND_LABELS = { article: '文章草稿', social_cards: '图文草稿' };

// 事件直接创作工作区：一个事件 → 一篇“文章”或一份“图文”。
// 内部复用旧 batch 容器作为工作草稿存储（兼容既有编辑器/候选/产物），但 batch_type=event_workspace，只在工作区接口与旧编辑器出现，不作为普通批次展示、不属于旧批次归档。
export class EventWorkspaceService {
  constructor({ store, trackedEvents, opportunities } = {}) { this.store = store; this.db = store.db; this.trackedEvents = trackedEvents; this.opportunities = opportunities; }
  get(sql, ...params) { return this.db.prepare(sql).get(...params); }
  all(sql, ...params) { return this.db.prepare(sql).all(...params); }
  run(sql, ...params) { return this.db.prepare(sql).run(...params); }
  view(row) {
    if (!row) return null;
    const kind = row.kind;
    const reportId = row.report_id || null;
    const parsedEventIds = JSON.parse(row.event_ids_json || '[]');
    return { id: row.id, eventId: row.event_id, eventIds: parsedEventIds.length ? parsedEventIds : [row.event_id], kind, kindLabel: reportId ? `${KIND_LABELS[kind] || kind}（来自报告）` : (KIND_LABELS[kind] || kind), origin: reportId ? 'report' : 'event', reportId, mode: row.mode || 'single', channel: row.channel, title: row.title, status: row.status, batchId: row.batch_id, candidateRowId: row.candidate_row_id, candidateId: row.candidate_id, hotspotIds: JSON.parse(row.hotspot_ids_json || '[]'), editRoute: kind === 'article' ? 'editorial' : 'social-editor', createdAt: row.created_at, updatedAt: row.updated_at };
  }
  list({ eventId = '', kind = '', limit = 50 } = {}) {
    let rows = this.all('SELECT * FROM event_workspaces ORDER BY created_at DESC, id DESC');
    if (eventId) rows = rows.filter((row) => row.event_id === eventId);
    if (kind) rows = rows.filter((row) => row.kind === kind);
    return { items: rows.slice(0, Math.max(1, Math.min(100, Number(limit) || 50))).map((row) => this.view(row)) };
  }
  getWorkspace(id) { return this.view(this.get('SELECT * FROM event_workspaces WHERE id=?', String(id))); }

  create(input = {}) {
    const eventId = String(input.eventId || '').trim(); const requestId = String(input.requestId || '').trim();
    const kind = String(input.kind || ''); const channel = kind === 'article' ? 'wechat' : (['wechat', 'xiaohongshu'].includes(input.channel) ? input.channel : 'wechat');
    if (!eventId) throw httpError(422, '缺少 eventId', { code: 'EVENT_REQUIRED' });
    if (!requestId) throw httpError(422, '缺少 requestId', { code: 'REQUEST_ID_REQUIRED' });
    if (!['article', 'social_cards'].includes(kind)) throw httpError(422, '只支持从事件创建文章或图文（kind=article|social_cards）', { code: 'INVALID_KIND' });
    const existing = this.get('SELECT * FROM event_workspaces WHERE request_id=?', requestId);
    if (existing) {
      if (existing.event_id !== eventId || existing.kind !== kind || existing.channel !== channel) throw httpError(409, '同一 requestId 的创作参数已变化', { code: 'IDEMPOTENCY_CONFLICT' });
      return { ...this.view(existing), replayed: true };
    }
    const detail = this.trackedEvents?.eventDetail ? this.trackedEvents.eventDetail(eventId) : null;
    if (!detail) throw httpError(404, '事件不存在', { code: 'EVENT_NOT_FOUND' });
    const event = detail.event || detail;
    const cardRev = Number(detail.cardRev || detail.card?.cardRev || 0);
    if (!Number.isFinite(cardRev) || cardRev < 1) throw httpError(409, '事件卡尚未生成或版本不可用，请刷新后重试', { code: 'EVENT_CARD_REQUIRED' });
    const date = DAY();
    // 复用已有事件导出能力：将事件证据写入内部工作草稿容器；不会创建对用户可见的“多内容批次”。
    const imported = this.trackedEvents.importEvent({ eventId, requestId: `workspace:${requestId}`, date, cardRev, maxAgeHours: 168 });
    const batchId = imported.batchId;
    let candidateRowId = null; let candidateCode = ''; let hotspotIds = [];
    try {
      hotspotIds = this.all('SELECT h.id FROM event_batch_refs r JOIN hotspots h ON h.id=r.hotspot_id WHERE r.batch_id=? AND r.event_id=? ORDER BY h.id', batchId, eventId).map((row) => Number(row.id));
      if (!hotspotIds.length) hotspotIds = this.all('SELECT id FROM hotspots WHERE batch_id=? ORDER BY id', batchId).map((row) => Number(row.id));
      if (!hotspotIds.length) throw httpError(422, '事件没有可进入创作的有效来源证据', { code: 'NO_WORK_EVIDENCE' });
      const title = String(event.title || detail.title || '事件草稿').slice(0, 100);
      const now = new Date().toISOString(); const workspaceId = makeId('ews');
      // 候选仓库内部自行开启短事务；这里不额外包大事务，任一步失败则清理本次临时内部批次。
      this.run("UPDATE batches SET batch_type='event_workspace',requested_tracks=?,title=?,note=?,status='draft',stage=?,updated_at=? WHERE id=?", JSON.stringify([kind]), `${title} · ${KIND_LABELS[kind]}`, '由热点中心事件直接创建的单篇工作草稿（内部工作区，不是旧批次）', kind === 'article' ? 'editorial' : 'social', now, batchId);
      if (hotspotIds.length > 1) {
        const composite = this.store.createCompositeCandidate(batchId, hotspotIds, { title, poolRole: kind === 'article' ? '事件文章草稿' : '事件图文草稿', tracks: [kind], dimension: 'event', editorialMode: 'manual' });
        candidateRowId = Number(composite?.id || composite || 0) || null;
      } else {
        this.store.addCandidates(batchId, [hotspotIds[0]], { tracks: [kind] });
        const row = this.get('SELECT id FROM candidates WHERE batch_id=? AND hotspot_id=? ORDER BY id LIMIT 1', batchId, hotspotIds[0]);
        candidateRowId = Number(row?.id || 0) || null;
      }
      if (!candidateRowId) throw httpError(500, '事件草稿候选创建失败', { code: 'CANDIDATE_CREATE_FAILED' });
      const candidate = this.store.getCandidate(candidateRowId); candidateCode = candidate?.candidate_id || '';
      if (kind === 'social_cards') {
        const route = socialRouteForContentType('event', channel);
        this.store.updateCandidate(candidateRowId, { material_type: 'event', pool_role: route.poolRole || '事件图文草稿' });
        this.store.updateCandidateTrack(candidateRowId, 'social_cards', { pool_role: route.poolRole || '事件图文草稿', output_mode: route.outputMode });
        this.store.saveCardEditorial(candidateRowId, { ...(this.store.getCardEditorial(candidateRowId) || {}), output_mode: route.outputMode, channel_mode: channel });
      } else {
        this.store.updateCandidate(candidateRowId, { pool_role: '事件文章草稿' });
      }
      this.run('INSERT INTO event_workspaces(id,event_id,kind,channel,batch_id,candidate_row_id,candidate_id,hotspot_ids_json,status,title,request_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', workspaceId, eventId, kind, channel, batchId, candidateRowId, candidateCode, JSON.stringify(hotspotIds), 'draft', title, requestId, now, now);
      return { ...this.view(this.get('SELECT * FROM event_workspaces WHERE id=?', workspaceId)), replayed: false };
    } catch (error) {
      // 工作区创建失败时清理本次临时内部批次，不留下用户可见的半成品批次。
      try { this.store.deleteBatch(batchId); } catch {}
      throw error;
    }
  }

  // 研究报告 → 单事件文章/图文草稿。报告证据快照导入内部工作区，而不是让用户进入旧批次流程。
  createFromReport(input = {}) {
    const reportId = String(input.reportId || '').trim(); const requestId = String(input.requestId || '').trim(); const kind = String(input.kind || 'article');
    const channel = kind === 'article' ? 'wechat' : (['wechat', 'xiaohongshu'].includes(input.channel) ? input.channel : 'wechat');
    if (!reportId) throw httpError(422, '缺少 reportId', { code: 'REPORT_REQUIRED' });
    if (!requestId) throw httpError(422, '缺少 requestId', { code: 'REQUEST_ID_REQUIRED' });
    if (!['article', 'social_cards'].includes(kind)) throw httpError(422, '只支持报告创建文章或图文草稿', { code: 'INVALID_KIND' });
    const existing = this.get('SELECT * FROM event_workspaces WHERE request_id=?', requestId);
    if (existing) {
      if ((existing.report_id || null) !== reportId || existing.kind !== kind || existing.channel !== channel) throw httpError(409, '同一 requestId 的创作参数已变化', { code: 'IDEMPOTENCY_CONFLICT' });
      return { ...this.view(existing), replayed: true };
    }
    if (!this.opportunities) throw httpError(503, '研究服务不可用', { code: 'RESEARCH_UNAVAILABLE' });
    const report = this.opportunities.getResearchReport(reportId);
    if (!Number(report.valid)) throw httpError(409, '研究报告已失效或被替代，请重新研究', { code: 'REPORT_SUPERSEDED' });
    const preview = this.opportunities.reportImportPreview(reportId);
    if (!preview.canImport) throw httpError(409, preview.recommendation || '报告证据已失效，请重新研究', { code: 'REPORT_EVIDENCE_STALE', preview });
    if (preview.requiresConfirmation && !(input.confirmStale === true && input.previewHash === preview.previewHash)) throw httpError(409, '事实版本已更新，使用历史版本报告创作前必须确认', { code: 'STALE_REPORT_CONFIRMATION_REQUIRED', preview });
    const imported = this.opportunities.importResearchReport(reportId, { requestId: `workspace:${requestId}`, date: DAY(), maxAgeHours: 168, ...(preview.requiresConfirmation ? { confirmStale: true, previewHash: preview.previewHash } : {}) });
    const batchId = imported.batchId;
    try {
      const hotspotIds = this.all('SELECT id FROM hotspots WHERE batch_id=? ORDER BY id', batchId).map((row) => Number(row.id));
      if (!hotspotIds.length) throw httpError(422, '报告没有可进入创作的有效证据', { code: 'NO_WORK_EVIDENCE' });
      const title = String(report.question || imported.title || '研究报告草稿').slice(0, 100);
      const now = new Date().toISOString(); const workspaceId = makeId('ews');
      this.run("UPDATE batches SET batch_type='event_workspace',requested_tracks=?,title=?,note=?,status='draft',stage=?,updated_at=? WHERE id=?", JSON.stringify([kind]), `${title} · ${KIND_LABELS[kind]}`, `来自研究报告 ${report.id} 的单篇工作草稿（内部工作区，不是旧批次）`, kind === 'article' ? 'editorial' : 'social', now, batchId);
      let candidateRowId = null;
      if (hotspotIds.length > 1) {
        const composite = this.store.createCompositeCandidate(batchId, hotspotIds, { title, poolRole: kind === 'article' ? '报告文章草稿' : '报告图文草稿', tracks: [kind], dimension: 'event', editorialMode: 'manual' });
        candidateRowId = Number(composite?.id || composite || 0) || null;
      } else {
        this.store.addCandidates(batchId, [hotspotIds[0]], { tracks: [kind] });
        const row = this.get('SELECT id FROM candidates WHERE batch_id=? AND hotspot_id=? ORDER BY id LIMIT 1', batchId, hotspotIds[0]);
        candidateRowId = Number(row?.id || 0) || null;
      }
      if (!candidateRowId) throw httpError(500, '报告草稿候选创建失败', { code: 'CANDIDATE_CREATE_FAILED' });
      const candidate = this.store.getCandidate(candidateRowId); const candidateCode = candidate?.candidate_id || '';
      if (kind === 'social_cards') {
        const route = socialRouteForContentType('event', channel);
        this.store.updateCandidate(candidateRowId, { material_type: 'event', pool_role: route.poolRole || '报告图文草稿' });
        this.store.updateCandidateTrack(candidateRowId, 'social_cards', { pool_role: route.poolRole || '报告图文草稿', output_mode: route.outputMode });
        this.store.saveCardEditorial(candidateRowId, { ...(this.store.getCardEditorial(candidateRowId) || {}), output_mode: route.outputMode, channel_mode: channel });
      } else {
        this.store.updateCandidate(candidateRowId, { pool_role: '报告文章草稿' });
      }
      this.run('INSERT INTO event_workspaces(id,event_id,kind,channel,batch_id,candidate_row_id,candidate_id,hotspot_ids_json,status,title,request_id,created_at,updated_at,report_id,event_ids_json,mode) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', workspaceId, report.event_id, kind, channel, batchId, candidateRowId, candidateCode, JSON.stringify(hotspotIds), 'draft', title, requestId, now, now, report.id, JSON.stringify([report.event_id]), 'report');
      return { ...this.view(this.get('SELECT * FROM event_workspaces WHERE id=?', workspaceId)), replayed: false, reportVersion: report.version, stale: preview.stale === true };
    } catch (error) { try { this.store.deleteBatch(batchId); } catch {} throw error; }
  }

  // 事件关系/综合选题 → 多事件聚合文章或图文草稿：一个工作区聚合多个事件，不再需要用户先理解批次早报流程。
  createComposite(input = {}) {
    const eventIds = uniqStrings(input.eventIds || []).sort(); const requestId = String(input.requestId || '').trim(); const kind = String(input.kind || 'article');
    const channel = kind === 'article' ? 'wechat' : (['wechat', 'xiaohongshu'].includes(input.channel) ? input.channel : 'wechat');
    if (!requestId) throw httpError(422, '缺少 requestId', { code: 'REQUEST_ID_REQUIRED' });
    if (eventIds.length < 2) throw httpError(422, '综合选题至少需要选择 2 个事件', { code: 'COMPOSITE_EVENTS_REQUIRED' });
    if (!['article', 'social_cards'].includes(kind)) throw httpError(422, '只支持综合选题文章或图文', { code: 'INVALID_KIND' });
    const existing = this.get('SELECT * FROM event_workspaces WHERE request_id=?', requestId);
    if (existing) {
      if ((existing.mode || 'single') !== 'aggregate' || existing.kind !== kind || existing.channel !== channel || JSON.stringify(JSON.parse(existing.event_ids_json || '[]')) !== JSON.stringify(eventIds)) throw httpError(409, '同一 requestId 的创作参数已变化', { code: 'IDEMPOTENCY_CONFLICT' });
      return { ...this.view(existing), replayed: true };
    }
    const events = eventIds.map((id) => this.get("SELECT * FROM tracked_events WHERE id=? AND status='active'", id));
    if (events.some((event) => !event)) throw httpError(404, '所选事件中存在不可用的事件', { code: 'EVENT_NOT_FOUND' });
    const title = String(input.title || events[0].title || '综合选题').slice(0, 100);
    const batch = this.store.createBatch({ date: DAY(), title: `${title} · ${kind === 'article' ? '聚合文章草稿' : '聚合图文草稿'}`, note: '来自热点中心事件关系/综合选题的多事件聚合工作草稿（内部工作区，不是旧批次）', batchType: 'event_workspace', requestedTracks: [kind] });
    const batchId = batch.id;
    try {
      const hotspotIds = [];
      for (const event of events) {
        const detail = this.trackedEvents.eventDetail(event.id);
        const cardRev = Number(detail?.cardRev || detail?.card?.cardRev || 0);
        if (!cardRev) throw httpError(409, `事件卡尚未生成：${event.id}`, { code: 'EVENT_CARD_REQUIRED' });
        let addedForEvent = 0;
        const rows = this.all("SELECT e.* FROM event_evidence e JOIN event_evidence_links l ON l.evidence_id=e.evidence_id WHERE l.event_id=? AND l.valid_to IS NULL ORDER BY e.published_at DESC, e.evidence_id LIMIT 6", event.id);
        for (const evidence of rows) {
          const snapshot = JSON.parse(evidence.snapshot_json || '{}');
          if (!snapshot.title || !(snapshot.url || snapshot.canonicalUrl)) continue;
          const sourceKey = snapshot.sourceKey || evidence.source_key || 'event';
          const sourceType = snapshot.sourceType || evidence.source_type || 'rsshub';
          const item = { ...snapshot, sourceKey, sourceName: snapshot.sourceName || evidence.source_name || sourceKey, sourceType, sourceGroup: groupForType(sourceType), originEventId: event.id, originEvidenceId: evidence.evidence_id, originCardRev: cardRev };
          this.store.addHotspots(batchId, item.sourceGroup, [item]);
          const hotspot = this.get('SELECT id FROM hotspots WHERE batch_id=? AND source=? AND title=? ORDER BY id DESC LIMIT 1', batchId, sourceKey, snapshot.title);
          if (hotspot) {
            this.run('INSERT OR IGNORE INTO event_batch_refs(batch_id,local_event_id,hotspot_id,event_id,evidence_id,created_at) VALUES(?,?,?,?,?,?)', batchId, '', hotspot.id, event.id, evidence.evidence_id, new Date().toISOString());
            hotspotIds.push(Number(hotspot.id)); addedForEvent += 1;
          }
          if (addedForEvent >= 3) break;
        }
        if (!addedForEvent) throw httpError(422, `事件缺少可进入聚合草稿的有效来源证据：${event.title}`, { code: 'NO_WORK_EVIDENCE' });
      }
      const now = new Date().toISOString();
      this.run("UPDATE batches SET batch_type='event_workspace',status='draft',stage=?,updated_at=? WHERE id=?", kind === 'article' ? 'editorial' : 'social', now, batchId);
      const composite = this.store.createCompositeCandidate(batchId, hotspotIds, { title, poolRole: kind === 'article' ? '综合选题文章草稿' : '综合选题图文草稿', tracks: [kind], dimension: 'relation', editorialMode: 'manual' });
      const candidateRowId = Number(composite?.id || composite || 0) || null;
      if (!candidateRowId) throw httpError(500, '综合选题草稿候选创建失败', { code: 'CANDIDATE_CREATE_FAILED' });
      const candidate = this.store.getCandidate(candidateRowId); const candidateCode = candidate?.candidate_id || '';
      if (kind === 'social_cards') {
        const route = socialRouteForContentType('event', channel);
        this.store.updateCandidate(candidateRowId, { material_type: 'event', pool_role: route.poolRole || '综合选题图文草稿' });
        this.store.updateCandidateTrack(candidateRowId, 'social_cards', { pool_role: route.poolRole || '综合选题图文草稿', output_mode: route.outputMode });
        this.store.saveCardEditorial(candidateRowId, { ...(this.store.getCardEditorial(candidateRowId) || {}), output_mode: route.outputMode, channel_mode: channel });
      } else {
        this.store.updateCandidate(candidateRowId, { pool_role: '综合选题文章草稿' });
      }
      const workspaceId = makeId('ews');
      this.run('INSERT INTO event_workspaces(id,event_id,kind,channel,batch_id,candidate_row_id,candidate_id,hotspot_ids_json,status,title,request_id,created_at,updated_at,report_id,event_ids_json,mode) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', workspaceId, eventIds[0], kind, channel, batchId, candidateRowId, candidateCode, JSON.stringify(hotspotIds), 'draft', title, requestId, now, now, null, JSON.stringify(eventIds), 'aggregate');
      return { ...this.view(this.get('SELECT * FROM event_workspaces WHERE id=?', workspaceId)), replayed: false };
    } catch (error) { try { this.store.deleteBatch(batchId); } catch {} throw error; }
  }
}

function uniqStrings(values) { return [...new Set((Array.isArray(values) ? values : []).map((value) => String(value || '').trim()).filter(Boolean))]; }
function groupForType(type) { return ['direct', 'rsshub', 'twitter'].includes(type) ? 'rsshub' : type; }
