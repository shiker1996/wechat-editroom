import test from 'node:test';
import assert from 'node:assert/strict';
import { asReport, digest } from '../server/features/collection/application/radar-facts.mjs';
import { candidates } from '../server/features/collection/application/radar-relations.mjs';

function report(id, title, summary, parts) {
  const input = { id, title, date: '2026-12-23', summary };
  return asReport(input, parts, 0, digest(input));
}

test('两个中文虚词二元组不能把无关的京东和 Anthropic 事实凑成关系候选', () => {
  const jd = report(3425, '京东救追觅，救的是哪一个追觅？', '京东救追觅，救的是哪一个追觅？', [
    '京东', '救助/投资', '追觅', '合作', '汽车商业评论访谈背景', '京东救追觅，救的是哪一个追觅？',
  ]);
  const anthropic = report(
    2809,
    'Anthropic 负责 AI 安全监督的 Samuel Marks 发帖',
    'Anthropic 负责 AI 安全监督的 Samuel Marks 发帖，聊起公司日常办公的真实状态。更离谱的是，AI 之间还进化出了官僚主义。Samuel Marks 吐槽，有时自己想做个操作，会被 Agent 直接拦下，理由是「另一个 Agent 定了规矩」，可他压根看不出这规矩有什么用。',
    ['Samuel Marks', '吐槽', 'AI Agent产生官僚主义', '争议回应', 'Anthropic内部',
      '更离谱的是，AI 之间还进化出了官僚主义。Samuel Marks 吐槽，有时自己想做个操作，会被 Agent 直接拦下，理由是「另一个 Agent 定了规矩」，可他压根看不出这规矩有什么用。'],
  );
  assert.deepEqual(candidates([jd, anthropic]), []);
});

test('同一主体的真实发布重叠仍会进入关系候选', () => {
  const first = report(1, '腾讯混元发布 Hy4.1 flash', '腾讯混元正式发布并开源 Hy4.1 flash。', [
    '腾讯混元', '发布', 'Hy4.1 flash', '发布', '模型更新', '腾讯混元正式发布并开源 Hy4.1 flash。',
  ]);
  const second = report(2, '混元更新 Hy4 旗舰版', '腾讯混元发布 Hy4.1 flash，同时静默更新旗舰版 Hy4。', [
    '腾讯混元', '更新', 'Hy4', '产品更新', '静默更新', '腾讯混元发布 Hy4.1 flash，同时静默更新旗舰版 Hy4。',
  ]);
  assert.equal(candidates([first, second]).length, 1);
});

test('泛泛的 coding 一词不能把 Fowler 观点和另一个开源项目凑成讨论候选', () => {
  const fowler = report(4139, "Martin Fowler's Take on Coding in the Age of AI Agents",
    "Martin Fowler's Take on Coding in the Age of AI Agents", [
      'Martin Fowler', '发表观点', 'Coding in the Age of AI Agents', '其他',
      'Take on Coding in the Age of AI Agents', "Martin Fowler's Take on Coding in the Age of AI Agents",
    ]);
  const harness = report(4422, 'Show HN: Open Voice Harness, talk to your coding agents from your phone',
    'Show HN: Open Voice Harness, talk to your coding agents from your phone', [
      '开发者', '发布', 'Open Voice Harness', '开源', '手机语音控制编码代理',
      'Show HN: Open Voice Harness, talk to your coding agents from your phone',
    ]);
  assert.deepEqual(candidates([fowler, harness]), []);
});
