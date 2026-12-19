// 迁移 61：第五阶段多平台短帖（微头条/微博/X）独立草稿、不可变修订、来源、检查、导出与手动发布记录。
export function migrateShortPosts(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS short_post_projects (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, archived_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS short_post_projects_list ON short_post_projects(account_id,archived_at,updated_at DESC,id DESC);
      CREATE TABLE IF NOT EXISTS short_post_variants (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('toutiao_micro','weibo','x')), current_rev INTEGER NOT NULL DEFAULT 1,
        library_bindings_json TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL, UNIQUE(project_id,channel)
      );
      CREATE TABLE IF NOT EXISTS short_post_revisions (
        variant_id TEXT NOT NULL, rev INTEGER NOT NULL, body TEXT NOT NULL DEFAULT '', topics_json TEXT NOT NULL DEFAULT '[]', images_json TEXT NOT NULL DEFAULT '[]',
        source_ids_json TEXT NOT NULL DEFAULT '[]', manifest_ids_json TEXT NOT NULL DEFAULT '[]', content_hash TEXT NOT NULL, base_variant_id TEXT, base_rev INTEGER,
        edit_kind TEXT NOT NULL DEFAULT 'manual', created_at INTEGER NOT NULL, PRIMARY KEY(variant_id,rev)
      );
      CREATE TABLE IF NOT EXISTS short_post_sources (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, account_id TEXT NOT NULL, origin_kind TEXT NOT NULL, origin_id TEXT NOT NULL, origin_rev TEXT NOT NULL DEFAULT '',
        anchor_hash TEXT NOT NULL DEFAULT '', snapshot_json TEXT NOT NULL DEFAULT '{}', evidence_level TEXT NOT NULL DEFAULT 'reference', captured_at INTEGER NOT NULL,
        UNIQUE(project_id,origin_kind,origin_id,origin_rev,anchor_hash)
      );
      CREATE TABLE IF NOT EXISTS short_post_checks (
        variant_id TEXT NOT NULL, rev INTEGER NOT NULL, input_hash TEXT NOT NULL, rules_version TEXT NOT NULL, findings_json TEXT NOT NULL DEFAULT '[]', ack_json TEXT NOT NULL DEFAULT '[]',
        checked_at INTEGER NOT NULL, PRIMARY KEY(variant_id,rev)
      );
      CREATE TABLE IF NOT EXISTS short_post_exports (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL, variant_id TEXT NOT NULL, rev INTEGER NOT NULL, mode TEXT NOT NULL, request_id TEXT, snapshot_json TEXT NOT NULL DEFAULT '{}',
        digest TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'preparing', created_at INTEGER NOT NULL, copied_at INTEGER, UNIQUE(account_id,request_id)
      );
      CREATE TABLE IF NOT EXISTS short_post_publications (
        id TEXT PRIMARY KEY, export_id TEXT NOT NULL UNIQUE, confirmed_at INTEGER NOT NULL, platform_url TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', revoked_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS short_post_operations (
        account_id TEXT NOT NULL, operation TEXT NOT NULL, request_id TEXT NOT NULL, params_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'done', result_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL,
        PRIMARY KEY(account_id,operation,request_id)
      );
      CREATE INDEX IF NOT EXISTS short_post_sources_lookup ON short_post_sources(project_id,origin_kind,origin_id);
      CREATE INDEX IF NOT EXISTS short_post_exports_variant ON short_post_exports(variant_id,rev);
      INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(61,datetime('now'));
    `);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
