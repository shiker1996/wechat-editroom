// 迁移 56：研究执行、预算账本与冻结榜单快照所需的最小增量。
export function migrateOpportunityExecution(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
    const add = (table, column, definition) => { if (!columns(table).has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`); };
    add('research_plans', 'request_id', 'TEXT');
    add('research_plans', 'result_json', "TEXT NOT NULL DEFAULT '{}'");
    add('event_research_tasks', 'pool', "TEXT NOT NULL DEFAULT 'manual'");
    add('event_research_tasks', 'due_at', 'INTEGER NOT NULL DEFAULT 0');
    add('event_research_tasks', 'provider', "TEXT NOT NULL DEFAULT ''");
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS research_plans_request ON research_plans(request_id) WHERE request_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS event_research_tasks_due ON event_research_tasks(status,due_at,lease_until);
      CREATE TABLE IF NOT EXISTS opportunity_snapshots (
        snapshot_key TEXT PRIMARY KEY, account_id TEXT NOT NULL DEFAULT 'default', board TEXT NOT NULL, as_of TEXT NOT NULL,
        created_at INTEGER NOT NULL, payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS opportunity_snapshots_asof ON opportunity_snapshots(board,as_of);
      CREATE TABLE IF NOT EXISTS opportunity_cache (
        cache_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(56,datetime('now'));
    `);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
