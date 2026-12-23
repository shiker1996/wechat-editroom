import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const topics = fs.readFileSync(new URL("../public/src/views/topics.js", import.meta.url), "utf8");
const styles = fs.readFileSync(new URL("../public/styles/topics-accessibility.css", import.meta.url), "utf8");
const generated = fs.readFileSync(new URL("../public/assets/styles/topics.css", import.meta.url), "utf8");

test("贴文选题池复用图文候选卡片骨架并保留贴文专属入口", () => {
  assert.match(topics, /export function microPostCardHtml\(item\)/);
  assert.match(topics, /visible\.length\s*\?\s*visible\.map\(microPostCardHtml\)\.join\(""\)/);
  assert.doesNotMatch(topics, /<h3>\$\{escapeHtml\(item\.hotspot_title \|\| item\.angle \|\| item\.candidate_id\)\}<\/h3>/,"贴文不再使用旧的 panel 简化卡片");
  for (const needle of [
    'class="candidate-card${item.composite ? " composite" : ""}"',
    'data-id="${escapeHtml(item.candidate_id || `M${item.id}`)}"',
    'class="dimension-tag content-class-tag"',
    'class="candidate-selection-reason"><b>切入角度</b>',
    'class="candidate-meta"',
    'class="score-strip micro-score-strip${creative ? " is-creative" : ""}"',
    'class="candidate-actions"',
    'class="status-pill"',
    'class="candidate-action-cluster"',
    'class="ink-button candidate-primary-action" data-go="micro-editor/${Number(item.id)}"',
    'class="candidate-more"',
    'data-remove-track="micro_post"',
  ]) assert.ok(topics.includes(needle), `贴文卡片缺少与图文一致的组成：${needle}`);
  assert.match(topics, /review: "待核验"/);
});

test("贴文评分条沿用图文灰底分栏样式，并为未来创作评分分项保留六列", () => {
  assert.match(styles, /\.micro-score-strip \{ grid-template-columns:repeat\(3,minmax\(0,1fr\)\); \}/);
  assert.match(styles, /\.micro-score-strip\.is-creative \{ grid-template-columns:repeat\(6,minmax\(0,1fr\)\); \}/);
  assert.match(styles, /\.micro-score-strip\.is-creative span:last-child \{ color:var\(--white\); background:var\(--chrome-rail\); \}/);
  assert.match(generated, /\.micro-score-strip \{/);
});
