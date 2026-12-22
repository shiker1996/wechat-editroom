import { deleteModelProvider, saveModelProvider } from '../../integrations/model-provider-settings.mjs';
import { probeModelConnection } from '../../llm/model-connection-probe.mjs';

export function modelTestReadiness(list, requested) {
  const id = String(requested || list?.defaultProvider || '').trim();
  const provider = (list?.providers || []).find(item => item.name === id);
  if (!id || !provider || !String(provider.model || '').trim())
    return { code: 'MODEL_NOT_CONFIGURED', error: '尚未配置模型。请先添加供应商连接和模型并保存。' };
  if (provider.enabled === false)
    return { code: 'MODEL_DISABLED', error: '该模型已停用。请先启用并保存，再测试连接。' };
  if (!provider.configured)
    return { code: 'MODEL_CREDENTIALS_MISSING', error: '供应商凭据尚未配置。请先填写 API Key 并保存，再测试连接。' };
  return { provider: id };
}

export async function handleModelRoutes(context) {
  const { request, response, pathname, root, config, store, models, body, json } = context;

  if (request.method === 'GET' && pathname === '/api/models') {
    json(response, 200, { ...models.listProviders(), calls: store.listModelCalls(150) });
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/models/config') {
    const id = saveModelProvider(root, config, await body(request), { repository: store?.repositories?.extensionSettings });
    json(response, 200, { saved: true, id, ...models.listProviders() });
    return true;
  }
  const connectionTest = pathname.match(/^\/api\/models\/connections\/([a-z0-9][a-z0-9_-]{0,47})\/test$/);
  if (request.method === 'POST' && connectionTest) {
    const result = await probeModelConnection({ root, connections: config.llm?.connections, id: connectionTest[1] });
    const { status, ...data } = result;
    json(response, status, data);
    return true;
  }
  const deleteMatch = pathname.match(/^\/api\/models\/config\/([^/]+)$/);
  if (request.method === 'DELETE' && deleteMatch) {
    const id = deleteModelProvider(root, config, decodeURIComponent(deleteMatch[1]), { repository: store?.repositories?.extensionSettings });
    json(response, 200, { deleted: true, id, ...models.listProviders() });
    return true;
  }
  if (request.method === 'POST' && pathname === '/api/models/test') {
    const input = await body(request);
    const readiness = modelTestReadiness(models.listProviders(), input.provider);
    if (readiness.code) {
      json(response, 409, readiness);
      return true;
    }
    const result = await models.complete({
      provider: readiness.provider,
      purpose: 'connection-test',
      maxOutputTokens: 16,
      messages: [{ role: 'user', content: '只回复 OK', protected: true }],
    });
    json(response, 200, {
      provider: result.provider,
      model: result.model,
      reply: result.content,
      latencyTokens: result.usage,
      compressed: result.context.compressed,
    });
    return true;
  }
  return false;
}
