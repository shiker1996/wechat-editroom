import { request } from '../core/http.js';
import { escapeHtml as esc, toast } from '../core/ui.js';
import { guardDraftTransition } from '../core/short-post-session.js';
import { mountShortPostGeneration } from './short-post-generation.js';

const api = (path, options = {}) => request('/api/' + path, options);
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });
const CHANNELS = { toutiao_micro: '微头条', weibo: '微博', x: 'X' };
const time = (value) => (value ? new Date(value).toLocaleString() : '—');

export default async function loadShortPosts() {
  const root = document.getElementById('short-post-panel');
  if (!root) return;
  let state = { projects: [], current: null, revisions: [], check: null, lastExport: null, exportText: '', dirty: false, saving: false, savePromise: null, saveTimer: null, editSeq: 0, draft: { body: '', topicsText: '', images: [] } };
  root.innerHTML = `<div class="small-post-layout"><aside><div class="small-post-new"><select id="sp-channel"><option value="toutiao_micro">微头条</option><option value="weibo">微博</option><option value="x">X</option></select><button type="button" id="sp-create">新建空白短帖</button></div><div id="sp-list"></div></aside><main id="sp-editor"><p class="story-meta">选择或新建一条短帖。</p></main></div><div id="sp-ai-host" class="sp-ai-host"></div>`;
  const el = (selector) => root.querySelector(selector);
  const draftFromCurrent = () => { const rev = state.current.revision; state.draft = { body: rev.body || '', topicsText: (rev.topics || []).join(', '), images: (rev.images || []).map((image) => ({ ...image })) }; };
  const updateStatus = (text) => { const node = el('#sp-status'); if (node) node.textContent = text; };
  const loadProjects = async () => {
    const data = await api('short-posts/projects?limit=50'); state.projects = data.items || [];
    el('#sp-list').innerHTML = state.projects.length ? state.projects.map((project) => `<article class="tracked-event-row"><div><strong>${esc(project.label || '未命名短帖')}</strong><small>${project.channels.map((channel) => `${esc(CHANNELS[channel.channel])} rev ${channel.currentRev}${channel.pendingReview ? ' · 待复核 ' + channel.pendingReview : ''}`).join(' / ')} · ${time(project.updatedAt)}</small></div></article>`).join('') : '<p class="story-meta">还没有短帖，先新建一条空白稿。</p>';
    root.querySelectorAll('#sp-list article').forEach((article, index) => article.addEventListener('click', () => switchVariant(state.projects[index].channels[0]?.id)));
  };
  const renderEditor = () => {
    const variant = state.current; if (!variant) { el('#sp-editor').innerHTML = '<p class="story-meta">选择或新建一条短帖。</p>'; return; }
    const check = state.check; const rev = variant.currentRev;
    const findingHtml = check ? `${(check.blockers || []).map((item) => `<li class="sp-blocker">阻断：${esc(item.message)}</li>`).join('')}${(check.warnings || []).filter((item) => !item.requiresAcknowledgement).map((item) => `<li>提示：${esc(item.message)}</li>`).join('')}${(check.warnings || []).filter((item) => item.requiresAcknowledgement).map((item) => `<li><label><input type="checkbox" data-sp-ack value="${esc(item.code)}"> ${esc(item.message)} <small>（需人工确认）</small></label></li>`).join('')}` : '';
    const images = state.draft.images || [];
    const imagesHtml = images.length ? images.map((image, index) => `<figure class="sp-image-item"><img src="/api/library/assets/${encodeURIComponent(image.blobId || '')}/file" alt="${esc(image.alt || '')}" loading="lazy"><figcaption>${esc(image.caption || '无图注')} <small>#${esc(image.materialId)} rev ${esc(image.revision)}</small></figcaption><div><button type="button" data-img-action="first" data-index="${index}">设为首图</button> <button type="button" data-img-action="up" data-index="${index}">上移</button> <button type="button" data-img-action="down" data-index="${index}">下移</button> <button type="button" data-img-action="remove" data-index="${index}">移除</button></div></figure>`).join('') : '<p class="story-meta">暂无图片。可在素材中心交付授权图片到本渠道稿后重新打开。</p>';
    const previewText = check?.render?.text ?? state.draft.body;
    const revHistory = state.revisions.length ? state.revisions.map((item) => `<li>rev ${item.rev} · ${esc(item.editKind)} · ${time(item.createdAt)} ${item.rev === variant.currentRev ? '（当前）' : `<button type="button" data-sp-restore="${item.rev}">恢复为新修订</button>`}</li>`).join('') : '<li class="story-meta">暂无历史</li>';
    el('#sp-editor').innerHTML = `<div class="small-post-head"><div><span class="kicker">${esc(variant.channelLabel)} · rev ${variant.currentRev}${variant.project ? ' · ' + esc(variant.project.label) : ''} · <span id="sp-status">${state.dirty ? '有未保存修改' : '已保存'}</span></span></div><div><select id="sp-add-channel"><option value="">+ 复制到其他渠道</option>${Object.entries(CHANNELS).filter(([key]) => key !== variant.channel).map(([key, label]) => `<option value="${key}">${esc(label)}</option>`).join('')}</select></div></div>
      <div class="small-post-channels">${(variant.project?.variants || []).map((item) => `<button type="button" data-sp-open="${item.id}" class="${item.id === variant.id ? 'active' : ''}">${esc(item.channelLabel)} · rev ${item.currentRev}</button>`).join('')}</div>
      <div class="small-post-grid"><div><label>正文（停止输入约 800ms 自动保存；零图片、零标题也可保存）<textarea id="sp-body" rows="12" placeholder="直接输入或粘贴短文…">${esc(state.draft.body)}</textarea></label><label>话题（逗号分隔，正文中已有则不重复追加）<input id="sp-topics" value="${esc(state.draft.topicsText)}"></label><div class="small-post-actions"><button type="button" id="sp-save">立即保存</button><button type="button" id="sp-check">保存并检查</button><button type="button" id="sp-export-copy">复制最终文本</button><button type="button" id="sp-export-images">下载全部图片</button><button type="button" id="sp-export-zip">下载正文+图片 ZIP</button></div><div id="sp-result">${check ? `<section><h4>检查结果（修订 ${check.rev} · ${esc(check.checkHash.slice(0, 16))}…）</h4><ul>${findingHtml}</ul><p class="story-meta">${check.blockers.length ? '存在阻断项，不能导出。' : '可导出；带“需人工确认”的提示必须逐项勾选。'}</p></section>` : ''}${state.exportText ? `<section><h4>最终复制文本（与 post.txt 一致）</h4><pre class="library-snapshot" id="sp-export-text">${esc(state.exportText)}</pre><button type="button" id="sp-copy">复制文本</button></section>` : ''}${state.lastExport ? `<section><h4>最近导出 ${esc(state.lastExport.exportId)} · ${esc(state.lastExport.mode)}</h4><p><a href="/api/short-posts/exports/${encodeURIComponent(state.lastExport.exportId)}/download">下载${state.lastExport.mode === 'copy' ? '文本' : ' ZIP'}</a> ${state.lastExport.images?.map((image) => `<a href="/api/short-posts/exports/${encodeURIComponent(state.lastExport.exportId)}/images/${image.order}">下载图片 ${image.order + 1}</a>`).join(' ')}</p></section>` : ''}</div></div>
      <div class="small-post-side"><section><h4>手机宽度预览（仅模拟排版）</h4><div class="sp-phone-preview"><p>${esc(previewText).replace(/\n/g, '<br>')}</p>${images.map((image) => `<img src="/api/library/assets/${encodeURIComponent(image.blobId || '')}/file" alt="${esc(image.alt || '')}">`).join('')}</div></section><section><h4>图片（${images.length}）</h4>${imagesHtml}</section><section><h4>历史版本</h4><ul class="sp-history">${revHistory}</ul></section></div></div>`;
    el('#sp-body').oninput = (event) => { state.draft.body = event.target.value; markDirty(); };
    el('#sp-topics').oninput = (event) => { state.draft.topicsText = event.target.value; markDirty(); };
    el('#sp-save').onclick = () => saveNow();
    el('#sp-check').onclick = () => checkCurrent();
    el('#sp-export-copy').onclick = () => exportCurrent('copy');
    el('#sp-export-images').onclick = () => exportCurrent('images');
    el('#sp-export-zip').onclick = () => exportCurrent('bundle');
    el('#sp-copy')?.addEventListener('click', copyText);
    el('#sp-add-channel').onchange = async (event) => { if (event.target.value) await addChannel(event.target.value); };
    root.querySelectorAll('[data-sp-open]').forEach((button) => button.addEventListener('click', () => switchVariant(button.dataset.spOpen)));
    root.querySelectorAll('[data-img-action]').forEach((button) => button.addEventListener('click', () => moveImage(button.dataset.imgAction, Number(button.dataset.index))));
    root.querySelectorAll('[data-sp-restore]').forEach((button) => button.addEventListener('click', () => restoreRevision(Number(button.dataset.spRestore))));
  };
  const markDirty = () => {
    state.dirty = true; state.editSeq += 1; state.check = null; state.lastExport = null; state.exportText = '';
    updateStatus('有未保存修改，约 800ms 后自动保存…');
    clearTimeout(state.saveTimer); state.saveTimer = setTimeout(() => { flushSave().catch((error) => updateStatus('自动保存失败：' + error.message + '（本地编辑已保留）')); }, 800);
  };
  const flushSave = async () => {
    clearTimeout(state.saveTimer); state.saveTimer = null;
    if (state.savePromise) await state.savePromise;
    if (!state.current || !state.dirty) return state.current;
    if (state.saving) return state.savePromise;
    state.saving = true; const seq = state.editSeq; const snapshot = { body: state.draft.body, topics: state.draft.topicsText.split(/[,，]/).map((item) => item.trim()).filter(Boolean), images: state.draft.images };
    updateStatus('保存中…');
    state.savePromise = (async () => {
      try {
        const result = await api('short-posts/variants/' + encodeURIComponent(state.current.id), { method: 'PUT', body: JSON.stringify({ expectedRev: state.current.currentRev, ...snapshot }) });
        if (seq === state.editSeq) { state.current = result.variant || state.current; state.dirty = false; state.editSeq += 1; updateStatus('已保存 rev ' + state.current.currentRev); }
        else { // 旧请求返回时已有新输入：保留本地缓冲，不覆盖，继续排队保存。
          state.current = result.variant || state.current; state.dirty = true; clearTimeout(state.saveTimer); state.saveTimer = setTimeout(() => { flushSave().catch((error) => updateStatus('自动保存失败：' + error.message)); }, 100);
        }
        return state.current;
      } catch (error) {
        state.dirty = true; updateStatus('保存失败（本地编辑已保留）：' + error.message + (error.code === 'REVISION_CONFLICT' ? '；请刷新对比，当前服务端 rev ' + error.currentRev : ''));
        throw error;
      } finally { state.saving = false; state.savePromise = null; }
    })();
    return state.savePromise;
  };
  // 明确布尔语义：首次进入 state.current 为 null 时必须允许新建/打开，不得把“无草稿可保存”当成失败。
  const ensureSaved = async () => {
    const guard = await guardDraftTransition({ hasCurrentDraft: Boolean(state.current), isDirty: () => state.dirty, flushSave });
    if (guard.ok) return true;
    if (guard.reason === 'still_dirty') toast('正文仍有未保存修改，请重试保存', 'error');
    else if (guard.reason === 'save_failed') toast('保存失败，未执行后续操作：' + guard.error.message, 'error');
    return false;
  };
  const loadVariant = async (id) => { state.current = await api('short-posts/variants/' + encodeURIComponent(id)); draftFromCurrent(); state.revisions = (await api(`short-posts/variants/${encodeURIComponent(id)}/revisions`)).items || []; state.check = null; state.lastExport = null; state.exportText = ''; state.dirty = false; renderEditor(); };
  const switchVariant = async (id) => { try { if (!(await ensureSaved())) return; await loadVariant(id); } catch (error) { toast(error.message, 'error'); } };
  const saveNow = async () => { try { const result = await flushSave(); toast(state.dirty ? '仍有未保存修改' : '已保存 rev ' + result.currentRev); } catch {} };
  const checkCurrent = async () => { if (!(await ensureSaved())) return; const variant = state.current; try { state.check = await post(`short-posts/variants/${encodeURIComponent(variant.id)}/check`, {}); state.lastExport = null; state.exportText = ''; renderEditor(); } catch (error) { toast(error.message, 'error'); } };
  const exportCurrent = async (mode) => {
    if (!(await ensureSaved())) return; const variant = state.current;
    try {
      if (!state.check || state.check.rev !== variant.currentRev) state.check = await post(`short-posts/variants/${encodeURIComponent(variant.id)}/check`, {});
      const acks = [...root.querySelectorAll('[data-sp-ack]:checked')].map((input) => input.value);
      const result = await post(`short-posts/variants/${encodeURIComponent(variant.id)}/exports`, { requestId: crypto.randomUUID(), expectedRev: variant.currentRev, checkHash: state.check.checkHash, mode, acknowledgements: acks });
      state.lastExport = result;
      if (mode === 'copy') state.exportText = result.text;
      else { const anchor = document.createElement('a'); anchor.href = `/api/short-posts/exports/${encodeURIComponent(result.exportId)}/download`; anchor.download = ''; anchor.click(); }
      toast(mode === 'copy' ? '已生成最终文本；点击“复制文本”后才会记为已复制' : '已生成导出包并开始下载');
      renderEditor();
    } catch (error) { if (['CHECK_STALE', 'REVISION_CONFLICT', 'ACKNOWLEDGEMENT_REQUIRED', 'DELIVERY_BLOCKED'].includes(error.code)) { toast(error.message + (error.code === 'ACKNOWLEDGEMENT_REQUIRED' ? '：请逐项勾选人工确认' : '，请重新检查'), 'error'); if (error.code !== 'ACKNOWLEDGEMENT_REQUIRED') { state.check = null; renderEditor(); } } else toast(error.message, 'error'); }
  };
  const copyText = async () => { try { await navigator.clipboard.writeText(state.exportText); if (state.lastExport?.exportId) await post(`short-posts/exports/${encodeURIComponent(state.lastExport.exportId)}/copied`, {}); toast('已复制最终文本'); } catch { toast('浏览器剪贴板不可用，请手动选择复制（未记已复制）', 'error'); } };
  const moveImage = (action, index) => {
    const images = state.draft.images; if (!images[index]) return;
    if (action === 'remove') images.splice(index, 1);
    else if (action === 'first') images.unshift(images.splice(index, 1)[0]);
    else if (action === 'up' && index > 0) [images[index - 1], images[index]] = [images[index], images[index - 1]];
    else if (action === 'down' && index < images.length - 1) [images[index + 1], images[index]] = [images[index], images[index + 1]];
    markDirty(); renderEditor();
  };
  const restoreRevision = async (rev) => {
    if (!(await ensureSaved())) return;
    try { const result = await post(`short-posts/variants/${encodeURIComponent(state.current.id)}/restore`, { expectedRev: state.current.currentRev, rev }); state.current = result.variant; draftFromCurrent(); state.revisions = (await api(`short-posts/variants/${encodeURIComponent(state.current.id)}/revisions`)).items || []; state.check = null; state.lastExport = null; state.exportText = ''; state.dirty = false; renderEditor(); toast('已恢复为 rev ' + state.current.currentRev); } catch (error) { toast(error.message, 'error'); }
  };
  const addChannel = async (channel) => {
    if (!(await ensureSaved())) return;
    try { const result = await post(`short-posts/projects/${encodeURIComponent(state.current.projectId)}/variants`, { channel, fromVariantId: state.current.id, fromRev: state.current.currentRev, requestId: crypto.randomUUID() }); await loadVariant(result.variant.id); await loadProjects(); toast('已创建独立渠道稿 ' + result.variant.channelLabel); } catch (error) { toast(error.message, 'error'); }
  };
  mountShortPostGeneration(el('#sp-ai-host'), {
    getContext: () => state.current ? { projectId: state.current.projectId, variantId: state.current.id, channel: state.current.channel, currentRev: state.current.currentRev } : null,
    ensureSaved,
    onApplied: async (variantId) => { if (!(await ensureSaved())) return false; await loadVariant(variantId); await loadProjects(); return true; },
  });
  // 内容工作台（第六阶段）按原始 variant ID 回到短帖编辑器；统一走草稿保存守卫，保留未保存内容。
  window.openShortPostVariant = async (variantId) => { if (!(await ensureSaved())) return false; try { await loadVariant(variantId); await loadProjects(); return true; } catch (error) { toast(error.message, 'error'); return false; } };
  root.querySelector('#sp-create').onclick = async () => { if (!(await ensureSaved())) return; try { const result = await post('short-posts/projects', { channel: el('#sp-channel').value, label: '', body: '', requestId: crypto.randomUUID() }); await loadProjects(); await loadVariant(result.variant.id); } catch (error) { toast(error.message, 'error'); } };
  const refresh = document.getElementById('short-post-refresh'); if (refresh) refresh.onclick = () => loadProjects();
  await loadProjects();
}
