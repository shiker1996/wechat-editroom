// A repository introduction needs a single identifiable repository. Reporting
// about several projects or a wider ecosystem remains an event.
export function repositoryRoot(value) {
  try {
    const url = new URL(String(value || ''));
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || parts.length !== 2) return '';
    return `${parts[0]}/${parts[1].replace(/\.git$/i, '')}`.toLowerCase();
  } catch { return ''; }
}

export function radarContentKind(items = []) {
  const materials = Array.isArray(items) ? items : [];
  const roots = materials.map(item => repositoryRoot(item?.url));
  const repositories = [...new Set(roots.filter(Boolean))];
  if (repositories.length !== 1) return 'event';
  if (roots.every(Boolean)) return 'tool_cards';
  // A project introduction often includes its README and a press report.
  // Require the project name and an introduction signal in the reporting.
  const project = repositories[0].split('/')[1].replace(/[^a-z0-9]/g, '');
  const reporting = materials.filter((_, index) => !roots[index]);
  const title = reporting.map(item => String(item?.title || '')).join(' ');
  const normalized = title.toLowerCase().replace(/[^a-z0-9]/g, '');
  const incident = /漏洞|攻击|泄露|收购|诉讼|封禁|政策|争议|裁员|vulnerability|breach|acqui(?:re|sition)|lawsuit|ban(?:ned)?\b|outage/i;
  const introduction = /开源|工具|项目|介绍|发布|上线|show hn|introduc|open.source|tool|project|launch|releas/i;
  return project.length >= 3 && normalized.includes(project) && introduction.test(title) && !incident.test(title)
    ? 'tool_cards' : 'event';
}

export function radarSelectionKinds(selection = {}) {
  const items = new Map((selection.items || []).map(item => [Number(item.id), item]));
  const kinds = new Map();
  for (const event of selection.events || []) {
    const members = (event.itemIds || []).map(id => items.get(Number(id))).filter(Boolean);
    const kind = radarContentKind(members);
    for (const item of members) {
      const id = Number(item.id);
      kinds.set(id, kinds.get(id) === 'event' ? 'event' : kind);
    }
  }
  for (const [id, item] of items) if (!kinds.has(id)) kinds.set(id, radarContentKind([item]));
  return kinds;
}

// Imported materials retain the radar event ID in their stored metadata.
export function radarBatchToolIds(hotspots = []) {
  const groups = new Map();
  for (const hotspot of hotspots) {
    let raw = {};
    try { raw = JSON.parse(hotspot.raw_json || '{}'); } catch {}
    const key = String(raw.radarEventId || hotspot.id);
    const members = groups.get(key) || [];
    members.push(hotspot);
    groups.set(key, members);
  }
  return new Set([...groups.values()].filter(group => radarContentKind(group) === 'tool_cards')
    .flatMap(group => group.map(item => Number(item.id))));
}
