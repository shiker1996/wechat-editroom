import { $, $$ } from "../core/dom.js";
import { request } from "../core/http.js";
import { escapeHtml, toast, providerOptions, withLoading } from "../core/ui.js";
import { state } from "../core/state.js";
import { MAX_IMAGE_BYTES } from "../core/constants.js";
import { reindex } from "./artifacts.js";
import { layoutText } from "./delivery-model.js";
import { pollJob } from "./batch-drawer.js";
import { runTypeset } from "./editor.js";
import { findDocxImageItem } from "./docx-image-resolver.js";
import { articleTopicTitle, getArticleTopicId, setArticleTopicId } from "../core/article-topic.js";

let bound = false;
function bindPreview() {
  if (bound) return;
  bound = true;
  document.getElementById("typeset-candidate").addEventListener("change", (event) => {
    const id = event.target.value;
    if (id && id !== "daily" && state.activeBatchId) setArticleTopicId(state.activeBatchId, Number(id), { silent: true });
    renderProductionCandidate(id);
    loadImageWorkspace(id).catch((error) => toast(error.message, "error"));
  });
  // 「生成文章封面图」引导：带着当前选中的文章跳转到封面页（state.coverCandidateId 由封面页消费）
  document.getElementById("goto-cover").addEventListener("click", () => {
    state.coverCandidateId = document.getElementById("typeset-candidate")?.value || null;
    if (state.activeBatchId && state.coverCandidateId && state.coverCandidateId !== "daily") setArticleTopicId(state.activeBatchId, Number(state.coverCandidateId), { silent: true });
    window.go("cover");
  });
  document.getElementById("refresh-preview").addEventListener("click", () => loadProductionPreview().catch((error) => toast(error.message, "error")));
  document.addEventListener("typeset:completed", () => {
    loadProductionPreview().catch((error) => toast(error.message, "error"));
  });
  document.getElementById("preview-reindex").addEventListener("click", async (event) => {
    await withLoading(event.currentTarget, "正在扫描…", () => reindex().catch((error) => toast(error.message, "error")));
    await loadProductionPreview().catch((error) => toast(error.message, "error"));
  });
  document.getElementById("plan-article-images").addEventListener("click", (event) => withLoading(event.currentTarget, "正在配图…", () => runArticleImagePipeline(false).catch((error) => toast(error.message, "error"))));
  document.getElementById("restart-article-images").addEventListener("click", (event) => {
    if (!window.confirm("将当前配图、资产清单和检查点归档，然后从终稿占位重新规划并配图。继续吗？")) return;
    withLoading(event.currentTarget, "正在重跑…", () => runArticleImagePipeline(true).catch((error) => toast(error.message, "error")));
  });
  document.getElementById("run-local-typeset").addEventListener("click", (event) => {
    const blocked = typesetBlockReason();
    if (blocked) { toast(blocked); return; }
    withLoading(event.currentTarget, "正在排版…", () => runTypeset("auto").catch((error) => toast(error.message, "error")));
  });
  document.getElementById("copy-typeset-html").addEventListener("click", (event) => withLoading(event.currentTarget, "正在复制…", () => copyTypesetHtml().catch((error) => toast(error.message, "error"))));
  document.getElementById("export-typeset-docx").addEventListener("click", (event) => withLoading(event.currentTarget, "正在导出…", () => exportTypesetDocx().catch((error) => toast(error.message, "error"))));
  document.addEventListener("click", (event) => {
    const createImageButton = event.target.closest("[data-create-image]");
    if (createImageButton) {
      withLoading(createImageButton, "正在匹配来源…", () => createSlotImage(createImageButton.dataset.createImage).catch((error) => toast(error.message, "error")));
      return;
    }
    // 显式「上传 CDN」按钮：本地图片已就位时点击才产生外部写入
    const uploadCdnButton = event.target.closest("[data-upload-cdn]");
    if (uploadCdnButton) {
      withLoading(uploadCdnButton, "正在上传…", () => uploadImageAsset(uploadCdnButton.dataset.uploadCdn).catch((error) => toast(error.message, "error")));
      return;
    }
    // 点击图片区域只打开文件选择器，选中后仅保存到本地
    const manualPick = event.target.closest("[data-manual-pick]");
    if (manualPick) {
      const card = manualPick.closest("[data-image-id]");
      card?.querySelector("[data-image-file]")?.click();
      return;
    }
    // 已生成的图片点击放大查看，替换图片仍可拖拽到卡片上
    const zoomImage = event.target.closest("[data-zoom-image]");
    if (zoomImage) {
      openImageZoom(zoomImage.src, zoomImage.alt);
      return;
    }
    const pickArea = event.target.closest("[data-upload-image]");
    if (pickArea && !event.target.matches("[data-image-file]") && !event.target.closest("[data-zoom-image]")) {
      const card = pickArea.closest("[data-image-id]");
      card?.querySelector("[data-image-file]")?.click();
    }
  });
  // 图片文件选择后仅保存到本地，不自动上传 CDN（与页面文案承诺一致）
  document.addEventListener("change", (event) => {
    if (!event.target.matches("[data-image-file]")) return;
    const card = event.target.closest("[data-image-id]");
    if (!card) return;
    saveLocalImageAsset(card.dataset.imageId).catch((error) => toast(error.message, "error"));
  });
  document.addEventListener("dragover", (event) => {
    const dropZone = event.target.closest("[data-upload-image]");
    if (!dropZone) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    dropZone.classList.add("drag-active");
  });
  document.addEventListener("dragleave", (event) => {
    const dropZone = event.target.closest("[data-upload-image]");
    if (dropZone && !dropZone.contains(event.relatedTarget)) dropZone.classList.remove("drag-active");
  });
  document.addEventListener("drop", (event) => {
    const dropZone = event.target.closest("[data-upload-image]");
    if (!dropZone) return;
    event.preventDefault();
    dropZone.classList.remove("drag-active");
    const card = dropZone.closest("[data-image-id]");
    const file = event.dataTransfer?.files?.[0];
    if (!card || !file) return;
    saveLocalImageAsset(card.dataset.imageId, file).catch((error) => toast(error.message, "error"));
  });
}

async function createSlotImage(imageId) {
  const input={mode:'auto'};
  const candidateId=state.imageWorkspace?.candidateId;
  if(!candidateId||state.imageWorkspace?.daily)throw new Error('请先选择一篇文章候选');
  await request(`/api/candidates/${encodeURIComponent(candidateId)}/images/${encodeURIComponent(imageId)}/create`,{method:'POST',body:JSON.stringify(input)});
  await loadImageWorkspace(candidateId);
  const saved=state.imageWorkspace?.items?.find((entry)=>entry.id===imageId);
  toast(`${imageId} 已从选题采集来源自动配图${saved?.source?'；来源已记录':''}；确认后可单独上传 CDN`);
}

async function runArticleImagePipeline(restartFromStart=false) {
  const selection=document.getElementById("typeset-candidate")?.value;
  const candidateId=Number(selection);
  if(selection!=="daily"&&!candidateId)throw new Error("请先选择一篇文章候选");
  const provider=document.getElementById("typeset-provider")?.value||state.models?.defaultProvider;
  const url=selection==="daily"
    ? `/api/batches/${encodeURIComponent(state.activeBatchId)}/daily/images/run`
    : `/api/candidates/${candidateId}/images/run`;
  const job=await request(url,{method:"POST",body:JSON.stringify({provider,replan:true,restartFromStart})});
  await openProductionJob(job.id);
}

function imageSlot(id) { return document.querySelector(`[data-image-id="${CSS.escape(id)}"]`); }
function imageApiBase() {
  return state.imageWorkspace?.daily
    ? `/api/batches/${encodeURIComponent(state.activeBatchId)}/daily/images`
    : `/api/candidates/${state.imageWorkspace.candidateId}/images`;
}

function imageCard(item) {
  const encoded = encodeURIComponent(item.id);
  const generatable = Boolean(item.generate);
  const hasImage = !!item.localPath;
  let actualSourceUrl='';
  try { const parsed=new URL(item.generation?.sourceUrl||''); if(['http:','https:'].includes(parsed.protocol))actualSourceUrl=parsed.href; } catch {}
  const actualSourceTitle=String(item.generation?.selectedSourceTitle||item.generation?.title||'采集报道').trim();
  const localOnly = state.imageWorkspace?.deliveryMode === 'local' || state.imageWorkspace?.cdnConfigured === false;
  const statusLabel = localOnly && item.status !== "missing" ? "仅本地排版 · 输出占位" : item.status === "cdn" ? "CDN 已就绪" : hasImage ? "本地待上传" : item.generated ? "排版时自动上传" : generatable ? "排版时自动生成" : "等待供图";
  const fileInput = '<input class="image-slot-file" data-image-file type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden>';
  let preview;
  if (hasImage) {
    preview = `<img src="${imageApiBase()}/${encoded}/local?v=${encodeURIComponent(item.updatedAt || "")}" alt="${escapeHtml(item.content)}" data-zoom-image title="点击放大查看；拖拽图片到此处可替换">`;
  } else if (generatable) {
    // 结构化图片与 Mermaid/ECharts 一样在正式排版阶段生成，工作台只展示预期状态。
    preview = `<div class="generate-empty auto-generate-empty" role="status" title="点击“生成 / 更新排版 HTML”时按本篇设计方案自动生成">
      <span class="generate-empty-mark">✦</span>
      <span class="generate-empty-label">排版时生成</span>
      <span class="generate-empty-hint">${escapeHtml(item.ratio)} · 跟随当前主题</span>
    </div>`;
  } else {
    preview = `<span>${escapeHtml(item.ratio)}<br>点击选择图片</span>`;
  }
  const cdnAction = !state.imageWorkspace?.daily && hasImage && ['local', 'cdn'].includes(item.status);
  const cdnAvailable = state.imageWorkspace?.uploaderAvailable === true;
  const cdnDisabledReason = state.imageWorkspace?.cdnConfigured === false ? 'CDN 未配置，暂不可上传' : `CDN 当前不可用${state.imageWorkspace?.cdnReason ? `：${state.imageWorkspace.cdnReason}` : ''}`;
  const uploadTarget = ` data-upload-image="${escapeHtml(item.id)}"`;
  const cardClass = item.status === "cdn" ? "ready" : hasImage ? "local" : generatable ? "generatable" : "";
  const uploadAction = cdnAction
    ? `<button class="ghost-button" data-upload-cdn="${escapeHtml(item.id)}"${cdnAvailable ? '' : ' disabled'} title="${cdnAvailable ? '上传这张图片到 CDN' : escapeHtml(cdnDisabledReason)}">${item.status === 'cdn' ? '重新上传 CDN' : '上传 CDN'}</button>`
    : '';
  const createAction = state.imageWorkspace?.daily || !hasImage ? ''
    : `<button class="ghost-button" data-create-image="${escapeHtml(item.id)}">重新配图</button>`;
  const manualUploadAction = `<button type="button" class="ghost-button" data-manual-pick title="从本机选择 PNG/JPEG/GIF/WebP（不超过 8MB）；先保存到本地，确认后再手动上传 CDN">${hasImage ? "手动替换" : "手动上传"}</button>`;
  return `<article class="image-slot ${cardClass}" data-image-id="${escapeHtml(item.id)}">
    <div class="image-slot-top"><span class="image-slot-tags"><span class="image-slot-id">${escapeHtml(item.id)} · ${escapeHtml(item.type)}</span>${generatable ? '<span class="image-slot-kind">✦ 排版自动生成</span>' : ""}</span><span class="image-slot-status">${statusLabel}</span></div>
    <h4>${escapeHtml(item.content)}</h4>
    <div class="image-slot-body"><div class="image-contact-sheet"${uploadTarget}>${preview}
      ${fileInput}
    </div></div>
    <div class="image-slot-meta"><span>位置：${escapeHtml(item.position)}</span><span>比例：${escapeHtml(item.ratio)}</span><span>建议来源：${escapeHtml(item.suggestedSource)}</span></div>
    <div class="image-slot-actions">${hasImage ? `<span class="muted">${item.generated ? "本地图片已生成" : "本地已保存"}</span>` : ""}${manualUploadAction}${createAction}${uploadAction}</div>
    ${actualSourceUrl ? `<a class="image-cdn-url" href="${escapeHtml(actualSourceUrl)}" target="_blank" rel="noopener noreferrer">实际来源：${escapeHtml(actualSourceTitle)}</a>` : ""}
    ${item.url ? `<a class="image-cdn-url" href="${escapeHtml(item.url)}" target="_blank">${escapeHtml(item.url)}</a>` : ""}
  </article>`;
}

// 生成图放大查看：轻量遮罩对话框，点击遮罩/关闭按钮/Esc 关闭；关闭时解绑 Esc 监听并还原焦点
let activeZoomClose = null;
function openImageZoom(src, alt) {
  activeZoomClose?.();
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const overlay = document.createElement("div");
  overlay.className = "image-zoom-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", alt ? `放大查看：${alt}` : "放大查看图片");
  overlay.innerHTML = `<button type="button" class="close-button image-zoom-close" aria-label="关闭放大查看">×</button><img src="${escapeHtml(src)}" alt="${escapeHtml(alt || "")}">`;
  const onKeydown = (event) => { if (event.key === "Escape") close(); };
  function close() {
    document.removeEventListener("keydown", onKeydown);
    overlay.remove();
    if (activeZoomClose === close) activeZoomClose = null;
    previousFocus?.focus?.();
  }
  overlay.addEventListener("click", (event) => { if (!event.target.closest("img")) close(); });
  overlay.querySelector(".image-zoom-close").addEventListener("click", close);
  document.addEventListener("keydown", onKeydown);
  document.body.appendChild(overlay);
  activeZoomClose = close;
  overlay.querySelector(".image-zoom-close").focus();
}

// 排版前预检只读取配图规划和系统配置；已配置 CDN 时由排版任务自动上传本地图片。
function typesetBlockReason() {
  const data = state.imageWorkspace;
  const hasCandidate = Boolean(state.productionPreview?.candidates?.length);
  if (!hasCandidate) return "请先运行完整成稿链";
  if (!data?.planned) return "请先点击「检查并自动配图」，确认并生成本文必要配图";
  if (data.deliveryMode === 'local' || data.cdnConfigured === false) return "";
  return "";
}

function renderImageWorkspace() {
  const data = state.imageWorkspace;
  if (!data) return;
  const localOnly = data.deliveryMode === 'local' || data.cdnConfigured === false;
  const design = data.articleDesign;
  const panel = document.getElementById('article-design');
  if (panel) {
    panel.hidden = !design;
    const palette = document.getElementById('article-palette');
    palette.replaceChildren();
    document.getElementById('article-design-text').textContent = design?.schemeMarkdown || '';
    if (design) {
      const {colors} = design.tokens;
      for (const [label,color] of [['主色',colors.accent],['辅助色',colors.accentSecondary],['文字',colors.text],['底色',colors.background]]) {
        const chip = document.createElement('i');
        chip.style.backgroundColor = color;
        chip.title = label + ' ' + color;
        palette.append(chip);
      }
    }
  }
  const status = document.getElementById('image-stage-status');
  const button = document.getElementById('plan-article-images');
  if (button) button.hidden = false;
  const restartButton = document.getElementById('restart-article-images');
  if (restartButton) restartButton.hidden = false;
  if (button) button.textContent = '检查并自动配图';
  if (status) {
    if (localOnly) status.textContent = data.cdnReason ? `未配置图片 CDN：${data.cdnReason}。将使用仅本地排版，图片位置输出为空占位符，粘贴到公众号后请逐个替换。` : '当前使用仅本地排版，图片位置会输出为空占位符，粘贴到公众号后请逐个替换。';
    else if (!data.planned) status.textContent = '尚未执行配图规划；正式排版前需要先确认是否存在必要图片。';
    else if (!data.total) status.textContent = '配图规划完成：本文没有必须人工提供的来源图或资料图。';
    else {
      const manual = data.manualUnresolved || (data.unresolved || []).filter((id) => !(data.generatedPending || []).includes(id));
      const automatic = data.generatedPending || [];
      status.textContent = manual.length
        ? localOnly ? `将输出 ${manual.length} 个人工配图占位符：${manual.join('、')}` : `人工配图 ${manual.length} 张将在排版时自动上传 CDN：${manual.join('、')}`
        : automatic.length
          ? localOnly ? `${automatic.length} 张自动图片将在排版结果中输出为空占位符` : `人工配图已就绪；${automatic.length} 张自动生成图片（Mermaid、ECharts、统计卡或时间线）将在排版时按本篇设计方案生成并上传 CDN`
          : `配图已就绪 ${data.ready||0} / ${data.total} · 可以进入正式排版`;
    }
  }
  const list = document.getElementById('image-slot-list');
  if (list) {
    list.innerHTML = data.items && data.items.length
      ? data.items.map(imageCard).join('')
      : '<div class="image-stage-empty">' + (data.planned ? '没有必要的人工配图，文章可直接排版。' : '点击“检查并自动配图”，系统会先检查终稿，再自动匹配来源或生成数据图。') + '</div>';
  }
  const hasCandidate = Boolean(state.productionPreview?.candidates?.length);
  const manualPending = localOnly ? [] : data.manualUnresolved || (data.unresolved || []).filter((id) => !(data.generatedPending || []).includes(id));
  const btn = document.getElementById('run-local-typeset');
  if (btn) {
    // 不再因配图未就绪 disable（禁用按钮点击无任何反馈）；保持可点，由点击预检 toast 说明原因
    btn.disabled = !hasCandidate;
    btn.title = typesetBlockReason() || (localOnly ? '仅本地生成公众号排版 HTML；图片输出为空占位符' : '生成公众号排版 HTML；本地图片和自动图表将在任务中上传 CDN');
  }
  const copyButton = document.getElementById('copy-typeset-html');
  if (copyButton) {
    const proofReady = !document.getElementById("proof-frame")?.hidden;
    copyButton.disabled = manualPending.length > 0 || !proofReady;
    copyButton.title = manualPending.length
      ? '请先将全部人工配图上传 CDN 并重新生成排版 HTML'
      : proofReady ? '复制当前排版 HTML' : '请先生成排版 HTML';
  }
}

function candidateArtifacts(candidate) {
  if (!state.productionPreview) return [];
  if(candidate.daily){
    return state.productionPreview.artifacts.filter((item)=>String(item.file_path||"").replaceAll("\\","/").toLowerCase().includes("/daily/"));
  }
  const cid = candidate.candidate_id.toLowerCase();
  const bd = state.productionPreview.batch.batch_date.toLowerCase();
  return state.productionPreview.artifacts.filter((item) => {
    const fp = String(item.file_path || "").replaceAll("\\", "/").toLowerCase();
    return fp.includes(bd) && fp.includes(cid);
  });
}

let layoutCheck = 0;
function renderProductionCandidate(candidateId) {
  const check = ++layoutCheck;
  const pp = state.productionPreview;
  if (!pp) return;
  const candidate = pp.candidates.find((c) => String(c.id) === String(candidateId));
  if (!candidate) return;
  const artifacts = candidateArtifacts(candidate);
  const names = new Set(artifacts.map((a) => a.name));
  const steps = candidate.daily
    ? [['01-news-items.json','早报事实清单'],['03-FINAL.md','早报终稿'],['magazine-design-tokens.json','杂志设计'],['article.ai.draft.html','HTML 初稿'],['article.ai.html','门禁后 HTML']]
    : [['article-brief.md','锁定文章简报'],['09-FINAL.md','文章终稿'],['magazine-design-tokens.json','杂志设计'],['article.ai.draft.html','HTML 初稿'],['article.ai.html','门禁后 HTML']];
  const cl = document.getElementById('production-checklist');
  if (cl) cl.innerHTML = '<span class="kicker">PIPELINE GATES</span><h3>生产门禁</h3>' + steps.map(([name,label]) => '<div class="production-step ' + (names.has(name)?'done':'') + '"><i></i><div><b>' + label + '</b><small>' + (names.has(name)?'已生成':'缺少 ' + name) + '</small></div></div>').join('');
  const htmlArtifact = artifacts.find((a) => a.name === 'article.ai.html');
  const proofEmpty = document.getElementById('proof-empty');
  const proofFrame = document.getElementById('proof-frame');
  if (proofEmpty) proofEmpty.hidden = Boolean(htmlArtifact);
  if (proofFrame) proofFrame.hidden = !htmlArtifact;
  if (proofFrame) proofFrame.src = htmlArtifact ? '/api/artifacts/' + htmlArtifact.id + '/content?preview=phone&v=' + encodeURIComponent(htmlArtifact.modified_at) : 'about:blank';
  const copyBtn = document.getElementById('copy-typeset-html');
  if (copyBtn) copyBtn.disabled = !htmlArtifact;
  const docxBtn = document.getElementById('export-typeset-docx');
  if (docxBtn) docxBtn.disabled = !htmlArtifact;
  const status = document.getElementById('typeset-status');
  if (status) {
    status.classList.remove('ready');
    status.textContent = htmlArtifact ? '正在核对终稿与排版版本…' : (candidate.candidate_id || '当前文章') + ' 尚未生成排版 HTML。';
    if (htmlArtifact) request('/api/documents/' + candidate.finalDocumentId + '/delivery-check').then(result => {
      if (check !== layoutCheck || state.productionPreview !== pp) return;
      const missing = result.images.missing;
      status.classList.toggle('ready', result.layout === 'current' && !missing.length && !result.images.localSlots);
      status.textContent = [result.failure?.message, layoutText[result.layout],
        result.images.localSlots ? result.images.localSlots + ' 处图片占位需在公众号后台替换' : '',
        missing.length ? '缺少配图：' + missing.join('、') : ''].filter(Boolean).join(' · ');
    }).catch(() => {
      if (check === layoutCheck) status.textContent = '版本核对失败，请刷新后再复制。';
    });
  }
  const deliveries = artifacts.filter((a) => [candidate.daily?'03-FINAL.md':'09-FINAL.md','article.ai.html'].includes(a.name));
  const dl = document.getElementById('delivery-links');
  if (dl) dl.innerHTML = deliveries.length ? deliveries.map((item) => '<div class="delivery-item"><small>' + escapeHtml(item.kind) + '</small><a href="/api/artifacts/' + item.id + '/content" target="_blank">' + escapeHtml(item.name) + '</a></div>').join('') : '<div class="empty-state">尚无可交付文件</div>';
}

function renderPreviewPending(topic = null) {
  layoutCheck += 1;
  state.imageWorkspace = null;
  const stage = document.getElementById('image-stage');
  if (stage) stage.hidden = true;
  const checklist = document.getElementById('production-checklist');
  if (checklist) checklist.innerHTML = '<span class="kicker">PIPELINE GATES</span><h3>生产门禁</h3><div class="empty-state">该选题尚无终稿，完成写作并保存终稿后显示排版与交付。</div>';
  const proofEmpty = document.getElementById('proof-empty');
  const proofFrame = document.getElementById('proof-frame');
  if (proofFrame) { proofFrame.hidden = true; proofFrame.src = 'about:blank'; }
  if (proofEmpty) {
    proofEmpty.hidden = false;
    proofEmpty.innerHTML = `<b>${escapeHtml(topic?.candidate_id || '')} · ${escapeHtml(topic?.hotspot_title || articleTopicTitle(topic))}</b><br>该选题尚未生成终稿，还不能排版。<br><a class="primary-button" href="#editor">去文章编辑器</a>`;
  }
  const status = document.getElementById('typeset-status');
  if (status) {
    status.classList.remove('ready');
    status.innerHTML = '当前选题尚未完成终稿，请先到 <a href="#editor">文章编辑器</a> 保存终稿，再回来生成排版 HTML。';
  }
  for (const id of ['copy-typeset-html', 'export-typeset-docx', 'goto-cover', 'run-local-typeset']) {
    const button = document.getElementById(id);
    if (button) button.disabled = true;
  }
  const delivery = document.getElementById('delivery-links');
  if (delivery) delivery.innerHTML = '<div class="empty-state">尚无可交付文件</div>';
}

async function loadProductionPreview() {
  const batch = state.batches.find((b) => b.id === state.activeBatchId);
  if (!batch) return;
  const preferred = state.previewCandidateId;
  state.previewCandidateId = null;
  const prevId = document.getElementById("typeset-candidate")?.value;
  const [allArtifacts, candidates, documents, hotspotCandidates] = await Promise.all([
    request("/api/artifacts?limit=500"),
    request(`/api/batches/${encodeURIComponent(batch.id)}/candidates`),
    request(`/api/batches/${encodeURIComponent(batch.id)}/documents`),
    request(`/api/batches/${encodeURIComponent(batch.id)}/candidates?kind=hotspot`),
  ]);
  const artifacts = allArtifacts.filter((item) => item.batch_id === batch.id);
  const finalIds = new Set(documents.filter((d) => d.kind === "final").map((d) => d.candidate_row_id));
  const ready = candidates.filter((c) => finalIds.has(c.id));
  const dailyFinal=documents.find((d)=>d.kind==="daily-final"&&d.candidate_row_id==null);
  if(dailyFinal)ready.unshift({id:"daily",candidate_id:"早报",hotspot_title:dailyFinal.title||"每日早报",category:"每日早报",daily:true});
  for (const item of ready) item.finalDocumentId = item.daily ? dailyFinal.id :
    documents.find(doc => doc.kind === "final" && doc.candidate_row_id === item.id)?.id;
  const storedId = getArticleTopicId(batch.id);
  const storedCandidate = candidates.find((c) => Number(c.id) === Number(storedId)) || null;
  const storedHotspot = hotspotCandidates.find((c) => Number(c.id) === Number(storedId)) || null;
  const selectedHotspot = storedHotspot || ((!storedId || !storedCandidate) && hotspotCandidates.length ? hotspotCandidates[0] : null);
  // 自主写作文章与热点选题共用当前选题；它没有热点候选的 kind 字段，但仍是候选行。
  const selectedStored = selectedHotspot || (storedCandidate && !storedHotspot ? storedCandidate : null);
  const topicMode = Boolean(selectedStored);
  if (selectedStored) setArticleTopicId(batch.id, selectedStored.id, { silent: true });
  const readyIds = new Set(ready.filter((c) => c.id !== "daily").map((c) => Number(c.id)));
  const pendingTopic = selectedStored && !readyIds.has(Number(selectedStored.id)) ? selectedStored : null;
  const hotspotIds = new Set(hotspotCandidates.map((c) => Number(c.id)));
  const customCandidates = candidates.filter((c) => !hotspotIds.has(Number(c.id)));
  const topicRows = [...hotspotCandidates, ...customCandidates];
  state.productionPreview = { batch, artifacts, candidates: ready };
  const select = document.getElementById("typeset-candidate");
  if (select) {
    const optionRows = topicMode ? topicRows : ready;
    select.innerHTML = optionRows.length
      ? optionRows.map((item) => `<option value="${item.id}">${escapeHtml(item.candidate_id)} · ${escapeHtml(item.hotspot_title || articleTopicTitle(item))}${topicMode && !readyIds.has(Number(item.id)) ? "（待终稿）" : ""}</option>`).join("")
      : '<option value="">缺少 09-FINAL.md</option>';
    const candidatePreference = preferred ?? (selectedStored ? selectedStored.id : (storedCandidate ? storedId : prevId));
    const selected = topicMode ? selectedStored : (ready.find((c) => String(c.id) === String(candidatePreference)) || ready[0] || null);
    select.value = selected ? String(selected.id) : "";
    select.disabled = !optionRows.length;
  }
  const prov = document.getElementById("typeset-provider");
  if (prov) {
    const previous = prov.value;
    prov.innerHTML = `<option value="">跟随阶段模型路由</option>${providerOptions("")}`;
    if (previous && [...prov.options].some((option) => option.value === previous)) prov.value = previous;
  }
  const canTypeset = selectedStored ? readyIds.has(Number(selectedStored.id)) : ready.length > 0;
  const statusEl = document.getElementById("typeset-status");
  if (statusEl && !canTypeset && !pendingTopic) statusEl.innerHTML = '还没有终稿（09-FINAL.md），请先到 <a href="#editor">文章编辑器</a> 保存终稿。';
  const btn = document.getElementById("run-local-typeset");
  if (btn) btn.disabled = !canTypeset;
  const gotoCoverBtn = document.getElementById("goto-cover");
  if (gotoCoverBtn) gotoCoverBtn.disabled = !canTypeset;
  if (pendingTopic) {
    renderPreviewPending(pendingTopic);
    return;
  }
  // 渲染对象必须与下拉选中项一致（此前写死 ready[0]，下拉显示 B、内容却是 A）
  const selectedId = select?.value || ready[0]?.id;
  if (canTypeset || ready.length) {
    renderProductionCandidate(selectedId);
    loadImageWorkspace(selectedId);
  }
}

async function loadImageWorkspace(candidateId) {
  const stage = document.getElementById('image-stage');
  if(candidateId==="daily"){
    if(stage)stage.hidden=false;
    const ws=await request(`/api/batches/${encodeURIComponent(state.activeBatchId)}/daily/images`);
    state.imageWorkspace=Object.assign({},ws,{candidateId:"daily",daily:true});
    renderImageWorkspace();
    return;
  }
  if (!candidateId) { state.imageWorkspace = null; if(stage)stage.hidden = true; document.getElementById('run-local-typeset') && (document.getElementById('run-local-typeset').disabled = true); return; }
  if (stage) stage.hidden = false;
  try {
    const ws = await request('/api/candidates/' + candidateId + '/images');
    state.imageWorkspace = Object.assign({}, ws, {candidateId:candidateId});
    renderImageWorkspace();
  } catch (error) {
    state.imageWorkspace = null;
    const status = document.getElementById('image-stage-status');
    if (status) status.textContent = '配图信息读取失败（网络或服务异常）：' + error.message;
    toast('配图信息读取失败：' + error.message, 'error');
  }
}

// 选中图片后仅保存到本地，不产生外部写入；上传 CDN 由「上传 CDN」按钮显式触发
async function saveLocalImageAsset(id, droppedFile = null) {
  const card = imageSlot(id);
  if (!card) return;
  const file = droppedFile || card.querySelector("[data-image-file]")?.files?.[0];
  if (!file) return;
  const supported = /^(?:image\/png|image\/jpeg|image\/gif|image\/webp)$/i.test(file.type)
    || /\.(?:png|jpe?g|gif|webp)$/i.test(file.name);
  if (!supported) throw new Error("仅支持 PNG、JPEG、GIF 或 WebP 图片");
  if (file.size > MAX_IMAGE_BYTES) throw new Error("单张图片不能超过 8MB");
  const status = card.querySelector(".image-slot-status");
  if (status) status.textContent = "正在保存到本地…";
  try {
    const payload = { fileName: file.name, mimeType: file.type, base64: await fileAsDataUrl(file) };
    await request(`${imageApiBase()}/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify(payload) });
    await loadImageWorkspace(state.imageWorkspace.candidateId);
    toast(`${id} 已保存到本地，点击「上传 CDN」才会同步到图床`);
  } catch (error) {
    if (status?.isConnected) status.textContent = "本地待上传";
    toast(error.message, "error");
  }
}

// 显式上传 CDN：服务端从已保存的本地图片读取，无需前端再传文件
async function uploadImageAsset(id) {
  const card = imageSlot(id);
  if (!card) return;
  const status = card.querySelector(".image-slot-status");
  if (status) status.textContent = "正在上传 CDN…";
  try {
    await request(`${imageApiBase()}/${encodeURIComponent(id)}/cdn`, { method: "POST", body: "{}" });
    await loadImageWorkspace(state.imageWorkspace.candidateId);
    toast(`${id} 已上传 CDN`);
  } catch (error) {
    if (status?.isConnected) status.textContent = "本地待上传";
    toast(error.message, "error");
  }
}

function fileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function copyTypesetHtml() {
  const frame = document.getElementById("proof-frame");
  if (!frame || frame.hidden || !frame.src || frame.src === "about:blank") return toast("没有可复制的排版 HTML");
  try {
    const response = await fetch(frame.src, { credentials:"same-origin", cache:"no-store" });
    if (!response.ok) throw new Error(`读取排版 HTML 失败：HTTP ${response.status}`);
    const html = await response.text();
    if (!html.trim()) throw new Error("排版 HTML 为空");
    const plain = new DOMParser().parseFromString(html, "text/html").body?.innerText || "";
    if (navigator.clipboard?.write && window.ClipboardItem) {
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([html], { type:"text/html" }),
        "text/plain": new Blob([plain], { type:"text/plain" }),
      })]);
    } else {
      // 无富文本剪贴板能力时降级为复制排版 HTML 源码
      if (!navigator.clipboard?.writeText) throw new Error("浏览器不支持剪贴板写入");
      await navigator.clipboard.writeText(html);
      toast("当前浏览器不支持富文本复制，已改为复制排版 HTML 源码");
      return;
    }
    toast("公众号富文本已复制，直接粘贴到公众号编辑器即可");
  } catch (error) { toast(`复制失败：${error.message}`, "error"); }
}

async function exportTypesetDocx() {
  const frame = document.getElementById("proof-frame");
  if (!frame || frame.hidden || !frame.src || frame.src === "about:blank") throw new Error("请先生成排版 HTML");
  if (!window.docx?.Document || !window.docx?.Packer) throw new Error("DOCX 导出组件未加载，请刷新页面重试");
  const response = await fetch(frame.src, { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) throw new Error(`读取排版 HTML 失败：HTTP ${response.status}`);
  const parsed = new DOMParser().parseFromString(await response.text(), "text/html");
  parsed.querySelectorAll("script,style,nav,header,footer").forEach((node) => node.remove());
  const source = parsed.body;
  const { Document, Paragraph, ImageRun, HeadingLevel, Packer } = window.docx;
  const candidateId = document.getElementById("typeset-candidate")?.value;
  const isDaily = candidateId === "daily";
  const imageApiBase = isDaily
    ? `/api/batches/${encodeURIComponent(state.activeBatchId)}/daily/images`
    : `/api/candidates/${encodeURIComponent(candidateId)}/images`;
  const workspace = await request(imageApiBase);
  const paragraphs = [];
  for (const node of source.querySelectorAll("h1,h2,h3,h4,p,li,blockquote,img")) {
    if (node.tagName === "IMG") {
      const src = node.getAttribute("src") || "";
      let item = findDocxImageItem(workspace.items, src);
      if (!item && /^image-placeholder:/i.test(src)) {
        let id = src.replace(/^image-placeholder:/i, "");
        try { id = decodeURIComponent(id); } catch {}
        item = (workspace.items || []).find((entry) => entry.id === id);
      }
      let imageBlob;
      const dataImage = src.match(/^data:image\/(png|jpe?g);base64,([\s\S]+)$/i);
      if (dataImage) {
        const imageType = dataImage[1].toLowerCase() === "png" ? "image/png" : "image/jpeg";
        const binary = atob(dataImage[2]);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        imageBlob = new Blob([bytes], { type: imageType });
      } else if (item?.localPath) {
        const imageUrl = `${imageApiBase}/${encodeURIComponent(item.id)}/local`;
        const imageResponse = await fetch(imageUrl, { credentials: "same-origin", cache: "no-store" });
        if (!imageResponse.ok) continue;
        imageBlob = await imageResponse.blob();
      } else {
        continue;
      }
      if (!/^image\/(png|jpe?g)$/i.test(imageBlob.type)) continue;
      const bitmap = await createImageBitmap(imageBlob);
      const width = Math.min(600, bitmap.width);
      const height = Math.max(1, Math.round(width * bitmap.height / bitmap.width));
      bitmap.close();
      const imageType = imageBlob.type.toLowerCase() === "image/png" ? "png" : "jpg";
      paragraphs.push(new Paragraph({ children: [new ImageRun({ data: new Uint8Array(await imageBlob.arrayBuffer()), type: imageType, transformation: { width, height } })], spacing: { after: 180 } }));
      continue;
    }
    const text = (node.innerText || node.textContent || "").trim();
    if (!text) continue;
    const level = { H1: HeadingLevel.HEADING_1, H2: HeadingLevel.HEADING_2, H3: HeadingLevel.HEADING_3, H4: HeadingLevel.HEADING_4 }[node.tagName];
    paragraphs.push(new Paragraph({ text, ...(level ? { heading: level } : {}), ...(node.tagName === "LI" ? { bullet: { level: 0 } } : {}), ...(node.tagName === "BLOCKQUOTE" ? { indent: { left: 360 } } : {}) }));
  }
  if (!paragraphs.length) throw new Error("排版 HTML 中没有可导出的正文内容");
  const title = parsed.querySelector("h1")?.innerText?.trim() || document.getElementById("typeset-candidate")?.selectedOptions?.[0]?.textContent?.split("·").slice(1).join("·").trim() || "文章";
  const doc = new Document({ sections: [{ children: [new Paragraph({ text: title, heading: HeadingLevel.TITLE }), ...paragraphs] }] });
  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${title.replace(/[\\/:*?"<>|]/g, "_")}.docx`;
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  toast("DOCX 已导出；公众号专属样式请在发布前检查");
}

async function openProductionJob(id) {
  const dialog = document.getElementById("production-job-dialog");
  if (!dialog) return;
  dialog.showModal();
  await pollJob(id);
}

// batch-drawer 的排版完成跳转依赖这两个桥接
window.renderProductionCandidate = renderProductionCandidate;
window.loadImageWorkspace = loadImageWorkspace;

export default async function loadProductionPreviewView() {
  bindPreview();
  return loadProductionPreview();
}
