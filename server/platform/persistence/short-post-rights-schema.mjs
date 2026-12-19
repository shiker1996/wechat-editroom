// 迁移 62：素材权利增加结构化适用渠道（短帖目标）；旧自由文本 scope 仅作保守兼容判断，不推断跨平台授权。
export function migrateShortPostRights(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(library_rights)').all().map((column) => column.name));
    if (!columns.has('channels_json')) db.exec("ALTER TABLE library_rights ADD COLUMN channels_json TEXT NOT NULL DEFAULT '[]'");
    db.exec("INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(62,datetime('now'))");
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
