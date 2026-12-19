function fail(response, json, error) {
  json(response, Number(error?.status) || 500, { error: String(error?.message || error), ...(error?.code ? { code: error.code } : {}) });
}
export async function handleEventWorkspaceRoutes({ request, response, pathname, searchParams, json, body, eventWorkspaces, store }) {
  if (!eventWorkspaces || (!pathname.startsWith('/api/event-workspaces') && pathname !== '/api/event-relations/global')) return false;
  const method = request.method;
  try {
    if (pathname === '/api/event-relations/global' && method === 'GET') {
      const limit = Math.max(10, Math.min(300, Number(searchParams.get('limit')) || 120));
      const WINDOWS = { '24h': 24, '72h': 72, '7d': 168, '30d': 720, all: null };
      const LABELS = { '24h': '近24小时', '72h': '近3天', '7d': '近7天', '30d': '近30天', all: '全部时间' };
      const windowKey = Object.hasOwn(WINDOWS, searchParams.get('window') || '') ? searchParams.get('window') : '24h';
      const hours = WINDOWS[windowKey];
      const since = hours ? new Date(Date.now() - hours * 3600000).toISOString() : null;
      const where = ["status='active'", 'merged_into IS NULL']; const params = [];
      if (since) { where.push('julianday(COALESCE(last_progress_at,last_seen_at,created_at)) >= julianday(?)'); params.push(since); }
      const events = store.db.prepare(`SELECT id,title,normalized_json,last_seen_at,last_progress_at,created_at,first_seen_at,fact_rev,event_rev FROM tracked_events WHERE ${where.join(' AND ')} ORDER BY julianday(COALESCE(last_progress_at,last_seen_at,created_at)) DESC, id LIMIT ?`).all(...params, limit);
      const normalizedOf = (event) => { try { return JSON.parse(event.normalized_json || '{}'); } catch { return {}; } };
      const timeIso = (event) => { const raw = event.last_progress_at || event.last_seen_at || event.created_at || event.first_seen_at || ''; const ms = Date.parse(raw); return Number.isFinite(ms) ? new Date(ms).toISOString() : String(raw || ''); };
      const timeOf = (event) => timeIso(event);
      const byId = new Map(events.map((event) => [event.id, event]));
      const topics = store.db.prepare('SELECT l.event_id,t.id,t.name FROM event_topic_links l JOIN event_topics t ON t.id=l.topic_id').all();
      const groups = new Map();
      const GENERIC_LABELS = new Set(['ai', '人工智能', '开发者', '用户', '工具', '科技', '产品', '行业', '其他']);
      const add = (type, key, label, eventId) => { if (!byId.has(eventId)) return; if (GENERIC_LABELS.has(String(label || '').trim().toLowerCase())) return; const id = `${type}:${key}`; if (!groups.has(id)) groups.set(id, { id, type, key, label, eventIds: [] }); groups.get(id).eventIds.push(eventId); };
      for (const event of events) {
        const normalized = normalizedOf(event);
        // 只采用主体/对象作为强实体；entityKeys 里混有分词碎片，容易产生“发者/底前”之类噪音分组。
        const entities = new Set([normalized.whoKey, normalized.objectKey].filter(Boolean));
        for (const entity of entities) add('entity', entity, entity, event.id);
        for (const topic of topics.filter((row) => row.event_id === event.id)) add('topic', topic.id, topic.name, event.id);
      }
      const resultGroups = [...groups.values()].filter((group) => new Set(group.eventIds).size >= 2 && String(group.label).length >= 2).map((group) => {
        const relationType = group.type === 'topic' ? 'topic' : group.eventIds.length >= 3 ? 'trend' : 'comparison';
        const relationLabel = relationType === 'topic' ? '话题关联' : relationType === 'trend' ? '趋势' : '对比/关联';
        const displayMode = relationType === 'trend' ? 'timeline' : relationType === 'topic' ? 'topic_cluster' : 'comparison';
        const timeline = [...new Set(group.eventIds)].map((id) => {
          const event = byId.get(id); const normalized = normalizedOf(event);
          return { id, title: event.title, effectiveAt: timeOf(event), lastSeenAt: event.last_seen_at, whoLabel: normalized.whoLabel || normalized.whoKey || '', actionLabel: normalized.actionLabel || normalized.actionType || event.action_type || '', objectLabel: normalized.objectLabel || normalized.objectKey || '', topicLabel: normalized.topicLabel || '', summary: normalized.description || '' };
        }).sort((a, b) => String(a.effectiveAt).localeCompare(String(b.effectiveAt)) || a.id.localeCompare(b.id));
        return { ...group, eventIds: timeline.map((event) => event.id), firstAt: timeline[0]?.effectiveAt || '', lastAt: timeline[timeline.length - 1]?.effectiveAt || '', relationType, relationLabel, displayMode, events: timeline };
      }).sort((a, b) => b.eventIds.length - a.eventIds.length || a.label.localeCompare(b.label, 'zh-CN'));
      // 若话题名与主体/对象实体同名（例如 openai / 苹果），同组事件已由实体趋势或对比表达，去掉重复的话题副本。
      const entityLabels = new Set(resultGroups.filter((group) => group.type === 'entity').map((group) => group.label.toLowerCase()));
      const dedupedGroups = resultGroups.filter((group) => group.type !== 'topic' || !entityLabels.has(group.label.toLowerCase())).slice(0, 24);
      json(response, 200, { generatedAt: new Date().toISOString(), mode: 'derived', window: windowKey, windowLabel: LABELS[windowKey], since, totalEvents: events.length, groups: dedupedGroups, note: `全局关系由${LABELS[windowKey]}内的活跃事件共享主体、对象与话题自动关联（按最近有效进展时间筛选）。3 个及以上事件为趋势（按时间串联），2 个事件为对比/关联（并排对照），话题重合为话题关联（按话题聚类，不按时间排序）；这是确定性关联线索，不替代模型深度研判。` }); return true;
    }
    if (pathname === '/api/event-workspaces' && method === 'GET') {
      json(response, 200, eventWorkspaces.list({ eventId: searchParams.get('eventId') || '', kind: searchParams.get('kind') || '', limit: searchParams.get('limit') || 50 })); return true;
    }
    if (pathname === '/api/event-workspaces' && method === 'POST') {
      const result = eventWorkspaces.create(await body(request)); json(response, result.replayed ? 200 : 201, result); return true;
    }
    if (pathname === '/api/event-workspaces/from-report' && method === 'POST') {
      const result = eventWorkspaces.createFromReport(await body(request)); json(response, result.replayed ? 200 : 201, result); return true;
    }
    if (pathname === '/api/event-workspaces/composite' && method === 'POST') {
      const result = eventWorkspaces.createComposite(await body(request)); json(response, result.replayed ? 200 : 201, result); return true;
    }
    const match = pathname.match(/^\/api\/event-workspaces\/([^/]+)$/);
    if (match && method === 'GET') {
      const row = eventWorkspaces.getWorkspace(match[1]); if (!row) throw Object.assign(new Error('事件创作工作区不存在'), { status: 404, code: 'WORKSPACE_NOT_FOUND' }); json(response, 200, row); return true;
    }
    return false;
  } catch (error) { fail(response, json, error); return true; }
}
