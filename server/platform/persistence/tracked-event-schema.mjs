// 第二阶段：独立于批次事件仓库的全局事件索引、证据、时间线、动态卡与人工决定。
export function migrateTrackedEvents(db) {
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS tracked_events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      who_key TEXT NOT NULL DEFAULT '',
      action_type TEXT NOT NULL DEFAULT '其他',
      object_key TEXT NOT NULL DEFAULT '',
      occurrence_key TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      event_rev INTEGER NOT NULL DEFAULT 1,
      fact_rev INTEGER NOT NULL DEFAULT 0,
      first_seen_at TEXT,
      last_seen_at TEXT,
      last_progress_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      normalized_json TEXT NOT NULL DEFAULT '{}',
      related_event_ids_json TEXT NOT NULL DEFAULT '[]',
      aliases_json TEXT NOT NULL DEFAULT '[]',
      merged_into TEXT,
      rule_version TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS tracked_events_progress ON tracked_events(last_progress_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS tracked_events_identity ON tracked_events(who_key, object_key);
    CREATE INDEX IF NOT EXISTS tracked_events_occurrence ON tracked_events(occurrence_key);

    CREATE TABLE IF NOT EXISTS event_evidence (
      evidence_id TEXT PRIMARY KEY,
      origin_key TEXT NOT NULL UNIQUE,
      canonical_url TEXT,
      content_hash TEXT,
      snapshot_json TEXT NOT NULL DEFAULT '{}',
      published_at TEXT,
      observed_at TEXT NOT NULL,
      prior_evidence_id TEXT,
      inbox_item_id INTEGER,
      inbox_revision INTEGER,
      title TEXT NOT NULL DEFAULT '',
      source_key TEXT NOT NULL DEFAULT '',
      source_name TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS event_evidence_url ON event_evidence(canonical_url);
    CREATE INDEX IF NOT EXISTS event_evidence_inbox ON event_evidence(inbox_item_id, inbox_revision);

    CREATE TABLE IF NOT EXISTS event_evidence_links (
      link_id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL,
      evidence_id TEXT NOT NULL,
      relation TEXT NOT NULL DEFAULT 'primary',
      method TEXT NOT NULL DEFAULT '',
      score REAL NOT NULL DEFAULT 0,
      reason_json TEXT NOT NULL DEFAULT '{}',
      rule_version TEXT NOT NULL DEFAULT '',
      valid_from TEXT NOT NULL,
      valid_to TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY(event_id) REFERENCES tracked_events(id) ON DELETE CASCADE,
      FOREIGN KEY(evidence_id) REFERENCES event_evidence(evidence_id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS event_evidence_active_link ON event_evidence_links(evidence_id) WHERE valid_to IS NULL;
    CREATE INDEX IF NOT EXISTS event_evidence_links_event ON event_evidence_links(event_id, valid_to);

    CREATE TABLE IF NOT EXISTS event_batch_refs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT NOT NULL,
      local_event_id TEXT NOT NULL DEFAULT '',
      hotspot_id INTEGER NOT NULL,
      event_id TEXT NOT NULL,
      evidence_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(batch_id, local_event_id, hotspot_id, event_id, evidence_id)
    );
    CREATE INDEX IF NOT EXISTS event_batch_refs_event ON event_batch_refs(event_id);
    CREATE INDEX IF NOT EXISTS event_batch_refs_hotspot ON event_batch_refs(hotspot_id);

    CREATE TABLE IF NOT EXISTS event_claims (
      claim_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      predicate TEXT NOT NULL DEFAULT '',
      value TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT '',
      scope TEXT NOT NULL DEFAULT '',
      effective_at TEXT,
      status TEXT NOT NULL DEFAULT 'source_statement',
      supersedes_id TEXT,
      observed_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(event_id) REFERENCES tracked_events(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS event_claims_slot ON event_claims(event_id, predicate, scope, unit);

    CREATE TABLE IF NOT EXISTS event_claim_sources (
      claim_id TEXT NOT NULL,
      evidence_id TEXT NOT NULL,
      stance TEXT NOT NULL DEFAULT 'states',
      excerpt TEXT NOT NULL DEFAULT '',
      locator TEXT NOT NULL DEFAULT '',
      origin_group TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      PRIMARY KEY(claim_id, evidence_id, stance),
      FOREIGN KEY(claim_id) REFERENCES event_claims(claim_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS event_timeline (
      node_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      time_precision TEXT NOT NULL DEFAULT 'day',
      observed_at TEXT NOT NULL,
      fact_rev INTEGER NOT NULL DEFAULT 0,
      change_key TEXT NOT NULL,
      prior_node_id TEXT,
      text TEXT NOT NULL DEFAULT '',
      claim_ids_json TEXT NOT NULL DEFAULT '[]',
      evidence_ids_json TEXT NOT NULL DEFAULT '[]',
      is_backfill INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(event_id, change_key),
      FOREIGN KEY(event_id) REFERENCES tracked_events(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS event_timeline_order ON event_timeline(event_id, occurred_at, node_id);

    CREATE TABLE IF NOT EXISTS event_card_versions (
      event_id TEXT NOT NULL,
      card_rev INTEGER NOT NULL,
      fact_rev INTEGER NOT NULL,
      input_hash TEXT NOT NULL,
      template_version TEXT NOT NULL DEFAULT 'deterministic-v1',
      body_json TEXT NOT NULL DEFAULT '{}',
      evidence_manifest TEXT NOT NULL DEFAULT '[]',
      review_state TEXT NOT NULL DEFAULT 'template',
      created_at TEXT NOT NULL,
      PRIMARY KEY(event_id, card_rev),
      FOREIGN KEY(event_id) REFERENCES tracked_events(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS event_topics (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS event_topic_links (
      topic_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(topic_id, event_id)
    );
    CREATE TABLE IF NOT EXISTS event_follows (
      account_id TEXT NOT NULL DEFAULT 'default',
      object_type TEXT NOT NULL,
      object_id TEXT NOT NULL,
      follow_seq INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(account_id, object_type, object_id)
    );
    CREATE TABLE IF NOT EXISTS event_changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      target_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      progress INTEGER NOT NULL DEFAULT 1,
      payload_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS event_changes_event ON event_changes(event_id, seq);

    CREATE TABLE IF NOT EXISTS event_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id TEXT NOT NULL UNIQUE,
      operation TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL DEFAULT 'local',
      preview_hash TEXT NOT NULL DEFAULT '',
      before_json TEXT NOT NULL DEFAULT '{}',
      after_json TEXT NOT NULL DEFAULT '{}',
      changes_json TEXT NOT NULL DEFAULT '{}',
      inverse_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS event_redirects (
      old_event_id TEXT PRIMARY KEY,
      new_event_id TEXT NOT NULL,
      decision_id INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS event_review_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      evidence_id TEXT NOT NULL UNIQUE,
      event_id TEXT,
      reason TEXT NOT NULL DEFAULT '',
      candidates_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      resolution_decision_id INTEGER
    );
    CREATE TABLE IF NOT EXISTS event_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      input_key TEXT NOT NULL,
      algorithm_version TEXT NOT NULL DEFAULT 'tracked-v1',
      payload_hash TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      due_at INTEGER NOT NULL DEFAULT 0,
      lease_token TEXT,
      lease_until INTEGER NOT NULL DEFAULT 0,
      error_code TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(kind, input_key, algorithm_version)
    );
    CREATE INDEX IF NOT EXISTS event_jobs_due ON event_jobs(state, due_at);
    CREATE TABLE IF NOT EXISTS event_checkpoints (
      name TEXT PRIMARY KEY,
      cursor TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS event_imports (
      request_id TEXT PRIMARY KEY,
      digest TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      result_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(54,datetime('now'));
    COMMIT;`);
}
