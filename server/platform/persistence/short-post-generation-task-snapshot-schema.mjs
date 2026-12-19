// 迁移 65：为每个生成任务保存实际发送给模型的输入快照与预览 hash，确保预览、创建、执行、重试使用同一份已确认内容。
export function migrateShortPostGenerationTaskSnapshot(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const batchColumns = db.prepare('PRAGMA table_info(short_post_generation_batches)').all().map((column) => column.name);
    if (!batchColumns.includes('preview_hash')) db.exec("ALTER TABLE short_post_generation_batches ADD COLUMN preview_hash TEXT NOT NULL DEFAULT ''");
    const taskColumns = db.prepare('PRAGMA table_info(short_post_generation_tasks)').all().map((column) => column.name);
    if (!taskColumns.includes('model_input_json')) db.exec("ALTER TABLE short_post_generation_tasks ADD COLUMN model_input_json TEXT NOT NULL DEFAULT ''");
    if (!taskColumns.includes('context_json')) db.exec("ALTER TABLE short_post_generation_tasks ADD COLUMN context_json TEXT NOT NULL DEFAULT ''");
    if (!taskColumns.includes('input_hash')) db.exec("ALTER TABLE short_post_generation_tasks ADD COLUMN input_hash TEXT NOT NULL DEFAULT ''");
    db.exec("INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(65,datetime('now'))");
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
