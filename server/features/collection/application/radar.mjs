import { randomUUID } from 'node:crypto';
import { CollectionRunner } from './collection-runner.mjs';
import { canonicalCollectedUrl } from '../domain/collection-quality.mjs';
import { createCollectorRuntime } from '../../../platform/collectors/runtime-registry.mjs';

const hn = {id:-1, source_key:'radar:hn', source_type:'hn', label:'Hacker News · 最新'};
const minute = 60000;

// Same single-source binding as window-discovery, without window jobs or batch writes.
export function radarCollector(root, config, settings) {
  return async source => {
    if(source===hn){
      const response=await fetch('https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=100',
        {redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!response.ok)throw new Error('HN HTTP '+response.status);
      const {hits}=await response.json();
      return hits.filter(hit=>hit.title && hit.objectID).map(hit=>({
        title:hit.title, publishedAt:hit.created_at,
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
  constructor(store, collect, batchBusy = () => false) {
    this.batchBusy = batchBusy;
    this.db = store.db;
    this.sources = store.repositories.collectionSources;
    this.collect = collect;
    // Independent additive schema, backed up with the workspace, no batch FK.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS radar_items(
        id INTEGER PRIMARY KEY, url TEXT UNIQUE NOT NULL, title TEXT NOT NULL, summary TEXT,
        published INTEGER, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
        picked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS radar_origins(
        item_id INTEGER REFERENCES radar_items(id) ON DELETE CASCADE, source TEXT, label TEXT,
        PRIMARY KEY(item_id,source));
      CREATE TABLE IF NOT EXISTS radar_schedule(
        source TEXT PRIMARY KEY, minutes INTEGER DEFAULT 0, due INTEGER DEFAULT 0,
        checked INTEGER, added INTEGER DEFAULT 0, error TEXT DEFAULT '');
      CREATE INDEX IF NOT EXISTS radar_time ON radar_items(coalesce(published,first_seen) DESC,id DESC);
    `);
  }

  catalog(){
    return [hn,...this.sources.listEnabled().filter(s=>['feed-collector','reddit-collector'].includes(s.plugin_id))];
  }

  status(){
    const read = this.db.prepare('SELECT * FROM radar_schedule WHERE source=?');
    return this.catalog().map(s=>({key:s.source_key,name:s.label,type:s.source_type,minutes:0,
      ...read.get(s.source_key),busy:this.busy.has(s.source_key)}));
  }

  save(source,label,items){
    const now=Date.now();
    const insert=this.db.prepare('INSERT OR IGNORE INTO radar_items(url,title,summary,published,first_seen,last_seen) VALUES(?,?,?,?,?,?)');
    const update=this.db.prepare("UPDATE radar_items SET last_seen=?,published=coalesce(published,?),summary=CASE WHEN length(summary) < length(?) THEN ? ELSE summary END WHERE url=? RETURNING id");
    const origin=this.db.prepare('INSERT OR REPLACE INTO radar_origins VALUES(?,?,?)');
    let added=0;
    this.db.exec('SAVEPOINT radar_save');
    try {
      for(const row of items){
        const url=canonicalCollectedUrl(row.url);
        if(!url || !/^https?:\/\//i.test(url) || !URL.canParse(url) || !row.title) throw new Error('雷达素材需要标题和 HTTP(S) 链接');
        const summary=String(row.summary || row.description || '').slice(0,5000);
        const published=Date.parse(row.publishedAt || '');
        added+=insert.run(url,row.title,summary,Number.isFinite(published)?published:null,now,now).changes;
        const {id}=update.get(now,Number.isFinite(published)?published:null,summary,summary,url);
        origin.run(id,source,label);
      }
      this.db.exec('RELEASE radar_save');
      return {added,duplicates:items.length-added};
    } catch(error){
      this.db.exec('ROLLBACK TO radar_save; RELEASE radar_save');
      throw error;
    }
  }

  list(mode,page=0){
    const where=mode==='basket'?'picked=1':mode==='all'?'1':'first_seen>= '+(Date.now()-86400000);
    const items=this.db.prepare(`SELECT *, (SELECT group_concat(label,' · ') FROM radar_origins WHERE item_id=radar_items.id) AS sources
      FROM radar_items WHERE ${where} ORDER BY ${mode==='all'?'coalesce(published,first_seen)':'first_seen'} DESC,id DESC LIMIT 51 OFFSET ?`).all(page*50);
    return {items:items.slice(0,50),more:items.length>50,count:this.db.prepare('SELECT count(*) AS n FROM radar_items WHERE picked=1').get().n,sources:this.status()};
  }

  pick(id,picked){
    if(!Number.isSafeInteger(id)||typeof picked!=='boolean'||!this.db.prepare('UPDATE radar_items SET picked=? WHERE id=?').run(+picked,id).changes) throw new Error('无效素材');
    return {ok:true};
  }

  configure(key,minutes){
    if(!this.catalog().some(s=>s.source_key===key)||![0,5,15,30,60,120,240].includes(minutes)) throw new Error('无效来源或间隔');
    this.db.prepare('INSERT INTO radar_schedule(source,minutes) VALUES(?,?) ON CONFLICT(source) DO UPDATE SET minutes=excluded.minutes,due=0').run(key,minutes);
    return {ok:true};
  }

  async refresh(key){
    const source=this.catalog().find(s=>s.source_key===key);
    if(!source || this.busy.has(key)) throw new Error('来源不可用或正在刷新');
    if(source.source_type==='reddit' && this.batchBusy()) throw new Error('批次正在采集，请稍后刷新 Reddit');
    if(source.source_type==='reddit' && this.catalog().some(s=>s.source_type==='reddit'&&this.busy.has(s.source_key)))
      throw new Error('另一 Reddit 来源正在使用浏览器');
    this.busy.add(key);
    let added=0,error='';
    try {
      const result=this.save(key,source.label,await this.collect(source));
      added=result.added;
      return result;
    } catch(e){
      error=String(e.message||e).slice(0,300);
      throw e;
    } finally {
      this.busy.delete(key);
      const now=Date.now();
      this.db.prepare(`INSERT INTO radar_schedule(source,checked,added,error) VALUES(?,?,?,?)
        ON CONFLICT(source) DO UPDATE SET checked=excluded.checked,added=excluded.added,error=excluded.error,
        due=excluded.checked+minutes*60000`).run(key,now,added,error);
    }
  }

  async tick(){
    if(this.ticking) return;
    this.ticking=true;
    try {
      for(const s of this.status()){
        if(this.batchBusy()) break;
        if(s.busy||!s.minutes||s.due>Date.now()) continue;
        const current=this.db.prepare('SELECT minutes,due FROM radar_schedule WHERE source=?').get(s.key);
        if(current?.minutes && current.due<=Date.now()) await this.refresh(s.key).catch(()=>{}); // persisted per source
      }
    } finally { this.ticking=false; }
  }

  start(){
    const poll=()=>this.tick().catch(e=>console.error('雷达调度失败',e.message));
    poll();
    return setInterval(poll,minute).unref();
  }
}
