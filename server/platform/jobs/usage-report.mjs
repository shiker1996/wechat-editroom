// Aggregate before returning to HTTP. Never return inputs, digests, file paths or output text.
export function usageReport({ calls, documents, sources }) {
  const titles = new Map();
  for (const doc of documents) {
    const key = JSON.stringify([doc.batch_id, doc.candidate_row_id]);
    if (!titles.has(key)) titles.set(key, doc);
  }
  const scopes = new Map(), seen = new Set();
  for (const call of calls) {
    const daily = call.candidate_row_id == null && call.purpose.startsWith('daily-');
    const article = daily || call.candidate_row_id != null;
    const key = JSON.stringify([call.batch_id, call.candidate_row_id, daily]);
    if (!scopes.has(key)) {
      const doc = article && titles.get(JSON.stringify([call.batch_id, call.candidate_row_id]));
      scopes.set(key, { batch: call.batch_id, candidate: call.candidate_row_id,
        title: doc?.title || (daily ? '早报' : article ? '候选 #' + call.candidate_row_id : '批次及未归属调用'),
        feedback: doc?.published_date ? { date: doc.published_date, reads: doc.reads, shares: doc.shares, follows: doc.follows_after_read } : null,
        groups: new Map() });
    }
    const groups = scopes.get(key).groups;
    const stage = call.stage_id || call.purpose;
    const groupKey = JSON.stringify([stage, call.provider, call.model]);
    if (!groups.has(groupKey)) groups.set(groupKey, {
      stage, provider: call.provider, model: call.model, calls: 0, failed: 0, ms: 0,
      input: 0, output: 0, unknown: 0, estimatedInput: 0, repeats: 0, comparable: 0,
    });
    const group = groups.get(groupKey);
    group.calls++;
    group.ms += call.latency_ms;
    if (call.status !== 'completed') group.failed++;
    if (call.prompt_tokens == null || call.completion_tokens == null || !(call.prompt_tokens + call.completion_tokens)) {
      group.unknown++;
      group.estimatedInput += call.estimated_input_tokens || 0;
    } else {
      group.input += call.prompt_tokens;
      group.output += call.completion_tokens;
    }
    if (call.digest && call.status === 'completed') {
      group.comparable++;
      const signature = JSON.stringify([key, groupKey, call.purpose, call.digest]);
      if (seen.has(signature)) group.repeats++;
      seen.add(signature);
    }
  }
  return { count: calls.length, scopes: Array.from(scopes.values(), scope => ({ ...scope, groups: [...scope.groups.values()] })),
    sources: sources.map(({ source_key, ...summary }) => summary) };
}
