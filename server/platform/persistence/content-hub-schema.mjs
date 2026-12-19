// 迁移 67：第六阶段通用内容工作台。统一索引只覆盖 activated_at 之后新产生的伪实时内容，历史批次热点/文章不归并、不回填。
export function migrateContentHub(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS content_hub_settings (
        id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 1, activated_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS content_hub_index (
        id INTEGER PRIMARY KEY AUTOINCREMENT, content_type TEXT NOT NULL CHECK(content_type IN ('article','social_card','short_post')),
        source_id TEXT NOT NULL, work_id TEXT NOT NULL DEFAULT '', account_id TEXT NOT NULL DEFAULT 'default', title TEXT NOT NULL DEFAULT '',
        channel TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft', edit_route TEXT NOT NULL DEFAULT '', source_path TEXT NOT NULL DEFAULT '',
        batch_id TEXT, edit_ref_json TEXT NOT NULL DEFAULT '{}', fingerprint TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        indexed_at INTEGER NOT NULL, UNIQUE(content_type, source_id)
      );
      CREATE INDEX IF NOT EXISTS content_hub_index_filter ON content_hub_index(content_type, account_id, channel, status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS content_hub_index_work ON content_hub_index(work_id);
      CREATE TABLE IF NOT EXISTS content_hub_index_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, trigger TEXT NOT NULL DEFAULT 'manual', started_at INTEGER NOT NULL, finished_at INTEGER,
        indexed INTEGER NOT NULL DEFAULT 0, skipped_legacy INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0, summary_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE IF NOT EXISTS content_hub_publications (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL DEFAULT 'default', content_type TEXT NOT NULL, source_id TEXT NOT NULL, channel TEXT NOT NULL,
        platform_url TEXT NOT NULL DEFAULT '', published_at TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', revoked_at TEXT, request_id TEXT, params_hash TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL, UNIQUE(account_id, request_id)
      );
      CREATE INDEX IF NOT EXISTS content_hub_publications_work ON content_hub_publications(content_type, source_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS content_hub_feedback (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL DEFAULT 'default', content_type TEXT, source_id TEXT, publication_id TEXT,
        channel TEXT NOT NULL DEFAULT '', metric_date TEXT NOT NULL, exposure INTEGER, reads INTEGER, interactions INTEGER,
        raw_json TEXT NOT NULL DEFAULT '{}', state TEXT NOT NULL DEFAULT 'confirmed', pending_reason TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS content_hub_feedback_work ON content_hub_feedback(content_type, source_id, channel, metric_date DESC);
      CREATE INDEX IF NOT EXISTS content_hub_feedback_state ON content_hub_feedback(state, created_at DESC);
    `);
    const now = Date.now();
    db.prepare('INSERT OR IGNORE INTO content_hub_settings(id,enabled,activated_at,updated_at) VALUES(1,1,?,?)').run(now, now);
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(67,datetime('now'))").run();
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
