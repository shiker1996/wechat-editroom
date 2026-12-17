import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EDITORIAL_PLAYBOOK_VERSION, PROPAGATION_QUESTIONS, createDefaultEditorialPlaybook,
  createEditorialPlaybookSnapshot, editorialPlaybookContentHash,
  formatEditorialPlaybook, formatPlaybookForStage, normalizeEditorialPlaybook, resolveEditorialPlaybook,
} from '../server/shared/domain/editorial-playbook.mjs';
import { formatAccountContext, normalizeAccountPatch } from '../server/shared/domain/account-context-model.mjs';
import { saveAccountContext } from '../server/platform/application/account-context-service.mjs';

test('账号 Playbook 从现有画像派生默认值，并带四个结构模板', () => {
  const account = {
    description: '帮助设计师使用 AI 做图',
    followReason: '关注后学会把 AI 用到设计工作流里',
    voiceGuardrails: ['不夸大工具效果', '案例标明来源'],
    notificationPolicy: { readerStakes: ['效率', '成本'] },
  };
  const playbook = resolveEditorialPlaybook(account);
  assert.equal(playbook.version, EDITORIAL_PLAYBOOK_VERSION);
  assert.equal(playbook.contentPromise, account.followReason);
  assert.deepEqual(playbook.readerStakes, ['效率', '成本']);
  assert.deepEqual(playbook.voiceGuardrails, account.voiceGuardrails);
  assert.equal(playbook.titleStrategy.maxChars, 24);
  assert.deepEqual(playbook.structureTemplates.map((item) => item.id), ['tech-deep', 'deep-dive', 'gossip-chill', 'tool-practice']);
  assert.equal(playbook.learning.minSample, 8);
});

test('不同账号的标题策略和结构模板分别生效，不共享硬编码画像', () => {
  const toolAccount = { name: '工具号', editorialPlaybook: {
    primaryGoal: '让读者收藏并试用',
    readerStakes: ['时间成本', '上手难度'],
    contentPromise: '每篇给一个当天能用的工具',
    titleStrategy: { maxChars: 20, preferredTypes: ['实用型', '场景型'], avoid: ['震惊', '必看'] },
    defaultTemplateId: 'tool-practice',
    structureTemplates: [{
      id: 'tool-30min', name: '三十分之工具实测', articleTypes: ['wechat-mp-tech-deep'],
      opening: ['写读者今天的卡点'], sections: [{ role: '实测', task: '给出可以复核的结果' }, { role: '边界', task: '写清不适合谁' }], ending: ['给一个实际试用的入口'],
    }],
  } };
  const opinionAccount = { name: '评论号', editorialPlaybook: {
    primaryGoal: '形成判断与讨论',
    titleStrategy: { preferredTypes: ['观点型', '反常识型'], maxChars: 26 },
    structureTemplates: [{ id: 'argument', name: '论证型', articleTypes: ['wechat-mp-deep-dive'], opening: ['先亮冲突'], sections: [{ role: '判断', task: '提出主张' }, { role: '反方', task: '回应反例' }], ending: ['回到读者选择'] }],
  } };
  const toolTitle = formatPlaybookForStage(toolAccount, { stage: 'title', articleType: 'wechat-mp-tech-deep' });
  const opinionTitle = formatPlaybookForStage(opinionAccount, { stage: 'title', articleType: 'wechat-mp-deep-dive' });
  assert.equal(toolTitle.titleStrategy.maxChars, 20);
  assert.deepEqual(toolTitle.titleStrategy.preferredTypes, ['实用型', '场景型']);
  assert.equal(opinionTitle.titleStrategy.maxChars, 26);
  assert.notDeepEqual(toolTitle.titleStrategy.signals, ['不存在']);
  assert.deepEqual(toolTitle.readerStakes, ['时间成本', '上手难度']);
  assert.match(formatAccountContext(toolAccount), /三十分之工具实测/);
  assert.match(formatAccountContext(opinionAccount), /论证型/);
  assert.doesNotMatch(formatAccountContext(opinionAccount), /三十分之工具实测/);
});

test('Playbook 五问和摘要进入账号上下文，缺失依据不得补造', () => {
  const text = formatAccountContext({ name: '示例号', description: '说明', readerProfile: '读者', contentPillars: ['工具'], followReason: '关注后持续获得可执行的方法' });
  assert.match(text, /创作策略（账号 Playbook）/);
  assert.match(text, /选题传播判断（五问）/);
  for (const question of PROPAGATION_QUESTIONS) assert.ok(text.includes(question));
  assert.match(text, /不得靠模型想象补出人群规模、冲突、数字或转发理由/);
  assert.match(text, /标题策略：最多 24 字/);
});

test('Playbook 校验拦截错误类型并规范化字段与数值边界', () => {
  assert.throws(() => normalizeEditorialPlaybook([]), /editorialPlaybook 必须是对象/);
  assert.throws(() => normalizeAccountPatch({ editorialPlaybook: 'x' }), /editorialPlaybook 必须是对象/);
  const playbook = normalizeEditorialPlaybook({
    titleStrategy: { maxChars: 200, preferredTypes: ['实用型', '实用型', ''], avoid: [] },
    structureTemplates: [{ id: 'my template', name: '自定义', opening: ['a'], sections: ['先写结果'], ending: ['收尾'] }],
    learning: { minSample: 1, explorationShare: 3, windowSize: 1000 },
  });
  assert.equal(playbook.titleStrategy.maxChars, 60);
  assert.deepEqual(playbook.titleStrategy.preferredTypes, ['实用型']);
  assert.deepEqual(playbook.titleStrategy.avoid, []);
  assert.equal(playbook.structureTemplates[0].id, 'my-template');
  assert.deepEqual(playbook.structureTemplates[0].sections, [{ role: '', task: '先写结果' }]);
  assert.equal(playbook.learning.minSample, 3);
  assert.equal(playbook.learning.explorationShare, 1);
  assert.equal(playbook.learning.windowSize, 200);
});

test('未配置 Playbook 的默认账号不继承橙序员专用样本先验', () => {
  const defaults = createDefaultEditorialPlaybook({ name: '新号' });
  assert.equal(defaults.titleStrategy.maxChars, 24);
  const formatted = formatEditorialPlaybook(defaults);
  assert.doesNotMatch(formatted, /30\+ 篇/);
  assert.doesNotMatch(formatted, /橙序员/);
});

test('保存通知可以把 editorialPlaybook 清空并回退默认策略', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'playbook-reset-'));
  try {
    const file = path.join(root, 'account-context.json');
    fs.writeFileSync(file, JSON.stringify({ name: '测试号', description: '说明', readerProfile: '读者', contentPillars: ['工具'], editorialPlaybook: { titleStrategy: { maxChars: 18 } } }), 'utf8');
    const saved = saveAccountContext({ editorialPlaybook: null }, { filePath: file });
    assert.equal(Object.hasOwn(saved, 'editorialPlaybook'), false);
    assert.equal(resolveEditorialPlaybook(saved).titleStrategy.maxChars, 24);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).editorialPlaybook, undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Playbook 内容哈希随策略修订变化，快照保留完整解析结果', () => {
  const calm = resolveEditorialPlaybook({ name: '测试号', editorialPlaybook: { tone: '克制', titleStrategy: { maxChars: 20 } } });
  const vivid = resolveEditorialPlaybook({ name: '测试号', editorialPlaybook: { tone: '热情', titleStrategy: { maxChars: 20 } } });
  const changedStructure = resolveEditorialPlaybook({ name: '测试号', editorialPlaybook: { tone: '克制', titleStrategy: { maxChars: 20 }, structureTemplates: [{ id: 'x', name: '自定义结构', opening: ['a'], sections: [{ role: '一', task: '解释' }], ending: ['收'] }] } });
  assert.equal(calm.version, 1);
  assert.match(editorialPlaybookContentHash(calm), /^[a-f0-9]{64}$/);
  assert.notEqual(editorialPlaybookContentHash(calm), editorialPlaybookContentHash(vivid));
  assert.notEqual(editorialPlaybookContentHash(calm), editorialPlaybookContentHash(changedStructure));
  assert.equal(editorialPlaybookContentHash(calm), editorialPlaybookContentHash(resolveEditorialPlaybook({ editorialPlaybook: calm })));
  const snapshot = createEditorialPlaybookSnapshot({ name: '测试号', editorialPlaybook: calm });
  assert.equal(snapshot.playbookSchemaVersion, 1);
  assert.equal(snapshot.contentHash, editorialPlaybookContentHash(calm));
  assert.equal(snapshot.resolved.tone, '克制');
  assert.equal(snapshot.resolved.structureTemplates.length, 4);
  assert.equal(JSON.stringify(snapshot.resolved), JSON.stringify(calm));
});
