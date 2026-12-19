function fail(response, json, error) {
  const payload = { error: String(error?.message || error), ...(error?.code ? { code: error.code } : {}) };
  for (const key of ['findings', 'currentRev', 'current', 'check', 'field']) if (error?.[key] !== undefined) payload[key] = error[key];
  json(response, Number(error?.status) || 500, payload);
}

export async function handleShortPostRoutes({ request, response, pathname, searchParams, json, body, shortPosts }) {
  if (!shortPosts || !pathname.startsWith('/api/short-posts/')) return false;
  const method = request.method;
  try {
    if (pathname === '/api/short-posts/projects' && method === 'GET') { json(response, 200, shortPosts.listProjects({ channel: searchParams.get('channel') || '', q: searchParams.get('q') || '', archived: searchParams.get('archived') || '', cursor: searchParams.get('cursor') || '0', limit: searchParams.get('limit') || 30 })); return true; }
    if (pathname === '/api/short-posts/projects' && method === 'POST') { const result = shortPosts.createProject(await body(request)); json(response, result.replayed ? 200 : 201, result); return true; }
    const projectMatch = pathname.match(/^\/api\/short-posts\/projects\/([^/]+)$/);
    if (projectMatch && method === 'GET') { json(response, 200, shortPosts.getProject(projectMatch[1])); return true; }
    if (projectMatch && method === 'PATCH') { json(response, 200, shortPosts.patchProject(projectMatch[1], await body(request))); return true; }
    const variantsMatch = pathname.match(/^\/api\/short-posts\/projects\/([^/]+)\/variants$/);
    if (variantsMatch && method === 'POST') { const result = shortPosts.createVariant(variantsMatch[1], await body(request)); json(response, result.existing ? 200 : 201, result); return true; }
    const variantRestoreMatch = pathname.match(/^\/api\/short-posts\/variants\/([^/]+)\/restore$/);
    if (variantRestoreMatch && method === 'POST') { json(response, 200, shortPosts.restoreVariant(variantRestoreMatch[1], await body(request))); return true; }
    const variantRevisionsMatch = pathname.match(/^\/api\/short-posts\/variants\/([^/]+)\/revisions$/);
    if (variantRevisionsMatch && method === 'GET') { json(response, 200, shortPosts.listRevisions(variantRevisionsMatch[1])); return true; }
    const variantCheckMatch = pathname.match(/^\/api\/short-posts\/variants\/([^/]+)\/check$/);
    if (variantCheckMatch && method === 'POST') { json(response, 200, shortPosts.checkVariant(variantCheckMatch[1])); return true; }
    const variantExportsMatch = pathname.match(/^\/api\/short-posts\/variants\/([^/]+)\/exports$/);
    if (variantExportsMatch && method === 'POST') { json(response, 201, shortPosts.createExport(variantExportsMatch[1], await body(request))); return true; }
    const variantGenerationsMatch = pathname.match(/^\/api\/short-posts\/variants\/([^/]+)\/generations$/);
    if (variantGenerationsMatch && method === 'POST') { json(response, 503, { error: '按需模型改写尚未接入；可完整手写并导出', code: 'MODEL_GENERATION_UNAVAILABLE' }); return true; }
    const variantMatch = pathname.match(/^\/api\/short-posts\/variants\/([^/]+)$/);
    if (variantMatch && method === 'GET') { json(response, 200, shortPosts.getVariant(variantMatch[1])); return true; }
    if (variantMatch && method === 'PUT') { json(response, 200, shortPosts.saveVariant(variantMatch[1], await body(request))); return true; }
    const exportPublicationRevokeMatch = pathname.match(/^\/api\/short-posts\/exports\/([^/]+)\/publications\/revoke$/);
    if (exportPublicationRevokeMatch && method === 'POST') { json(response, 200, shortPosts.revokePublication(exportPublicationRevokeMatch[1], await body(request))); return true; }
    const exportPublicationMatch = pathname.match(/^\/api\/short-posts\/exports\/([^/]+)\/publications$/);
    if (exportPublicationMatch && method === 'POST') { json(response, 201, shortPosts.createPublication(exportPublicationMatch[1], await body(request))); return true; }
    const exportCopiedMatch = pathname.match(/^\/api\/short-posts\/exports\/([^/]+)\/copied$/);
    if (exportCopiedMatch && method === 'POST') { json(response, 200, shortPosts.markCopied(exportCopiedMatch[1])); return true; }
    const exportDownloadMatch = pathname.match(/^\/api\/short-posts\/exports\/([^/]+)\/download$/);
    if (exportDownloadMatch && method === 'GET') {
      const result = shortPosts.downloadExport(exportDownloadMatch[1]);
      response.writeHead(200, { 'Content-Type': result.mime, 'Content-Disposition': `attachment; filename="${result.fileName}"`, 'Content-Length': Buffer.byteLength(result.kind === 'text' ? result.text : result.buffer), 'Cache-Control': 'private, no-store' });
      response.end(result.kind === 'text' ? result.text : result.buffer);
      return true;
    }
    const exportImageMatch = pathname.match(/^\/api\/short-posts\/exports\/([^/]+)\/images\/(\d+)$/);
    if (exportImageMatch && method === 'GET') {
      const result = shortPosts.downloadExportImage(exportImageMatch[1], Number(exportImageMatch[2]));
      response.writeHead(200, { 'Content-Type': result.mime, 'Content-Disposition': `attachment; filename="${result.fileName}"`, 'Content-Length': result.buffer.length, 'Cache-Control': 'private, no-store' });
      response.end(result.buffer);
      return true;
    }
    const exportMatch = pathname.match(/^\/api\/short-posts\/exports\/([^/]+)$/);
    if (exportMatch && method === 'GET') { json(response, 200, shortPosts.getExport(exportMatch[1])); return true; }
    return false;
  } catch (error) { fail(response, json, error); return true; }
}
