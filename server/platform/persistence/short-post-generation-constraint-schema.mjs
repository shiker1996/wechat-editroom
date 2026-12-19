// 迁移 64：同一批次同一渠道同一时刻只能有一个活动生成任务（queued/running），防止重复点击重试产生多次模型调用。
export function migrateShortPostGenerationConstraint(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    // 若历史环境已存在重复活动任务，保留最早创建的一条，其余标 cancelled 以让唯一索引可建立（不删除历史记录）。
    const duplicates = db.prepare(`
      SELECT id,batch_id,channel FROM short_post_generation_tasks t
      WHERE t.state IN ('queued','running') AND EXISTS (
        SELECT 1 FROM short_post_generation_tasks earlier WHERE earlier.batch_id=t.batch_id AND earlier.channel=t.channel
          AND earlier.state IN ('queued','running') AND (earlier.created_at<t.created_at OR (earlier.created_at=t.created_at AND earlier.id<t.id))
      )
    `).all();
    for (const task of duplicates) db.prepare("UPDATE short_post_generation_tasks SET state='cancelled',error_code='DUPLICATE_ACTIVE_MIGRATION',lease_token=NULL,lease_until=0,updated_at=CAST(strftime('%s','now') AS INTEGER)*1000 WHERE id=?").run(task.id);
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS short_post_generation_active_task ON short_post_generation_tasks(batch_id,channel) WHERE state IN ('queued','running');
      INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(64,datetime('now'));
    `);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
