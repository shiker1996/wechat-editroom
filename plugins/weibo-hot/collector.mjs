import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_BASE_URL = 'http://127.0.0.1:1200';
const FEED_HEADERS = Object.freeze({
    accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.5',
    'user-agent': 'WriteAssistant/1.0 Weibo Hot RSS Reader',
});
const MIN_REQUEST_WINDOW_MS = 1500;
const HOT_LIST_TIMEOUT_MS = 30000;
const KEYWORD_TIMEOUT_MS = 30000;
const DEFAULT_RUNTIME_BUDGET_MS = 285000;
const MAX_PROTECTION_COOLDOWN_MINUTES = 1440;
const activeRuns = new Set();

export const WEIBO_HOT_DEFAULTS = Object.freeze({
    hotTopicLimit: 5,
    postsPerTopic: 3,
    limit: 15,
    intervalMs: 6000,
    cooldownMinutes: 30,
    maxAgeHours: 168,
});

const LIMITS = Object.freeze({
    hotTopicLimit: [1, 10],
    postsPerTopic: [1, 10],
    limit: [1, 50],
    intervalMs: [3000, 20000],
    cooldownMinutes: [5, 1440],
    maxAgeHours: [1, 8760],
});

function boundedInt(value, fallback, min, max) {
    if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return fallback;
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(number)));
}

export function normalizeWeiboHotConfig(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    return Object.fromEntries(Object.entries(WEIBO_HOT_DEFAULTS).map(([key, fallback]) => {
        const [min, max] = LIMITS[key];
        return [key, boundedInt(source[key], fallback, min, max)];
    }));
}

export function normalizeHotKeyword(value) {
    return String(value ?? '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^#+|#+$/g, '')
        .trim();
}

function keywordKey(keyword) {
    return String(keyword || '').toLocaleLowerCase('zh-CN');
}

function apiError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function decodeEntities(value) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return String(value ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (entity, name) => {
            if (name[0] !== '#') return named[name.toLowerCase()] ?? entity;
            const hexadecimal = name[1].toLowerCase() === 'x';
            const codePoint = Number.parseInt(name.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
            return codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff) ? String.fromCodePoint(codePoint) : entity;
        });
}

function tagNameOf(content) {
    let index = 0;
    while (index < content.length && (content[index] === '/' || /\s/.test(content[index]))) index += 1;
    const start = index;
    while (index < content.length && /[A-Za-z0-9]/.test(content[index])) index += 1;
    return content.slice(start, index).toLowerCase();
}

function afterBlockEnd(input, start, name) {
    const lower = input.toLowerCase();
    const token = `</${name}`;
    let from = start;
    while (from < input.length) {
        const at = lower.indexOf(token, from);
        if (at < 0) return input.length;
        let cursor = at + token.length;
        while (cursor < input.length && /\s/.test(input[cursor])) cursor += 1;
        if (input[cursor] === '>') return cursor + 1;
        from = at + token.length;
    }
    return input.length;
}

function stripHtml(value) {
    const input = String(value ?? '');
    const blockClosers = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
    let output = '';
    let index = 0;
    while (index < input.length) {
        const tagStart = input.indexOf('<', index);
        if (tagStart < 0) return `${output}${input.slice(index)}`;
        output += input.slice(index, tagStart);
        const tagEnd = input.indexOf('>', tagStart + 1);
        if (tagEnd < 0) return `${output}${input.slice(tagStart)}`;
        const content = input.slice(tagStart + 1, tagEnd).trim();
        const name = tagNameOf(content);
        if (!content.startsWith('/') && (name === 'script' || name === 'style')) {
            output += ' ';
            index = afterBlockEnd(input, tagEnd + 1, name);
            continue;
        }
        if (name === 'br') output += '\n';
        else if (content.startsWith('/') && blockClosers.has(name)) output += '\n';
        else output += ' ';
        index = tagEnd + 1;
    }
    return output;
}

function plainText(value) {
    return decodeEntities(stripHtml(String(value ?? '')))
        .replace(/[ \t\f\v]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function xmlField(block, names) {
    for (const name of names) {
        const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i'));
        if (match) return decodeEntities(match[1]).trim();
    }
    return '';
}

function atomLinkHref(block) {
    const links = [...block.matchAll(/<link\b([^>]*)\/?\s*>/gi)].map((match) => ({
        href: match[1].match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2],
        rel: match[1].match(/\brel\s*=\s*(["'])(.*?)\1/i)?.[2]?.toLowerCase() || '',
    })).filter((entry) => entry.href);
    return links.find((entry) => entry.rel === 'alternate')?.href || links.find((entry) => !entry.rel)?.href || links[0]?.href || '';
}

function canonicalFeedUrl(value) {
    try {
        const url = new URL(decodeEntities(value).trim());
        if (!['http:', 'https:'].includes(url.protocol)) return null;
        url.hash = '';
        return url.href;
    } catch {
        return null;
    }
}

function parseFeedXml(xml, source) {
    const text = String(xml || '');
    const root = text.match(/<\s*(rss|feed|rdf:RDF)\b[^>]*>/i)?.[1];
    if (!root || !new RegExp(`<\\/\\s*${root}\\s*>`, 'i').test(text)) throw apiError('OUTPUT_INVALID', 'PARSE_ERROR: 响应不是完整、可识别的 RSS/Atom 文档');
    const blocks = text.match(/<item\b[\s\S]*?<\/item>|<entry\b[\s\S]*?<\/entry>/gi) || [];
    const items = [];
    const seen = new Set();
    for (const block of blocks) {
        const title = plainText(xmlField(block, ['title']));
        const link = xmlField(block, ['link']) || atomLinkHref(block) || xmlField(block, ['guid', 'id']);
        const url = canonicalFeedUrl(link);
        if (!title || !url || seen.has(url)) continue;
        seen.add(url);
        const description = xmlField(block, ['description', 'summary', 'content:encoded', 'content']);
        const timestamp = Date.parse(xmlField(block, ['pubDate', 'published', 'updated', 'dc:date']));
        items.push({
            id: url,
            title,
            url,
            summary: description,
            publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
        });
    }
    if (blocks.length && !items.length) throw apiError('OUTPUT_INVALID', 'PARSE_ERROR: feed 条目缺少可用标题或 HTTP(S) 链接');
    return { items };
}

function creatorsByUrl(xml) {
    const authors = new Map();
    for (const block of String(xml || '').match(/<item\b[\s\S]*?<\/item>/gi) || []) {
        const link = block.match(/<link(?:\s[^>]*)?>([\s\S]*?)<\/link>/i)?.[1]
            ?? block.match(/<guid(?:\s[^>]*)?>([\s\S]*?)<\/guid>/i)?.[1];
        const creator = block.match(/<dc:creator(?:\s[^>]*)?>([\s\S]*?)<\/dc:creator>/i)?.[1]
            ?? block.match(/<author(?:\s[^>]*)?>([\s\S]*?)<\/author>/i)?.[1];
        if (!link || !creator) continue;
        authors.set(decodeEntities(link).trim(), plainText(decodeEntities(creator)));
    }
    return authors;
}

function recentEnough(value, maxAgeHours, now) {
    const timestamp = Date.parse(String(value || ''));
    return !Number.isFinite(timestamp) || timestamp >= now - Math.max(1, Number(maxAgeHours) || WEIBO_HOT_DEFAULTS.maxAgeHours) * 60 * 60 * 1000;
}

function normalizeWeiboPost(item, context) {
    let postId = String(item.id || item.url || '');
    try {
        const parts = new URL(item.url).pathname.split('/').filter(Boolean);
        postId = parts.at(-1) || postId;
    } catch {}
    return {
        externalId: String(item.id || item.url || ''),
        title: String(item.title || '').trim(),
        url: item.url,
        summary: plainText(item.summary),
        author: context.author || '',
        publishedAt: item.publishedAt || null,
        metrics: {},
        raw: {
            provider: 'rsshub-weibo-hot',
            hotTopic: context.keyword,
            hotRank: context.hotRank,
            fromHotList: true,
            postId,
            feedRoute: context.route,
        },
    };
}

function freshState() {
    return { version: 1, blockedUntil: 0, blockedReason: '', keywords: {} };
}

function readState(file) {
    if (!file) return freshState();
    try {
        const value = JSON.parse(fs.readFileSync(file, 'utf8'));
        return {
            version: 1,
            blockedUntil: Number(value?.blockedUntil) || 0,
            blockedReason: String(value?.blockedReason || ''),
            keywords: value?.keywords && typeof value.keywords === 'object' && !Array.isArray(value.keywords) ? value.keywords : {},
        };
    } catch {
        return freshState();
    }
}

function writeState(file, state) {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    try {
        fs.renameSync(temporary, file);
    } catch {
        fs.copyFileSync(temporary, file);
        fs.rmSync(temporary, { force: true });
    }
}

function pruneState(state, now) {
    const cutoff = now - 7 * 24 * 60 * 60 * 1000;
    for (const [key, value] of Object.entries(state.keywords)) {
        if (Number(value?.nextAllowedAt || 0) < cutoff && (Date.parse(value?.lastAttemptAt || '') || 0) < cutoff) delete state.keywords[key];
    }
    if (state.blockedUntil && state.blockedUntil < cutoff) {
        state.blockedUntil = 0;
        state.blockedReason = '';
    }
}

function protectionCooldownMs(config) {
    return Math.max(60, Math.min(MAX_PROTECTION_COOLDOWN_MINUTES, config.cooldownMinutes)) * 60 * 1000;
}

function classifyHttpFailure(status, text, label) {
    const detail = plainText(text).slice(0, 300);
    if (status === 429 || status === 432) {
        return apiError('RATE_LIMITED', `微博接口触发频率限制（HTTP ${status}）${detail ? `：${detail}` : ''}`);
    }
    if (status === 401 || status === 403) {
        return apiError('AUTH_REQUIRED', `RSSHub/微博鉴权失败（HTTP ${status}）${detail ? `：${detail}` : ''}`);
    }
    if (status === 503 || status === 502 || status === 504) {
        if (/cookies?\s*expired|update\s+weibo_cookies|未登录|passport\.weibo\.com\/sso\/signin/i.test(detail)) {
            return apiError('AUTH_REQUIRED', `微博登录态失效，请更新 RSSHub 的 WEIBO_COOKIES${detail ? `：${detail}` : ''}`);
        }
        if (/cooling down|visitor\s*cookies?|rate.?limit|too\s*many|频繁|限流|风控|432/i.test(detail)) {
            return apiError('RATE_LIMITED', `RSSHub 微博路由处于冷却或限流状态（HTTP ${status}）${detail ? `：${detail}` : ''}`);
        }
        return apiError('NETWORK_ERROR', `RSSHub 暂时不可用（HTTP ${status}）${detail ? `：${detail}` : ''}`);
    }
    if (status === 404) {
        return apiError('BLOCKED', `RSSHub 路由不存在（HTTP 404）：${label}${detail ? `：${detail}` : ''}`);
    }
    return apiError(status >= 500 ? 'NETWORK_ERROR' : 'BLOCKED', `RSSHub 请求失败（HTTP ${status}）${detail ? `：${detail}` : ''}`);
}

async function fetchFeed(baseUrl, route, { fetchImpl, timeoutMs, label }) {
    const url = new URL(route, `${baseUrl.replace(/\/+$/, '')}/`).href;
    let response;
    try {
        response = await fetchImpl(url, {
            headers: FEED_HEADERS,
            signal: AbortSignal.timeout(Math.max(1000, Math.trunc(timeoutMs))),
        });
    } catch (error) {
        const timedOut = /timeout|aborted/i.test(`${error?.name || ''} ${error?.message || ''} ${error?.cause?.code || ''}`);
        throw apiError(timedOut ? 'TIMEOUT' : 'NETWORK_ERROR', `${label}请求失败：${error?.message || error}`);
    }
    let text = '';
    try {
        text = await response.text();
    } catch (error) {
        throw apiError('NETWORK_ERROR', `${label}响应读取失败：${error?.message || error}`);
    }
    if (!response.ok) throw classifyHttpFailure(response.status, text, label);
    const parsed = parseFeedXml(text, url);
    return { xml: text, ...parsed };
}

async function runCollection(source, options) {
    const config = normalizeWeiboHotConfig(source);
    const baseUrl = String(options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
    const state = options.state || readState(options.stateFile);
    const stateFile = options.stateFile || '';
    const persist = Boolean(stateFile) && options.persistState !== false;
    const now = options.now || Date.now;
    const fetchImpl = options.fetchImpl || fetch;
    const sleep = options.sleep || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    const onProgress = options.onProgress || (() => {});
    const budgetMs = Math.max(1000, Math.min(DEFAULT_RUNTIME_BUDGET_MS, Number(options.budgetMs) || DEFAULT_RUNTIME_BUDGET_MS));
    const startedAt = now();
    const intervalMs = options.intervalMs ?? config.intervalMs;
    const save = () => {
        if (!persist) return;
        state.updatedAt = new Date(now()).toISOString();
        writeState(stateFile, state);
    };

    if (state.blockedUntil > startedAt) {
        throw apiError('RATE_LIMITED', `微博热搜博文采集处于冷却期，至 ${new Date(state.blockedUntil).toISOString()} 后再试`);
    }

    let hotFeed;
    onProgress('正在读取微博热搜榜');
    try {
        hotFeed = await fetchFeed(baseUrl, '/weibo/search/hot', {
            fetchImpl,
            timeoutMs: Math.min(HOT_LIST_TIMEOUT_MS, Math.max(1000, budgetMs)),
            label: '微博热搜榜',
        });
    } catch (error) {
        if (['RATE_LIMITED', 'AUTH_REQUIRED'].includes(error.code)) {
            state.blockedUntil = now() + protectionCooldownMs(config);
            state.blockedReason = String(error.message).slice(0, 300);
        }
        save();
        throw error;
    }

    const topics = [];
    const seenTopics = new Set();
    for (const [index, entry] of hotFeed.items.entries()) {
        const keyword = normalizeHotKeyword(entry.title);
        const key = keywordKey(keyword);
        if (!keyword || seenTopics.has(key)) continue;
        seenTopics.add(key);
        topics.push({ keyword, key, rank: index + 1 });
        if (topics.length >= config.hotTopicLimit) break;
    }
    if (!topics.length) throw apiError('OUTPUT_INVALID', '微博热搜榜没有可用关键词');

    const items = [];
    const seenPosts = new Set();
    const warnings = [];
    let attempted = 0;
    let completed = 0;
    let deferred = 0;

    for (const [index, topic] of topics.entries()) {
        if (items.length >= config.limit) break;
        const current = now();
        if (state.blockedUntil > current) {
            warnings.push('微博热搜采集处于冷却期，本轮提前结束');
            break;
        }
        const topicState = state.keywords[topic.key];
        if (Number(topicState?.nextAllowedAt || 0) > current) {
            deferred += 1;
            onProgress(`热搜“${topic.keyword}”仍在冷却，跳过`);
            continue;
        }
        const deadline = startedAt + budgetMs;
        if (deadline - now() < intervalMs + MIN_REQUEST_WINDOW_MS) {
            warnings.push('本轮时间预算不足，剩余热搜词留待下一轮');
            break;
        }
        if (intervalMs > 0) await sleep(intervalMs);
        if (deadline - now() < 500) {
            warnings.push('本轮时间预算不足，剩余热搜词留待下一轮');
            break;
        }

        attempted += 1;
        const feedLimit = Math.min(30, Math.max(config.postsPerTopic, config.postsPerTopic * 2));
        const route = `/weibo/keyword/${encodeURIComponent(topic.keyword)}?limit=${feedLimit}`;
        onProgress(`正在读取热搜“${topic.keyword}”的微博（${index + 1}/${topics.length}）`);
        try {
            const feed = await fetchFeed(baseUrl, route, {
                fetchImpl,
                timeoutMs: Math.max(1000, Math.min(KEYWORD_TIMEOUT_MS, deadline - now())),
                label: `热搜“${topic.keyword}”的微博`,
            });
            const authors = creatorsByUrl(feed.xml);
            let added = 0;
            for (const entry of feed.items) {
                if (added >= config.postsPerTopic || items.length >= config.limit) break;
                if (!recentEnough(entry.publishedAt, config.maxAgeHours, now())) continue;
                const item = normalizeWeiboPost(entry, {
                    keyword: topic.keyword,
                    hotRank: topic.rank,
                    route,
                    author: authors.get(entry.url) || '',
                });
                const identity = item.externalId || item.url;
                if (seenPosts.has(identity)) continue;
                seenPosts.add(identity);
                items.push(item);
                added += 1;
            }
            const successAt = now();
            state.keywords[topic.key] = {
                topic: topic.keyword,
                lastAttemptAt: new Date(successAt).toISOString(),
                lastSuccessAt: new Date(successAt).toISOString(),
                nextAllowedAt: successAt + config.cooldownMinutes * 60 * 1000,
                failureCount: 0,
            };
            completed += 1;
            save();
            onProgress(`热搜“${topic.keyword}”取到 ${added} 条新博文，累计 ${items.length}/${config.limit}`);
        } catch (error) {
            const failedAt = now();
            const previous = state.keywords[topic.key] || {};
            state.keywords[topic.key] = {
                ...previous,
                topic: topic.keyword,
                lastAttemptAt: new Date(failedAt).toISOString(),
                lastError: String(error.message || error).slice(0, 300),
                failureCount: Number(previous.failureCount || 0) + 1,
                nextAllowedAt: failedAt + config.cooldownMinutes * 60 * 1000,
            };
            if (['RATE_LIMITED', 'AUTH_REQUIRED'].includes(error.code)) {
                state.blockedUntil = failedAt + protectionCooldownMs(config);
                state.blockedReason = String(error.message || error).slice(0, 300);
            }
            save();
            warnings.push(`热搜“${topic.keyword}”读取失败：${error.message}`);
            onProgress(`热搜“${topic.keyword}”读取失败，本轮停止：${error.message}`);
            if (!items.length) throw error;
            break;
        }
    }

    if (!items.length && !warnings.length && deferred) {
        warnings.push('所有候选热搜词仍在冷却期，本轮未发请求');
    }
    if (persist) {
        pruneState(state, now());
        save();
    }
    return {
        items,
        warnings: [...new Set(warnings)],
        provenance: {
            provider: 'RSSHub',
            fetchMethod: 'rsshub-weibo-keyword',
            requestedTopics: topics.length,
            attemptedTopics: attempted,
            completedTopics: completed,
            deferredTopics: deferred,
            remainingTopics: Math.max(0, topics.length - completed - deferred),
            globalBlockedUntil: state.blockedUntil || 0,
        },
    };
}

export async function collectWeiboHot(source = {}, options = {}) {
    const stateFile = options.stateFile || '';
    if (stateFile) {
        if (activeRuns.has(stateFile)) throw apiError('RATE_LIMITED', '已有微博热搜博文采集任务在运行，本次跳过');
        activeRuns.add(stateFile);
    }
    try {
        return await runCollection(source, options);
    } finally {
        if (stateFile) activeRuns.delete(stateFile);
    }
}

export async function testWeiboHot(source = {}, options = {}) {
    const stateFile = options.stateFile || '';
    const now = options.now || Date.now;
    if (stateFile) {
        const state = readState(stateFile);
        if (state.blockedUntil > now()) throw apiError('RATE_LIMITED', `微博热搜博文采集处于冷却期，至 ${new Date(state.blockedUntil).toISOString()} 后再试`);
    }
    const testSource = { ...source, hotTopicLimit: 1, postsPerTopic: 1, limit: 1, intervalMs: 0, maxAgeHours: 8760 };
    const result = await runCollection(testSource, {
        ...options,
        stateFile: '',
        state: freshState(),
        persistState: false,
        intervalMs: 0,
        budgetMs: Math.min(Number(options.budgetMs) || 60000, 60000),
    });
    return {
        ok: true,
        title: result.items[0] ? `微博热搜博文 · ${result.items[0].raw.hotTopic}` : '微博热搜博文',
        itemCount: result.items.length,
        items: result.items,
        ...(result.warnings.length ? { warnings: result.warnings } : {}),
    };
}
