import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/platform/core/store.mjs';
import {
  aggregateRepositoryFacts,
  buildSocialCardCopyInput,
  buildSocialCardFactEnvelope,
  candidateRepositoryUrl,
  candidateRepositoryUrls,
  createRepositoryCandidate,
  evaluateCardGate,
  inspectCandidateRepositories,
  repositoryFactsPromptPayload,
  repositoryReadmesMarkdown,
} from '../server/features/social-cards/index.mjs';
import { repositoryFactMarkdown } from '../server/platform/integrations/repository-inspector.mjs';
import { repositoryMaturityLabel, repositoryVerificationLoadingHtml, socialFactsHtml, socialRepositoryLinkItems } from '../public/src/views/social-editor-model.js';

function makeFact(repository, overrides = {}) {
  const sourceUrl = `https://github.com/${repository}`;
  return {
    repository,
    sourceUrl,
    description: `${repository} description`,
    coreCapabilities: [`${repository} capability`],
    installation: [`install ${repository}`],
    license: { type: 'MIT', source: `${sourceUrl}/blob/main/LICENSE` },
    latestRelease: { version: 'v1.0.0', publishedAt: '2026-12-23T00:00:00Z', source: `${sourceUrl}/releases/tag/v1.0.0` },
    maturity: 'released',
    stars: { value: 12, checkedAt: '2026-12-24T09:00:00Z', source: sourceUrl },
    readme: { source: `${sourceUrl}/blob/main/README.md`, markdown: `# ${repository}\n\nREADME for ${repository}.`, sections: [{ title: 'Install', content: `install ${repository}` }] },
    verifiedSources: [sourceUrl, `${sourceUrl}/blob/main/README.md`],
    warnings: [],
    ...overrides,
  };
}

function editorial() {
  return {
    target_reader: '开发者',
    pain_point: '几个工具各管一段，需要一张对照速查',
    tool_positioning: '多仓库聚合工具图文',
    must_highlight: '每个仓库都能被定位',
    must_disclose: '基于项目文档整理，未实际运行',
    forbidden_claims: '不得写已实测',
    recommended_pages: 7,
  };
}

test('仓库地址解析覆盖候选主链接、关联素材与聚合 hotspot，并保持发现顺序去重', () => {
  const candidate = {
    url: 'https://github.com/a/one/',
    materials: [
      { url: 'https://github.com/a/one', final_url: 'https://github.com/a/one/' },
      { url: 'https://github.com/b/two/tree/main', final_url: 'https://github.com/b/two/tree/main' },
      { url: 'https://github.com/c/three/issues/1', final_url: 'https://github.com/c/three/issues/1' },
      { url: 'https://example.com/not-a-repo' },
    ],
    hotspot_raw_json: JSON.stringify({ materialUrls: ['https://github.com/c/three.git', 'https://github.com/a/one/'] }),
    hotspots: [
      { url: 'https://github.com/d/four', raw_json: JSON.stringify({ materialUrls: ['https://github.com/e/five/'] }) },
    ],
  };
  assert.deepEqual(candidateRepositoryUrls(candidate), [
    'https://github.com/a/one',
    'https://github.com/c/three',
    'https://github.com/d/four',
    'https://github.com/e/five',
  ]);
  assert.equal(candidateRepositoryUrl(candidate), 'https://github.com/a/one');
  assert.deepEqual(candidateRepositoryUrls({ url: 'https://github.com/topics/ai' }), []);
});

test('手动添加仓库图文可一次创建多仓库聚合候选', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repository-aggregate-'));
  const store = new Store(path.join(root, 'test.db'));
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const batch = store.createBatch({ date: '2026-12-24', title: '聚合工具' });
  const candidate = createRepositoryCandidate({
    store,
    batchId: batch.id,
    url: 'https://github.com/a/one/\nhttps://github.com/b/two.git，https://github.com/c/three；https://github.com/a/one',
    channel: 'wechat',
  });
  assert.equal(candidate.url, 'https://github.com/a/one');
  assert.equal(candidate.hotspot_title, 'a/one + b/two + c/three');
  assert.deepEqual(candidate.materials.map((item) => item.url), [
    'https://github.com/a/one',
    'https://github.com/b/two',
    'https://github.com/c/three',
  ]);
  assert.equal(candidate.material_type, 'repository');
  assert.equal(candidate.tracks.find((item) => item.track === 'social_cards').output_mode, 'wechat-tool-cards');
  assert.throws(
    () => createRepositoryCandidate({ store, batchId: batch.id, url: 'https://github.com/a/one, https://example.com/nope', channel: 'wechat' }),
    /GitHub 仓库地址/,
  );
});

test('聚合事实保留全部仓库并让 CARD GATE 校验每个仓库和候选覆盖', () => {
  const first = makeFact('a/one');
  const second = makeFact('b/two');
  const facts = aggregateRepositoryFacts([first, second]);
  assert.equal(facts.aggregated, true);
  assert.equal(facts.repositoryCount, 2);
  assert.equal(facts.repository, '2 个仓库聚合');
  assert.deepEqual(facts.sourceUrls, [first.sourceUrl, second.sourceUrl]);
  assert.deepEqual(facts.repositories, [first, second]);
  assert.equal(facts.coreCapabilities, undefined);
  assert.equal(aggregateRepositoryFacts([first]), first, '单仓库事实形状保持兼容');

  const candidate = {
    url: first.sourceUrl,
    materials: [{ url: first.sourceUrl }, { url: second.sourceUrl }],
  };
  assert.equal(evaluateCardGate(candidate, { data: facts }, editorial()).ready, true);
  const thirdUrl = 'https://github.com/c/three';
  const coverage = evaluateCardGate({ ...candidate, materials: [...candidate.materials, { url: thirdUrl }] }, { data: facts }, editorial());
  assert.equal(coverage.ready, false);
  assert.equal(coverage.checks.find((item) => item.key === 'repository').ok, false);
  const missingLicense = aggregateRepositoryFacts([first, { ...second, license: { type: '' } }]);
  const licenseGate = evaluateCardGate(candidate, { data: missingLicense }, editorial());
  assert.equal(licenseGate.checks.find((item) => item.key === 'license').ok, false);
  const missingInstall = aggregateRepositoryFacts([first, { ...second, installation: [] }]);
  assert.equal(evaluateCardGate(candidate, { data: missingInstall }, editorial()).ready, true, '必须披露可覆盖安装入口缺口');
  assert.equal(evaluateCardGate(candidate, { data: missingInstall }, { ...editorial(), must_disclose: '' }).checks.find((item) => item.key === 'installation').ok, false);
});

test('内置故事板与配套文案输入只暴露聚合视图，并列出全部项目主页', () => {
  const first = makeFact('a/one');
  const second = makeFact('b/two');
  const facts = aggregateRepositoryFacts([first, second]);
  const payload = repositoryFactsPromptPayload(facts);
  assert.deepEqual(payload, { aggregated: true, repositoryCount: 2, repositories: [first, second] });
  const single = makeFact('single/only');
  assert.equal(repositoryFactsPromptPayload(single), single);
  const envelope = buildSocialCardFactEnvelope({
    contentType: 'repository', channelMode: 'wechat', topic: '聚合工具',
    facts, outputMode: 'wechat-tool-cards',
  });
  assert.equal(envelope.facts.aggregated, true);
  assert.equal(envelope.facts.repositories.length, 2);
  assert.equal(envelope.facts.readme, undefined);
  const input = buildSocialCardCopyInput({
    channelMode: 'wechat', topic: '聚合工具', contentType: 'repository',
    factData: facts, cardPlan: [],
  });
  assert.equal(input.repository_facts.aggregated, true);
  assert.deepEqual(input.repository_facts.repositories.map((item) => item.repository), ['a/one', 'b/two']);
  assert.deepEqual(input.acquisition.repository_urls, [first.sourceUrl, second.sourceUrl]);
  assert.equal(input.acquisition.repository_count, 2);
  assert.equal(input.acquisition.repository_url, first.sourceUrl);
  const singleInput = buildSocialCardCopyInput({
    channelMode: 'wechat', topic: '单仓库', contentType: 'repository',
    factData: single, cardPlan: [],
  });
  assert.equal(singleInput.acquisition.repository_urls, undefined);
  assert.equal(singleInput.repository_facts, single);
});

test('聚合事实清单、README 素材与前端事实卡都展示每个仓库', () => {
  const first = makeFact('a/one');
  const second = makeFact('b/two');
  const facts = aggregateRepositoryFacts([first, second]);
  const markdown = repositoryFactMarkdown(facts);
  assert.match(markdown, /多仓库聚合事实基座（2 个仓库）/);
  assert.match(markdown, /a\/one · 仓库事实基座/);
  assert.match(markdown, /b\/two · 仓库事实基座/);
  const readmes = repositoryReadmesMarkdown(facts);
  assert.match(readmes, /# a\/one/);
  assert.match(readmes, /# b\/two/);
  const html = socialFactsHtml({ contentType: 'repository', channelMode: 'wechat', facts: { data: facts } });
  assert.match(html, /a\/one/);
  assert.match(html, /b\/two/);
  assert.match(html, /2 个仓库 · 已分别核验/);
  assert.match(html, /核验于 2026-12-24/);
  assert.match(html, /class="social-repo-roster"/);
  assert.equal((html.match(/class="social-repo-dossier"/g) || []).length, 2);
  assert.equal((html.match(/class="social-repo-dossier-link"/g) || []).length, 2);
  assert.match(html, /target="_blank" rel="noreferrer"/);
  assert.match(html, /已发布/);
  const pending = socialFactsHtml({
    contentType: 'repository', channelMode: 'wechat', facts: null,
    repositoryLinks: [
      { url: first.sourceUrl, label: 'a/one' },
      { url: second.sourceUrl, label: 'b/two' },
    ],
  });
  assert.match(pending, /2 个仓库 · 待核验/);
  assert.equal((pending.match(/social-repo-dossier is-pending/g) || []).length, 2);
  const loading = repositoryVerificationLoadingHtml([
    { url: first.sourceUrl, label: 'a/one' },
    { url: second.sourceUrl, label: 'b/two' },
  ]);
  assert.match(loading, /role="status" aria-live="polite"/);
  assert.match(loading, /正在逐一核验 2 个仓库/);
  assert.equal((loading.match(/<li>/g) || []).length, 2);
  assert.match(loading, /a\/one/);
  assert.match(loading, /b\/two/);
  assert.equal(repositoryMaturityLabel('released'), '已发布');
  assert.equal(repositoryMaturityLabel('unknown'), '未标注');
});

test('图文编辑室项目抬头在聚合时列出全部仓库链接，单仓仍沿用原地址展示', () => {
  const first = makeFact('a/one');
  const second = makeFact('b/two');
  const facts = aggregateRepositoryFacts([first, second]);
  const aggregate = socialRepositoryLinkItems({
    candidate: { url: first.sourceUrl },
    facts: { data: facts },
    contentType: 'repository',
  });
  assert.deepEqual(aggregate, [
    { url: 'https://github.com/a/one', label: 'a/one' },
    { url: 'https://github.com/b/two', label: 'b/two' },
  ]);
  const beforeInspect = socialRepositoryLinkItems({
    candidate: {
      url: first.sourceUrl,
      materials: [{ url: first.sourceUrl, title: 'a/one' }, { url: second.sourceUrl, title: 'b/two' }],
    },
    facts: { data: {} },
    contentType: 'repository',
  });
  assert.deepEqual(beforeInspect.map((item) => item.label), ['a/one', 'b/two']);
  assert.deepEqual(socialRepositoryLinkItems({
    candidate: { url: first.sourceUrl, materials: [{ url: first.sourceUrl, title: 'a/one' }] },
    facts: { data: first },
    contentType: 'repository',
  }), [{ url: 'https://github.com/a/one', label: 'https://github.com/a/one' }]);
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const source = fs.readFileSync(new URL('../public/src/views/social-editor.js', import.meta.url), 'utf8');
  const modelSource = fs.readFileSync(new URL('../public/src/views/social-editor-model.js', import.meta.url), 'utf8');
  assert.match(html, /id="social-repository-links"/);
  assert.match(html, /id="social-facts-description"/);
  assert.match(source, /socialRepositoryLinkItems\(\{candidate:data\.candidate,facts:data\.facts,contentType:selectedContentType\}\)/);
  assert.match(source, /多仓库聚合 · \$\{items\.length\} 个 GitHub 仓库/);
  assert.match(modelSource, /正在逐一核验 \$\{links\.length\} 个仓库/);
  assert.match(source, /正在核验 \$\{count\} 个仓库…/);
  assert.match(source, /个仓库的事实已分别核验，请点击“生成故事板”/);
});

test('多仓库核验逐一调用分析器，任一仓库失败就不产出部分事实', async () => {
  const called = [];
  const candidate = {
    url: 'https://github.com/a/one',
    materials: [{ url: 'https://github.com/a/one' }, { url: 'https://github.com/b/two' }],
  };
  const result = await inspectCandidateRepositories({
    candidate,
    inspectRepository: async (url) => { called.push(url); return makeFact(url.replace('https://github.com/', '')); },
    options: { cacheDir: 'test-cache' },
  });
  assert.deepEqual(called, ['https://github.com/a/one', 'https://github.com/b/two']);
  assert.equal(result.repositoryCount, 2);
  assert.deepEqual(result.sourceUrls, called);
  await assert.rejects(
    () => inspectCandidateRepositories({
      candidate,
      inspectRepository: async (url) => {
        if (url.endsWith('/two')) throw new Error('rate limited');
        return makeFact('a/one');
      },
    }),
    /https:\/\/github\.com\/b\/two 核验失败：rate limited/,
  );
  await assert.rejects(
    () => inspectCandidateRepositories({ candidate: { url: 'https://example.com/a/b' }, inspectRepository: async () => makeFact('a/one') }),
    /没有可核验的 GitHub 仓库地址/,
  );
});
