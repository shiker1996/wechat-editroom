// 迁移 70：修复“旧批次回填的无发布日期报道被当成今天进展”的历史数据。
// origin_key 形如 batch:YYYY-MM-DD-...；若无 published_at 且 observed_at 晚于批次日期，
// 说明是历史报道在今天被补录。此前 timeForEvidence 回退 observed_at，导致 10 月报道生成
// 12 月 19 日的 progress 节点、last_progress_at 与 D=80，从而污染近24h热点/重大进展/关系。
export function migrateBatchBackfillTimes(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const evidences = db.prepare("SELECT evidence_id,origin_key,observed_at FROM event_evidence WHERE (published_at IS NULL OR published_at='') AND origin_key LIKE 'batch:%'").all();
    const nodesStmt = db.prepare("SELECT node_id,event_id,kind,occurred_at,time_precision,is_backfill FROM event_timeline WHERE evidence_ids_json LIKE ?");
    const changesStmt = db.prepare('SELECT seq,event_id,kind,progress,payload_json FROM event_changes WHERE target_id=?');
    const updateNode = db.prepare('UPDATE event_timeline SET occurred_at=?,time_precision=?,kind=?,is_backfill=? WHERE node_id=?');
    const updateChange = db.prepare('UPDATE event_changes SET kind=?,progress=?,payload_json=? WHERE seq=?');
    const affectedEvents = new Set();
    for (const evidence of evidences) {
      const batchDate = String(evidence.origin_key || '').match(/^batch:(\d{4}-\d{2}-\d{2})-/)?.[1] || '';
      const observedDate = String(evidence.observed_at || '').slice(0, 10);
      if (!batchDate || !observedDate || !(observedDate > batchDate)) continue;
      const batchIso = `${batchDate}T00:00:00.000Z`;
      const nodes = nodesStmt.all(`%"${evidence.evidence_id}"%`);
      for (const node of nodes) {
        // 只修仍以“发现时间”充当发生时间的节点；已按发布日期/批次日期修正过的保持不动。
        if (node.time_precision !== 'discovered' && Number(new Date(node.occurred_at).getTime()) <= new Date(batchIso).getTime() + 36 * 3600000) continue;
        const firstReport = ['new_event', 'first_report'].includes(node.kind) && Number(node.is_backfill) === 0;
        const kind = firstReport ? node.kind : 'backfill_report';
        const isBackfill = firstReport ? Number(node.is_backfill || 0) : 1;
        updateNode.run(batchIso, 'batch_day', kind, isBackfill, node.node_id);
        affectedEvents.add(node.event_id);
      }
      const changes = changesStmt.all(evidence.evidence_id);
      for (const change of changes) {
        let payload = {}; try { payload = JSON.parse(change.payload_json || '{}'); } catch {}
        const firstChange = change.kind === 'new_event';
        payload.occurredAt = batchIso; payload.timePrecision = 'batch_day'; payload.backfill = true;
        updateChange.run(firstChange ? 'new_event' : 'backfill_report', firstChange ? Number(change.progress || 0) : 0, JSON.stringify(payload), change.seq);
      }
    }
    const nodesByEvent = db.prepare('SELECT occurred_at FROM event_timeline WHERE event_id=? ORDER BY occurred_at DESC LIMIT 1');
    const updateEvent = db.prepare('UPDATE tracked_events SET last_progress_at=?,updated_at=? WHERE id=?');
    const now = new Date().toISOString();
    for (const eventId of affectedEvents) {
      const latest = nodesByEvent.get(eventId)?.occurred_at || null;
      updateEvent.run(latest, now, eventId);
    }
    try { db.exec('DELETE FROM opportunity_cache'); } catch {}
    db.prepare('INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(70,datetime(\'now\'))').run();
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
