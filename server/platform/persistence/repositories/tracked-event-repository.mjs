// 全局事件索引的持久化入口。业务规则在 research/application 中，这里只负责 SQLite 访问与事务。
let savepointSequence = 0;
export class TrackedEventRepository {
  constructor(db) { this.db = db; }
  get(sql, ...params) { return this.db.prepare(sql).get(...params); }
  all(sql, ...params) { return this.db.prepare(sql).all(...params); }
  run(sql, ...params) { return this.db.prepare(sql).run(...params); }
  exec(sql) { this.db.exec(sql); }
  enqueueJob(kind, inputKey, payload = {}, now = Date.now()) {
    this.run(
      `INSERT OR IGNORE INTO event_jobs(kind,input_key,algorithm_version,payload_hash,state,due_at,payload_json,created_at,updated_at)
       VALUES(?,?,?,?, 'pending',0,?,?,?)`,
      kind, inputKey, 'tracked-v1', '', JSON.stringify(payload), now, now,
    );
    // 等待标签的旧任务在标签完成后重新可领取；已完成/重试中的任务保持原状态。
    this.run(
      "UPDATE event_jobs SET state='pending',due_at=0,updated_at=? WHERE kind=? AND input_key=? AND state='waiting_tags'",
      now, kind, inputKey,
    );
  }
  tx(fn) {
    const name = `tracked_event_${++savepointSequence}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try {
      const result = fn();
      this.db.exec(`RELEASE ${name}`);
      return result;
    } catch (error) {
      try { this.db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`); } catch {}
      throw error;
    }
  }
}
