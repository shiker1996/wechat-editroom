// Shared topic selection for the article workspace. A topic is a hotspot
// article candidate; the four article stages follow whichever topic is active.
import { state } from "./state.js";

const STORAGE_PREFIX = "jianzi.article-topic.";
const guards = new Map();

export const ARTICLE_STAGES = Object.freeze([
  { view: "editorial", label: "文章编辑室" },
  { view: "editor", label: "文章编辑器" },
  { view: "preview", label: "公众号排版" },
  { view: "cover", label: "文章封面" },
]);

export function articleTopicTitle(item = {}) {
  return String(
    (!item.composite && item.event_conclusion)
    || item.hotspot_title
    || item.document_title
    || item.title
    || item.candidate_id
    || "未命名选题"
  );
}

const STATUS_LABELS = {
  DISCUSS: "讨论中",
  WRITE_NOW: "可成稿",
  TEST_FIRST: "待实践验证",
  RESEARCH_FIRST: "待补事实",
  DROP: "暂不推进",
  LOCKED: "简报已锁定",
  locked: "已锁定",
  pooled: "已入池",
  scored: "已评分",
  analyzed: "已研判",
  review: "待核验",
  needs_source_data: "待补评分资料",
};

export function articleTopicStatusLabel(value) {
  return STATUS_LABELS[String(value || "")] || String(value || "待处理");
}

export function getArticleTopicId(batchId) {
  const id = String(batchId || "");
  if (!id) return null;
  if (String(state.articleTopicBatchId || "") === id && Number(state.articleTopicId) > 0) return Number(state.articleTopicId);
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${id}`);
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function setArticleTopicId(batchId, candidateId, { silent = false } = {}) {
  const id = String(batchId || "");
  const topicId = Number(candidateId);
  if (!id || !Number.isFinite(topicId) || topicId <= 0) return false;
  state.articleTopicBatchId = id;
  state.articleTopicId = topicId;
  try { localStorage.setItem(`${STORAGE_PREFIX}${id}`, String(topicId)); } catch { /* 隐私模式下仅保留当前会话状态 */ }
  if (!silent) {
    document.dispatchEvent(new CustomEvent("article-topic-change", { detail: { batchId: id, candidateId: topicId } }));
  }
  return true;
}

export function setArticleTopicGuard(view, guard) {
  if (typeof guard === "function") guards.set(view, guard);
  else guards.delete(view);
}

// Views with unsaved editorial/editor content register a guard so the shared
// topic selector can ask before replacing the current topic.
export async function confirmArticleTopicChange() {
  const view = window.__activeView || "";
  const guard = guards.get(view);
  if (!guard) return true;
  try { return (await guard()) !== false; } catch { return false; }
}

// Readiness hints shown under each stage tab for the active topic.
export function articleStageState(stage, topic = {}) {
  if (stage === "editorial") return articleTopicStatusLabel(topic.brief_status || topic.status || "DISCUSS");
  if (stage === "editor") {
    if (topic.hasDraft || topic.hasFinal) return "已有文稿";
    if (topic.kind === "custom") return topic.locked ? "可开始写作" : "待准备文稿";
    return topic.locked ? "可开始写作" : "待锁定";
  }
  if (stage === "preview") return topic.hasFinal ? "终稿就绪" : "待终稿";
  return topic.hasFinal ? "可生成封面" : "待终稿";
}
