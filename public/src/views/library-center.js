import { request } from '../core/http.js';
import { escapeHtml as esc, toast } from '../core/ui.js';

const api = (path, options = {}) => request('/api/' + path, options);
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });
const time = (value) => (value ? new Date(value).toLocaleString() : '—');
const ROLE_LABELS = { evidence: '证据/事实依据', background: '背景', opinion: '个人观点', counter: '反证', reference_image: '参考图片', illustration: '可交付插图' };

export default async function loadLibraryCenter() {
  const root = document.getElementById('library-center-panel');
  if (!root) return;
  let state = { q: '', kind: '', state: '', itemId: null, deliveryIds: new Set(), deliveryMaterials: [], targets: [], deliveryPayload: null, deliveryPreview: null, targetView: null };
  root.innerHTML = `<section class="library-center">
    <div class="tracked-events-tools"><input id="lib-q" type="search" placeholder="搜索素材标题、摘录或版本内容"><select id="lib-kind"><option value="">全部类型</option><option value="text">文字</option><option value="link">链接</option><option value="event">事件卡</option><option value="report">研究报告</option><option value="hotspot">热点</option><option value="image">图片</option></select><select id="lib-state"><option value="">未归档</option><option value="archived">已归档</option></select><button type="button" data-lib-action="search">搜索</button><button type="button" data-lib-action="reviews">待复核</button></div>
    <div id="lib-delivery-bar" class="library-delivery-bar"><span>已选 <b id="lib-selected-count">0</b> 条素材</span><button type="button" data-lib-action="delivery-open">交付所选到作品</button><button type="button" data-lib-action="delivery-clear">清空选择</button><small>选择素材 → 选文章草稿或图文故事板 → 设置用途/角色/图注 → 预览授权及风险 → 确认交付 → 查看目标作品中的素材。</small></div>
    <div id="lib-delivery-panel"></div><div id="lib-target-view"></div>
    <div class="library-grid"><div><div id="lib-list"></div><div class="library-create"><h4>记一条文字或链接</h4><input id="lib-title" placeholder="标题"><textarea id="lib-body" rows="2" placeholder="正文 / 链接说明"></textarea><input id="lib-url" placeholder="链接 URL（仅登记，不自动抓取）"><div><button type="button" data-lib-action="create-text">保存文字</button><button type="button" data-lib-action="create-link">保存链接</button></div></div><div class="library-create"><h4>上传本地图片（JPEG/PNG/WebP，≤20 MiB）</h4><input id="lib-file" type="file" accept="image/png,image/jpeg,image/webp"><input id="lib-caption" placeholder="图片说明/图注"><label>授权 <select id="lib-rights"><option value="unknown">未知/仅参考</option><option value="self_owned">自有</option><option value="authorized">已授权</option></select></label><button type="button" data-lib-action="upload">上传并收藏</button><small>相同字节只存一份文件，每次上传独立记录授权。</small></div></div>
      <aside id="lib-detail" class="tracked-events-detail"><p class="story-meta">选择素材查看版本、来源、权利、引用与复核。</p></aside></div></section>`;
  const el = (selector) => root.querySelector(selector);
  const renderDeliveryBar = () => {
    const count = el('#lib-selected-count'); if (count) count.textContent = String(state.deliveryIds.size);
    const button = root.querySelector('[data-lib-action="delivery-open"]'); if (button) button.disabled = state.deliveryIds.size === 0;
  };
  const loadList = async () => {
    const params = new URLSearchParams({ limit: '50' });
    if (state.q) params.set('q', state.q); if (state.kind) params.set('kind', state.kind); if (state.state) params.set('state', state.state);
    const data = await api('library/items?' + params);
    el('#lib-list').innerHTML = `<p class="story-meta">共 ${data.total} 条${data.nextCursor ? '（显示前 50 条，可用搜索/类型缩小范围）' : ''}</p>${data.items.map((item) => `<article class="tracked-event-row"><div><label class="library-select"><input type="checkbox" data-lib-select="${item.id}" ${state.deliveryIds.has(item.id) ? 'checked' : ''}> 选入交付</label><button type="button" class="text-button" data-lib-open="${item.id}"><strong>${esc(item.title)}</strong></button><small>#${item.id} · ${esc(item.kind)} · rev ${item.currentRev} · ${esc(item.evidenceLevel)} · 权利 ${esc(item.rights?.status || 'unknown')}${item.favorite ? ' · 收藏' : ''}${item.archived ? ' · 已归档' : ''}</small><small>${esc((item.excerpt || '').slice(0, 180))}</small></div></article>`).join('') || '<p class="story-meta">暂无符合条件的素材。</p>'}`;
    renderDeliveryBar();
  };
  const loadReviews = async () => {
    const data = await api('library/reviews?status=open&limit=100');
    el('#lib-list').innerHTML = `<p class="story-meta">待复核 ${data.items.length} 项。事实更正、报告失效、权利到期只生成复核提示，不自动改写历史清单。</p>${data.items.map((review) => `<article class="tracked-event-row"><div><strong>${esc(review.reason)}</strong><small>素材 #${review.material_id} · 清单 ${esc(review.manifest_id || '—')} · 目标 ${esc(review.target_kind || '')} ${esc(review.target_id || '')} · 风险 ${esc(review.risk)}</small><button type="button" data-lib-resolve="${review.id}" data-action="keep_historical">保留历史</button> <button type="button" data-lib-resolve="${review.id}" data-action="replace">标记替换</button> <button type="button" data-lib-resolve="${review.id}" data-action="dismissed">标记无关</button></div></article>`).join('') || '<p class="story-meta">暂无待复核项。</p>'}`;
  };
  const open = async (id) => {
    state.itemId = id;
    const item = await api('library/items/' + id);
    const revision = item.revision || {};
    const origins = (item.origins || []).map((origin) => `${origin.origin_kind}:${origin.origin_id}@${origin.origin_rev}`).join(' · ');
    el('#lib-detail').innerHTML = `<header class="tracked-detail-head"><div><span class="kicker">#${item.id} · ${esc(item.kind)} · rev ${item.currentRev} · rowVersion ${item.rowVersion}</span><h3>${esc(revision.title)}</h3></div><div class="tracked-event-actions"><button type="button" data-lib-patch="favorite" data-id="${item.id}" data-version="${item.rowVersion}">${item.favorite ? '取消收藏' : '收藏'}</button><button type="button" data-lib-patch="archived" data-id="${item.id}" data-version="${item.rowVersion}">${item.archived ? '恢复' : '归档'}</button></div></header>
      <p>${esc(revision.excerpt || '')}</p><p class="story-meta">证据等级：${esc(revision.evidenceLevel)} · 版本创建 ${time(revision.createdAt)}${revision.isHistorical ? ' · 历史版本（只读）' : ''}${revision.blobId ? ' · 文件 blob ' + esc(revision.blobId) : ''}</p>
      <section><h4>来源与快照</h4><p class="story-meta">${esc(origins || '无来源记录')}</p><pre class="library-snapshot">${esc(JSON.stringify(revision.snapshot || {}, null, 2).slice(0, 4000))}</pre></section>
      <section><h4>权利记录（独立于文件与素材）</h4><p>当前状态：<b>${esc(item.currentRights?.status || 'unknown')}</b> · 可交付 ${item.currentRights?.deliverable ? '是' : '否'}${item.currentRights?.valid_until ? ' · 有效至 ' + time(item.currentRights.valid_until) : ''}</p>${(item.rights || []).map((right) => `<p class="story-meta">${esc(right.status)} · ${esc(right.scope || '')} · ${esc(right.attribution || '')}${right.valid_until ? ' · 至 ' + time(right.valid_until) : ''}</p>`).join('')}</section>
      <section><h4>所属素材集与使用</h4><p class="story-meta">${(item.sets || []).map((set) => `素材集 #${set.id} ${esc(set.title)}（rev ${set.current_rev}）`).join(' · ') || '尚未加入素材集'}</p><button type="button" data-lib-usage="${item.id}">查询使用记录</button><div id="lib-usage"></div></section>
      <section><h4>追加内容版本</h4><input id="lib-new-title" value="${esc(revision.title)}"><textarea id="lib-new-excerpt" rows="2">${esc(revision.excerpt || '')}</textarea><button type="button" data-lib-revise="${item.id}" data-base-rev="${item.currentRev}">保存为新版本</button><small>旧版本只读保留，已引用旧版本的交付清单不被改写。</small></section>`;
  };
  const renderDeliveryResult = () => {
    const preview = state.deliveryPreview; if (!preview) { el('#lib-delivery-result').innerHTML = ''; return; }
    const blockers = (preview.blockers || []).map((item) => `<li>阻断：素材 #${item.materialId} rev ${item.revision} · ${esc(item.code)} · ${esc(item.message)}</li>`).join('');
    const warnings = (preview.warnings || []).map((item) => `<li>提示：素材 #${item.materialId} · ${esc(item.message)}</li>`).join('');
    const ok = preview.canConfirm ? `<p><b>预览通过</b>：将写入 ${esc(preview.targetKindLabel || preview.target.kind)}「${esc(preview.targetTitle || preview.target.id)}」当前修订 ${esc(preview.target.revision)}。</p><button type="button" data-lib-action="delivery-confirm">确认交付（写入目标作品）</button>` : '<p><b>存在阻断项，不能交付。</b>请调整选择、补充授权或更换素材后重新预览。</p>';
    el('#lib-delivery-result').innerHTML = `<div class="library-preview"><h4>交付预览</h4><ul>${blockers}${warnings}</ul>${ok}</div>`;
  };
  const openDeliveryPanel = async () => {
    if (!state.deliveryIds.size) { toast('请先勾选至少一条素材', 'error'); return; }
    state.deliveryMaterials = await Promise.all([...state.deliveryIds].map((id) => api('library/items/' + id)));
    state.targets = (await api('library/targets')).items || [];
    state.deliveryPreview = null; state.deliveryPayload = null;
    const option = (target, index) => `<option value="${index}">${esc(target.kindLabel)}：${esc(target.title)}（ID ${esc(target.id)} · rev ${esc(target.revision)}）</option>`;
    el('#lib-delivery-panel').innerHTML = `<div class="library-delivery-form"><h4>交付所选素材到作品</h4>${state.targets.length ? `<label>目标作品 <select id="lib-delivery-target">${state.targets.map(option).join('')}</select></label>` : '<p class="story-meta">暂无可绑定文章草稿或图文故事板；请先在文章/图文流程创建草稿。</p>'}${state.targets.length ? state.deliveryMaterials.map((item) => { const kind = item.kind; const fallbackRole = kind === 'image' ? 'illustration' : (kind === 'event' || kind === 'report') ? 'evidence' : kind === 'text' ? 'opinion' : 'background'; return `<div class="library-delivery-item" data-delivery-material="${item.id}"><b>${esc(item.revision.title)}</b> <small>#${item.id} rev ${item.currentRev} · ${esc(kind)} · 权利 ${esc(item.currentRights?.status || 'unknown')}</small><label>角色 <select data-delivery-role>${Object.entries(ROLE_LABELS).map(([value, label]) => `<option value="${value}" ${value === fallbackRole ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label><label>图注 <input data-delivery-caption value="${esc(item.revision.snapshot?.caption || '')}" placeholder="仅插图/图片使用"></label></div>`; }).join('') + '<button type="button" data-lib-action="delivery-preview">预览授权与风险</button>' : ''}<div id="lib-delivery-result"></div></div>`;
    el('#lib-delivery-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  const collectDeliveryPayload = () => {
    const index = Number(el('#lib-delivery-target')?.value); const target = state.targets[index]; if (!target) { toast('请选择目标作品', 'error'); return; }
    const items = [...root.querySelectorAll('[data-delivery-material]')].map((row) => ({ materialId: Number(row.dataset.deliveryMaterial), revision: state.deliveryMaterials.find((item) => item.id === Number(row.dataset.deliveryMaterial)).currentRev, role: row.querySelector('[data-delivery-role]').value, caption: row.querySelector('[data-delivery-caption]').value.trim() }));
    return { target: { kind: target.kind, id: target.id, revision: target.revision }, items };
  };
  const invalidateDeliveryPreview = (message = '交付参数已变化，请重新预览后再确认交付。') => {
    if (!state.deliveryPreview && !state.deliveryPayload) return;
    state.deliveryPayload = null; state.deliveryPreview = null;
    const result = el('#lib-delivery-result'); if (result) result.innerHTML = `<p class="story-meta">${esc(message)}</p>`;
  };
  const closeDeliveryForSelectionChange = () => {
    const panel = el('#lib-delivery-panel'); const hadPanel = Boolean(panel && panel.innerHTML.trim());
    state.deliveryPayload = null; state.deliveryPreview = null; state.deliveryMaterials = []; state.targets = [];
    if (hadPanel) panel.innerHTML = '<p class="story-meta">素材选择已变化，旧交付面板与预览已关闭，请重新点击“交付所选到作品”并重新预览。</p>';
  };
  const previewDelivery = async () => {
    const payload = collectDeliveryPayload(); if (!payload) return;
    const preview = await post('library/selections/preview', payload);
    state.deliveryPayload = payload; state.deliveryPreview = preview; renderDeliveryResult();
  };
  const confirmDelivery = async () => {
    if (!state.deliveryPreview?.canConfirm || !state.deliveryPayload) return;
    const checkedIds = [...root.querySelectorAll('[data-lib-select]:checked')].map((input) => Number(input.dataset.libSelect)).sort((a, b) => a - b);
    const previewedIds = state.deliveryPayload.items.map((item) => Number(item.materialId)).sort((a, b) => a - b);
    if (JSON.stringify(checkedIds) !== JSON.stringify(previewedIds)) {
      closeDeliveryForSelectionChange(); toast('素材选择已变化，旧交付面板已关闭，请重新选择并预览', 'error'); return;
    }
    const currentPayload = collectDeliveryPayload();
    if (!currentPayload || JSON.stringify(currentPayload) !== JSON.stringify(state.deliveryPayload)) {
      invalidateDeliveryPreview('目标、角色或图注已在预览后变化，旧预览已失效，请重新预览。');
      toast('交付参数已变化，请重新预览', 'error'); return;
    }
    const result = await post('library/selections', { ...state.deliveryPayload, requestId: crypto.randomUUID(), previewHash: state.deliveryPreview.previewHash });
    const manifest = result.manifest; state.lastManifest = manifest;
    const target = state.deliveryPayload.target;
    el('#lib-delivery-result').innerHTML = `<div class="library-preview"><h4>交付已绑定</h4><p>清单 <b>${esc(manifest.id)}</b> · 状态 ${esc(manifest.status)} · 使用记录 adopted · 绑定后目标修订 ${esc(manifest.boundTargetRevision || '—')}</p><p>${esc(manifest.targetKind === 'article' ? '文章已写入独立绑定记录，正文与审核/排版哈希不变。' : '图文故事板已写入素材绑定引用。')}</p><button type="button" data-lib-view-target="${esc(target.kind)}:${esc(target.id)}">打开目标作品查看素材</button></div>`;
    toast('素材已交付并绑定：' + manifest.id);
  };
  const viewTarget = async (kind, id) => {
    const data = await api(`library/targets/${kind}/${encodeURIComponent(id)}`);
    state.targetView = data;
    const target = data.target;
    let body = '';
    if (kind === 'article') {
      const blocks = data.boundBlocks || [];
      const bindings = data.libraryBindings || [];
      const renderBinding = (binding) => `<div class="library-bound-block"><b>清单 ${esc(binding.manifestId)}</b><small>${time(binding.boundAt)}${binding.legacy ? ' · 历史迁移' : ''}</small>${(binding.items || []).map((item) => `<div>素材 #${esc(item.materialId)} rev ${esc(item.revision)} · ${esc(item.role)}${item.caption ? ' · 图注：' + esc(item.caption) : ''}${item.blobId ? ' · blob ' + esc(item.blobId) : ''}</div>`).join('')}${binding.legacy && binding.raw ? `<pre class="library-snapshot">${esc(binding.raw)}</pre>` : ''}</div>`;
      body = `<p class="story-meta">文章草稿当前修订 ${esc(target.revision)} · 独立绑定记录 ${bindings.length} 组${blocks.length ? ` · 尚有历史区块 ${blocks.length} 个` : ''}。素材绑定独立存储，不改写正文、审核哈希或排版内容。</p>${bindings.length ? bindings.map(renderBinding).join('') : '<p class="story-meta">尚未绑定素材。</p>'}${blocks.length ? `<details><summary>历史正文中的素材引用区块（兼容展示）</summary>${blocks.map((block) => `<pre class="library-snapshot">${esc(block.text)}</pre>`).join('')}</details>` : ''}<details><summary>查看文章草稿正文</summary><pre class="library-snapshot">${esc((data.content || '').slice(0, 8000))}</pre></details>`;
    } else {
      const bindings = data.libraryBindings || [];
      body = `<p class="story-meta">图文故事板当前修订 ${esc(target.revision)} · 绑定记录 ${bindings.length} 组。绑定引用单独保存，不改写故事板页面内容。</p>${bindings.length ? bindings.map((binding) => `<div class="library-bound-block"><b>清单 ${esc(binding.manifestId)}</b><small>${time(binding.boundAt)}</small>${(binding.items || []).map((item) => `<div>素材 #${esc(item.materialId)} rev ${esc(item.revision)} · ${esc(item.role)}${item.caption ? ' · 图注：' + esc(item.caption) : ''}${item.blobId ? ' · blob ' + esc(item.blobId) : ''}</div>`).join('')}</div>`).join('') : '<p class="story-meta">尚未绑定素材。</p>'}`;
    }
    el('#lib-target-view').innerHTML = `<div class="library-target-view"><header><h4>目标作品：${esc(target.title)}</h4><small>${esc(target.kindLabel)} · ID ${esc(target.id)} · rev ${esc(target.revision)}${target.batchId ? ' · 批次 ' + esc(target.batchId) : ''}</small><button type="button" data-lib-action="close-target-view">关闭</button></header>${body}</div>`;
    el('#lib-target-view').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  root.onchange = (event) => {
    const target = event.target;
    if (target?.dataset?.libSelect !== undefined) {
      const id = Number(target.dataset.libSelect);
      if (target.checked) state.deliveryIds.add(id); else state.deliveryIds.delete(id);
      // 勾选集合是交付参数的一部分：集合变化时同步关闭旧交付面板与预览，确认前还会再次核对实际勾选集合。
      closeDeliveryForSelectionChange();
      renderDeliveryBar();
      return;
    }
    if (target?.id === 'lib-delivery-target' || target?.matches?.('[data-delivery-role],[data-delivery-caption]')) invalidateDeliveryPreview();
  };
  root.oninput = (event) => { if (event.target?.matches?.('[data-delivery-caption]')) invalidateDeliveryPreview(); };
  root.onclick = async (event) => {
    const target = event.target.closest('button'); if (!target) return; const dataset = target.dataset;
    try {
      if (dataset.libAction === 'search') { state.q = el('#lib-q').value.trim(); state.kind = el('#lib-kind').value; state.state = el('#lib-state').value; await loadList(); return; }
      if (dataset.libAction === 'reviews') { state.reviewOnly = true; await loadReviews(); return; }
      if (dataset.libAction === 'delivery-open') { await openDeliveryPanel(); return; }
      if (dataset.libAction === 'delivery-clear') { state.deliveryIds.clear(); el('#lib-delivery-panel').innerHTML = ''; await loadList(); return; }
      if (dataset.libAction === 'delivery-preview') { await previewDelivery(); return; }
      if (dataset.libAction === 'delivery-confirm') { await confirmDelivery(); return; }
      if (dataset.libAction === 'close-target-view') { el('#lib-target-view').innerHTML = ''; return; }
      if (dataset.libAction === 'create-text') { const result = await post('library/items', { kind: 'text', title: el('#lib-title').value.trim(), body: el('#lib-body').value.trim(), requestId: crypto.randomUUID() }); toast('已保存素材 #' + result.material.id); await loadList(); await open(result.material.id); return; }
      if (dataset.libAction === 'create-link') { const result = await post('library/items', { kind: 'link', title: el('#lib-title').value.trim(), url: el('#lib-url').value.trim(), excerpt: el('#lib-body').value.trim(), requestId: crypto.randomUUID() }); toast('已登记链接素材 #' + result.material.id); await loadList(); await open(result.material.id); return; }
      if (dataset.libAction === 'upload') { const file = el('#lib-file').files?.[0]; if (!file) { toast('请选择图片', 'error'); return; } if (file.size > 20 * 1024 * 1024) { toast('图片超过 20 MiB', 'error'); return; } const base64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); }); const result = await post('library/assets', { requestId: crypto.randomUUID(), fileName: file.name, title: file.name, caption: el('#lib-caption').value.trim(), base64, rights: { status: el('#lib-rights').value } }); toast(`已上传：blob ${result.blob.id.slice(0, 16)}…，素材 #${result.material.id}`); await loadList(); await open(result.material.id); return; }
      if (dataset.libOpen) { await open(dataset.libOpen); return; }
      if (dataset.libViewTarget) { const [kind, id] = dataset.libViewTarget.split(':'); await viewTarget(kind, id); return; }
      if (dataset.libPatch) { const body = { rowVersion: Number(dataset.version) }; if (dataset.libPatch === 'favorite') body.favorite = !target.textContent.includes('取消'); else body.archived = !target.textContent.includes('恢复'); const updated = await api('library/items/' + dataset.id, { method: 'PATCH', body: JSON.stringify(body) }); await open(updated.id); if (!state.reviewOnly) await loadList(); return; }
      if (dataset.libRevise) { const updated = await post(`library/items/${dataset.libRevise}/revisions`, { baseRev: Number(dataset.baseRev), title: el('#lib-new-title').value.trim(), excerpt: el('#lib-new-excerpt').value.trim() }); toast('已追加版本 rev ' + updated.currentRev); await open(updated.id); await loadList(); return; }
      if (dataset.libUsage) { const usage = await api(`library/items/${dataset.libUsage}/usages`); el('#lib-usage').innerHTML = `<p class="story-meta">被 ${usage.usages.length} 份清单使用；${usage.usages.map((row) => `${esc(row.target_kind)} ${esc(row.target_id)}（${esc(row.role || row.location || '')}）`).join(' · ') || '暂无使用'}</p>`; return; }
      if (dataset.libResolve) { await post(`library/reviews/${dataset.libResolve}/resolve`, { action: dataset.action, note: '' }); toast('已记录复核处理'); await loadReviews(); return; }
    } catch (error) { toast(error.message, 'error'); }
  };
  const refreshButton = document.getElementById('library-refresh');
  if (refreshButton) refreshButton.onclick = async () => { await loadList(); };
  root.onkeydown = (event) => { if (event.key === 'Enter' && event.target?.id === 'lib-q') { event.preventDefault(); state.q = event.target.value.trim(); loadList().catch((error) => toast(error.message, 'error')); } };
  await loadList();
}
