// 迁移 58：统一素材中心（不可变版本、来源引用、受控文件、权利、素材集、交付清单、使用记录与复核）。
export function migrateMaterialLibrary(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS library_materials (
        id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, kind TEXT NOT NULL, current_rev INTEGER NOT NULL DEFAULT 1,
        favorite INTEGER NOT NULL DEFAULT 0, archived_at INTEGER, row_version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS library_materials_list ON library_materials(account_id,archived_at,updated_at DESC,id DESC);
      CREATE TABLE IF NOT EXISTS library_revisions (
        material_id INTEGER NOT NULL, rev INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', excerpt TEXT NOT NULL DEFAULT '', content_hash TEXT NOT NULL,
        snapshot_json TEXT NOT NULL DEFAULT '{}', evidence_level TEXT NOT NULL DEFAULT 'unknown', blob_id TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(material_id,rev)
      );
      CREATE TABLE IF NOT EXISTS library_origins (
        id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, origin_kind TEXT NOT NULL, origin_id TEXT NOT NULL, origin_rev TEXT NOT NULL DEFAULT '',
        anchor_hash TEXT NOT NULL DEFAULT '', material_id INTEGER NOT NULL, rev INTEGER NOT NULL, role TEXT NOT NULL DEFAULT 'source', created_at INTEGER NOT NULL,
        UNIQUE(account_id,origin_kind,origin_id,origin_rev,anchor_hash,material_id,rev)
      );
      CREATE INDEX IF NOT EXISTS library_origins_lookup ON library_origins(account_id,origin_kind,origin_id,origin_rev,anchor_hash);
      CREATE INDEX IF NOT EXISTS library_origins_material ON library_origins(material_id);
      CREATE TABLE IF NOT EXISTS library_tags (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, name TEXT NOT NULL, display_name TEXT NOT NULL, UNIQUE(account_id,name));
      CREATE TABLE IF NOT EXISTS library_tag_links (material_id INTEGER NOT NULL, tag_id INTEGER NOT NULL, PRIMARY KEY(material_id,tag_id));
      CREATE TABLE IF NOT EXISTS library_blobs (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL, width INTEGER, height INTEGER,
        storage_key TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'ready', created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS library_blobs_dedupe ON library_blobs(account_id,digest,size);
      CREATE TABLE IF NOT EXISTS library_rights (
        id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, material_id INTEGER NOT NULL, rev INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'unknown',
        scope TEXT NOT NULL DEFAULT '', attribution TEXT NOT NULL DEFAULT '', evidence_ref TEXT NOT NULL DEFAULT '', valid_from INTEGER, valid_until INTEGER,
        note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS library_rights_material ON library_rights(material_id,rev,id DESC);
      CREATE TABLE IF NOT EXISTS library_sets (
        id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', current_rev INTEGER NOT NULL DEFAULT 1,
        row_version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS library_set_revisions (
        set_id INTEGER NOT NULL, rev INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, PRIMARY KEY(set_id,rev)
      );
      CREATE TABLE IF NOT EXISTS library_set_members (
        id INTEGER PRIMARY KEY AUTOINCREMENT, set_id INTEGER NOT NULL, set_rev INTEGER NOT NULL, position INTEGER NOT NULL, material_id INTEGER NOT NULL,
        revision INTEGER NOT NULL, role TEXT NOT NULL DEFAULT 'background', note TEXT NOT NULL DEFAULT '', caption TEXT NOT NULL DEFAULT '',
        UNIQUE(set_id,set_rev,position)
      );
      CREATE TABLE IF NOT EXISTS library_manifests (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL, request_id TEXT, target_kind TEXT NOT NULL, target_id TEXT NOT NULL, target_revision TEXT NOT NULL DEFAULT '',
        set_id INTEGER, set_rev INTEGER, previous_manifest_id TEXT, status TEXT NOT NULL DEFAULT 'bound', snapshot_json TEXT NOT NULL DEFAULT '{}',
        preview_hash TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS library_manifests_request ON library_manifests(account_id,request_id) WHERE request_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS library_manifest_items (
        manifest_id TEXT NOT NULL, position INTEGER NOT NULL, member_id INTEGER, material_id INTEGER NOT NULL, revision INTEGER NOT NULL,
        role TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', caption TEXT NOT NULL DEFAULT '', usage TEXT NOT NULL DEFAULT 'selected',
        snapshot_json TEXT NOT NULL DEFAULT '{}', rights_snapshot_json TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(manifest_id,position)
      );
      CREATE TABLE IF NOT EXISTS library_usages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, manifest_id TEXT NOT NULL, material_id INTEGER NOT NULL, revision INTEGER NOT NULL,
        target_kind TEXT NOT NULL, target_id TEXT NOT NULL, location TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'bound', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS library_usages_material ON library_usages(material_id,revision);
      CREATE INDEX IF NOT EXISTS library_usages_target ON library_usages(target_kind,target_id);
      CREATE TABLE IF NOT EXISTS library_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, material_id INTEGER NOT NULL, manifest_id TEXT, target_kind TEXT, target_id TEXT,
        reason TEXT NOT NULL, risk TEXT NOT NULL DEFAULT 'medium', status TEXT NOT NULL DEFAULT 'open', resolution TEXT NOT NULL DEFAULT '',
        trigger_kind TEXT NOT NULL DEFAULT '', trigger_rev TEXT NOT NULL DEFAULT '', dedupe_key TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE(account_id,dedupe_key)
      );
      CREATE INDEX IF NOT EXISTS library_reviews_status ON library_reviews(account_id,status,id DESC);
      CREATE TABLE IF NOT EXISTS library_operations (
        account_id TEXT NOT NULL, request_key TEXT NOT NULL, operation TEXT NOT NULL, params_hash TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(account_id,request_key)
      );
      CREATE TABLE IF NOT EXISTS library_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', payload_json TEXT NOT NULL DEFAULT '{}',
        attempts INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(58,datetime('now'));
    `);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
