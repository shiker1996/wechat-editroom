let savepointSequence = 0;
export class ShortPostRepository {
  constructor(db) { this.db = db; }
  get(sql, ...params) { return this.db.prepare(sql).get(...params); }
  all(sql, ...params) { return this.db.prepare(sql).all(...params); }
  run(sql, ...params) { return this.db.prepare(sql).run(...params); }
  tx(fn) {
    const name = `short_post_${++savepointSequence}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try { const result = fn(); this.db.exec(`RELEASE ${name}`); return result; }
    catch (error) { try { this.db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`); } catch {} throw error; }
  }
}
