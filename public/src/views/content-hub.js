import { request } from '../core/http.js';
import { escapeHtml as esc, toast } from '../core/ui.js';
import { state } from '../core/state.js';

const api = (path, options = {}) => request('/api/' + path, options);
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });
const fmt = (value) => value ? new Date(value).toLocaleString() : '—';
const channels = { wechat: '公众号', xiaohongshu: '小红书', toutiao_micro: '微头条', weibo: '微博', x: 'X' };
let hubState = { filters: { form: '', channel: '', status: '', origin: '', q: '' }, summary: null, items: [], feedback: [], modal: null, bound: false };
let root = null;

const styles = `<style>
.ch-content-hub .hub-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:12px 0}.ch-content-hub .hub-card{border:1px solid var(--line,#d8d4c8);border-radius:12px;padding:12px;background:var(--surface,#fff)}.ch-content-hub .hub-card b{display:block;font-size:24px}.ch-content-hub .hub-card small{color:var(--muted,#666)}.ch-content-hub .hub-boundary{padding:8px 12px;border-radius:10px;background:rgba(180,140,40,.1);margin:8px 0}.ch-content-hub .hub-grid{display:grid;grid-template-columns:1.5fr 1fr;gap:14px}.ch-content-hub .hub-panel{border:1px solid var(--line,#d8d4c8);border-radius:12px;padding:12px;background:var(--surface,#fff)}.ch-content-hub .hub-table{width:100%;border-collapse:collapse;font-size:13px}.ch-content-hub .hub-table th,.ch-content-hub .hub-table td{padding:7px 6px;border-bottom:1px solid var(--line,#e6e2d7);text-align:left;vertical-align:top}.ch-content-hub .hub-actions{display:flex;gap:6px;flex-wrap:wrap}.ch-content-hub .hub-filters{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}.ch-content-hub .hub-modal{border:1px solid var(--line,#d8d4c8);border-radius:12px;padding:12px;margin:10px 0;background:rgba(255,255,210,.25)}.ch-content-hub .hub-modal label{display:block;margin:6px 0}.ch-content-hub .hub-pending{background:rgba(220,170,40,.12)}.ch-content-hub .hub-unknown{color:#a66;font-style:italic}.ch-content-hub .hub-list{list-style:none;padding:0;margin:0}.ch-content-hub .hub-list li{padding:6px 0;border-bottom:1px solid var(--line,#eee)}.ch-content-hub input,.ch-content-hub select{padding:5px 7px}@media(max-width:900px){.ch-content-hub .hub-grid{grid-template-columns:1fr}}
</style>`;

function values() {
  const f = hubState.filters;
  return `form=${encodeURIComponent(f.form)}&channel=${encodeURIComponent(f.channel)}&status=${encodeURIComponent(f.status)}&q=${encodeURIComponent(f.q)}`;
}
async function refreshAll() {
  if (!root) return;
  try {
    hubState.summary = await api('content-hub/summary');
    if (hubState.summary.enabled) {
      const [items, feedback] = await Promise.all([api('content-hub/items?' + values()), api('content-hub/feedback')]);
      hubState.items = items.items || []; hubState.feedback = feedback.items || [];
    } else { hubState.items = []; hubState.feedback = []; }
    render();
  } catch (error) { root.innerHTML = `<p class="sp-blocker">内容工作台加载失败：${esc(error.message)}</p>`; }
}

async function openWork(item) {
  try {
    if (item.contentType === 'short_post') { await window.go?.('short-posts'); await window.openShortPostVariant?.(item.sourceId); return; }
    if (item.contentType === 'article') {
      if (state && item.editRef?.batchId) state.activeBatchId = item.editRef.batchId;
      const select = document.getElementById('batch-switcher'); if (select && item.editRef?.batchId) select.value = item.editRef.batchId;
      await window.go?.('editorial'); window.loadEditorialRoom?.(item.editRef?.candidateRowId ?? undefined); return;
    }
    if (item.contentType === 'social_card') { await window.go?.('social-editor'); if (item.editRef?.candidateId) window.openSocialEditor?.(item.editRef.candidateId); return; }
  } catch (error) { toast(error.message, 'error'); }
}

function renderModal() {
  const m = hubState.modal; if (!m) return '';
  if (m.type === 'publish') {
    return `<div class="hub-modal"><h4>记录手动发布 · ${esc(m.item.title)}</h4><p class="story-meta">平台版本：${esc(channels[m.item.channel] || m.item.channel)} · 发布与导出分开记录；只登记已确认的发布。</p><label>平台链接（可留空）<input id="hub-pub-url" placeholder="https://..." value=""></label><label>发布时间 <input id="hub-pub-time" type="datetime-local"></label><label>备注 <input id="hub-pub-note" placeholder="发布账号、链接说明等"></label><div class="hub-actions"><button type="button" data-hub-submit-publish>保存发布记录</button><button type="button" data-hub-cancel>取消</button></div></div>`;
  }
  if (m.type === 'feedback') {
    return `<div class="hub-modal"><h4>录入反馈 · ${esc(m.item.title)}</h4><p class="story-meta">渠道：${esc(channels[m.item.channel] || m.item.channel)}；指标留空表示未知，不能可靠匹配时进入待人工确认，不会猜测归并。</p><label>指标日期 <input id="hub-fb-date" type="date" value="${new Date().toLocaleDateString('sv-SE')}"></label><label>曝光 <input id="hub-fb-exposure" type="number" min="0" placeholder="留空=未知"></label><label>阅读 <input id="hub-fb-reads" type="number" min="0" placeholder="留空=未知"></label><label>互动 <input id="hub-fb-interactions" type="number" min="0" placeholder="留空=未知"></label><label>平台链接（可选，用于发布记录匹配）<input id="hub-fb-url" placeholder="https://..."></label><div class="hub-actions"><button type="button" data-hub-submit-feedback>保存反馈</button><button type="button" data-hub-cancel>取消</button></div></div>`;
  }
  return '';
}
function metric(value) { return value === null || value === undefined ? '<span class="hub-unknown">未知</span>' : esc(String(value)); }
function statusLabel(item) { return item.statusLabel || item.status || '未知'; }

function render() {
  if (!root) return;
  const summary = hubState.summary || { enabled: false }; const f = hubState.filters;
  const items = hubState.items; const feedback = hubState.feedback;
  const pending = feedback.filter((row) => row.state === 'pending'); const confirmed = feedback.filter((row) => row.state === 'confirmed');
  const options = (list, selected) => list.map((entry) => `<option value="${esc(entry.value)}" ${selected === entry.value ? 'selected' : ''}>${esc(entry.label)}</option>`).join('');
  if (!summary.enabled) {
    root.innerHTML = `${styles}<section class="ch-content-hub"><div class="hub-panel"><h4>统一内容索引已关闭</h4><p>${esc(summary.notice || '原编辑器、素材中心与导出不受影响。')}</p><p>历史批次热点与文章不参与归并；可随时重新启用新数据索引。</p><button type="button" data-hub-enable>启用统一索引</button></div></section>`;
    return;
  }
  const draftRows = (summary.recentDrafts || []).map((item) => `<li><button type="button" class="link-button" data-hub-open="${esc(item.contentType)}:${esc(item.sourceId)}">${esc(item.title)}</button> <small>${esc(item.formLabel)} · ${esc(item.channelLabel)} · ${esc(statusLabel(item))}</small></li>`).join('') || '<li class="story-meta">暂无新草稿</li>';
  const deliveryRows = (summary.recentDeliveries || []).map((entry) => `<li>${esc(entry.label)} <small>${fmt(entry.timeIso || entry.time)}</small></li>`).join('') || '<li class="story-meta">暂无新交付</li>';
  const pubRows = (summary.recentPublications || []).map((pub) => `<li>${esc(pub.title || pub.sourceId)} <small>${esc(pub.channelLabel)} · ${fmt(pub.publishedAt)}${pub.platformUrl ? ` · ${esc(pub.platformUrl)}` : ''}</small></li>`).join('') || '<li class="story-meta">暂无发布记录</li>';
  const rows = items.map((item) => `<tr><td><b>${esc(item.title)}</b><br><small><b>${esc(item.originLabel || '直接创作')}</b> · ${esc(item.formLabel)} · ${esc(item.workId)} · ${esc(item.sourcePath || item.sourceId)}</small></td><td>${esc(item.formLabel)}</td><td>${esc(item.channelLabel)}</td><td>${esc(item.accountId)}</td><td>${esc(statusLabel(item))}${item.publicationCount ? ` <small>（${item.publicationCount} 条发布）</small>` : ''}</td><td>${esc(fmt(item.updatedAt))}</td><td><div class="hub-actions"><button type="button" data-hub-open="${esc(item.contentType)}:${esc(item.sourceId)}">打开原编辑器</button><button type="button" data-hub-publish="${esc(item.contentType)}:${esc(item.sourceId)}">记录发布</button><button type="button" data-hub-feedback="${esc(item.contentType)}:${esc(item.sourceId)}">录入反馈</button></div></td></tr>`).join('') || '<tr><td colspan="7" class="story-meta">暂无符合条件的启用后新内容。历史批次热点与文章不归并；请新建或等待新伪实时数据。</td></tr>';
  const feedbackRows = confirmed.map((row) => `<tr><td>${esc(row.title || row.sourceId || '—')}</td><td>${esc(row.channelLabel || '—')}</td><td>${esc(row.metricDate)}</td><td>${metric(row.exposure)}</td><td>${metric(row.reads)}</td><td>${metric(row.interactions)}</td><td>${row.publicationId ? esc(row.publicationId) : '<span class="hub-unknown">未关联发布记录</span>'}</td></tr>`).join('') || '<tr><td colspan="7" class="story-meta">暂无已确认反馈；缺失值将显示为未知。</td></tr>';
  const pendingRows = pending.map((row) => `<tr class="hub-pending"><td>${esc(row.title || row.raw?.sourceId || row.sourceId || '—')}</td><td>${esc(row.channel || row.raw?.channel || '—')}</td><td>${esc(row.pendingReason)}</td><td>${esc(row.metricDate)}</td><td><select data-hub-link-target="${esc(row.id)}"><option value="">选择作品版本…</option>${items.map((item) => `<option value="${esc(item.contentType)}:${esc(item.sourceId)}">${esc(item.title)} · ${esc(item.channelLabel)}</option>`).join('')}</select></td><td><button type="button" data-hub-link="${esc(row.id)}">确认关联</button> <button type="button" data-hub-reject="${esc(row.id)}">忽略</button></td></tr>`).join('') || '<tr><td colspan="6" class="story-meta">暂无待人工匹配反馈。</td></tr>';
  const formOptions = (summary.filters || []).length ? '' : '';
  root.innerHTML = `${styles}<section class="ch-content-hub">
    <div class="hub-boundary">${esc(summary.notice || '仅统计启用后新产生的伪实时数据；历史批次热点与文章不做归并、不回填。')} · 启用时点 ${esc(fmt(summary.activatedAtIso))}</div>
    ${renderModal()}
    <div class="hub-cards"><div class="hub-card"><b>${esc(summary.newHotspots)}</b><small>新增热点（启用后新数据）</small></div><div class="hub-card"><b>${esc(summary.drafts)}</b><small>在写草稿</small></div><div class="hub-card"><b>${esc(summary.pendingUpdates)}</b><small>待核对更新（事件 ${esc(summary.eventUpdates)} + 待匹配反馈 ${esc(summary.pendingFeedback)}）</small></div><div class="hub-card"><b>${esc((summary.recentDeliveries || []).length)}</b><small>近期交付记录</small></div><div class="hub-card"><b>${esc(summary.pendingFeedback)}</b><small>待人工匹配反馈</small></div></div>
    <div class="hub-grid"><div class="hub-panel"><h4>内容列表 <small>（共 ${esc(items.length)} 条）</small></h4><div class="hub-filters"><input id="hub-q" placeholder="搜索标题 / 来源 ID" value="${esc(f.q)}"><select id="hub-form"><option value="">全部形式</option>${options([{value:'article',label:'文章'},{value:'social_card',label:'图文卡片'},{value:'short_post',label:'短帖'}], f.form)}</select><select id="hub-origin"><option value="">全部来源</option>${options([{value:'event',label:'单事件草稿/短帖'},{value:'report',label:'报告来源'},{value:'aggregate',label:'多事件聚合/综合选题'},{value:'batch',label:'批次/其他文章'},{value:'direct',label:'直接创作/工具/自定义'}], f.origin || '')}</select><select id="hub-channel"><option value="">全部渠道</option>${options([{value:'wechat',label:'公众号'},{value:'xiaohongshu',label:'小红书'},{value:'toutiao_micro',label:'微头条'},{value:'weibo',label:'微博'},{value:'x',label:'X'}], f.channel)}</select><select id="hub-status"><option value="">全部状态</option>${options([{value:'draft',label:'草稿'},{value:'review',label:'待复核'},{value:'final',label:'已定稿'},{value:'delivered',label:'已交付'},{value:'published',label:'已发布'},{value:'archived',label:'已归档'}], f.status)}</select><button type="button" data-hub-filter>筛选</button><button type="button" data-hub-reset>清空筛选</button></div><table class="hub-table"><thead><tr><th>标题 / 来源 / 原位置</th><th>形式</th><th>渠道</th><th>账号</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div><div class="hub-panel"><h4>最近新草稿</h4><ul class="hub-list">${draftRows}</ul><h4>近期交付（既有导出/产物只读复用）</h4><ul class="hub-list">${deliveryRows}</ul><h4>近期发布记录</h4><ul class="hub-list">${pubRows}</ul></div></div></div>
    <div class="hub-panel" style="margin-top:14px"><h4>反馈与指标（按平台版本分开；缺失显示未知）</h4><table class="hub-table"><thead><tr><th>作品版本</th><th>渠道</th><th>日期</th><th>曝光</th><th>阅读</th><th>互动</th><th>发布记录</th></tr></thead><tbody>${feedbackRows}</tbody></table><h4 style="margin-top:12px">待人工匹配（${esc(pending.length)}）</h4><table class="hub-table"><thead><tr><th>原始行</th><th>渠道</th><th>原因</th><th>日期</th><th>关联作品版本</th><th>操作</th></tr></thead><tbody>${pendingRows}</tbody></table></div>
  </section>`;
}

async function handleClick(event) {
  const button = event.target.closest('button'); if (!button) return; const d = button.dataset;
  try {
    if (d.hubEnable !== undefined) { await api('content-hub/settings', { method: 'PATCH', body: JSON.stringify({ enabled: true }) }); toast('已启用统一索引（仅新数据）'); await refreshAll(); return; }
    if (Object.hasOwn(d, 'hubCancel')) { hubState.modal = null; render(); return; }
    if (Object.hasOwn(d, 'hubFilter')) { hubState.filters.q = root.querySelector('#hub-q')?.value.trim() || ''; hubState.filters.form = root.querySelector('#hub-form')?.value || ''; hubState.filters.origin = root.querySelector('#hub-origin')?.value || ''; hubState.filters.channel = root.querySelector('#hub-channel')?.value || ''; hubState.filters.status = root.querySelector('#hub-status')?.value || ''; await refreshAll(); return; }
    if (Object.hasOwn(d, 'hubReset')) { hubState.filters = { form: '', channel: '', status: '', origin: '', q: '' }; await refreshAll(); return; }
    if (d.hubOpen) { const item = hubState.items.find((entry) => `${entry.contentType}:${entry.sourceId}` === d.hubOpen); if (item) await openWork(item); return; }
    if (d.hubPublish) { const item = hubState.items.find((entry) => `${entry.contentType}:${entry.sourceId}` === d.hubPublish); if (item) { hubState.modal = { type: 'publish', item }; render(); } return; }
    if (d.hubFeedback) { const item = hubState.items.find((entry) => `${entry.contentType}:${entry.sourceId}` === d.hubFeedback); if (item) { hubState.modal = { type: 'feedback', item }; render(); } return; }
    if (Object.hasOwn(d, 'hubSubmitPublish')) {
      const item = hubState.modal?.item; if (!item) return; const url = root.querySelector('#hub-pub-url')?.value.trim() || ''; const localTime = root.querySelector('#hub-pub-time')?.value || ''; const note = root.querySelector('#hub-pub-note')?.value.trim() || '';
      const result = await post('content-hub/publications', { requestId: crypto.randomUUID(), contentType: item.contentType, sourceId: item.sourceId, channel: item.channel, platformUrl: url, publishedAt: localTime ? new Date(localTime).toISOString() : undefined, note });
      toast(result.replayed ? '发布记录已存在' : '已记录手动发布'); hubState.modal = null; await refreshAll(); return;
    }
    if (Object.hasOwn(d, 'hubSubmitFeedback')) {
      const item = hubState.modal?.item; if (!item) return; const num = (id) => { const value = root.querySelector(id)?.value; return value === '' || value === undefined ? null : Number(value); };
      const row = { contentType: item.contentType, sourceId: item.sourceId, channel: item.channel, metricDate: root.querySelector('#hub-fb-date')?.value, exposure: num('#hub-fb-exposure'), reads: num('#hub-fb-reads'), interactions: num('#hub-fb-interactions'), platformUrl: root.querySelector('#hub-fb-url')?.value.trim() || '' };
      const result = await post('content-hub/feedback/rows', { rows: [row] }); toast(result.pending ? '反馈进入待人工匹配，请确认关联' : '已保存反馈（空白指标显示未知）'); hubState.modal = null; await refreshAll(); return;
    }
    if (d.hubLink) { const target = root.querySelector(`[data-hub-link-target="${CSS.escape(d.hubLink)}"]`)?.value || ''; if (!target) { toast('请选择要关联的作品版本', 'error'); return; } const [contentType, ...rest] = target.split(':'); const sourceId = rest.join(':'); await post(`content-hub/feedback/${encodeURIComponent(d.hubLink)}/link`, { contentType, sourceId }); toast('已人工确认关联'); await refreshAll(); return; }
    if (d.hubReject) { await post(`content-hub/feedback/${encodeURIComponent(d.hubReject)}/reject`, {}); toast('已忽略该反馈行'); await refreshAll(); return; }
  } catch (error) { toast(error.message, 'error'); }
}

function bindHeader() {
  const refresh = document.getElementById('hub-refresh'); const rebuild = document.getElementById('hub-rebuild'); const toggle = document.getElementById('hub-toggle');
  if (refresh) refresh.onclick = () => refreshAll();
  if (rebuild) rebuild.onclick = async () => { try { const result = await post('content-hub/index/rebuild', {}); toast(`索引已重建：新增/更新 ${result.indexed}，跳过历史 ${result.skippedLegacy}，移除 ${result.removed}`); await refreshAll(); } catch (error) { toast(error.message, 'error'); } };
  if (toggle) toggle.onclick = async () => { try { const enabled = Boolean(hubState.summary?.enabled); await api('content-hub/settings', { method: 'PATCH', body: JSON.stringify({ enabled: !enabled }) }); toast(enabled ? '已停用统一索引；原编辑器不受影响' : '已启用统一索引（仅新数据）'); await refreshAll(); } catch (error) { toast(error.message, 'error'); } };
}

export default async function loadContentHub() {
  root = document.getElementById('content-hub-panel'); if (!root) return;
  root.innerHTML = '<p class="story-meta">加载内容工作台…</p>';
  if (!hubState.bound) { root.addEventListener('click', (event) => { void handleClick(event); }); hubState.bound = true; }
  bindHeader();
  await refreshAll();
  // 同步顶部按钮文案
  const toggle = document.getElementById('hub-toggle'); if (toggle) toggle.textContent = hubState.summary?.enabled ? '停用索引' : '启用索引';
}
