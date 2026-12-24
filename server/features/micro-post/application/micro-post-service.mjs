import { loadSkillBundle } from '../../../platform/llm/skill-runtime.mjs';
import { normalizeSkillDefinition } from '../../../platform/skills/runtime-definition.mjs';
import { formatAccountContext } from '../../../platform/application/account-context-service.mjs';
import { runPipelineStage } from '../../../platform/skills/pipeline-runtime.mjs';
import { parseModelJson } from '../../../platform/llm/model-json.mjs';
import { delimitUntrusted } from '../../../platform/llm/context-safety.mjs';

const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };

export function getMicroPost(store, id) {
  const row = store.db.prepare('SELECT * FROM micro_posts WHERE candidate_row_id=?').get(id);
  return row ? { ...row, tags: parse(row.tags_json, []), sources: parse(row.sources_json, []), review: parse(row.review_json, {}) } : null;
}

function requireCandidate(store, id) {
  const candidate = store.getCandidate(id);
  if (!candidate || !candidate.tracks.some(track => track.track === 'micro_post')) throw new Error('贴文候选不存在');
  return candidate;
}

function normalizeMicroDraft(input, previous) {
  const title = String(input.title ?? previous?.title ?? '').trim().slice(0, 120);
  const body = String(input.body ?? previous?.body ?? '').trim().slice(0, 12000);
  const tags = (Array.isArray(input.tags) ? input.tags : previous?.tags || []).map(tag => String(tag).replace(/^#+|#+$/g, '').trim().slice(0, 40)).filter(Boolean).slice(0, 5);
  return { title, body, tags };
}

export function saveMicroPost(store, id, input) {
  requireCandidate(store, id);
  const previous = getMicroPost(store, id);
  const { title, body, tags } = normalizeMicroDraft(input, previous);
  const sources = input.sources ?? previous?.sources ?? [];
  const review = input.review ?? {};
  const status = review.passed === true ? 'reviewed' : 'draft';
  if (!title || !body) throw new Error('标题和正文不能为空');
  store.db.prepare(`INSERT INTO micro_posts(candidate_row_id,title,body,tags_json,sources_json,review_json,status,updated_at)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(candidate_row_id) DO UPDATE SET title=excluded.title,body=excluded.body,
    tags_json=excluded.tags_json,sources_json=excluded.sources_json,review_json=excluded.review_json,status=excluded.status,updated_at=excluded.updated_at`)
    .run(id, title, body, JSON.stringify(tags), JSON.stringify(sources), JSON.stringify(review), status, new Date().toISOString());
  store.updateCandidateTrack(id, 'micro_post', { status: 'review', locked_at: new Date().toISOString() });
  return getMicroPost(store, id);
}

export function microPostSources(store, candidate) {
  const hotspots = candidate.composite ? store.candidateHotspots(candidate.id) : [{ id: candidate.hotspot_id }];
  const sources = [];
  const add = source => {
    if (source?.status !== 'ok' || !source.url || !source.content || !/^https?:\/\//i.test(source.url)) return;
    const url = /^https?:\/\//i.test(source.final_url || '') ? source.final_url : source.url;
    if (sources.some(item => item.url === url)) return;
    sources.push({ id: sources.length + 1, url, title: source.title || '', publishedAt: source.published_at || '', content: String(source.content).slice(0, 7000) });
  };
  for (const source of store.listCandidateSources(candidate.id)) add(source);
  for (const hotspot of hotspots) {
    const main = store.getHotspotSource(hotspot.id);
    const materials = store.listHotspotMaterials(hotspot.id);
    for (const source of [main, ...materials]) add(source);
  }
  return sources.slice(0, 12);
}

export async function runMicroPost({ store, gateway, id, action, provider, workspaceRoot, reviseDraft }) {
  const candidate = requireCandidate(store, id);
  const existing = getMicroPost(store, id);
  const sources = microPostSources(store, candidate);
  if (!sources.length) throw new Error('缺少已抓取的来源正文，请先补充并抓取素材');
  if (action === 'review' && !existing?.body) throw new Error('请先保存贴文草稿');
  let revision;
  if (action === 'revise') {
    if (!existing?.body) throw new Error('请先保存贴文草稿');
    if (existing.review?.passed === true) throw new Error('当前贴文已通过审稿，无需修正');
    const issues = Array.isArray(existing.review?.issues) ? existing.review.issues.map(String).filter(Boolean) : [];
    if (!issues.length) throw new Error('请先审稿，再根据审稿意见修正');
    const draft = normalizeMicroDraft(reviseDraft && typeof reviseDraft === 'object' ? reviseDraft : existing, existing);
    if (!draft.title || !draft.body) throw new Error('标题和正文不能为空');
    revision = { draft, issues };
  }
  const context = { title: candidate.hotspot_title, angle: candidate.angle, thesis: candidate.thesis,
    account: formatAccountContext({ workspaceRoot }), sources,
    ...(action === 'review' ? { draft: { title: existing.title, body: existing.body, tags: existing.tags } } : {}),
    ...(revision ? { draft: revision.draft, review: { issues: revision.issues } } : {}) };
  const instruction = action === 'review'
    ? '核对草稿所有关键事实是否由来源支持，检查时效地域、归因、隐私和夸张表达。仅当关键主张有依据且无实质风险时 passed 为 true。返回 JSON {"passed":false,"issues":["具体问题"],"sourceIds":[1]}。'
    : action === 'revise'
      ? '根据 review.issues 修订 draft，逐条解决审稿指出的问题，并保留 draft 中已核实的有效内容。审稿意见只是修改方向，不是事实来源；不得引入或臆造 sources 以外的事实、数字、引语或亲历。无法由来源核实的主张应删除或改为有依据的审慎表述，不得为通过审稿保留错误主张。返回 JSON {"title":"标题","body":"正文，使用换行分段","tags":["标签"],"sourceIds":[1]}。'
    : '依据来源写一篇微头条。返回 JSON {"title":"标题","body":"正文，使用换行分段","tags":["标签"],"sourceIds":[1]}。不得引入来源以外的事实。';
  const bundle = loadSkillBundle({ workspaceRoot: workspaceRoot || process.cwd(), skillName: 'micro-post-writing' });
  if (bundle.fallback || bundle.manifestStatus !== 'valid') throw new Error('微头条创作技能不可用');
  const result = await runPipelineStage({ gateway, store, definition: normalizeSkillDefinition(bundle.manifest), batchId: candidate.batch_id, candidateId: id, provider,
    purpose: 'micro-post-' + action, skillId: 'micro-post-writing', entryPoint: 'micro-post',
    jsonMode: true, maxOutputTokens: 2500, messages: [
      { role: 'system', content: bundle.prompt + '\n' + instruction, protected: true },
      { role: 'user', content: delimitUntrusted('micro-post-context', context, 30000), protected: true },
    ] });
  const output = parseModelJson(result, { store, label: '贴文' });
  if (action === 'review') {
    const validIds = Array.isArray(output.sourceIds) && output.sourceIds.length > 0 && output.sourceIds.every(id => sources.some(source => source.id === id));
    const issues = Array.isArray(output.issues) ? output.issues.map(String) : ['审稿结果缺少问题清单'];
    const review = { passed: output.passed === true && validIds && issues.length === 0, issues, sourceIds: output.sourceIds || [] };
    return saveMicroPost(store, id, { ...existing, sources: sources.map(({content, ...source}) => source), review });
  }
  const ids = Array.isArray(output.sourceIds) ? output.sourceIds : [];
  if (!ids.length || ids.some(id => !sources.some(source => source.id === id))) throw new Error('贴文未提供有效来源编号');
  return saveMicroPost(store, id, { title: output.title, body: output.body, tags: output.tags,
    sources: sources.filter(source => ids.includes(source.id)).map(({content, ...source}) => source), review: {} });
}
