import dns from 'node:dns/promises';
import net from 'node:net';
import { privateIp } from './network-safety.mjs';
import { feedDocumentTitle, parseFeedDocument } from '../shared/feed-normalization.mjs';
import { fetchWithBoundedRetry } from '../shared/source-http.mjs';

export function parseFeed(xml, source) {
  return parseFeedDocument(xml, source).items;
}

export function filterRecentItems(items, config = {}, now = Date.now()) {
  const maxAgeMs = Math.max(1, Number(config.maxAgeHours ?? 168)) * 60 * 60 * 1000;
  const kept = []; const stale = []; const undated = [];
  for (const item of items) {
    const timestamp = Date.parse(item.publishedAt ?? '');
    if (!Number.isFinite(timestamp)) {
      if (config.allowUndated !== false) { kept.push(item); undated.push(item); } else stale.push(item);
    } else if (timestamp >= now - maxAgeMs && timestamp <= now + 6 * 60 * 60 * 1000) kept.push(item);
    else stale.push(item);
  }
  return { kept, stale, undated };
}

async function assertPublicFeedUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('请输入完整的 RSS/Atom URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('订阅地址只支持 HTTP 或 HTTPS');
  if (url.username || url.password) throw new Error('订阅地址不能包含账号密码');
  if (['localhost', 'localhost.localdomain'].includes(url.hostname.toLowerCase())) throw new Error('不能订阅本机地址');
  const addresses = net.isIP(url.hostname) ? [{ address: url.hostname }] : await dns.lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) => privateIp(address))) throw new Error('订阅地址解析到了本机或内网');
  return url;
}

function validatorsFromResponse(response, previous = null) {
  const etag = response?.headers?.get?.('etag') || '';
  const lastModified = response?.headers?.get?.('last-modified') || '';
  if (response?.status === 304) return { etag: etag || previous?.etag || '', lastModified: lastModified || previous?.lastModified || '' };
  return { etag, lastModified };
}

export async function fetchDirectFeed(value, timeoutMs = 60000, options = {}) {
  let url = await assertPublicFeedUrl(value);
  const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || 60000);
  const conditional = {};
  if (options.validators?.etag) conditional['if-none-match'] = options.validators.etag;
  if (options.validators?.lastModified) conditional['if-modified-since'] = options.validators.lastModified;
  for (let redirect = 0; redirect <= 4; redirect += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 1000) throw new Error('TIMEOUT: RSS/Atom 请求超过总时间预算');
    const attemptTimeoutMs = Math.max(1000, Math.floor((remainingMs - 250) / 2));
    const response = await fetchWithBoundedRetry(url, {
      redirect: 'manual',
      headers: { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.5', 'user-agent': 'WriteAssistant/1.0 RSS Reader', ...conditional },
      ...(options.signal ? { signal: options.signal } : {}),
    }, { timeoutMs: attemptTimeoutMs });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error(`订阅源重定向 ${response.status} 但没有 Location`);
      url = await assertPublicFeedUrl(new URL(location, url).href);
      continue;
    }
    if (response.status === 304) {
      return { url: url.href, title: url.hostname, items: [], duplicateCount: 0, droppedCount: 0, notModified: true, validators: validatorsFromResponse(response, options.validators) };
    }
    if (!response.ok) throw new Error(`订阅源返回 HTTP ${response.status}`);
    if (Number(response.headers.get('content-length') || 0) > 12_000_000) throw new Error('订阅源超过 12 MB 安全上限');
    const xml = await response.text();
    if (xml.length > 12_000_000) throw new Error('订阅源超过 12 MB 安全上限');
    const parsed = parseFeedDocument(xml, url.href);
    return { url: url.href, title: feedDocumentTitle(xml, url.hostname), ...parsed, notModified: false, validators: validatorsFromResponse(response) };
  }
  throw new Error('订阅源重定向次数过多');
}

export async function testFeedSubscription(value) {
  const feed = await fetchDirectFeed(value, 20000);
  return { ok: true, title: feed.title, itemCount: feed.items.length, duplicateCount: feed.duplicateCount, droppedCount: feed.droppedCount, url: feed.url };
}

export async function collectFeedDetailed(source, config = {}, onProgress = () => {}, onSourceResult = () => {}, options = {}) {
  const url = source.url; const startedAt = new Date().toISOString(); const started = Date.now();
  let sourceName = source.label || url;
  try {
    onProgress(`正在读取直连 RSS ${sourceName}`);
    const feed = await fetchDirectFeed(url, 60000, { validators: options.validators, signal: options.signal }); sourceName = source.label || feed.title || sourceName;
    if (feed.notModified) {
      onSourceResult({ sourceGroup: 'rsshub', sourceType: 'direct', sourceKey: `direct:${url}`, sourceName, status: 'success', itemCount: 0, durationMs: Date.now() - started, startedAt, endedAt: new Date().toISOString() });
      return { items: [], provenance: { fetchMethod: 'feed', notModified: true, validators: feed.validators, totalItems: 0, returnedItems: 0, truncated: false, filtered: 0 } };
    }
    const totalItems = feed.items.length;
    const windowed = feed.items.slice(0, 30);
    // 收件箱增量采集保留窗口内的全部条目（含迟到文章），由待处理区按首次发现展示；批量采集仍沿用时效过滤。
    const filtered = options.liveInbox
      ? { kept: windowed, stale: [], undated: windowed.filter((item) => !Number.isFinite(Date.parse(item.publishedAt ?? ''))) }
      : filterRecentItems(windowed, config);
    if (filtered.stale.length) onProgress(`${sourceName} 已忽略 ${filtered.stale.length} 条过期内容`);
    if (filtered.undated.length) onProgress(`${sourceName} 有 ${filtered.undated.length} 条缺少有效发布时间`);
    if (!filtered.kept.length) onProgress(`${sourceName} 本次没有可用的新条目`);
    if (feed.duplicateCount) onProgress(`${sourceName} 已去重 ${feed.duplicateCount} 条重复链接`);
    if (feed.droppedCount) onProgress(`${sourceName} 已忽略 ${feed.droppedCount} 条缺少有效标题或链接的条目`);
    const sourceKey = `direct:${url}`;
    const items = filtered.kept.map((item) => ({ ...item, route: url, feedLabel: sourceName, sourceKey, sourceType: 'direct', sourceName }));
    onSourceResult({ sourceGroup: 'rsshub', sourceType: 'direct', sourceKey, sourceName, status: 'success', itemCount: items.length, durationMs: Date.now() - started, startedAt, endedAt: new Date().toISOString() });
    return { items, provenance: { fetchMethod: 'feed', notModified: false, validators: feed.validators, totalItems, returnedItems: items.length, truncated: totalItems > 30, filtered: filtered.stale.length + (feed.duplicateCount || 0) + (feed.droppedCount || 0) } };
  } catch (error) {
    onSourceResult({ sourceGroup: 'rsshub', sourceType: 'direct', sourceKey: `direct:${url}`, sourceName, status: 'failed', itemCount: 0, durationMs: Date.now() - started, error: error.message, startedAt, endedAt: new Date().toISOString() });
    throw error;
  }
}

export async function collectFeed(source, config = {}, onProgress = () => {}, onSourceResult = () => {}, options = {}) {
  return (await collectFeedDetailed(source, config, onProgress, onSourceResult, options)).items;
}
