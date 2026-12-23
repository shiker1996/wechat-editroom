const KINDS = Object.freeze(['analyze', 'evaluate']);
const RETRY_DELAYS = Object.freeze([2000, 15000, 60000]);

function messageOf(error) {
  return String(error?.message || error || '未知错误').slice(0, 500);
}

const CONTENT_MODERATION_PATTERN = /DataInspectionFailed|Output data may contain inappropriate content|content[\s_-]*(?:filter|policy|moderation|inspection)|inappropriate content|内容(?:过滤|审核|安全)|敏感内容|违规内容/i;

export function isContentModerationError(error) {
  return CONTENT_MODERATION_PATTERN.test(`${error?.code || ''} ${messageOf(error)}`);
}

function resultJson(value) {
  try { return JSON.stringify(value ?? {}); } catch { return '{}'; }
}

function publicJob(row) {
  if (!row) return null;
  let result = {};
  try { result = JSON.parse(row.result_json || '{}'); } catch {}
  return {
    id: row.id, kind: row.kind, reason: row.reason, status: row.status,
    attempts: row.attempts, maxAttempts: row.max_attempts, error: row.error || '',
    createdAt: row.created_at, availableAt: row.available_at, startedAt: row.started_at,
    finishedAt: row.finished_at, result,
  };
}

/**
 * Persistent single-consumer queue for radar inference.
 * Producers only enqueue durable jobs. The consumer claims one job at a time,
 * retries transient/model failures with backoff and survives process restarts.
 */
export class RadarInferenceQueue {
  constructor(db, { now = Date.now, handlers = {}, logger = console, maxAttempts = 3 } = {}) {
    this.db = db;
    this.now = now;
    this.handlers = handlers;
    this.logger = logger;
    this.maxAttempts = Math.max(1, Number(maxAttempts) || 3);
    this.started = false;
    this.consuming = false;
    this.current = null;
    this.wakeTimer = null;
    this.kickScheduled = false;
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.recover();
    this.kick();
  }

  stop() {
    this.started = false;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = null;
  }

  recover() {
    const now = this.now();
    const running = this.db.prepare("SELECT * FROM radar_inference_jobs WHERE status='running' ORDER BY id").all();
    const update = this.db.prepare(`UPDATE radar_inference_jobs SET status=?,available_at=?,started_at=NULL,finished_at=?,
      attempts=?,error=? WHERE id=? AND status='running'`);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const job of running) {
        const successor = this.db.prepare("SELECT id FROM radar_inference_jobs WHERE kind=? AND status='queued' LIMIT 1").get(job.kind);
        if (successor) {
          update.run('failed', job.available_at, now, job.attempts, '服务退出时任务被中断；已有后续排队任务继续处理', job.id);
        } else {
          update.run('queued', now, null, Math.max(0, Number(job.attempts || 0) - 1), '服务退出时任务被中断，已重新排队', job.id);
        }
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  enqueue(kind, { reason = 'manual' } = {}) {
    if (!KINDS.includes(kind)) throw new Error('未知的雷达分析任务类型');
    const now = this.now();
    let existing = this.db.prepare("SELECT * FROM radar_inference_jobs WHERE kind=? AND status='queued' LIMIT 1").get(kind);
    let deduplicated = !!existing;
    if (existing && reason === 'manual' && Number(existing.available_at) > now) {
      this.db.prepare("UPDATE radar_inference_jobs SET available_at=?,reason=? WHERE id=?").run(now, reason, existing.id);
      existing = this.db.prepare('SELECT * FROM radar_inference_jobs WHERE id=?').get(existing.id);
    }
    if (!existing) {
      const inserted = this.db.prepare(`INSERT INTO radar_inference_jobs(kind,reason,status,max_attempts,available_at,created_at)
        VALUES(?,?,'queued',?,?,?)`).run(kind, String(reason || 'manual').slice(0, 80), this.maxAttempts, now, now);
      existing = this.db.prepare('SELECT * FROM radar_inference_jobs WHERE id=?').get(Number(inserted.lastInsertRowid));
      deduplicated = false;
    }
    this.kick();
    return { deduplicated, job: publicJob(existing) };
  }

  kick() {
    if (!this.started || this.consuming) return;
    const next = this.db.prepare("SELECT MIN(available_at) AS next FROM radar_inference_jobs WHERE status='queued'").get()?.next;
    if (next == null) return;
    const wait = Math.max(0, Number(next) - this.now());
    if (wait > 0) {
      this.scheduleWake(wait);
      return;
    }
    if (this.kickScheduled) return;
    this.kickScheduled = true;
    setImmediate(() => {
      this.kickScheduled = false;
      this.consume().catch(error => this.logger.error('[radar-queue]', error?.message || error));
    });
  }

  scheduleWake(waitMs) {
    if (!this.started || this.consuming) return;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      this.kick();
    }, Math.max(1, waitMs));
    this.wakeTimer.unref?.();
  }

  claim() {
    const now = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const job = this.db.prepare(`SELECT * FROM radar_inference_jobs WHERE status='queued' AND available_at<=?
        ORDER BY id LIMIT 1`).get(now);
      if (job) {
        this.db.prepare(`UPDATE radar_inference_jobs SET status='running',attempts=attempts+1,started_at=?,finished_at=NULL,
          error='',result_json='{}' WHERE id=? AND status='queued'`).run(now, job.id);
      }
      this.db.exec('COMMIT');
      return job ? { ...job, status: 'running', attempts: Number(job.attempts) + 1, started_at: now, error: '' } : null;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  complete(job, result) {
    this.db.prepare(`UPDATE radar_inference_jobs SET status='completed',finished_at=?,error='',result_json=? WHERE id=?`)
      .run(this.now(), resultJson(result), job.id);
    this.prune();
  }

  skip(job, error) {
    const message = '模型服务内容审核未通过，疑似含不适宜公开的内容';
    this.db.prepare(`UPDATE radar_inference_jobs SET status='completed',finished_at=?,error='',result_json=? WHERE id=?`)
      .run(this.now(), resultJson({ skipped: true, reason: 'content-moderation', message, detail: messageOf(error) }), job.id);
    this.logger.warn?.('[radar-queue]', `任务 #${job.id} 内容审核未通过，已跳过：${messageOf(error)}`);
    this.prune();
  }

  fail(job, error) {
    const now = this.now();
    const message = messageOf(error);
    const successor = this.db.prepare("SELECT id FROM radar_inference_jobs WHERE kind=? AND status='queued' LIMIT 1").get(job.kind);
    const retry = Number(job.attempts) < Number(job.max_attempts) && !successor;
    if (retry) {
      const delay = RETRY_DELAYS[Math.min(RETRY_DELAYS.length - 1, Math.max(0, Number(job.attempts) - 1))];
      this.db.prepare(`UPDATE radar_inference_jobs SET status='queued',available_at=?,started_at=NULL,finished_at=NULL,error=? WHERE id=?`)
        .run(now + delay, message, job.id);
    } else {
      this.db.prepare(`UPDATE radar_inference_jobs SET status='failed',finished_at=?,error=? WHERE id=?`)
        .run(now, successor ? `${message}；已有后续排队任务继续处理` : message, job.id);
      this.prune();
    }
  }

  prune(limit = 200) {
    this.db.prepare(`DELETE FROM radar_inference_jobs WHERE status IN ('completed','failed') AND id NOT IN (
      SELECT id FROM radar_inference_jobs WHERE status IN ('completed','failed') ORDER BY id DESC LIMIT ?
    )`).run(limit);
  }

  async consume() {
    if (!this.started || this.consuming) return;
    this.consuming = true;
    this.current = (async () => {
      while (this.started) {
        const job = this.claim();
        if (!job) break;
        try {
          const handler = this.handlers[job.kind];
          if (typeof handler !== 'function') throw new Error(`雷达分析消费者未注册：${job.kind}`);
          const result = await handler(job);
          this.complete(job, result);
          if (job.kind === 'analyze') {
            this.enqueue('evaluate', { reason: 'after-analyze' });
          } else if (result && Number(result.pending) > Number(result.evaluated)) {
            this.enqueue('evaluate', { reason: 'pending' });
          }
        } catch (error) {
          if (isContentModerationError(error)) this.skip(job, error);
          else this.fail(job, error);
        }
      }
    })();
    try {
      await this.current;
    } finally {
      this.current = null;
      this.consuming = false;
      if (this.started) this.kick();
    }
  }

  status() {
    const counts = Object.fromEntries(this.db.prepare('SELECT status,count(*) AS n FROM radar_inference_jobs GROUP BY status').all().map(row => [row.status, row.n]));
    const running = this.db.prepare("SELECT * FROM radar_inference_jobs WHERE status='running' ORDER BY id LIMIT 1").get();
    const queued = this.db.prepare("SELECT * FROM radar_inference_jobs WHERE status='queued' ORDER BY id LIMIT 10").all();
    const last = this.db.prepare("SELECT * FROM radar_inference_jobs WHERE status IN ('completed','failed') ORDER BY id DESC LIMIT 1").get();
    return {
      active: Boolean(running || queued.length), consuming: this.consuming,
      running: publicJob(running), queued: queued.map(publicJob), last: publicJob(last),
      counts: { queued: counts.queued || 0, running: counts.running || 0, completed: counts.completed || 0, failed: counts.failed || 0 },
    };
  }
}
