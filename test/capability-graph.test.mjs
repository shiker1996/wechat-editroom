import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { analyzeImplementationImpact, buildCapabilityGraph } from '../server/platform/tools/capability-graph.mjs';

const root=path.resolve(import.meta.dirname,'..');
const tool=(id,capabilities,priority=0)=>({id,name:id,version:'1.0.0',capabilities,riskLevel:'read-only',enabled:true,priority});

test('统一依赖图聚合技能、编码功能、普通工具和采集来源',()=>{
  const graph=buildCapabilityGraph({root,tools:[tool('search-a',['cap_content_web_search'],10),tool('search-b',['cap_content_web_search'],0),tool('passage',['cap_content_passage_retrieve'])],collectors:[{id:'feed',name:'Feed',version:'1.0.0',capabilities:['cap_collect_direct'],enabled:true,available:true}],collectionSources:[{id:1,label:'示例 Feed',source_type:'direct',enabled:true}]});
  assert.ok(graph.consumers.some((item)=>item.type==='skill'));
  assert.ok(graph.consumers.some((item)=>item.id==='feature.article-passage-retrieval'));
  assert.equal(graph.capabilities.find((item)=>item.id==='cap_content_web_search').implementations.length,2);
  assert.equal(graph.capabilities.find((item)=>item.id==='cap_collect_direct').consumers[0].consumerType,'collection-source');
  assert.equal(graph.summary.implementations,4);
  assert.equal(graph.summary.unused,graph.capabilities.filter((item)=>item.status==='unused').length);
  assert.equal(graph.summary.ready+graph.summary.degraded+graph.summary.blocked+graph.summary.unused,graph.capabilities.length);
  assert.deepEqual(graph.aggregationOrder,['catalog','consumers','implementations','routes']);
  assert.equal(graph.capabilities.find((item)=>item.id==='cap_content_web_search').name,'网络搜索');
  assert.equal(graph.capabilities.find((item)=>item.id==='cap_collect_direct').category,'内容采集');
});

test('采集源按采集器 Manifest 绑定能力，github-ai 不产生未登记能力',()=>{
  const githubCollector={id:'github-discovery-collector',name:'GitHub 项目发现',version:'1.0.1',capabilities:['cap_collect_github'],collector:{sourceTypes:['github','github-ai']},enabled:true,available:true};
  const rsshubCollector={id:'rsshub-collector',name:'RSSHub 路由',version:'1.0.0',capabilities:['cap_collect_rsshub','cap_collect_twitter'],collector:{sourceTypes:['rsshub','twitter']},enabled:true,available:true};
  const graph=buildCapabilityGraph({root,tools:[],collectors:[githubCollector,rsshubCollector],collectionSources:[
    {id:4537,label:'GitHub AI 兴趣发现',source_type:'github-ai',plugin_id:'github-discovery-collector',enabled:true},
    {id:101,label:'RSSHub 普通路由',source_type:'rsshub',plugin_id:'rsshub-collector',enabled:true},
    {id:102,label:'X 列表路由',source_type:'twitter',plugin_id:'rsshub-collector',enabled:true},
  ]});
  assert.equal(graph.capabilities.some((item)=>item.id==='cap_collect_github_ai'),false);
  assert.equal(graph.summary.unregistered,0);
  const github=graph.capabilities.find((item)=>item.id==='cap_collect_github');
  assert.equal(github.registered,true);
  assert.equal(github.consumers.some((item)=>item.consumerId==='4537'),true);
  const githubState=graph.consumerStates.find((item)=>item.consumerId==='4537');
  assert.equal(githubState.capability,'cap_collect_github');
  assert.equal(githubState.available,true);
  assert.deepEqual(githubState.reasons,[]);
  assert.equal(graph.consumers.find((item)=>item.id==='101').dependencies[0].capability,'cap_collect_rsshub');
  assert.equal(graph.consumers.find((item)=>item.id==='102').dependencies[0].capability,'cap_collect_twitter');
});

test('目录能力即使暂无消费者和实现也保留，未知能力标记为扩展能力',()=>{
  const graph=buildCapabilityGraph({root,tools:[tool('extension',['cap_vendor_custom_lookup'])]});
  assert.equal(graph.capabilities.find((item)=>item.id==='cap_collect_reddit').registered,true);
  assert.equal(graph.capabilities.find((item)=>item.id==='cap_collect_reddit').status,'unused');
  const extension=graph.capabilities.find((item)=>item.id==='cap_vendor_custom_lookup');
  assert.equal(extension.registered,false);
  assert.equal(extension.category,'扩展能力');
  assert.equal(graph.summary.unregistered,1);
});

test('只读影响分析区分安全切换、降级和阻断',()=>{
  const graph=buildCapabilityGraph({root,tools:[tool('primary',['cap_content_passage_retrieve'],10),tool('backup',['cap_content_passage_retrieve'],0)]});
  const primary=analyzeImplementationImpact(graph,{type:'tool',id:'primary'});assert.equal(primary.canDisable,true);assert.equal(primary.degraded[0].remainingImplementations[0].id,'backup');
  const only=buildCapabilityGraph({root,tools:[tool('primary',['cap_content_passage_retrieve'],10)]});const blocked=analyzeImplementationImpact(only,{type:'tool',id:'primary'});assert.equal(blocked.canDisable,false);assert.equal(blocked.blocking[0].capability,'cap_content_passage_retrieve');
});

test('统一能力路由将首选实现置于候选链首位',()=>{
  const graph=buildCapabilityGraph({root,tools:[tool('primary',['cap_content_web_search'],10),tool('preferred',['cap_content_web_search'],0)],routes:{'cap_content_web_search':{preferredImplementationId:'preferred'}}});
  const capability=graph.capabilities.find((item)=>item.id==='cap_content_web_search');
  assert.equal(capability.preferredImplementationId,'preferred');
  assert.equal(capability.implementations[0].id,'preferred');
});
