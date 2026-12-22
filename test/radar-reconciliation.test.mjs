import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/platform/core/store.mjs';
import {Radar} from '../server/features/collection/application/radar.mjs';
import {initCache} from '../server/features/collection/application/radar-facts.mjs';
import {reviewBridges,assemble} from '../server/features/collection/application/radar-judgment.mjs';
import {sourceKind,priority} from '../server/features/collection/application/radar-detail.mjs';
import {reconcileCard} from '../server/features/collection/application/radar-catalog.mjs';

function report(id,product='Widget'){
  return {member:id+':0',hash:'test'+id,hotspotId:id,input:{title:'Launch '+product,date:'2026-12-22'},
    quote:'Release '+product,parts:['A','发布',product],actionType:'发布'};
}
function pair(a,b,kind='same'){
  return {a,b,match:{method:'test',score:1},key:a.hash+b.hash,verdict:[kind,.97,'Widget发布','发布同一产品']};
}

test('cluster review requires support for every member and caches only for that membership',async()=>{
  const {db}=new Store(':memory:');initCache(db);
  const a=report(1),b=report(2),c=report(3),pairs=[pair(a,b),pair(b,c)];
  const groups=assemble([a,b,c],pairs).clusters;
  let calls=0;
  const models={complete:async()=>{calls++;return {pairs:[[0,'same',.99,'Widget发布','一致',[1,2,3]]]};}};
  const fixes=await reviewBridges(db,models,groups,pairs);
  assert.equal(assemble([a,b,c],[...pairs,...fixes]).groups[0].ids.length,3);
  assert.equal((await reviewBridges(db,models,groups,pairs)).length,1);
  assert.equal(calls,1);
  assert.equal((await reviewBridges(db,models,groups,[...pairs,pair(a,c,'no')])).length,0);
  const d=report(4);
  assert.equal((await reviewBridges(db,models,[[a,b],[d]],[pair(a,b),pair(b,d)])).length,0);
  assert.equal(calls,2);
  const x=report(5,'Widget 2.0'),y=report(6,'Widget 3.0');
  assert.equal((await reviewBridges(db,models,[[a,x],[y]],[pair(a,y)])).length,0);
  assert.equal(calls,2);
});

test('official sites require an actual domain boundary and relevant topic',()=>{
  const item={title:'Google Antigravity',url:'https://antigravity.google/blog/mobile'};
  assert.equal(sourceKind(item),'官方站点');
  assert.ok(priority(item)<priority({origins:[{role:'fact'}]}));
  for(const url of ['https://google.com.example.org','https://docs.google.com/file','https://notgoogle.com/'])
    assert.equal(sourceKind({...item,url}),'');
});

test('contradictory status is not left in confirmed facts, numeric values remain distinct',()=>{
  const card=reconcileCard({confirmed_facts:['已上线。','未上线','支持 3 台','支持3台。','支持 30 台','价格 1.5 元','价格 15 元','待确认'],unverified:['待确认']});
  assert.deepEqual(card.confirmed_facts,['支持3台。','支持 30 台','价格 1.5 元','价格 15 元']);
  assert.equal(card.disagreements.length,1);
});

test('board enrichment deduplicates requested events and presents official source first',async()=>{
  const store=new Store(':memory:');
  const requests=[],cards=[];
  const radar=new Radar(store,null,()=>false,{models:{config:{defaultProvider:'mock'},complete:async input=>{
    const payload=JSON.parse(input.messages[1].content);cards.push(...payload);
    return {items:payload.map(e=>({event_id:e.event_id,conclusion:'正式发布',confirmed_facts:['已发布']}))};
  }},detailFetcher:async input=>{
    requests.push(input.targetUrl);
    assert.equal(input.sourceFetch,undefined,'未配置 sourceFetch 时不应硬编码 provider');
    assert.equal(input.firecrawlImpl,undefined,'不再绕过统一抓取链直接关闭 Firecrawl');
    return {status:'ok',data:{status:'ok',content:'有效正文'.repeat(100)}};
  }});
  radar.save('radar:hn','HN',['example.com','antigravity.google','example.org'].map(host=>({title:'Antigravity 发布',url:'https://'+host+'/launch'})));
  const group={eventId:'g',ids:[1,2],title:'Antigravity 发布'};
  store.db.prepare('insert into radar_judgment values(1,?,?,?,?)').run('example',Date.now(),3,JSON.stringify([group]));
  const result=await radar.enrich(['g','g','3']);
  assert.equal(result.results.length,2);
  assert.ok(requests.indexOf('https://antigravity.google/launch')<requests.indexOf('https://example.com/launch'));
  assert.equal(cards.find(c=>c.event_id==='g').articles[0].source_id,'radar-item:2');
  assert.equal((await radar.enrich(['g','3'])).cards.cached,2);
  assert.equal(requests.length,3);
});
import {judgeRadar,currentJudgment} from '../server/features/collection/application/radar-judgment.mjs';
import {initCatalogCache} from '../server/features/collection/application/radar-catalog.mjs';

test('an active card retains its older evidence beyond 250 entries, with a hard seven-day cutoff',async()=>{
  const store=new Store(':memory:'),db=store.db,now=Date.now();
  initCatalogCache(db);
  const radar=new Radar(store,null,()=>false);
  radar.save('radar:hn','HN',Array.from({length:252},(_,i)=>({
    title:'Product'+i+' released',url:'https://example.org/'+i,
    publishedAt:new Date(now-(i===0?8*86400000:252-i)).toISOString()
  })));
  db.prepare("insert into radar_event_cards(event_id,fingerprint,generated_at,updated_at) values('story','v1',?,?)").run(now,now);
  db.prepare("insert into radar_event_card_versions(canonical_id,revision,card_json,item_ids_json,change_kind,added_item_ids_json,removed_item_ids_json,created_at) values('story',1,'{}','[1,2]','created','[1,2]','[]',?)").run(now);
  const ids=[];
  const models={complete:async({purpose,messages})=>{
    const payload=JSON.parse(messages[1].content);
    if(purpose==='radar-relations')return {pairs:payload.map(([n])=>[n,'no',1,'',''])};
    ids.push(...payload.map(r=>r.id));
    return Object.fromEntries(payload.map(r=>[r.id,[['Company'+r.id,'发布','Product'+r.id,'发布','Expo'+r.id,r.title]]]));
  }};
  await judgeRadar(db,models,{now});
  assert.equal(currentJudgment(db).size,251);
  assert.ok(ids.includes(2)&&!ids.includes(1));
  assert.ok((await judgeRadar(db,models,{now})).cached);
});
