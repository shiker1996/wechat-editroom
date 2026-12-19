function fail(response, json, error) {
  const status = Number(error?.status) || 500;
  json(response, status, { error: String(error?.message || error), ...(error?.code ? { code: error.code } : {}), ...(error?.expectedVersions ? { expectedVersions: error.expectedVersions } : {}), ...(error?.preview ? { preview: error.preview } : {}) });
}

export async function handleOpportunityRoutes({ request, response, pathname, searchParams, json, body, opportunities, reads = opportunities }) {
  if (!opportunities) return false;
  const method = request.method;
  try {
    if (pathname === '/api/opportunities' && method === 'GET') {
      json(response, 200, await reads.listOpportunities({
        board: searchParams.get('board') || 'picked', limit: searchParams.get('limit') || 10,
        cursor: searchParams.get('cursor') || '0', asOf: searchParams.get('asOf') || null,
        topicId: searchParams.get('topicId') || '', format: searchParams.get('format') || '',
        q: searchParams.get('q') || '', followed: searchParams.get('followed') || '',
        window: searchParams.get('window') || 'all',
      }));
      return true;
    }
    const detailMatch = pathname.match(/^\/api\/opportunities\/([^/]+)$/);
    if (detailMatch && method === 'GET') {
      json(response, 200, await reads.opportunityDetail(decodeURIComponent(detailMatch[1]), { asOf: searchParams.get('asOf') || null }));
      return true;
    }
    if (pathname === '/api/opportunity-settings' && method === 'GET') { json(response, 200, opportunities.settings()); return true; }
    if (pathname === '/api/opportunity-settings' && method === 'PATCH') { json(response, 200, opportunities.updateSettings(await body(request))); return true; }
    if (pathname === '/api/research-plans/preview' && method === 'POST') { json(response, 200, opportunities.planPreview(await body(request))); return true; }
    if (pathname === '/api/research-plans/run' && method === 'POST') { json(response, 202, opportunities.runPlan(await body(request))); return true; }
    if (pathname === '/api/event-research/preview' && method === 'POST') { json(response, 200, opportunities.researchPreview(await body(request))); return true; }
    if (pathname === '/api/event-research/tasks' && method === 'GET') { json(response, 200, opportunities.listResearchTasks(Object.fromEntries(searchParams.entries()))); return true; }
    if (pathname === '/api/event-research/reports' && method === 'GET') { json(response, 200, opportunities.listResearchReports(Object.fromEntries(searchParams.entries()))); return true; }
    if (pathname === '/api/event-research/tasks' && method === 'POST') {
      const input = await body(request);
      const result = opportunities.createResearchTask(input);
      json(response, result.reused || result.status === 'completed' || ['waiting_budget', 'needs_evidence'].includes(result.status) ? 200 : 202, result);
      return true;
    }
    const taskActionMatch = pathname.match(/^\/api\/event-research\/tasks\/([^/]+)\/(cancel|retry)$/);
    if (taskActionMatch && method === 'POST') {
      json(response, 200, taskActionMatch[2] === 'cancel' ? opportunities.cancelResearchTask(taskActionMatch[1]) : opportunities.retryResearchTask(taskActionMatch[1], await body(request)));
      return true;
    }
    const taskMatch = pathname.match(/^\/api\/event-research\/tasks\/([^/]+)$/);
    if (taskMatch && method === 'GET') { json(response, 200, opportunities.getResearchTask(taskMatch[1])); return true; }
    const reportMatch = pathname.match(/^\/api\/event-research\/reports\/([^/]+)$/);
    if (reportMatch && method === 'GET') { json(response, 200, opportunities.getResearchReport(reportMatch[1])); return true; }
    const reportImportPreviewMatch = pathname.match(/^\/api\/event-research\/reports\/([^/]+)\/import-preview$/);
    if (reportImportPreviewMatch && method === 'POST') { json(response, 200, opportunities.reportImportPreview(reportImportPreviewMatch[1])); return true; }
    const reportImportMatch = pathname.match(/^\/api\/event-research\/reports\/([^/]+)\/import$/);
    if (reportImportMatch && method === 'POST') { json(response, 202, opportunities.importResearchReport(reportImportMatch[1], await body(request))); return true; }
    if (pathname === '/api/opportunity-feedback' && method === 'POST') { json(response, 201, opportunities.recordFeedback(await body(request))); return true; }
    if (pathname === '/api/opportunity-metrics' && method === 'GET') { json(response, 200, opportunities.metrics()); return true; }
    return false;
  } catch (error) {
    fail(response, json, error);
    return true;
  }
}
