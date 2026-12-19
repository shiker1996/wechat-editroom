import { request } from '../core/http.js';
import { escapeHtml as esc, toast } from '../core/ui.js';

const api = (path, options = {}) => request('/api/' + path, options);
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });
const CHANNELS = { toutiao_micro: '微头条', weibo: '微博', x: 'X' };
const STATE_LABEL = { queued: '排队中', running: '生成中', succeeded: '待核对', failed: '失败', cancelled: '已取消', unknown: '结果未知' };

export function mountShortPostGeneration(host, { getContext, ensureSaved, onApplied }) {
  if (!host) return;
  let state = { open: false, preview: null, previewInput: null, batch: null, tasks: [], details: {}, applyPreview: null, applyTaskId: null, polling: null, sources: [], baseParagraphs: [], form: null, retryBusy: false, manualBody: null, applyPreviewStale: false, manualEditSeq: 0, generateBusy: false, generateRequestId: null, history: [], showHistory: false, showNewForm: false, projectId: null, mergeRequestSeq: 0 };
  const defaultForm = (currentVariant, project) => {
    const ctx = getContext();
    const revision = currentVariant?.revision || {};
    const sourceIds = Array.isArray(revision.sourceIds) && revision.sourceIds.length ? revision.sourceIds : (project?.sources || []).map((source) => source.id);
    return { intent: '', tone: '', imageMode: (revision.images || []).length ? 'keep' : 'recommend', channels: ctx ? [ctx.channel] : [], sourceIds, ignoreReference: false, lockedParagraphIds: [] };
  };
  const openPanel = async () => {
    const ctx = getContext();
    state.preview = null; state.previewInput = null; state.batch = null; state.tasks = []; state.details = {}; state.history = []; state.showHistory = false; state.showNewForm = false; state.projectId = ctx?.projectId || null; state.applyPreview = null; state.applyTaskId = null; state.manualBody = null; state.applyPreviewStale = false; state.manualEditSeq += 1; state.mergeRequestSeq += 1; state.generateBusy = false; state.generateRequestId = null; state.sources = []; state.baseParagraphs = []; clearInterval(state.polling); state.polling = null;
    if (ctx) {
      try { const project = await api('short-posts/projects/' + encodeURIComponent(ctx.projectId)); state.sources = project.sources || []; const currentVariant = (project.variants || []).find((variant) => variant.id === ctx.variantId) || null; state.form = defaultForm(currentVariant, project); state.baseParagraphs = (currentVariant?.revision?.body || '').split(/\n{2,}/).map((text) => text.trim()).filter(Boolean).map((text, index) => ({ id: `p${index + 1}`, text })); } catch (error) { state.form = defaultForm(null, null); toast(error.message, 'error'); }
      // 重新打开/刷新后恢复项目生成历史与未处理候选（后端为唯一事实源）。
      await loadHistory(ctx.projectId);
    } else state.form = null;
  };
  const syncFormFromDom = () => {
    if (!state.open || !state.form) return;
    const f = state.form;
    if (host.querySelector('[data-ai-intent]')) f.intent = host.querySelector('[data-ai-intent]').value;
    if (host.querySelector('[data-ai-tone]')) f.tone = host.querySelector('[data-ai-tone]').value;
    if (host.querySelector('[data-ai-imagemode]')) f.imageMode = host.querySelector('[data-ai-imagemode]').value;
    const channels = [...host.querySelectorAll('[data-ai-channel]:checked')].map((input) => input.value);
    if (host.querySelector('[data-ai-channel]')) f.channels = channels;
    const sourceBoxes = [...host.querySelectorAll('[data-ai-source]')];
    if (sourceBoxes.length) f.sourceIds = sourceBoxes.filter((input) => input.checked).map((input) => input.value);
    if (host.querySelector('[data-ai-ignore-ref]')) f.ignoreReference = host.querySelector('[data-ai-ignore-ref]').checked;
    const lockBoxes = [...host.querySelectorAll('[data-ai-lock]')]; if (lockBoxes.length) f.lockedParagraphIds = lockBoxes.filter((input) => input.checked).map((input) => input.value);
    // 任何参数变化都使旧预览/旧生成任务输入失效；实际提交只使用当前表单重新生成的 previewInput。
    if (state.preview) { state.preview = null; state.previewInput = null; state.generateRequestId = null; }
  };
  const loadHistory = async (projectIdOverride = null) => {
    const projectId = projectIdOverride || state.projectId || getContext()?.projectId;
    if (!projectId) return;
    state.projectId = projectId;
    try {
      const result = await api('short-posts/projects/' + encodeURIComponent(projectId) + '/generations');
      state.history = Array.isArray(result.items) ? result.items : [];
      const details = {}; const tasks = [];
      for (const batch of state.history) for (const task of batch.tasks || []) { details[task.id] = { ...task, batchId: task.batchId || batch.batchId, batchCreatedAt: batch.createdAt }; tasks.push(details[task.id]); }
      state.details = details; state.tasks = tasks;
      const hasActive = tasks.some((task) => ['queued', 'running'].includes(task.state));
      if (hasActive && !state.polling) state.polling = setInterval(() => { void loadHistory(); }, 2000);
      if (!hasActive && state.polling) { clearInterval(state.polling); state.polling = null; }
      // 手动合并稿输入期间不因轮询重渲染打断输入；未提交文本保存在 state.manualBody，后续渲染按缓冲恢复。
      const editingManual = typeof document !== 'undefined' && document.activeElement?.matches?.('[data-ai-manual-body]');
      if (!editingManual) render();
    } catch (error) { toast(error.message, 'error'); }
  };
  const load = async () => { await loadHistory(); };
  const renderReference = (preview) => preview.reference ? `<div class="sp-ai-reference"><b>参考稿：${esc(CHANNELS[preview.reference.channel] || preview.reference.channel)} rev ${preview.reference.rev}</b><pre class="library-snapshot">${esc(preview.reference.body || '（当前参考稿正文为空）')}</pre></div>` : '<p class="story-meta">本次未使用参考稿：基于素材/写作意图重新创作。</p>';
  const render = () => {
    if (!state.open) { host.innerHTML = `<button type="button" class="outline-button" data-ai-toggle>✨ AI 改写 / 起草</button>`; return; }
    const ctx = getContext(); const f = state.form || defaultForm(null, null); const preview = state.preview;
    const channelChecks = Object.entries(CHANNELS).map(([channel, label]) => `<label><input type="checkbox" data-ai-channel value="${channel}" ${f.channels.includes(channel) ? 'checked' : ''}> ${label}</label>`).join(' ');
    const sourceChecks = state.sources.length ? state.sources.map((source) => `<label class="sp-ai-source"><input type="checkbox" data-ai-source value="${esc(source.id)}" ${f.sourceIds.includes(source.id) ? 'checked' : ''}> ${esc(source.snapshot?.title || source.originKind || source.id)} <small>${esc((source.snapshot?.excerpt || '').slice(0, 70))}</small></label>`).join('') : '<span class="story-meta">项目暂无来源素材；可基于当前原稿或个人意图重写。</span>';
    const paragraphs = state.baseParagraphs || [];
    const formHtml = !preview && (!state.tasks.length || state.showNewForm) ? `<div class="sp-ai-form"><label>写作意图 / 角度<textarea data-ai-intent rows="2" placeholder="例如：提醒老用户核对续费价格，语气克制">${esc(f.intent)}</textarea></label><label>语气 <input data-ai-tone value="${esc(f.tone)}" placeholder="如：克制、信息密度高"></label><label>图片模式 <select data-ai-imagemode><option value="keep" ${f.imageMode === 'keep' ? 'selected' : ''}>保留原图及顺序（已有稿默认）</option><option value="recommend" ${f.imageMode === 'recommend' ? 'selected' : ''}>从可用图片中推荐</option><option value="none" ${f.imageMode === 'none' ? 'selected' : ''}>纯文字</option></select></label><fieldset><legend>目标渠道（默认只选当前）</legend>${channelChecks}</fieldset><fieldset><legend>参考当前稿</legend><label><input type="checkbox" data-ai-ignore-ref ${f.ignoreReference ? 'checked' : ''}> 忽略原稿，仅基于所选素材重新创作</label><small>${f.ignoreReference ? '将不发送当前稿正文' : (ctx ? `默认发送当前稿（${esc(CHANNELS[ctx.channel] || ctx.channel)} rev ${ctx.currentRev}）作为参考，跨平台改写保留原观点与表达` : '请先打开一条短帖')}</small></fieldset><fieldset><legend>本次发送的素材来源（不勾选则不发送素材）</legend>${sourceChecks}</fieldset>${paragraphs.length ? `<fieldset><legend>必留段落（逐段保留原文与顺序）</legend>${paragraphs.map((paragraph) => `<label><input type="checkbox" data-ai-lock value="${esc(paragraph.id)}" ${f.lockedParagraphIds.includes(paragraph.id) ? 'checked' : ''}> ${esc(paragraph.id)}：${esc(paragraph.text.slice(0, 80))}</label>`).join('')}</fieldset>` : ''}<p class="story-meta">先预览将发送的参考稿、来源摘录、可用图片与预计调用次数；确认前不调用模型。任何参数变化都会使旧预览失效。</p><button type="button" data-ai-preview>预览将发送内容</button> <button type="button" data-ai-close>关闭</button></div>` : '';
    const previewHtml = preview ? `<div class="sp-ai-preview"><h4>将发送给模型的内容（预览不调用模型）</h4><p>模型：<b>${esc(preview.model || preview.provider || '—')}</b> · 任务 ${preview.estimated.calls} 次 · 预留 Token 上界 ${preview.estimated.reservedTokens} · 费用未知</p>${renderReference(preview)}<p>事实：${preview.facts.map((fact) => `${esc(fact.factId)} ${esc(fact.text)}`).join('；') || '无事实（仅个人表达）'}</p><p>素材来源：${preview.sources.map((source) => esc(source.title || source.id)).join('；') || '未选择来源'}</p>${preview.blockers?.length ? `<ul>${preview.blockers.map((item) => `<li class="sp-blocker">阻断：${esc(item.message)}</li>`).join('')}</ul>` : ''}${preview.targets?.map((target) => `<small>${esc(CHANNELS[target.channel] || target.channel)}：${target.imagePool?.length || 0} 张可用图${target.blockedImages?.length ? `，${target.blockedImages.length} 张不可用（${target.blockedImages.map((image) => esc(image.code)).join('/')}）` : ''}</small>`).join(' ')}<br><button type="button" data-ai-generate ${preview.canGenerate ? '' : 'disabled'}>确认生成（${preview.estimated.calls} 次调用）</button> <button type="button" data-ai-edit>返回修改参数</button> <button type="button" data-ai-close>关闭</button></div>` : '';
    const pendingCount = state.tasks.filter((task) => (task.candidates || []).some((item) => item.state === 'pending')).length;
    const appliedCount = state.tasks.filter((task) => Boolean(task.adoption)).length;
    const details = state.tasks.map((task) => {
      const pending = (task.candidates || []).slice().reverse().find((item) => item.state === 'pending') || null;
      const applied = task.adoption ? ((task.candidates || []).find((item) => item.id === task.adoption.candidate_id) || (task.candidates || []).find((item) => item.state === 'applied')) : null;
      const blockers = pending ? pending.findings.filter((item) => item.severity === 'blocker') : [];
      const warnings = pending ? pending.findings.filter((item) => item.severity === 'warning') : [];
      const status = task.adoption ? '已采用' : (STATE_LABEL[task.state] || task.state);
      const appliedLabel = task.adoption ? ` <span class="sp-ai-applied">已采用 → rev ${esc(task.adoption.rev)}</span>` : '';
      const finalBody = task.adoption?.finalBody ?? applied?.payload?.body ?? ''; const originalBody = applied?.payload?.body ?? '';
      const appliedHtml = task.adoption && applied ? `<div class="sp-ai-applied"><small>最终采用稿（rev ${esc(task.adoption.rev)}）</small><pre class="library-snapshot">${esc(finalBody)}</pre> <button type="button" data-ai-open-variant="${esc(task.adoption.variant_id || task.adoption.variantId)}">打开该渠道稿</button><details class="sp-ai-original-candidate"><summary>AI 原始候选</summary><p>${esc(originalBody)}</p></details></div>` : '';
      const candidateHtml = pending ? `<div class="sp-ai-candidate">${state.applyTaskId === task.id && state.applyPreview ? renderApply(task, state.applyPreview) : `<p>${esc(pending.payload.body)}</p><small>话题：${esc((pending.payload.topics || []).join('、') || '无')} · 图片 ${pending.payload.images?.length || 0} 张 · 候选 rev ${pending.candidateRev}</small>${blockers.length ? `<ul>${blockers.map((item) => `<li class="sp-blocker">阻断：${esc(item.message)}</li>`).join('')}</ul>` : ''}${warnings.length ? `<ul>${warnings.map((item) => `<li>待核：${esc(item.message)}</li>`).join('')}</ul>` : ''}<button type="button" data-ai-preview-apply="${esc(task.id)}" data-candidate-rev="${pending.candidateRev}">对比并预览采用</button> <button type="button" data-ai-discard="${esc(task.id)}" data-candidate-rev="${pending.candidateRev}">丢弃候选</button>`}</div>` : '';
      const retryHtml = ['failed', 'cancelled', 'unknown'].includes(task.state) && !pending ? ` <button type="button" data-ai-retry="${esc(task.id)}" ${state.retryBusy ? 'disabled' : ''}>重试此版（新调用，可能重复计费）</button>` : '';
      return `<article class="sp-ai-task" data-task-id="${esc(task.id)}"><b>${esc(task.channelLabel)} · ${esc(status)}</b>${appliedLabel}${task.errorCode ? ` <small>${esc(task.errorCode)}</small>` : ''}<small> 批次 ${esc(String(task.batchId || '').slice(-6))} · ${task.batchCreatedAt ? esc(new Date(task.batchCreatedAt).toLocaleString()) : ''}</small>${['queued', 'running'].includes(task.state) ? ` <button type="button" data-ai-cancel="${esc(task.id)}">取消</button>` : ''}${retryHtml}${appliedHtml}${candidateHtml}</article>`;
    }).join('');
    const historyHtml = state.history.length ? `<div class="sp-ai-history"><button type="button" data-ai-history>${state.showHistory ? '收起生成历史' : `查看生成历史（${state.history.length} 批）`}</button>${state.showHistory ? `<ul>${state.history.map((batch) => `<li>${esc(new Date(batch.createdAt).toLocaleString())} · 批次 ${esc(String(batch.batchId).slice(-6))} · ${batch.tasks.map((task) => `${esc(CHANNELS[task.channel] || task.channel)}：${task.adoption ? `已采用 rev ${task.adoption.rev}` : esc(STATE_LABEL[task.state] || task.state)}`).join(' / ')}</li>`).join('')}</ul>` : ''}</div>` : '';
    host.innerHTML = `<section class="sp-ai-panel"><div class="sp-ai-head"><h4>AI 多平台改写（按需，关闭时不影响手写）</h4><button type="button" data-ai-close>收起</button></div>${!ctx ? '<p class="story-meta">请先新建或打开一条短帖。</p>' : formHtml}${previewHtml}${details || state.history.length ? `<div class="sp-ai-tasks"><h4>生成任务与候选（待采用 ${pendingCount} · 已采用 ${appliedCount}）</h4>${historyHtml}${details}<div class="sp-ai-task-actions"><button type="button" data-ai-refresh>刷新状态/历史</button> <button type="button" data-ai-new>＋ 新建生成</button></div></div>` : ''}</section>`;
  };
  const renderApply = (task, preview) => `<div class="sp-ai-apply-preview"><h4>采用预览：${esc(task.channelLabel)}</h4>${preview.targetChanged ? `<p class="sp-blocker">目标稿在生成后被人工修改。默认保留最新人工稿（即使正文为空也不会用候选回填）；可使用候选稿或对比后手动合并，均需明确确认。</p>` : ''}<pre class="library-snapshot">${esc(preview.merged.body)}</pre><small>话题：${esc((preview.merged.topics || []).join('、') || '无')} · 图片 ${preview.merged.images?.length || 0} 张 · 将写入目标当前修订 rev ${preview.target.currentRev} → 新 rev ${preview.target.currentRev + 1}</small><p class="story-meta">本次保留来源 ${preview.merged.sourceIds?.length || 0} 条：${esc((preview.sources || []).map((source) => source.title || source.id).join('；') || '无')}</p><div class="sp-ai-merge-choices"><b>人工修改后的合并方式：</b> <button type="button" data-ai-remerge="current" data-task-id="${esc(task.id)}" data-candidate-rev="${preview.candidateRev}" data-expected-rev="${preview.target.currentRev}">保留当前人工稿</button> <button type="button" data-ai-remerge="candidate" data-task-id="${esc(task.id)}" data-candidate-rev="${preview.candidateRev}" data-expected-rev="${preview.target.currentRev}">使用 AI 候选稿</button></div><label>对比后手动合并（可编辑下方文本后预览）：<textarea data-ai-manual-body rows="4">${esc(state.manualBody !== null && state.applyTaskId === task.id ? state.manualBody : (preview.merged.body || preview.candidatePayload?.body || ''))}</textarea></label><button type="button" data-ai-remerge-manual data-task-id="${esc(task.id)}" data-candidate-rev="${preview.candidateRev}" data-expected-rev="${preview.target.currentRev}">预览手动合并稿</button>${preview.blockers.length ? `<ul>${preview.blockers.map((item) => `<li class="sp-blocker">阻断：${esc(item.message)}</li>`).join('')}</ul>` : ''}${preview.requiredAcknowledgements.map((item) => `<label class="sp-ai-ack"><input type="checkbox" data-ai-ack value="${esc(item.riskKey)}"> ${esc(item.message)} <small>（需人工逐项确认）</small></label>`).join('')}<div><button type="button" data-ai-apply="${esc(task.id)}" data-candidate-rev="${preview.candidateRev}" data-expected-rev="${preview.target.currentRev}" data-merge-hash="${esc(preview.mergeHash)}" data-merge-strategy="${esc(preview.diff.mergeStrategy)}" ${preview.canApply && !state.applyPreviewStale ? '' : 'disabled'}>${state.applyPreviewStale ? '内容已修改，请先重新预览' : '确认采用并生成新修订'}</button> <button type="button" data-ai-preview-apply="${esc(task.id)}" data-candidate-rev="${preview.candidateRev}">重新预览</button></div></div>`;
  const handleEdit = (event) => {
    const target = event.target;
    if (target?.matches?.('[data-ai-manual-body]')) {
      state.manualBody = target.value;
      state.manualEditSeq += 1;
      if (state.applyPreview && state.applyTaskId) {
        state.applyPreviewStale = true;
        const applyButton = host.querySelector('[data-ai-apply]');
        if (applyButton) { applyButton.disabled = true; applyButton.textContent = '内容已修改，请先重新预览'; }
        const hint = host.querySelector('[data-ai-manual-stale]'); if (hint) hint.textContent = '手动合并稿已修改，旧预览已失效；请重新预览后再确认采用。';
      }
      return;
    }
    syncFormFromDom();
  };
  host.oninput = handleEdit;
  host.onchange = handleEdit;
  host.onclick = async (event) => {
    const button = event.target.closest('button'); if (!button) return; const d = button.dataset;
    try {
      if (Object.hasOwn(d, 'aiToggle')) { state.open = !state.open; if (state.open) await openPanel(); render(); return; }
      if (Object.hasOwn(d, 'aiClose')) { state.open = false; state.preview = null; state.previewInput = null; state.generateRequestId = null; state.generateBusy = false; state.batch = null; state.tasks = []; state.applyPreview = null; state.manualBody = null; state.applyPreviewStale = false; state.manualEditSeq += 1; clearInterval(state.polling); state.polling = null; render(); return; }
      if (Object.hasOwn(d, 'aiNew')) { state.showNewForm = true; state.showHistory = false; state.preview = null; state.previewInput = null; state.generateRequestId = null; state.applyPreview = null; state.applyTaskId = null; state.manualBody = null; state.applyPreviewStale = false; render(); return; }
      if (Object.hasOwn(d, 'aiHistory')) { state.showHistory = !state.showHistory; render(); return; }
      if (d.aiOpenVariant) { if (!(await ensureSaved())) return; await onApplied(d.aiOpenVariant); if (state.open) render(); return; }
      if (Object.hasOwn(d, 'aiEdit')) { state.preview = null; state.previewInput = null; state.generateRequestId = null; state.showNewForm = true; render(); return; }
      if (Object.hasOwn(d, 'aiPreview')) {
        syncFormFromDom(); if (!(await ensureSaved())) return; const ctx = getContext(); if (!ctx || !state.form) return;
        const f = state.form; if (!f.channels.length) { toast('请至少选择一个目标渠道', 'error'); return; }
        // 保存后可能产生新修订：参考稿冻结当前已保存修订。
        const latestCtx = getContext();
        const project = await api('short-posts/projects/' + encodeURIComponent(ctx.projectId));
        const targets = f.channels.map((channel) => { const existing = (project.variants || []).find((variant) => variant.channel === channel); return existing ? { channel, variantId: existing.id, baseRev: existing.currentRev } : { channel, variantId: null, baseRev: 0 }; });
        const input = { targets, intent: f.intent.trim(), tone: f.tone.trim(), imageMode: f.imageMode, ignoreReference: f.ignoreReference, lockedParagraphIds: f.lockedParagraphIds.filter(Boolean), sourceIds: f.sourceIds.filter((id) => state.sources.some((source) => source.id === id)) };
        if (!f.ignoreReference && latestCtx) { input.sourceVariantId = latestCtx.variantId; input.sourceRev = latestCtx.currentRev; }
        state.previewInput = { ...input, projectId: ctx.projectId }; state.preview = await post(`short-posts/projects/${encodeURIComponent(ctx.projectId)}/generation-preview`, input); state.baseParagraphs = state.preview.paragraphs || state.baseParagraphs; state.generateRequestId = crypto.randomUUID(); state.generateBusy = false; render(); return;
      }
      if (Object.hasOwn(d, 'aiGenerate')) {
        const ctx = getContext(); if (!ctx || !state.preview?.canGenerate || !state.previewInput || state.generateBusy) return;
        const { projectId, ...input } = state.previewInput;
        // 同一份预览确认使用同一幂等 requestId：按钮立即锁定；网络超时/响应丢失后再次点击只回放原批次，不重复计费。
        if (!state.generateRequestId) state.generateRequestId = crypto.randomUUID();
        const requestId = state.generateRequestId;
        state.generateBusy = true; button.disabled = true; button.textContent = '正在创建任务…';
        try {
          state.batch = await post(`short-posts/projects/${encodeURIComponent(ctx.projectId)}/generations`, { ...input, previewHash: state.preview.previewHash, requestId });
        } catch (error) { state.generateBusy = false; render(); throw error; }
        state.generateRequestId = null; state.generateBusy = false; state.showNewForm = false;
        state.preview = null; state.previewInput = null; state.applyPreview = null; state.manualBody = null; state.applyPreviewStale = false; render();
        // 通过项目生成历史恢复整批状态（后续采用一个平台后其余候选仍在，刷新/重开同样恢复）。
        await loadHistory(ctx.projectId); return;
      }
      if (Object.hasOwn(d, 'aiRefresh')) { await load(); return; }
      if (d.aiCancel) { await post(`short-posts/generations/${encodeURIComponent(d.aiCancel)}/cancel`, {}); await load(); return; }
      if (d.aiRetry) {
        if (state.retryBusy) return; state.retryBusy = true; button.disabled = true;
        try { await post(`short-posts/generations/${encodeURIComponent(d.aiRetry)}/retry`, { requestId: crypto.randomUUID() }); toast('已创建新的单版尝试'); await loadHistory(); }
        finally { state.retryBusy = false; render(); }
        return;
      }
      if (d.aiRemerge || Object.hasOwn(d, 'aiRemergeManual')) {
        // 用户点击后、任何异步操作之前立即占用统一请求序号：前置保存/查询乱序返回也不能覆盖最新策略选择。
        const mergeSeq = ++state.mergeRequestSeq;
        if (!(await ensureSaved())) return;
        if (mergeSeq !== state.mergeRequestSeq) return;
        const taskId = d.taskId; const task = state.details[taskId]; if (!task) return;
        let expectedRev = 0; if (task.targetVariantId) { const variant = await api('short-posts/variants/' + encodeURIComponent(task.targetVariantId)); expectedRev = variant.currentRev; }
        if (mergeSeq !== state.mergeRequestSeq) return;
        const isManual = Object.hasOwn(d, 'aiRemergeManual');
        const payload = { candidateRev: Number(d.candidateRev), expectedRev };
        if (isManual) { payload.mergeStrategy = 'manual'; payload.body = host.querySelector('[data-ai-manual-body]')?.value ?? state.manualBody ?? ''; state.manualBody = payload.body; } else payload.mergeStrategy = d.aiRemerge;
        const seqAtSend = state.manualEditSeq;
        const result = await post(`short-posts/generations/${encodeURIComponent(taskId)}/preview-apply`, payload);
        // 只有最后一次合并预览请求可以更新页面；旧策略/旧请求响应直接丢弃。
        if (mergeSeq !== state.mergeRequestSeq) return;
        // 迟到响应保护：请求期间手动输入已变化（seq 不同）则丢弃旧响应，绝不覆盖最新缓冲或让旧稿预览重新有效。
        if (isManual && state.manualEditSeq !== seqAtSend) {
          state.applyPreviewStale = true;
          const applyButton = host.querySelector('[data-ai-apply]'); if (applyButton) { applyButton.disabled = true; applyButton.textContent = '内容已修改，请先重新预览'; }
          const hint = host.querySelector('[data-ai-manual-stale]'); if (hint) hint.textContent = '手动合并稿已修改，旧预览已失效；请重新预览后再确认采用。';
          toast('手动合并稿在预览期间已修改，已丢弃旧预览；请重新预览最新内容', 'error'); return;
        }
        if (!isManual && state.manualEditSeq !== seqAtSend) { toast('输入已变化，已丢弃旧预览；请重新预览', 'error'); return; }
        state.applyPreview = result; state.applyTaskId = taskId; state.applyPreviewStale = false; state.manualBody = payload.mergeStrategy === 'manual' ? result.merged.body : null; render(); return;
      }
      if (d.aiPreviewApply) {
        const mergeSeq = ++state.mergeRequestSeq;
        if (!(await ensureSaved())) return;
        if (mergeSeq !== state.mergeRequestSeq) return;
        const task = state.details[d.aiPreviewApply]; if (!task) return;
        let expectedRev = 0; if (task.targetVariantId) { const variant = await api('short-posts/variants/' + encodeURIComponent(task.targetVariantId)); expectedRev = variant.currentRev; }
        if (mergeSeq !== state.mergeRequestSeq) return;
        const seqAtSend = state.manualEditSeq;
        const result = await post(`short-posts/generations/${encodeURIComponent(d.aiPreviewApply)}/preview-apply`, { candidateRev: Number(d.candidateRev), expectedRev });
        if (mergeSeq !== state.mergeRequestSeq) return;
        if (state.manualEditSeq !== seqAtSend) { toast('输入已变化，已丢弃旧预览；请重新预览', 'error'); return; }
        state.applyPreview = result; state.applyTaskId = d.aiPreviewApply; state.manualBody = null; state.applyPreviewStale = false; render(); return;
      }
      if (d.aiDiscard) { await post(`short-posts/generations/${encodeURIComponent(d.aiDiscard)}/discard`, { candidateRev: Number(d.candidateRev) }); toast('候选已丢弃，用量与历史保留'); await load(); return; }
      if (d.aiApply) {
        if (state.applyPreviewStale) { toast('手动合并稿已修改，请先重新预览手动合并稿后再确认采用', 'error'); return; }
        if (!(await ensureSaved())) return; const acks = [...host.querySelectorAll('[data-ai-ack]:checked')].map((input) => input.value);
        const strategy = state.applyPreview?.diff?.mergeStrategy || d.mergeStrategy || 'candidate'; const applyPayload = { requestId: crypto.randomUUID(), candidateRev: Number(d.candidateRev), expectedRev: Number(d.expectedRev), mergeHash: d.mergeHash, acknowledgements: acks, mergeStrategy: strategy }; if (strategy === 'manual') applyPayload.body = state.manualBody ?? state.applyPreview?.merged?.body ?? ''; const result = await post(`short-posts/generations/${encodeURIComponent(d.aiApply)}/apply`, applyPayload);
        const projectIdForHistory = state.details[d.aiApply]?.projectId || getContext()?.projectId || state.projectId;
        toast(`已采用候选，生成 ${CHANNELS[result.channel] || result.channel} rev ${result.rev}`);
        // 采用单个平台后不关闭面板、不清空批次：刷新生成历史，其他平台候选（待采用/已采用/失败）继续可操作。
        state.applyPreview = null; state.applyTaskId = null; state.manualBody = null; state.applyPreviewStale = false; state.manualEditSeq += 1; state.mergeRequestSeq += 1;
        await loadHistory(projectIdForHistory);
        await onApplied(result.variantId);
        if (state.open) render();
        return;
      }
    } catch (error) { toast(error.message, 'error'); if (['PREVIEW_STALE', 'TARGET_CHANGED', 'CANDIDATE_CHANGED', 'SOURCE_CHANGED', 'RETRY_REQUIRES_PREVIEW'].includes(error.code)) { state.applyPreview = null; state.applyTaskId = null; if (error.code === 'SOURCE_CHANGED' || error.code === 'RETRY_REQUIRES_PREVIEW') { state.preview = null; state.previewInput = null; } await load(); } }
  };
  render();
}
