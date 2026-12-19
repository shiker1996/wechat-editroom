import { extractLibraryReferenceBlocks, stripLibraryReferenceBlocks } from '../../shared/domain/library-reference-block.mjs';

// 迁移 59/60：素材绑定独立存储；图文故事板与文章文档都使用 library_bindings_json，不写入正文。
// 迁移 60 同时把旧版追加在文章正文中的“素材引用”单标记区块安全搬移到 library_bindings_json。
export function migrateMaterialBinding(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const editorialColumns = new Set(db.prepare('PRAGMA table_info(card_editorial_sessions)').all().map((column) => column.name));
    if (!editorialColumns.has('library_bindings_json')) db.exec("ALTER TABLE card_editorial_sessions ADD COLUMN library_bindings_json TEXT NOT NULL DEFAULT '[]'");
    const documentColumns = new Set(db.prepare('PRAGMA table_info(documents)').all().map((column) => column.name));
    if (!documentColumns.has('library_bindings_json')) db.exec("ALTER TABLE documents ADD COLUMN library_bindings_json TEXT NOT NULL DEFAULT '[]'");
    // 历史单标记区块：只识别旧版生成的固定结构，遇到“## 结论”等任何新增正文立即停止，不吞正文。
    const legacy = db.prepare("SELECT id,content,library_bindings_json FROM documents WHERE content LIKE '%<!-- library-manifest:%'").all();
    const update = db.prepare('UPDATE documents SET content=?, library_bindings_json=? WHERE id=?');
    for (const row of legacy) {
      const blocks = extractLibraryReferenceBlocks(row.content);
      if (!blocks.length) continue;
      const existing = (() => { try { return JSON.parse(row.library_bindings_json || '[]'); } catch { return []; } })();
      const bindings = [...existing, ...blocks.map((block) => ({ manifestId: block.manifestId, targetKind: 'article', items: [], legacy: true, raw: block.raw, boundAt: null }))];
      update.run(stripLibraryReferenceBlocks(row.content), JSON.stringify(bindings), row.id);
    }
    db.exec("INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(59,datetime('now'))");
    db.exec("INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(60,datetime('now'))");
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
