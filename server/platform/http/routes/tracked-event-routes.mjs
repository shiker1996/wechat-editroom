function fail(response, json, error) {
  const status = Number(error?.status) || 500;
  json(response, status, { error: String(error?.message || error), ...(error?.code ? { code: error.code } : {}), ...(error?.expectedVersions ? { expectedVersions: error.expectedVersions } : {}), ...(error?.conflicts ? { conflicts: error.conflicts } : {}) });
}

export async function handleTrackedEventRoutes({ request, response, pathname, searchParams, json, body, trackedEvents }) {
  if (!trackedEvents) return false;
  const method = request.method;
  try {
    if (pathname === '/api/tracked-events/reviews' && method === 'GET') {
      json(response, 200, trackedEvents.listReviews({ status: searchParams.get('status') || 'open', limit: searchParams.get('limit') || 50 }));
      return true;
    }
    if (pathname === '/api/tracked-events/metrics' && method === 'GET') {
      json(response, 200, trackedEvents.metrics());
      return true;
    }
    if (pathname === '/api/tracked-events' && method === 'GET') {
      json(response, 200, trackedEvents.listEvents({
        q: searchParams.get('q') || '', topicId: searchParams.get('topicId') || '',
        followed: searchParams.get('followed') || '', status: searchParams.get('status') || '',
        since: searchParams.get('since') || '', cursor: searchParams.get('cursor') || '',
        limit: searchParams.get('limit') || 30,
      }));
      return true;
    }
    if (pathname === '/api/tracked-events/decisions/preview' && method === 'POST') {
      json(response, 200, trackedEvents.previewDecision(await body(request)));
      return true;
    }
    if (pathname === '/api/tracked-events/decisions' && method === 'POST') {
      json(response, 202, trackedEvents.applyDecision(await body(request)));
      return true;
    }
    if (pathname === '/api/event-topics' && method === 'GET') {
      json(response, 200, trackedEvents.listTopics());
      return true;
    }
    if (pathname === '/api/event-topics' && method === 'POST') {
      json(response, 201, trackedEvents.createTopic(await body(request)));
      return true;
    }
    const topicMatch = pathname.match(/^\/api\/event-topics\/([^/]+)$/);
    if (topicMatch && method === 'PATCH') {
      json(response, 200, trackedEvents.updateTopic(decodeURIComponent(topicMatch[1]), await body(request)));
      return true;
    }
    if (pathname === '/api/event-updates' && method === 'GET') {
      json(response, 200, trackedEvents.updates({ since: searchParams.get('since') || 0, limit: searchParams.get('limit') || 100 }));
      return true;
    }
    if (pathname === '/api/event-updates/read' && method === 'PATCH') {
      json(response, 200, trackedEvents.markRead(await body(request)));
      return true;
    }
    const followMatch = pathname.match(/^\/api\/event-follows\/(event|topic)\/([^/]+)$/);
    if (followMatch && method === 'PUT') {
      json(response, 200, trackedEvents.follow(followMatch[1], decodeURIComponent(followMatch[2]), (await body(request).catch(() => ({}))) || {}));
      return true;
    }
    if (followMatch && method === 'DELETE') {
      json(response, 200, trackedEvents.unfollow(followMatch[1], decodeURIComponent(followMatch[2])));
      return true;
    }
    const importMatch = pathname.match(/^\/api\/tracked-events\/([^/]+)\/import$/);
    if (importMatch && method === 'POST') {
      json(response, 202, trackedEvents.importEvent({ ...(await body(request)), eventId: decodeURIComponent(importMatch[1]) }));
      return true;
    }
    const timelineMatch = pathname.match(/^\/api\/tracked-events\/([^/]+)\/timeline$/);
    if (timelineMatch && method === 'GET') {
      json(response, 200, trackedEvents.eventTimeline(decodeURIComponent(timelineMatch[1]), { limit: searchParams.get('limit') || 50, cursor: searchParams.get('cursor') || '' }));
      return true;
    }
    const cardMatch = pathname.match(/^\/api\/tracked-events\/([^/]+)\/cards\/(\d+)$/);
    if (cardMatch && method === 'GET') {
      json(response, 200, trackedEvents.eventCard(decodeURIComponent(cardMatch[1]), Number(cardMatch[2]), searchParams.get('compareRev')));
      return true;
    }
    const detailMatch = pathname.match(/^\/api\/tracked-events\/([^/]+)$/);
    if (detailMatch && method === 'GET' && !['reviews', 'metrics', 'decisions'].includes(detailMatch[1])) {
      const detail = trackedEvents.eventDetail(decodeURIComponent(detailMatch[1]));
      if (!detail) { json(response, 404, { error: '事件不存在' }); return true; }
      json(response, 200, detail);
      return true;
    }
    return false;
  } catch (error) {
    fail(response, json, error);
    return true;
  }
}
