import test from 'node:test';
import { selectTopicCandidates } from '../server/features/research/domain/topic-candidate-generation.mjs';
import { evidenceReviewForCard } from '../server/features/research/application/research-pipeline.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { brainstorm, clusterItems, deterministicTimeliness, generateEventCards, isFreshForBatch, isSocialCardCandidate, preselection, resolveScoring, selectDimensionPool, selectArticlePool, selectBriefPool, topicValueForEvent, focusedCategories, scoreCards, researchValueForCandidate, selectSocialCandidates, dimensionSelections, DIMENSION_POOL_ROLES, ensureBatchEventCards, markdownRanked, selectFinalArticleTopics, finalSelectionFailureMessage, reusableEvidenceSupplements } from '../server/features/research/application/research-pipeline.mjs';
import { classifyContentRoute, isPureProjectEvent } from '../server/features/research/domain/content-routing.mjs';
import { buildScoreDualRun } from '../scripts/migration/replay-topic-score.mjs';

function hotspot(id, title, eventKey, source='rsshub') {
  return { id, title, source, url:`https://example.com/${id}`, category:'🤖 AI/技术动态', market_scope:'国外', score:80,
    raw_json:JSON.stringify({aiTags:{eventKey,chinaRelevance:8,relevanceReason:'影响国内开发者',riskLevel:'低',keywords:['模型'],
      preScores:{conflict:14,audience:16,informationGain:12,emotion:10,timeliness:9,impact:8,sourceReliability:8},
      credibleScoop:0,saturationPenalty:2,duplicatePenalty:0,blackHorseSignals:['信息稀缺']}}) };
}

test('语义事件指纹合并同事件且报道数守恒', () => {
  const events=clusterItems([hotspot(1,'A报道','主体|发布|模型','reddit'),hotspot(2,'B报道','主体|发布|模型','rsshub'),hotspot(3,'另一事件','主体|裁员|团队')]);
  assert.equal(events.length,2);
  assert.equal(events.reduce((sum,event)=>sum+event.report_count,0),3);
  assert.equal(events.find((event)=>event.report_count===2).source_count,2);
});

test('event_id 由事件指纹派生，与输入顺序和无关条目增减无关', () => {
  const base=[hotspot(1,'A报道','主体|发布|模型','reddit'),hotspot(2,'B报道','主体|发布|模型','rsshub'),hotspot(3,'另一事件','主体|裁员|团队')];
  const idOf=(events,title)=>events.find((event)=>event.representative_title===title).event_id;
  const forward=clusterItems(base);
  const reversed=clusterItems([...base].reverse());
  assert.equal(idOf(forward,'A报道'),idOf(reversed,'A报道'));
  assert.equal(idOf(forward,'另一事件'),idOf(reversed,'另一事件'));
  // 插入无关事件（含无 eventKey 的单条）后，已有事件的 event_id 保持不变
  const untagged={id:99,title:'未打标',source:'rsshub',url:'https://example.com/99',category:'🤖 AI/技术动态',market_scope:'国外',score:10,raw_json:'{}'};
  const expanded=clusterItems([untagged,...base,hotspot(4,'新事件','主体|融资|公司')]);
  assert.equal(idOf(expanded,'A报道'),idOf(forward,'A报道'));
  assert.equal(idOf(expanded,'另一事件'),idOf(forward,'另一事件'));
});

test('研判使用真实发布时间过滤并确定性计算时效', () => {
  const old={published_at:'2026-07-01T12:07:00.000Z'};
  const recent={published_at:'2026-07-19T08:00:00.000Z'};
  assert.equal(isFreshForBatch(old,'2026-07-19',168),false);
  assert.equal(isFreshForBatch(recent,'2026-07-19',168),true);
  assert.equal(deterministicTimeliness(old.published_at,'2026-07-19'),0);
  assert.equal(deterministicTimeliness(recent.published_at,'2026-07-19'),10);
});

test('有效时间窗口优先按实际抓取时间（created_at）判定', () => {
  // 2026-07-12 10:00 (+08:00) 发布，批次日期 2026-07-19：按批次日 23:59 判定窗口起点为 07-12 23:59，应为旧闻；
  // 但抓取时间为 07-19 10:00 (+08:00)，窗口起点为 07-12 10:00，刚好在窗口内，应判为有效。
  const boundary={published_at:'2026-07-12T10:00:00+08:00',created_at:'2026-07-19T10:00:00+08:00'};
  assert.equal(isFreshForBatch(boundary,'2026-07-19',168),true);
  // 缺 created_at 时回退到批次日期 23:59:59 的旧行为
  const noCollected={published_at:'2026-07-12T10:00:00+08:00'};
  assert.equal(isFreshForBatch(noCollected,'2026-07-19',168),false);
  // 抓取时间之前超过 168 小时的仍为旧闻
  const stale={published_at:'2026-07-11T09:59:00+08:00',created_at:'2026-07-19T10:00:00+08:00'};
  assert.equal(isFreshForBatch(stale,'2026-07-19',168),false);
});

test('维度统一选题：核心8混排 + 黑马2 + 候补3，事件回填入池身份', () => {
  const clusters=clusterItems(Array.from({length:13},(_,i)=>hotspot(i+1,`事件${i+1}`,`主体${i+1}|动作|对象`)));
  const ranking=preselection(clusters);
  const pool=selectDimensionPool(clusters, ranking);
  assert.equal(pool.selected.length,10);
  assert.equal(pool.selected.filter((item)=>item.poolRole==='黑马2条').length,2);
  assert.equal(pool.backup.length,3);
  // 13 个单事件主体各成一个 who 候选，前 8 为核心，其余为黑马/候补/未入选
  assert.ok(pool.selected.every((item)=>item.dimension==='who'));
  const inPool=ranking.filter((item)=>item.poolRole!=='未入选');
  assert.equal(inPool.length,10);
  const eliminated=ranking.find((item)=>item.poolRole==='未入选');
  assert.ok(eliminated.eliminationReason.length>0);
});

test('研判复盘期间：完整候选进入选题池，暂不按 F 截断', () => {
  const source = fs.readFileSync(new URL('../server/features/research/application/research-pipeline.mjs', import.meta.url), 'utf8');
  assert.match(source, /const DRAFT_FLOOR = 0/);
  assert.match(source, /draftable = breaking[\s\S]*item\.scoreStatus === 'ready'[\s\S]*item\.f >= DRAFT_FLOOR/);
  assert.match(source, /saveAnalyzedCandidates\(batchId,draftable\.map/);
});

test('证据不足保留待补证原因，明确拒绝需要来源引用', () => {
  const card = { candidateId: 'C1', source: { title: '事件', event_ids: ['E1'] },
    materialFitReason: '核心事实待核实', packaging: { materialGaps: '核对原始公告' } };
  assert.equal(evidenceReviewForCard(card).status, 'needs_evidence');
  assert.equal(evidenceReviewForCard({ ...card, evidenceDecision: 'REJECTED' }).status, 'needs_evidence');
  const rejected = evidenceReviewForCard({ ...card, evidenceDecision: 'REJECTED', researchBasisRefs: { evidenceSourceIds: ['S1'] } });
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.missingEvidence, '核对原始公告');
  assert.deepEqual(rejected.event_ids, ['E1']);
});

test('补证缓存只复用已取得来源的结果，空结果会在重试时重新搜索', () => {
  const cached = { key: 'same', items: [
    { candidateId: 'C1', sources: [{ source_id: 's1' }] },
    { candidateId: 'C2', sources: [] },
    { candidateId: 'C3', warnings: ['插件需要先完成配置'] },
  ] };
  assert.deepEqual(reusableEvidenceSupplements(cached, 'same').map((item) => item.candidateId), ['C1']);
  assert.deepEqual(reusableEvidenceSupplements(cached, 'changed'), []);
  assert.deepEqual(reusableEvidenceSupplements(null, 'same'), []);
});

test('最终文章选池不再按标题锚点淘汰已通过评分的候选', () => {
  const candidates = [
    ['元旦火车票开售遇低温暴雪预警：买得到票是否走得成？', '元旦假期首日火车票今天开售'],
    ['个人养老金1.2万额度年底清零：是钱作废还是优惠过期？', '个人养老金1.2万额度将清零'],
    ['春游赏花攻略', '个人养老金1.2万额度将清零'],
    ['今天开售，如何买到演唱会门票？', '元旦假期首日火车票今天开售'],
  ].map(([title, hook], index) => ({
    candidateId: `C${index}`, scoreStatus: 'ready', f: 70,
    source: { title, event_ids: [`E${index}`], topic_candidate: {
      candidate_title: title, title_hook: hook, reader_entry_score: 16,
      target_reader: '相关读者', click_reason: '近期变化', reader_payoff: '明确影响',
    } },
  }));
  const selection = selectFinalArticleTopics(candidates);
  assert.deepEqual(selection.selected.map((card) => card.candidateId), ['C0', 'C1', 'C2', 'C3']);
  assert.ok(selection.all.every((card) => !card.selection_rejection_reasons.includes('reader_title_anchor_missing')));
  const legacy = selectTopicCandidates(candidates.map((card) => ({
    candidate_id: card.candidateId, event_ids: card.source.event_ids,
    topic_candidate: card.source.topic_candidate, title: card.source.title,
  })));
  assert.deepEqual(legacy.selected.map((card) => card.candidate_id), ['C0', 'C1', 'C2', 'C3']);
});

test('最终文章选池仍按读者入口评分与字段完整性淘汰', () => {
  const candidate = {
    candidateId: 'C-low', scoreStatus: 'ready', f: 70,
    source: { title: '候选标题', event_ids: ['E1'], articleEligible: true, topic_candidate: {
      candidate_title: '候选标题', title_hook: '完全不同的钩子', reader_entry_score: 11,
      target_reader: '相关读者', click_reason: '近期变化', reader_payoff: '明确影响',
    } },
  };
  const lowSelection = selectFinalArticleTopics([candidate], { backupLimit: 0 });
  assert.equal(lowSelection.selected.length, 0);
  assert.deepEqual(lowSelection.all[0].selection_rejection_reasons, ['reader_entry_below_threshold']);
  assert.equal(finalSelectionFailureMessage(lowSelection.all), '没有候选通过最终文章选池：读者入口评分低于门槛（1 条）');
  const incomplete = structuredClone(candidate);
  incomplete.candidateId = 'C-incomplete';
  incomplete.source.topic_candidate.reader_entry_score = 16;
  incomplete.source.topic_candidate.target_reader = '';
  const incompleteSelection = selectFinalArticleTopics([incomplete], { backupLimit: 0 });
  assert.deepEqual(incompleteSelection.all[0].selection_rejection_reasons, ['reader_entry_incomplete']);
  assert.equal(finalSelectionFailureMessage([{ scoreStatus: 'needs_source_data' }]), '没有候选通过最终文章选池：评分所需来源数据不足（1 条）');
});

test('手动锁定简报后，低分选题不再被成稿管线二次拦截', () => {
  const source = fs.readFileSync(new URL('../server/features/articles/application/article-pipeline.mjs', import.meta.url), 'utf8');
  assert.match(source, /brief_status!==['"]LOCKED['"]/);
  assert.doesNotMatch(source, /candidate\.f_score!=null&&candidate\.f_score<55/);
  assert.match(source, /手动确认的低分选题也应允许进入成稿链/);
});

test('文章选题池只从事件热榜前50事件中产生维度候选', () => {
  const clusters = clusterItems(Array.from({ length: 60 }, (_, i) => hotspot(i + 1, `事件${i + 1}`, `主体${i + 1}|动作|对象`)));
  const ranking = preselection(clusters).map((item, index) => ({ ...item, eventHeatRank: index + 1, eventHeatState: 'new_event' }));
  const pool = selectDimensionPool(clusters, ranking, { coreLimit: 8, blackLimit: 0, backupLimit: 0 });
  const hotlistIds = new Set(ranking.slice(0, 50).map((item) => item.eventId));
  assert.ok(pool.selected.every((group) => group.events.every((event) => hotlistIds.has(event.event_id))));
  assert.equal(pool.selected.length, 8);
});

test('新选题价值评分把开发者直接利益事件保留为单事件候选', () => {
  const clusters = clusterItems([
    hotspot(1, 'DeepSeek API 计费调整：周末统一低谷价', 'deepseek|计费|api'),
    ...Array.from({ length: 5 }, (_, index) => hotspot(index + 2, `普通事件${index + 1}`, `主体${index + 1}|发布|模型`)),
  ]);
  const ranking = preselection(clusters).map((item, index) => ({ ...item,
    eventHeatRank: item.title.includes('DeepSeek') ? 2 : index + 10,
    eventHeatScore: item.title.includes('DeepSeek') ? 73 : 80,
    eventHeatState: 'new_event',
  }));
  const pool = selectArticlePool(clusters, ranking, { coreLimit: 3, blackLimit: 0, backupLimit: 0,
    accountContext: { contentPillars: ['AI 行业热点：开发者影响'], scoring: { accountFitBonus: 6 } } });
  const deepseek = pool.selected.find((group) => group.title.includes('DeepSeek'));
  assert.ok(deepseek);
  assert.equal(deepseek.dimension, 'event');
  assert.equal(deepseek.developerImpact, true);
  assert.ok(deepseek.topicValue >= 70);
  assert.ok(topicValueForEvent(clusters.find((event) => event.representative_title.includes('DeepSeek')), ranking.find((item) => item.title.includes('DeepSeek'))).reader >= 16);
});

test('阶段2事件池按 T 排序，账号契合不再叠加到事件分', () => {
  const clusters = clusterItems([
    hotspot(1, '匹配事件', '主体1|发布|模型'),
    hotspot(2, '非匹配事件', '主体2|发布|模型'),
  ]);
  clusters[1].topic_category = '职场与组织变化';
  const ranking = preselection(clusters).map((item, index) => ({ ...item,
    eventHeatRank: index + 1, eventHeatScore: 80, eventValue: 80, eventHeatState: 'new_event',
  }));
  const pool = selectArticlePool(clusters, ranking, { coreLimit: 2, blackLimit: 0, backupLimit: 0,
    accountContext: { contentPillars: ['AI 行业热点：开发者影响'], scoring: { accountFitBonus: 6 } } });
  const matched = pool.articleCandidates.find((item) => item.title === '匹配事件');
  const unmatched = pool.articleCandidates.find((item) => item.title === '非匹配事件');
  assert.equal(matched.score, matched.topicValue);
  assert.equal(unmatched.score, unmatched.topicValue);
  assert.equal(matched.score, unmatched.score);
  assert.equal(matched.accountFit, 65);
  assert.equal(unmatched.accountFit, 85);
});

test('维度组从文章池拆到早报候选池', () => {
  const clusters = clusterItems([
    dimensionHotspot(1, { who:'openai', what:'发布gpt5', actionType:'发布', labels:{ who:'OpenAI' } }),
    dimensionHotspot(2, { who:'openai', what:'回应安全争议', actionType:'争议回应', labels:{ who:'OpenAI' } }),
    dimensionHotspot(3, { who:'google', what:'发布gemini', actionType:'发布', labels:{ who:'Google' } }),
  ]);
  const ranking = preselection(clusters).map((item, index) => ({ ...item, eventHeatRank: index + 1, eventHeatState: 'new_event' }));
  const articlePool = selectArticlePool(clusters, ranking, { coreLimit: 3, blackLimit: 0, backupLimit: 0 });
  const briefPool = selectBriefPool(clusters, ranking);
  assert.ok(articlePool.selected.every((group) => group.dimension === 'event' && group.events.length === 1));
  assert.ok(briefPool.some((group) => group.title === 'OpenAI近期动态' && group.events.length === 2));
});

test('账号契合：命中内容支柱类目的维度组获得加分', () => {
  const accountContext={contentPillars:['AI 行业热点：技术动态与战略观察']};
  const focused=focusedCategories(accountContext);
  assert.ok(focused.has('产品与技术动态') || focused.has('大厂与商业战略'));
  const clusters=clusterItems([
    hotspot(1,'AI 事件','openai|发布模型'),
    hotspot(2,'AI 事件二','anthropic|发布模型'),
  ]);
  const ranking=preselection(clusters);
  const pool=selectDimensionPool(clusters, ranking, { accountContext });
  const group=pool.groups.find((item)=>item.dimension==='who'&&item.key==='openai');
  assert.equal(group.accountFit,6);
});

test('T/J/A/C/F由服务端公式计算', () => {
  const source={candidateId:'C001',title:'事件',category:'产品与技术动态',poolRole:'核心8条',credibleScoop:0,riskLevel:'低'};
  const cards=[{candidateId:'C001',status:'PASS',source,bScores:{angleUniqueness:4,emotionSpread:4,titleHook:4,audienceRelevance:4,factSupport:4},
    hProfile:{historicalType:'bigtech',fiveSenseCount:4,fiveQuestionCount:3,recommendationFit:6,emotionTheme:4,searchFriendly:3}}];
  const result=scoreCards(cards,{items:[{candidateId:'C001',saturationPenalty:5,duplicatePenalty:2,audienceRelevance:4,reason:'测试'}]})[0];
  assert.equal(result.b,80); assert.equal(result.p,65); assert.equal(result.s,5); assert.equal(result.d,0);
  assert.equal(result.a,76);
  assert.equal(result.j,0); assert.equal(result.c,5);
  assert.equal(result.f,42.8);
});

test('阶段5 T 接入 F：同等文章化质量下事件价值更高者优先', () => {
  const base={candidateId:'C-T',status:'PASS',source:{title:'事件',category:'🤖 AI/技术动态',poolRole:'核心8条',accountFit:80,riskLevel:'低'},
    bScores:{angleUniqueness:4,emotionSpread:4,titleHook:4,audienceRelevance:4,factSupport:4},hProfile:{historicalType:'bigtech',fiveSenseCount:4,fiveQuestionCount:3,recommendationFit:6,emotionTheme:4,searchFriendly:3}};
  const scored=scoreCards([{...base,candidateId:'C-HIGH',source:{...base.source,eventValue:90}},{...base,candidateId:'C-LOW',source:{...base.source,eventValue:40}}],{items:[]});
  assert.equal(scored[0].candidateId,'C-HIGH');
  assert.equal(scored[0].a,scored[1].a);
  assert.equal(Number((scored[0].f-scored[1].f).toFixed(1)),11.1);
});

test('研判价值 J 只统计候选实际绑定的模型信号和事件关系', () => {
  const source={title:'事件',category:'🤖 AI/技术动态',accountFit:80,research_context:{
    internal_signals:[{event_id:'E1',anomalies:[{signal_id:'E1:anomaly:1',kind:'anomaly',statement:'预期与结果不一致',confidence:'high',evidence_levels:['full_text']}],conflicts:[{signal_id:'E1:interest_conflict:1',kind:'interest_conflict',statement:'用户与开发者利益不同',confidence:'medium',evidence_levels:['full_text']}]}],
    relations:[{relation_id:'R1',relation_kind:'response',confidence:'high',evidence_levels:['full_text'],event_ids:['E1','E2']}],
  },topic_candidate:{internal_signal_refs:['E1:anomaly:1'],relation_ids:['R1']}};
  const result=researchValueForCandidate({source});
  assert.equal(result.signalCount,1);
  assert.equal(result.relationCount,1);
  assert.equal(result.internal,14);
  assert.equal(result.interEvent,22);
  assert.equal(result.score,36);
});

test('阶段6 离线回放脚本：记录高低 T/A、入池和排名差异但不改生产排序', () => {
  const scored=[
    {candidateId:'C-HIGH-T',finalRank:1,source:{title:'高热度低文章化'},eventValue:90,a:40,s:0,d:0,f:55,readerStake:'具体后果'},
    {candidateId:'C-HIGH-A',finalRank:2,source:{title:'低热度高文章化'},eventValue:40,a:80,s:0,d:0,f:68,readerStake:'具体后果'},
    {candidateId:'C-REPEAT',finalRank:3,source:{title:'重复事件'},eventValue:60,a:70,s:0,d:12,f:55,readerStake:''},
  ];
  const report=buildScoreDualRun(scored);
  assert.equal(report.summary.candidateCount,3);
  assert.equal(report.summary.highTLowACount,1);
  assert.equal(report.summary.lowTHighACount,1);
  assert.equal(report.summary.repeatPenaltyCount,1);
  assert.equal(report.summary.readerStakeMissingCount,1);
  assert.equal(report.items.find((item)=>item.candidateId==='C-HIGH-T').legacyF,40);
  assert.equal(report.items.find((item)=>item.candidateId==='C-HIGH-T').currentDraftable,true);
});

test('阶段4 readerStakeScore 只进入 B 的受众项一次', () => {
  const source={candidateId:'C-STAKE',title:'接口变化',category:'🤖 AI/技术动态',accountFit:80,poolRole:'核心8条',riskLevel:'低'};
  const result=scoreCards([{candidateId:'C-STAKE',status:'PASS',source,
    packaging:{readerStake:'开发者需要迁移接口，否则部署会中断',readerStakeScore:5,readerTarget:'使用旧接口的开发者',readerAction:'在截止日前完成迁移',readerConsequence:'避免部署中断',readerStakeEvidence:'官方迁移公告'},
    bScores:{angleUniqueness:4,emotionSpread:4,titleHook:4,readerStakeScore:1,audienceRelevance:1,factSupport:4},
    hProfile:{historicalType:'bigtech'}}],{items:[]})[0];
  assert.equal(result.readerStakeScore,5);
  assert.equal(result.audienceRelevance,5);
  assert.equal(result.b,84);
  assert.equal(result.readerTarget,'使用旧接口的开发者');
  assert.equal(result.readerAction,'在截止日前完成迁移');
  assert.equal(result.readerConsequence,'避免部署中断');
  assert.equal(result.readerStakeEvidence,'官方迁移公告');
});


test('v3 uses raw audience for B and capped audience only for eligibility', () => {
  const source={title:'平台变化',category:'产品与技术动态',accountFit:80,eventValue:80,chinaRelevance:6,riskLevel:'低'};
  const result=scoreCards([{candidateId:'C-RAW',status:'PASS',source,
    packaging:{readerStake:'影响技术选择',readerStakeScore:5},
    bScores:{angleUniqueness:4,emotionSpread:3,titleHook:4,readerStakeScore:5,factSupport:4,relatability:1},
    hProfile:{historicalType:'bigtech'}}],{items:[]})[0];
  assert.equal(result.audienceRawScore,5);
  assert.equal(result.readerStakeScoreCapped,2);
  assert.equal(result.readerStakeScore,2);
  assert.equal(result.b,70);
  assert.equal(result.dom,50);
  assert.equal(Object.hasOwn(result,'formulaVersion'),false);
  assert.deepEqual(result.scoreWeightWarnings,[]);
});

test('unconfigured account-fit category uses the conservative P fallback and records a warning', () => {
  const result=scoreCards([{candidateId:'C-P-FALLBACK',status:'PASS',source:{title:'未知分类事件',category:'未配置分类',eventValue:60},
    bScores:{angleUniqueness:3,emotionSpread:3,titleHook:3,factSupport:3},hProfile:{historicalType:'bigtech'}}],{items:[]})[0];
  assert.equal(result.p,25);
  assert.ok(result.scoreWeightWarnings.some((warning)=>warning.includes('未配置 accountFit')));
});

test('阶段4 结构化读者分不能绕过通知池文字门槛', () => {
  const source={candidateId:'C-STAKE-GATE',title:'平台变化',category:'🤖 AI/技术动态',accountFit:80,poolRole:'核心8条',riskLevel:'低'};
  const result=scoreCards([{candidateId:'C-STAKE-GATE',status:'PASS',source,
    packaging:{distributionLane:'通知池',readerStake:'影响技术选择',readerStakeScore:5,readerTarget:'开发者',readerAction:'关注变化',readerConsequence:'影响技术选择',readerStakeEvidence:'报道摘要',notificationFit:5},
    bScores:{angleUniqueness:4,emotionSpread:4,titleHook:4,readerStakeScore:5,factSupport:5},hProfile:{historicalType:'bigtech'}}],{items:[]})[0];
  assert.equal(result.readerStakeScore,2);
  assert.equal(result.notificationEligible,false);
  assert.equal(result.distributionLane,'实验池');
});

test('阶段3最终 P 直接读取账号契合，不再读取旧 pBase', () => {
  const source={candidateId:'C-FIT',title:'事件',category:'🤖 AI/技术动态',accountFit:63,poolRole:'核心8条',credibleScoop:12,riskLevel:'低'};
  const result=scoreCards([{candidateId:'C-FIT',status:'PASS',source,
    bScores:{angleUniqueness:3,emotionSpread:3,titleHook:3,audienceRelevance:3,factSupport:3},
    hProfile:{historicalType:'bigtech'}}],{items:[]})[0];
  assert.equal(result.p,63);
});

test('旧工具加分配置不再影响维度池，内容分类负责路线', () => {
  const clusters=clusterItems([dimensionHotspot(1,{who:'tool',what:'开源开发工具',actionType:'开源',object:'开发工具',labels:{who:'Tool'}})]);
  const ranking=preselection(clusters);
  const pool=selectDimensionPool(clusters,ranking,{accountContext:{contentPillars:[],scoring:{toolEngineeringBonus:12}}});
  assert.equal(pool.groups[0].accountFit,0);
  assert.equal('toolEngineeringBonus' in pool.groups[0],false);
  assert.equal('toolEngineeringBonus' in resolveScoring({scoring:{toolEngineeringBonus:14}}),false);
});

test('维度池不再按配置强制保留工具工程席位', () => {
  const generic=Array.from({length:6},(_,index)=>dimensionHotspot(index+1,{who:`主体${index}`,what:'行业动态',actionType:'争议回应'}));
  const tools=[
    dimensionHotspot(20,{who:'tool-a',what:'开源开发工具',actionType:'开源',object:'开发工具'}),
    dimensionHotspot(21,{who:'tool-b',what:'发布代码助手',actionType:'发布',object:'代码助手'}),
  ];
  const clusters=clusterItems([...generic,...tools]);
  const ranking=preselection(clusters).map((item)=>({...item,finalPreScore:item.hotspotId>=20?35:90}));
  const pool=selectDimensionPool(clusters,ranking,{coreLimit:4,blackLimit:0,backupLimit:0,accountContext:{contentPillars:[],scoring:{toolEngineeringBonus:5,minimumToolCandidates:2}}});
  assert.equal(pool.selected.filter((group)=>group.toolEngineering).length,0);
});

test('选题评分贯通分发池与读者利益并拦截伪通知', () => {
  const source={candidateId:'C001',title:'平台规则变化',category:'💼 职场生态',poolRole:'核心8条',credibleScoop:0,riskLevel:'低'};
  const base={candidateId:'C001',status:'PASS',source,bScores:{angleUniqueness:4,emotionSpread:4,titleHook:4,audienceRelevance:4,factSupport:4},
    hProfile:{historicalType:'worker_social',fiveSenseCount:3,fiveQuestionCount:3,recommendationFit:5,emotionTheme:5,searchFriendly:2}};
  const downgraded=scoreCards([{...base,packaging:{distributionLane:'通知池',readerStake:'影响开发者岗位选择',notificationFit:5}}],{items:[]})[0];
  assert.equal(downgraded.distributionLane,'实验池');
  assert.equal(downgraded.readerStake,'影响开发者岗位选择');
  assert.equal(downgraded.notificationEligible,false);
  const qualified=scoreCards([{...base,packaging:{distributionLane:'通知池',readerStake:'平台开发者必须在8月前迁移接口，否则发布流程会中断并增加维护成本',notificationFit:4}}],{items:[]})[0];
  assert.equal(qualified.distributionLane,'通知池');
  const report=markdownRanked([qualified],{items:[],metaNarratives:[],combination:{}});
  assert.match(report,/\| 通知池 \|/);
  assert.match(report,/读者利益：平台开发者必须在8月前迁移接口/);
});

test('通知池按最终分最多保留两条，非法推荐技能回退到可路由枚举', () => {
  const cards=[1,2,3].map((id)=>({candidateId:`C00${id}`,status:'PASS',source:{title:`平台变更${id}`,category:'🤖 AI/技术动态',poolRole:'核心8条',credibleScoop:0,riskLevel:'低'},
    angle:'接口迁移',thesis:'平台变更要求迁移',recommendedArticleType:'tool-review',
    packaging:{distributionLane:'通知池',readerStake:`使用旧接口的开发者必须在8月前迁移，否则发布流程会中断并增加维护成本${id}`,notificationFit:5},
    bScores:{angleUniqueness:4,emotionSpread:4,titleHook:4,audienceRelevance:4,factSupport:5},
    hProfile:{historicalType:'bigtech',fiveSenseCount:4,fiveQuestionCount:3,recommendationFit:6,emotionTheme:4,searchFriendly:3}}));
  const scored=scoreCards(cards,{items:[]});
  assert.deepEqual(scored.map((item)=>item.distributionLane),['通知池','通知池','实验池']);
  assert.ok(scored[2].notificationBlockers.includes('batch-notification-quota'));
  assert.ok(scored.every((item)=>item.articleType==='wechat-mp-tech-hotspot'&&!Object.hasOwn(item,'recommendedSkill')));
});

test('图文推荐基于 GitHub 来源识别工具类候选', () => {
  const safe = { status:'PASS', writeReadiness:'READY_PUBLIC_ANALYSIS', source:{ riskLevel:'低' } };
  assert.equal(isSocialCardCandidate({ ...safe, articles:[{url:'https://github.com/acme/tool'}] }), true);
  assert.equal(isSocialCardCandidate({ ...safe, articles:[{url:'https://example.com/news'}] }), false);
  assert.equal(isSocialCardCandidate({ ...safe, format:'文章', hProfile:{ historicalType:'bigtech' }, materialType:'行业新闻' }), false);
  assert.equal(isSocialCardCandidate({ ...safe, format:'贴图', source:{ riskLevel:'高' } }), false);
});

test('纯项目按 GitHub 来源进入图文路线', () => {
  const repository = { articles:[{url:'https://github.com/acme/tool'}] };
  assert.equal(classifyContentRoute(repository).contentRoute, 'social_only');
  assert.equal(classifyContentRoute(repository).articleEligible, false);
  assert.equal(classifyContentRoute({ articles:[{url:'https://example.com/news'}] }).contentRoute, 'article');
  assert.equal(isPureProjectEvent(repository), true);
});

test('内容路由根据报道来源区分项目和新闻', () => {
  const news = classifyContentRoute({ contentClass: 'news_event', format: '贴图', articles:[{url:'https://example.com/news'}] });
  assert.equal(news.contentRoute, 'article');
  assert.equal(news.pureProject, false);
  const project = classifyContentRoute({ contentClass: 'github_project', format: '文章', articles:[{url:'https://github.com/acme/tool'}] });
  assert.equal(project.contentRoute, 'social_only');
  assert.equal(project.articleEligible, false);
});

test('缺少事件价值时不再把综合选题静默算成 0 分', () => {
  const base={candidateId:'COMPOSITE-1',status:'PASS',source:{title:'综合选题',category:'🏢 大厂战略',poolRole:'综合选题',riskLevel:'待评估',composite:true},
    bScores:{angleUniqueness:4,emotionSpread:4,titleHook:4,readerStakeScore:4,factSupport:4},hProfile:{historicalType:'bigtech'}};
  const missing=scoreCards([base],{items:[]})[0];
  assert.equal(missing.scoreStatus,'needs_source_data');
  assert.equal(missing.eventValue,null);
  assert.equal(missing.f,null);
  const ready=scoreCards([{...base,source:{...base.source,eventValue:55,scoreStatus:'ready'}}],{items:[]})[0];
  assert.equal(ready.scoreStatus,'ready');
  assert.ok(ready.f > 0);
});

test('纯项目不再被文章池的工具席位强行补入', () => {
  const project=hotspot(1,'开源项目发布','主体|发布|开源项目','github');
  project.url='https://github.com/example/project';
  const events=clusterItems([project]);
  events[0].contentClass='github_project';
  const ranking=preselection(events,'2026-07-23');
  const pool=selectArticlePool(events,ranking,{coreLimit:1,blackLimit:0,backupLimit:0,accountContext:{contentPillars:[],scoring:{minimumToolCandidates:2}}});
  assert.equal(pool.selected.length,0);
  assert.equal(pool.socialOnly.length,1);
  assert.equal(pool.socialOnly[0].contentRoute,'social_only');
});

test('图文预选从全量事件独立选择 GitHub 工具，不受文章前十限制', () => {
  const ranking = [
    { hotspotId:1,title:'普通行业新闻',riskLevel:'低',category:'📈 行业趋势',keywords:[],articles:[{hotspot_id:1,title:'普通行业新闻',url:'https://example.com/news'}],preScores:{informationGain:15},chinaRelevance:10,saturationPenalty:0,finalPreScore:95 },
    { hotspotId:2,title:'Useful open source workflow',contentClass:'github_project',riskLevel:'低',category:'🤖 AI/技术动态',keywords:['GitHub trending','开源工具'],articles:[{hotspot_id:2,title:'Useful open source workflow',url:'https://github.com/example/tool'}],repositoryMeta:{description:'AI workflow CLI for developers',language:'TypeScript',stars:1800,topics:['agent','cli'],createdAt:'2026-07-10',discoveryChannels:['search','mentioned']},preScores:{informationGain:8},chinaRelevance:4,saturationPenalty:2,finalPreScore:55 },
  ];
  const selected = selectSocialCandidates(ranking);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].hotspotId, 2);
  assert.ok(selected[0].socialScore >= 45);
  assert.equal(selected[0].socialScoreDetails.scoreStage,'discovery');
  assert.equal(selected[0].socialScoreDetails.finalScore,selected[0].socialScore);
});

test('探索脑暴输出截断时自动从双卡拆成单卡', async () => {
  const invalid=[]; let calls=0;
  const store={updateModelCall(id,fields){invalid.push({id,...fields});}};
  const gateway={config:{defaultProvider:'deepseek',providers:{deepseek:{maxOutputTokens:8192}}},async complete(input){
    calls+=1; const text=input.messages[1].content; const ids=[...text.matchAll(/"candidateId":"(C\d+)"/g)].map((m)=>m[1]);
    if(ids.length>1)return {callId:calls,content:'{"items":[',finishReason:'length'};
    const candidateId=ids[0]; return {callId:calls,finishReason:'stop',content:JSON.stringify({items:[{candidateId,status:'PASS',angle:'角度',thesis:'命题',hypotheses:[],packaging:{},bScores:{},hProfile:{}}]})};
  }};
  const selected=[1,2].map((id)=>({hotspotId:id,title:`热点${id}`,category:'🤖 AI/技术动态',poolRole:'核心8条'}));
  const cards=await brainstorm(gateway,store,selected,[{label:'降级',content:'无'}],'b1','deepseek',()=>{});
  assert.equal(calls,3); assert.equal(cards.length,2); assert.equal(invalid[0].status,'invalid_output');
});

test('探索脑暴兼容模型研判候选的 candidate_id，并统一回写 C 编号', async () => {
  const gateway = { config: { defaultProvider: 'mock', providers: { mock: { maxOutputTokens: 8000 } } }, async complete(input) {
    const candidates = JSON.parse(input.messages[1].content.split('【候选】\n')[1]);
    return { content: JSON.stringify({ items: [{ candidateId: candidates[0].candidate_id, status: 'PASS', angle: '模型给出的角度', thesis: '模型给出的命题', hypotheses: [], packaging: {}, bScores: {}, hProfile: {} }] }) };
  } };
  const cards = await brainstorm(gateway, { updateModelCall() {} }, [{ candidate_id: 'model:MR-T-001', title: '模型候选' }], [], 'b1', 'mock', () => {}, process.cwd());
  assert.equal(cards.length, 1);
  assert.equal(cards[0].candidateId, 'C001');
  assert.equal(cards[0].source.candidate_id, 'model:MR-T-001');
});

test('探索脑暴精确匹配本地 C 编号，不让前一条候选的旧别名抢走结果', async () => {
  const gateway = { config: { defaultProvider: 'mock', providers: { mock: { maxOutputTokens: 8000 } } }, async complete() {
    return { content: JSON.stringify({ items: [
      { candidateId: 'C001', status: 'PASS', angle: 'A 角度', thesis: 'A', hypotheses: [], packaging: {}, bScores: {}, hProfile: {} },
      { candidateId: 'C002', status: 'NO_ANGLE', angle: '', thesis: '', hypotheses: [], packaging: {}, bScores: {}, hProfile: {} },
    ] }) };
  } };
  // 补证重判时输入仍是上一轮编号（C002/C003），脑暴会把本地编号重排为 C001/C002。
  // 第一条的旧别名 C002 与第二条的本地编号相同，精确匹配必须优先。
  const selected = [
    { candidateId: 'C002', candidate_id: 'model:MR-T-002', title: '猪肉候选' },
    { candidateId: 'C003', candidate_id: 'model:MR-T-003', title: '娃哈哈候选' },
  ];
  const cards = await brainstorm(gateway, { updateModelCall() {} }, selected, [], 'b1', 'mock', () => {}, process.cwd());
  assert.equal(cards.length, 2);
  assert.equal(cards[0].source.title, '猪肉候选');
  assert.equal(cards[1].source.title, '娃哈哈候选');
  assert.equal(cards[0].candidateId, 'C001');
  assert.equal(cards[1].candidateId, 'C002');
});

test('探索脑暴只发送候选关联研判依据，不回退到整批上下文', async () => {
  let prompt = '';
  const gateway = { config: { defaultProvider: 'mock', providers: { mock: { maxOutputTokens: 8000 } } }, async complete(input) {
    prompt = input.messages[1].content;
    const candidates = JSON.parse(prompt.split('【候选】\n')[1]);
    return { content: JSON.stringify({ items: [{ candidateId: candidates[0].candidateId, status: 'PASS', angle: '角度', thesis: '命题', hypotheses: [], packaging: {}, bScores: {}, hProfile: {} }] }) };
  } };
  const cards = await brainstorm(gateway, { updateModelCall() {} }, [{
    candidate_id: 'model:MR-T-001', title: '候选', event_ids: ['E1'],
    topic_candidate: { event_ids: ['E1'], material_ids: [], internal_signal_refs: [], relation_ids: [] },
    research_context: {
      internal_signals: [
        { event_id: 'E1', anomalies: [{ signal_id: 'S1', statement: '关联反常' }] },
        { event_id: 'E2', anomalies: [{ signal_id: 'S2', statement: '无关反常' }] },
      ],
      verified_research_materials: [
        { material_id: 'M1', anchor_event_ids: ['E1'], statement: '关联素材' },
        { material_id: 'M2', anchor_event_ids: ['E2'], statement: '无关素材' },
      ],
    },
  }], [], 'b1', 'mock', () => {}, process.cwd());
  assert.equal(cards.length, 1);
  assert.equal(prompt.includes('"research_context"'), false);
  assert.equal(prompt.includes('关联反常'), true);
  assert.equal(prompt.includes('无关反常'), false);
  assert.equal(prompt.includes('无关素材'), false);
});

test('事件卡生成：截断自动拆分，单事件失败不阻塞整批', async () => {
  const clusters = clusterItems([
    hotspot(11,'事件A','主体|发布|模型'), hotspot(12,'事件B','主体|裁员|团队'), hotspot(13,'事件C','主体|融资|公司'),
  ]);
  const invalid = []; let calls = 0;
  const store = { updateModelCall(id, fields) { invalid.push({ id, ...fields }); } };
  const gateway = { config:{ defaultProvider:'deepseek', providers:{ deepseek:{ maxOutputTokens:8192 } } }, async complete(input) {
    calls += 1;
    const text = input.messages[1].content.replace(/^【[^】]+】[^\n]*\n/, '');
    const events = JSON.parse(text);
    if (events.length > 1) return { callId:calls, content:'{"items":[', finishReason:'length', context:{}, usage:{} };
    const id = events[0].event_id;
    if (id === clusters[2].event_id) return { callId:calls, content:'not json', finishReason:'stop', context:{}, usage:{} };
    return { callId:calls, finishReason:'stop', context:{}, usage:{},
      content: JSON.stringify({ items:[{ event_id:id, conclusion:`结论${id}`, background:'背景', confirmed_facts:['事实一'], source_increment:[{source:'晚点',adds:'独家信息'}], disagreements:[], timeline:[{time:'周一',fact:'发生'}], unverified:['待核'], angles:['角度'] }] }) };
  }};
  const result = await generateEventCards({ gateway, store, clusters, batchId:'b1', provider:'deepseek' });
  assert.equal(result.cards.size, 2);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].event_id, clusters[2].event_id);
  assert.equal(clusters[0].card.conclusion, `结论${clusters[0].event_id}`);
  assert.equal(clusters[0].card.confirmed_facts[0], '事实一');
  assert.equal(clusters[2].card, undefined);
  assert.ok(invalid.some((entry) => entry.status === 'invalid_output'));
});

test('事件卡生成：模型返回合法 JSON 但漏项时自动极简重试', async () => {
  const clusters = clusterItems([hotspot(21,'事件漏项','主体|发布|产品')]);
  let calls = 0;
  const gateway = { config:{ defaultProvider:'deepseek', providers:{ deepseek:{ maxOutputTokens:8192 } } }, async complete(input) {
    calls += 1;
    const events = JSON.parse(input.messages[1].content.replace(/^【[^】]+】[^\n]*\n/, ''));
    if (calls === 1) return { callId:calls, finishReason:'stop', content:'{"items":[]' + '}', context:{}, usage:{} };
    return { callId:calls, finishReason:'stop', context:{}, usage:{}, content:JSON.stringify({items:[{
      event_id:events[0].event_id, conclusion:'补回的事件卡', confirmed_facts:[], source_increment:[], disagreements:[], timeline:[], unverified:[], angles:[],
    }]}) };
  }};
  const result = await generateEventCards({ gateway, store:{updateModelCall(){}}, clusters, batchId:'b1', provider:'deepseek' });
  assert.equal(calls, 2);
  assert.equal(result.cards.size, 1);
  assert.equal(result.failed.length, 0);
  assert.equal(clusters[0].card.conclusion, '补回的事件卡');
});

test('事件卡大批量生成使用持续补位工作池和服务商并发配置', async () => {
  const clusters = clusterItems(Array.from({ length: 8 }, (_, i) => hotspot(i + 1, `事件${i + 1}`, `主体${i + 1}|动作|对象`)));
  let active = 0; let maxActive = 0; let calls = 0;
  const store = { updateModelCall() {} };
  const gateway = { config:{ defaultProvider:'deepseek', providers:{ deepseek:{ maxOutputTokens:8192, eventCardChunkSize:2, eventCardConcurrency:3 } } }, async complete(input) {
    calls += 1; active += 1; maxActive = Math.max(maxActive, active);
    const events = JSON.parse(input.messages[1].content);
    await new Promise((resolve) => setTimeout(resolve, events[0].event_id === clusters[2].event_id ? 12 : 3));
    active -= 1;
    return { callId:calls, finishReason:'stop', context:{}, usage:{},
      content: JSON.stringify({ items: events.map((event) => ({ event_id:event.event_id, conclusion:`结论${event.event_id}`, confirmed_facts:[], source_increment:[], disagreements:[], timeline:[], unverified:[], angles:[] })) }) };
  }};
  const result = await generateEventCards({ gateway, store, clusters, batchId:'b1', provider:'deepseek' });
  assert.equal(calls, 4);
  assert.equal(maxActive, 3);
  assert.equal(result.cards.size, 8);
  assert.equal(result.failed.length, 0);
});

test('议题热度加成：多事件议题中的事件获得加成，孤立事件不加成', () => {
  function keyworded(id, keyword) {
    return { id, title:`报道${id}`, source:'rsshub', url:`https://example.com/${id}`, category:'🤖 AI/技术动态', market_scope:'国内', score:80,
      raw_json:JSON.stringify({ aiTags:{ eventKey:`主体${id}|动作|对象`, chinaRelevance:8, relevanceReason:'相关', riskLevel:'低', keywords:[keyword],
        preScores:{ conflict:10, audience:10, informationGain:10, emotion:5, timeliness:5, impact:5, sourceReliability:5 }, blackHorseSignals:[] } }) };
  }
  const clusters = clusterItems([keyworded(1,'大模型'), keyworded(2,'大模型'), keyworded(3,'大模型'), keyworded(4,'冷门词')]);
  const ranking = preselection(clusters, '2026-07-23');
  const hot = ranking.find((item) => item.title === '报道1');
  const solo = ranking.find((item) => item.title === '报道4');
  assert.equal(hot.topicHeatBonus, 4);
  assert.equal(solo.topicHeatBonus, 0);
  assert.ok(hot.finalPreScore > solo.finalPreScore);
});

function dimensionHotspot(id, parts) {
  const { labels, ...rest } = parts;
  return { id, title:`报道${id}`, source:'rsshub', url:`https://example.com/${id}`, category:'🤖 AI/技术动态', market_scope:'国内', score:80,
    raw_json:JSON.stringify({ aiTags:{ eventKey:`${rest.who}|${rest.what}`, eventParts:{ ...rest, labels:labels || {} }, chinaRelevance:8, relevanceReason:'相关', riskLevel:'低', keywords:[],
      preScores:{ conflict:10, audience:10, informationGain:10, emotion:5, timeliness:5, impact:5, sourceReliability:5 }, blackHorseSignals:[] } }) };
}

test('who 维度：多事件主体成组，minWhoEvents=1 时单事件主体也成候选', () => {
  const clusters = clusterItems([
    dimensionHotspot(1, { who:'openai', what:'发布gpt5', actionType:'发布', labels:{ who:'OpenAI' } }),
    dimensionHotspot(2, { who:'openai', what:'回应安全争议', actionType:'争议回应', labels:{ who:'OpenAI' } }),
    dimensionHotspot(3, { who:'google', what:'发布gemini', actionType:'发布', labels:{ who:'Google' } }),
  ]);
  const ranking = preselection(clusters, '2026-07-23');
  const groups = dimensionSelections(clusters, ranking);
  const whoGroups = groups.filter((group) => group.dimension === 'who');
  assert.equal(whoGroups.length, 1);
  assert.equal(whoGroups[0].key, 'openai');
  assert.equal(whoGroups[0].title, 'OpenAI近期动态');
  assert.equal(whoGroups[0].events.length, 2);
  assert.equal(DIMENSION_POOL_ROLES.who, '主体动态');
  const withSingles = dimensionSelections(clusters, ranking, { minWhoEvents: 1 });
  assert.equal(withSingles.filter((group) => group.dimension === 'who').length, 2);
});

test('跨维度组共享一半以上事件时只占一个 8+2 席位，维度分不再封顶 100', () => {
  const clusters=clusterItems([
    dimensionHotspot(1,{who:'openai',what:'发布agent',actionType:'发布',object:'agent',labels:{who:'OpenAI',object:'Agent'}}),
    dimensionHotspot(2,{who:'openai',what:'发布模型',actionType:'发布',object:'model',labels:{who:'OpenAI'}}),
    dimensionHotspot(3,{who:'google',what:'发布agent',actionType:'发布',object:'agent',labels:{who:'Google',object:'Agent'}}),
  ]);
  const ranking=preselection(clusters).map((item)=>({...item,finalPreScore:98}));
  const pool=selectDimensionPool(clusters,ranking,{coreLimit:8,blackLimit:0,backupLimit:0,accountContext:{contentPillars:['AI 行业热点：x'],scoring:{accountFitBonus:6}}});
  assert.ok(pool.groups.some((group)=>group.score>100));
  assert.ok(pool.groups.some((group)=>group.duplicateOf));
  const selectedIds=pool.selected.flatMap((group)=>group.events.map((event)=>event.event_id));
  assert.equal(new Set(selectedIds).size,selectedIds.length);
});

test('过宽的发布或开源动作组不生成维度候选，避免吞掉具体主体与对象题', () => {
  const clusters=clusterItems(Array.from({length:9},(_,index)=>dimensionHotspot(index+1,{
    who:`主体${index+1}`,what:`发布项目${index+1}`,actionType:'发布',object:`项目${index+1}`,
  })));
  const groups=dimensionSelections(clusters,preselection(clusters),{minWhoEvents:1,whoLimit:20,whatLimit:20});
  assert.equal(groups.some((group)=>group.key==='action:发布'),false);
  assert.equal(groups.filter((group)=>group.dimension==='who').length,9);
});

test('what 维度：object 组要求至少两个不同主体，actionType 同理', () => {
  const clusters = clusterItems([
    dimensionHotspot(1, { who:'openai', what:'发布agent框架', actionType:'发布', object:'agent框架', labels:{ who:'OpenAI', object:'Agent 框架' } }),
    dimensionHotspot(2, { who:'anthropic', what:'开源agent框架', actionType:'开源', object:'agent框架', labels:{ who:'Anthropic', object:'Agent 框架' } }),
    dimensionHotspot(3, { who:'google', what:'发布gemini', actionType:'发布', object:'gemini', labels:{ who:'Google', object:'Gemini' } }),
  ]);
  const ranking = preselection(clusters, '2026-07-23');
  const whatGroups = dimensionSelections(clusters, ranking).filter((group) => group.dimension === 'what');
  assert.deepEqual(whatGroups.map((group) => group.key).sort(), ['action:发布', 'object:agent框架']);
  const objectGroup = whatGroups.find((group) => group.key === 'object:agent框架');
  assert.equal(objectGroup.title, '近期“Agent 框架”汇总');
  assert.equal(objectGroup.events.length, 2);
});

test('where 维度：仅命名场合成组，缺 occasion 的旧数据自动跳过', () => {
  const clusters = clusterItems([
    dimensionHotspot(1, { who:'openai', what:'waic发布新模型', actionType:'发布', occasion:'waic', labels:{ occasion:'WAIC' } }),
    dimensionHotspot(2, { who:'google', what:'waic展示机器人', actionType:'发布', occasion:'waic', labels:{ occasion:'WAIC' } }),
    dimensionHotspot(3, { who:'meta', what:'发布llama', actionType:'发布' }),
  ]);
  const ranking = preselection(clusters, '2026-07-23');
  const whereGroups = dimensionSelections(clusters, ranking).filter((group) => group.dimension === 'where');
  assert.equal(whereGroups.length, 1);
  assert.equal(whereGroups[0].title, '“WAIC”场合盘点');
  assert.equal(whereGroups[0].events.length, 2);
});

test('事件卡复用：已生成的不重复调用模型，缺失时补生成，可强制重建', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'event-cards-'));
  const hotspots = [1, 2, 3].map((id) => hotspot(id, `事件${id}`, `主体${id}|动作|对象`));
  const batch = { id:'b1', batch_date:'2026-07-23', hotspots };
  const store = { getBatch: () => batch, updateModelCall() {}, upsertArtifact() {} };
  let calls = 0;
  const gateway = { config:{ defaultProvider:'deepseek', providers:{ deepseek:{ maxOutputTokens:8192 } } }, async complete(input) {
    calls += 1;
    const events = JSON.parse(input.messages[1].content);
    return { callId:calls, finishReason:'stop', context:{}, usage:{},
      content: JSON.stringify({ items: events.map((event) => ({ event_id:event.event_id, conclusion:`结论${event.event_id}`, confirmed_facts:[], source_increment:[], disagreements:[], timeline:[], unverified:[], angles:[] })) }) };
  }};
  const first = await ensureBatchEventCards({ gateway, store, batchId:'b1', provider:'deepseek', workspaceRoot:root });
  assert.equal(first.total, 3);
  assert.equal(first.generated, 3);
  assert.ok(first.clusters.every((event) => /^S/.test(event.event_id)));
  const stableClusters = JSON.parse(fs.readFileSync(path.join(root, 'topics', 'b1-orchestrated', 'sources', 'event-clusters.json'), 'utf8'));
  assert.ok(stableClusters.events.every((event) => /^S/.test(event.event_id)));
  assert.ok(fs.existsSync(first.path));
  const callsAfterFirst = calls;
  const second = await ensureBatchEventCards({ gateway, store, batchId:'b1', provider:'deepseek', workspaceRoot:root });
  assert.equal(second.generated, 0);
  assert.equal(second.cached, 3);
  assert.equal(calls, callsAfterFirst);
  const third = await ensureBatchEventCards({ gateway, store, batchId:'b1', provider:'deepseek', workspaceRoot:root, regenerate:true });
  assert.equal(third.generated, 3);
  assert.ok(calls > callsAfterFirst);
});

test('选题报告合并维度候选一节', () => {
  const source = { candidateId:'C001', title:'事件', category:'🤖 AI/技术动态', poolRole:'核心8条', credibleScoop:0, riskLevel:'低' };
  const scored = scoreCards([{ candidateId:'C001', status:'PASS', source,
    bScores:{ angleUniqueness:4, emotionSpread:4, titleHook:4, audienceRelevance:4, factSupport:4 },
    hProfile:{ historicalType:'bigtech', fiveSenseCount:4, fiveQuestionCount:3, recommendationFit:6, emotionTheme:4, searchFriendly:3 } }], { items: [] });
  const withDimensions = markdownRanked(scored, { items: [], metaNarratives: [], combination: {} }, [
    { dimension:'who', key:'kimi', title:'Kimi近期动态', score: 94, riskLevel:'中', events:[{},{},{}], leads:['Kimi 发布新模型', 'Kimi 融资传闻'] },
  ]);
  assert.match(withDimensions, /## 维度候选/);
  assert.match(withDimensions, /主体动态 \| Kimi近期动态 \| 94 \| 中 \| 3/);
  const without = markdownRanked(scored, { items: [], metaNarratives: [], combination: {} });
  assert.ok(!without.includes('维度候选'));
});

test('v4 正式评分使用固定公式权重并对未分类素材采用中性 M', () => {
  const source={candidateId:'C001',title:'事件',category:'产品与技术动态',poolRole:'核心8条',credibleScoop:0,riskLevel:'低'};
  const cards=[{candidateId:'C001',status:'PASS',source,bScores:{angleUniqueness:4,emotionSpread:4,titleHook:4,audienceRelevance:4,factSupport:4},
    hProfile:{historicalType:'bigtech',fiveSenseCount:4,fiveQuestionCount:3,recommendationFit:6,emotionTheme:4,searchFriendly:3}}];
  const synthesis={items:[{candidateId:'C001',saturationPenalty:5,duplicatePenalty:2,audienceRelevance:4,reason:'测试'}]};
  const defaults=scoreCards(cards,synthesis)[0];
  const expectedDefault=Number(((defaults.a*0.5+defaults.eventValue*0.2+defaults.j*0.1+50*0.1)/0.9-defaults.c).toFixed(1));
  assert.equal(defaults.f,expectedDefault);
  // H=78,B=80,P=65：A=76；DOM 缺失时 A/T/J/M 按 .90 归一化；账号权重不再覆盖 v4 正式公式
  const custom=resolveScoring({contentPillars:['AI 行业热点：开发者影响'],scoring:{weights:{h:0.5,b:0.3,p:0.2}}});
  const adjusted=scoreCards(cards,synthesis,custom)[0];
  assert.equal(adjusted.h,78); assert.equal(adjusted.b,80); assert.equal(adjusted.p,65); assert.equal(adjusted.s,5);
  const expectedAdjusted=Number(((adjusted.a*0.5+adjusted.eventValue*0.2+adjusted.j*0.1+50*0.1)/0.9-adjusted.c).toFixed(1));
  assert.equal(adjusted.f,expectedAdjusted);
  assert.equal(adjusted.materialFit,50);
});

test('legacy account context is visibly marked for v4 migration while recommended category P values apply', () => {
  const scoring=resolveScoring({ contentPillars:['AI 行业热点：开发者影响'], scoring:{
    weights:{h:0.6,b:0.25,p:0.15}, hBase:{bigtech:33}, eventValueWeight:0.3, researchValueWeight:0.25,
  } });
  assert.equal(scoring.weights.h,0.5);
  assert.equal(scoring.finalAccountFitByCategory['产品与技术动态'],65);
  assert.equal(scoring.accountFitByCategory['产品与技术动态'],65);
  assert.strictEqual(scoring.accountFitByCategory,scoring.finalAccountFitByCategory);
  assert.equal(scoring.legacyV2.hBase.bigtech,33);
  assert.equal(scoring.legacyV2.eventValueWeight,0.3);
  assert.equal(scoring.legacyV2.researchValueWeight,0.25);
  assert.ok(scoring.scoringWarnings.some((warning)=>warning.includes('尚未升级到 v4')));
  assert.ok(scoring.scoringWarnings.some((warning)=>warning.includes('缺少 accountFit 分类')));
});

test('custom editorial categories use account-fit configuration then account-profile fallback', () => {
  const profile={ editorialCategories:['自定义工程观察'], contentPillars:['开发者实践'] };
  const fallback=resolveScoring(profile);
  const configured=resolveScoring({ ...profile, scoring:{ formulaVersion:'v4', accountFit:{ '自定义工程观察':92 } } });
  assert.equal(fallback.finalAccountFitByCategory['自定义工程观察'],80);
  assert.equal(fallback.accountFitByCategory['自定义工程观察'],80);
  assert.equal(configured.finalAccountFitByCategory['自定义工程观察'],92);
});

test('scoring 覆盖分类偏好与账号契合加分，非法值回退默认', () => {
  const scoring=resolveScoring({scoring:{categoryPreference:{'产品与技术动态':-8},accountFitBonus:12,weights:{h:'abc'}}});
  assert.equal(scoring.categoryPreference['产品与技术动态'],-8);
  assert.equal(scoring.categoryPreference['大厂与商业战略'],0);
  assert.equal(scoring.accountFitBonus,12);
  assert.equal(scoring.weights.h,0.5);
  const events=clusterItems([hotspot(1,'A报道','主体|发布|模型')]);
  const ranking=preselection(events,'2026-07-23',scoring);
  assert.equal(ranking[0].categoryPreference,-8);
  const pool=selectDimensionPool(events,ranking,{accountContext:{contentPillars:['AI 行业热点：x'],scoring:{accountFitBonus:12}}});
  assert.equal(pool.groups.find((g)=>g.accountFit>0).accountFit,12);
  assert.equal(resolveScoring({scoring:{eventValueWeight:0.2}}).eventValueWeight,0.2);
  assert.equal(resolveScoring({scoring:{eventValueWeight:0.8}}).eventValueWeight,0.2);
});

test('选题报告展示正式 v4 公式与 M 分项', () => {
  const source={candidateId:'C001',title:'事件',category:'🤖 AI/技术动态',poolRole:'核心8条',credibleScoop:0,riskLevel:'低'};
  const scored=scoreCards([{candidateId:'C001',status:'PASS',source,bScores:{angleUniqueness:4,emotionSpread:4,titleHook:4,audienceRelevance:4,factSupport:4},
    hProfile:{historicalType:'bigtech',fiveSenseCount:4,fiveQuestionCount:3,recommendationFit:6,emotionTheme:4,searchFriendly:3}}],{items:[]});
  const custom=resolveScoring({scoring:{weights:{h:0.5,b:0.3,p:0.2}}});
  assert.match(markdownRanked(scored,{items:[],metaNarratives:[],combination:{}},[],custom),/评分公式版本：v4[\s\S]*A = H×50% \+ B×30% \+ P×20%[；;].*F = A×50% \+ T×20% \+ J×10% \+ DOM×10% \+ M×10% - C/);
  assert.match(markdownRanked(scored,{items:[],metaNarratives:[],combination:{}}),/A = H×50% \+ B×30% \+ P×20%[；;].*F = A×50% \+ T×20% \+ J×10% \+ DOM×10% \+ M×10% - C/);
});
