// Only concurrent, identical tagging requests share a promise. Never retain completed responses.
const inflight = new WeakMap();
export async function completeTagRequest(gateway, input, force, onProgress) {
  if (force || input.signal) return gateway.complete(input);
  let requests = inflight.get(gateway);
  if (!requests) inflight.set(gateway, requests = new Map());
  const key = JSON.stringify(input);
  if (requests.has(key)) {
    onProgress?.('相同打标请求正在执行，复用本次结果');
    return structuredClone(await requests.get(key));
  }
  const pending = gateway.complete(input);
  requests.set(key, pending);
  try { return await pending; }
  finally { requests.delete(key); }
}
