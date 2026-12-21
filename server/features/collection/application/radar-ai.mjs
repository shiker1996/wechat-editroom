const DEFAULT_LIMITS = Object.freeze({ minute: 120, hour: 600, day: 2000 });
const WINDOWS = Object.freeze({ minute: 60_000, hour: 3_600_000, day: 86_400_000 });

function limit(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

/**
 * Every actual radar model request reserves a row before the network call.
 * Rolling limits are deliberately count-based: they are predictable across
 * providers whose token prices differ, and the existing model_calls audit remains
 * the record of provider usage.
 */
export class RadarModelBudget {
  constructor(db, { now = Date.now, budget = {} } = {}) {
    this.db = db;
    this.now = now;
    this.limits = {
      minute: limit(budget.minute ?? budget.perMinute, DEFAULT_LIMITS.minute),
      hour: limit(budget.hour ?? budget.perHour, DEFAULT_LIMITS.hour),
      day: limit(budget.day ?? budget.perDay, DEFAULT_LIMITS.day),
    };
  }

  usage(at = this.now()) {
    const read = this.db.prepare('SELECT count(*) AS n FROM radar_ai_calls WHERE created_at > ?');
    return Object.fromEntries(Object.entries(WINDOWS).map(([key, span]) => [key, read.get(at - span).n]));
  }

  check(at = this.now()) {
    const used = this.usage(at);
    for (const key of ['minute', 'hour', 'day']) {
      if (used[key] >= this.limits[key]) {
        const labels = { minute: '每分钟', hour: '每小时', day: '每天' };
        throw Object.assign(new Error(`雷达模型调用已达到${labels[key]}预算上限（${this.limits[key]} 次）；可稍后重试或在 config.local.json 的 radar.budget 调整`), { code: 'RADAR_MODEL_BUDGET' });
      }
    }
    return used;
  }

  async complete(input, invoke) {
    const at = this.now();
    this.check(at);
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
