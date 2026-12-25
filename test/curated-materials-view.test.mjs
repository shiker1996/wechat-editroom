import test from 'node:test';
import assert from 'node:assert/strict';
import { curatedMaterialGroups, curatedRecordNotes } from '../public/src/views/curated-materials.js';
import { curatedNoteParts } from '../public/src/core/curated-note.js';

test('创作记录在对应事件下展示一次批注并转义内容', () => {
  const raw_json = JSON.stringify({ radarEventId: 'E1', radarEventTitle: '事件一', radarCreativeNote: '关注成本\n<权限>' });
  const html = curatedMaterialGroups([{ id: 1, title: '报道一', raw_json }, { id: 2, title: '报道二', raw_json },
    { id: 3, title: '事件二', raw_json: JSON.stringify({ radarEventId: 'E2' }) }]);
  assert.equal((html.match(/class="curated-creative-note"/g) || []).length, 1);
  assert.match(html, /关注成本\n&lt;权限&gt;/);
  assert.match(html, /事件一/);
  assert.doesNotMatch(html, /<权限>/);
});

test('旧雷达记录拆分用户思路与自动追加的事件说明', () => {
  const intent = '这个5个事件可以用一个主线贯穿起来，Anthropic发布了一个无法完全发挥的新模型，用户因此产生更加严重负面评价，这种情绪靠双倍额度和重置来补偿杯水车薪';
  const context = '雷达事件：用户因限制取消服务\n选题：模型争议\n命题：用户不满\n角度：用户体验\n雷达事件：发布活动';
  const batch = { curation_mode: 'radar', note: `${intent}\n${context}` };
  assert.deepEqual(curatedNoteParts(batch), { intent, context });
  const html = curatedRecordNotes(batch);
  assert.match(html, /补充创作思路/);
  assert.match(html, /导入说明 <span>系统生成<\/span>/);
  assert.doesNotMatch(html, /旧记录备注/);
  assert.deepEqual(curatedNoteParts({ curation_mode: 'radar', note: context }), { intent: '', context });
});

test('记录级用户思路、系统导入说明与旧备注分区展示并转义', () => {
  const html = curatedRecordNotes({ curation_mode: 'radar', user_creative_intent: '重点分析成本\n<补充>',
    selection_context: '选题：工具发布\n<事件>', note: '重点分析成本\n<补充>' });
  assert.match(html, /data-curated-intent/);
  assert.match(html, /data-curated-selection-context/);
  assert.match(html, /补充创作思路<\/h3>/);
  assert.match(html, /导入说明 <span>系统生成<\/span><\/summary>/);
  assert.match(html, /重点分析成本\n&lt;补充&gt;/);
  assert.match(html, /class="curated-note-field"><span class="curated-note-label">选题<\/span><p>工具发布\n&lt;事件&gt;<\/p>/);
  assert.doesNotMatch(html, /<补充>|<事件>/);
  assert.ok(html.indexOf('data-curated-intent') < html.indexOf('data-curated-selection-context'));
  const legacy = curatedRecordNotes({ curation_mode: 'radar', note: '旧混合备注\n<说明>' });
  assert.match(legacy, /补充创作思路<\/h3>/);
  assert.match(legacy, /旧混合备注\n&lt;说明&gt;/);
  assert.equal(curatedRecordNotes({}), '');
});
