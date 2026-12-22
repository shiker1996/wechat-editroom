const WINDOWS = Object.freeze({ minute: 60_000, hour: 3_600_000, day: 86_400_000 });

/**
 * Radar has no model-call budget gate. This meter only reserves an audit row
 * before each actual gateway call and records whether that call completed.
 */
export class RadarModelUsage {
  constructor(db, { now = Date.now } = {}) {
    this.db = db;
    this.now = now;
  }

  usage(at = this.now()) {
    const read = this.db.prepare('SELECT count(*) AS n FROM radar_ai_calls WHERE created_at > ?');
    return Object.fromEntries(Object.entries(WINDOWS).map(([key, span]) => [key, read.get(at - span).n]));
  }

  async complete(input, invoke) {
    const at = this.now();
    const result = this.db.prepare('INSERT INTO radar_ai_calls(purpose,created_at,status) VALUES(?,?,?)')
      .run(String(input.purpose || ''), at, 'pending');
    const id = Number(result.lastInsertRowid);
    try {
      const output = await invoke();
      this.db.prepare('UPDATE radar_ai_calls SET status=? WHERE id=?').run('completed', id);
      return output;
    } catch (error) {
      this.db.prepare('UPDATE radar_ai_calls SET status=? WHERE id=?').run('failed', id);
      throw error;
    }
  }
}
