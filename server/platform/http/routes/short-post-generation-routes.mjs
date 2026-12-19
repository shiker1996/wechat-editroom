function fail(response, json, error) {
  const payload = { error: String(error?.message || error), ...(error?.code ? { code: error.code } : {}) };
  for (const key of ['findings', 'blockers', 'preview', 'currentRev', 'candidateBaseRev', 'channel', 'existingVariantId', 'budget']) if (error?.[key] !== undefined) payload[key] = error[key];
  json(response, Number(error?.status) || 500, payload);
}
const publicPreview = (preview) => { const { _contexts, ...rest } = preview; return rest; };

export async function handleShortPostGenerationRoutes({ request, response, pathname, searchParams, json, body, generations }) {
  if (!generations || !pathname.startsWith('/api/short-posts/')) return false;
  const method = request.method;
  try {
    if (pathname === '/api/short-posts/generation-settings' && method === 'GET') { json(response, 200, generations.settings()); return true; }
    if (pathname === '/api/short-posts/generation-settings' && method === 'PATCH') { json(response, 200, generations.updateSettings(await body(request))); return true; }
    const projectPreviewMatch = pathname.match(/^\/api\/short-posts\/projects\/([^/]+)\/generation-preview$/);
    if (projectPreviewMatch && method === 'POST') { json(response, 200, publicPreview(generations.preview(projectPreviewMatch[1], await body(request)))); return true; }
    const projectGenerationsMatch = pathname.match(/^\/api\/short-posts\/projects\/([^/]+)\/generations$/);
    if (projectGenerationsMatch && method === 'GET') { json(response, 200, generations.listProjectGenerations(projectGenerationsMatch[1])); return true; }
    if (projectGenerationsMatch && method === 'POST') { const result = generations.createBatch(projectGenerationsMatch[1], await body(request)); json(response, result.replayed ? 200 : 202, result); return true; }
    const variantGenerationsMatch = pathname.match(/^\/api\/short-posts\/variants\/([^/]+)\/generations$/);
    if (variantGenerationsMatch && method === 'POST') { const result = generations.createFromVariant(variantGenerationsMatch[1], await body(request)); json(response, result.replayed ? 200 : 202, result); return true; }
    const actionMatch = pathname.match(/^\/api\/short-posts\/generations\/([^/]+)\/(cancel|retry|discard|preview-apply|apply|candidates)$/);
    if (actionMatch && method === 'POST') {
      const taskId = actionMatch[1]; const action = actionMatch[2]; const input = await body(request);
      const handlers = {
        cancel: () => generations.cancelTask(taskId),
        retry: () => generations.retryTask(taskId, input),
        discard: () => generations.discardTask(taskId, input),
        'preview-apply': () => generations.previewApply(taskId, input),
        apply: () => generations.apply(taskId, input),
        candidates: () => generations.reviseCandidate(taskId, input),
      };
      const result = handlers[action]();
      json(response, action === 'apply' ? 201 : action === 'candidates' ? 201 : 200, result);
      return true;
    }
    const generationMatch = pathname.match(/^\/api\/short-posts\/generations\/([^/]+)$/);
    if (generationMatch && method === 'GET') { json(response, 200, generations.getGeneration(generationMatch[1])); return true; }
    return false;
  } catch (error) { fail(response, json, error); return true; }
}
