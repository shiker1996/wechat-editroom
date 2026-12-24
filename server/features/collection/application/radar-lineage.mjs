function text(value, max = 160) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

const idsOf = (value) => [...new Set((Array.isArray(value) ? value : []).map(String).filter(Boolean))].sort();
const sameIds = (left, right) => {
  const a = idsOf(left), b = idsOf(right);
  return a.length === b.length && a.every((value, index) => value === b[index]);
};

export function initLineage(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS radar_event_lineage_snapshots(
      event_id TEXT PRIMARY KEY, canonical_id TEXT NOT NULL, item_ids_json TEXT NOT NULL DEFAULT '[]',
      title TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS radar_event_identities(
      canonical_id TEXT PRIMARY KEY, current_event_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
      title TEXT NOT NULL DEFAULT '', first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      merged_from_json TEXT NOT NULL DEFAULT '[]', split_from_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS radar_event_identities_status ON radar_event_identities(status);
    CREATE TABLE IF NOT EXISTS radar_event_evolution(
      id INTEGER PRIMARY KEY AUTOINCREMENT, canonical_id TEXT NOT NULL, event_id TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL, detail_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS radar_event_evolution_canonical ON radar_event_evolution(canonical_id,id);
  `);
}

export function readRadarCanonicalMap(db) {
  initLineage(db);
  return new Map(db.prepare('SELECT event_id,canonical_id FROM radar_event_lineage_snapshots ORDER BY event_id').all()
    .map((row) => [String(row.event_id), String(row.canonical_id)]));
}

/**
 * Catalog key for a current event. Only events in the latest lineage snapshot
 * have a canonical identity. A leftover item id still uses itself as fallback,
 * except when another event's canonical id is that same value: then it gets a
 * namespaced key so it can never read the other event's card or evidence (for
 * example item 4031 vs the canonical "4031" inherited by another event after
 * the old owner left the analyzed snapshot).
 */
export function radarCatalogId(canonicalByEvent, eventId) {
  const key = String(eventId ?? '');
  const canonical = canonicalByEvent instanceof Map ? canonicalByEvent.get(key) : canonicalByEvent?.[key];
  if (canonical) return String(canonical);
  const values = canonicalByEvent instanceof Map ? canonicalByEvent.values() : Object.values(canonicalByEvent || {});
  for (const value of values) if (String(value) === key) return `radar-item:${key}`;
  return key;
}

export function readRadarEvolution(db, canonicalId, limit = 20) {
  initLineage(db);
  return db.prepare('SELECT id,canonical_id AS canonicalId,event_id AS eventId,action,detail_json AS detailJson,created_at AS createdAt FROM radar_event_evolution WHERE canonical_id=? ORDER BY id DESC LIMIT ?')
    .all(String(canonicalId), Math.max(1, Math.min(100, Number(limit) || 20)))
    .map((row) => {
      let detail = {};
      try { detail = JSON.parse(row.detailJson || '{}'); } catch {}
      return { id: row.id, canonicalId: row.canonicalId, eventId: row.eventId, action: row.action, detail, createdAt: row.createdAt };
    });
}

function recordEvolution(db, canonicalId, eventId, action, detail, now) {
  db.prepare('INSERT INTO radar_event_evolution(canonical_id,event_id,action,detail_json,created_at) VALUES(?,?,?,?,?)')
    .run(String(canonicalId), String(eventId || ''), action, JSON.stringify(detail || {}), now);
}

/**
 * Reconcile the current radar event snapshot against the previous snapshot.
 *
 * Event IDs are snapshot-local. This ledger assigns each current event a stable
 * canonical ID carried through renames/expansion and records merge/split
 * lineage, so event tags/cards can survive regroups. It intentionally only
 * tracks the analyzed snapshot (latest rows in the radar window); historical
 * unanalysed events stay outside the ledger and use their own IDs as fallback.
 */
export function reconcileRadarLineage({ db, events = [], now = Date.now() }) {
  initLineage(db);
  const currents = (events || []).map((event) => ({
    eventId: String(event.id ?? event.eventId ?? ''),
    title: text(event.title, 200),
    itemIds: idsOf(event.itemIds || event.ids || []),
  })).filter((event) => event.eventId && event.itemIds.length);
  if (!currents.length) return { canonicalByEvent: new Map(), snapshotCount: 0, actions: [] };
  const previous = db.prepare('SELECT * FROM radar_event_lineage_snapshots ORDER BY event_id').all().map((row) => {
    let itemIds = [];
    try { itemIds = idsOf(JSON.parse(row.item_ids_json || '[]')); } catch {}
    return { eventId: String(row.event_id), canonicalId: String(row.canonical_id), itemIds, title: row.title || '', updatedAt: Number(row.updated_at || 0) };
  });
  const prevByEvent = new Map(previous.map((item) => [item.eventId, item]));
  const prevByItem = new Map();
  for (const prev of previous) for (const itemId of prev.itemIds) prevByItem.set(itemId, prev);

  const overlapsFor = (current) => {
    const counts = new Map();
    for (const itemId of current.itemIds) {
      const prev = prevByItem.get(itemId);
      if (prev) counts.set(prev.eventId, (counts.get(prev.eventId) || 0) + 1);
    }
    return [...counts.entries()].map(([eventId, overlap]) => ({ prev: prevByEvent.get(eventId), overlap }))
      .filter((entry) => entry.prev && entry.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap
        || Number(b.prev.eventId === current.eventId) - Number(a.prev.eventId === current.eventId)
        || a.prev.eventId.localeCompare(b.prev.eventId));
  };
  const assignments = new Map();
  const claimedCanonical = new Set();
  const eventIds = new Set(currents.map((current) => current.eventId));
  if (eventIds.size !== currents.length) throw new Error('当前事件 ID 重复');
  const reservedCanonical = new Set([
    ...previous.map((prev) => prev.canonicalId),
    ...db.prepare('SELECT canonical_id FROM radar_event_identities').all().map((row) => row.canonical_id),
  ]);
  const allocate = (eventId) => {
    let id = eventId, suffix = 0;
    while (reservedCanonical.has(id) || claimedCanonical.has(id) || (id !== eventId && eventIds.has(id))) {
      id = `${eventId}~${++suffix}`;
    }
    reservedCanonical.add(id);
    return id;
  };
  const assign = (current, assignment) => {
    assignments.set(current.eventId, assignment);
    claimedCanonical.add(assignment.canonicalId);
  };
  // Old snapshots may already contain duplicate canonical IDs. Prefer the
  // event whose ID is the canonical ID, then the largest overlap, deterministically.
  const exact = currents.filter((current) => prevByEvent.has(current.eventId)).sort((a, b) => {
    const pa = prevByEvent.get(a.eventId), pb = prevByEvent.get(b.eventId);
    const overlap = (current, prev) => current.itemIds.filter((id) => prev.itemIds.includes(id)).length;
    return Number(b.eventId === pb.canonicalId) - Number(a.eventId === pa.canonicalId)
      || overlap(b, pb) - overlap(a, pa) || a.eventId.localeCompare(b.eventId);
  });
  for (const current of exact) {
    const prev = prevByEvent.get(current.eventId);
    if (claimedCanonical.has(prev.canonicalId)) continue;
    const overlaps = overlapsFor(current);
    assign(current, { canonicalId: prev.canonicalId, primary: { prev, overlap: prev.itemIds.length }, overlaps, splitFrom: [], mergedFrom: [] });
  }
  // Then process renames/expansions/merges/splits by strongest source overlap.
  const remaining = currents.filter((current) => !assignments.has(current.eventId))
    .map((current) => ({ current, overlaps: overlapsFor(current) }))
    .sort((a, b) => (b.overlaps[0]?.overlap || 0) - (a.overlaps[0]?.overlap || 0) || a.current.eventId.localeCompare(b.current.eventId));
  for (const { current, overlaps } of remaining) {
    const primary = overlaps.find((entry) => !claimedCanonical.has(entry.prev.canonicalId));
    if (primary) {
      assign(current, { canonicalId: primary.prev.canonicalId, primary, overlaps, splitFrom: [], mergedFrom: [] });
    } else {
      // A split child must also avoid IDs reserved by older identities.
      assign(current, {
        canonicalId: allocate(current.eventId),
        primary: overlaps[0] || null,
        overlaps,
        splitFrom: [...new Set(overlaps.map((entry) => entry.prev.canonicalId))],
        mergedFrom: [],
      });
    }
  }

  const canonicalByEvent = new Map();
  for (const current of currents) canonicalByEvent.set(current.eventId, assignments.get(current.eventId).canonicalId);

  const snapshotWrite = db.prepare('INSERT OR REPLACE INTO radar_event_lineage_snapshots(event_id,canonical_id,item_ids_json,title,updated_at) VALUES(?,?,?,?,?)');
  const identityWrite = db.prepare(`INSERT INTO radar_event_identities(canonical_id,current_event_id,status,title,first_seen,last_seen,updated_at,merged_from_json,split_from_json)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(canonical_id) DO UPDATE SET current_event_id=excluded.current_event_id,status=excluded.status,title=excluded.title,
    last_seen=excluded.last_seen,updated_at=excluded.updated_at,merged_from_json=excluded.merged_from_json,split_from_json=excluded.split_from_json`);
  const previousIdentity = db.prepare('SELECT first_seen FROM radar_event_identities WHERE canonical_id=?');
  const actions = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM radar_event_lineage_snapshots').run();
    const activeCanonical = new Set();
    for (const current of currents) {
      const assignment = assignments.get(current.eventId);
      const canonicalId = assignment.canonicalId;
      activeCanonical.add(canonicalId);
      const prevByCanonical = previous.find((item) => item.canonicalId === canonicalId);
      const exactPrev = prevByEvent.get(current.eventId);
      // If another previous event overlaps this current event, it merged in.
      const mergedFrom = [...new Set(assignment.overlaps
        .filter((entry) => entry.prev.canonicalId !== canonicalId && !claimedCanonical.has(entry.prev.canonicalId))
        .map((entry) => entry.prev.canonicalId))];
      const self = { ...assignment, mergedFrom, splitFrom: [...new Set(assignment.splitFrom || [])] };
      assignments.set(current.eventId, self);
      snapshotWrite.run(current.eventId, canonicalId, JSON.stringify(current.itemIds), current.title, now);
      const firstSeen = previousIdentity.get(canonicalId)?.first_seen ?? now;
      identityWrite.run(canonicalId, current.eventId, 'active', current.title, firstSeen, now, now, JSON.stringify(mergedFrom), JSON.stringify(self.splitFrom));

      let action = '', detail = {};
      if (self.splitFrom.length) {
        action = 'split';
        detail = { splitFrom: self.splitFrom, itemIds: current.itemIds };
      } else if (mergedFrom.length) {
        action = 'merged';
        detail = { mergedFrom, itemIds: current.itemIds };
      } else if (!exactPrev) {
        const renamed = prevByCanonical && prevByCanonical.eventId !== current.eventId;
        action = renamed ? 'renamed' : (assignment.overlaps.length ? 'reopened' : 'created');
        detail = { previousEventId: prevByCanonical?.eventId || '', previousItemIds: prevByCanonical?.itemIds || [], itemIds: current.itemIds };
      } else if (!sameIds(exactPrev.itemIds, current.itemIds)) {
        action = 'updated';
        const previousSet = new Set(exactPrev.itemIds);
        const currentSet = new Set(current.itemIds);
        detail = { addedItemIds: current.itemIds.filter((id) => !previousSet.has(id)), removedItemIds: exactPrev.itemIds.filter((id) => !currentSet.has(id)) };
      }
      if (action) {
        recordEvolution(db, canonicalId, current.eventId, action, detail, now);
        actions.push({ canonicalId, eventId: current.eventId, action });
      }
    }
    // Previous identities not carried into the new snapshot become merged or inactive.
    for (const previousEvent of previous) {
      if (activeCanonical.has(previousEvent.canonicalId)) continue;
      const mergedInto = [...assignments.values()].find((assignment) => (assignment.mergedFrom || []).includes(previousEvent.canonicalId))?.canonicalId || '';
      const status = mergedInto ? 'merged' : 'inactive';
      db.prepare('UPDATE radar_event_identities SET status=?,current_event_id=?,updated_at=? WHERE canonical_id=?')
        .run(status, mergedInto ? '' : previousEvent.eventId, now, previousEvent.canonicalId);
      if (mergedInto) {
        recordEvolution(db, previousEvent.canonicalId, previousEvent.eventId, 'merged_into', { mergedInto }, now);
        actions.push({ canonicalId: previousEvent.canonicalId, eventId: previousEvent.eventId, action: 'merged_into' });
      } else {
        recordEvolution(db, previousEvent.canonicalId, previousEvent.eventId, 'inactive', { lastEventId: previousEvent.eventId }, now);
        actions.push({ canonicalId: previousEvent.canonicalId, eventId: previousEvent.eventId, action: 'inactive' });
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { canonicalByEvent, snapshotCount: currents.length, actions };
}

export function currentLineageIdentities(db, canonicalIds = []) {
  initLineage(db);
  const ids = [...new Set((canonicalIds || []).map(String).filter(Boolean))];
  if (!ids.length) return [];
  return db.prepare(`SELECT canonical_id AS canonicalId,current_event_id AS currentEventId,status,title,first_seen AS firstSeen,last_seen AS lastSeen,updated_at AS updatedAt,merged_from_json AS mergedFromJson,split_from_json AS splitFromJson
    FROM radar_event_identities WHERE canonical_id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((row) => {
    let mergedFrom = [], splitFrom = [];
    try { mergedFrom = JSON.parse(row.mergedFromJson || '[]'); } catch {}
    try { splitFrom = JSON.parse(row.splitFromJson || '[]'); } catch {}
    return { ...row, mergedFrom, splitFrom };
  });
}
