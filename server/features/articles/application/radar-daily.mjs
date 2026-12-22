const HOUR = 3600000;
export const DAILY_RANGE_HOURS = Object.freeze({ '24h': 24, '48h': 48, '72h': 72, '7d': 168 });
export const DAILY_MAX_RANGE_HOURS = 168;

const shanghai = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
const shanghaiTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

export function shanghaiDate(now = Date.now()) {
  return shanghai.format(new Date(now));
}

function rangeLabel(from, to) {
  return `${shanghaiTime.format(new Date(from))} — ${shanghaiTime.format(new Date(to))}`;
}

function positiveNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

// 早报事件按“事件时间”（该事件最近一条素材的发布/发现时间）落在范围内筛选。
// 雷达热数据保留近 7 天，因此自定义范围也限定在这 7 天内，避免空范围误导。
export function normalizeDailyRange(input = {}, now = Date.now()) {
  const validPreset = Object.hasOwn(DAILY_RANGE_HOURS, String(input.preset || '')) ? String(input.preset) : '';
  const explicitFrom = positiveNumber(input.from);
  const explicitTo = positiveNumber(input.to);
  const preset = validPreset || (explicitFrom === null && explicitTo === null ? '24h' : '');
  const hours = preset ? DAILY_RANGE_HOURS[preset] : 24;
  let to = explicitTo ?? now;
  let from = explicitFrom ?? (to - hours * HOUR);
  if (from >= to) throw new Error('早报开始时间必须早于结束时间');
  if (to > now + 120000) throw new Error('早报结束时间不能晚于当前时间');
  to = Math.min(to, now + 60000);
  if (from < now - DAILY_MAX_RANGE_HOURS * HOUR - 10 * 60000) {
    throw new Error('热点雷达事件仅保留近 7 天，请缩短早报时间范围');
  }
  return { from, to, preset, hours: Number(((to - from) / HOUR).toFixed(2)), label: rangeLabel(from, to) };
}

function tagsOf(event) {
  return event.tags || {};
}

export function radarEventView(event) {
  const tags = tagsOf(event);
  const card = event.eventCard || {};
  return {
    id: String(event.id),
    title: event.title || card.title || '',
    time: event.time,
    score: Number(event.score || 0),
    scoreDelta: Number(event.scoreDelta || 0),
    trend: event.trend || 'steady',
    category: tags.category || '',
    subjects: [...new Set([...(tags.subjects || []), tags.subject].filter(Boolean))],
    actions: [...new Set([...(tags.actions || []), tags.actionType].filter(Boolean))],
    occasions: [...new Set([...(tags.occasions || []), tags.occasion].filter(Boolean))],
    conclusion: card.conclusion || '',
    background: card.background || '',
    confirmedFacts: Array.isArray(card.confirmed_facts) ? card.confirmed_facts.length : 0,
    timelineCount: Array.isArray(card.timeline) ? card.timeline.length : 0,
    unverifiedCount: (card.unverified || []).length + (card.disagreements || []).length,
    platforms: Number(event.platforms || 0),
    itemCount: event.items?.length || 0,
  };
}

function textOf(item) {
  if (typeof item === 'string') return item.trim();
  return String(item?.claim || item?.statement || item?.fact || item?.text || item?.description || '').trim();
}

export function radarNewsItem(event) {
  const card = event.eventCard || {};
  const facts = (card.confirmed_facts || card.key_facts || []).map(textOf).filter(Boolean);
  const uncertainties = [...(card.unverified || []), ...(card.disagreements || [])].map(textOf).filter(Boolean);
  const sources = (event.items || []).map((item) => {
    const labels = [...new Set((item.origins || []).map((origin) => origin.label).filter(Boolean))];
    const time = Number(item.published ?? item.first_seen ?? event.time);
    return {
      title: String(item.title || '').trim(),
      source: labels.slice(0, 2).join(' / ') || item.sources || '热点雷达',
      url: item.url || '',
      time: Number.isFinite(time) && time > 0 ? new Date(time).toISOString() : '',
    };
  }).filter((item) => item.url);
  return {
    event_id: String(event.id),
    title: event.title || card.title || '',
    conclusion: card.conclusion || '',
    background: card.background || '',
    key_facts: facts,
    uncertainties,
    sources,
    event_time: new Date(Number(event.time) || Date.now()).toISOString(),
    heat_score: Number(event.score || 0),
    category: tagsOf(event).category || '',
  };
}

// 把读者选择的事件归纳成早报的“阅读视角”：优先取所选事件中出现最多的
// 主体 / 动作 / 场合；没有标签时退回时间范围主题，不让模型把泛化新闻当焦点。
export function radarDailyFocus(events, range) {
  const dimensions = [
    { field: 'subjects', dimension: 'who' },
    { field: 'actions', dimension: 'what' },
    { field: 'occasions', dimension: 'where' },
  ];
  const relations = [];
  const labels = [];
  const usedDimensions = [];
  for (const { field, dimension } of dimensions) {
    const groups = new Map();
    for (const event of events) {
      for (const value of new Set(tagsOf(event)[field] || [])) {
        if (!value) continue;
        if (!groups.has(value)) groups.set(value, []);
        groups.get(value).push(String(event.id));
      }
    }
    const top = [...groups].sort((a, b) => b[1].length - a[1].length)
      .slice(0, dimension === 'who' ? 2 : 1);
    for (const [value, eventIds] of top) {
      relations.push({ dimension, key: value, label: value, eventIds });
      if (!labels.includes(value)) labels.push(value);
    }
    if (top.length) usedDimensions.push(dimension);
  }
  if (!relations.length) {
    labels.push(`${range.label} 热点精选`);
  }
  return {
    source: 'radar',
    labels,
    dimensions: usedDimensions,
    relations,
    timeRange: { from: range.from, to: range.to, label: range.label },
    eventIds: events.map((event) => String(event.id)),
  };
}

export function ensureDailyReportBatch(store, date = shanghaiDate()) {
  const existing = store.db.prepare("SELECT id FROM batches WHERE batch_type='daily' AND batch_date=? ORDER BY created_at ASC LIMIT 1").get(date);
  if (existing) return store.getBatch(existing.id);
  return store.createBatch({
    date,
    title: `每日早报｜${date}`,
    note: '热点雷达指定时间范围生成；系统自动归档的早报存储，不参与批次采集与研判。',
    batchType: 'daily',
    requestedTracks: [],
    curationMode: '',
  });
}

export function latestDailyReportBatch(store) {
  const row = store.db.prepare("SELECT id FROM batches WHERE batch_type='daily' ORDER BY batch_date DESC, created_at DESC LIMIT 1").get();
  return row ? store.getBatch(row.id) : null;
}

/**
 * 往期早报归档：新版雷达早报（batch_type='daily'）与历史批次里保存过的
 * daily-final / daily-draft 旧版批次早报统一列出，按日期倒序；同一天优先新版。
 * 返回条目不改变批次可见性，普通批次列表仍排除 daily 存储容器。
 */
export function listDailyBriefBatches(store, limit = 40) {
  const dailyRows = store.db.prepare("SELECT * FROM batches WHERE batch_type='daily'").all();
  const legacyRows = store.db.prepare(`SELECT b.* FROM batches b
    WHERE b.batch_type<>'daily' AND EXISTS (
      SELECT 1 FROM documents d WHERE d.batch_id=b.id AND d.kind IN ('daily-final','daily-draft')
    )`).all();
  const combined = [
    ...dailyRows.map((row) => ({ row, source: 'radar' })),
    ...legacyRows.map((row) => ({ row, source: 'batch' })),
  ].sort((a, b) => String(b.row.batch_date || '').localeCompare(String(a.row.batch_date || ''))
    || (a.source === b.source ? 0 : a.source === 'radar' ? -1 : 1)
    || String(b.row.created_at || '').localeCompare(String(a.row.created_at || '')));
  const seen = new Set();
  const entries = [];
  for (const { row, source } of combined) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const batch = store.getBatch(row.id);
    if (!batch) continue;
    const docs = store.listDocuments(row.id).filter((item) => item.kind === 'daily-final' || item.kind === 'daily-draft');
    const final = docs.find((item) => item.kind === 'daily-final');
    const draft = docs.find((item) => item.kind === 'daily-draft');
    entries.push({
      batch, source, batchId: row.id, date: row.batch_date || row.created_at?.slice(0, 10) || '',
      batchTitle: row.title || '', title: final?.title || draft?.title || row.title || '每日早报',
      hasArticle: Boolean(final),
      updatedAt: final?.updated_at || final?.created_at || row.updated_at || row.created_at || '',
    });
    if (entries.length >= limit) break;
  }
  return entries;
}

export function dailyJobView(job) {
  let parsed = {};
  try { parsed = JSON.parse(job.result_json || '{}'); } catch {}
  const focuses = Array.isArray(parsed.focuses) ? parsed.focuses
    : Array.isArray(parsed.focus) ? parsed.focus
      : Array.isArray(parsed.relations) ? parsed.relations : [];
  return {
    id: job.id, status: job.status, progress: job.progress, error: job.error, failure: job.failure || null,
    provider: job.provider, focuses, source: parsed.source || 'batch', outputKind: parsed.outputKind === 'social' ? 'social' : 'article',
    range: parsed.range || null, eventIds: parsed.eventIds || [], createdAt: job.created_at, updatedAt: job.updated_at,
  };
}
