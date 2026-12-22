export const RADAR_ENRICH_DEFAULTS = Object.freeze({
  perEventFetchLimit: 0,
  dailyFetchLimit: 0,
  failureCooldownMs: 3600000,
  maxContentChars: 30000,
  maxBulkEvents: 9,
  maxConcurrentEvents: 3,
});

function nonNegative(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback;
}

// All limits are opt-out: 0 disables the per-event fetch cap, the daily budget
// or the failure cooldown. Defaults keep a manual click bounded, but they are
// ordinary config (config.radarEnrich), not a property of URL fetch capability.
export function radarEnrichOptions(config = {}) {
  const raw = config?.radarEnrich && typeof config.radarEnrich === 'object' ? config.radarEnrich : {};
  return {
    perEventFetchLimit: nonNegative(raw.perEventFetchLimit, RADAR_ENRICH_DEFAULTS.perEventFetchLimit),
    dailyFetchLimit: nonNegative(raw.dailyFetchLimit, RADAR_ENRICH_DEFAULTS.dailyFetchLimit),
    failureCooldownMs: nonNegative(raw.failureCooldownMs, RADAR_ENRICH_DEFAULTS.failureCooldownMs),
    maxContentChars: Math.max(1000, nonNegative(raw.maxContentChars, RADAR_ENRICH_DEFAULTS.maxContentChars)),
    maxBulkEvents: Math.max(1, nonNegative(raw.maxBulkEvents, RADAR_ENRICH_DEFAULTS.maxBulkEvents)),
    maxConcurrentEvents: Math.max(1, nonNegative(raw.maxConcurrentEvents, RADAR_ENRICH_DEFAULTS.maxConcurrentEvents)),
  };
}

export function initDetails(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS radar_details(
    item_id INTEGER PRIMARY KEY REFERENCES radar_items(id) ON DELETE CASCADE,
    content TEXT NOT NULL, method TEXT NOT NULL, checked INTEGER NOT NULL, error TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS radar_detail_budget(day TEXT PRIMARY KEY, attempts INTEGER NOT NULL);`);
}

// Editorial priority, not a guarantee of accuracy. Never trust arbitrary
// "official" labels or lookalike hosts.
const publishers = [
  ['google', /google|谷歌|gemini|antigravity|deepmind/i],
  ['google.com', /google|谷歌|gemini|antigravity|deepmind/i],
  ['openai.com', /openai|chatgpt|gpt-|codex/i],
  ['anthropic.com', /anthropic|claude/i], ['claude.com', /claude/i],
  ['apple.com', /apple|苹果|macos|ios\b|iphone/i],
  ['microsoft.com', /microsoft|微软|windows|azure|copilot/i],
  ['deepseek.com', /deepseek|深度求索/i], ['meta.com', /\bmeta\b|llama/i],
  ['nvidia.com', /nvidia|英伟达/i], ['spacex.com', /spacex|星舰|starship/i],
  ['mozilla.org', /mozilla|firefox/i], ['reduxjs.org', /redux/i],
];
export function sourceKind(item){
  let url;
  try{url=new URL(item.url);}catch{return '';}
  const host=url.hostname.toLowerCase().replace(/\.$/,'');
  if(/^(docs|drive|sites|groups|forms|support\.community)\.google\.com$/.test(host))return '';
  if(publishers.some(([domain,topic])=>(host===domain||host.endsWith('.'+domain))&&topic.test(item.title)))return '官方站点';
  if(host==='github.com'&&/^\/[\w.-]+\/[\w.-]+(?:\/releases(?:\/tag\/[^/]+)?)?\/?$/.test(url.pathname))return '项目仓库';
  if(host==='arxiv.org'&&/^\/(abs|pdf)\//.test(url.pathname))return '论文原文';
  return '';
}

export function priority(item) {
  if(sourceKind(item))return -1;
  const scores = {fact:0,mixed:1,opinion:2,heat:3};
  return Math.min(4,...(item.origins || []).map(o=>scores[o.role] ?? 1));
}

const clean = (value, maxChars = 30000) => String(value || '').replace(/\s+/g,' ').trim().slice(0, maxChars);

export async function collectDetails({ db, event, now, root, fetcher, busy, inFlight = new Set(), options = {}, sourceFetch = null, toolContext = null, rssContentMinChars = 800 }) {
  if (typeof fetcher !== 'function') throw new Error('正文抓取需要配置 URL 抓取能力');
  const limits = radarEnrichOptions({ radarEnrich: options });
  const maxChars = limits.maxContentChars;
  const summaryMinChars = Math.max(1, nonNegative(rssContentMinChars, 800));
  const read=db.prepare('SELECT * FROM radar_details WHERE item_id=?');
  const write=db.prepare('INSERT OR REPLACE INTO radar_details(item_id,content,method,checked,error) VALUES(?,?,?,?,?)');
  const reserve=db.prepare(`INSERT INTO radar_detail_budget(day,attempts) VALUES(?,1)
    ON CONFLICT(day) DO UPDATE SET attempts=attempts+1 WHERE attempts<?`);
  const stats={attempted:0,fetched:0,reused:0,cached:0,failed:0,limited:false};
  const items=[...event.items].sort((a,b)=>priority(a)-priority(b)||b.first_seen-a.first_seen);
  for(const item of items){
    if(inFlight.has(item.id))continue;
    const old=read.get(item.id);
    // Older RSS records may contain flattened HTML and lists of related links.
    const summary=clean(String(item.summary||'').split(/\/?ph3媒体报道|<h3>媒体报道/)[0]
      .replace(/(?:figureimg|source|img|a)\s+(?:[\w-]+="[^"]*"\s*)+/gi,' ')
      .replace(/\/(?:span|figure|audio|strong|p|a)(?=[^\w]|$)/g,' '),maxChars);
    if(summary.length>=summaryMinChars && !/Article URL:/i.test(summary) && (!old?.content || old.method==='material')){
      if(old?.content!==summary){
        write.run(item.id,summary,'material',now,'');
        stats.reused++;
      }else stats.cached++;
      continue;
    }
    if(old?.content || (limits.failureCooldownMs>0 && old && now-old.checked<limits.failureCooldownMs)){
      if(old.content)stats.cached++;
      continue;
    }
    if((limits.perEventFetchLimit>0 && stats.attempted>=limits.perEventFetchLimit) || busy() || !item.url)continue;
    if(limits.dailyFetchLimit>0 && !reserve.run(new Date(now).toISOString().slice(0,10),limits.dailyFetchLimit).changes){stats.limited=true;continue;}
    stats.attempted++;
    inFlight.add(item.id);
    try{
      const input={targetUrl:item.url,title:item.title,root};
      if(sourceFetch&&Object.keys(sourceFetch).length)input.sourceFetch=sourceFetch;
      if(toolContext)input.toolContext=toolContext;
      const result=await fetcher(input);
      const record=result?.data||result||{};
      const content=clean(record?.content,maxChars);
      const method=String(record?.fetch_method||'fetch');
      if(result?.status!=='ok'||record?.status!=='ok'||content.length<200||content===summary||
        ['blocked','error-page','error','thin'].includes(record.evidence_level)||
        method==='rss-summary-fallback'||
        /^(just a moment|access denied|verify you are human|环境异常)/i.test(content)){
        const reason=result?.error?.message||(typeof result?.error==='string'?result.error:'')||record?.error||'未取得有效的补充正文';
        throw new Error(reason);
      }
      write.run(item.id,content,method,now,'');
      stats.fetched++;
    }catch(error){
      write.run(item.id,'','fetch',now,String(error.message).slice(0,180));
      stats.failed++;
    }
  }
  return stats;
}
