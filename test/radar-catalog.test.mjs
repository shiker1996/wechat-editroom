import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';
import { refreshRadarCatalog, attachRadarCatalog, radarDimensionGroups, radarDimensionFacets, selectRadarCatalogTargets, RADAR_CATALOG_TAG_LIMIT, RADAR_CATALOG_CARD_LIMIT, RADAR_CATALOG_TAG_VERSION, RADAR_CATALOG_CARD_VERSION } from '../server/features/collection/application/radar-catalog.mjs';

const account = {
  name: '雷达目录测试号', description: '关注 AI 产品与开发者生态',
  readerProfile: '开发者与知识工作者', contentPillars: ['AI 产品', '开源工程'],
};

function factsFor(row) {
  const title = row.title;
  if (title.includes('OpenAI')) return [['OpenAI', '发布', '新模型 Alpha', '发布', '产品发布', title]];
  if (title.includes('Anthropic')) return [['Anthropic', '回应', '监管质询', '争议回应', '官方声明', title]];
  if (title.includes('DeepSeek')) return [['DeepSeek', '开源', '推理工具', '开源', 'GitHub', title]];
  return [['作者', '裁员', '200 人', '裁员', '组织调整', title]];
}

function tagsFor(event) {
  const title = event.title;
  if (title.includes('OpenAI')) return {
    eventId: event.eventId, category: '产品与技术动态', marketScope: '全球', riskLevel: '低',
    subjects: ['OpenAI', '作者'], actions: ['产品发布', '发布'], occasions: ['模型发布', '官方公告'],
    keywords: ['OpenAI', 'Alpha'], reason: '产品发布事件',
  };
  if (title.includes('Anthropic')) return {
    eventId: event.eventId, category: '政策与公共议题', marketScope: '国外', riskLevel: '高',
    subjects: ['Anthropic', 'Anthropic', '用户'], actions: ['回应', '争议回应'], occasions: ['官方声明'],
    keywords: ['Anthropic', '监管'], reason: '监管回应事件',
  };
  if (title.includes('DeepSeek')) return {
    eventId: event.eventId, category: '开源项目与开发者生态', marketScope: '国内', riskLevel: '中',
    subjects: ['DeepSeek'], actions: ['开源发布'], occasions: ['GitHub'],
    keywords: ['DeepSeek', '开源'], reason: '开源项目事件',
  };
  return {
    eventId: event.eventId, category: '不存在的分类', marketScope: '火星', riskLevel: 'unknown',
    subjects: ['作者', '公司'], actions: ['未知动作'], occasions: ['随便'],
    keywords: ['裁员'], reason: '泛称与非法值回退测试',
  };
}

function catalogModels({ calls = [], valuePayloads = [], eventInputs = [], systemPrompts = [] } = {}) {
  return {
    config: {
      defaultProvider: 'catalog-test',
      providers: { 'catalog-test': { configured: true, maxOutputTokens: 8000, eventCardChunkSize: 3, eventCardConcurrency: 2 } },
    },
    complete: async ({ messages, purpose }) => {
      calls.push(purpose);
      const payload = JSON.parse(messages[1].content);
      if (purpose === 'radar-facts') return Object.fromEntries(payload.map((row) => [row.id, factsFor(row)]));
      if (purpose === 'radar-relations') return { pairs: payload.map(([index]) => [index, 'no', 0.2, '', '不同事件']) };
      if (purpose === 'radar-catalog-tags') {
        return { items: payload.events.map(tagsFor) };
      }
      if (purpose === 'event-card') {
        eventInputs.push(...payload);
        if (messages[0]?.content) systemPrompts.push(messages[0].content);
        return { items: payload.map((event) => {
          const titles = (event.articles || []).map((article) => String(article.title || ''));
          const hasNew = titles.some((title) => title.includes('新增报道'));
          return {
            event_id: event.event_id, conclusion: `${event.representative_title}：已形成近期事件卡。`,
            background: '事件背景',
            confirmed_facts: hasNew ? ['有一条已核实的公开事实', '新增报道带来的新事实'] : ['有一条已核实的公开事实'],
            source_increment: [],
            disagreements: [],
            timeline: hasNew ? [{ time: '2026-12-21', fact: '事件进入雷达' }, { time: '2026-12-22', fact: '新增报道补充新事实' }] : [{ time: '2026-12-21', fact: '事件进入雷达' }],
            unverified: [], angles: [],
          };
        }) };
      }
      if (purpose === 'radar-value') {
        valuePayloads.push(payload);
        return { scores: payload.events.map((event) => ({
          eventId: event.eventId, audienceFit: 90, usefulness: 85, informationGain: 80, differentiation: 75,
          evidenceAccess: 70, historyNovelty: 80, formatFit: 85, category: '产品与技术动态', format: '文章', reason: '贴合读者',
        })) };
      }
      throw new Error(`意外模型阶段：${purpose}`);
    },
  };
}

function setup(t) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const radar = new Radar(store, null, () => false, { accountContext: () => account });
  return { store, radar };
}

test('多事件早报的旧主体标签按当前事件过滤，避免跨事件挂组', (t) => {
  const { store } = setup(t);
  const db = store.db;
  const write = db.prepare('INSERT INTO radar_event_tags(event_id,fingerprint,tags_json,status,error,generated_at,updated_at) VALUES(?,?,?,?,?,?,?)');
  const events = [
    { id: 'jd', title: '京东集团向追觅科技注资', decision: { who: '京东集团' }, subjects: ['京东', '追觅', 'Kimi', 'SpaceX'] },
    { id: 'space', title: 'SpaceX 星舰试飞回收', decision: { who: 'SpaceX' }, subjects: ['京东', 'Kimi', 'SpaceX'] },
    { id: 'moon', title: '月之暗面发布 Kimi K3.2 Flash', decision: { who: 'Moonshot AI' }, subjects: ['月之暗面', 'Kimi', 'OpenAI'] },
    { id: 'open', title: 'OpenAI 发布 Voyager 计划', decision: { who: 'OpenAI' }, subjects: ['OpenAI', 'GPT-5.2', '美团'] },
  ];
  for (const event of events) write.run(event.id, 'old', JSON.stringify({ subjects: event.subjects }), 'ready', '', 1, 1);
  const attached = attachRadarCatalog(db, events).events;
  const groups = radarDimensionGroups(attached, 'who', { minCount: 1 }).groups;
  assert.deepEqual(groups.find((group) => group.value === '京东').events.map((event) => event.id), ['jd']);
  assert.deepEqual(groups.find((group) => group.value === 'Kimi').events.map((event) => event.id), ['moon']);
  assert.deepEqual(groups.find((group) => group.value === 'SpaceX').events.map((event) => event.id), ['space']);
  assert.deepEqual(groups.find((group) => group.value === 'OpenAI').events.map((event) => event.id), ['open']);
  assert.equal(groups.some((group) => group.value === '美团' || group.value === 'GPT-5.2'), false);
  assert.equal(radarDimensionFacets(attached).who.some((group) => group.value === '美团'), false);
});

test('生成标签时仅保留当前事件的主体，忽略模型混入的早报其他主体', async (t) => {
  const { store } = setup(t);
  const models = catalogModels();
  const complete = models.complete;
  models.complete = async (request) => {
    if (request.purpose === 'radar-catalog-tags') {
      const { events } = JSON.parse(request.messages[1].content);
      return { items: events.map((event) => ({
        eventId: event.eventId, category: '大厂与商业战略',
        subjects: ['京东', '追觅', 'Kimi', 'SpaceX'], actions: ['合作'], occasions: ['合作交易'],
      })) };
    }
    return complete(request);
  };
  const now = Date.now();
  await refreshRadarCatalog({
    db: store.db, models, modelConfig: models.config, accountContext: account, store, root: process.cwd(), now,
    events: [{
      id: 'jd', title: '京东集团向追觅科技注资', decision: { who: '京东集团' }, time: now,
      items: [{ id: 1, title: '京东注资；Kimi 发布；SpaceX 回收', url: 'https://example.org/digest', first_seen: now }],
    }],
  });
  const row = store.db.prepare('SELECT tags_json FROM radar_event_tags WHERE event_id=?').get('jd');
  assert.deepEqual(JSON.parse(row.tags_json).subjects, ['京东', '追觅']);
});

test('雷达近期事件自动打标、事件卡与分类/维度筛选', async (t) => {
  const { radar } = setup(t);
  radar.save('x', 'X', [
    { title: 'OpenAI 发布新模型 Alpha', url: 'https://example.org/openai-alpha', summary: 'OpenAI 发布新模型 Alpha。' },
    { title: 'Anthropic 回应监管质询', url: 'https://example.org/anthropic-regulator', summary: 'Anthropic 回应监管质询。' },
    { title: 'DeepSeek 开源推理工具', url: 'https://example.org/deepseek-tool', summary: 'DeepSeek 开源推理工具。' },
  ]);
  const calls = [], valuePayloads = [];
  const models = catalogModels({ calls, valuePayloads });
  const analyzed = await radar.analyze(models);
  await radar.evaluate(models);
  assert.equal(analyzed.catalog.tags.generated, 3);
  assert.equal(analyzed.catalog.cards.generated, 3);
  assert.ok(calls.includes('radar-catalog-tags'));
  assert.ok(calls.includes('event-card'));
  assert.deepEqual(valuePayloads[0].account.categories, ['产品与技术动态', '大厂与商业战略', '职场与组织变化', '开源项目与开发者生态', '行业趋势与市场变化', '政策与公共议题'], '雷达分类与常规批次使用同一默认回退');

  const data = radar.list('events');
  assert.equal(data.total, 3);
  assert.equal(data.catalog.tagged, 3);
  assert.equal(data.catalog.cards, 3);
  assert.deepEqual(data.categories, ['产品与技术动态', '大厂与商业战略', '职场与组织变化', '开源项目与开发者生态', '行业趋势与市场变化', '政策与公共议题']);
  const facet = Object.fromEntries(data.categoryFacets.map((item) => [item.name, item.count]));
  assert.equal(facet['产品与技术动态'], 1);
  assert.equal(facet['政策与公共议题'], 1);
  assert.equal(facet['开源项目与开发者生态'], 1);

  const openai = data.items.find((event) => event.title.includes('OpenAI'));
  assert.deepEqual(openai.tags.subjects, ['OpenAI'], '泛称主体“作者”被过滤');
  assert.deepEqual(openai.tags.actions, ['发布'], '动作别名归一且去重');
  assert.deepEqual(openai.tags.occasions, ['产品发布', '官方公告']);
  assert.equal(openai.tags.marketScope, '全球');
  assert.equal(openai.tags.category, '产品与技术动态');
  assert.equal(openai.tagStatus, 'ready');
  assert.match(openai.eventCard.conclusion, /OpenAI/);
  assert.equal(openai.eventCard.confirmed_facts[0], '有一条已核实的公开事实');

  const anthropic = data.items.find((event) => event.title.includes('Anthropic'));
  assert.deepEqual(anthropic.tags.subjects, ['Anthropic']);
  assert.deepEqual(anthropic.tags.actions, ['争议回应']);
  assert.deepEqual(anthropic.tags.occasions, ['官方公告']);
  assert.equal(anthropic.tags.riskLevel, '高');

  const deepseek = data.items.find((event) => event.title.includes('DeepSeek'));
  assert.deepEqual(deepseek.tags.actions, ['开源']);
  assert.deepEqual(deepseek.tags.occasions, ['开源发布']);

  const generic = radar.list('events').dimensions.who.map((item) => item.value);
  assert.deepEqual(generic, ['Anthropic', 'DeepSeek', 'OpenAI'], '泛称不进入主体分组');
  assert.match(data.dimensions.what.find((item) => item.value === '开源').count.toString(), /^1$/);

  assert.deepEqual(radar.list('events', 0, { dimension: 'who', value: 'OpenAI' }).items.map((event) => event.title), ['OpenAI 发布新模型 Alpha']);
  assert.deepEqual(radar.list('events', 0, { dimension: 'what', value: '开源' }).items.map((event) => event.title), ['DeepSeek 开源推理工具']);
  assert.deepEqual(radar.list('events', 0, { dimension: 'where', value: '官方公告' }).items.map((event) => event.title).sort(), ['Anthropic 回应监管质询', 'OpenAI 发布新模型 Alpha'].sort());
  assert.deepEqual(radar.list('events', 0, { category: '政策与公共议题' }).items.map((event) => event.title), ['Anthropic 回应监管质询']);
  const grouped = radar.list('events', 0, { grouped: true, groupBy: 'who' });
  assert.equal(grouped.grouped.dimension, 'who');
  assert.equal(grouped.grouped.taggedCount, 3);
  assert.deepEqual(grouped.grouped.otherEvents.map((event) => event.title).sort(), ['Anthropic 回应监管质询', 'DeepSeek 开源推理工具', 'OpenAI 发布新模型 Alpha']);

  const tagCalls = calls.filter((purpose) => purpose === 'radar-catalog-tags').length;
  const cardCalls = calls.filter((purpose) => purpose === 'event-card').length;
  const cached = await radar.analyze(models);
  assert.equal(cached.cached, true);
  assert.equal(cached.catalog.tags.cached, 3);
  assert.equal(cached.catalog.cards.cached, 3);
  assert.equal(calls.filter((purpose) => purpose === 'radar-catalog-tags').length, tagCalls, '相同事件证据复用标签缓存');
  assert.equal(calls.filter((purpose) => purpose === 'event-card').length, cardCalls, '相同事件证据复用事件卡缓存');
});

test('标签与事件卡共用同一候选范围和上限，非法分类与泛称标签安全回退', async (t) => {
  const { store } = setup(t);
  const calls = [];
  const models = catalogModels({ calls });
  const now = Date.now();
  const events = Array.from({ length: 4 }, (_, index) => ({
    id: `limit-${index + 1}`,
    title: index === 3 ? '某公司组织调整' : `OpenAI 发布新模型 Alpha ${index + 1}`,
    time: now - index * 1000,
    items: [{ id: 900 + index, title: index === 3 ? '某公司组织调整' : `OpenAI 发布新模型 Alpha ${index + 1}`, url: `https://example.org/${index}`, published: now, first_seen: now }],
  }));
  const result = await refreshRadarCatalog({
    db: store.db, models, modelConfig: models.config, events, accountContext: account, store, root: process.cwd(), now, tagLimit: 2, cardLimit: 2,
  });
  assert.equal(result.tagLimit, 2);
  assert.equal(result.cardLimit, 2);
  assert.equal(result.tags.targeted, 2);
  assert.equal(result.tags.generated, 2);
  assert.equal(result.cards.targeted, 2);
  assert.equal(result.cards.generated, 2);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM radar_event_tags').get().n, 2, '共享范围只保留 2 个标签事件');
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM radar_event_cards').get().n, 2, '共享范围只保留 2 个事件卡事件');
  assert.equal(RADAR_CATALOG_TAG_LIMIT, 100);
  assert.equal(RADAR_CATALOG_CARD_LIMIT, 100);
  assert.equal(RADAR_CATALOG_TAG_LIMIT, RADAR_CATALOG_CARD_LIMIT, '标签与事件卡使用同一上限');
  assert.equal(RADAR_CATALOG_TAG_VERSION, 'radar-event-tags-v3');
  assert.equal(RADAR_CATALOG_CARD_VERSION, 'radar-event-cards-v3');

  // 两种产物必须落在完全相同的 event_id 集合里。
  const tagIds = store.db.prepare('SELECT event_id FROM radar_event_tags ORDER BY event_id').all().map((row) => row.event_id);
  const cardIds = store.db.prepare('SELECT event_id FROM radar_event_cards ORDER BY event_id').all().map((row) => row.event_id);
  assert.deepEqual(tagIds, cardIds);
  assert.deepEqual(tagIds, ['limit-1', 'limit-2']);
});

test('低层标签回退：非法分类/地区/风险、未知动作与泛称主体', async (t) => {
  const { store } = setup(t);
  const calls = [], models = catalogModels({ calls });
  const now = Date.now();
  const events = [{
    id: 'fallback-event', title: '某公司组织调整', time: now,
    items: [{ id: 777, title: '某公司组织调整', url: 'https://example.org/fallback', published: now, first_seen: now }],
  }];
  await refreshRadarCatalog({ db: store.db, models, modelConfig: models.config, events, accountContext: account, store, root: process.cwd(), now, tagLimit: 1, cardLimit: 1 });
  const row = JSON.parse(store.db.prepare('SELECT tags_json FROM radar_event_tags WHERE event_id=?').get('fallback-event').tags_json);
  assert.equal(row.category, '未分类');
  assert.equal(row.marketScope, '未标注');
  assert.equal(row.riskLevel, '未评估');
  assert.deepEqual(row.subjects, []);
  assert.deepEqual(row.actions, ['其他']);
  assert.deepEqual(row.occasions, ['其他']);
});

test('同一稳定事件的追加报道触发事件卡增量更新并保留版本，成员移除时重建', async (t) => {
  const { store } = setup(t);
  const calls = [];
  const models = catalogModels({ calls });
  const now = 1_800_000_000_000;
  const item = (id, title) => ({ id, title, url: `https://example.org/item-${id}`, published: now, first_seen: now, publishedAt: new Date(now).toISOString() });
  const eventWith = (items) => ({
    id: 'stable-card-event', catalogId: 'stable-card-event', title: 'OpenAI 发布新模型 Alpha', time: now,
    items,
  });
  const refresh = (items, at) => refreshRadarCatalog({
    db: store.db, models, modelConfig: models.config, events: [eventWith(items)], accountContext: account,
    store, root: process.cwd(), now: at, tagLimit: 5, cardLimit: 5,
  });
  const versions = () => store.db.prepare('SELECT revision,card_json,item_ids_json,change_kind,added_item_ids_json,removed_item_ids_json FROM radar_event_card_versions WHERE canonical_id=? ORDER BY revision').all('stable-card-event')
    .map((row) => ({ ...row, card: JSON.parse(row.card_json), itemIds: JSON.parse(row.item_ids_json), added: JSON.parse(row.added_item_ids_json), removed: JSON.parse(row.removed_item_ids_json) }));
  const currentCard = () => JSON.parse(store.db.prepare('SELECT card_json FROM radar_event_cards WHERE event_id=?').get('stable-card-event').card_json);

  await refresh([item(901, 'OpenAI 发布新模型 Alpha')], now);
  assert.equal(currentCard().revision, 1);
  assert.equal(currentCard().evidenceItemCount, 1);
  assert.deepEqual(versions().map((entry) => [entry.revision, entry.change_kind, entry.added, entry.removed]), [[1, 'created', ['901'], []]]);

  await refresh([item(901, 'OpenAI 发布新模型 Alpha'), item(902, '新增报道：OpenAI 发布新模型 Alpha 的后续进展')], now + 60_000);
  const appended = currentCard();
  assert.equal(appended.revision, 2);
  assert.equal(appended.evidenceItemCount, 2);
  assert.deepEqual(appended.confirmed_facts, ['有一条已核实的公开事实', '新增报道带来的新事实'], '增量更新保留旧事实并追加新事实');
  assert.deepEqual(appended.timeline.map((entry) => entry.fact), ['事件进入雷达', '新增报道补充新事实']);
  const afterAppend = versions();
  assert.equal(afterAppend.length, 2);
  assert.equal(afterAppend[1].change_kind, 'incremental_update');
  assert.deepEqual(afterAppend[1].added, ['902']);
  assert.deepEqual(afterAppend[1].removed, []);
  assert.deepEqual(afterAppend[1].itemIds, ['901', '902']);

  await refresh([item(902, '新增报道：OpenAI 发布新模型 Alpha 的后续进展')], now + 120_000);
  const rebuilt = currentCard();
  assert.equal(rebuilt.revision, 3);
  assert.equal(rebuilt.evidenceItemCount, 1);
  const afterRemove = versions();
  assert.equal(afterRemove.length, 3);
  assert.equal(afterRemove[2].change_kind, 'rebuild_membership');
  assert.deepEqual(afterRemove[2].added, []);
  assert.deepEqual(afterRemove[2].removed, ['901']);
  assert.deepEqual(afterRemove[2].itemIds, ['902']);
});

test('事件全景按维度分组：只形成出现≥2次的分组，组内按时间倒序，其余进其他列表', () => {
  const events = [
    { id: 'o-old', time: 100, title: 'OpenAI 旧事件', tags: { subjects: ['OpenAI'], actions: ['发布'], occasions: ['产品发布'] } },
    { id: 'o-new', time: 300, title: 'OpenAI 新事件', tags: { subjects: ['OpenAI'], actions: ['产品更新'], occasions: ['产品发布'] } },
    { id: 'a-one', time: 200, title: 'Anthropic 事件', tags: { subjects: ['Anthropic'], actions: ['争议回应'], occasions: ['官方公告'] } },
    { id: 'solo', time: 50, title: '孤立事件', tags: { subjects: ['单次主体'], actions: ['其他'], occasions: ['其他'] } },
    { id: 'old', time: 10, title: '未打标历史', tags: null },
  ];
  const who = radarDimensionGroups(events, 'who');
  assert.equal(who.dimension, 'who');
  assert.deepEqual(who.groups.map((group) => ({ value: group.value, count: group.count, ids: group.events.map((event) => event.id) })), [
    { value: 'OpenAI', count: 2, ids: ['o-new', 'o-old'] },
  ]);
  assert.deepEqual(who.otherEvents.map((event) => event.id), ['a-one', 'solo']);
  assert.equal(who.taggedCount, 4);
  assert.equal(who.groupedEventCount, 2);
  const where = radarDimensionGroups(events, 'where');
  assert.deepEqual(where.groups.map((group) => [group.value, group.count]), [['产品发布', 2]]);
  const what = radarDimensionGroups(events, 'what');
  assert.equal(what.groups.length, 0, '每个动作只出现 1 次时不形成分组');
  assert.deepEqual(what.otherEvents.map((event) => event.id), ['o-new', 'a-one', 'o-old', 'solo']);
});

test('推荐/热榜/关注事件同时在标签与事件卡共享范围内优先，再补最近事件', async (t) => {
  const { store } = setup(t);
  const calls = [];
  const models = catalogModels({ calls });
  const now = Date.now();
  const events = [
    { id: 'priority-hot', catalogId: 'priority-hot', title: 'OpenAI 推荐热点事件', time: now - 7200000, items: [{ id: 801, title: 'OpenAI 推荐热点事件', url: 'https://example.org/p', published: now, first_seen: now }] },
    { id: 'latest-only', catalogId: 'latest-only', title: 'OpenAI 最新事件', time: now, items: [{ id: 802, title: 'OpenAI 最新事件', url: 'https://example.org/r', published: now, first_seen: now }] },
  ];
  await refreshRadarCatalog({
    db: store.db, models, modelConfig: models.config, events, accountContext: account, store, root: process.cwd(), now,
    tagLimit: 1, cardLimit: 1, priorityEventIds: ['priority-hot'],
  });
  const rows = store.db.prepare('SELECT event_id FROM radar_event_cards ORDER BY event_id').all().map((row) => row.event_id);
  assert.deepEqual(rows, ['priority-hot'], '优先事件占用本轮事件卡名额，不为最近事件额外增加调用');
  const tagRows = store.db.prepare('SELECT event_id FROM radar_event_tags ORDER BY event_id').all().map((row) => row.event_id);
  assert.deepEqual(tagRows, ['priority-hot'], '同一优先事件也必须进入标签范围，不能出现有卡无标签');
  const version = store.db.prepare('SELECT canonical_id,revision,change_kind FROM radar_event_card_versions').get();
  assert.deepEqual({ ...version }, { canonical_id: 'priority-hot', revision: 1, change_kind: 'created' });
});

test('共享目标选择：优先事件先占位，再按时间补齐，且超出范围的旧行被清理', async (t) => {
  const { store } = setup(t);
  const calls = [], models = catalogModels({ calls });
  const now = Date.now();
  const event = (id, time) => ({ id, title: `${id} OpenAI 事件`, time, items: [{ id: Number(id.replace(/\D/g, '')) || 1, title: `${id} OpenAI 事件`, url: `https://example.org/${id}`, published: now, first_seen: now }] });
  const events = [event('new-1', now), event('new-2', now - 1000), event('new-3', now - 2000), event('old-priority', now - 9_000_000)];
  const target = selectRadarCatalogTargets(events, 2, ['old-priority']);
  assert.deepEqual(target.map((item) => item.id), ['old-priority', 'new-1']);
  await refreshRadarCatalog({ db: store.db, models, modelConfig: models.config, events, accountContext: account, store, root: process.cwd(), now, tagLimit: 2, cardLimit: 2, priorityEventIds: ['old-priority'] });
  assert.deepEqual(store.db.prepare('SELECT event_id FROM radar_event_tags ORDER BY event_id').all().map((row) => row.event_id), ['new-1', 'old-priority']);
  assert.deepEqual(store.db.prepare('SELECT event_id FROM radar_event_cards ORDER BY event_id').all().map((row) => row.event_id), ['new-1', 'old-priority']);
  // 下一轮目标换成两个新事件后，旧行应被清理，标签与卡仍保持同一集合。
  await refreshRadarCatalog({ db: store.db, models, modelConfig: models.config, events, accountContext: account, store, root: process.cwd(), now: now + 1000, tagLimit: 2, cardLimit: 2 });
  const tagIds = store.db.prepare('SELECT event_id FROM radar_event_tags ORDER BY event_id').all().map((row) => row.event_id);
  const cardIds = store.db.prepare('SELECT event_id FROM radar_event_cards ORDER BY event_id').all().map((row) => row.event_id);
  assert.deepEqual(tagIds, ['new-1', 'new-2']);
  assert.deepEqual(cardIds, ['new-1', 'new-2']);
});

test('事件卡证据保留长 RSS 摘要中后段数字，并约束参数只归属到具体模型', async (t) => {
  const { radar } = setup(t);
  const lead = '<p>月之暗面发布首款 Flash 模型 Kimi K3.2 Flash，面向文档处理、信息抽取等日常高频任务。新模型支持100万Token上下文，可直接接收图片和视频。</p>';
  const parameterParagraph = '<p>此前，Kimi 的几次重要更新都围绕旗舰模型展开。K2发布时，总参数达到1万亿；到了K3，总参数推到2.8万亿；K3.1 Pro沿用了这一规模。以K3.1 Pro为例，它每处理一个Token会激活1040亿参数。直到这次发布，Kimi才有了自己的Flash版本。</p>';
  const longSummary = `<figure><img src="https://img.example/cover.png"></figure>${lead.repeat(6)}${parameterParagraph}`;
  assert.ok(longSummary.indexOf('总参数达到1万亿') > 300, '参数段位于摘要 300 字之后');
  radar.save('huxiu', 'Huxiu', [{
    title: 'OpenAI都发最强模型了，月之暗面为何还在推首个Flash？',
    url: 'https://www.huxiu.com/article/4915727.html',
    summary: longSummary,
    published: Date.now(),
  }, {
    title: '另一家公司发布新款办公应用',
    url: 'https://example.org/other-product',
    summary: '另一家公司发布新款办公应用，支持文档整理。',
    published: Date.now(),
  }]);
  const eventInputs = [], systemPrompts = [];
  const models = catalogModels({ eventInputs, systemPrompts });
  await radar.analyze(models);
  const input = eventInputs.find((event) => /Kimi|Flash/.test(event.representative_title));
  assert.ok(input, '事件卡模型应收到 Kimi 事件输入');
  const article = input.articles.find((item) => item.url?.includes('huxiu.com/article/4915727'));
  assert.ok(article, '虎嗅报道应进入事件卡证据');
  assert.match(article.summary, /总参数达到1万亿/);
  assert.match(article.summary, /激活1040亿参数/);
  assert.match(article.summary, /K3\.1 Pro/);
  assert.ok(article.summary.length > 500, '长 RSS 摘要不应只截前 300/500 字');
  assert.doesNotMatch(article.summary, /<figure|<img|<p>/);
  assert.match(systemPrompts[0], /数字和参数必须带对象与口径/);
  assert.match(systemPrompts[0], /本次模型自身参数规模未披露/);
  const skill = fs.readFileSync(new URL('../skills/event-card-generator/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /v1\.2\.0/);
  assert.match(skill, /前代、其他型号、竞品或行业数据，不得归到本次事件主体/);
});
