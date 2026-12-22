import { getCredentialFields } from '../tools/remote-credentials.mjs';

export async function probeModelConnection({ root, connections, id, fetchImpl = fetch }) {
  const connection = connections?.[id];
  if (!connection) return { status: 404, code: 'CONNECTION_NOT_FOUND', error: '供应商连接不存在。' };
  const apiKey = getCredentialFields(root, `model-connection-${id}`, ['apiKey']).apiKey;
  if (!connection.baseUrl || !apiKey)
    return { status: 409, code: 'CONNECTION_NOT_CONFIGURED', error: '请先填写供应商 API 地址和 API Key 并保存。' };
  let url;
  try {
    url = new URL(connection.baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
    url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses)$/i, '') + '/models';
    url.search = '';
    url.hash = '';
  } catch {
    return { status: 400, code: 'CONNECTION_URL_INVALID', error: '供应商 API 地址无效。' };
  }
  try {
    const response = await fetchImpl(url, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(15000), redirect: 'error' });
    if ([404, 405, 501].includes(response.status))
      return { status: 200, code: 'MODEL_LIST_UNSUPPORTED', supported: false, message: '供应商未提供模型列表接口。请添加模型后测试模型连接。' };
    if ([401, 403].includes(response.status))
      return { status: 409, code: 'CONNECTION_AUTH_FAILED', error: '供应商拒绝认证，请检查 API Key 和访问权限。' };
    if (!response.ok) return { status: 502, code: 'CONNECTION_HTTP_ERROR', error: `供应商返回 HTTP ${response.status}，请检查 API 地址与服务状态。` };
    let data;
    try { data = await response.json(); } catch {}
    if (!Array.isArray(data?.data)) return { status: 200, code: 'MODEL_LIST_UNSUPPORTED', supported: false, message: '接口未返回兼容的模型列表，请添加模型后测试连接。' };
    return { status: 200, supported: true, message: '供应商连接正常。', modelCount: data.data.length };
  } catch {
    return { status: 502, code: 'CONNECTION_NETWORK_ERROR', error: '无法连接供应商，请检查网络、API 地址或服务状态。' };
  }
}
