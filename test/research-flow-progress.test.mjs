import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RESEARCH_STAGES, curatedResearchSteps, researchStageIndex } from '../public/src/core/research-flow.js';

const log = (...messages) => messages.map((message) => ({ message }));

test('创作总览展示贴文选题及对应入口', () => {
  const ui = fs.readFileSync(new URL('../public/src/views/batch-drawer.js', import.meta.url), 'utf8');
  assert.match(ui, /track: "micro_post", label: "贴文", route: "micro-editor"/);
  assert.match(ui, /track === "micro_post" \? "暂无贴文候选/);
  assert.match(ui, /titles.length \|\| track === "micro_post"/);
});

test('研判五阶段使用统一编号和名称，日志解析忽略思考内容', () => {
  assert.deepEqual(RESEARCH_STAGES.map((stage) => `${stage.number} ${stage.label}`), [
    '01 事实研究', '02 主线提炼', '03 创作角度推演', '04 表达形式决策', '05 统一选题推荐',
  ]);
  assert.equal(researchStageIndex('第 3 阶段：创作角度推演｜事件覆盖：3 个有候选'), 2);
  assert.equal(researchStageIndex(log('第 1 阶段：事实研究', '第 4 阶段：表达形式决策')), 3);
  assert.equal(researchStageIndex([
    { message: '第 3 阶段：创作角度推演' },
    { message: '第 5 阶段：统一选题推荐', thinking: true },
    { message: '思考：这里回顾第 5 阶段：统一选题推荐' },
  ]), 2);
  assert.equal(researchStageIndex('阶段 3 事件覆盖：旧格式不回退识别'), -1);
});

test('全量深研流程按五阶段点亮，进行中、完成、失败和待开始状态正确', () => {
  const initial = curatedResearchSteps({ researchDone: false });
  assert.deepEqual(initial.map((step) => step.status), ['', '', '', '', '']);
  assert.equal(initial[0].detail, '检索事实、来源与证据边界');

  const stage3 = curatedResearchSteps({ job: { type: 'auto', phase: 'research', status: 'running',
    logs: log('第 1 阶段：事实研究', '第 2 阶段：主线提炼', '第 3 阶段：创作角度推演') } });
  assert.deepEqual(stage3.map((step) => step.status), ['done', 'done', 'active', '', '']);
  assert.equal(stage3[2].detail, '进行中');

  const stage5 = curatedResearchSteps({ job: { type: 'auto', phase: 'research', status: 'running',
    logs: log('第 5 阶段：统一选题推荐') } });
  assert.deepEqual(stage5.map((step) => step.status), ['done', 'done', 'done', 'done', 'active']);

  const queuedInTag = curatedResearchSteps({ job: { type: 'auto', phase: 'tag', status: 'running',
    logs: log('预检复用：3 条素材复用雷达事件卡与标签') } });
  assert.deepEqual(queuedInTag.map((step) => step.status), ['', '', '', '', '']);

  const startedResearch = curatedResearchSteps({ job: { type: 'auto', phase: 'research', status: 'running', logs: [] } });
  assert.equal(startedResearch[0].status, 'active');

  const completed = curatedResearchSteps({ job: { type: 'auto', phase: 'research', status: 'completed',
    logs: log('第 5 阶段：统一选题推荐') } });
  assert.ok(completed.every((step) => step.status === 'done' && step.detail === '已完成'));
  assert.ok(curatedResearchSteps({ researchDone: true }).every((step) => step.status === 'done'));

  const failed = curatedResearchSteps({ job: { type: 'research', status: 'failed',
    logs: log('第 1 阶段：事实研究', '第 4 阶段：表达形式决策', '失败：模型输出无效') } });
  assert.deepEqual(failed.map((step) => step.status), ['done', 'done', 'done', 'active', '']);

  const rerunPreflight = curatedResearchSteps({ researchDone: true,
    job: { type: 'auto', phase: 'tag', status: 'running', logs: [] } });
  assert.deepEqual(rerunPreflight.map((step) => step.status), ['', '', '', '', ''], '重新研判不能被旧的已完成状态提前点绿');
  const rerunning = curatedResearchSteps({ researchDone: true,
    job: { type: 'auto', phase: 'research', status: 'running', logs: log('第 3 阶段：创作角度推演') } });
  assert.deepEqual(rerunning.map((step) => step.status), ['done', 'done', 'active', '', '']);
});

test('后端产出五阶段日志，全量深研 UI 使用五阶段组件', () => {
  const pipeline = fs.readFileSync(new URL('../server/features/research/application/research-pipeline.mjs', import.meta.url), 'utf8');
  const stage = fs.readFileSync(new URL('../server/features/research/application/research/discussion-research-stage.mjs', import.meta.url), 'utf8');
  const source = `${pipeline}\n${stage}`;
  for (const item of ['第 1 阶段：事实研究', '第 2 阶段：主线提炼', '第 3 阶段：创作角度推演',
    '第 4 阶段：表达形式决策', '第 5 阶段：统一选题推荐']) assert.ok(source.includes(item), item);
  assert.doesNotMatch(pipeline, /onProgress\([^\n]*阶段 [0-9]-3|onProgress\([^\n]*阶段 0\.5/);

  const ui = fs.readFileSync(new URL('../public/src/views/batch-drawer.js', import.meta.url), 'utf8');
  assert.match(ui, /curatedResearchSteps/);
  assert.match(ui, /curated-research-steps/);
  assert.match(ui, /按“事实研究 → 主线提炼 → 创作角度推演 → 表达形式决策 → 统一选题推荐”五阶段推进/);
  assert.match(ui, /const steps = curatedResearchSteps\(\{ researchDone, job \}\);\s*for \(const step of steps\) setPipelineStep\(step\.key, step\.status, step\.detail\)/);
  const css = fs.readFileSync(new URL('../public/styles/production.css', import.meta.url), 'utf8');
  assert.match(css, /\.pipeline-steps\.curated-research-steps\s*\{\s*grid-template-columns:repeat\(auto-fit,minmax\(132px,1fr\)\)/);
});

test('未研判的创作总览默认展开素材、五阶段过程与执行日志，并隐藏空选题结果', () => {
  const ui = fs.readFileSync(new URL('../public/src/views/batch-drawer.js', import.meta.url), 'utf8');
  assert.match(ui, /record-materials" data-section="intake"\$\{preResearch \? " open" : ""\}/);
  assert.match(ui, /record-process" data-section="ai-pipeline"\$\{preResearch \? " open" : ""\}/);
  assert.match(ui, /record-logs" data-section="logs"\$\{curatedWorkspace && preResearch \? " open" : ""\}/);
  assert.match(ui, /id="record-pool-summary"\$\{preResearch \? " hidden" : ""\}/);
  assert.match(ui, /const currentStageLabel = isCurated[\s\S]*?待研判/);
  assert.match(ui, /if \(!researchDone\) \{\s*root\.hidden = true;\s*return;/);
  const preResearchOrder = ui.match(/const sectionOrder = curatedWorkspace && preResearch\s*\?\s*(\[[^\]]+\])/);
  assert.ok(preResearchOrder);
  assert.deepEqual(JSON.parse(preResearchOrder[1]), ["notes", "pool", "failures", "process", "logs", "materials", "context", "artifacts"]);
  assert.match(ui, /sectionOrder\.map\(\(key\) => sectionHtml\[key\]\)\.join/);
  assert.match(ui, /activeCuratedStep \? `进行中 · \$\{activeCuratedStep\.number\} \$\{activeCuratedStep\.label\}`/);
});

test('已完成研判的创作记录提供重新研判，确认后展开过程与日志并隐藏旧结果', () => {
  const ui = fs.readFileSync(new URL('../public/src/views/batch-drawer.js', import.meta.url), 'utf8');
  assert.match(ui, /data-ai-auto-rerun title="重新执行五阶段深度研判">重新研判<\/button>/);
  assert.match(ui, /export async function startCuratedResearch\(\{ rerun = false, button = null \} = \{\}\)/);
  assert.match(ui, /if \(rerun && !await confirmAction\("重新研判会重新执行五阶段深度研判，覆盖本记录上一轮的研判产物，并清理未锁定的自动候选；已锁定、写作中、审稿、预览或已发布的候选会保留。将重新调用模型，可能产生费用。是否继续？", \{ confirmText: "重新研判" \}\)\) return;/);
  assert.match(ui, /if \(processNode\) processNode\.open = true;\s*if \(logsNode\) logsNode\.open = true;/);
  assert.match(ui, /if \(root\) root\.hidden = true;/);
  assert.match(ui, /if \(stageNode\) stageNode\.textContent = "当前阶段 · 准备研判";/);
  assert.match(ui, /if \(processNode\) processNode\.scrollIntoView\(\{ behavior: "smooth", block: "start" \}\);/);
  assert.match(ui, /const rerunButton = event\.target\.closest\("\[data-ai-auto-rerun\]"\);\s*if \(rerunButton\) startCuratedResearch\(\{ rerun: true, button: rerunButton \}\)/);
  assert.match(ui, /stageLabel\.textContent = `当前阶段 · \$\{allDone \? "研判已完成"/);
});
