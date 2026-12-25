export async function collectHackerNews(source, fetchImpl = globalThis.fetch) {
  const section = source.section === 'front' ? 'front' : 'latest';
  const limit = Math.max(1, Math.min(100, Math.floor(Number(source.limit) || 50)));
  const endpoint = section === 'front' ? 'search' : 'search_by_date';
  const tags = section === 'front' ? 'front_page' : 'story';
  const response = await fetchImpl(`https://hn.algolia.com/api/v1/${endpoint}?tags=${tags}&hitsPerPage=${limit}`, {
    redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`HN HTTP ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload.hits)) throw new Error('HN 返回的数据格式无效');
  return payload.hits.filter(hit => hit.title && hit.objectID).map(hit => ({
    externalId: String(hit.objectID), title: hit.title, publishedAt: hit.created_at || null,
    url: /^https?:\/\//i.test(hit.url) && URL.canParse(hit.url) ? hit.url : 'https://news.ycombinator.com/item?id=' + hit.objectID,
    discussionUrl: 'https://news.ycombinator.com/item?id=' + hit.objectID,
    metrics: { points: Number(hit.points) || 0, comments: Number(hit.num_comments) || 0 },
    raw: { story: String(hit.objectID), points: Number(hit.points) || 0, comments: Number(hit.num_comments) || 0 },
  }));
}

export function createAdapter() {
  return {
    test: async source => {
      const items = await collectHackerNews({ ...source, limit: 3 });
      return { ok: true, itemCount: items.length, items };
    },
    collect: async source => ({ status: 'ok', items: await collectHackerNews(source) }),
  };
}
