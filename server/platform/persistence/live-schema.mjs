export function migrateLive(db) {
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS live_settings(id INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS collection_schedules(source_id INTEGER PRIMARY KEY, interval_sec INTEGER, next_due INTEGER, lease TEXT, until_ms INTEGER DEFAULT 0, failures INTEGER DEFAULT 0, success INTEGER, error TEXT, signature TEXT);
    CREATE INDEX IF NOT EXISTS schedule_due ON collection_schedules(next_due);
    CREATE TABLE IF NOT EXISTS collection_poll_runs(id INTEGER PRIMARY KEY, source_id INTEGER, started INTEGER, ended INTEGER, status TEXT, count INTEGER, changed INTEGER);
    CREATE TABLE IF NOT EXISTS collection_inbox(id INTEGER PRIMARY KEY, identity TEXT UNIQUE, source_id INTEGER, revision INTEGER, payload TEXT, digest TEXT, first_seen INTEGER, last_seen INTEGER, seen INTEGER, archived INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS collection_versions(item INTEGER, rev INTEGER, payload TEXT, created INTEGER, PRIMARY KEY(item,rev));
    CREATE TABLE IF NOT EXISTS collection_tag_jobs(item INTEGER, rev INTEGER, state TEXT, due INTEGER, attempts INTEGER DEFAULT 0, lease TEXT, profile TEXT, tags TEXT, error TEXT, PRIMARY KEY(item,rev));
    CREATE INDEX IF NOT EXISTS tags_due ON collection_tag_jobs(state,due);
    CREATE TABLE IF NOT EXISTS collection_budget(day TEXT PRIMARY KEY,calls INTEGER,tokens INTEGER);
    CREATE TABLE IF NOT EXISTS collection_imports(request TEXT PRIMARY KEY, digest TEXT, batch TEXT, result TEXT);
    CREATE TABLE IF NOT EXISTS collection_import_items(request TEXT,item INTEGER,rev INTEGER,hotspot INTEGER,PRIMARY KEY(request,item,rev));
    CREATE INDEX IF NOT EXISTS live_history ON collection_import_items(item,rev);
    INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(51,datetime('now'));
    COMMIT;`);
}

// v52：按 (inbox, revision, profile_signature) 建标签任务键，并补齐调度/观测/快照字段。
export function migrateLiveV2(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
    const add = (table, column, definition) => {
      if (!columns(table).has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    };
    add('collection_schedules', 'paused_reason', "TEXT NOT NULL DEFAULT ''");
    add('collection_schedules', 'etag', "TEXT NOT NULL DEFAULT ''");
    add('collection_schedules', 'last_modified', "TEXT NOT NULL DEFAULT ''");
    add('collection_schedules', 'last_count', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_schedules', 'last_changed', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_schedules', 'last_filtered', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_schedules', 'last_truncated', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_schedules', 'possibly_missed', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_poll_runs', 'scheduled_for', 'INTEGER');
    add('collection_poll_runs', 'delay_ms', 'INTEGER');
    add('collection_poll_runs', 'duration_ms', 'INTEGER');
    add('collection_poll_runs', 'filtered', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_poll_runs', 'truncated', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_poll_runs', 'possibly_missed', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_poll_runs', 'error_code', 'TEXT');
    add('collection_poll_runs', 'not_modified', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_inbox', 'canonical_url', 'TEXT');
    add('collection_inbox', 'is_baseline', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_inbox', 'archived_at', 'INTEGER');
    add('collection_imports', 'created_at', 'INTEGER');
    add('collection_import_items', 'snapshot', 'TEXT');
    add('collection_budget', 'input_tokens', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_budget', 'output_tokens', 'INTEGER NOT NULL DEFAULT 0');
    add('collection_budget', 'unknown_usage', 'INTEGER NOT NULL DEFAULT 0');

    const jobColumns = db.prepare('PRAGMA table_info(collection_tag_jobs)').all();
    const jobPrimaryKey = jobColumns.filter((column) => Number(column.pk) > 0).map((column) => column.name);
    if (!(jobPrimaryKey.length === 3 && jobPrimaryKey.includes('profile'))) {
      db.exec('DROP INDEX IF EXISTS tags_due');
      db.exec('ALTER TABLE collection_tag_jobs RENAME TO collection_tag_jobs_legacy');
      db.exec(`CREATE TABLE collection_tag_jobs(
        item INTEGER NOT NULL, rev INTEGER NOT NULL, profile TEXT NOT NULL DEFAULT '', state TEXT NOT NULL,
        due INTEGER NOT NULL DEFAULT 0, digest TEXT, attempts INTEGER NOT NULL DEFAULT 0, lease TEXT,
        tags TEXT, error TEXT, created INTEGER NOT NULL DEFAULT 0, finished INTEGER, usage TEXT,
        PRIMARY KEY(item, rev, profile))`);
      db.exec(`INSERT OR IGNORE INTO collection_tag_jobs(item,rev,profile,state,due,digest,attempts,lease,tags,error,created,finished)
        SELECT item,rev,COALESCE(profile,''),state,COALESCE(due,0),NULL,COALESCE(attempts,0),lease,tags,error,
          COALESCE(due,0),CASE WHEN state='done' THEN due ELSE NULL END
        FROM collection_tag_jobs_legacy`);
      db.exec('DROP TABLE collection_tag_jobs_legacy');
    }
    db.exec(`CREATE INDEX IF NOT EXISTS tags_due ON collection_tag_jobs(state,due,profile);
      CREATE INDEX IF NOT EXISTS inbox_canonical ON collection_inbox(canonical_url);
      CREATE INDEX IF NOT EXISTS inbox_list ON collection_inbox(archived,first_seen,id);
      INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(52,datetime('now'));
    `);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// v53：认证/配置失效暂停需要记录“失败时的配置签名”，首次采集就失败时也要能暂停。
export function migrateLiveV3(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(collection_schedules)').all().map((column) => column.name));
    if (!columns.has('paused_signature')) db.exec("ALTER TABLE collection_schedules ADD COLUMN paused_signature TEXT NOT NULL DEFAULT ''");
    db.exec("INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(53,datetime('now'))");
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
