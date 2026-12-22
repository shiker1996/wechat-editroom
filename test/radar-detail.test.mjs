import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';
import { parseFeedDocument } from '../plugins/shared/feed-normalization.mjs';
import { refreshRadarCatalog } from '../server/features/collection/application/radar-catalog.mjs';

function setup(n=1,summary=''){
  const store=new Store(':memory:'),db=store.db,requests=[],calls=[];
  const models={config:{defaultProvider:'mock',providers:{mock:{configured:true}}},
    complete:async ({messages})=>{
      const payload=JSON.parse(messages[1].content);
      calls.push(payload);
      return {items:payload.map(e=>({event_id:e.event_id,conclusion:'一项可验证的进展',confirmed_facts:['原始资料']}))};
    }};
  const radar=new Radar(store,null,()=>false,{models,accountContext:()=>({}),config:{radarEnrich:{perEventFetchLimit:3,dailyFetchLimit:100,failureCooldownMs:3600000}},detailFetcher:async input=>{
    requests.push(input);
    assert.equal(input.sourceFetch,undefined,'未配置 sourceFetch 时不应强塞 provider');
    assert.equal(input.firecrawlImpl,undefined,'不再绕过 fetchUrlContent 直接禁用 / 强制 Firecrawl');
    assert.equal(input.toolContext?.consumerId,'radar-enrich');
    return {status:'ok',data:{status:'ok',content:input.title.repeat(100),evidence_level:'full-text',fetch_method:'python'}};
  }});
  radar.save('radar:hn','HN',Array.from({length:n},(_,i)=>({title:'material-'+i,url:'https://example.org/'+i,summary})));
  const group=groups=>db.prepare('insert or replace into radar_judgment values(1,?,?,?,?)').run('abc',Date.now(),n,JSON.stringify(groups));
  return {store,db,radar,models,requests,calls,group};
}

test('single-event refresh reuses cached evidence, protects attribution and survives automatic pruning',async()=>{
  const {db,radar,requests,calls,group}=setup(5);
  group([{eventId:'g',ids:[1,2,3,4],title:'story'}]);
  assert.equal((await radar.enrich('g')).cards.generated,1);
  assert.equal(requests.length,3);
  const articles=calls[0][0].articles;
  assert.equal(articles.length,4);
  assert.ok(articles[0].summary.startsWith(articles[0].title));
  assert.equal(articles[3].summary,'');
  assert.equal((await radar.enrich('g')).fetched,1);
  assert.equal((await radar.enrich('g')).cards.cached,1);
  assert.equal(calls.length,2);
  assert.equal(requests.length,4);
  const events=radar._allEvents(Date.now()).events;
  await refreshRadarCatalog({db,events,models:null,tagLimit:1,cardLimit:1,priorityEventIds:['5']});
  assert.equal(db.prepare("select status from radar_event_cards where event_id='g'").get().status,'ready');
  assert.equal(db.prepare('select count(*) n from radar_event_card_versions').get().n,2);
});

test('feed body is opt-in, model failure leaves prior revision readable and retriable',async()=>{
  const xml='<rss><channel><item><title>A</title><link>https://example.org/a</link><description>short</description><content:encoded>'+ 'body'.repeat(300)+'</content:encoded></item></channel></rss>';
  assert.equal(parseFeedDocument(xml,'feed').items[0].summary,'short');
  const {db,radar,requests,models}=setup(1,parseFeedDocument(xml,'feed',{preferBody:true}).items[0].summary);
  assert.equal((await radar.enrich('1')).reused,1);
  db.exec("update radar_items set summary='updated'||summary");
  const result=await radar.enrich('1',{...models,complete:async()=>{throw Error('offline');}});
  assert.ok(result.cards.failed);
  assert.equal(db.prepare('select status from radar_event_cards').get().status,'ready');
  assert.equal((await radar.enrich('1')).cards.generated,1);
  assert.equal(requests.length,0);
});

test('failed fetch cools down and daily budget blocks network',async()=>{
  const {radar,db,calls}=setup();
  radar.detailFetcher=async()=>{throw Error('offline');};
  assert.equal((await radar.enrich(1)).failed,1);
  assert.equal((await radar.enrich(1)).attempted,0);
  db.exec('update radar_details set checked=0;update radar_detail_budget set attempts=100');
  assert.ok((await radar.enrich(1)).limited);
  assert.equal(calls.length,0);
});

test('补充详情走配置的抓取输入与可配置预算，并接受统一抓取链返回的抓取方式',async()=>{
  const store=new Store(':memory:'),db=store.db,requests=[];
  const radar=new Radar(store,null,()=>false,{root:process.cwd(),accountContext:()=>({}),
    config:{sourceFetch:{provider:'auto',upgradeThreshold:70,rssContentMinChars:800},
      radarEnrich:{perEventFetchLimit:2,dailyFetchLimit:0,failureCooldownMs:0,maxContentChars:1200}},
    detailFetcher:async input=>{
      requests.push(input);
      return {status:'ok',data:{status:'ok',content:'正文内容'.repeat(600),evidence_level:'full-text',fetch_method:'firecrawl-mcp'}};
    }});
  radar.save('radar:hn','HN',Array.from({length:3},(_,i)=>({title:'事件'+i,url:'https://example.org/'+i})));
  db.prepare('insert into radar_judgment values(1,?,?,?,?)').run('x',Date.now(),3,JSON.stringify([{eventId:'g',ids:[1,2,3],title:'事件'}]));
  const first=await radar.enrich('g');
  assert.equal(first.attempted,2,'perEventFetchLimit=2 只在本次点击内限制联网尝试');
  assert.equal(first.fetched,2);
  assert.equal(first.limited,false);
  assert.equal(requests.length,2);
  assert.equal(requests[0].sourceFetch.provider,'auto','应透传 config.sourceFetch，而不是强制 python');
  assert.equal(requests[0].sourceFetch.upgradeThreshold,70);
  assert.equal(requests[0].firecrawlImpl,undefined,'不再在调用参数中硬关闭 Firecrawl');
  assert.equal(requests[0].toolContext?.consumerId,'radar-enrich');
  assert.equal(requests[0].toolContext?.store,store);
  const rows=db.prepare('select item_id,method,length(content) chars,error from radar_details order by item_id').all();
  assert.equal(rows.length,2);
  assert.ok(rows.every(row=>row.method==='firecrawl-mcp'&&row.chars===1200&&row.error===''),'记录实际抓取方式并应用 maxContentChars');
  assert.equal(db.prepare('select count(*) n from radar_detail_budget').get().n,0,'dailyFetchLimit=0 不限次数也不写预算');
  const second=await radar.enrich('g');
  assert.equal(second.attempted,1,'第二次点击继续处理剩余链接');
  assert.equal(requests.length,3);
});

test('dailyFetchLimit 可配置，设为 0 取消每日预算；失败冷却也可关闭',async()=>{
  const store=new Store(':memory:'),db=store.db;
  const radar=new Radar(store,null,()=>false,{root:process.cwd(),accountContext:()=>({}),
    config:{radarEnrich:{dailyFetchLimit:1,perEventFetchLimit:0,failureCooldownMs:0}},
    detailFetcher:async input=>({status:'ok',data:{status:'ok',content:input.title.repeat(40),evidence_level:'full-text',fetch_method:'python'}})});
  radar.save('radar:hn','HN',[{title:'A'.repeat(20),url:'https://example.org/a'},{title:'B'.repeat(20),url:'https://example.org/b'}]);
  db.prepare('insert into radar_judgment values(1,?,?,?,?)').run('x',Date.now(),2,JSON.stringify([{eventId:'g',ids:[1,2],title:'事件'}]));
  const limited=await radar.enrich('g');
  assert.equal(limited.attempted,1);
  assert.equal(limited.limited,true,'dailyFetchLimit=1 时第二次尝试触发预算提示');
  assert.equal(db.prepare('select attempts from radar_detail_budget').get().attempts,1);
  radar.config.radarEnrich.dailyFetchLimit=0;
  const unlimited=await radar.enrich('g');
  assert.equal(unlimited.attempted,1,'取消预算后继续抓剩余链接');
  assert.equal(unlimited.limited,false);

  const failing=new Radar(store,null,()=>false,{root:process.cwd(),accountContext:()=>({}),
    config:{radarEnrich:{failureCooldownMs:0,perEventFetchLimit:1,dailyFetchLimit:0}},
    detailFetcher:async()=>{throw new Error('offline');}});
  db.exec('delete from radar_details where item_id in (1,2)');
  radar.save('radar:hn','HN',[{title:'C'.repeat(20),url:'https://example.org/c'}]);
  assert.equal((await failing.enrich('g')).failed,1);
  assert.equal((await failing.enrich('g')).failed,1,'failureCooldownMs=0 时失败后可立即重试');
});

test('schema v56 owns radar_details and daily budget tables',()=>{
  const store=new Store(':memory:');
  try{
    const names=store.db.prepare("select name from sqlite_master where type='table' and name in ('radar_details','radar_detail_budget') order by name").all().map(row=>row.name);
    assert.deepEqual(names,['radar_detail_budget','radar_details']);
    assert.equal(store.db.prepare('select max(version) v from schema_migrations').get().v,56);
  }finally{store.close();}
});

test('overlapping digest does not transfer follows, hot identity is stable, unpick clears orphan topics',()=>{
  const {radar,db,group}=setup(3);
  group([{eventId:'a',ids:[1,2],title:'A'},{eventId:'b',ids:[2,3],title:'B'}]);
  db.prepare('update radar_items set published=? where id=1').run(Date.now()-80*3600000);
  radar.follow('a',true);
  const events=radar._allEvents(Date.now(),72).events;
  assert.equal(events.find(e=>e.id==='a').items.length,2);
  assert.ok(!radar._followForEvent(events.find(e=>e.id==='b')));
  radar.pick(1,true);
  db.exec("insert into radar_topics(event_id,title,item_ids_json,selected,created_at,updated_at) values('a','A','[1]',1,0,0)");
  radar.pick(1,false);
  assert.equal(db.prepare('select selected from radar_topics').get().selected,0);
});
