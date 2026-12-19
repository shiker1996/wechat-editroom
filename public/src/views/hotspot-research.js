import { request } from '../core/http.js';
import { escapeHtml as esc, toast } from '../core/ui.js';

const api = (path, options = {}) => request('/api/' + path, options);
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });
const time = (value) => (value ? new Date(value).toLocaleString() : '—');
const TASK_STATUS = { queued: '排队中', running: '研究中', retry_wait: '等待重试', completed: '已完成', failed: '失败', cancelled: '已取消', needs_evidence: '待补证', waiting_budget: '等待预算' };
const BOARD_LABELS = { picked: '账号精选', rising: '快速上升', potential: '低热度潜力', major: '重大进展', followup: '值得跟进', explore: '探索性选题', hot: '当前热门', latest: '最新', all: '全部事件' };

let state = { tasks: [], reports: [], settings: null, plan: null, taskDetail: null, reportDetail: null, loading: false, providers: null, defaultProvider: '' };

function render(host) {
  if (!host) return;
  const auto = state.settings?.autoResearch || {};
  const tasks = state.tasks || []; const reports = state.reports || []; const plan = state.plan;
  const providerList = Array.isArray(state.providers) ? state.providers.filter((provider) => provider.enabled && provider.configured) : [];
  const currentProvider = String(auto.provider || '');
  if (currentProvider && !providerList.some((provider) => provider.name === currentProvider)) providerList.push({ name: currentProvider, label: `${currentProvider}（当前已保存）`, model: '', enabled: true, configured: true });
  const providerOptions = [{ value: '', label: providerList.length ? '请选择模型服务商' : '暂无可用服务商（请先在运行与配置中配置模型）' }, ...providerList.map((provider) => ({ value: provider.name, label: `${provider.label || provider.name}${provider.name === state.defaultProvider ? '（默认）' : ''}${provider.model ? ` · ${provider.model}` : ''}` }))].map((option) => `<option value="${esc(option.value)}" ${option.value === currentProvider ? 'selected' : ''}>${esc(option.label)}</option>`).join('');
  const taskRows = tasks.map((task) => `<tr><td><b>${esc(task.eventTitle)}</b><br><small>${esc(task.question)}</small></td><td>${esc(TASK_STATUS[task.status] || task.status)}${task.errorCode ? ` <small>${esc(task.errorCode)}</small>` : ''}</td><td>${esc(task.mode)} · ${esc(task.pool)}${task.reportId ? ` · 报告 v${esc(task.reportVersion)}` : ''}</td><td>${esc(time(task.createdAt))}</td><td><div class="opportunity-list-actions"><button type="button" data-hr-task="${esc(task.id)}">查看</button>${['queued', 'running', 'retry_wait', 'waiting_budget'].includes(task.status) ? `<button type="button" data-hr-task-cancel="${esc(task.id)}">取消</button>` : ''}${['failed', 'cancelled', 'needs_evidence', 'waiting_budget'].includes(task.status) ? `<button type="button" data-hr-task-retry="${esc(task.id)}">重试</button>` : ''}${task.reportId ? `<button type="button" data-hr-report="${esc(task.reportId)}">看报告</button>` : ''}</div></td></tr>`).join('');
  const reportRows = reports.map((report) => `<tr><td><b>${esc(report.eventTitle)}</b><br><small>${esc(report.question)}</small></td><td>v${esc(report.version)} · factRev ${esc(report.factRev)} · ${report.valid ? '有效' : '已失效/被替代'}</td><td>${esc(time(report.createdAt))}</td><td><div class="opportunity-list-actions"><button type="button" data-hr-report="${esc(report.id)}">查看报告</button>${report.valid ? `<button type="button" data-hr-import-report="${esc(report.id)}">用报告写文章</button>` : ''}</div></td></tr>`).join('');
  host.innerHTML = `<div class="research-head"><div><h4>深研任务中心</h4><p class="story-meta">人工指定深研与自动深研任务全局可见；研究报告绑定事实版本与证据，可在有效时用于文章创作。自动研究默认关闭。</p></div><div><button type="button" data-hr-refresh>刷新任务/报告</button><button type="button" data-hr-back>返回事件机会</button></div></div>
    <section class="hub-panel"><h4>自动深研计划（按分组预算分配）</h4><p class="story-meta">启用：${auto.enabled ? '是' : '否'}；每日问题数 ${auto.dailyQuestions || 0}；每日调用上限 ${auto.dailyCalls || 0}；Token 上限 ${auto.dailyTokens || 0}；联网搜索上限 ${auto.dailySearchCalls || 0}。分组比例：账号精选 30% / 快速上升 20% / 低热度潜力 20% / 重大进展 15% / 值得跟进 5% / 探索 10%。</p><p class="story-meta">提示：自动深研的问题来自事件结构化事实；只有多来源核实的说法才会把具体数值写进问题，单一来源说法只作为核验线索，不代表已证实的价格/数据变化。</p>
      <div class="research-budget-form" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0"><label><input type="checkbox" id="hr-auto-enabled" ${auto.enabled ? 'checked' : ''}> 启用自动深研</label><label>模型服务商 <select id="hr-auto-provider" aria-label="自动深研模型服务商">${providerOptions}</select></label><label>每日问题 <input id="hr-auto-questions" type="number" min="0" value="${esc(auto.dailyQuestions || 0)}" style="width:70px"></label><label>每日调用上限 <input id="hr-auto-calls" type="number" min="0" value="${esc(auto.dailyCalls || 0)}" style="width:80px"></label><label>Token 上限 <input id="hr-auto-tokens" type="number" min="0" value="${esc(auto.dailyTokens || 0)}" style="width:110px"></label><label>联网搜索上限 <input id="hr-auto-search" type="number" min="0" value="${esc(auto.dailySearchCalls || 0)}" style="width:80px"></label><button type="button" data-hr-save-auto>保存自动深研设置</button></div>
      <div class="opportunity-list-actions"><button type="button" data-hr-plan-preview>预览自动深研计划</button>${plan && auto.enabled ? '<button type="button" data-hr-plan-run>按预览执行派发</button>' : ''}</div>${plan ? `<p class="story-meta">${esc(plan.reason || '')} 选中 ${plan.selected?.length || 0} 个事件；预计调用 ${plan.estimated?.callsMin}–${plan.estimated?.callsMax} 次、Token ${plan.estimated?.tokensMin}–${plan.estimated?.tokensMax}（费用未知）。</p>${plan.selected?.length ? `<ul class="hub-list">${plan.selected.map((item) => `<li><b>${esc(BOARD_LABELS[item.board] || item.board)}</b> · ${esc(item.eventTitle || item.eventId)}<br><span>研究问题：${esc(item.question || '')}</span>${item.summary ? `<br><small>事件背景：${esc(item.summary)}</small>` : ''}<br><small>入选理由：${esc(item.reason || '')}</small></li>`).join('')}</ul>` : ''}` : ''}</section>
    <section class="hub-panel"><h4>研究任务（${tasks.length}）</h4><table class="hub-table"><thead><tr><th>事件 / 问题</th><th>状态</th><th>方式</th><th>创建时间</th><th>操作</th></tr></thead><tbody>${taskRows || '<tr><td colspan="5" class="story-meta">暂无研究任务；可在事件详情“预览人工深研”创建。</td></tr>'}</tbody></table></section>
    <section class="hub-panel"><h4>研究报告（${reports.length}）</h4><table class="hub-table"><thead><tr><th>事件 / 问题</th><th>版本/证据</th><th>生成时间</th><th>操作</th></tr></thead><tbody>${reportRows || '<tr><td colspan="4" class="story-meta">暂无研究报告。</td></tr>'}</tbody></table></section>
    ${state.taskDetail ? `<section class="hub-panel"><h4>任务详情 · ${esc(state.taskDetail.id)}</h4><p class="story-meta">事件 ${esc(state.taskDetail.eventId || state.taskDetail.event_id)} · 问题：${esc(state.taskDetail.question)} · 状态：${esc(TASK_STATUS[state.taskDetail.status] || state.taskDetail.status)}${state.taskDetail.error_code ? ` · ${esc(state.taskDetail.error_code)}` : ''} · 步骤：${esc(state.taskDetail.current_step || '')}</p><pre class="research-json">${esc(JSON.stringify({ evidenceIds: state.taskDetail.evidenceIds || state.taskDetail.evidence_ids_json || [], frozenInput: state.taskDetail.frozenInput || {}, usage: state.taskDetail.usage || {}, error: state.taskDetail.error_message || state.taskDetail.error_code || '' }, null, 2))}</pre></section>` : ''}
    ${state.reportDetail ? `<section class="hub-panel"><h4>研究报告 · ${esc(state.reportDetail.id)} · v${esc(state.reportDetail.version)}</h4><p class="story-meta">事件 ${esc(state.reportDetail.event_id)} · 事实版本 ${esc(state.reportDetail.fact_rev)} · ${state.reportDetail.valid ? '有效' : '已失效/被替代'} · 证据 ${state.reportDetail.evidenceManifest?.length || 0} 条</p><pre class="research-json">${esc(state.reportDetail.content?.summary || state.reportDetail.content?.conclusion || JSON.stringify(state.reportDetail.content, null, 2))}</pre><div class="opportunity-list-actions">${state.reportDetail.valid ? `<button type="button" data-hr-import-report="${esc(state.reportDetail.id)}">用报告写文章</button>` : ''}<button type="button" data-hr-close-detail>收起详情</button></div></section>` : ''}`;
  bind(host);
}

async function load(host) {
  if (!host) return;
  try {
    const [tasks, reports, settings] = await Promise.all([api('event-research/tasks?limit=100'), api('event-research/reports?limit=50'), api('opportunity-settings')]);
    let providers = state.providers; let defaultProvider = state.defaultProvider;
    try { const listed = await api('model-providers'); providers = listed.providers || []; defaultProvider = listed.defaultProvider || ''; } catch {}
    state = { ...state, tasks: tasks.items || [], reports: reports.items || [], settings, providers, defaultProvider };
    render(host);
  } catch (error) { host.innerHTML = `<p class="sp-blocker">深研任务加载失败：${esc(error.message)}</p>`; }
}

async function importReport(host, reportId) {
  const id = encodeURIComponent(reportId);
  const preview = await post(`event-research/reports/${id}/import-preview`, {});
  if (!preview.canImport) { toast(preview.recommendation || '报告证据已失效，请重新研究', 'error'); return; }
  if (preview.requiresConfirmation) {
    const changes = (preview.diff?.changed || []).map((item) => `${item.key}：${item.before?.value ?? '?'}${item.before?.unit || ''} → ${item.after?.value ?? '?'}${item.after?.unit || ''}`);
    if (!globalThis.confirm(`事实版本已更新（报告 factRev ${preview.reportFactRev}，当前 factRev ${preview.currentFactRev}）。\n${changes.join('\n') || '事实内容存在差异'}\n\n确认仍使用历史版本报告创作单篇草稿？取消后请重新研究当前版本。`)) return;
  }
  const workspace = await post('event-workspaces/from-report', { reportId, kind: 'article', requestId: crypto.randomUUID(), ...(preview.requiresConfirmation ? { confirmStale: true, previewHash: preview.previewHash } : {}) });
  toast('已用研究报告创建单篇文章草稿' + (workspace.stale ? '（使用历史版本，请复核）' : '') + '，正在进入文章编辑室');
  const { state: appState } = await import('../core/state.js');
  const { default: loadOverview } = await import('./dashboard.js');
  await loadOverview();
  appState.activeBatchId = workspace.batchId;
  const selector = document.getElementById('batch-switcher'); if (selector) selector.value = workspace.batchId;
  await window.go?.('editorial');
  window.loadEditorialRoom?.(workspace.candidateRowId);
}

function bind(host) {
  host.onclick = async (event) => {
    const target = event.target.closest('button'); if (!target) return; const d = target.dataset;
    try {
      if (Object.hasOwn(d, 'hrRefresh')) { await load(host); return; }
      if (Object.hasOwn(d, 'hrBack')) { host.closest('.opportunities-panel')?.querySelector('[data-hc-tab="events"]')?.click(); return; }
      if (Object.hasOwn(d, 'hrPlanPreview')) { state.plan = await post('research-plans/preview', {}); render(host); return; }
      if (Object.hasOwn(d, 'hrPlanRun')) {
        if (!state.plan) return;
        const result = await post('research-plans/run', { requestId: crypto.randomUUID(), previewHash: state.plan.previewHash });
        toast(`自动深研计划已执行：新派发 ${result.queued || 0}，复用 ${result.reused || 0}，预算不足 ${result.waitingBudget || 0}`);
        state.plan = null; await load(host); return;
      }
      if (d.hrTask) { state.taskDetail = await api('event-research/tasks/' + encodeURIComponent(d.hrTask)); state.reportDetail = null; render(host); return; }
      if (d.hrTaskCancel) { await post(`event-research/tasks/${encodeURIComponent(d.hrTaskCancel)}/cancel`, {}); toast('研究任务已取消'); await load(host); return; }
      if (d.hrTaskRetry) { await post(`event-research/tasks/${encodeURIComponent(d.hrTaskRetry)}/retry`, {}); toast('已重试研究任务'); await load(host); return; }
      if (d.hrReport) { state.reportDetail = await api('event-research/reports/' + encodeURIComponent(d.hrReport)); state.taskDetail = null; render(host); return; }
      if (Object.hasOwn(d, 'hrCloseDetail')) { state.taskDetail = null; state.reportDetail = null; render(host); return; }
      if (d.hrImportReport) { await importReport(host, d.hrImportReport); return; }
      if (Object.hasOwn(d, 'hrSaveAuto')) {
        const autoResearch = { enabled: Boolean(document.getElementById('hr-auto-enabled')?.checked), provider: String(document.getElementById('hr-auto-provider')?.value || '').trim(), dailyQuestions: Number(document.getElementById('hr-auto-questions')?.value || 0), dailyCalls: Number(document.getElementById('hr-auto-calls')?.value || 0), dailyTokens: Number(document.getElementById('hr-auto-tokens')?.value || 0), dailySearchCalls: Number(document.getElementById('hr-auto-search')?.value || 0) };
        if (autoResearch.enabled && !autoResearch.provider) { toast('启用自动深研前请先选择模型服务商', 'error'); return; }
        const saved = await api('opportunity-settings', { method: 'PATCH', body: JSON.stringify({ autoResearch }) });
        state.settings = saved; state.plan = null; toast('自动深研设置已保存；请重新预览计划'); await load(host); return;
      }
    } catch (error) { toast(error.message, 'error'); }
  };
}

export async function mountResearchCenter(host) {
  if (!host) return;
  host.innerHTML = '<p class="story-meta">加载深研任务与报告…</p>';
  await load(host);
}
