import { SkillRegistry } from '../skills/registry.mjs';
import { getToolRegistry } from '../tools/index.mjs';
import { readToolPluginCatalog } from '../tools/package-manager.mjs';
import { readRemotePluginCatalog } from '../tools/remote-package-manager.mjs';
import { readCollectorPluginCatalog } from '../collectors/package-manager.mjs';
import { BUILTIN_COLLECTOR_MANIFESTS } from '../collectors/builtin-registry.mjs';
import { modelConnectionManifest, modelIdentifier, modelProviderModelManifest } from './model-provider-configuration.mjs';
import { MODEL_PROFILE_UI_FIELDS } from '../llm/stage-model-routing.mjs';

const object=(properties,required=[])=>({type:'object',additionalProperties:false,properties,required});
const string=(title,extra={})=>({type:'string',title,...extra});
const integer=(title,minimum,maximum,extra={})=>({type:'integer',title,minimum,maximum,...extra});

function systemResources(config){
  const connections=config.llm?.connections||{};
  const providers=Object.entries(config.llm?.providers||{}).filter(([,provider])=>provider.enabled!==false);
  const enumValues=['',...providers.map(([id])=>id)];
  const providerLabel=([id,provider])=>{
    const connection=connections[provider.connectionId||id];
    const vendor=connection?.label||provider.connectionId||id;
    const model=provider.model||id;
    return `${vendor} · ${model}`;
  };
  const enumNames=['继承任务默认模型',...providers.map((entry)=>providerLabel(entry))];
  const profileLabels={
    fast:'Fast 档模型', balanced:'Balanced 档模型', quality:'Quality 档模型',
    deterministic:'Deterministic 档（程序化，不调用模型）',
  };
  const routingProperties=Object.fromEntries(MODEL_PROFILE_UI_FIELDS.map(({field,profile})=>[
    field,
    string(profileLabels[profile]||profile, profile==='deterministic'
      ? {enum:['deterministic'],enumNames:['程序化，不调用模型'],default:'deterministic'}
      : {enum:enumValues,enumNames}),
  ]));
  routingProperties.socialVisionProvider = string('图文视觉审稿（含语义核对，发送整组缩略图和展示文案，内部修复后仅复审修改页）',{
    enum:['','inherit',...enumValues.slice(1)],enumNames:['关闭视觉审稿','继承图文生成模型',...enumNames.slice(1)],
  });
  return [
    {id:'workbench',name:'工作台系统参数',type:'system',kind:'system',manifest:{id:'workbench',name:'工作台系统参数',configuration:object({port:integer('监听端口',1,65535,{default:4317}),python:string('Python 可执行文件'),maxConcurrent:integer('AI 后台任务并发',1,20,{default:2}),minVisibleChars:integer('文章最少可见字符',100,20000,{default:1300}),maxVisibleChars:integer('文章最多可见字符',100,30000,{default:2000}),discussionResearchTopK:integer('讨论研判 Top-K 上限',5,15,{default:8,enum:[5,8,10,15],enumNames:['Top 5','Top 8','Top 10','Top 15']})})}},
    {id:'llm-stage-routing',name:'阶段模型路由',type:'system',kind:'system',manifest:{id:'llm-stage-routing',name:'阶段模型路由',description:'可单独指定图文审稿模型。为 Fast、Balanced、Quality 三档选择模型后，各流程节点会按内置质量档位自动路由。Deterministic 表示程序化执行，不调用模型。',configuration:object(routingProperties)}},
  ];
}

function modelResources(config){
  const connections=Object.entries(config.llm?.connections||{});
  const connectionResources=connections.map(([id,connection])=>({id,name:connection.label||id,type:'model-connection',kind:'model-connection',manifest:modelConnectionManifest(id,connection)}));
  const modelResources=Object.entries(config.llm?.providers||{}).map(([id,provider])=>{const modelKey=modelIdentifier(provider.connectionId||id,provider.model||id);return {id,name:modelKey,modelKey,type:'model-provider',kind:'model-provider',manifest:modelProviderModelManifest(id,provider,connections,config.llm.defaultProvider===id)};});
  return [...connectionResources,...modelResources];
}

export async function buildConfigurationCatalog({root,config}){
  const skills=new SkillRegistry({workspaceRoot:root}).list().filter((manifest)=>manifest.configuration).map((manifest)=>({id:manifest.id,name:manifest.name,type:'skill',kind:manifest.kind,manifest}));
  const registry=await getToolRegistry(),local=readToolPluginCatalog(root),remote=readRemotePluginCatalog(root);
  const toolManifests=new Map([...registry.listPlugins(),...Object.values(local.plugins).filter((item)=>item.status!=='uninstalled').map((item)=>item.manifest),...Object.values(remote.plugins).filter((item)=>item.status!=='uninstalled').map((item)=>item.manifest)].filter((manifest)=>manifest.configuration).map((manifest)=>[manifest.id,manifest]));
  const tools=[...toolManifests.values()].map((manifest)=>({id:manifest.id,name:manifest.name||manifest.id,type:'tool',kind:'tool',manifest}));
  const installedCollectors=Object.values(readCollectorPluginCatalog(root).plugins).filter((item)=>item.status!=='uninstalled'&&item.manifest.configuration).map((item)=>item.manifest);const collectorManifests=new Map([...BUILTIN_COLLECTOR_MANIFESTS,...installedCollectors].filter((manifest)=>manifest.configuration).map((manifest)=>[manifest.id,manifest]));const collectors=[...collectorManifests.values()].map((manifest)=>({id:manifest.id,name:manifest.name,type:'collector',kind:manifest.type||manifest.kind,manifest}));
  return [...systemResources(config),...modelResources(config),...skills,...tools,...collectors].sort((a,b)=>a.type.localeCompare(b.type)||a.name.localeCompare(b.name));
}

export function findConfigurationResource(items,type,id){return items.find((item)=>item.type===type&&item.id===id)||null;}
