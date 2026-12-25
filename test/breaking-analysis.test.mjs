import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import { mapBreakingArticleScore, normalizeScore, routeBreakingAnalysis } from '../server/features/articles/llm/breaking-analysis-pipeline.mjs';
import { renderBreakingCardActionHtml, renderBreakingFlowHtml } from '../public/src/core/breaking-flow-view.js';

function createStore(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'breaking-analysis-'));
  return {root,store:new Store(path.join(root,'test.db'))};
}

test('双评分由服务端按维度上限和扣分确定性计算',()=>{
  const score=normalizeScore({dimensions:{a:99,b:10},penalties:{risk:4,other:99}},{a:20,b:15},{risk:10,other:5});
  assert.deepEqual(score,{dimensions:{a:20,b:10},penalties:{risk:4,other:5},baseScore:30,penalty:9,finalScore:21});
});

test('突发文章 H/B/P/S/D 映射可复算并保持 F 为双评分结果',()=>{
  const mapped=mapBreakingArticleScore({finalScore:72,dimensions:{conflict:16,emotionalTension:12,timeliness:14,informationGain:12,audienceRelevance:17,sourceReliability:4,impact:8},penalties:{saturation:3}});
  const recalculated=Number((mapped.h*.6+mapped.b*.25+mapped.p*.15-mapped.s+mapped.d).toFixed(1));
  assert.equal(recalculated,72);assert.equal(mapped.f,72);assert.equal(mapped.s,3);assert.notEqual(mapped.d,0);
});

test('突发素材分别保存抓取状态和正文',()=>{
  const {root,store}=createStore();
  try{
    const batch=store.createBreakingBatch({date:'2026-07-23',title:'事件',urls:['https://example.com/a','https://example.com/b'],requestedTracks:['article']});
    const material=batch.hotspots[0].materials[1];
    store.saveHotspotMaterialResult(material.id,{status:'ok',title:'来源 B',content:'正文',content_chars:2,fetch_method:'test'});
    const saved=store.listHotspotMaterials(batch.hotspots[0].id)[1];
    assert.equal(saved.status,'ok');assert.equal(saved.title,'来源 B');assert.equal(saved.content,'正文');
  }finally{store.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('突发专题可以在分析后继续补充素材链接',()=>{
  const {root,store}=createStore();
  try{
    const batch=store.createBreakingBatch({date:'2026-07-23',title:'事件',urls:['https://example.com/a'],requestedTracks:['social_cards']});
    const materials=store.addBreakingMaterials(batch.id,['https://example.com/b','https://example.com/a']);
    assert.deepEqual(materials.map((item)=>item.url),['https://example.com/a','https://example.com/b']);
  }finally{store.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('确认分流后文章和事件图文使用各自评分',()=>{
  const {root,store}=createStore();
  try{
    const batch=store.createBreakingBatch({date:'2026-07-23',title:'事件',urls:['https://example.com/a'],requestedTracks:['article','social_cards']});
    store.saveBreakingAnalysis(batch.id,{
      eventSummary:'事件摘要',sourceAudit:{issues:[],neededMaterials:[]},
      article:{finalScore:82,baseScore:88,penalty:6,dimensions:{audienceRelevance:17,sourceReliability:4},angle:'文章角度',thesis:'文章命题',risks:[]},
      social:{finalScore:74,dimensions:{informationDensity:16,visualNarrative:15},penalties:{singleSource:5},recommendation:'recommend'},
    });
    const result=routeBreakingAnalysis({store,batchId:batch.id,tracks:['article','social_cards']});
    const tracks=store.listCandidateTracks(result.candidate.id);
    assert.equal(tracks.find((item)=>item.track==='article').score,82);
    assert.equal(tracks.find((item)=>item.track==='social_cards').score,74);
    assert.equal(store.getSocialScore(result.candidate.id).score.scoreProfile,'event');
    assert.equal(store.getCandidate(result.candidate.id).f_score,82);
    store.saveBreakingAnalysis(batch.id,{
      eventSummary:'事件摘要',sourceAudit:{issues:[],neededMaterials:[]},
      article:{finalScore:76,baseScore:80,penalty:4,dimensions:{conflict:15,emotionalTension:12,timeliness:13,informationGain:12,audienceRelevance:16,sourceReliability:4,impact:8},penalties:{saturation:2},angle:'新角度',thesis:'新命题',risks:[]},
      social:{finalScore:79,dimensions:{informationDensity:17},penalties:{singleSource:2},recommendation:'recommend'},
    });
    routeBreakingAnalysis({store,batchId:batch.id,tracks:['article','social_cards']});
    const refreshed=store.listCandidateTracks(result.candidate.id);
    assert.equal(refreshed.find((item)=>item.track==='article').score,76);
    assert.equal(refreshed.find((item)=>item.track==='social_cards').score,79);
    const summary=store.listCandidateSummaries(batch.id,'article')[0];
    const full=store.listCandidates(batch.id,'article')[0];
    for(const listed of [summary,full]){
      assert.equal(listed.breaking_score.model,'breaking-article-v1');
      assert.equal(listed.breaking_score.f,76);
      for(const field of ['h','b','p','s','d']){
        assert.equal(listed.breaking_score[field],listed[`${field}_score`],`突发拆解 ${field} 应来自已持久化评分子项`);
      }
    }
  }finally{store.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('突发批次页面提供分析和人工确认分流',()=>{
  const ui=fs.readFileSync(new URL('../public/src/views/batch-drawer.js',import.meta.url),'utf8');
  assert.match(ui,/事实核验与来源/);
  assert.ok(ui.includes('["failures", "facts", "materials", "context", "process", "logs", "artifacts"]'));
  assert.ok(ui.includes('class="breaking-pool-link"'));
  assert.ok(ui.includes('isCurated || isBreaking ? ""'));
  const styles=fs.readFileSync(new URL('../public/styles/production.css',import.meta.url),'utf8');
  assert.ok(styles.includes('.breaking-record > .drawer-head { position: static; }'));
  assert.match(ui,/breaking-analysis\/route/);
  assert.match(ui,/data-breaking-analyze/);
  assert.match(ui,/data-breaking-route/);
  assert.match(ui,/error\.status !== 404/, '尚未生成分析是正常首开状态，不应弹出加载失败提示');
});

test('突发记录总览沿用创作记录的选题结果卡，并展示入池候选与分流方向',()=>{
  const ui=fs.readFileSync(new URL('../public/src/views/batch-drawer.js',import.meta.url),'utf8');
  const styles=fs.readFileSync(new URL('../public/styles/production.css',import.meta.url),'utf8');
  assert.match(ui,/class="record-results-heading breaking-results-heading"><h3>选题结果<\/h3><p>三个方向独立评分，确认后进入对应工作台。/);
  assert.match(ui,/class="record-result-card breaking-result-card" data-breaking-direction="\$\{track\}"/);
  assert.match(ui,/class="breaking-score"/);
  assert.match(ui,/data-breaking-route-box hidden/);
  assert.match(ui,/data-breaking-route-title/);
  assert.match(ui,/data-breaking-summary-toggle/);
  assert.match(ui,/class="breaking-route-actions"/);
  for (const selector of ['.breaking-record .breaking-results-heading','.breaking-record .breaking-score','.breaking-record .breaking-fit','.breaking-record .breaking-candidate-titles','.breaking-record .breaking-card-route','.breaking-record .breaking-enter-button','.breaking-record .breaking-route-box[hidden]','.breaking-record .breaking-route-summary','.breaking-record .breaking-route-actions']) {
    assert.ok(styles.includes(selector), `缺少样式 ${selector}`);
  }
  const analysis={eventTitle:'工具专题',requestedTracks:[],article:{recommendedType:'快评',finalScore:50,recommendation:'hold'},social:{recommendedFormat:'拆解',finalScore:60,recommendation:'conditional'},micro:{angle:'贴文角度',finalScore:62,recommendation:'conditional',dimensions:{evidence:70}}};
  const inPool=renderBreakingCardActionHtml({track:'social_cards',rows:[{candidate_id:'C001',hotspot_title:'测试专题',output_mode:'wechat-tool-cards'}],analysis,canBreakingTool:true});
  assert.match(inPool,/已入池 · 1 个候选/);
  assert.match(inPool,/class="outline-button breaking-enter-button" data-go="overview\/social">进入图文池 →/);
  const article=renderBreakingCardActionHtml({track:'article',rows:[],analysis,canBreakingTool:true});
  assert.match(article,/name="breakingRoute" value="article"/);
  assert.match(article,/纳入文章分流/);
  assert.match(article,/建议暂缓 · 可手动确认/);
  const toolSocial=renderBreakingCardActionHtml({track:'social_cards',rows:[],analysis,canBreakingTool:true});
  assert.match(toolSocial,/value="tool_cards"/);
  assert.match(toolSocial,/value="social_cards"/);
  assert.match(toolSocial,/纳入图文分流/);
  const eventOnly=renderBreakingCardActionHtml({track:'social_cards',rows:[],analysis,canBreakingTool:false});
  assert.match(eventOnly,/value="social_cards"/);
  assert.doesNotMatch(eventOnly,/value="tool_cards"/);
  const microReview=renderBreakingCardActionHtml({track:'micro_post',rows:[],analysis:{...analysis,micro:{angle:'贴文角度',finalScore:62,recommendation:'hold',dimensions:{evidence:70}}},canBreakingTool:false});
  assert.match(microReview,/value="micro_post".*data-needs-review/);
  const microBlocked=renderBreakingCardActionHtml({track:'micro_post',rows:[],analysis:{...analysis,micro:{angle:'贴文角度',finalScore:null}},canBreakingTool:false});
  assert.match(microBlocked,/value="micro_post" disabled/);
  const preselected=renderBreakingCardActionHtml({track:'article',rows:[],analysis:{...analysis,requestedTracks:['article']},canBreakingTool:false});
  assert.match(preselected,/name="breakingRoute" value="article"/);
  assert.doesNotMatch(preselected,/已确认分流/, '建批预选不是分流确认，空池仍需保留勾选入口');
});

test('建批预选方向不等于已确认分流，空池仍可勾选并确认写入',()=>{
  const {root,store}=createStore();
  try{
    const batch=store.createBreakingBatch({date:'2026-12-25',title:'预选图文专题',urls:['https://example.com/a'],requestedTracks:['social_cards']});
    store.saveBreakingAnalysis(batch.id,{
      eventTitle:'预选图文专题',requestedTracks:['social_cards'],
      sourceAudit:{issues:[],neededMaterials:[]},
      article:{finalScore:32,baseScore:40,penalty:8,dimensions:{},angle:'文章角度',thesis:'文章命题',risks:[]},
      social:{finalScore:22,baseScore:30,penalty:8,dimensions:{informationDensity:14,visualNarrative:10},penalties:{},recommendation:'hold',recommendedPages:6,recommendedFormat:'事件拆解'},
      micro:{finalScore:58.9,recommendation:'hold',angle:'贴文角度',dimensions:{evidence:60},risks:[]},
    });
    const {analysis}=store.getBreakingAnalysis(batch.id);
    const empty={article:[],social_cards:[],micro_post:[]};
    const pendingCard=renderBreakingCardActionHtml({track:'social_cards',rows:[],analysis,canBreakingTool:false});
    assert.match(pendingCard,/name="breakingRoute" value="social_cards"/);
    assert.doesNotMatch(pendingCard,/已确认分流/);
    const pendingFlow=renderBreakingFlowHtml({analysis,candidates:empty});
    assert.match(pendingFlow,/<b>0<\/b> 条候选/);
    assert.match(pendingFlow,/尚未入池/);
    assert.doesNotMatch(pendingFlow,/已确认分流/);

    routeBreakingAnalysis({store,batchId:batch.id,tracks:['social_cards']});
    const rows=store.listCandidateSummaries(batch.id,'social_cards');
    assert.equal(rows.length,1);
    const pooledCard=renderBreakingCardActionHtml({track:'social_cards',rows,analysis,canBreakingTool:false});
    assert.match(pooledCard,/已入池 · 1 个候选/);
    assert.doesNotMatch(pooledCard,/name="breakingRoute"/);
    const pooledFlow=renderBreakingFlowHtml({analysis,candidates:{...empty,social_cards:rows}});
    assert.match(pooledFlow,/<b>1<\/b> 条候选/);
    assert.match(pooledFlow,/已确认分流/);
    assert.match(pooledFlow,/已入池 · 1 条候选/);
  }finally{store.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('突发记录展开区结构化展示事实核验、专题素材与导入说明',()=>{
  const ui=fs.readFileSync(new URL('../public/src/views/batch-drawer.js',import.meta.url),'utf8');
  const styles=fs.readFileSync(new URL('../public/styles/production.css',import.meta.url),'utf8');
  assert.ok(ui.includes('function breakingMaterialsHtml'));
  assert.ok(ui.includes('function breakingNoteHtml'));
  assert.match(ui,/breakingMaterialsHtml\(batch\.hotspots\)/);
  assert.match(ui,/breakingNoteHtml\(batch\.note\)/);
  assert.match(ui,/class="breaking-material-item"/);
  assert.match(ui,/class="breaking-material-copy"><strong>/);
  assert.match(ui,/class="breaking-add-material-body"/);
  assert.match(ui,/class="breaking-fact-summary"><b>事件摘要<\/b>/);
  assert.match(ui,/class="breaking-fact-grid"/);
  assert.match(ui,/class="breaking-fact-gaps"/);
  assert.match(ui,/来源风险与缺口/);
  assert.match(ui,/建议补充材料/);
  assert.match(ui,/class="breaking-note-event"/);
  assert.match(ui,/class="breaking-note-sources"/);
  assert.match(ui,/导入说明 <span>系统生成<\/span>/);
  for (const selector of ['.drawer-inner.breaking-record .breaking-fact-grid','.drawer-inner.breaking-record .breaking-fact-block','.drawer-inner.breaking-record .breaking-material-item','.drawer-inner.breaking-record .material-status','.drawer-inner.breaking-record .breaking-note-event','.drawer-inner.breaking-record .breaking-note-sources']) {
    assert.ok(styles.includes(selector), `缺少样式 ${selector}`);
  }
});

test('突发记录展示独立的研判过程与三方向研判流转，不套用常规五阶段',()=>{
  const ui=fs.readFileSync(new URL('../public/src/views/batch-drawer.js',import.meta.url),'utf8');
  const styles=fs.readFileSync(new URL('../public/styles/production.css',import.meta.url),'utf8');
  assert.match(ui,/import \{ renderBreakingCardActionHtml, renderBreakingFlowHtml \} from "\.\.\/core\/breaking-flow-view\.js"/);
  assert.match(ui,/const breakingProcessSection = isBreaking/);
  assert.match(ui,/BREAKING FLOW/);
  assert.match(ui,/突发专项研判独立于常规五阶段/);
  for (const key of ['collect','facts','score','route']) assert.ok(ui.includes(`data-pipeline-step="${key}"`), `缺少突发步骤 ${key}`);
  assert.match(ui,/data-breaking-flow/);
  assert.match(ui,/renderBreakingFlowHtml\(\{ analysis, candidates: rowsByTrack \}\)/);
  assert.ok(ui.includes('["failures", "facts", "materials", "context", "process", "logs", "artifacts"]'));
  for (const selector of ['.breaking-process-card','.breaking-process-steps','.breaking-flow-overview .research-flow-lane']) {
    assert.ok(styles.includes(selector), `缺少样式 ${selector}`);
  }
  const analysis={
    eventTitle:'测试专题', requestedTracks:['tool_cards'],
    article:{recommendedType:'技术快评', thesis:'文章判断', finalScore:50, baseScore:60, penalty:10, recommendation:'hold'},
    social:{recommendedFormat:'证据拆解', recommendedPages:6, reasons:['卡片理由'], finalScore:60, baseScore:76, penalty:16, recommendation:'conditional'},
    micro:{angle:'贴文角度', finalScore:77.8, recommendation:'recommend', dimensions:{evidence:62}},
  };
  const html=renderBreakingFlowHtml({ analysis, candidates:{ article:[], social_cards:[{id:1,candidate_id:'C001',hotspot_title:'测试专题',output_mode:'wechat-tool-cards'}], micro_post:[] } });
  assert.match(html,/aria-label="专题研判流转"/);
  assert.match(html,/1<\/b> 个专题/);
  assert.match(html,/1<\/b> 条候选/);
  assert.match(html,/3<\/b> 个方向已评分/);
  assert.match(html,/1<\/b> 条入池/);
  assert.match(html,/文章 · 独立评分/);
  assert.match(html,/图文 · 独立评分/);
  assert.match(html,/贴文 · 独立评分/);
  assert.match(html,/工具图文 → 图文池/);
  assert.match(html,/已入池 · 1 条候选/);
  assert.match(html,/class="research-flow-node is-selected research-flow-node-link" data-go="overview\/social"/);
  assert.match(html,/class="research-flow-node is-hold"/);
  assert.match(html,/class="research-flow-node is-conditional"/);
  assert.match(html,/class="research-flow-node is-good"/);
  assert.match(html,/未选择该方向/);
  assert.match(html,/尚未入池/);
  assert.match(html,/测试专题/);
  assert.doesNotMatch(html,/事实研究|主线提炼|统一选题推荐|未挂主线/);
  const unreadable=renderBreakingFlowHtml({ analysis, candidates:{ article:[], social_cards:[], micro_post:null } });
  assert.match(unreadable,/候选读取失败/);
  assert.equal(renderBreakingFlowHtml({ analysis:null }), '');
});

test('选题池为突发候选保留独立 H/B/P/S/D/F 展示，不误套常规 v4 字段',()=>{
  const topics=fs.readFileSync(new URL('../public/src/views/topics.js',import.meta.url),'utf8');
  const overview=fs.readFileSync(new URL('../public/src/views/topic-overview.js',import.meta.url),'utf8');
  assert.match(topics,/breaking_score/);
  assert.match(topics,/breaking-score-strip/);
  assert.match(topics,/突发双评分[\s\S]*H×60%[\s\S]*B×25%[\s\S]*P×15%[\s\S]*不套用常规 T\/J\/A\/C\/F 公式/);
  assert.doesNotMatch(overview,/class="score-guide"|评分怎么看？/, '评分说明块已移除，突发双评分的口径说明保留在候选卡内');
});

test('GitHub 项目可分流到工具图文，并写入仓库类型与工具故事板模式',()=>{
  const {root,store}=createStore();
  try{
    const batch=store.createBreakingBatch({date:'2026-07-23',title:'开源工具',urls:['https://github.com/acme/demo-tool'],requestedTracks:['article','tool_cards']});
    assert.deepEqual(batch.requested_tracks_list,['article','tool_cards']);
    store.saveBreakingAnalysis(batch.id,{eventSummary:'工具发布',sourceAudit:{issues:[],neededMaterials:[]},article:{finalScore:64,baseScore:70,penalty:6,dimensions:{audienceRelevance:14},penalties:{},angle:'工具角度',thesis:'工具命题',risks:[]},social:{finalScore:77,dimensions:{informationDensity:16,visualNarrative:14},penalties:{singleSource:3},recommendation:'recommend',recommendedPages:6}});
    const {candidate}=routeBreakingAnalysis({store,batchId:batch.id,tracks:['article','tool_cards']});
    const saved=store.getCandidate(candidate.id);
    assert.equal(saved.material_type,'repository');
    assert.equal(saved.content_class,'github_project');
    assert.equal(saved.content_route,'article');
    assert.equal(saved.article_eligible,1);
    const social=store.listCandidateTracks(candidate.id).find((item)=>item.track==='social_cards');
    assert.equal(social.output_mode,'wechat-tool-cards');
    assert.equal(social.score,77);
    assert.equal(store.getCardEditorial(candidate.id).output_mode,'wechat-tool-cards');
    assert.equal(store.getSocialScore(candidate.id).score.scoreProfile,'event');
    const socialSummary=store.listCandidateSummaries(batch.id,'social_cards')[0];
    assert.equal(socialSummary.output_mode,'wechat-tool-cards');
    assert.equal(socialSummary.social_score.score.finalScore,77);
  }finally{store.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('工具图文只适用于 GitHub 仓库且与事件图文互斥；只选工具图文时不残留文章轨道',()=>{
  const {root,store}=createStore();
  try{
    assert.throws(()=>store.createBreakingBatch({date:'2026-07-23',title:'新闻',urls:['https://example.com/news'],requestedTracks:['tool_cards']}),/工具图文仅适用于/);
    assert.throws(()=>store.createBreakingBatch({date:'2026-07-23',title:'仓库',urls:['https://github.com/acme/demo'],requestedTracks:['tool_cards','social_cards']}),/只能选择一个方向/);
    const batch=store.createBreakingBatch({date:'2026-07-23',title:'仓库',urls:['https://github.com/acme/demo'],requestedTracks:['tool_cards']});
    store.saveBreakingAnalysis(batch.id,{eventSummary:'工具发布',sourceAudit:{issues:[],neededMaterials:[]},article:{finalScore:58,baseScore:63,penalty:5,dimensions:{audienceRelevance:13},penalties:{},angle:'',thesis:'',risks:[]},social:{finalScore:72,dimensions:{informationDensity:15},penalties:{},recommendation:'recommend',recommendedPages:5}});
    assert.throws(()=>routeBreakingAnalysis({store,batchId:batch.id,tracks:['tool_cards','social_cards']}),/只能选择一个方向/);
    const {candidate}=routeBreakingAnalysis({store,batchId:batch.id,tracks:['tool_cards']});
    assert.deepEqual(store.listCandidateTracks(candidate.id).map((item)=>item.track),['social_cards']);
    assert.equal(candidate.content_route,'social_only');
    assert.equal(candidate.article_eligible,0);
  }finally{store.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('查看研判为突发候选读取事实基座，不再显示空阶段 0 / 空关联事件',()=>{
  const topics=fs.readFileSync(new URL('../public/src/views/topics.js',import.meta.url),'utf8');
  const editorial=fs.readFileSync(new URL('../public/src/views/editorial.js',import.meta.url),'utf8');
  const shared=fs.readFileSync(new URL('../public/src/core/breaking-research-view.js',import.meta.url),'utf8');
  const routes=fs.readFileSync(new URL('../server/platform/http/routes/candidate-routes.mjs',import.meta.url),'utf8');
  assert.match(routes,/candidate\.breaking_analysis\s*=\s*breakingContext\.analysis/);
  assert.match(shared,/function breakingResearchHtml/);
  assert.match(topics,/import \{ breakingResearchHtml \} from "\.\.\/core\/breaking-research-view\.js"/);
  assert.match(topics,/candidate\.breaking_analysis\s*\?/);
  assert.match(editorial,/renderEditorialResearch\(candidate\.research_context, adoptedResearchPoints, candidate\.breaking_analysis\)/);
  assert.match(shared,/已确认事实[\s\S]*尚未核实的主张[\s\S]*来源审计与待补材料/);
  assert.match(shared,/不运行常规创作记录的阶段 0 讨论研判/);
});

test('突发快评/图文方向只提供工具图文与社交图文，复选框不被弹窗通用输入样式拉宽',()=>{
  const ui=fs.readFileSync(new URL('../public/src/views/batch-drawer.js',import.meta.url),'utf8');
  const css=fs.readFileSync(new URL('../public/styles/topics-accessibility.css',import.meta.url),'utf8');
  const common=fs.readFileSync(new URL('../public/styles/production.css',import.meta.url),'utf8');
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.match(ui,/function syncBreakingDirections[\s\S]*?tool\.disabled\s*=\s*!github/);
  assert.match(html,/name="requestedTrack" value="tool_cards" disabled[\s\S]*name="requestedTrack" value="social_cards" checked/);
  assert.doesNotMatch(html,/name="requestedTrack" value="article"/);
  assert.match(html,/把选题「加入创作记录」，走常规创作记录联网深研/);
  assert.match(css,/\.breaking-track-choice label\s*\{[^}]*white-space:nowrap/);
  assert.match(css,/\.breaking-track-choice input\[type="checkbox"\]\s*\{[^}]*width:16px[^}]*min-height:16px/);
  assert.match(common,/\.breaking-track-choice input\[type="checkbox"\][^}]*width:16px/);
});

test('突发研判在请求前展开日志，阻止重复提交，刷新后保留日志，提交失败可重试', async () => {
  const ui=fs.readFileSync(new URL('../public/src/views/batch-drawer.js',import.meta.url),'utf8');
  const code=ui.slice(ui.indexOf('export async function startBreakingAnalysis'),ui.indexOf('export async function confirmBreakingRoute')).replace('export ','');
  const panel={open:false,scrollIntoView(){}};
  const button={textContent:'重新研判'}, model={value:'test'}, route={};
  const log={closest:()=>panel}, updatedPanel={}, updated={closest:()=>updatedPanel};
  const nodes={'[data-breaking-analyze]':button,'#batch-ai-provider':model,'#job-console':log,
    '#record-current-stage':{setAttribute(){}},'[data-breaking-route]':route,'input[name=breakingRoute]:checked:enabled':{}};
  const root={isConnected:true,querySelector:key=>key==='[data-breaking-analyze]:disabled'?button.disabled:nodes[key]};
  let calls=0, fail=false;
  const request=async url=>{
    calls++;
    if(fail)throw new Error('断开');
    return url.includes('/jobs/')?{status:'completed',logs:[{message:'评分记录'}]}:{id:'job'};
  };
  const start=Function('$','state','request','toast','formatTime','loadOverview',code+';return startBreakingAnalysis')(
    key=>key.endsWith('#job-console')?updated:root,{currentBatch:{id:'b'},activeBatchId:'b'},request,()=>{},()=>'',async()=>{});
  const pending=start();
  assert.ok(panel.open && button.disabled && route.disabled);
  assert.match(log.textContent,/正在提交/);
  await start();
  await pending;
  assert.equal(calls,2);
  assert.ok(updatedPanel.open);
  assert.match(updated.textContent,/评分记录.*\n突发研判完成/);
  fail=true;
  await assert.rejects(start(),/提交失败/);
  assert.match(log.textContent,/断开/);
  assert.ok(!button.disabled && !model.disabled && !route.disabled);
});
