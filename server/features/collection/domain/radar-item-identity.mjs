import { canonicalCollectedUrl } from './collection-quality.mjs';

// Identity keys are separate from the URL used to open or fetch an article.
export function radarItemIdentities(url, source = '', row = {}) {
  const canonical = canonicalCollectedUrl(url);
  const keys = [];
  try {
    const parsed = new URL(canonical);
    const host = parsed.hostname.toLowerCase();
    const p = parsed.searchParams;
    if (host === 'mp.weixin.qq.com' && /^\/s\/?$/.test(parsed.pathname)) {
      const [biz, mid, idx] = ['__biz', 'mid', 'idx'].map(key => p.get(key));
      if (biz && /^\d+$/.test(mid || '') && /^\d+$/.test(idx || ''))
        keys.push('wechat:article:' + JSON.stringify([biz, mid, idx]));
      if (/^[a-f\d]{32}$/i.test(p.get('sn') || ''))
        keys.push('wechat:sn:' + p.get('sn').toLowerCase());
    } else if (host === 'mp.weixin.qq.com' && /^\/s\/[\w-]+$/.test(parsed.pathname)) {
      const code = parsed.pathname.split('/').pop();
      keys.push(/^[a-f\d]{32}$/i.test(code) ? 'wechat:sn:' + code.toLowerCase() : 'wechat:short:' + code);
    }
    if (['toutiao.com', 'www.toutiao.com'].includes(host)) {
      const match = parsed.pathname.match(/^\/(trending|article)\/(\d+)\/?$/);
      if (match) keys.push('toutiao:' + match[1] + ':' + match[2]);
    }
  } catch {}
  const externalId = String(row.externalId || '').trim();
  if (source && externalId && externalId !== canonical && externalId !== row.url &&
      externalId !== row.title && !/^https?:\/\//i.test(externalId))
    keys.push('source:external:' + JSON.stringify([source, externalId]));
  if (canonical) keys.push('url:' + canonical);
  return [...new Set(keys)];
}

function normalized(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Only use title as supporting evidence when no known article ID conflicts.
export function matchesSourceTitle(candidate, entry, incomingKeys, existingKeys) {
  const family = key => ['wechat:article:', 'wechat:sn:', 'wechat:short:', 'toutiao:trending:',
    'toutiao:article:', 'source:external:'].find(prefix => key.startsWith(prefix)) || '';
  // Source external IDs and WeChat IDs can coexist with different key types.
  for (const key of incomingKeys.filter(key => !key.startsWith('url:'))) {
    const prefix = family(key);
    if (existingKeys.some(other => family(other) === prefix && other !== key)) return false;
  }
  const title = normalized(entry.title);
  const summary = normalized(entry.summary);
  return title.length >= 8 && title === normalized(candidate.title) &&
    summary.length >= 30 && summary === normalized(candidate.summary) &&
    entry.published != null && candidate.published != null &&
    Math.abs(entry.published - candidate.published) <= 6 * 3600000;
}

// Backfill keys without deleting or rewriting existing evidence and references.
export function backfillRadarItemIdentities(db) {
  const write = db.prepare('INSERT OR IGNORE INTO radar_item_identities(identity,item_id) VALUES(?,?)');
  for (const row of db.prepare('SELECT id,url FROM radar_items ORDER BY first_seen,id').all())
    for (const key of radarItemIdentities(row.url)) write.run(key, row.id);
}

export function findRadarItem(db, source, entry, keys) {
  const lookup = db.prepare('SELECT item_id FROM radar_item_identities WHERE identity=?');
  for (const key of keys) {
    const match = lookup.get(key);
    if (match) return match.item_id;
  }
  const candidates = db.prepare(`SELECT i.* FROM radar_items i JOIN radar_origins o ON o.item_id=i.id
    WHERE o.source=? AND i.published BETWEEN ? AND ? ORDER BY i.first_seen,i.id`)
    .all(source, entry.published == null ? 1 : entry.published - 6 * 3600000,
      entry.published == null ? 0 : entry.published + 6 * 3600000);
  const identities = db.prepare('SELECT identity FROM radar_item_identities WHERE item_id=?');
  for (const candidate of candidates) {
    const existing = identities.all(candidate.id).map(row => row.identity);
    if (matchesSourceTitle(candidate, entry, keys, existing)) return candidate.id;
  }
  return null;
}
