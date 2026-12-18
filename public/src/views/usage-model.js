export const modelKey = row => JSON.stringify([row.provider, row.model]);

export function summarizeUsage(scopes, rates = {}) {
  const grouped = new Map();
  const total = { calls: 0, failed: 0, ms: 0, input: 0, output: 0, estimatedInput: 0,
    unknown: 0, repeats: 0, comparable: 0, priced: 0, cost: 0 };
  for (const scope of scopes) for (const row of scope.groups) {
    const key = JSON.stringify([row.stage, modelKey(row)]);
    if (!grouped.has(key)) grouped.set(key, { ...row, ...Object.fromEntries(Object.keys(total).map(k => [k, 0])) });
    const rate = rates[modelKey(row)];
    const priced = Array.isArray(rate) && rate.length === 2 && rate.every(n => Number.isFinite(n) && n >= 0);
    const values = { ...row, priced: priced ? row.calls - row.unknown : 0,
      cost: priced ? (rate[0] * row.input + rate[1] * row.output) / 1e6 : 0 };
    for (const field of Object.keys(total)) {
      grouped.get(key)[field] += values[field];
      total[field] += values[field];
    }
  }
  return { total, rows: [...grouped.values()].sort((a,b) => b.ms - a.ms) };
}
