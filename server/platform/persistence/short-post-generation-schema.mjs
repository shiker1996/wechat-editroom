// 迁移 63：5D 按需 AI 改写（生成批次、单版任务、候选、用量预算、采用记录、独立开关）。
export function migrateShortPostGeneration(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS short_post_generation_settings (
        id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0, provider TEXT NOT NULL DEFAULT '',
        daily_calls INTEGER NOT NULL DEFAULT 0, daily_tokens INTEGER NOT NULL DEFAULT 0, max_channels INTEGER NOT NULL DEFAULT 3,
        concurrency INTEGER NOT NULL DEFAULT 2, timeout_ms INTEGER NOT NULL DEFAULT 90000, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS short_post_generation_batches (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL, project_id TEXT NOT NULL, source_variant_id TEXT, source_rev INTEGER,
        input_json TEXT NOT NULL DEFAULT '{}', input_hash TEXT NOT NULL DEFAULT '', profile_hash TEXT NOT NULL DEFAULT '',
        prompt_version TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS short_post_generation_batches_project ON short_post_generation_batches(account_id,project_id,created_at DESC);
      CREATE TABLE IF NOT EXISTS short_post_generation_tasks (
        id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, channel TEXT NOT NULL, target_variant_id TEXT, base_rev INTEGER NOT NULL DEFAULT 0,
        attempt INTEGER NOT NULL DEFAULT 1, retry_of TEXT, state TEXT NOT NULL DEFAULT 'queued', lease_token TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
        cancel_requested INTEGER NOT NULL DEFAULT 0, call_started_at INTEGER, provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
        error_code TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(batch_id,channel,attempt)
      );
      CREATE INDEX IF NOT EXISTS short_post_generation_tasks_state ON short_post_generation_tasks(state,lease_until,created_at);
      CREATE TABLE IF NOT EXISTS short_post_candidates (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL, candidate_rev INTEGER NOT NULL DEFAULT 1, payload_json TEXT NOT NULL DEFAULT '{}',
        findings_json TEXT NOT NULL DEFAULT '[]', candidate_hash TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'pending',
        applied_variant_id TEXT, applied_rev INTEGER, created_at INTEGER NOT NULL, UNIQUE(task_id,candidate_rev)
      );
      CREATE TABLE IF NOT EXISTS short_post_generation_usage (
        call_key TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE, account_id TEXT NOT NULL, day TEXT NOT NULL, reserved_tokens INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER, output_tokens INTEGER, status TEXT NOT NULL DEFAULT 'reserved', gateway_trace_id TEXT, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS short_post_generation_usage_day ON short_post_generation_usage(account_id,day,status);
      CREATE TABLE IF NOT EXISTS short_post_generation_adoptions (
        task_id TEXT PRIMARY KEY, candidate_id TEXT NOT NULL, variant_id TEXT NOT NULL, rev INTEGER NOT NULL, merge_hash TEXT NOT NULL,
        ack_json TEXT NOT NULL DEFAULT '[]', source_refs_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO short_post_generation_settings(id,enabled,updated_at) VALUES(1,0,CAST(strftime('%s','now') AS INTEGER)*1000);
      INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(63,datetime('now'));
    `);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
