import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/platform/core/store.mjs';
import {Radar} from '../server/features/collection/application/radar.mjs';
import {normalizeExternalIngest} from '../server/features/collection/application/external-ingest.mjs';

function setup(t,collect=async()=>[]){
  const store=new Store(':memory:');
  t.after(()=>store.close());
  return {store,radar:new Radar(store,collect)};
}
const item={title:'消息',url:'https://example.org/a?utm_source=demo#x'};

test('雷达跨来源去重、原子入库、选用后删除专题不影响素材',t=>{
  const {store,radar}=setup(t);
  const x=normalizeExternalIngest({channel:'x',sourceId:'demo',items:[item]});
  assert.equal(radar.save(x.sourceKey,'X',x.items).added,1);
  assert.equal(radar.save('mp','微信',[{...item,url:'https://example.org/a'}]).duplicates,1);
  assert.throws(()=>radar.save('mp','微信',[{...item,url:'https://example.org/b'},{title:'无链接'}]));
  const rows=radar.list('all').items;
  assert.equal(rows.length,1);
  assert.match(rows[0].sources,/微信/);
  assert.match(rows[0].sources,/X/);
  assert.equal(store.listBatches().length,0);
  radar.pick(rows[0].id,true);
  const batch=store.createBreakingBatch({date:'2026-12-21',title:item.title,urls:radar.list('basket').items.map(i=>i.url)});
  assert.equal(batch.hotspots[0].materials[0].url,'https://example.org/a');
  store.deleteBatch(batch.id);
  assert.equal(new Radar(store,null).list('basket').count,1);
  radar.pick(rows[0].id,false);
  assert.equal(radar.list('basket').items.length,0);
});

test('默认手动，定时与手动互斥，失败后保留状态并可恢复',async t=>{
  let runs=0;
  const {radar}=setup(t,async()=>{if(++runs===1)throw new Error('offline');return [item];});
  await radar.tick();
  assert.equal(runs,0);
  assert.throws(()=>radar.configure('bad',5));
  radar.configure('radar:hn',5);
  await Promise.all([radar.tick(),radar.tick()]);
  assert.equal(radar.status()[0].error,'offline');
  await radar.tick();
  assert.equal(runs,1);
  const pending=radar.refresh('radar:hn');
  await assert.rejects(radar.refresh('radar:hn'));
  await pending;
  assert.equal(radar.status()[0].error,'');
  assert.equal(radar.list('latest').items.length,1);
  radar.configure('radar:hn',0);
  await radar.tick();
  assert.equal(runs,2);
});

test('发现时间不随重复推送变化，历史素材可分页',t=>{
  const {radar,store}=setup(t);
  radar.save('hn','HN',Array.from({length:52},(_,i)=>({...item,url:'https://example.org/'+i})));
  store.db.exec('UPDATE radar_items SET first_seen=1');
  radar.save('hn','HN',[{...item,url:'https://example.org/1'}]);
  assert.equal(radar.list('latest').items.length,0);
  assert.equal(radar.list('all').more,true);
  assert.equal(radar.list('all',1).items.length,2);
});

test('外部入口沿用令牌，不需要批次，旧入口仍要求 batchId',async t=>{
  const {handleSystemRoutes}=await import('../server/platform/http/routes/system-routes.mjs');
  const {radar,store}=setup(t);
  const send=async(token,pathname='/api/radar/ingest')=>{
    let status;
    await handleSystemRoutes({radar,store,root:process.cwd(),config:{collection:{ingestToken:'test'}},pathname,
      request:{method:'POST',headers:{authorization:'Bearer '+token}},
      body:async()=>({channel:'wechat',sourceId:'test',items:[item]}),
      json:(_,code)=>{status=code;}});
    return status;
  };
  assert.equal(await send('wrong'),401);
  assert.equal(await send('test','/api/ingest/items'),400);
  assert.equal(await send('test'),202);
  assert.equal(radar.list('latest').items.length,1);
  assert.equal(store.listBatches().length,0);
});

test('批次采集时让行，单源失败不影响其他来源',async t=>{
  const {radar}=setup(t,async source=>{
    if(source.source_key==='radar:hn')throw new Error('offline');
    return [item];
  });
  radar.sources={listEnabled:()=>[{plugin_id:'feed-collector',source_key:'feed',label:'订阅'}]};
  radar.configure('radar:hn',5);
  radar.configure('feed',15);
  radar.batchBusy=()=>true;
  await radar.tick();
  assert.equal(radar.list('all').items.length,0);
  radar.batchBusy=()=>false;
  await radar.tick();
  assert.equal(radar.list('all').items.length,1);
  assert.equal(radar.status()[0].error,'offline');
});
