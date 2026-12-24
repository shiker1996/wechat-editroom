import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createAdapter } from '../plugins/weibo-hot/adapter.mjs';
import {
    WEIBO_HOT_DEFAULTS,
    collectWeiboHot,
    normalizeHotKeyword,
    normalizeWeiboHotConfig,
    testWeiboHot,
} from '../plugins/weibo-hot/collector.mjs';
import { sourceInputForPlugin } from '../server/features/collection/application/source-service.mjs';
import { createBuiltinCollectorRegistry } from '../server/platform/collectors/builtin-registry.mjs';
import { validateSourceConfiguration } from '../server/platform/collectors/contracts.mjs';

const NOW = Date.parse('2026-12-24T03:00:00Z');
const encode = encodeURIComponent;
const escapeXml = (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function rss(title, items) {
    return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>${escapeXml(title)}</title><link>https://weibo.com/</link>${items.join('')}</channel></rss>`;
}

function hotFeed(words) {
    return rss('微博热搜榜', words.map((word, index) => `<item><title>${escapeXml(word)}</title><link>https://s.weibo.com/weibo?q=${encode(word)}</link><guid>hot-${index + 1}</guid></item>`));
}

function postFeed(posts) {
    return rss('关键词搜索结果', posts.map((post) => `<item><title>${escapeXml(post.title)}</title><description><![CDATA[${post.description}]]></description><link>${escapeXml(post.url)}</link><guid isPermaLink="false">${escapeXml(post.url)}</guid><pubDate>${new Date(post.publishedAt ?? NOW).toUTCString()}</pubDate><dc:creator><![CDATA[${post.author}]]></dc:creator></item>`));
}

function post(id, title, description = '正文', author = '作者', publishedAt = NOW) {
    return { url: `https://weibo.com/10001/${id}`, title, description, author, publishedAt };
}

function tempState(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'weibo-hot-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root, stateFile: path.join(root, 'data', 'plugin-runtime', 'weibo-hot-collector', 'state.json') };
}

function fakeFetch({ words, keywordFeeds }) {
    const requests = [];
    let active = 0;
    let maxActive = 0;
    const fetchImpl = async (input) => {
        const url = new URL(String(input));
        requests.push(url);
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
            await new Promise((resolve) => setTimeout(resolve, 2));
            if (url.pathname === '/weibo/search/hot') return new Response(hotFeed(words), { status: 200, headers: { 'content-type': 'application/xml' } });
            if (url.pathname.startsWith('/weibo/keyword/')) {
                const keyword = decodeURIComponent(url.pathname.slice('/weibo/keyword/'.length));
                const reply = keywordFeeds[keyword] ?? postFeed([]);
                if (reply instanceof Response) return reply.clone();
                return new Response(reply, { status: 200, headers: { 'content-type': 'application/xml' } });
            }
            throw new Error(`unexpected URL ${url.href}`);
        } finally {
            active -= 1;
        }
    };
    return {
        fetchImpl,
        requests,
        requested: () => requests.map((url) => decodeURIComponent(url.pathname) + url.search),
        maxActive: () => maxActive,
    };
}

function options(stateFile, fetchImpl, overrides = {}) {
    const sleeps = [];
    return {
        sleeps,
        options: {
            baseUrl: 'http://127.0.0.1:1200',
            stateFile,
            fetchImpl,
            now: () => overrides.now ?? NOW,
            sleep: async (milliseconds) => { sleeps.push(milliseconds); },
            ...(overrides.extra || {}),
        },
    };
}

test('微博热搜配置和关键词清洗会使用安全默认值', () => {
    assert.deepEqual(normalizeWeiboHotConfig({}), WEIBO_HOT_DEFAULTS);
    assert.deepEqual(normalizeWeiboHotConfig({ hotTopicLimit: '99', postsPerTopic: 0, limit: 100, intervalMs: 1, cooldownMinutes: 0, maxAgeHours: 99999 }), {
        hotTopicLimit: 10,
        postsPerTopic: 1,
        limit: 50,
        intervalMs: 3000,
        cooldownMinutes: 5,
        maxAgeHours: 8760,
    });
    assert.equal(normalizeHotKeyword(' #测试 话题# '), '测试 话题');
    assert.equal(normalizeHotKeyword('##'), '');
});

test('按热搜词串行取博文，并限制每词数量、总数量和去重', async (t) => {
    const { stateFile } = tempState(t);
    const a = post('AAA', '作者甲: 第一条 #热搜一#', '<p>第一条 <b>正文</b> &amp; 更多</p><script>bad()</script><style>.x{}</style>', '作者甲');
    const b = post('BBB', '作者乙: 第二条 #热搜一#', '第二条正文', '作者乙');
    const c = post('CCC', '作者丙: 第三条 #热搜二#', '第三条正文', '作者丙');
    const d = post('DDD', '第四条', '不应入选', '作者丁');
    const fake = fakeFetch({
        words: ['#热搜一#', '热搜二', '热搜一', '热搜三', '热搜四'],
        keywordFeeds: {
            热搜一: postFeed([a, b]),
            热搜二: postFeed([b, c, d]),
            热搜三: postFeed([post('EEE', '不应请求第三条热搜')]),
        },
    });
    const { options: opts, sleeps } = options(stateFile, fake.fetchImpl);
    const result = await collectWeiboHot({ hotTopicLimit: 3, postsPerTopic: 2, limit: 3, intervalMs: 6000, cooldownMinutes: 30, maxAgeHours: 168 }, opts);

    assert.deepEqual(fake.requested(), ['/weibo/search/hot', '/weibo/keyword/热搜一?limit=4', '/weibo/keyword/热搜二?limit=4']);
    assert.equal(fake.maxActive(), 1);
    assert.deepEqual(sleeps, [6000, 6000]);
    assert.equal(result.items.length, 3);
    assert.deepEqual(result.items.map((item) => item.url), [a.url, b.url, c.url]);
    assert.equal(result.items[0].author, '作者甲');
    assert.equal(result.items[0].summary, '第一条 正文 & 更多');
    assert.equal(result.items[0].publishedAt, new Date(NOW).toISOString());
    assert.equal(result.items[0].raw.hotTopic, '热搜一');
    assert.equal(result.items[0].raw.hotRank, 1);
    assert.equal(result.items[2].raw.hotTopic, '热搜二');
    assert.equal(result.items[2].raw.hotRank, 2);
    assert.equal(result.items[0].raw.fromHotList, true);
    assert.equal(result.provenance.attemptedTopics, 2);
    assert.equal(result.provenance.completedTopics, 2);
    assert.equal(result.provenance.requestedTopics, 3);

    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.keywords['热搜一'].nextAllowedAt, NOW + 30 * 60 * 1000);
    assert.equal(state.keywords['热搜二'].nextAllowedAt, NOW + 30 * 60 * 1000);
    assert.equal(state.keywords['热搜三'], undefined);
});

test('关键词冷却跨轮次持久化，冷却结束后才重新请求', async (t) => {
    const { stateFile } = tempState(t);
    let currentNow = NOW;
    const fake = fakeFetch({ words: ['话题甲', '话题乙'], keywordFeeds: { 话题甲: postFeed([post('A1', '甲一')]), 话题乙: postFeed([post('B1', '乙一')]) } });
    const first = options(stateFile, fake.fetchImpl, { now: currentNow });
    const firstResult = await collectWeiboHot({ hotTopicLimit: 2, postsPerTopic: 1, limit: 10, intervalMs: 6000, cooldownMinutes: 30, maxAgeHours: 168 }, first.options);
    assert.equal(firstResult.items.length, 2);
    assert.equal(fake.requests.length, 3);

    const second = options(stateFile, fake.fetchImpl, { now: currentNow });
    const secondResult = await collectWeiboHot({ hotTopicLimit: 2, postsPerTopic: 1, limit: 10, intervalMs: 6000, cooldownMinutes: 30, maxAgeHours: 168 }, second.options);
    assert.equal(secondResult.items.length, 0);
    assert.equal(secondResult.provenance.deferredTopics, 2);
    assert.equal(secondResult.provenance.attemptedTopics, 0);
    assert.match(secondResult.warnings.join(' '), /冷却期/);
    assert.deepEqual(fake.requested().slice(3), ['/weibo/search/hot']);

    currentNow += 31 * 60 * 1000;
    const third = options(stateFile, fake.fetchImpl, { now: currentNow });
    const thirdResult = await collectWeiboHot({ hotTopicLimit: 2, postsPerTopic: 1, limit: 10, intervalMs: 6000, cooldownMinutes: 30, maxAgeHours: 168 }, third.options);
    assert.equal(thirdResult.items.length, 2);
    assert.deepEqual(fake.requested().slice(4), ['/weibo/search/hot', '/weibo/keyword/话题甲?limit=2', '/weibo/keyword/话题乙?limit=2']);
});

test('鉴权或限流失败立即停止本轮并写入全局冷却，冷却内不再发请求', async (t) => {
    const { stateFile } = tempState(t);
    const errorResponse = new Response('<html><body>Error Message: Error: Cookies expired. Please update WEIBO_COOKIES</body></html>', { status: 503 });
    const fake = fakeFetch({ words: ['词甲', '词乙', '词丙'], keywordFeeds: { 词甲: errorResponse } });
    const { options: opts, sleeps } = options(stateFile, fake.fetchImpl);
    const source = { hotTopicLimit: 3, postsPerTopic: 2, limit: 10, intervalMs: 6000, cooldownMinutes: 30, maxAgeHours: 168 };
    await assert.rejects(() => collectWeiboHot(source, opts), (error) => {
        assert.equal(error.code, 'AUTH_REQUIRED');
        assert.match(error.message, /WEIBO_COOKIES/);
        return true;
    });
    assert.deepEqual(fake.requested(), ['/weibo/search/hot', '/weibo/keyword/词甲?limit=4']);
    assert.deepEqual(sleeps, [6000]);
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.blockedUntil, NOW + 60 * 60 * 1000);
    assert.equal(state.keywords['词甲'].failureCount, 1);

    const requestCount = fake.requests.length;
    await assert.rejects(() => collectWeiboHot(source, opts), (error) => error.code === 'RATE_LIMITED');
    assert.equal(fake.requests.length, requestCount);
});

test('已有部分结果时遇到限流保留结果并停止后续关键词', async (t) => {
    const { stateFile } = tempState(t);
    const rateLimited = new Response('<html><body>Error: Cooling down before new visitor Cookies from https://m.weibo.cn/ may be fetched</body></html>', { status: 503 });
    const first = post('OK1', '词甲第一条');
    const fake = fakeFetch({ words: ['词甲', '词乙', '词丙'], keywordFeeds: { 词甲: postFeed([first]), 词乙: rateLimited } });
    const { options: opts } = options(stateFile, fake.fetchImpl);
    const result = await collectWeiboHot({ hotTopicLimit: 3, postsPerTopic: 1, limit: 10, intervalMs: 6000, cooldownMinutes: 30, maxAgeHours: 168 }, opts);

    assert.deepEqual(result.items.map((item) => item.url), [first.url]);
    assert.match(result.warnings.join(' '), /词乙.*冷却或限流/);
    assert.equal(result.provenance.completedTopics, 1);
    assert.equal(result.provenance.attemptedTopics, 2);
    assert.deepEqual(fake.requested(), ['/weibo/search/hot', '/weibo/keyword/词甲?limit=2', '/weibo/keyword/词乙?limit=2']);
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.blockedUntil, NOW + 60 * 60 * 1000);
});

test('新内置采集器可被注册、校验并规范化来源配置', () => {
    const registry = createBuiltinCollectorRegistry();
    const manifest = registry.getManifest('weibo-hot-collector');
    assert.equal(manifest.kind, 'collector');
    assert.deepEqual(manifest.collector.sourceTypes, ['weibo-hot']);
    assert.deepEqual(validateSourceConfiguration(manifest, normalizeWeiboHotConfig({})), []);
    const normalized = sourceInputForPlugin('weibo-hot-collector', { hotTopicLimit: 99, limit: 999 });
    assert.equal(normalized.sourceType, 'weibo-hot');
    assert.equal(normalized.sourceKey, 'weibo-hot:trending');
    assert.equal(normalized.label, '微博热搜博文');
    assert.equal(normalized.config.hotTopicLimit, 10);
    assert.equal(normalized.config.limit, 50);
});

test('内置适配器把博文包装为标准条目，并支持低成本的连接测试', async (t) => {
    const { root, stateFile } = tempState(t);
    const fake = fakeFetch({ words: ['测试话题'], keywordFeeds: { 测试话题: postFeed([post('T1', '测试博文')]) } });
    const adapter = createAdapter({ config: { workspaceRoot: root, rsshub: { baseUrl: 'http://127.0.0.1:1200' } }, fetchImpl: fake.fetchImpl, now: () => NOW, sleep: async () => {} });
    const result = await adapter.collect({}, { limits: { timeoutMs: 60000 } });
    assert.equal(result.status, 'ok');
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].raw.hotTopic, '测试话题');
    assert.equal(result.provenance.fetchMethod, 'rsshub-weibo-keyword');
    assert.equal(fs.existsSync(stateFile), true);

    const tested = await testWeiboHot({}, { baseUrl: 'http://127.0.0.1:1200', stateFile, fetchImpl: fake.fetchImpl, now: () => NOW, sleep: async () => {} });
    assert.equal(tested.ok, true);
    assert.equal(tested.itemCount, 1);
});
