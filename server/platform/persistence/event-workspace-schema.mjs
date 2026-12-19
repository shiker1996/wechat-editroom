// 迁移 68：事件直接创作工作区。一个事件对应一篇“文章”或一份“图文”，与包含多个内容的旧“批次”区分；内部复用旧批次容器但标记为 event_workspace，不作为普通批次展示。
export function migrateEventWorkspaces(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS event_workspaces (
        id TEXT PRIMARY KEY, event_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('article','social_cards')),
        channel TEXT NOT NULL DEFAULT 'wechat', batch_id TEXT NOT NULL UNIQUE, candidate_row_id INTEGER, candidate_id TEXT NOT NULL DEFAULT '',
        hotspot_ids_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'draft', title TEXT NOT NULL DEFAULT '',
        request_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS event_workspaces_event ON event_workspaces(event_id, created_at DESC);
      INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(68,datetime('now'));
    `);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

// 迁移 69：事件工作草稿补充来源报告与聚合来源字段，用于报告→单事件草稿与统一创作记录。
export function migrateEventWorkspaceOrigins(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(event_workspaces)').all().map((row) => row.name));
    if (!columns.has('report_id')) db.exec('ALTER TABLE event_workspaces ADD COLUMN report_id TEXT');
    if (!columns.has('event_ids_json')) db.exec("ALTER TABLE event_workspaces ADD COLUMN event_ids_json TEXT NOT NULL DEFAULT '[]'");
    if (!columns.has('mode')) db.exec("ALTER TABLE event_workspaces ADD COLUMN mode TEXT NOT NULL DEFAULT 'single'");
    db.exec('INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(69,datetime(\'now\'))');
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
