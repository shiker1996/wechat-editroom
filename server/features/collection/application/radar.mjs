import { randomUUID } from 'node:crypto';
import { CollectionRunner } from './collection-runner.mjs';
import { canonicalCollectedUrl } from '../domain/collection-quality.mjs';
import { createCollectorRuntime } from '../../../platform/collectors/runtime-registry.mjs';
import { getAccountContext } from '../../../platform/application/account-context-service.mjs';
import { RadarModelBudget } from './radar-ai.mjs';
import { evaluateRadarEvents, eventEvidenceDigest, generateRadarTopics, recommendationFor } from './radar-insights.mjs';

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
  if(key==='radar:hn'||key==='radar:hn-front'||key.startsWith('reddit:')||key.startsWith('x:'))return 'heat';
  if(key.startsWith('wechat:'))return 'opinion';
  if(source.plugin_id==='reddit-collector')return 'heat';
  if(source.plugin_id==='feed-collector')return /^direct:https?:\/\/(?:www\.)?hnrss\.org(?:\/|$)/i.test(key)?'heat':'fact';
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
    const registry = await createCollectorRuntime({root, config,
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
    this.sources = store.repositories.collectionSources;
    this.collect = collect;
    this.now = options.clock || (() => Date.now());
    this.budget = new RadarModelBudget(this.db, {
      now: this.now,
      budget: options.budget || options.config?.radar?.budget || options.config?.budget || {},
    });
    this.accountContext = options.accountContext || (() => getAccountContext({ workspaceRoot: options.root || process.cwd() }));
  }

  catalog(){
    return [hn,front,...this.sources.listEnabled().filter(s=>['feed-collector','reddit-collector'].includes(s.plugin_id))];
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
    const internal=this.catalog();
    const internalKeys=new Set(internal.map(source=>source.source_key));
    const rows=this.db.prepare('SELECT * FROM radar_schedule').all();
    const byKey=new Map(rows.map(row=>[row.source,row]));
    const result=internal.map(source=>{
      const row=byKey.get(source.source_key);
      return {key:source.source_key,name:source.label,type:source.source_type,source_type:source.source_type,fetchable:true,
        mode:'manual',role:defaultRole(source),minutes:0,adaptive:0,due:0,added:0,error:'',duration_ms:0,scanned:0,
        ...(row?Object.fromEntries(Object.entries(row).filter(([key])=>key!=='source')):{}),
        role:row&&row.type&&row.role?row.role:defaultRole(source),busy:this.busy.has(source.source_key)};
    });
    for(const row of rows){
      if(internalKeys.has(row.source))continue;
      // Old schedule rows could outlive a disabled/removed collection source.
      // Keep them dormant; enabled sources return through the live catalog.
      if(row.mode!=='push'&&!row.type)continue;
      const type=row.type||sourceTypeOf({source_key:row.source});
      const mode=row.mode==='push'?'push':'manual';
      result.push({key:row.source,name:row.label||row.source,type,source_type:type,fetchable:false,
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
    const update=this.db.prepare("UPDATE radar_items SET last_seen=?,published=coalesce(published,?),summary=CASE WHEN length(summary) < length(?) THEN ? ELSE summary END WHERE url=? RETURNING id");
    const origin=this.db.prepare('INSERT OR REPLACE INTO radar_origins VALUES(?,?,?)');
    const metrics=this.db.prepare(`INSERT INTO radar_hn VALUES(?,?,?,?,?)
      ON CONFLICT(item_id) DO UPDATE SET story=excluded.story,points=excluded.points,
      comments=excluded.comments,observed=excluded.observed
      WHERE story=excluded.story OR excluded.points+excluded.comments>points+comments`);
    let added=0;
    this.db.exec('SAVEPOINT radar_save');
    try {
      for(const entry of prepared){
        added+=insert.run(entry.url,entry.title,entry.summary,entry.published,now,now,entry.role).changes;
        const {id}=update.get(now,entry.published,entry.summary,entry.summary,entry.url);
        if(entry.role)this.db.prepare('UPDATE radar_items SET role_override=? WHERE id=?').run(entry.role,id);
        origin.run(id,source,String(label||canonical?.label||source));
        const row=entry.row;
        if((source===hn.source_key||source===front.source_key)&&/^\d+$/.test(String(row.story)))
          metrics.run(id,String(row.story),row.points||0,row.comments||0,now);
      }
      this.db.exec('RELEASE radar_save');
      this.db.prepare('UPDATE radar_schedule SET checked=?,added=?,error=?,scanned=? WHERE source=?')
        .run(now,added,'',items.length,source);
      return {added,duplicates:items.length-added};
    } catch(error) {
      this.db.exec('ROLLBACK TO radar_save; RELEASE radar_save');
      throw error;
    }
  }

  _guarded(models){
    if(!models||typeof models.complete!=='function')return models;
    return {complete: input => this.budget.complete(input, () => models.complete(input))};
  }

  async analyze(models){
    if(this.analysis)return this.analysis;
    const run=(async()=>{
      const result=await judgeRadar(this.db,this._guarded(models),{now:this.now()});
      this.snapshotHeat(this.now());
      return result;
    })();
    this.analysis=run;
    try{return await run;}finally{if(this.analysis===run)this.analysis=null;}
  }

  async evaluate(models){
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
    return rows.map(row=>{
      const details=(byItem.get(row.id)||[]).map(origin=>({...origin,role:row.role_override||roles.get(origin.source)||'mixed'}));
      return {...row,origins:details,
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
    const rows=this._recentRows(now,hours);
    const result=currentJudgment(this.db);
    const events=radarEvents(rows,now,false,result?.groups||[],this._heatHistory(now));
    return {rows,result,events};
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
      let seen=[];try{seen=JSON.parse(row.seen_ids||'[]')}catch{}
      if(event.items.some(item=>seen.includes(item.id)))return row;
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
      return {...event,value,valueStale,topics:topics.get(key)||[],feedback:feedbackRow?{verdict:feedbackRow.verdict,reason:feedbackRow.reason,updatedAt:feedbackRow.updated_at}:null,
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
      let events=this._decorateEvents(rawEvents,{now:at});
      const progressCount=events.filter(event=>event.followed&&event.newProgress).length;
      const followCount=this.db.prepare('SELECT count(*) AS n FROM radar_follows').get().n;
      const valueCount=events.filter(event=>event.value&&!event.valueStale).length;
      if(options.category)events=events.filter(event=>event.value?.category===options.category);
      if(mode==='recommend')events=events.filter(event=>event.value&&!event.valueStale);
      if(mode==='following')events=events.filter(event=>event.followed);
      if(mode==='hot')events.sort((a,b)=>b.score-a.score||b.time-a.time);
      else if(mode==='rising')events.sort((a,b)=>b.scoreDelta-a.scoreDelta||b.score-a.score||b.time-a.time);
      else if(mode==='recommend')events.sort((a,b)=>b.recommendScore-a.recommendScore||b.value.score-a.value.score||b.score-a.score||b.time-a.time);
      else if(mode==='following')events.sort((a,b)=>Number(b.newProgress)-Number(a.newProgress)||b.time-a.time);
      else events.sort((a,b)=>Number(!!b.decision)-Number(!!a.decision)||b.time-a.time);
      const total=events.length;
      return {items:events.slice(page*50,page*50+50),more:total>(page+1)*50,total,materials:rows.length,
        judged:result?.judged||0,merged:rawEvents.filter(event=>event.decision).length,analyzed:result?.size||0,
        count,sources:this.status(),followCount,progressCount,valueCount,totalValueCandidates:rawEvents.length,
        categories:[...new Set((this.accountContext().editorialCategories||[]).map(item=>typeof item==='string'?item:item?.name).filter(Boolean))],
        ai:{usage:this.budget.usage(at),limits:this.budget.limits}};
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
      categories:[...new Set((this.accountContext().editorialCategories||[]).map(item=>typeof item==='string'?item:item?.name).filter(Boolean))],
      ai:{usage:this.budget.usage(at),limits:this.budget.limits},
      ...(mode==='basket'?{topics:this.db.prepare(`SELECT t.id,t.event_id AS eventId,t.title,t.thesis,t.angle,t.reader_benefit AS readerBenefit,t.format,t.score
        FROM radar_topics t WHERE t.selected=1 ORDER BY t.id`).all()}:{})};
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
      this.db.exec('RELEASE radar_event_pick');
    }catch(error){this.db.exec('ROLLBACK TO radar_event_pick; RELEASE radar_event_pick');throw error;}
    return {ok:true,eventId:key,picked,count:event.items.length};
  }

  pick(id,picked){
    if(!Number.isSafeInteger(id)||typeof picked!=='boolean'||!this.db.prepare('UPDATE radar_items SET picked=? WHERE id=?').run(+picked,id).changes) throw new Error('无效素材');
    return {ok:true};
  }

  setItemRole(id,role){
    if(!Number.isSafeInteger(id))throw new Error('无效素材');
    const normalized=role==null||role===''?'':normalizeRole(role);
    if(!this.db.prepare('UPDATE radar_items SET role_override=? WHERE id=?').run(normalized,id).changes)throw new Error('无效素材');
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
    this._ensureSource(key,label,current.type||current.source_type,{mode,role});
    const at=this.now();
    this.db.prepare(`UPDATE radar_schedule SET mode=?,role=?,minutes=?,adaptive=?,due=?,adapted_at=?,label=?,type=? WHERE source=?`)
      .run(mode,role,minutes,adaptive,0,modeChanged||adaptive?at:null,label,current.type||sourceTypeOf(current),key);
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
        if(!['auto','heat'].includes(listed.mode)||listed.busy)continue;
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

  start(){
    const poll=()=>this.tick().catch(error=>console.error('雷达调度失败',error.message));
    poll();
    return setInterval(poll,minute).unref();
  }
}
