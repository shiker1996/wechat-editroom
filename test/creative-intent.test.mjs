import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';
import {
  buildDiscussionResearchModelMessages,
  creativeContextForBatch,
} from '../server/features/research/application/research/discussion-research-stage.mjs';

test('事件批注随雷达素材快照进入研判，后续修改不影响已有记录，且不进入整体导入说明', t => {
  const store = new Store(':memory:'); t.after(() => store.close());
  const radar = new Radar(store, async () => []);
  radar.save('news', '新闻', [{ title: '开发者工具发布', url: 'https://example.org/tool',
    summary: '发布工具', publishedAt: new Date().toISOString() }]);
  const event = radar.list('events').items[0];
  radar.saveCreativeNote(event.id, '关注使用成本');
  const selection = radar.curatedSelection({ eventIds: [event.id] });
  assert.doesNotMatch(selection.note, /创作批注|关注使用成本/);
  const batch = store.createBatch({ date: new Date().toISOString().slice(0, 10), title: '创作', curationMode: 'radar',
    note: '比较成本', userCreativeIntent: '比较成本', selectionContext: selection.noteBlocks.join('\n') });
  store.addHotspots(batch.id, 'radar-curated', selection.items);
  radar.saveCreativeNote(event.id, '关注权限');
  const context = creativeContextForBatch(store, batch.id, process.cwd());
  assert.equal(context.user_creative_intent, '比较成本');
  assert.equal(context.batch_request, undefined);
  assert.match(context.selection_context, /雷达事件：/);
  assert.doesNotMatch(context.selection_context, /关注使用成本/);
  assert.equal(context.event_comments.length, 1);
  assert.equal(context.event_comments[0].comment, '关注使用成本');
  const messages = buildDiscussionResearchModelMessages({ workspaceRoot: process.cwd(), phase: 'topic_generation',
    input: { creative_context: context } });
  assert.match(messages.user_prompt, /user_creative_intent/);
  assert.doesNotMatch(messages.user_prompt, /batch_request/);
  assert.equal(radar.list('events').items[0].creativeNote, '关注权限');
  radar.saveCreativeNote(event.id, '');
  assert.equal(radar.list('events').items[0].creativeNote, '');
  assert.throws(() => radar.saveCreativeNote(event.id, 'a'.repeat(4001)));
});

test('旧雷达记录合并备注按导入标记拆分，标记前作为用户思路、标记后作为导入说明', t => {
  const store = new Store(':memory:'); t.after(() => store.close());
  const batch = store.createBatch({ date: '2026-12-21', title: '旧雷达记录', note: '用户思路\n选题：旧选题\n雷达事件：旧事件', curationMode: 'radar' });
  store.db.prepare("UPDATE batches SET user_creative_intent='', selection_context='' WHERE id=?").run(batch.id);
  const context = creativeContextForBatch(store, batch.id, process.cwd());
  assert.equal(context.user_creative_intent, '用户思路');
  assert.equal(context.selection_context, '选题：旧选题 雷达事件：旧事件');
  assert.equal(context.unattributed_legacy_note, undefined);
});

test('旧普通记录备注仍兼容作为用户创作意图读取', t => {
  const store = new Store(':memory:'); t.after(() => store.close());
  const batch = store.createBatch({ date: '2026-12-21', title: '旧普通记录', note: '关注工具的使用边界' });
  store.db.prepare("UPDATE batches SET user_creative_intent='', selection_context='' WHERE id=?").run(batch.id);
  const context = creativeContextForBatch(store, batch.id, process.cwd());
  assert.equal(context.user_creative_intent, '关注工具的使用边界');
  assert.equal(context.unattributed_legacy_note, undefined);
});

test('表达形式决策作为独立模型阶段，不再由角度生成阶段决定形式', () => {
  const expression = buildDiscussionResearchModelMessages({ workspaceRoot: process.cwd(), phase: 'expression_decision',
    input: { phase: 'expression_decision', angle_candidates: [{ candidate_id: 'MR-T-001' }], mainlines: [], events: [] } });
  assert.match(expression.user_prompt, /expression_decision/);
  assert.match(expression.user_prompt, /decisions/);
  assert.match(expression.user_prompt, /恰好一条 decision/);
  const angles = buildDiscussionResearchModelMessages({ workspaceRoot: process.cwd(), phase: 'topic_generation', input: {} });
  assert.match(angles.user_prompt, /本阶段只形成表达角度/);
  assert.match(angles.user_prompt, /不要输出 expression_format/);
});
