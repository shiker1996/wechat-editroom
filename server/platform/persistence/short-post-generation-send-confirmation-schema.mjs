// 迁移 66：将服务商、实际模型名、提示词版本/哈希与输入/上下文摘要组成统一的发送确认 hash，随任务快照保存。
export function migrateShortPostGenerationSendConfirmation(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const batchColumns = db.prepare('PRAGMA table_info(short_post_generation_batches)').all().map((column) => column.name);
    if (!batchColumns.includes('prompt_hash')) db.exec("ALTER TABLE short_post_generation_batches ADD COLUMN prompt_hash TEXT NOT NULL DEFAULT ''");
    const taskColumns = db.prepare('PRAGMA table_info(short_post_generation_tasks)').all().map((column) => column.name);
    if (!taskColumns.includes('prompt_version')) db.exec("ALTER TABLE short_post_generation_tasks ADD COLUMN prompt_version TEXT NOT NULL DEFAULT ''");
    if (!taskColumns.includes('prompt_hash')) db.exec("ALTER TABLE short_post_generation_tasks ADD COLUMN prompt_hash TEXT NOT NULL DEFAULT ''");
    if (!taskColumns.includes('send_confirmation_hash')) db.exec("ALTER TABLE short_post_generation_tasks ADD COLUMN send_confirmation_hash TEXT NOT NULL DEFAULT ''");
    db.exec("INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(66,datetime('now'))");
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
