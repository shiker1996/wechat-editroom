import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ARTICLE_STAGES, articleStageState, articleTopicStatusLabel, confirmArticleTopicChange, getArticleTopicId, setArticleTopicGuard, setArticleTopicId } from '../public/src/core/article-topic.js';
import { preferredMode, routeForTab } from '../public/src/views/record-shell.js';

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

test('文章选题状态按记录保存，并由共享守卫保护未保存切换', async () => {
  assert.equal(getArticleTopicId('topic-state-test'), null);
  setArticleTopicId('topic-state-test', 77, { silent: true });
  assert.equal(getArticleTopicId('topic-state-test'), 77);
  assert.equal(getArticleTopicId('another-topic-record'), null);

  const previousWindow = globalThis.window;
  globalThis.window = { __activeView: 'editor' };
  try {
    setArticleTopicGuard('editor', async () => false);
    assert.equal(await confirmArticleTopicChange(), false);
    setArticleTopicGuard('editor', async () => true);
    assert.equal(await confirmArticleTopicChange(), true);
    setArticleTopicGuard('editor', null);
    assert.equal(await confirmArticleTopicChange(), true);
  } finally {
    setArticleTopicGuard('editor', null);
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test('文章阶段与选题就绪状态使用统一标签', () => {
  assert.deepEqual(ARTICLE_STAGES.map((stage) => stage.label), ['文章编辑室', '文章编辑器', '公众号排版', '文章封面']);
  const locked = { brief_status: 'LOCKED', locked: true, hasDraft: true, hasFinal: true };
  assert.equal(articleStageState('editorial', locked), '简报已锁定');
  assert.equal(articleStageState('editor', locked), '已有文稿');
  assert.equal(articleStageState('preview', locked), '终稿就绪');
  assert.equal(articleStageState('cover', locked), '可生成封面');
  const discuss = { brief_status: 'DISCUSS', locked: false, hasDraft: false, hasFinal: false };
  assert.equal(articleTopicStatusLabel('DISCUSS'), '讨论中');
  assert.equal(articleStageState('editorial', discuss), '讨论中');
  assert.equal(articleStageState('editor', discuss), '待锁定');
  assert.equal(articleStageState('preview', discuss), '待终稿');
  assert.equal(articleStageState('cover', discuss), '待终稿');
  const customDraft = { kind: 'custom', locked: true, hasDraft: false, hasFinal: false };
  assert.equal(articleStageState('editor', customDraft), '可开始写作');
  assert.equal(articleStageState('preview', customDraft), '待终稿');
  assert.equal(articleStageState('editor', { ...customDraft, locked: false }), '待准备文稿');
  assert.equal(articleStageState('editor', { ...customDraft, hasDraft: true }), '已有文稿');
});

test('有热点选题时文章页签默认进入编辑室；没有选题时保留原成稿交付优先', () => {
  const topics = [{ id: 11, candidate_id: 'S001' }];
  const summary = { modes: { article: { hotspot: true, self: true, delivery: true } }, articleTopics: topics, articleCustom: [{ id: 99 }] };
  assert.equal(preferredMode('article', summary, 'topic-first-record'), 'hotspot');
  assert.equal(routeForTab('article', summary, { tab: 'overview' }, 'topic-first-record'), 'editorial');
  const docsOnly = { modes: { article: { hotspot: false, self: true, delivery: true } }, articleTopics: [], articleCustom: [{ id: 99 }] };
  assert.equal(preferredMode('article', docsOnly, 'docs-only-record'), 'delivery');
  assert.equal(routeForTab('article', docsOnly, { tab: 'overview' }, 'docs-only-record'), 'editor');
});

test('记录壳以选题为主导航：选题栏 + 四阶段页签，替代文章模式栏', () => {
  const shell = read('public/src/views/record-shell.js');
  const html = read('public/index.html');
  const styles = read('public/styles/office-desktop.css');
  assert.match(shell, /ARTICLE_STAGES/);
  assert.match(shell, /id="rs-article-topic-select" aria-label="切换文章选题"/);
  assert.match(shell, /data-rs-article-stage="\$\{stage\}"/);
  assert.doesNotMatch(shell, /data-rs-writing-link/, '选题栏不再提供自主写作工作区导航按钮');
  assert.match(shell, /const showModebar = view !== "tutorial" && showModes/);
  assert.match(shell, /function articleWorkspaceRoute/);
  assert.match(shell, /currentView === "tutorial" && tab === "article"/);
  assert.match(shell, /function articleNavigationModel/);
  assert.match(shell, /function changeArticleTopic/);
  assert.match(shell, /confirmArticleTopicChange\(\)/);
  assert.match(shell, /document\.body\.classList\.toggle\("article-topic-mode"/);
  assert.match(shell, /articleNav\.active \? articleTopicNavMarkup\(articleNav, view\) : showModebar/);
  assert.match(shell, /label}：\$\{stateText\}/);
  for (const selector of ['.rs-article-nav', '.rs-topicbar', '.rs-article-stages', '.rs-article-stage', '.rs-stage-state', '.editor-topic-notice', 'body.article-topic-mode #view-preview #typeset-candidate', 'body.article-topic-mode #view-cover #cover-candidate']) {
    assert.ok(styles.includes(selector), `缺少样式 ${selector}`);
  }
  assert.doesNotMatch(styles, /\.rs-writing-link/);
  assert.match(html, /id="editor-topic-notice"/);
});

test('四个文章阶段都读取共享选题并展示对应选题的未就绪状态', () => {
  const editorial = read('public/src/views/editorial.js');
  const editor = read('public/src/views/editor.js');
  const preview = read('public/src/views/preview.js');
  const cover = read('public/src/views/cover.js');
  const tutorial = read('public/src/views/tutorial.js');
  assert.match(editorial, /getArticleTopicId/);
  assert.match(editorial, /getArticleTopicId\(batch\.id\)/);
  assert.match(editorial, /setArticleTopicGuard\("editorial"/);
  assert.match(editorial, /const explicitId = Number\(selectedId\)/);
  assert.match(editor, /hotspotCandidates/);
  assert.match(editor, /writingTopicPending/);
  assert.match(editor, /setArticleTopicGuard\("editor"/);
  assert.match(editor, /id="editor-topic-notice"|#editor-topic-notice|editor-topic-notice/);
  assert.match(editor, /回到文章编辑室锁定简报/);
  assert.match(preview, /function renderPreviewPending/);
  assert.match(preview, /getArticleTopicId\(batch\.id\)/);
  assert.match(preview, /当前选题尚未完成终稿/);
  assert.match(preview, /hotspotCandidates/);
  assert.match(cover, /coverPendingTopic/);
  assert.match(cover, /getArticleTopicId\(batch\.id\)/);
  assert.match(cover, /该选题尚未生成终稿，不能生成封面/);
  assert.match(tutorial, /setArticleTopicId/);
});

test('自主写作文章也进入同一个选题选择器，选中后只显示编辑/排版/封面三个阶段', () => {
  const shell = read('public/src/views/record-shell.js');
  const editor = read('public/src/views/editor.js');
  const preview = read('public/src/views/preview.js');
  const cover = read('public/src/views/cover.js');
  assert.match(shell, /<optgroup label="热点选题">/);
  assert.match(shell, /<optgroup label="自主写作">/);
  assert.match(shell, /data-article-kind="\$\{topic\.kind \|\| "hotspot"\}"/);
  assert.match(shell, /selectedKind !== "custom" \|\| stage !== "editorial"/);
  assert.match(shell, /view === "editorial" && kind === "custom"\) await window\.go\("editor"\)/);
  assert.match(shell, /const total = articleNav\.topics\.length \+ articleNav\.custom\.length/);
  assert.match(shell, /kind: "custom"/);
  assert.match(shell, /const selected = storedTopic \|\| topics\[0\] \|\| custom\[0\]/);
  assert.match(editor, /const customCandidates = candidates\.filter/);
  assert.match(editor, /去自主写作工作区/);
  assert.match(editor, /selectedCustomTopic/);
  assert.match(preview, /const selectedStored = selectedHotspot \|\| \(storedCandidate && !storedHotspot \? storedCandidate : null\)/);
  assert.match(preview, /const customCandidates = candidates\.filter/);
  assert.match(preview, /const pendingTopic = selectedStored/);
  assert.match(cover, /const selectedStored = selectedHotspot \|\| \(storedCandidate && !storedHotspot \? storedCandidate : null\)/);
  assert.match(cover, /const pendingTopic = selectedStored/);
});

test('进入文章页签默认回当前选题第一站：热点进编辑室、自主写作进编辑器，不再沿用旧 delivery 记忆', () => {
  const shell = read('public/src/views/record-shell.js');
  const preferred = shell.slice(shell.indexOf('export function preferredMode'), shell.indexOf('export function routeForMode'));
  const articleBranch = preferred.indexOf('if (tab === "article")');
  assert.ok(articleBranch > -1, 'preferredMode 应显式处理文章页签');
  assert.ok(articleBranch < preferred.indexOf('lastModes.get'), '文章页签默认落点不能早于文章分支读取旧模式记忆');
  assert.match(preferred, /if \(tab === "article"\) \{\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*if \(Array\.isArray\(summary\?\.articleTopics\)/);
  assert.match(shell, /const target = tab === "article"\s*\n\s*\? articleWorkspaceRoute\(recordId, summary\)\s*\n\s*: routeForTab\(tab, summary, currentContext, recordId\);/);
  assert.match(shell, /function articleWorkspaceRoute\(recordId, summary\) \{[\s\S]*?if \(\(summary\?\.articleCustom \|\| \[\]\)\.some\(\(item\) => Number\(item\.id\) === Number\(stored\)\)\) return "editor";[\s\S]*?if \(summary\?\.articleTopics\?\.length\) return "editorial";[\s\S]*?if \(summary\?\.articleCustom\?\.length\) return "editor";/);
  // 阶段内切换：保留当前阶段；只有从编辑室切到没有编辑室的自主写作文章时，落到其第一站编辑器。
  assert.match(shell, /if \(view === "editorial" && kind === "custom"\) await window\.go\("editor"\);\s*\n\s*else if \(ARTICLE_STAGE_VIEWS\.has\(view\)\) await window\.go\(view\);/);
});
