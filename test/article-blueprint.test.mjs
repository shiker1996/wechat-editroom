import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildArticleBlueprint, selectStructureTemplate } from '../server/features/articles/domain/article-blueprint.mjs';
import { buildArticleGrowthReview } from '../server/features/articles/domain/article-growth-review.mjs';
import { buildArticleBriefView, buildDraftUserPrompt } from '../server/features/articles/application/article-pipeline-contract.mjs';
import { resolveEditorialPlaybook } from '../server/shared/domain/editorial-playbook.mjs';

const brief = {
  topic: 'AI 编程工具如何减少重复劳动',
  angle: '从上下文切换与返工成本切入',
  thesis: '提效的关键不是少打字，而是减少上下文重建',
  readerStake: '效率',
  targetReader: '使用 AI 编程工具的开发者',
  readerJob: '判断工具是否值得纳入日常工作流',
  materialBrief: {
    opening_hook: '接手陌生项目时，最花时间的往往不是写代码。',
    click_mechanism: '上下文切换与返工的隐性成本',
    reader_consequence: '工具选错会增加返工和确认成本',
    retention_turns: ['先看事实', '再看机制', '最后看影响'],
    title_promise: 'AI 编程提效的关键，可能不在写得更快',
    ending_payoff: '给读者一个有边界的判断框架',
    share_trigger: '同事之间可以拿来讨论工具选型',
    structure_template_id: '',
  },
  factBase: { claims: [] },
};

test('文章蓝图按文章类型选择账号结构模板，并透传锁定简报字段', () => {
  const playbook = resolveEditorialPlaybook({});
  const blueprint = buildArticleBlueprint({ brief, playbook, articleType: 'wechat-mp-tech-deep' });
  assert.equal(blueprint.templateId, 'tech-deep');
  assert.equal(blueprint.selection.source, 'articleType');
  assert.equal(blueprint.opening.hook, brief.materialBrief.opening_hook);
  assert.equal(blueprint.opening.stake, brief.materialBrief.reader_consequence);
  assert.equal(blueprint.opening.promise, brief.materialBrief.title_promise);
  assert.equal(blueprint.sections.length, 4);
  assert.equal(blueprint.sections[1].retention, '再看机制');
  assert.equal(blueprint.ending.payoff, brief.materialBrief.ending_payoff);
  assert.equal(blueprint.ending.shareTrigger, brief.materialBrief.share_trigger);
  assert.match(blueprint.writingRules.join('\n'), /不是要在正文中出现的标题或字段名/);
  assert.match(blueprint.writingRules.join('\n'), /不得为了模板|不要为模板制造冲突/);
});

test('账号可定义自己的结构模板并用 structure_template_id 显式选择', () => {
  const account = {
    editorialPlaybook: {
      structureTemplates: [
        { id: 'tool-30min', name: '三十分钟工具实测', articleTypes: ['wechat-mp-tech-deep'], opening: ['写读者今天的卡点'], sections: [{ role: '实测', task: '给出可以复核的结果' }], ending: ['给一个实际试用的入口'] },
        { id: 'plain', name: '平实解释', opening: ['直接说事'], sections: [{ role: '解释', task: '讲清楚为什么' }], ending: ['给一句判断'] },
      ],
    },
  };
  const playbook = resolveEditorialPlaybook(account);
  const auto = buildArticleBlueprint({ brief, playbook, articleType: 'wechat-mp-tech-deep' });
  assert.equal(auto.templateId, 'tool-30min');
  const explicit = buildArticleBlueprint({ brief: { ...brief, materialBrief: { ...brief.materialBrief, structure_template_id: 'plain' } }, playbook, articleType: 'wechat-mp-tech-deep' });
  assert.equal(explicit.templateId, 'plain');
  assert.equal(explicit.selection.source, 'explicit');
  assert.equal(explicit.sections.length, 1);
  assert.equal(selectStructureTemplate(playbook, { articleType: 'unknown' }).template.id, 'tool-30min');
});

test('写作提示词真正携带账号策略、文章蓝图和原先被丢弃的规划字段', () => {
  const account = { name: '评论号', editorialPlaybook: { titleStrategy: { maxChars: 19, preferredTypes: ['观点型'] }, tone: '克制但有判断' } };
  const playbook = resolveEditorialPlaybook(account);
  const blueprint = buildArticleBlueprint({ brief, playbook, articleType: 'wechat-mp-tech-deep' });
  const view = buildArticleBriefView(brief);
  assert.equal(view.material_brief.opening_hook, brief.materialBrief.opening_hook);
  assert.equal(view.material_brief.click_mechanism, brief.materialBrief.click_mechanism);
  assert.deepEqual(view.material_brief.retention_turns, brief.materialBrief.retention_turns);
  assert.equal(view.material_brief.ending_payoff, brief.materialBrief.ending_payoff);
  assert.equal(view.material_brief.share_trigger, brief.materialBrief.share_trigger);
  const payload = JSON.parse(buildDraftUserPrompt('AI 编程提效的关键，可能不在写得更快', brief, {
    readerContext: { readerProfile: '使用 AI 编程工具的开发者' },
    accountStrategy: { tone: '克制但有判断' },
    blueprint,
  }));
  assert.equal(payload.brief.material_brief.opening_hook, brief.materialBrief.opening_hook);
  assert.equal(payload.article_blueprint.templateId, 'tech-deep');
  assert.equal(payload.article_blueprint.sections[0].role, '事实底座');
  assert.equal(payload.account_strategy.tone, '克制但有判断');
});

test('传播软质检只给建议，不阻断，也不伪造阅读预测', () => {
  const account = { editorialPlaybook: { titleStrategy: { maxChars: 24, avoid: ['震惊'] } } };
  const playbook = resolveEditorialPlaybook(account);
  const article = '# AI 编程提效的关键，可能不在写得更快\n\n接手陌生项目，最花时间的往往是写代码之前。数据显示，2026 年团队每天要花 2 小时重建上下文。真正的关键在于返工成本。\n\n## 事实底座\n\n先看一个实测结果：新工具把上下文切换减少了 30%，案例来自公开测试。原因在于它保留了项目结构。\n\n## 机制解释\n\n因为工具减少了重复确认，所以返工成本下降。这意味着团队要重新算总成本，而不是只看打字速度。\n\n## 读者影响\n\n对开发者的影响是选择工具时要看长期返工，不只看一次生成速度。';
  const blueprint = buildArticleBlueprint({ brief, playbook, articleType: 'wechat-mp-tech-deep' });
  const review = buildArticleGrowthReview({ article, title: 'AI 编程提效的关键，可能不在写得更快', playbook, blueprint, brief: brief.materialBrief });
  assert.equal(review.mode, 'advisory-only');
  assert.equal(review.blocking, false);
  assert.ok(Array.isArray(review.checks));
  const titleCheck = review.checks.find((item) => item.id === 'title_length');
  assert.equal(titleCheck.status, 'pass');
  assert.ok(review.checks.some((item) => item.id === 'title_fulfillment_terms'));
  const withoutShare = buildArticleGrowthReview({ article, title: 'AI 编程提效的关键，可能不在写得更快', playbook, blueprint: { ...blueprint, ending: { ...blueprint.ending, shareTrigger: '' } }, brief: {} });
  assert.ok(withoutShare.advisories.some((item) => item.id === 'share_trigger'));
  const tooLong = buildArticleGrowthReview({ article, title: '标'.repeat(25), playbook, blueprint, brief: brief.materialBrief });
  assert.ok(tooLong.advisories.some((item) => item.id === 'title'));
  assert.equal(tooLong.blocking, false);
});

test('成稿流水线真正消费账号策略、蓝图、标题 lint 和软质检，且先声明 Playbook', () => {
  const source = fs.readFileSync(new URL('../server/features/articles/application/article-pipeline.mjs', import.meta.url), 'utf8');
  const runtime = source.slice(source.indexOf('export async function runArticlePipeline'), source.indexOf('function readJsonIfPresent'));
  const playbookIndex = runtime.indexOf('const playbook = resolveEditorialPlaybook(accountContext)');
  const manifestIndex = runtime.indexOf('editorialPlaybook:{version:playbook.version');
  assert.ok(playbookIndex >= 0 && manifestIndex > playbookIndex, 'Playbook 必须在写技能清单前声明，避免运行时 TDZ');
  assert.match(runtime, /buildArticleBlueprint\(\{ brief: writingBrief, playbook, articleType \}\)/);
  assert.match(runtime, /accountStrategy: accountStrategyDrafting, blueprint/);
  assert.match(runtime, /accountStrategy: accountStrategyReview/);
  assert.match(runtime, /applyTitleStrategyLint\(generatedTitlePlan/);
  assert.match(runtime, /titleRetry/);
  assert.match(runtime, /evaluateFinalTitleGate\(\{ article: final, title: finalTitle, titlePlan, accountContext, recentTitles: recentTitleWindow \}\)/);
  assert.match(runtime, /const titleGateFailure = titleGate\.issue/);
  assert.match(runtime, /finalTitleLint\.pass|titleGateFailure/);
  assert.match(runtime, /buildArticleGrowthReview\(\{ article: final, title: finalTitle, playbook, blueprint/);
  assert.match(runtime, /createEditorialPlaybookSnapshot\(accountContext\)/);
  assert.match(runtime, /00-editorial-playbook\.json/);
  assert.match(runtime, /contentHash:playbookSnapshot\.contentHash/);
  assert.match(runtime, /03-title-lint\.json/);
  assert.match(runtime, /09-growth-review\.json/);
});
