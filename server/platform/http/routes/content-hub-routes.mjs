function fail(response, json, error) {
  const payload = { error: String(error?.message || error), ...(error?.code ? { code: error.code } : {}) };
  for (const key of ['field', 'expected', 'runId']) if (error?.[key] !== undefined) payload[key] = error[key];
  json(response, Number(error?.status) || 500, payload);
}

export async function handleContentHubRoutes({ request, response, pathname, searchParams, json, body, contentHub }) {
  if (!contentHub || !pathname.startsWith('/api/content-hub/')) return false;
  const method = request.method;
  try {
    if (pathname === '/api/content-hub/settings' && method === 'GET') { json(response, 200, contentHub.settings()); return true; }
    if (pathname === '/api/content-hub/settings' && method === 'PATCH') { json(response, 200, contentHub.updateSettings(await body(request))); return true; }
    if (pathname === '/api/content-hub/index/rebuild' && method === 'POST') { json(response, 200, contentHub.rebuildIndex({ trigger: 'manual' })); return true; }
    if (pathname === '/api/content-hub/summary' && method === 'GET') { json(response, 200, contentHub.summary()); return true; }
    if (pathname === '/api/content-hub/items' && method === 'GET') { const filters = Object.fromEntries(searchParams.entries()); json(response, 200, contentHub.listItems(filters)); return true; }
    if (pathname === '/api/content-hub/publications' && method === 'POST') { const result = contentHub.createPublication(await body(request)); json(response, result.replayed ? 200 : 201, result); return true; }
    const revokeMatch = pathname.match(/^\/api\/content-hub\/publications\/([^/]+)\/revoke$/);
    if (revokeMatch && method === 'POST') { json(response, 200, contentHub.revokePublication(revokeMatch[1])); return true; }
    if (pathname === '/api/content-hub/feedback/rows' && method === 'POST') { const result = contentHub.addFeedback(await body(request)); json(response, result.pending ? 202 : 201, result); return true; }
    if (pathname === '/api/content-hub/feedback' && method === 'GET') { const filters = Object.fromEntries(searchParams.entries()); json(response, 200, contentHub.listFeedback(filters)); return true; }
    const feedbackAction = pathname.match(/^\/api\/content-hub\/feedback\/([^/]+)\/(link|reject)$/);
    if (feedbackAction && method === 'POST') {
      const result = feedbackAction[2] === 'link' ? contentHub.linkFeedback(feedbackAction[1], await body(request)) : contentHub.rejectFeedback(feedbackAction[1]);
      json(response, 200, result); return true;
    }
    return false;
  } catch (error) { fail(response, json, error); return true; }
}
