import { addTestHackerNewsSources } from './helpers/hacker-news-sources.mjs';
import { collectHackerNews } from '../plugins/hacker-news/adapter.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Store} from '../server/platform/core/store.mjs';
import {Radar,radarCollector} from '../server/features/collection/application/radar.mjs';
import {normalizeExternalIngest} from '../server/features/collection/application/external-ingest.mjs';

function setup(t,collect=async()=>[],options={}){
  const store=new Store(':memory:');
  addTestHackerNewsSources(store);
  t.after(()=>store.close());
  return {store,radar:new Radar(store,collect,undefined,options)};
}
const item={title:'消息',url:'https://example.org/a?utm_source=demo#x'};

test('雷达工具栏「建立创作记录」按无值属性存在性触发，不被 falsy 跳过',()=>{
  const source=fs.readFileSync(new URL('../public/src/views/radar.js',import.meta.url),'utf8');
  assert.match(source,/data-curated-basket \$\{data\.count\?"":"disabled"\}>建立创作记录/);
  assert.match(source,/const curatedBasket="curatedBasket" in d;/);
  assert.match(source,/if\(curatedBasket\|\|d\.curatedEvent\|\|d\.curatedTopic\)\{/);
  assert.match(source,/if\(curatedBasket\)await composeCurated\(\);/);
});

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
  const hn=radar.catalog().find(source=>source.source_key==='radar:hn');
  radar.sources={listEnabled:()=>[hn,{plugin_id:'feed-collector',source_key:'feed',label:'订阅'}]};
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

function mockModels(facts,kind=()=> 'same',calls=[]){
  return {complete:async({messages,purpose})=>{
    const rows=JSON.parse(messages[1].content);
    calls.push({purpose,rows});
    if(purpose==='radar-facts')return Object.fromEntries(rows.map(r=>[r.id,facts(r)]));
    return {pairs:rows.map(([j,a,b])=>[j,kind(a,b),0.96,'报道汇总','报道涉及相同发布会'])};
  }};
}
function launch(title,object='桌面助手'){
  return ['某公司','发布',object,'发布','产品发布会',title];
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
  await radar.analyze(mockModels(r=>[launch(r.title,r.title.includes('5.3')?'GPT 5.3':'GPT 5.2')],
    (a,b)=>a.date===b.date?'same':'no'));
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
  await radar.analyze(mockModels(r=>[launch(r.title)]));
  assert.equal(radar.list('events').total,1);
  assert.equal(radar.list('hot').items[0].items.length,2);
  assert.equal(radar.list('all').items.length,3);
});

test('跨语言报道和多事件简报不传递合并，失败保留已判定结果',async t=>{
  const {radar}=setup(t);
  const titles=['A 正式发布新模型','Weekly: A launches its model, B recalls phones','B 回收故障手机','A 开放新模型 API'];
  radar.save('feed','快讯',titles.map((title,i)=>({title,url:'https://example.org/'+i,summary:'第'+i+'条独立证据'})));
  const log=[];
  const a=launch('A launches its model','新模型');
  const b=['手机公司','召回','故障手机','其他','手机召回','B recalls phones'];
  const models=mockModels(({id,title})=>id===2?[a,b]:id===3?[[...b.slice(0,5),title]]:
    id===4?[launch(title,'API平台')]:[launch(title,'新模型')],(x,y)=>x.object===y.object?'same':'no',log);
  await radar.analyze(models);
  assert.equal((await radar.analyze(models)).cached,true);
  assert.equal(log.length,2);
  assert.equal(radar.list('events').total,3);
  assert.equal(radar.list('hot').merged,2);
  radar.save('feed','快讯',[item]);
  await assert.rejects(radar.analyze({complete:async()=>({invalid:true})}));
  assert.equal(radar.list('events').merged,2);
});

test('引用不属于该素材时不归并',async t=>{
  const {radar}=setup(t);
  radar.save('feed','新闻',[{...item,title:'谷歌发布 Gemini Helium'},{title:'Gemini Titanium 工具上线',url:'https://example.org/other'}]);
  await radar.analyze(mockModels(()=>[launch('Gemini Helium')]));
  assert.equal(radar.list('events').merged,0);
});

test('增量仅提取新增报道，保留已有事件身份，不重复仲裁旧关系',async t=>{
  const {radar}=setup(t), log=[];
  const models=mockModels(r=>[launch(r.title)],()=> 'same',log);
  const make=n=>({title:'发布快讯第'+n+'篇',url:'https://example.org/'+n});
  radar.save('feed','快讯',[make(1),make(2)]);
  await radar.analyze(models);
  const id=radar.list('events').items[0].id;
  radar.save('feed','快讯',[make(3)]);
  const result=await radar.analyze(models);
  assert.equal(result.tagged,1);
  assert.equal(result.judgedPairs,2);
  assert.equal(radar.list('events').items[0].id,id);
  assert.equal(radar.list('events').items[0].items.length,3);
  assert.equal(log[2].rows.length,1);
});

test('不同版本即使共享中间报道也不能串联',async t=>{
  const {radar}=setup(t);
  const names=['Gemini Helium','Gemini 系列','Gemini Titanium'];
  radar.save('x','X',names.map((title,i)=>({title,url:'https://example.org/'+i})));
  const result=await radar.analyze(mockModels(r=>[launch(r.title,r.title)]));
  assert.equal(result.blocked,1);
  assert.equal(radar.list('events').total,2);
  assert.equal(radar.list('events').items.some(e=>e.items.length===3),false);
});

test('批次精确匹配通过时跳过模型仲裁',async t=>{
  const {radar}=setup(t);
  radar.save('x','X',[1,2].map(i=>({title:'某公司发布桌面助手',url:'https://example.org/'+i})));
  const result=await radar.analyze(mockModels(r=>[launch(r.title)]));
  assert.equal(result.judgedPairs,0);
  assert.equal(radar.list('events').items[0].decision.relations[0].method,'exact');
});

test('内置 HN 采集映射互动字段，缺链接时回退到讨论页',async t=>{
  const {radar}=setup(t);
  const originalFetch=globalThis.fetch;
  const calls=[];
  globalThis.fetch=async(url,init)=>{
    calls.push({url:String(url),redirect:init?.redirect,hasSignal:!!init?.signal});
    return {ok:true,json:async()=>({hits:[
      {objectID:'101',title:'Show HN: Tiny radar',created_at:'2026-12-21T01:00:00.000Z',points:42,num_comments:7,url:'https://example.org/project'},
      {objectID:'102',title:'Ask HN: No link',created_at:'2026-12-21T00:30:00.000Z',points:5,num_comments:3,url:'javascript:alert(1)'},
      {objectID:'103',title:'',created_at:'2026-12-21T00:00:00.000Z',points:1,num_comments:0},
    ]})};
  };
  t.after(()=>{globalThis.fetch=originalFetch;});
  const collect=source=>collectHackerNews(source.config);
  const latest=radar.catalog().find(source=>source.source_key==='radar:hn');
  const front=radar.catalog().find(source=>source.source_key==='radar:hn-front');
  const latestItems=await collect(latest);
  assert.match(calls[0].url,/search_by_date\?tags=story&hitsPerPage=50$/);
  assert.equal(calls[0].redirect,'error');
  assert.equal(calls[0].hasSignal,true);
  assert.equal(latestItems.length,2);
  assert.equal(latestItems[0].title,'Show HN: Tiny radar');
  assert.deepEqual(latestItems[0].raw,{story:'101',points:42,comments:7});
  assert.equal(latestItems[1].url,'https://news.ycombinator.com/item?id=102');
  const frontItems=await collect(front);
  assert.match(calls[1].url,/search\?tags=front_page&hitsPerPage=50$/);
  assert.equal(frontItems.length,2);

  globalThis.fetch=async()=>({ok:false,status:503});
  await assert.rejects(collect(latest),/HN HTTP 503/);
});

test('热度快照按五分钟桶去重，并从上一桶计算升温和降温',t=>{
  const start=Date.UTC(2026,11,21,10,2,0);
  let now=start;
  const {radar,store}=setup(t,undefined,{clock:()=>now});
  const story={title:'某项目发布',url:'https://example.org/hot',publishedAt:start,story:'7001',points:10,comments:5};
  radar.save('radar:hn','Hacker News · 最新',[story]);
  assert.equal(radar.snapshotHeat(now),1);
  let event=radar.list('hot').items[0];
  assert.equal(event.trend,'new');
  assert.equal(event.previousScore,null);
  assert.equal(store.db.prepare('SELECT count(*) n FROM radar_heat').get().n,1);

  now=start+60000;
  radar.snapshotHeat(now);
  assert.equal(store.db.prepare('SELECT count(*) n FROM radar_heat').get().n,1,'同一五分钟桶只保留最新快照');
  event=radar.list('hot').items[0];
  assert.equal(event.trend,'new','当前桶不能拿自己当上一次热度');
  const previous=store.db.prepare('SELECT score FROM radar_heat ORDER BY observed DESC LIMIT 1').get().score;

  now=start+6*60000;
  radar.save('radar:hn','Hacker News · 最新',[{...story,publishedAt:start,points:100,comments:20}]);
  radar.snapshotHeat(now);
  event=radar.list('hot').items[0];
  assert.equal(event.previousScore,previous);
  assert.ok(event.scoreDelta>=5);
  assert.equal(event.trend,'rising');
  const peak=event.score;

  now+=12*3600000;
  radar.snapshotHeat(now);
  event=radar.list('hot').items[0];
  assert.equal(event.previousScore,peak);
  assert.ok(event.scoreDelta<=-5);
  assert.equal(event.trend,'cooling');
});

test('关系判断兼容模型把 pairs 对象再包一层数组的输出',async t=>{
  const {radar}=setup(t);
  const title='某公司发布全新桌面端智能助手';
  radar.save('feed','快讯',[
    {title,url:'https://example.org/a',summary:title+'，提升本地整理效率'},
    {title:title+'，现已开放下载',url:'https://example.org/b',summary:title+'，开放下载并公布价格'},
  ]);
  const base=mockModels(row=>[launch(row.title)],()=> 'same');
  let relationCalls=0;
  const wrapped={complete:async input=>{
    const output=await base.complete(input);
    if(input.purpose==='radar-relations'){
      relationCalls+=1;
      return [output];
    }
    return output;
  }};
  const result=await radar.analyze(wrapped);
  assert.equal(relationCalls,1);
  assert.ok(result.judgedPairs>0);
  const events=radar.list('events');
  assert.equal(events.total,1);
  assert.equal(events.items[0].items.length,2);
  assert.ok(events.items[0].decision.relations.some(relation=>relation.kind==='same'));
});

test('关系判断混入模型解释文字时自动重试当前分块，成功后正常归组',async t=>{
  const {radar}=setup(t);
  const title='某公司发布全新桌面端智能助手';
  radar.save('feed','快讯',[
    {title,url:'https://example.org/retry-a',summary:title+'，提升本地整理效率'},
    {title:title+'，现已开放下载',url:'https://example.org/retry-b',summary:title+'，开放下载并公布价格'},
  ]);
  const base=mockModels(row=>[launch(row.title)],()=> 'same');
  let relationCalls=0;
  const flaky={complete:async input=>{
    if(input.purpose!=='radar-relations')return base.complete(input);
    relationCalls+=1;
    if(relationCalls===1)return {content:'{"pairs":[[0,"same",0.96,"同一事件","共同事实"] 这里混入了解释 [1,"same",0.96,"同一事件","共同事实"]]}',finishReason:'stop'};
    assert.match(input.messages.at(-1).content,/上一次回复/);
    return base.complete(input);
  }};
  const result=await radar.analyze(flaky);
  assert.equal(relationCalls,2);
  assert.ok(result.judgedPairs>0);
  assert.equal(radar.list('events').total,1);
  assert.equal(radar.list('events').items[0].items.length,2);
});

test('关系判断首轮漏项时只补问缺失候选，成功后不重复判定已有项',async t=>{
  const {radar,store}=setup(t);
  const title='某公司发布全新桌面端智能助手';
  radar.save('feed','快讯',[
    {title,url:'https://example.org/omit-a',summary:title+'，提升本地整理效率'},
    {title:title+'，现已开放下载',url:'https://example.org/omit-b',summary:title+'，开放下载并公布价格'},
    {title:title+'，企业版同步上线',url:'https://example.org/omit-c',summary:title+'，企业版权限同步公布'},
  ]);
  const base=mockModels(row=>[launch(row.title)],()=> 'same');
  const sizes=[];
  const omitsOne={complete:async input=>{
    const output=await base.complete(input);
    if(input.purpose==='radar-relations'){
      const rows=JSON.parse(input.messages[1].content);
      sizes.push(rows.length);
      if(sizes.length===1)output.pairs=output.pairs.slice(1);
    }
    return output;
  }};
  const result=await radar.analyze(omitsOne);
  assert.ok(sizes[0]>=3);
  assert.equal(sizes[1],1,'补问时只发送上一轮缺失的候选');
  assert.equal(result.judgedPairs,sizes[0]);
  assert.equal(store.db.prepare('SELECT count(*) n FROM radar_pairs').get().n,sizes[0]);
  assert.equal(radar.list('events').total,1);
  assert.equal(radar.list('events').items[0].items.length,3);
});

test('列表口径与统计默认折叠，采集设置统一迁入采集源管理',()=>{
  const read=(file)=>fs.readFileSync(new URL(file,import.meta.url),'utf8');
  const radar=read('../public/src/views/radar.js');
  const settings=read('../public/src/views/radar-source-settings.js');
  const sources=read('../public/src/views/subscriptions.js');
  const html=read('../public/index.html');
  const routes=read('../server/platform/http/routes/system-routes.mjs');
  const radarCss=read('../public/assets/styles/radar.css');
  const systemCss=read('../public/styles/system-console.css');
  assert.doesNotMatch(radar,/radar-settings|data-source-mode|data-source-role|data-refresh=/,'雷达页不再渲染采集设置与来源控制');
  assert.match(radar,/let contextOpen=false;/,'列表口径默认折叠');
  assert.match(radar,/radar-context-details/);
  assert.match(radar,/<details class="radar-context-details" \$\{contextOpen\?"open":""\}>/);
  assert.match(radar,/data-context-toggle-copy/);
  assert.match(radar,/radar-context-summary-meta/);
  assert.match(radar,/data-go="sources">采集源与雷达设置 →/,'雷达保留去采集源管理的入口');
  assert.match(radar,/root\.addEventListener\("toggle",[\s\S]*?contextOpen=details\.open/,'展开状态跨自动刷新保留');
  assert.doesNotMatch(html,/id="radar-source-settings"/,'不再单独展示雷达来源面板');
  assert.match(html,/id="subscription-list"/);
  assert.match(sources,/import \{ radarControls, radarSourceMeta \}/);
  assert.match(sources,/request\("\/api\/radar\/sources"\)/);
  assert.match(sources,/byKey\.get\(key\)/,'通过来源键关联雷达配置');
  assert.match(sources,/renderRadarSettings\(item\.radar,/);
  assert.match(sources,/\/api\/radar\/configure/);
  assert.match(sources,/\/api\/radar\/refresh/);
  assert.match(settings,/export function radarControls/);
  assert.match(settings,/data-source-mode=/);
  assert.match(settings,/data-source-role=/);
  assert.match(settings,/data-radar-refresh=/);
  assert.match(routes,/pathname==='\/api\/radar\/sources'[\s\S]*?radar\.status\(\)/,'雷达来源设置通过独立 GET 接口读取');
  assert.doesNotMatch(radarCss,/\.radar-settings|\.radar-source-controls|\.radar-source-id/,'旧设置样式已从雷达样式包移除');
  assert.match(systemCss,/#view-sources \.subscription-row \.source-radar-settings \{/,'设置样式随页面迁入 system 样式包');
  assert.match(systemCss,/#view-sources \.radar-source-controls/);
});

test('推荐/热榜/升温最快和我的关注支持快捷创作',()=>{
  const read=(file)=>fs.readFileSync(new URL(file,import.meta.url),'utf8');
  const radar=read('../public/src/views/radar.js');
  const radarCss=read('../public/assets/styles/radar.css');
  for (const needle of [
    'const quickPickable=["recommend","hot","rising","following"].includes(mode);',
    'class="radar-quick-pick" role="group" aria-label="快捷选择榜单事件创建创作记录"',
    '[5,10,15].map(count=>`<button type="button" class="ghost-button" data-quick-curated="${count}">前 ${count} 个事件</button>`)',
    'async function composeCuratedFromRanking(count){',
    'title:`${mode==="following"?"关注前":"榜单前"} ${picked.length} 个事件`',
    'summary:`已从当前列表选择前 ${picked.length} 个事件 · ${materials} 条素材',
    'radarLink:{eventIds:picked.map(event=>String(event.id))}',
    'if(d.quickCurated){',
    'await composeCuratedFromRanking(d.quickCurated);',
    '当前列表可用事件不足，已选择全部。',
    'const query=new URLSearchParams({mode,page:"0"});',
  ]) assert.ok(radar.includes(needle), `radar.js 缺少快捷选择实现：${needle}`);
  assert.match(radar,/visible=groupedTimeline\?groupedEvents:data\.items/);
  assert.match(radarCss,/\.radar-quick-pick-actions \{/);
  assert.match(radarCss,/\.curated-batch-selection \{[\s\S]*?border-radius: 10px/,'新弹窗采用结构化带入清单卡片');
  assert.match(radarCss,/\.curated-selection-list \{/);
  assert.match(radar,/items:picked\.map\(curatedEventRow\)/,'快捷创作将可核对的事件清单传给弹窗');
  assert.match(radar,/eventCount:picked\.length/);
  const drawer=read('../public/src/views/batch-drawer.js');
  assert.match(drawer,/function renderCuratedSelection/);
  assert.match(drawer,/class="curated-selection-list"/);
  assert.match(drawer,/建立并导入 \$\{eventCount\} 个事件/,'主按钮说明会导入多少事件');
  assert.match(drawer,/function resetCuratedImpact/);
});

test('事件全景按主体/动作/场合分组提供快捷创作创作记录',()=>{
  const read=(file)=>fs.readFileSync(new URL(file,import.meta.url),'utf8');
  const radar=read('../public/src/views/radar.js');
  const radarCss=read('../public/assets/styles/radar.css');
  for (const needle of [
    'const dimensionDefs={who:{label:"主体",tagKey:"subjects"},what:{label:"动作",tagKey:"actions"},where:{label:"场合",tagKey:"occasions"}};',
    'function groupQuickActions(dimension,value,count){',
    'const quickCounts=[5,10,15].filter(n=>n<count);',
    'data-quick-group-dimension="${esc(dimension)}" data-quick-group-value="${esc(value)}" data-quick-group-limit="${n}"',
    '本组全部 · ${count}',
    '${groupQuickActions(grouped.dimension,group.value,group.events?.length||group.count)}</header>',
    'active&&eventView!=="grouped"?`<div class="radar-dimension-quick">${groupQuickActions(dimensionFilter.dimension,dimensionFilter.value,activeGroup?.count||data.items?.length||0)}</div>`',
    'async function composeCuratedFromGroup(dimension,value,limit){',
    'const group=(currentData.grouped.groups||[]).find(item=>item.value===value);',
    'eventIds:picked.map(event=>String(event.id))',
    'if(d.quickGroupDimension){',
    'await composeCuratedFromGroup(d.quickGroupDimension,d.quickGroupValue,d.quickGroupLimit);',
    '已从事件全景选择${def.label}「${value}」：${scope}',
  ]) assert.ok(radar.includes(needle), `事件全景快捷建批次缺少：${needle}`);
  assert.match(radarCss,/\.radar-group-quick \{/);
  assert.match(radarCss,/\.radar-dimension-quick \{/);
});

test('热点档案只归档采集来源热点，不混入每日早报与创作选题',()=>{
  const read=(file)=>fs.readFileSync(new URL(file,import.meta.url),'utf8');
  const repo=read('../server/platform/persistence/repositories/hotspot-repository.mjs');
  const hotspots=read('../public/src/views/hotspots.js');
  const html=read('../public/index.html');
  assert.match(repo,/b\.batch_type<>'daily'/,'热点档案排除每日早报容器');
  assert.match(repo,/h\.source_group NOT IN \('manual','radar-curated'\)/,'热点档案排除手动补入与创作选题导入');
  assert.match(hotspots,/共 \$\{total\} 条采集热点/);
  assert.match(html,/id="batch-result-count"/);
});

test('雷达只在路由 hash 变化时同步状态，首次进入点击分类/翻页不会被自动刷新重置',()=>{
  const radar=fs.readFileSync(new URL('../public/src/views/radar.js',import.meta.url),'utf8');
  assert.match(radar,/legacy=false,appliedHash=null/);
  assert.match(radar,/function hashMode\(force=false\)\{/);
  assert.match(radar,/if\(!force&&location\.hash===appliedHash\)return;\s*appliedHash=location\.hash;/,'同一 hash 的内部筛选渲染不再重置分类和分页');
  assert.match(radar,/export default async function renderRadar\(externalRoute\)\{/);
  assert.match(radar,/hashMode\(Boolean\(externalRoute\)\)/,'路由进入时强制同步，内部渲染只按 hash 变化同步');
  assert.match(radar,/if\(d\.category!==undefined\)\{category=d\.category;dimensionFilter=\{dimension:"",value:""\};page=0;\}/);
});

test('事件概览基于已确认事实展示结构化事件速读与证据边界提示',()=>{
  const radar=fs.readFileSync(new URL('../public/src/views/radar.js',import.meta.url),'utf8');
  const radarCss=fs.readFileSync(new URL('../public/assets/styles/radar.css',import.meta.url),'utf8');
  for (const needle of [
    'function overviewFacts(card){',
    'const facts=(card?.confirmed_facts||[]).map(item=>typeof item==="string"?item:item?.fact||item?.statement||"")',
    '只陈述事件卡中已有证据支持的内容；完整时间线与证据边界见下方「时间线与边界」。',
    'class="radar-fact-brief" aria-label="已确认事实"',
    '<h5>已确认事实 <small>${facts.length} 条</small></h5>',
    'class="radar-fact-index" aria-hidden="true"',
    'class="radar-fact-text"',
    'class="radar-overview-background"><span class="radar-overview-label">事件背景</span>',
    '仍需核实 / 存在分歧（${unverified} 项未核实',
    'data-drawer-jump="facts">查看时间线与边界 →',
  ]) assert.ok(radar.includes(needle), `事件概览缺少：${needle}`);
  assert.match(radarCss,/#radar-event-drawer \.radar-fact-brief \{/);
  assert.match(radarCss,/#radar-event-drawer \.radar-fact-list li \{/);
  assert.match(radarCss,/#radar-event-drawer \.radar-overview-boundary \{/);
  const brief=radar.slice(radar.indexOf('function eventBrief'),radar.indexOf('function eventTagLine'));
  assert.doesNotMatch(brief,/confirmed_facts|已确认事实/,'已确认事实只在事件概览展示，「时间线与边界」不重复同一清单');
  assert.ok(brief.includes('时间线与证据边界'));
  assert.ok(radar.includes('["facts","时间线与边界"'));
  assert.ok(radar.includes('drawerSectionHead("TIMELINE & BOUNDARIES","时间线与边界")'));
  assert.ok(!radar.includes('eventCardTextList'),'旧的事实清单渲染器已移除，避免事实双份维护');
});
