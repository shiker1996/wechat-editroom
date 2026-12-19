let savepointSequence = 0;
export class OpportunityRepository {
  constructor(db) { this.db = db; }
  get(sql, ...params) { return this.db.prepare(sql).get(...params); }
  all(sql, ...params) { return this.db.prepare(sql).all(...params); }
  run(sql, ...params) {
    if (!this.statements) return this.db.prepare(sql).run(...params);
    if (!this.statements.has(sql)) this.statements.set(sql, this.db.prepare(sql));
    return this.statements.get(sql).run(...params);
  }
  tx(fn) {
    const name = `opportunity_${++savepointSequence}`;
    this.db.exec(`SAVEPOINT ${name}`);
    const previous = this.statements;
    this.statements = new Map();
    try { const result = fn(); this.db.exec(`RELEASE ${name}`); return result; }
    catch (error) { try { this.db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`); } catch {} throw error; }
    finally { this.statements = previous; }
  }
}
