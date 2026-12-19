import { request } from '../core/http.js';
import { escapeHtml as esc, toast } from '../core/ui.js';

const api = (path, options = {}) => request('/api/' + path, options);
const json = (path, method, body) => api(path, { method, body: JSON.stringify(body || {}) });
const time = (value) => (value ? new Date(value).toLocaleString() : '—');

export async function mountTrackedEvents(root) {
  if (!root) return;
  let view = 'all', selectedId = '', detail = null, events = [], reviews = [], total = 0;
  root.innerHTML = `<section class="tracked-events">
    <div class="tracked-events-head">
      <div><span class="kicker">GLOBAL EVENT INDEX</span><h3>全部事件 · 我的关注 · 待复核</h3></div>
      <div class="scope-tabs" role="tablist" aria-label="全局事件视图">
        <button type="button" class="active" data-te-view="all">全部事件</button>
        <button type="button" data-te-view="followed">我的关注</button>
        <button type="button" data-te-view="reviews">待复核 <span id="te-review-count">0</span></button>
      </div>
    </div>
    <div class="tracked-events-tools">
      <input id="te-query" type="search" placeholder="搜索事件、证据或来源">
      <button type="button" data-te-action="refresh">查询 / 刷新</button>
      <small>不必先建批；全局卡只读，人工合并/拆分/撤销与批次隔离。</small>
    </div>
    <div class="tracked-events-body">
      <div id="te-list" class="tracked-events-list"></div>
      <div id="te-detail" class="tracked-events-detail"><p class="story-meta">选择一条事件查看当前卡、时间线与证据出处。</p></div>
    </div>
  </section>`;
  const el = (selector) => root.querySelector(selector);
  const renderList = () => {
    if (view === 'reviews') {
      el('#te-list').innerHTML = reviews.length ? reviews.map((review) => `<article class="tracked-event-row">
        <div><strong>${esc(review.evidence?.title || '待复核证据')}</strong><small>${esc(review.evidence?.sourceName || '')} · ${time(review.evidence?.publishedAt)} · ${esc(review.reason)}</small></div>
        <div class="tracked-event-actions">${(review.candidates || []).map((candidate) => `<button type="button" data-te-attach="${esc(review.evidenceId)}" data-te-target="${esc(candidate.eventId)}">归入：${esc(candidate.title)}（${Number(candidate.score || 0)}）</button>`).join('')}</div>
      </article>`).join('') : '<p class="story-meta">暂无待复核证据。</p>';
      return;
    }
    el('#te-list').innerHTML = events.length ? events.map((event) => `<article class="tracked-event-row${event.id === selectedId ? ' active' : ''}">
      <div><button type="button" class="text-button" data-te-open="${esc(event.id)}"><strong>${esc(event.title)}</strong></button>
        <small>最近进展 ${time(event.lastProgressAt || event.lastSeenAt)} · 卡 v${event.cardRev} · 证据 ${event.evidenceCount} · 独立来源 ${event.independentSources}${event.disputedCount ? ' · 争议 ' + event.disputedCount : ''}${event.unverifiedCount ? ' · 待核实 ' + event.unverifiedCount : ''}${event.followed ? ' · 已关注' : ''}</small>
        <small>${(event.topics || []).map((topic) => esc(topic.name)).join(' · ')}</small></div>
    </article>`).join('') : '<p class="story-meta">暂无匹配事件。完成收件箱打标后会自动进入全局事件索引。</p>';
  };
  const renderDetail = () => {
    if (!detail) { el('#te-detail').innerHTML = '<p class="story-meta">选择一条事件查看当前卡、时间线与证据出处。</p>'; return; }
    const card = detail.currentCard || {};
    const claimList = (claims, empty) => (claims?.length ? `<ul class="tracked-claims">${claims.map((claim) => `<li><b>${esc(claim.value)} ${esc(claim.unit || '')}</b> <small>${esc(claim.scope || '')} · ${claim.status} · 独立来源 ${claim.independentSources} · 出处 ${claim.sourceCount}</small></li>`).join('')}</ul>` : `<p class="story-meta">${empty}</p>`);
    el('#te-detail').innerHTML = `<header class="tracked-detail-head">
        <div><span class="kicker">${esc(detail.event?.status || 'active')} · eventRev ${detail.eventRev} · factRev ${detail.factRev} · cardRev ${detail.cardRev}</span><h3>${esc(detail.title || detail.event?.title || '')}</h3></div>
        <div class="tracked-event-actions">
          <button type="button" data-te-follow="${esc(detail.event?.id || '')}">${detail.event?.followed ? '取消关注' : '关注事件'}</button>
          <button type="button" data-te-import="${esc(detail.event?.id || '')}">按当前卡快照建批</button>
          <button type="button" data-te-merge="${esc(detail.event?.id || '')}">合并到其他事件…</button>
        </div>
      </header>
      ${card.note ? `<p class="tracked-note">${esc(card.note)}</p>` : ''}
      <section><h4>已核实事实</h4>${claimList(card.facts, '暂无经独立来源交叉印证的事实。')}</section>
      <section><h4>来源说法 / 待核实</h4>${claimList(card.sourceStatements, '暂无待核实说法。')}</section>
      <section><h4>争议</h4>${claimList(card.disputes, '暂无争议。')}</section>
      <section><h4>时间线</h4>${(card.timeline || []).length ? `<ol class="tracked-timeline">${card.timeline.map((node) => `<li class="${esc(node.kind)}"><b>${time(node.occurredAt)}</b> <small>${esc(node.kind)} · ${esc(node.timePrecision)}${node.isBackfill ? ' · 补录' : ''}</small><br>${esc(node.text || '')}</li>`).join('')}</ol>` : '<p class="story-meta">暂无时间线节点。</p>'}</section>
      <section><h4>证据与出处</h4>${(detail.evidence || []).filter((row) => row.valid_to === null || !row.valid_to).length ? `<table class="tracked-evidence-table"><tbody>${detail.evidence.filter((row) => !row.valid_to).map((row) => `<tr><td>${row.url ? `<a href="${esc(row.url)}" target="_blank" rel="noopener">${esc(row.title)}</a>` : esc(row.title)}</td><td>${esc(row.source_name || '')}</td><td>${time(row.published_at)}</td><td>${esc(row.relation)}</td><td>${detail.evidence.filter((item) => !item.valid_to).length > 1 ? `<button type="button" data-te-split="${esc(row.evidence_id)}" data-te-event="${esc(detail.event?.id || '')}">拆分</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="story-meta">暂无有效证据。</p>'}</section>
      <section><h4>关联话题与作品</h4><p class="story-meta">话题：${(detail.topics || []).map((topic) => esc(topic.name)).join('、') || '无'}；作品 ${(detail.works || []).length} 个。</p></section>`;
  };
  const loadList = async () => {
    if (view === 'reviews') {
      reviews = (await api('tracked-events/reviews?status=open')).items || [];
      el('#te-review-count').textContent = String(reviews.length);
      renderList();
      return;
    }
    const params = new URLSearchParams({ limit: '50', q: el('#te-query').value.trim() });
    if (view === 'followed') params.set('followed', '1');
    const result = await api('tracked-events?' + params);
    events = result.items || [];
    total = events.length;
    renderList();
  };
  const openEvent = async (id) => {
    selectedId = id;
    detail = await api('tracked-events/' + encodeURIComponent(id));
    renderList();
    renderDetail();
  };
  const refreshAll = async () => {
    try { await loadList(); if (selectedId && view !== 'reviews') await openEvent(selectedId); } catch (error) { toast(error.message, 'error'); }
  };
  root.onclick = async (event) => {
    const target = event.target.closest('button');
    if (!target || target.disabled) return;
    const dataset = target.dataset;
    if (dataset.teView) {
      view = dataset.teView;
      root.querySelectorAll('[data-te-view]').forEach((button) => button.classList.toggle('active', button.dataset.teView === view));
      el('#te-query').hidden = view === 'reviews';
      await refreshAll();
      return;
    }
    target.disabled = true;
    try {
      if (dataset.teAction === 'refresh') await refreshAll();
      if (dataset.teOpen) await openEvent(dataset.teOpen);
      if (dataset.teAttach) {
        const preview = await json('tracked-events/decisions/preview', 'POST', { operation: 'attach', evidenceId: dataset.teAttach, eventId: dataset.teTarget });
        await json('tracked-events/decisions', 'POST', { operation: 'attach', evidenceId: dataset.teAttach, eventId: dataset.teTarget, expectedVersions: preview.expectedVersions, previewHash: preview.previewHash, requestId: crypto.randomUUID(), reason: '热点全景待复核人工归属' });
        toast('已归入所选事件');
        await refreshAll();
      }
      if (dataset.teFollow) {
        const id = dataset.teFollow;
        if (detail?.event?.followed) await api('event-follows/event/' + encodeURIComponent(id), { method: 'DELETE' });
        else await json('event-follows/event/' + encodeURIComponent(id), 'PUT', {});
        await refreshAll();
      }
      if (dataset.teImport) {
        if (!detail?.currentCard) throw new Error('当前事件还没有可建批的卡片');
        const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
        const imported = await json(`tracked-events/${encodeURIComponent(dataset.teImport)}/import`, 'POST', {
          requestId: crypto.randomUUID(), cardRev: detail.cardRev, date, maxAgeHours: 168,
        });
        toast('已创建批次 ' + imported.batchId + '，共 ' + imported.count + ' 条证据');
      }
      if (dataset.teMerge) {
        const keepEventId = window.prompt('输入要保留的目标事件 ID；当前事件将并入该事件：');
        if (!keepEventId) return;
        const preview = await json('tracked-events/decisions/preview', 'POST', { operation: 'merge', keepEventId, mergeEventIds: [dataset.teMerge] });
        const result = await json('tracked-events/decisions', 'POST', { operation: 'merge', keepEventId, mergeEventIds: [dataset.teMerge], expectedVersions: preview.expectedVersions, previewHash: preview.previewHash, requestId: crypto.randomUUID(), reason: window.prompt('合并理由（可留空）') || '热点全景人工合并' });
        toast('已合并，决定 ID ' + result.decisionId);
        selectedId = result.keepEventId;
        await refreshAll();
      }
      if (dataset.teSplit) {
        const newTitle = window.prompt('输入新事件标题：');
        if (!newTitle) return;
        const preview = await json('tracked-events/decisions/preview', 'POST', { operation: 'split', eventId: dataset.teEvent, evidenceIds: [dataset.teSplit], newTitle });
        await json('tracked-events/decisions', 'POST', { operation: 'split', eventId: dataset.teEvent, evidenceIds: [dataset.teSplit], newTitle, expectedVersions: preview.expectedVersions, previewHash: preview.previewHash, requestId: crypto.randomUUID(), reason: window.prompt('拆分理由（可留空）') || '热点全景人工拆分' });
        toast('已拆分为新事件');
        await refreshAll();
      }
    } catch (error) { toast(error.message, 'error'); }
    finally { target.disabled = false; }
  };
  await refreshAll();
}
