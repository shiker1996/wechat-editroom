import { xPostId } from './reader-reactions-cache.mjs';

export function readerDiscussionSource(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { return null; }
  if (!['https:', 'http:'].includes(url.protocol)) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'news.ycombinator.com' && url.pathname === '/item' && /^\d+$/.test(url.searchParams.get('id') || ''))
    return { provider: 'Hacker News', id: url.searchParams.get('id') };
  if (host === 'bsky.app') {
    const match = url.pathname.match(/^\/profile\/([^/]+)\/post\/([a-zA-Z0-9]+)\/?$/);
    if (match) return { provider: 'Bluesky', actor: match[1], key: match[2] };
  }
  if (['x.com', 'twitter.com'].includes(host) && xPostId(value))
    return { provider: 'TwitterAPI', id: xPostId(value) };
  return null;
}

function plainText(value) {
  return String(value || '').replace(/<[^>]*>/g, ' ')
    .replace(/&#x([0-9a-f]+);|&#(\d+);|&(amp|lt|gt|quot|apos|nbsp);/gi, (all, hex, dec, named) => {
      if (hex || dec) {
        const n = parseInt(hex || dec, hex ? 16 : 10);
        return n <= 0x10ffff ? String.fromCodePoint(n) : '';
      }
      return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' })[named.toLowerCase()] || all;
    }).replace(/\s+/g, ' ').trim().slice(0, 1200);
}

async function jsonAt(url, fetchImpl) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`公开评论接口返回 HTTP ${response.status}`);
  return response.json();
}

export async function fetchPublicReaderReactions(source, fetchImpl = fetch) {
  if (source.provider === 'Hacker News search') {
    const normalize = value => {
      try { const u = new URL(value); u.hash = ''; return u.href; } catch { return ''; }
    };
    const target = normalize(source.url);
    const targetUrl = new URL(source.url);
    if (!['https:', 'http:'].includes(targetUrl.protocol) || targetUrl.username || targetUrl.password
      || !targetUrl.hostname.includes('.') || /^[\d.]+$/.test(targetUrl.hostname)
      || /\.(local|internal|localhost)$/i.test(targetUrl.hostname) || targetUrl.search)
      return { provider: 'Hacker News', comments: [] };
    targetUrl.hash = '';
    const data = await jsonAt(`https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=30&query=${encodeURIComponent(targetUrl.href)}`, fetchImpl);
    const hit = (data.hits || []).find(row => target && normalize(row.url) === target && /^\d+$/.test(String(row.objectID)));
    if (!hit) return { provider: 'Hacker News', comments: [] };
    return fetchPublicReaderReactions({ provider: 'Hacker News', id: String(hit.objectID) }, fetchImpl);
  }
  if (source.provider === 'Hacker News') {
    const item = id => jsonAt(`https://hacker-news.firebaseio.com/v0/item/${id}.json`, fetchImpl);
    const story = await item(source.id);
    if (!story || !['story', 'comment', 'poll'].includes(story.type)) throw new Error('未找到 Hacker News 讨论');
    const replies = await Promise.all((story.kids || []).slice(0, 12).map(item));
    return { provider: source.provider, comments: replies.filter(r => r && !r.deleted && !r.dead && r.text).map(r => ({
      id: String(r.id), text: plainText(r.text), author: r.by || '',
      url: `https://news.ycombinator.com/item?id=${r.id}`,
      createdAt: r.time ? new Date(r.time * 1000).toISOString() : '', likes: null,
    })).filter(r => r.text) };
  }
  if (source.provider === 'Bluesky') {
    const base = 'https://public.api.bsky.app/xrpc/';
    let did = source.actor;
    if (!did.startsWith('did:')) {
      const resolved = await jsonAt(`${base}com.atproto.identity.resolveHandle?handle=${encodeURIComponent(did)}`, fetchImpl);
      did = resolved.did;
    }
    if (!did || !String(did).startsWith('did:')) throw new Error('无法解析 Bluesky 作者');
    const uri = `at://${did}/app.bsky.feed.post/${source.key}`;
    const data = await jsonAt(`${base}app.bsky.feed.getPostThread?uri=${encodeURIComponent(uri)}&depth=1`, fetchImpl);
    if (!data.thread?.post) throw new Error('Bluesky 帖子不可用');
    const comments = (data.thread.replies || []).slice(0, 12).filter(r => r.post?.record?.text).map(({ post }) => ({
      id: post.uri, text: plainText(post.record.text), author: post.author?.handle || '',
      url: `https://bsky.app/profile/${post.author?.did || ''}/post/${String(post.uri).split('/').pop()}`,
      createdAt: post.record.createdAt || '', likes: post.likeCount ?? null,
    }));
    return { provider: source.provider, comments };
  }
  throw new Error('不支持的公开评论来源');
}
