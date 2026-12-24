import { randomUUID } from 'node:crypto';
import { CollectionRunner } from './collection-runner.mjs';
import { canonicalCollectedUrl } from '../domain/collection-quality.mjs';
import { radarItemIdentities, backfillRadarItemIdentities, findRadarItem } from '../domain/radar-item-identity.mjs';
import { planRepoDiscoveryQueries } from '../llm/repo-discovery.mjs';
import { createBuiltinCollectorRegistry } from '../../../platform/collectors/builtin-registry.mjs';
import { createCollectorRuntime } from '../../../platform/collectors/runtime-registry.mjs';
import { getAccountContext } from '../../../platform/application/account-context-service.mjs';
import { fetchUrlContent } from '../../../platform/integrations/source-fetcher.mjs';
import { RadarModelUsage } from './radar-ai.mjs';
import { RadarInferenceQueue } from './radar-queue.mjs';
import { evaluateRadarEvents, eventEvidenceDigest, generateRadarTopics, RADAR_RECOMMEND_MIN_SCORE, recommendationFor } from './radar-insights.mjs';
import { editorialCategoriesFor } from '../../research/domain/editorial-categories.mjs';
import { collectDetails, initDetails, radarEnrichOptions, sourceKind } from './radar-detail.mjs';
import { generateRadarEventCards, attachRadarCatalog, radarDimensionFacets, radarDimensionGroups, radarEventCategory, refreshRadarCatalog, RADAR_CATALOG_CARD_LIMIT, RADAR_CATALOG_PRIORITY_LIMIT, RADAR_CATALOG_TAG_LIMIT } from './radar-catalog.mjs';
import { readRadarCanonicalMap } from './radar-lineage.mjs';
import { attachRadarEvidence, enrichRadarEvidence, publicEvidenceSummary, radarEvidenceOptions, readRadarEvidenceSnapshot, selectRadarEvidenceTargets } from './radar-evidence.mjs';

import { currentJudgment, judgeRadar } from './radar-judgment.mjs';
import { radarEvents } from '../../../../public/src/core/radar-events.js';

const front={id:-2,source_key:'radar:hn-front',source_type:'hn',label:'Hacker News · 热门讨论'};
const hn = {id:-1, source_key:'radar:hn', source_type:'hn', label:'Hacker News · 最新'};
const minute = 60000;
const day = 86400000;
const heatBucket = 5 * minute;
export const RADAR_ROLES = Object.freeze(['fact','heat','opinion','mixed']);
export const RADAR_MODES = Object.freeze(['auto','push','manual','heat']);
export const RADAR_INTERVALS = Object.freeze([0,5,15,30,60,120,180,240]);
const GROUPED = new Set(['hot','events','rising','recommend','following']);

const normalizeRole = value => {
  const role=String(value||'').trim();
  if(!RADAR_ROLES.includes(role))throw new Error('来源角色只能是事实、热度、观点或混合');
  return role;
};

function defaultRole(source={}) {
  const key=String(source.source_key||source.key||'');
  const type=String(source.source_type||source.type||'');
  if(key==='radar:hn'||key==='radar:hn-front'||key.startsWith('reddit:')||key.startsWith('x:')||
    source.plugin_id==='reddit-collector'||source.plugin_id==='x-search-collector'||source.plugin_id==='weibo-hot-collector'||type==='x'||type==='twitter'||type==='reddit'||type==='weibo-hot')return 'heat';
  if(key.startsWith('wechat:')||source.plugin_id==='wechat-account-collector'||type==='wechat')return 'opinion';
  if(source.plugin_id==='feed-collector'||source.plugin_id==='rsshub-collector')return /^direct:https?:\/\/(?:www\.)?hnrss\.org(?:\/|$)/i.test(key)?'heat':'fact';
  return 'mixed';
}

function sourceTypeOf(source={}) {
  return source.source_type||source.type||String(source.source_key||source.key||'').split(':')[0]||'other';
}

function nearestAllowed(value) {
  return [15,30,60,120,180].reduce((best,n)=>Math.abs(n-value)<Math.abs(best-value)?n:best,60);
}

// A compact, deterministic version of the plan's seven-day yield policy.
// The scheduler re-evaluates it at most once per day, never on every poll.
export function adaptiveMinutesFor(source={}, runs=[]) {
  const key=String(source.source_key||source.key||'');
  const type=sourceTypeOf(source);
  let bounds={min:15,def:60,max:120};
  if(key==='radar:hn-front')bounds={min:30,def:60,max:180};
  else if(key==='radar:hn')bounds={min:15,def:30,max:120};
  else if(type==='reddit'||defaultRole(source)==='heat')bounds={min:30,def:60,max:180};
  else if(type==='direct'||type==='feed')bounds={min:15,def:60,max:120};
  const ok=(runs||[]).filter(run=>run.status==='ok');
  if(!ok.length)return bounds.def;
  const average=ok.reduce((sum,run)=>sum+Number(run.added||0),0)/ok.length;
  let target;
  if(average>=3)target=bounds.min;
  else if(average>=1)target=bounds.def;
  else if(average>=0.25)target=(bounds.def+bounds.max)/2;
  else target=bounds.max;
  return Math.max(bounds.min,Math.min(bounds.max,nearestAllowed(target)));
}

// Same single-source binding as window-discovery, without window jobs or batch writes.
export function radarCollector(root, config, settings) {
  return async source => {
    if(source===hn || source===front){
      const endpoint=source===front?'search?tags=front_page&hitsPerPage=50':'search_by_date?tags=story&hitsPerPage=100';
      const response=await fetch('https://hn.algolia.com/api/v1/'+endpoint,
        {redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!response.ok)throw new Error('HN HTTP '+response.status);
      const {hits}=await response.json();
      return hits.filter(hit=>hit.title && hit.objectID).map(hit=>({
        title:hit.title, publishedAt:hit.created_at, story:hit.objectID, points:hit.points, comments:hit.num_comments,
        url:/^https?:\/\//i.test(hit.url)&&URL.canParse(hit.url)?hit.url:'https://news.ycombinator.com/item?id='+hit.objectID
      }));
    }
    let githubQueries=[];
    if(source.source_type==='github-ai'){
      // Interest discovery in batches can ask a model for fresh query groups.
      // Radar refresh stays model-free: reuse a valid cache or the built-in
      // scenario queries instead.
      const manifest=createBuiltinCollectorRegistry().getManifest('github-discovery-collector');
      let values={};
      try{values=settings?.resolve({extensionType:'collector',extensionId:manifest.id,manifest})?.values||{};}catch{}
      const planned=await planRepoDiscoveryQueries({workspaceRoot:config.workspaceRoot||root,gateway:null,
        refreshDays:Number(values.refreshDays)||7,maxQueries:Number(values.maxQueries)||6});
      githubQueries=(planned.queries||[]).map(query=>({...query,limit:Number(values.perQueryLimit)||15}));
    }
    const registry = await createCollectorRuntime({root, config, githubQueries,
      configurationResolver: manifest => settings.resolve({extensionType:'collector',extensionId:manifest.id,manifest})});
    const runner = new CollectionRunner({registry:{get:id=>registry.get(id)},sourceRepository:{listEnabled:()=>[source]}});
    const result = await runner.run({batchId:'radar-'+randomUUID(),sourceIds:[source.id],limits:{maxItems:100}});
    if(result.status !== 'ok') throw new Error(result.results[0]?.error?.message || '采集失败');
    return result.items;
  };
}

export class Radar {
  busy = new Set();
  analysis = null;
  evaluation = null;
  topicJobs = new Map();
  constructor(store, collect, batchBusy = () => false, options = {}) {
    this.store = store;
    this.batchBusy = batchBusy;
    this.db = store.db;
    initDetails(this.db);
    backfillRadarItemIdentities(this.db);
    this.config = options.config || {};
    this.detailFetcher = options.detailFetcher || fetchUrlContent;
    this.repositoryInspector = options.repositoryInspector;
    this.sources = store.repositories.collectionSources;
    this.collect = collect;
    this.now = options.clock || (() => Date.now());
    this.models = options.models || null;
    this.root = options.root || process.cwd();
    this.usage = new RadarModelUsage(this.db, { now: this.now });
    this.accountContext = options.accountContext || (() => getAccountContext({ workspaceRoot: options.root || process.cwd() }));
    this.queue = new RadarInferenceQueue(this.db, { now: this.now, handlers: {
      analyze: async () => this.analyze(),
      evaluate: async () => this.evaluate(),
    } });
  }

  catalog(){
    return [hn,front,...this.sources.listEnabled()];
  }

  _sourceCatalog(){
    const listed=typeof this.sources.list==='function'?this.sources.list():this.sources.listEnabled();
    return [hn,front,...listed];
  }

  _ensureSource(source,label,type,{mode='manual',role=defaultRole({source_key:source})}={}){
    const existing=this.db.prepare('SELECT * FROM radar_schedule WHERE source=?').get(source);
    const safeMode=RADAR_MODES.includes(mode)?mode:'manual';
    const safeRole=RADAR_ROLES.includes(role)?role:defaultRole({source_key:source});
    if(!existing){
      this.db.prepare(`INSERT INTO radar_schedule(source,label,type,mode,role,minutes,due,adaptive,adapted_at,created_at,error)
        VALUES(?,?,?,?,?,0,0,0,NULL,?,'')`).run(source,String(label||source),String(type||sourceTypeOf({source_key:source})),safeMode,safeRole,this.now());
    }else{
      this.db.prepare(`UPDATE radar_schedule SET label=COALESCE(NULLIF(?,''),label),type=COALESCE(NULLIF(?,''),type),
        role=CASE WHEN (type IS NULL OR type='') THEN ? ELSE role END WHERE source=?`)
        .run(String(label||''),String(type||''),safeRole,source);
    }
  }

  status(){
    const enabled=this.catalog();
    const enabledKeys=new Set(enabled.map(source=>source.source_key));
    const internal=this._sourceCatalog();
    const internalKeys=new Set(internal.map(source=>source.source_key));
    const rows=this.db.prepare('SELECT * FROM radar_schedule').all();
    const byKey=new Map(rows.map(row=>[row.source,row]));
    const result=internal.map(source=>{
      const row=byKey.get(source.source_key);
      const active=enabledKeys.has(source.source_key);
      return {key:source.source_key,name:source.label,type:source.source_type,source_type:source.source_type,fetchable:active,enabled:active,
        mode:'manual',role:defaultRole(source),minutes:0,adaptive:0,due:0,added:0,error:'',duration_ms:0,scanned:0,
        ...(row?Object.fromEntries(Object.entries(row).filter(([key])=>key!=='source')):{}),
        role:row&&row.type&&row.role?row.role:defaultRole(source),busy:active&&this.busy.has(source.source_key)};
    });
    for(const row of rows){
      if(internalKeys.has(row.source))continue;
      // Old schedule rows could outlive a disabled/removed collection source.
      // Keep them dormant; enabled sources return through the live catalog.
      if(row.mode!=='push'&&!row.type)continue;
      const type=row.type||sourceTypeOf({source_key:row.source});
      const mode=row.mode==='push'?'push':'manual';
      result.push({key:row.source,name:row.label||row.source,type,source_type:type,fetchable:false,enabled:mode==='push',
        mode,role:row.role||defaultRole({source_key:row.source}),minutes:0,adaptive:0,due:0,added:0,error:'',duration_ms:0,scanned:0,
        ...Object.fromEntries(Object.entries(row).filter(([key])=>key!=='source')),mode,minutes:0,adaptive:0,due:0,busy:this.busy.has(row.source)});
    }
    const stats=new Map(this.db.prepare(`SELECT source,count(*) AS runs,sum(added) AS added FROM radar_runs
      WHERE finished>=? GROUP BY source`).all(this.now()-7*day).map(row=>[row.source,row]));
    return result.map(item=>{
      const stat=stats.get(item.key);
      const runs=Number(stat?.runs||0);
      return {...item,runs7d:runs,added7d:Number(stat?.added||0),avgAdded7d:runs?Math.round(Number(stat.added||0)/runs*10)/10:0};
    });
  }

  save(source,label,items,options={}){
    if(!Array.isArray(items))throw new TypeError('雷达素材必须是数组');
    const now=this.now();
    const prepared=[];
    for(const row of items){
      const url=canonicalCollectedUrl(row.url);
      if(!url || !/^https?:\/\//i.test(url) || !URL.canParse(url) || !row.title) throw new Error('雷达素材需要标题和 HTTP(S) 链接');
      const summary=String(row.summary || row.description || '').slice(0,5000);
      const published=Date.parse(row.publishedAt || '');
      let role='';
      if(row.role!=null&&row.role!=='')role=normalizeRole(row.role);
      prepared.push({url,title:String(row.title).trim(),summary,published:Number.isFinite(published)?published:null,role,row});
    }
    const canonical=this.catalog().find(entry=>entry.source_key===source);
    const roleOption=options.role?normalizeRole(options.role):undefined;
    this._ensureSource(source,canonical?.label||label,canonical?.source_type||sourceTypeOf({source_key:source}),{
      mode:canonical?'manual':'push',role:roleOption||defaultRole(canonical||{source_key:source}),
    });
    if(roleOption)this.db.prepare('UPDATE radar_schedule SET role=? WHERE source=?').run(roleOption,source);
    const insert=this.db.prepare('INSERT OR IGNORE INTO radar_items(url,title,summary,published,first_seen,last_seen,role_override) VALUES(?,?,?,?,?,?,?)');
    const update=this.db.prepare("UPDATE radar_items SET last_seen=?,published=coalesce(published,?),summary=CASE WHEN length(coalesce(summary,'')) < length(?) THEN ? ELSE summary END WHERE id=?");
    const remember=this.db.prepare('INSERT OR IGNORE INTO radar_item_identities(identity,item_id) VALUES(?,?)');
    const byUrl=this.db.prepare('SELECT id FROM radar_items WHERE url=?');
    const origin=this.db.prepare('INSERT OR REPLACE INTO radar_origins VALUES(?,?,?)');
    const metrics=this.db.prepare(`INSERT INTO radar_hn VALUES(?,?,?,?,?)
      ON CONFLICT(item_id) DO UPDATE SET story=excluded.story,points=excluded.points,
      comments=excluded.comments,observed=excluded.observed
      WHERE story=excluded.story OR excluded.points+excluded.comments>points+comments`);
    let added=0;
    let result;
    this.db.exec('SAVEPOINT radar_save');
    try {
      for(const entry of prepared){
        const keys=radarItemIdentities(entry.url,source,entry.row);
        let id=findRadarItem(this.db,source,entry,keys);
        if(id==null){
          const inserted=insert.run(entry.url,entry.title,entry.summary,entry.published,now,now,entry.role);
          added+=inserted.changes;
          id=byUrl.get(entry.url).id;
        }
        update.run(now,entry.published,entry.summary,entry.summary,id);
        for(const key of keys)remember.run(key,id);
        if(entry.role)this.db.prepare('UPDATE radar_items SET role_override=? WHERE id=?').run(entry.role,id);
        origin.run(id,source,String(label||canonical?.label||source));
        const row=entry.row;
        if((source===hn.source_key||source===front.source_key)&&/^\d+$/.test(String(row.story)))
          metrics.run(id,String(row.story),row.points||0,row.comments||0,now);
      }
      this.db.exec('RELEASE radar_save');
      this.db.prepare('UPDATE radar_schedule SET checked=?,added=?,error=?,scanned=? WHERE source=?')
        .run(now,added,'',items.length,source);
      result={added,duplicates:items.length-added};
    } catch(error) {
      this.db.exec('ROLLBACK TO radar_save; RELEASE radar_save');
      throw error;
    }
    if(items.length)this.enqueueInference('analyze','collection');
    return result;
  }

  _guarded(models){
    if(!models||typeof models.complete!=='function')return models;
    return {complete: input => this.usage.complete(input, () => models.complete(input))};
  }

  enqueueInference(kind,reason='manual'){
    return {...this.queue.enqueue(kind,{reason}),queue:this.queue.status()};
  }

  queueStatus(){
    return this.queue.status();
  }

  async enrich(eventId,models=this.models){
    if(this.enriching||this.analysis||this.batchBusy())throw new Error('正在采集或分析，请稍后再补充');
    const now=this.now();
    const limits=radarEnrichOptions(this.config);
    const bulk=Array.isArray(eventId);
    const ids=new Set((bulk?eventId:[eventId]).map(String));
    if(!ids.size||ids.size>limits.maxBulkEvents)throw new Error(`一次请提交 1 到 ${limits.maxBulkEvents} 个事件`);
    const events=this._allEvents(now).events.filter(e=>ids.has(String(e.id)));
    if(!events.length)throw new Error('事件已变化，请刷新列表');
    const sourceFetch=this.config?.sourceFetch&&typeof this.config.sourceFetch==='object'?this.config.sourceFetch:null;
    const rssContentMinChars=Number(this.config?.sourceFetch?.rssContentMinChars)||800;
    const toolContext={store:this.store,consumerId:'radar-enrich'};
    const run=(async()=>{
      const canonical=readRadarCanonicalMap(this.db), results=[], target=new Map();
      const pending=[...events], inFlight=new Set();
      const worker=async()=>{
        while(pending.length){
          const event=pending.shift();
          const stats=await collectDetails({db:this.db,event,now,root:this.root,fetcher:this.detailFetcher,busy:()=>this.batchBusy(),inFlight,
            options:limits,sourceFetch,toolContext,rssContentMinChars});
          results.push({eventId:String(event.id),...stats});
          event.catalogId=canonical.get(String(event.id))||String(event.id);
          target.set(event.catalogId,event);
        }
      };
      await Promise.all(Array.from({length:Math.min(events.length,limits.maxConcurrentEvents)},worker));
      const evidence=await enrichRadarEvidence({db:this.db,events:[...target.values()],now,root:this.root,config:this.config,
        options:limits,store:this.store,fetcher:this.detailFetcher,repositoryInspector:this.repositoryInspector,
        consumerId:'radar-enrich',fetchSources:false,force:true});
      const ready=[...target.values()].filter(e=>e.items.some(i=>this.db.prepare("SELECT 1 FROM radar_details WHERE item_id=? AND content<>''").get(i.id)));
      const cards=ready.length&&!this.batchBusy()&&models?.complete
        ?await generateRadarEventCards({db:this.db,models:this._guarded(models),modelConfig:models.config,
          target:ready,store:this.store,root:this.root,now:this.now()}):null;
      return bulk?{results,cards,evidence:evidence.summary}:{...results[0],cards,evidence:evidence.summary};
    })();
    this.enriching=run;
    try{return await run;}finally{this.enriching=null;}
  }

  async analyze(models=this.models){
    if(this.enriching)await this.enriching.catch(()=>{});
    if(!models||typeof models.complete!=='function')throw new Error('模型服务尚未就绪');
    if(this.analysis)return this.analysis;
    const run=(async()=>{
      const at=this.now();
      const result=await judgeRadar(this.db,this._guarded(models),{now:at});
      let evidence=null;
      const evidenceOptions=radarEvidenceOptions(this.config);
      if(evidenceOptions.enabled){
        const candidates=this._allEvents(at).events;
        const followedIds=candidates.filter(event=>this._followForEvent(event)).map(event=>String(event.id));
        const targets=selectRadarEvidenceTargets(candidates,{limit:evidenceOptions.autoEventLimit,followedIds});
        evidence=await enrichRadarEvidence({db:this.db,events:targets,now:at,root:this.root,config:this.config,
          options:{...radarEnrichOptions(this.config),perEventFetchLimit:evidenceOptions.perEventFetchLimit,
            maxConcurrentEvents:evidenceOptions.maxConcurrentEvents},
          store:this.store,fetcher:this.detailFetcher,repositoryInspector:this.repositoryInspector,
          consumerId:'radar-evidence',busy:()=>false});
      }
      this.snapshotHeat(at);
      // 仅最近事件进入标签/事件卡验证范围；历史事件组不补。目录增强失败不
      // 影响已完成的归组结果，下一次分析或入队会按指纹只重试未完成项。
      let catalog=null;
      const modelConfig=models?.config||this.models?.config||null;
      if(modelConfig){
        try{
          const canonicalByEvent=readRadarCanonicalMap(this.db);
          const decorated=this._decorateEvents(this._allEvents(at).events,{now:at}).map(event=>({...event,catalogId:canonicalByEvent.get(String(event.id))||String(event.id)}));
          // 事件卡在“最近 50 个”之外优先覆盖推荐/热榜头部与已关注事件，
          // 保证前三个事件列表首屏都有可读摘要；每轮仍受 cardLimit 总量约束。
          const byRecommend=[...decorated].filter(event=>event.value&&!event.valueStale)
            .sort((a,b)=>Number(b.recommendScore??-1)-Number(a.recommendScore??-1)||Number(b.time||0)-Number(a.time||0))
            .slice(0,RADAR_CATALOG_PRIORITY_LIMIT);
          const byHeat=[...decorated].filter(event=>Number(event.time||0)>=at-72*3600000)
            .sort((a,b)=>Number(b.score||0)-Number(a.score||0)||Number(b.time||0)-Number(a.time||0))
            .slice(0,RADAR_CATALOG_PRIORITY_LIMIT);
          const followed=[...decorated].filter(event=>event.followed)
            .sort((a,b)=>Number(b.time||0)-Number(a.time||0)).slice(0,RADAR_CATALOG_PRIORITY_LIMIT);
          const priorityEventIds=[...new Set([...byRecommend,...byHeat,...followed].map(event=>String(event.id)))];
          catalog=await refreshRadarCatalog({db:this.db,models:this._guarded(models),modelConfig,
            events:decorated,accountContext:this.accountContext(),store:this.store,root:this.root,now:at,priorityEventIds});
        }catch(error){catalog={error:String(error?.message||error)};}
      }
      return {...result,catalog,evidence:evidence?.summary||null};
    })();
    this.analysis=run;
    try{return await run;}finally{if(this.analysis===run)this.analysis=null;}
  }

  async evaluate(models=this.models){
    if(!models||typeof models.complete!=='function')throw new Error('模型服务尚未就绪');
    if(this.evaluation)return this.evaluation;
    const run=(async()=>{
      const at=this.now(),{events}=this._allEvents(at);
      return evaluateRadarEvents({
        db:this.db,models:this._guarded(models),events,accountContext:this.accountContext(),
        historyTitles:this.historyTitles(),feedbackContext:this.feedbackContext(),now:at,
      });
    })();
    this.evaluation=run;
    try{return await run;}finally{if(this.evaluation===run)this.evaluation=null;}
  }

  _recentRows(now,hours){
    const rows=this.db.prepare(`SELECT i.*,h.story,h.points,h.comments,h.observed
      FROM radar_items i LEFT JOIN radar_hn h ON h.item_id=i.id
      WHERE coalesce(i.published,i.first_seen) BETWEEN ? AND ?
      ORDER BY coalesce(i.published,i.first_seen) DESC,i.id DESC LIMIT 2000`)
      .all(now-hours*3600000,now);
    return this._withOrigins(rows);
  }

  _withOrigins(rows,status=this.status()){
    if(!rows.length)return rows;
    const roles=new Map(status.map(source=>[source.key,source.role]));
    const origins=this.db.prepare(`SELECT item_id,source,label FROM radar_origins WHERE item_id IN (${rows.map(()=>'?').join(',')}) ORDER BY item_id,label`)
      .all(...rows.map(row=>row.id));
    const byItem=new Map();
    for(const origin of origins){
      const list=byItem.get(origin.item_id)||[];list.push(origin);byItem.set(origin.item_id,list);
    }
    const metadata=this.db.prepare('SELECT item_id,method,length(content) chars,error FROM radar_details WHERE item_id IN ('+rows.map(()=>'?').join(',')+')').all(...rows.map(row=>row.id));
    const byDetail=new Map(metadata.map(d=>[d.item_id,d]));
    return rows.map(row=>{
      const details=(byItem.get(row.id)||[]).map(origin=>({...origin,role:row.role_override||roles.get(origin.source)||'mixed'}));
      return {...row,sourceKind:sourceKind(row),detail:byDetail.get(row.id),origins:details,
        sources:details.map(origin=>origin.label).join(' · '),
        origin_keys:JSON.stringify([...new Set(details.map(origin=>origin.source))])};
    });
  }

  _heatHistory(now){
    const bucket=Math.floor(now/heatBucket)*heatBucket;
    const rows=this.db.prepare('SELECT event_id,score FROM radar_heat WHERE observed<? AND observed>=? ORDER BY event_id,observed DESC')
      .all(bucket,now-7*day);
    const history=new Map();
    for(const row of rows)if(!history.has(row.event_id))history.set(row.event_id,row.score);
    return history;
  }

  snapshotHeat(now=this.now()){
    const rows=this._recentRows(now,168);
    if(!rows.length)return 0;
    const result=currentJudgment(this.db);
    const events=radarEvents(rows,now,false,result?.groups||[]);
    const bucket=Math.floor(now/heatBucket)*heatBucket;
    const write=this.db.prepare(`INSERT INTO radar_heat(event_id,observed,score,points,comments,items,platforms)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(event_id,observed) DO UPDATE SET score=excluded.score,points=excluded.points,
      comments=excluded.comments,items=excluded.items,platforms=excluded.platforms`);
    for(const event of events){
      write.run(String(event.id),bucket,event.score,event.signal?.points||0,event.signal?.comments||0,event.items.length,event.platforms);
    }
    this.db.prepare('DELETE FROM radar_heat WHERE observed<?').run(now-14*day);
    return events.length;
  }

  _allEvents(now,hours=168){
    const rows=this._recentRows(now,168);
    const result=currentJudgment(this.db);
    const events=attachRadarEvidence(this.db,radarEvents(rows,now,false,result?.groups||[],this._heatHistory(now)));
    // Keep the same identity as follow/pick even if older members leave the hot window.
    const active=events.filter(e=>e.time>=now-hours*3600000);
    const ids=new Set(active.flatMap(e=>e.items.map(i=>i.id)));
    return {rows:rows.filter(r=>ids.has(r.id)),result,events:active};
  }

  // 热点雷达中指定时间范围内的可用事件（按事件时间 = 最近一条素材的发布时间/发现时间）。
  // 早报只消费已经生成事件卡的事件，事实边界和来源都以事件卡为准。
  eventsForRange(from, to, { now = this.now() } = {}) {
    const start = Number(from), end = Number(to);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return [];
    const { events: raw } = this._allEvents(now);
    const attached = attachRadarCatalog(this.db, this._decorateEvents(raw, { now }));
    return attached.events
      .filter((event) => event.eventCardStatus === 'ready' && event.eventCard?.conclusion
        && Number(event.time) >= start && Number(event.time) <= end)
      .sort((a, b) => Number(b.score || 0) - Number(a.score || 0) || Number(b.time) - Number(a.time));
  }

  _historyIndex(){
    const index=new Map();
    const add=(url,batch)=>{
      const canonical=canonicalCollectedUrl(url);
      if(!/^https?:\/\//i.test(canonical))return;
      const list=index.get(canonical)||[];
      if(!list.some(item=>item.id===batch.id))list.push({id:batch.id,title:batch.title,status:batch.status,stage:batch.stage,lifecycleStatus:batch.lifecycle_status,updatedAt:batch.updated_at,via:'url'});
      index.set(canonical,list);
    };
    const batches=this.db.prepare(`SELECT b.id,b.title,b.status,b.stage,b.lifecycle_status,b.updated_at,h.url
      FROM hotspots h JOIN batches b ON b.id=h.batch_id WHERE h.url IS NOT NULL ORDER BY b.updated_at DESC LIMIT 3000`).all();
    for(const row of batches)add(row.url,row);
    const materials=this.db.prepare(`SELECT b.id,b.title,b.status,b.stage,b.lifecycle_status,b.updated_at,hm.url
      FROM hotspot_materials hm JOIN hotspots h ON h.id=hm.hotspot_id JOIN batches b ON b.id=h.batch_id
      WHERE hm.url IS NOT NULL ORDER BY b.updated_at DESC LIMIT 5000`).all();
    for(const row of materials)add(row.url,row);
    return index;
  }

  _articlesByBatch(){
    const map=new Map();
    const rows=this.db.prepare(`SELECT id,batch_id,title,kind,status FROM documents
      WHERE kind IN ('final','daily-final') ORDER BY updated_at DESC,id DESC LIMIT 500`).all();
    for(const row of rows){
      const list=map.get(row.batch_id)||[];
      list.push({id:row.id,title:row.title,kind:row.kind,status:row.status});
      map.set(row.batch_id,list);
    }
    return map;
  }

  _values(){
    return new Map(this.db.prepare('SELECT * FROM radar_value').all().map(row=>[row.event_id,{
      score:Number(row.score),dimensions:JSON.parse(row.dimensions_json||'{}'),category:row.category,
      format:row.format,reason:row.reason,evaluatedAt:Number(row.evaluated_at),eventDigest:row.event_digest||'',
    }]));
  }

  _topics(){
    const map=new Map();
    for(const row of this.db.prepare('SELECT * FROM radar_topics ORDER BY selected DESC,score DESC,id ASC').all()){
      const list=map.get(row.event_id)||[];
      list.push({id:row.id,eventId:row.event_id,title:row.title,thesis:row.thesis,angle:row.angle,
        readerBenefit:row.reader_benefit,format:row.format,score:Number(row.score),reason:row.reason,selected:!!row.selected});
      map.set(row.event_id,list);
    }
    return map;
  }

  _calibration(){
    const rows=this.db.prepare(`SELECT v.category,f.verdict FROM radar_feedback f JOIN radar_value v ON v.event_id=f.event_id`).all();
    const stats=new Map();
    for(const row of rows){
      const item=stats.get(row.category)||{net:0,total:0};
      item.net+=row.verdict==='useful'?1:-1;item.total+=1;stats.set(row.category,item);
    }
    const byCategory={};
    for(const [category,item] of stats)byCategory[category]=Math.max(-8,Math.min(8,Math.round(10*item.net/Math.max(5,item.total))));
    return {byCategory,adjustment:category=>byCategory[category]||0};
  }

  feedbackContext(){
    const editorial=this.db.prepare(`SELECT f.event_id,f.verdict,f.reason,f.updated_at,v.score,v.category,v.format
      FROM radar_feedback f LEFT JOIN radar_value v ON v.event_id=f.event_id ORDER BY f.updated_at DESC LIMIT 24`).all()
      .map(row=>({eventId:row.event_id,verdict:row.verdict,reason:row.reason,value:row.score,category:row.category,format:row.format}));
    let content=null;
    try{
      const snapshot=this.store.getLatestContentFeedbackSnapshot?.();
      if(snapshot)content={generatedAt:snapshot.generated_at||snapshot.generatedAt,confidence:snapshot.confidence,
        linkedArticleCount:snapshot.linked_article_count||0,
        topicSignals:(snapshot.topic_signals||[]).slice(0,8),recommendations:(snapshot.recommendations||[]).slice(0,5)};
    }catch{/* feedback is optional for scoring */ }
    return {editorial,content};
  }

  historyTitles(limit=36){
    const rows=this.db.prepare(`SELECT title,at FROM (
      SELECT title,indexed_at AS at FROM article_artifact_index WHERE title IS NOT NULL AND trim(title)<>''
      UNION ALL SELECT title_at_publish AS title,created_at AS at FROM article_publications WHERE title_at_publish IS NOT NULL AND trim(title_at_publish)<>''
      UNION ALL SELECT title,updated_at AS at FROM batches WHERE title IS NOT NULL AND trim(title)<>''
      UNION ALL SELECT title,updated_at AS at FROM documents WHERE title IS NOT NULL AND trim(title)<>''
    ) ORDER BY at DESC LIMIT ?`).all(Math.max(limit*2,limit));
    const titles=[];
    for(const row of rows){const title=String(row.title).trim();if(title&&!titles.includes(title))titles.push(title);if(titles.length>=limit)break;}
    return titles;
  }

  _followForEvent(event,follows=new Map(this.db.prepare('SELECT * FROM radar_follows').all().map(row=>[row.event_id,row]))){
    const key=String(event.id);
    if(follows.has(key))return follows.get(key);
    // A followed singleton can later join a semantic cluster. Match through its
    // durable item anchors so following survives that regroup.
    for(const row of follows.values()){
      if(!/^\d+$/.test(row.event_id))continue;
      const anchor=Number(row.event_id);
      if(!event.items.some(i=>i.id===anchor))continue;
      if((currentJudgment(this.db)?.groups||[]).filter(g=>g.ids.includes(anchor)).length!==1)continue;
      return row;
    }
    return null;
  }

  _decorateEvents(events,{now}={}){
    if(!events.length)return events;
    const values=this._values(),topics=this._topics(),calibration=this._calibration();
    const follows=new Map(this.db.prepare('SELECT * FROM radar_follows').all().map(row=>[row.event_id,row]));
    const explicit=new Map();
    for(const row of this.db.prepare(`SELECT l.event_id,l.batch_id,b.title,b.status,b.stage,b.lifecycle_status,b.updated_at
      FROM radar_event_links l JOIN batches b ON b.id=l.batch_id ORDER BY b.updated_at DESC`).all()){
      const list=explicit.get(row.event_id)||[];
      list.push({id:row.batch_id,title:row.title,status:row.status,stage:row.stage,lifecycleStatus:row.lifecycle_status,updatedAt:row.updated_at,via:'radar'});
      explicit.set(row.event_id,list);
    }
    const history=this._historyIndex();
    const articles=this._articlesByBatch();
    return events.map(event=>{
      const key=String(event.id),value=values.get(key)||null,feedbackRow=this.db.prepare('SELECT verdict,reason,updated_at FROM radar_feedback WHERE event_id=?').get(key);
      const followed=this._followForEvent(event,follows);
      let seen=new Set();
      if(followed)try{seen=new Set(JSON.parse(followed.seen_ids||'[]'))}catch{}
      const newItems=followed?event.items.filter(item=>!seen.has(item.id)):[];
      const progressKind=newItems.length&&(event.decision?.relations||[]).some(relation=>relation.kind==='progress'&&relation.ids.some(id=>newItems.some(item=>item.id===id)))
        ?'progress':'new';
      const links=new Map();
      for(const link of explicit.get(key)||[])links.set(link.id,link);
      for(const item of event.items){
        const matches=history.get(canonicalCollectedUrl(item.url))||[];
        for(const link of matches)if(!links.has(link.id))links.set(link.id,link);
      }
      const linkedBatches=[...links.values()].map(link=>({...link,articles:articles.get(link.id)||[]}))
        .sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
      const valueStale=!!value&&value.eventDigest!==eventEvidenceDigest(event);
      const adjustment=value&&!valueStale?calibration.adjustment(value.category):0;
      return {...event,creativeNote:this.creativeNotesForEvent(event).map(row=>row.content).join('\n'),value,valueStale,topics:topics.get(key)||[],feedback:feedbackRow?{verdict:feedbackRow.verdict,reason:feedbackRow.reason,updatedAt:feedbackRow.updated_at}:null,
        followed:!!followed,newItems:newItems.map(item=>({id:item.id,title:item.title,url:item.url})),
        newProgress:newItems.length>0,progressKind,progressCount:newItems.length,linkedBatches,authored:linkedBatches.length>0,
        recommendScore:value&&!valueStale?Math.max(0,Math.min(100,value.score+adjustment)):null,
        feedbackAdjustment:adjustment,suggestion:valueStale?'待重评':recommendationFor(event.score,value?.score??NaN)};
    });
  }

  list(mode,page=0,options={}){
    const at=this.now(),count=this.db.prepare('SELECT count(*) AS n FROM radar_items WHERE picked=1').get().n;
    if(GROUPED.has(mode)){
      const {rows,result,events:rawEvents}=this._allEvents(at,mode==='hot'||mode==='rising'?72:168);
      const attached=attachRadarCatalog(this.db,this._decorateEvents(rawEvents,{now:at}));
      let events=attached.events;
      const hasReadyCards=Boolean(this.db.prepare("SELECT 1 FROM radar_event_cards WHERE status='ready' LIMIT 1").get());
      const cardOnly=['recommend','hot','rising','events'].includes(mode)&&hasReadyCards;
      if(cardOnly)events=events.filter(event=>event.eventCardStatus==='ready'&&event.eventCard?.conclusion);
      const cardedCandidateCount=events.length;
      const progressCount=events.filter(event=>event.followed&&event.newProgress).length;
      const followCount=this.db.prepare('SELECT count(*) AS n FROM radar_follows').get().n;
      const valueCount=events.filter(event=>event.value&&!event.valueStale).length;
      const categoryNames=editorialCategoriesFor(this.accountContext());
      const taggedEvents=events.filter(event=>event.tagStatus==='ready');
      const validCategories=new Set(categoryNames);
      const eventCategory=event=>{const category=radarEventCategory(event);return validCategories.has(category)?category:'未分类';};
      const recommendedEvents=events.filter(event=>event.value&&!event.valueStale
        &&Number(event.value.score)>=RADAR_RECOMMEND_MIN_SCORE&&eventCategory(event)!=='未分类');
      const facetBase=mode==='recommend'?recommendedEvents:events;
      const facetEvents=facetBase.filter(event=>event.tags?.category||(event.value?.category&&event.value.category!=='未分类'));
      const categoryFacets=categoryNames.map(name=>({name,count:facetEvents.filter(event=>eventCategory(event)===name).length}));
      const uncategorized=mode==='recommend'?0:taggedEvents.filter(event=>event.tags?.category==='未分类').length;
      if(uncategorized){categoryNames.push('未分类');categoryFacets.push({name:'未分类',count:uncategorized});}
      const shownCategories=mode==='recommend'?categoryNames.filter(name=>categoryFacets.some(item=>item.name===name&&item.count>0)):categoryNames;
      const shownFacets=mode==='recommend'?categoryFacets.filter(item=>item.count>0):categoryFacets;
      if(options.category)events=events.filter(event=>options.category==='未分类'?event.tags?.category==='未分类':radarEventCategory(event)===options.category);
      const dimensions=radarDimensionFacets(events);
      if(options.dimension&&options.value){
        const key=String(options.dimension),value=String(options.value);
        events=events.filter(event=>{
          const tags=event.tags;if(!tags)return false;
          const values=key==='who'?tags.subjects:key==='what'?tags.actions:key==='where'?tags.occasions:[];
          return (values||[]).includes(value);
        });
      }
      if(mode==='recommend')events=events.filter(event=>recommendedEvents.includes(event));
      if(mode==='following')events=events.filter(event=>event.followed);
      if(mode==='hot')events.sort((a,b)=>b.score-a.score||b.time-a.time);
      else if(mode==='rising')events.sort((a,b)=>b.scoreDelta-a.scoreDelta||b.score-a.score||b.time-a.time);
      else if(mode==='recommend')events.sort((a,b)=>b.recommendScore-a.recommendScore||b.value.score-a.value.score||b.score-a.score||b.time-a.time);
      else if(mode==='following')events.sort((a,b)=>Number(b.newProgress)-Number(a.newProgress)||b.time-a.time);
      else events.sort((a,b)=>Number(!!b.decision)-Number(!!a.decision)||b.time-a.time);
      const total=events.length;
      const grouped = mode==='events'&&options.grouped
        ? radarDimensionGroups(events,options.groupBy)
        : null;
      return {items:events.slice(page*50,page*50+50),more:total>(page+1)*50,total,
        materials:cardOnly?events.reduce((sum,event)=>sum+(event.items?.length||0),0):rows.length,
        cardOnly,totalCarded:cardOnly?cardedCandidateCount:null,
        judged:result?.judged||0,merged:rawEvents.filter(event=>event.decision).length,analyzed:result?.size||0,
        count,sources:this.status(),followCount,progressCount,valueCount,totalValueCandidates:cardOnly?cardedCandidateCount:rawEvents.length,
        categories:shownCategories,categoryFacets:shownFacets,recommendedCount:recommendedEvents.length,recommendMinScore:RADAR_RECOMMEND_MIN_SCORE,dimensions,
        activeDimension:options.dimension||'',activeValue:options.value||'',
        catalog:{tagLimit:RADAR_CATALOG_TAG_LIMIT,cardLimit:RADAR_CATALOG_CARD_LIMIT,
          tagged:attached.events.filter(event=>event.tagStatus==='ready').length,
          cards:attached.events.filter(event=>event.eventCardStatus==='ready').length,
          tagFailed:attached.events.filter(event=>event.tagStatus==='failed').length,
          cardFailed:attached.events.filter(event=>event.eventCardStatus==='failed').length},
        ...(grouped?{grouped}:{}),
        ai:{usage:this.usage.usage(at)},queue:this.queueStatus()};
    }
    const where=mode==='basket'?'picked=1':mode==='all'?'1':'first_seen>= '+(this.now()-day);
    const items=this.db.prepare(`SELECT *, (SELECT group_concat(label,' · ') FROM radar_origins WHERE item_id=radar_items.id) AS sources
      FROM radar_items WHERE ${where} ORDER BY ${mode==='all'?'coalesce(published,first_seen)':'first_seen'} DESC,id DESC LIMIT 51 OFFSET ?`).all(page*50);
    const rows=this._withOrigins(items.slice(0,50));
    const overview=this._allEvents(at);
    const decorated=this._decorateEvents(overview.events,{now:at});
    return {items:rows,more:items.length>50,count,sources:this.status(),
      merged:overview.events.filter(event=>event.decision).length,
      progressCount:decorated.filter(event=>event.followed&&event.newProgress).length,
      followCount:this.db.prepare('SELECT count(*) AS n FROM radar_follows').get().n,
      valueCount:decorated.filter(event=>event.value&&!event.valueStale).length,
      totalValueCandidates:overview.events.length,judged:overview.result?.judged||0,analyzed:overview.result?.size||0,
      categories:editorialCategoriesFor(this.accountContext()),
      ai:{usage:this.usage.usage(at)},queue:this.queueStatus(),
      ...(mode==='basket'?{topics:this.db.prepare(`SELECT t.id,t.event_id AS eventId,t.title,t.thesis,t.angle,t.reader_benefit AS readerBenefit,t.format,t.score
        FROM radar_topics t WHERE t.selected=1 AND EXISTS (SELECT 1 FROM json_each(t.item_ids_json) j JOIN radar_items i ON i.id=j.value WHERE i.picked=1) ORDER BY t.id`).all()}:{})};
  }

  _clearOrphanTopics(){
    this.db.exec(`UPDATE radar_topics SET selected=0 WHERE selected=1 AND NOT EXISTS (
      SELECT 1 FROM json_each(radar_topics.item_ids_json) j JOIN radar_items i ON i.id=j.value WHERE i.picked=1)`);
  }

  pickEvent(eventId,picked){
    if(typeof picked!=='boolean')throw new Error('无效选择');
    const key=String(eventId);
    const event=this._allEvents(this.now()).events.find(item=>String(item.id)===key);
    if(!event)throw new Error('事件不存在或已超出分析范围');
    const update=this.db.prepare('UPDATE radar_items SET picked=? WHERE id=?');
    this.db.exec('SAVEPOINT radar_event_pick');
    try{
      for(const item of event.items)update.run(picked?1:0,item.id);
      if(!picked)this._clearOrphanTopics();
      this.db.exec('RELEASE radar_event_pick');
    }catch(error){this.db.exec('ROLLBACK TO radar_event_pick; RELEASE radar_event_pick');throw error;}
    return {ok:true,eventId:key,picked,count:event.items.length};
  }

  async pickEventWithTopics(eventId,picked,models=this.models){
    const result=this.pickEvent(eventId,picked);
    if(!picked)return result;
    const existing=this._topics().get(String(eventId))||[];
    if(existing.length)return {...result,topicCount:existing.length};
    try{
      const generated=await this.topics(eventId,models);
      return {...result,topicCount:generated.topics.length};
    }catch(error){
      return {...result,topicCount:0,topicError:String(error.message||error)};
    }
  }

  async prepareCuratedTopics(handoff,models){
    const selection=this.curatedSelection(handoff);
    const pending=[...new Set(selection.events.filter(event=>!event.topic&&!event.eventId.startsWith('radar-item:')).map(event=>event.eventId))];
    const warnings=[];
    if(models){
      for(let index=0;index<pending.length;index+=3){
        await Promise.all(pending.slice(index,index+3).map(async id=>{
          try{await this.topics(id,models);}
          catch(error){warnings.push({eventId:id,error:String(error.message||error)});}
        }));
      }
    }
    return {selection:this.curatedSelection(handoff),warnings};
  }

  pick(id,picked){
    if(!Number.isSafeInteger(id)||typeof picked!=='boolean'||!this.db.prepare('UPDATE radar_items SET picked=? WHERE id=?').run(+picked,id).changes) throw new Error('无效素材');
    if(!picked)this._clearOrphanTopics();
    return {ok:true};
  }

  setItemRole(id,role){
    if(!Number.isSafeInteger(id))throw new Error('无效素材');
    const normalized=role==null||role===''?'':normalizeRole(role);
    if(!this.db.prepare('UPDATE radar_items SET role_override=? WHERE id=?').run(normalized,id).changes)throw new Error('无效素材');
    this.enqueueInference('evaluate','item-role');
    return {ok:true,id,role:normalized};
  }

  _adaptiveStats(source){
    return this.db.prepare("SELECT added,status,duration_ms,fetched FROM radar_runs WHERE source=? AND finished>=? ORDER BY finished DESC")
      .all(source.key||source.source_key,this.now()-7*day);
  }

  _adaptSource(source,at){
    if(!source.adaptive||!['auto','heat'].includes(source.mode))return source;
    if(source.adapted_at&&at-source.adapted_at<day)return source;
    const minutes=adaptiveMinutesFor(source,this._adaptiveStats(source));
    const due=source.checked?Number(source.checked)+minutes*minute:0;
    this.db.prepare('UPDATE radar_schedule SET minutes=?,due=?,adapted_at=? WHERE source=?').run(minutes,due,at,source.key);
    return {...source,minutes,due,adapted_at:at};
  }

  configure(key,input){
    const current=this.status().find(source=>source.key===key);
    if(!current)throw new Error('无效来源');
    if(current.enabled===false)throw new Error('来源已在采集源中停用，请先在采集源中启用');
    const patch=typeof input==='number'?{minutes:input}:(input&&typeof input==='object'?input:{});
    if(Array.isArray(patch))throw new Error('无效采集设置');
    let mode=current.mode||'manual',role=current.role||'mixed',minutes=Number(current.minutes)||0,adaptive=current.adaptive?1:0;
    let modeChanged=false;
    if(patch.role!==undefined)role=normalizeRole(patch.role);
    if(patch.mode!==undefined){
      if(!RADAR_MODES.includes(patch.mode))throw new Error('采集模式无效');
      if(!current.fetchable&&patch.mode!=='push')throw new Error('外部推送来源不支持主动抓取，只能保持推送模式');
      mode=patch.mode;modeChanged=true;
      if(mode==='heat'&&patch.role===undefined)role='heat';
      if(mode==='manual'||mode==='push'){minutes=0;adaptive=0;}
      else if(patch.minutes!==undefined){
        const selected=Number(patch.minutes);
        if(!RADAR_INTERVALS.includes(selected))throw new Error('无效采集间隔');
        if(selected===0){adaptive=1;minutes=adaptiveMinutesFor({...current,mode,role},this._adaptiveStats(current));}
        else{adaptive=0;minutes=selected;}
      }else{adaptive=1;minutes=adaptiveMinutesFor({...current,mode,role},this._adaptiveStats(current));}
    }else if(typeof input==='number'||patch.minutes!==undefined){
      const selected=Number(patch.minutes);
      if(!RADAR_INTERVALS.includes(selected))throw new Error('无效采集间隔');
      mode=selected>0?'auto':'manual';adaptive=0;minutes=selected;modeChanged=true;
    }else if(adaptive&&patch.role!==undefined){
      minutes=adaptiveMinutesFor({...current,mode,role},this._adaptiveStats(current));
    }
    const label=current.fetchable?current.name:current.name;
    const previousRole=current.role;
    this._ensureSource(key,label,current.type||current.source_type,{mode,role});
    const at=this.now();
    this.db.prepare(`UPDATE radar_schedule SET mode=?,role=?,minutes=?,adaptive=?,due=?,adapted_at=?,label=?,type=? WHERE source=?`)
      .run(mode,role,minutes,adaptive,0,modeChanged||adaptive?at:null,label,current.type||sourceTypeOf(current),key);
    if(role!==previousRole)this.enqueueInference('evaluate','source-role');
    return {ok:true,source:this.status().find(source=>source.key===key)};
  }

  _recordRun(source,started,finished,duration,status,added,fetched,error){
    this.db.prepare(`INSERT INTO radar_runs(source,started,finished,duration_ms,status,added,fetched,error) VALUES(?,?,?,?,?,?,?,?)`)
      .run(source,started,finished,duration,status,added,fetched,String(error||'').slice(0,300));
    this.db.prepare('DELETE FROM radar_runs WHERE finished<?').run(finished-30*day);
  }

  async refresh(key){
    const listed=this.status().find(item=>item.key===key);
    const live=this.catalog().find(item=>item.source_key===key);
    if(listed?.enabled===false)throw new Error('来源已在采集源中停用，请先在采集源中启用');
    if(!listed||!live||!listed.fetchable)throw new Error('来源不可用或正在刷新');
    const source={...listed,...live};
    if(this.busy.has(key))throw new Error('来源不可用或正在刷新');
    if(source.source_type==='reddit'&&this.batchBusy())throw new Error('批次正在采集，请稍后刷新 Reddit');
    if(source.source_type==='reddit'&&this.catalog().some(item=>item.source_type==='reddit'&&this.busy.has(item.source_key)))
      throw new Error('另一 Reddit 来源正在使用浏览器');
    this.busy.add(key);
    const started=this.now();let added=0,fetched=0,error='';
    try{
      this._ensureSource(key,source.name,source.type||source.source_type,{mode:source.mode,role:source.role});
      // Built-in HN collectors are identified by object identity; pass the live
      // catalog object rather than the presentation/status copy.
      const items=await this.collect(live);fetched=Array.isArray(items)?items.length:0;
      const result=this.save(key,source.name,items);added=result.added;
      this.snapshotHeat(this.now());
      return result;
    }catch(failure){error=String(failure.message||failure).slice(0,300);throw failure;}
    finally{
      this.busy.delete(key);
      const finished=this.now();
      this._recordRun(key,started,finished,Math.max(0,finished-started),error?'error':'ok',added,fetched,error);
      const current=this.db.prepare('SELECT minutes,mode FROM radar_schedule WHERE source=?').get(key);
      const wait=['auto','heat'].includes(current?.mode)?Number(current.minutes||0):0;
      this.db.prepare(`UPDATE radar_schedule SET checked=?,added=?,error=?,scanned=?,duration_ms=?,due=? WHERE source=?`)
        .run(finished,added,error,fetched,Math.max(0,finished-started),finished+wait*minute,key);
    }
  }

  async tick(){
    if(this.ticking)return;
    this.ticking=true;
    try{
      for(const listed of this.status()){
        if(this.batchBusy())break;
        if(!listed.fetchable||!['auto','heat'].includes(listed.mode)||listed.busy)continue;
        let source=listed;
        if(source.adaptive)source=this._adaptSource(source,this.now());
        if(!source.minutes||source.due>this.now())continue;
        const current=this.db.prepare('SELECT minutes,due,mode FROM radar_schedule WHERE source=?').get(source.key);
        if(!current?.minutes||current.due>this.now()||!['auto','heat'].includes(current.mode))continue;
        await this.refresh(source.key).catch(()=>{}); // persisted per source
      }
    }finally{this.ticking=false;}
  }

  async topics(eventId,models){
    const key=String(eventId);
    if(this.topicJobs.has(key))return this.topicJobs.get(key);
    const {events}=this._allEvents(this.now());
    const event=events.find(item=>String(item.id)===key);
    if(!event)throw new Error('事件不存在或已超出分析范围');
    const value=this._values().get(key)||null;
    const job=(async()=>{
      await generateRadarTopics({db:this.db,models:this._guarded(models),event,accountContext:this.accountContext(),value,now:this.now()});
      return {eventId:key,topics:this._topics().get(key)||[]};
    })();
    this.topicJobs.set(key,job);
    try{return await job;}finally{this.topicJobs.delete(key);}
  }

  selectTopic(topicId,selected=true){
    if(!Number.isSafeInteger(topicId)||!this.db.prepare('SELECT * FROM radar_topics WHERE id=?').get(topicId))throw new Error('选题不存在');
    const row=this.db.prepare('SELECT * FROM radar_topics WHERE id=?').get(topicId);
    this.db.exec('SAVEPOINT radar_topic');
    try{
      if(selected){
        this.db.prepare('UPDATE radar_topics SET selected=0 WHERE event_id=?').run(row.event_id);
        this.db.prepare('UPDATE radar_topics SET selected=1,updated_at=? WHERE id=?').run(this.now(),topicId);
        let ids=[];try{ids=JSON.parse(row.item_ids_json||'[]').filter(Number.isSafeInteger)}catch{}
        const pick=this.db.prepare('UPDATE radar_items SET picked=1 WHERE id=?');
        for(const id of ids)pick.run(id);
      }else this.db.prepare('UPDATE radar_topics SET selected=0,updated_at=? WHERE id=?').run(this.now(),topicId);
      this.db.exec('RELEASE radar_topic');
    }catch(error){this.db.exec('ROLLBACK TO radar_topic; RELEASE radar_topic');throw error;}
    return {ok:true,id:topicId,selected:!!selected};
  }

  creativeNotesForEvent(event){
    const ids=new Set((event.items||[]).map(item=>Number(item.id)));
    return this.db.prepare('SELECT * FROM radar_creative_notes ORDER BY updated_at DESC').all().filter(row=>{
      if(row.event_id===String(event.id))return true;
      try{return JSON.parse(row.item_ids_json).some(id=>ids.has(Number(id)));}catch{return false;}
    });
  }

  saveCreativeNote(eventId,content){
    if(typeof content!=='string'||content.length>4000)throw new Error('创作批注须为不超过 4000 字的文本');
    const event=this._allEvents(this.now()).events.find(item=>String(item.id)===String(eventId));
    if(!event)throw new Error('事件不存在或已超出分析范围');
    const previous=this.creativeNotesForEvent(event);
    this.db.exec('BEGIN');
    try{
      for(const row of previous)this.db.prepare('DELETE FROM radar_creative_notes WHERE event_id=?').run(row.event_id);
      if(content.trim())this.db.prepare('INSERT INTO radar_creative_notes(event_id,item_ids_json,content,updated_at) VALUES(?,?,?,?)')
        .run(String(event.id),JSON.stringify(event.items.map(item=>item.id)),content.trim(),this.now());
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    return {ok:true,eventId:String(event.id),content:content.trim()};
  }

  feedback(eventId,verdict,reason=''){
    const key=String(eventId);
    if(!['useful','not_interested','clear'].includes(verdict))throw new Error('反馈选项无效');
    if(verdict!=='clear'&&!this._allEvents(this.now()).events.some(event=>String(event.id)===key))throw new Error('事件不存在或已超出分析范围');
    if(verdict==='clear')this.db.prepare('DELETE FROM radar_feedback WHERE event_id=?').run(key);
    else{
      const at=this.now();
      this.db.prepare(`INSERT INTO radar_feedback(event_id,verdict,reason,created_at,updated_at) VALUES(?,?,?,?,?)
        ON CONFLICT(event_id) DO UPDATE SET verdict=excluded.verdict,reason=excluded.reason,updated_at=excluded.updated_at`)
        .run(key,verdict,String(reason||'').slice(0,500),at,at);
    }
    this.enqueueInference('evaluate','feedback');
    return {ok:true,eventId:key,verdict,calibration:this._calibration().byCategory};
  }

  follow(eventId,follow=true){
    const key=String(eventId);
    const event=this._allEvents(this.now()).events.find(item=>String(item.id)===key);
    const existing=event?this._followForEvent(event):null;
    if(follow){
      if(!event)throw new Error('事件不存在或已超出分析范围');
      if(existing)return {ok:true,eventId:key,followed:true};
      const seen=JSON.stringify(event.items.map(item=>item.id));
      this.db.prepare('INSERT OR IGNORE INTO radar_follows(event_id,followed_at,seen_ids,checked) VALUES(?,?,?,?)').run(key,this.now(),seen,this.now());
    }else if(!existing||!this.db.prepare('DELETE FROM radar_follows WHERE event_id=?').run(existing.event_id).changes)throw new Error('尚未关注该事件');
    return {ok:true,eventId:key,followed:!!follow};
  }

  markSeen(eventId){
    const key=String(eventId);
    const event=this._allEvents(this.now()).events.find(item=>String(item.id)===key);
    if(!event)throw new Error('事件不存在或已超出分析范围');
    const row=this._followForEvent(event);
    if(!row)throw new Error('尚未关注该事件');
    this.db.prepare('UPDATE radar_follows SET seen_ids=?,checked=? WHERE event_id=?').run(JSON.stringify(event.items.map(item=>item.id)),this.now(),row.event_id);
    return {ok:true,eventId:key,seen:event.items.length};
  }

  _eventIdForItem(itemId,events){
    const event=events.find(item=>item.items.some(member=>member.id===Number(itemId)));
    if(event)return String(event.id);
    return String(itemId);
  }

  // Compose user-selected radar topics into material records for a regular
  // "创作批次". Event-level selection imports the whole event; an adopted or
  // explicitly requested topic imports exactly its item IDs. Nothing here runs
  // models: deep research remains the regular batch pipeline's job.
  curatedSelection(handoff){
    let value=handoff;
    if(typeof value==='string'){try{value=JSON.parse(value)}catch{value=null;}}
    if(!value||typeof value!=='object')return {events:[],items:[],note:'',link:{eventIds:[],itemIds:[]}};
    const eventIds=(Array.isArray(value.eventIds)?value.eventIds:[]).map(String).filter(Boolean);
    const itemIds=(Array.isArray(value.itemIds)?value.itemIds:[]).map(Number).filter(Number.isSafeInteger);
    const topicIds=(Array.isArray(value.topicIds)?value.topicIds:[]).map(Number).filter(Number.isSafeInteger);
    const now=this.now();
    const {events}=this._allEvents(now,168);
    const topicsMap=this._topics(), values=this._values();
    const eventById=new Map(events.map(event=>[String(event.id),event]));
    const rowById=new Map();
    for(const event of events)for(const row of event.items||[])rowById.set(Number(row.id),row);
    const missingItemIds=itemIds.filter(id=>!rowById.has(id));
    if(missingItemIds.length){
      const rows=this.db.prepare(`SELECT i.*,h.story,h.points,h.comments,h.observed FROM radar_items i LEFT JOIN radar_hn h ON h.item_id=i.id WHERE i.id IN (${missingItemIds.map(()=>'?').join(',')})`).all(...missingItemIds);
      for(const row of this._withOrigins(rows))rowById.set(Number(row.id),row);
    }
    const topicRows=topicIds.length?this.db.prepare(`SELECT * FROM radar_topics WHERE id IN (${topicIds.map(()=>'?').join(',')}) ORDER BY selected DESC,score DESC,id ASC`).all(...topicIds):[];
    const topicOf=(row)=>({id:row.id,eventId:String(row.event_id),title:row.title,thesis:row.thesis,angle:row.angle,readerBenefit:row.reader_benefit,format:row.format,score:Number(row.score),reason:row.reason});
    const topicItemIds=(row)=>{try{return (JSON.parse(row.item_ids_json||'[]')).map(Number).filter(Number.isSafeInteger);}catch{return [];}};
    const blocks=new Map(), itemMap=new Map(), linkEventIds=new Set(), linkItemIds=new Set();
    const addBlock=(eventId,eventTitle,topic,rows)=>{
      const key=`${eventId}|${topic?.id??topic?.title??'event'}`;
      let block=blocks.get(key);
      if(!block){block={eventId:String(eventId),eventTitle,topic:topic||null,itemIds:[]};blocks.set(key,block);}
      for(const row of rows||[]){
        const id=Number(row?.id);if(!Number.isSafeInteger(id)||itemMap.has(id))continue;
        const value=values.get(String(eventId))||null;
        const originLabels=(row.origins||[]).map(origin=>origin.label).filter(Boolean);
        const sourceName=originLabels.join(' · ')||row.sources||'热点雷达';
        itemMap.set(id,{
          id,sourceKey:`radar:${id}`,sourceGroup:'radar-curated',sourceType:'radar',sourceName,
          title:String(row.title||'').trim(),url:row.url||null,
          category:value?.category&&value.category!=='未分类'?value.category:'待分类',marketScope:'待标注',
          score:Number.isFinite(Number(value?.score))?Number(value.score):null,
          publishedAt:new Date(Number(row.published??row.first_seen??now)).toISOString(),
          summary:String(row.summary||'').trim(),curatedSelection:true,
          radarEventId:String(eventId),radarEventTitle:eventTitle,
          radarCreativeNote:this.creativeNotesForEvent({id:eventId,items:[{id}]}).map(row=>row.content).join('\n'),
          radarEventDisplayTitle:eventById.get(String(eventId))?.eventCard?.conclusion||eventTitle,
          radarTopic:topic?{title:topic.title,thesis:topic.thesis,angle:topic.angle,readerBenefit:topic.readerBenefit||'',format:topic.format||''}:null,
          radarOrigins:(row.origins||[]).map(origin=>({source:origin.source,label:origin.label,role:origin.role})),
          radarRole:row.role_override||'',
        });
        block.itemIds.push(id);linkItemIds.add(id);
      }
    };
    for(const topicRow of topicRows){
      const event=eventById.get(String(topicRow.event_id))||null;
      const ids=topicItemIds(topicRow);
      const rows=ids.map(id=>rowById.get(id)).filter(Boolean);
      if(!rows.length)continue;
      addBlock(topicRow.event_id,event?.title||'热点雷达事件',topicOf(topicRow),rows);
      linkEventIds.add(String(topicRow.event_id));
    }
    for(const eventId of eventIds){
      const event=eventById.get(eventId);
      if(!event)continue;
      const topics=topicsMap.get(eventId)||[];
      const topic=topics.find(item=>item.selected)||topics[0]||null;
      addBlock(eventId,event.title,topic,event.items||[]);
      linkEventIds.add(eventId);
    }
    for(const itemId of itemIds){
      const row=rowById.get(itemId);if(!row)continue;
      const event=events.find(candidate=>(candidate.items||[]).some(item=>Number(item.id)===itemId))||null;
      const eventId=event?String(event.id):`radar-item:${itemId}`;
      const eventTitle=event?.title||'热点雷达素材';
      const selectedTopic=topicRows.find(topic=>topicItemIds(topic).includes(itemId));
      const topics=event?topicsMap.get(String(event.id))||[]:[];
      const topic=selectedTopic?topicOf(selectedTopic):(topics.find(item=>item.selected)||topics[0]||null);
      addBlock(eventId,eventTitle,topic,[row]);
      if(event)linkEventIds.add(String(event.id));
    }
    // Include the recent catalog snapshot on imported materials so a curated
    // batch can reuse radar tags/event cards and skip re-tagging when possible.
    const canonicalByEvent=readRadarCanonicalMap(this.db);
    const readTag=this.db.prepare('SELECT status,tags_json FROM radar_event_tags WHERE event_id=?');
    const readCard=this.db.prepare('SELECT status,card_json,updated_at,generated_at FROM radar_event_cards WHERE event_id=?');
    const readFacts=this.db.prepare('SELECT facts FROM radar_facts WHERE item_id=?');
    for(const block of blocks.values()){
      if(!block.itemIds.length)continue;
      const canonical=canonicalByEvent.get(String(block.eventId))||String(block.eventId);
      const tagRow=readTag.get(canonical),cardRow=readCard.get(canonical);
      const snapshot=readRadarEvidenceSnapshot(this.db,canonical);
      const evidence=snapshot?publicEvidenceSummary(snapshot):null;
      const repositoryMeta=snapshot?.repositoryMeta||null;
      const snapshotAt=Date.parse(snapshot?.generatedAt||'');
      let radarFacts=null;
      for(const id of block.itemIds){
        try{const rows=JSON.parse(readFacts.get(id)?.facts||'[]');if(Array.isArray(rows)&&rows[0]?.length>=5){radarFacts=rows[0];break;}}catch{}
      }
      for(const id of block.itemIds){
        const item=itemMap.get(id);if(!item)continue;
        item.radarEventCanonicalId=canonical;
        if(evidence)item.radarEvidence=evidence;
        if(repositoryMeta)item.repositoryMeta=repositoryMeta;
        if(tagRow?.status==='ready'){try{item.radarTags=JSON.parse(tagRow.tags_json);}catch{}}
        if(cardRow?.status==='ready'){
          try{item.radarCard=JSON.parse(cardRow.card_json);}catch{}
          if(Number.isFinite(snapshotAt)&&Number(cardRow.updated_at||cardRow.generated_at||0)>=snapshotAt)
            item.radarCardEvidenceFingerprint=snapshot.fingerprint;
        }
        if(radarFacts)item.radarFacts=radarFacts;
      }
    }
    const eventSummaries=[...blocks.values()].filter(block=>block.itemIds.length);
    const noteBlocks=eventSummaries.map(block=>{
      const topic=block.topic;
      return [
        topic?`选题：${topic.title}${topic.thesis?`\n命题：${topic.thesis}`:''}${topic.angle?`\n角度：${topic.angle}`:''}`:'',
        `雷达事件：${block.eventTitle}`,
      ].filter(Boolean).join('\n');
    });
    const note=noteBlocks.join('\n');
    return {
      events:eventSummaries.map(({eventId,eventTitle,topic,itemIds})=>({eventId,eventTitle,topic,itemIds})),
      items:[...itemMap.values()],
      note,
      noteBlocks,
      link:{eventIds:[...linkEventIds].filter(id=>!id.startsWith('radar-item:')),itemIds:[...linkItemIds]},
    };
  }

  linkBatch(batchId,handoff){
    if(!this.db.prepare('SELECT 1 FROM batches WHERE id=?').get(batchId))return {linked:0};
    let value=handoff;
    if(typeof value==='string'){try{value=JSON.parse(value)}catch{value=null;}}
    if(value==null)return {linked:0};
    const {events}=this._allEvents(this.now());
    const eventIds=new Set();
    if(Array.isArray(value))for(const id of value)eventIds.add(String(id));
    else{
      if(Array.isArray(value.eventIds))for(const id of value.eventIds)eventIds.add(String(id));
      if(Array.isArray(value.itemIds))for(const id of value.itemIds)if(this.db.prepare('SELECT 1 FROM radar_items WHERE id=?').get(Number(id)))eventIds.add(this._eventIdForItem(id,events));
    }
    const insert=this.db.prepare('INSERT OR IGNORE INTO radar_event_links(event_id,batch_id,created_at) VALUES(?,?,?)');
    let linked=0;
    for(const eventId of eventIds)if(eventId)linked+=insert.run(eventId,batchId,this.now()).changes;
    return {linked,batchId,eventIds:[...eventIds]};
  }

  start(models=this.models){
    if(models)this.models=models;
    this.queue.start();
    if(Number(this.db.prepare('SELECT count(*) AS n FROM radar_items').get().n)>0)
      this.queue.enqueue('analyze',{reason:'startup'});
    const poll=()=>this.tick().catch(error=>console.error('雷达调度失败',error.message));
    poll();
    return setInterval(poll,minute).unref();
  }

  stop(){
    this.queue.stop();
  }
}
