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

function reviewed(groups,messages){
  const {reports}=JSON.parse(messages[1].content);
  if(!reports)return {groups};
  return {groups:groups.map(group=>({...group,evidence:Object.fromEntries(
    group.ids.map(id=>[id,reports.find(r=>r.id===id).title]))}))};
}
function verdict(ids,title='共同事件'){
  return {title,who:'涉事方',what:'回应',object:'具体问题',why:'报道与当事人回应包含一致的事件经过',ids};
}
test('事件视图按语义判定归组，保留原文、版本边界和选题篮',async t=>{
  const {radar}=setup(t);
  const story={title:'OpenAI ships GPT 5.2 with offline desktop tools',url:'https://example.com/1'};
  radar.save('x:external:1','X',[story]);
  radar.save('wechat:external:2','公众号',[
    {...story,title:story.title+' today',url:'https://example.com/2'},
    {...story,title:story.title.replace('5.2','5.3'),url:'https://example.com/3'},
    {...story,publishedAt:new Date(Date.now()-4*86400000).toISOString(),url:'https://example.com/4'}]);
  assert.equal(radar.list('events').total,4);
  await radar.analyze({complete:async({messages})=>reviewed([verdict([1,2])],messages)});
  const events=radar.list('events');
  assert.equal(events.total,3);
  const merged=events.items.find(e=>e.items.length===2);
  assert.equal(merged.platforms,2);
  radar.pick(merged.items[0].id,true);
  assert.equal(radar.list('hot').count,1);
  assert.equal(radar.list('hot').total,2);
  assert.equal(radar.list('all').items.length,4);
});

test('同一 HN 讨论在多个入口出现只记一次，重复采集更新热度',t=>{
  const {radar}=setup(t);
  const hit={...item,story:'123',points:35,comments:20};
  radar.save('radar:hn','最新',[hit]);
  radar.save('radar:hn-front','热门',[{...hit,points:80}]);
  radar.save('direct:https://hnrss.org/show','Show',[item]);
  radar.save('wechat:external:1','微信',[{title:'独立的另一件事',url:'https://example.org/b'}]);
  const first=radar.list('hot').items[0];
  assert.equal(first.signal.points,80);
  assert.equal(first.platforms,1);
  assert.equal(first.items.length,1);
  radar.save('radar:hn-front','热门',[{...hit,points:1000}]);
  assert.ok(radar.list('hot').items[0].score>first.score);
});

test('中文标题归组，旧消息过期不挤占热榜',async t=>{
  const {radar}=setup(t);
  const title='某公司发布全新桌面端智能助手';
  radar.save('x','X',[{title,url:'https://a.org'},{title:title+'开放下载',url:'https://b.org'},
    {title,url:'https://c.org',publishedAt:new Date(Date.now()-8*86400000).toISOString()}]);
  await radar.analyze({complete:async({messages})=>reviewed([verdict([1,2])],messages)});
  assert.equal(radar.list('events').total,1);
  assert.equal(radar.list('hot').items[0].items.length,2);
  assert.equal(radar.list('all').items.length,3);
});

test('跨语言报道和多事件简报不传递合并，失败保留已判定结果',async t=>{
  const {radar}=setup(t);
  const titles=['A 正式发布新模型','Weekly: A launches its model, B recalls phones','B 回收故障手机','A 开放新模型 API'];
  radar.save('feed','快讯',titles.map((title,i)=>({title,url:'https://example.org/'+i,summary:'第'+i+'条独立证据'})));
  let calls=0;
  const models={complete:async({messages})=>{
    calls++;
    assert.match(messages[1].content,/独立证据/);
    return reviewed([verdict([1,2],'发布模型'),verdict([2,3],'手机召回')],messages);
  }};
  await radar.analyze(models);
  assert.equal((await radar.analyze(models)).cached,true);
  assert.equal(calls,2);
  assert.equal(radar.list('events').total,3);
  assert.equal(radar.list('hot').merged,2);
  radar.save('feed','快讯',[item]);
  await assert.rejects(radar.analyze({complete:async()=>({groups:[verdict([1,999])]})}));
  assert.equal(radar.list('events').merged,2);
});

test('复核不能用另一篇的原文为无关素材背书',async t=>{
  const {radar}=setup(t);
  radar.save('feed','新闻',[{...item,title:'谷歌发布 Gemini Helium'},{title:'Gemini Titanium 工具上线',url:'https://example.org/other'}]);
  const candidate=verdict([1,2]);
  await radar.analyze({complete:async()=>({groups:[{...candidate,evidence:{1:'Gemini Helium',2:'Gemini Helium'}}]})});
  assert.equal(radar.list('events').merged,0);
});
