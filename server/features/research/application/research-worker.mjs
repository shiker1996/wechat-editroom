import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { openWorkbenchDatabase } from '../../../platform/persistence/database.mjs';
import { OpportunityRepository } from '../../../platform/persistence/repositories/opportunity-repository.mjs';
import { TrackedEventRepository } from '../../../platform/persistence/repositories/tracked-event-repository.mjs';
import { OpportunityService } from './opportunity-service.mjs';
import { TrackedEventService } from './tracked-event-service.mjs';

// Keep CPU-heavy indexing and ranking off the HTTP event loop. The worker opens
// an already migrated DB, never a second Store, scheduler or model gateway.
export function createResearchWorker(dbPath, workspaceRoot, onAnalysisError = () => {}) {
  let worker, sequence = 0, closed = false;
  const pending = new Map();
  function start() {
    const thread = new Worker(new URL(import.meta.url), { workerData: { dbPath, workspaceRoot } });
    const fail = (error) => {
      if (worker !== thread) return;
      worker = null;
      for (const job of pending.values()) job.reject(error);
      pending.clear();
    };
    thread.on('error', fail);
    thread.on('exit', code => fail(new Error(`研究工作线程已退出（${code}）`)));
    thread.on('message', ({ id, result, error, analysisError }) => {
      const job = pending.get(id);
      if (!job) return;
      pending.delete(id);
      onAnalysisError(analysisError);
      if (error) job.reject(Object.assign(new Error(error.message), error));
      else job.resolve(result);
    });
    return thread;
  }
  function call(method, ...args) {
    if (closed) return Promise.reject(new Error('研究工作线程已关闭'));
    worker ??= start();
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      worker.postMessage({ id, method, args });
      pending.set(id, { resolve, reject });
    });
  }
  return {
    listOpportunities: options => call('list', options),
    opportunityDetail: (id, options) => call('detail', id, options),
    maintain: () => call('maintain'),
    refresh: () => call('refresh'),
    async close() {
      closed = true;
      if (!worker) return;
      const stopped = new Promise(resolve => worker.once('exit', resolve));
      worker.postMessage({ method: 'close' });
      await stopped;
    },
  };
}

if (!isMainThread && workerData?.dbPath) {
  const db = openWorkbenchDatabase(workerData.dbPath);
  const store = { repositories: {
    trackedEvents: new TrackedEventRepository(db),
    opportunities: new OpportunityRepository(db),
  } };
  const tracked = new TrackedEventService({ store });
  const opportunities = new OpportunityService({ store, trackedEvents: tracked, config: { workspaceRoot: workerData.workspaceRoot } });
  opportunities.keepHot = true;
  let closing = false;
  const methods = {
    list: options => opportunities.listOpportunities(options),
    detail: (id, options) => opportunities.opportunityDetail(id, options),
    refresh() {
      const { persisted, persistenceWarning } = opportunities.analyzeAll();
      return { persisted, persistenceWarning };
    },
    async maintain() {
      tracked.enqueueBackfill({ limit: 100 });
      // Never yield inside an event transaction. Let interactive reads run
      // between jobs instead of waiting for all 30 matches.
      for (let i = 0; i < 30; i++) {
        await yieldTurn();
        if (closing) break;
        const { done, waiting, failed } = tracked.processJobs({ limit: 1 });
        if (!done && !waiting && !failed) break;
      }
    },
  };
  parentPort.on('message', async ({ id, method, args }) => {
    if (method === 'close') {
      closing = true;
      db.close();
      parentPort.close();
      return;
    }
    try {
      const result = await methods[method](...args);
      parentPort.postMessage({ id, result, analysisError: opportunities.lastAnalysisError });
    } catch (error) {
      parentPort.postMessage({ id, error: { message: error.message, status: error.status, code: error.code }, analysisError: opportunities.lastAnalysisError });
    }
  });
}
