import fs from 'node:fs';

function fail(response, json, error) {
  json(response, Number(error?.status) || 500, { error: String(error?.message || error), ...(error?.code ? { code: error.code } : {}), ...(error?.preview ? { preview: error.preview } : {}), ...(error?.latest ? { latest: error.latest } : {}), ...(error?.target ? { target: error.target } : {}), ...(error?.currentRev !== undefined ? { currentRev: error.currentRev } : {}) });
}

export async function handleLibraryRoutes({ request, response, pathname, searchParams, json, body, library }) {
  if (!library || !pathname.startsWith('/api/library/')) return false;
  const method = request.method;
  try {
    if (pathname === '/api/library/items' && method === 'GET') {
      json(response, 200, library.listItems({ q: searchParams.get('q') || '', kind: searchParams.get('kind') || '', originKind: searchParams.get('originKind') || '', eventId: searchParams.get('eventId') || '', tag: searchParams.get('tag') || '', favorite: searchParams.get('favorite'), state: searchParams.get('state') || '', used: searchParams.get('used'), rights: searchParams.get('rights') || '', from: searchParams.get('from') || '', to: searchParams.get('to') || '', cursor: searchParams.get('cursor') || '0', limit: searchParams.get('limit') || 30 }));
      return true;
    }
    if (pathname === '/api/library/items' && method === 'POST') { json(response, 201, library.createItem(await body(request))); return true; }
    if (pathname === '/api/library/captures/preview' && method === 'POST') { json(response, 200, library.capturePreview(await body(request))); return true; }
    if (pathname === '/api/library/captures' && method === 'POST') { const result = library.capture(await body(request)); json(response, result.reused ? 200 : 201, result); return true; }
    if (pathname === '/api/library/assets' && method === 'POST') { json(response, 201, library.uploadAsset(await body(request))); return true; }
    const assetFileMatch = pathname.match(/^\/api\/library\/assets\/([^/]+)\/file$/);
    if (assetFileMatch && method === 'GET') {
      const file = library.assetFile(decodeURIComponent(assetFileMatch[1]));
      response.writeHead(200, { 'Content-Type': file.mime, 'Content-Length': file.size, 'Cache-Control': 'private, max-age=60', 'Content-Disposition': `${searchParams.get('download') === '1' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file.digest.slice(0, 12))}` });
      response.end(fs.readFileSync(file.absolute));
      return true;
    }
    const itemRevisionMatch = pathname.match(/^\/api\/library\/items\/(\d+)\/revisions\/(\d+)$/);
    if (itemRevisionMatch && method === 'GET') { json(response, 200, library.getItem(Number(itemRevisionMatch[1]), { rev: Number(itemRevisionMatch[2]) })); return true; }
    const itemRevisionsMatch = pathname.match(/^\/api\/library\/items\/(\d+)\/revisions$/);
    if (itemRevisionsMatch && method === 'POST') { json(response, 201, library.appendRevision(Number(itemRevisionsMatch[1]), await body(request))); return true; }
    const itemActionMatch = pathname.match(/^\/api\/library\/items\/(\d+)\/(usages|impact|rights)$/);
    if (itemActionMatch) {
      const id = Number(itemActionMatch[1]);
      if (itemActionMatch[2] === 'usages' && method === 'GET') { json(response, 200, library.itemUsages(id)); return true; }
      if (itemActionMatch[2] === 'impact' && method === 'GET') { json(response, 200, library.itemImpact(id)); return true; }
      if (itemActionMatch[2] === 'rights' && method === 'POST') { json(response, 201, library.recordRights(id, await body(request))); return true; }
    }
    const itemMatch = pathname.match(/^\/api\/library\/items\/(\d+)$/);
    if (itemMatch && method === 'GET') { json(response, 200, library.getItem(Number(itemMatch[1]), { rev: searchParams.get('rev') ? Number(searchParams.get('rev')) : null })); return true; }
    if (itemMatch && method === 'PATCH') { json(response, 200, library.patchItem(Number(itemMatch[1]), await body(request))); return true; }
    if (pathname === '/api/library/sets' && method === 'GET') { json(response, 200, library.listSets()); return true; }
    if (pathname === '/api/library/sets' && method === 'POST') { json(response, 201, library.createSet(await body(request))); return true; }
    const setMatch = pathname.match(/^\/api\/library\/sets\/(\d+)$/);
    if (setMatch && method === 'GET') { json(response, 200, library.getSet(Number(setMatch[1]))); return true; }
    if (setMatch && method === 'PATCH') { json(response, 200, library.updateSet(Number(setMatch[1]), await body(request))); return true; }
    if (pathname === '/api/library/selections/preview' && method === 'POST') { json(response, 200, library.previewSelection(await body(request))); return true; }
    if (pathname === '/api/library/selections' && method === 'POST') { json(response, 201, library.createSelection(await body(request))); return true; }
    if (pathname === '/api/library/targets' && method === 'GET') { json(response, 200, library.listTargets()); return true; }
    const targetContentMatch = pathname.match(/^\/api\/library\/targets\/(article|social_cards)\/([^/]+)$/);
    if (targetContentMatch && method === 'GET') { json(response, 200, library.getTargetContent(targetContentMatch[1], decodeURIComponent(targetContentMatch[2]))); return true; }
    const manifestDiffMatch = pathname.match(/^\/api\/library\/manifests\/([^/]+)\/diff$/);
    if (manifestDiffMatch && method === 'GET') { json(response, 200, library.manifestDiff(decodeURIComponent(manifestDiffMatch[1]))); return true; }
    const manifestMatch = pathname.match(/^\/api\/library\/manifests\/([^/]+)$/);
    if (manifestMatch && method === 'GET') { json(response, 200, library.getManifest(decodeURIComponent(manifestMatch[1]))); return true; }
    if (pathname === '/api/library/reviews' && method === 'GET') { json(response, 200, library.listReviews({ status: searchParams.get('status') || 'open', limit: searchParams.get('limit') || 100 })); return true; }
    const reviewMatch = pathname.match(/^\/api\/library\/reviews\/(\d+)\/resolve$/);
    if (reviewMatch && method === 'POST') { json(response, 200, library.resolveReview(Number(reviewMatch[1]), await body(request))); return true; }
    if (pathname === '/api/library/metrics' && method === 'GET') { json(response, 200, library.metrics()); return true; }
    return false;
  } catch (error) {
    fail(response, json, error);
    return true;
  }
}
