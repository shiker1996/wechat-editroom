import path from 'node:path';

import { collectWeiboHot, testWeiboHot } from './collector.mjs';
import { ok } from './result.mjs';

export function createAdapter({ config = {}, onProgress = () => {}, fetchImpl = fetch, now, sleep } = {}) {
    const baseUrl = config?.rsshub?.baseUrl || 'http://127.0.0.1:1200';
    const workspaceRoot = config?.workspaceRoot || process.cwd();
    const stateFile = path.join(workspaceRoot, 'data', 'plugin-runtime', 'weibo-hot-collector', 'state.json');
    const options = {
        baseUrl,
        stateFile,
        onProgress,
        fetchImpl,
        ...(now ? { now } : {}),
        ...(sleep ? { sleep } : {}),
    };
    return {
        test: (source = {}) => testWeiboHot(source, options),
        collect: async (source = {}, context = {}) => {
            const result = await collectWeiboHot(source, {
                ...options,
                budgetMs: Math.min(Number(context?.limits?.timeoutMs) || 285000, 285000),
            });
            return ok(result.items, result.provenance, result.warnings);
        },
    };
}
