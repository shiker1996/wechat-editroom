// 迁移 57：研究预算账本独立记录联网搜索次数（与模型调用/Tokens 分开预留与结算）。
export function migrateOpportunitySearchBudget(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(research_usage_ledger)').all().map((column) => column.name));
    if (!columns.has('reserved_search_calls')) db.exec('ALTER TABLE research_usage_ledger ADD COLUMN reserved_search_calls INTEGER NOT NULL DEFAULT 0');
    if (!columns.has('settled_search_calls')) db.exec('ALTER TABLE research_usage_ledger ADD COLUMN settled_search_calls INTEGER NOT NULL DEFAULT 0');
    db.exec("INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(57,datetime('now'))");
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
