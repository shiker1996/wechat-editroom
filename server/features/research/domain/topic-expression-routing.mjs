// A route belongs to an editorial angle. Repository provenance alone never
// determines the expression of the other angles supported by the same event.
export const EXPRESSION_FORMATS = ['article', 'event_cards', 'tool_cards', 'micro_post'];

export function repositoryRoot(value) {
  try {
    const url = new URL(String(value || ''));
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || parts.length !== 2) return '';
    if (['topics','trending','collections','features','orgs','users','search','marketplace','settings'].includes(parts[0].toLowerCase())) return '';
    const repo = parts[1].replace(/\.git$/i, '');
    if (!/^[\w.-]+$/.test(parts[0]) || !/^[\w.-]+$/.test(repo) || ['.','..'].includes(repo)) return '';
    return (parts[0] + '/' + repo).toLowerCase();
  } catch { return ''; }
}

export function resolveTopicExpression(topic = {}, articles = []) {
  const requested = EXPRESSION_FORMATS.includes(topic.expression_format) ? topic.expression_format : 'event_cards';
  const reason = String(topic.format_reason || '').trim()
    || (topic.expression_format ? '' : '研判未返回表达形式，暂入事件图文待核。');
  if (requested !== 'tool_cards') return { format: requested, reason, repositoryUrl: '' };
  const root = repositoryRoot(topic.repository_url);
  const source = root && articles.find(item => repositoryRoot(item.url) === root);
  if (!source) return { format: 'event_cards', reason: '工具仓库地址未能与关联事件来源核对，转入事件图文待核。', repositoryUrl: '' };
  return { format: requested, reason, repositoryUrl: source.url, repositoryHotspotId: source.hotspot_id };
}
