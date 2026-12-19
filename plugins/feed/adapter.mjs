import { collectFeedDetailed, testFeedSubscription } from './collector.mjs';
import { ok } from './result.mjs';

export function createAdapter({ onProgress = () => {}, configuration = {} } = {}) {
  return {
    test: (source) => testFeedSubscription(source.url),
    collect: async (source, context = {}) => {
      const result = await collectFeedDetailed(source, configuration, onProgress, undefined, { validators: context.httpValidators, signal: context.signal, liveInbox: context.liveInbox });
      return ok(result.items, { ...result.provenance });
    },
  };
}
