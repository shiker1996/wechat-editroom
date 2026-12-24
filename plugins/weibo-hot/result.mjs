export function standardItem(item) {
    return {
        externalId: String(item.externalId || item.url || ''),
        title: String(item.title || '').trim(),
        url: String(item.url || ''),
        discussionUrl: item.discussionUrl || null,
        summary: String(item.summary || '').slice(0, 20000),
        author: String(item.author || '').slice(0, 200),
        publishedAt: item.publishedAt || null,
        metrics: item.metrics && typeof item.metrics === 'object' ? item.metrics : {},
        raw: item.raw && typeof item.raw === 'object' ? item.raw : {},
    };
}

export function ok(items, provenance = {}, warnings = []) {
    return { status: 'ok', items: items.map(standardItem), warnings, provenance };
}
