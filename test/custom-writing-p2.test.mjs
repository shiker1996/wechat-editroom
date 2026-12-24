import { readStyles } from "./style-fixture.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const server=fs.readFileSync(new URL('../server/platform/http/routes/candidate-routes.mjs',import.meta.url),'utf8');
const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const shell=fs.readFileSync(new URL('../public/src/views/record-shell.js',import.meta.url),'utf8');
const tutorial=fs.readFileSync(new URL('../public/src/views/tutorial.js',import.meta.url),'utf8');
const materialInbox=fs.readFileSync(new URL('../public/src/views/material-inbox.js',import.meta.url),'utf8');
const editorial=fs.readFileSync(new URL('../public/src/views/editorial.js',import.meta.url),'utf8');
const topicsSource=fs.readFileSync(new URL('../public/src/views/topics.js',import.meta.url),'utf8');
const topicOverview=fs.readFileSync(new URL('../public/src/views/topic-overview.js',import.meta.url),'utf8');
const styles=readStyles();

test('自主写作项目统一输出四种可恢复状态',()=>{
  assert.match(server,/draft_ready/);
  assert.match(server,/generating/);
  assert.match(server,/failed/);
  assert.match(server,/ready_to_generate/);
  assert.match(tutorial,/project_status/);
});

test('自主写作项目列表提供加载播报、错误恢复、原项目重试和编辑入口',()=>{
  assert.match(html,/id="custom-writing-project-list"[^>]+aria-live="polite"[^>]+aria-busy="true"/);
  assert.match(tutorial,/data-reload-custom-writing/);
  assert.match(tutorial,/custom-article-runs/);
  assert.match(tutorial,/data-custom-writing-open/);
});

test('自主写作重试从文章轨道读取 output_mode 并以创建记录兜底识别',()=>{
  assert.match(server,/candidate\.tracks\?\.find\(\(item\) => item\.track === 'article'\)\?\.output_mode/);
  assert.match(server,/if \(!creation && !\['wechat-experience', 'wechat-tutorial'\]\.includes\(outputMode\)\)/);
});

test('热点事件创作由服务端过滤自主写作候选',()=>{
  assert.match(editorial,/candidates\?kind=hotspot/);
  assert.match(server,/kind === 'independent'/);
  assert.match(server,/kind === 'hotspot'/);
});

test('导航收口到三主模块，雷达页签覆盖早报与素材并保留选题池文章类型筛选',()=>{
  assert.doesNotMatch(html,/data-view="topics"/);
  assert.doesNotMatch(html,/data-view="social-topics"/);
  assert.match(html,/data-module-target="radar"/);
  assert.match(shell,/\["daily", "每日早报"\][\s\S]*?\["material-inbox", "素材箱"\][\s\S]*?\["hotspots", "热点档案"\]/,'早报、素材与热点档案归入雷达模块页签');
  assert.match(shell,/TAB_LABEL = \{ overview: "总览", topics: "选题池"/,'选题总览在记录工作壳中作为选题池页签保留');
  assert.match(shell,/editorial: \{ tab: "article", mode: "hotspot" \}/);
  assert.match(shell,/tutorial: \{ tab: "article", mode: "self" \}/);
  assert.match(topicOverview,/data-article-type="hotspot">热点事件/);
  assert.match(topicOverview,/data-article-type="independent">自主写作/);
});

test('选题详情研判抽屉保留结构化内容样式并处理长报告',()=>{
  assert.match(html,/id="candidate-research-dialog" class="drawer candidate-research-dialog"/);
  assert.match(topicsSource,/candidate-research-summary/);
  assert.match(styles,/\.candidate-research-dialog \{ width:min\(760px,94vw\)/);
  assert.match(styles,/\.candidate-research-topic-section \{[^}]*border:1px solid var\(--accent\)/);
  assert.match(styles,/\.candidate-research-reports pre \{[^}]*overflow-wrap:anywhere/);
});

test('素材入箱可以单条或多选进入自主写作，并把素材 ID 交给服务端事实基座',()=>{
  assert.match(html,/data-material-write-selected/);
  assert.match(materialInbox,/data-material-select=/);
  assert.match(materialInbox,/data-material-write-selected/);
  assert.match(html,/id="tutorial-selected-materials"/);
  assert.match(tutorial,/pendingIndependentWritingMaterials/);
  assert.match(tutorial,/selectedMaterialIds/);
  assert.match(tutorial,/hydrateSelectedMaterials/);
  assert.match(server,/resolveSelectedWritingMaterials/);
  assert.match(server,/writing_materials = writingMaterialContext/);
  assert.match(server,/store\.updateWritingMaterial\(material\.id, \{ status: 'developing' \}\)/);
});
