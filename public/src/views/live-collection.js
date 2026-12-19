import { request } from '../core/http.js';
import { escapeHtml as esc, toast } from '../core/ui.js';

const api = (path, body, method = 'PATCH') =>
  request('/api/collection/' + path, body ? { method, body: JSON.stringify(body) } : {});
const time = (n) => (n ? new Date(n).toLocaleString() : '—');
const labels = { baseline: '基线', pending: '排队中', running: '打标中', done: '已打标', failed: '打标失败', stale: '标签已过期' };
export async function mountLive(root) {
  const [s, t] = await Promise.all([api('schedules'), api('tagging')]);
  root.innerHTML = `<summary>热点收件箱 <span id="lt-count"></span> · 轮询${s.enabled ? '已启用' : '已关闭'} · 语义打标${t.tagging ? '已启用' : '已关闭'}</summary>
 <p><strong id="lt-progress" role="status"></strong> <button data-op="baseline">查看基线</button></p>
 <p>首次同步只建立基线，不计入待处理，也不会自动打标。仅工作台服务在线时轮询，语义打标会将标题、摘要等发送给所选模型。</p>
 <details><summary>设置轮询和模型预算</summary>
 <p><button data-op="global">${s.enabled ? '暂停' : '启用'}全局轮询</button>　已启用的采集源（直连 Feed、RSSHub、Twitter/X、微信、GitHub、论文）</p>
 ${
   s.items
     .map(
       (
         x,
        ) => `<p data-id="${x.id}"><label><input type="checkbox" ${x.interval_sec ? 'checked' : ''}> ${esc(x.label)} <small>${esc(x.sourceType || '')}</small></label>
 <input aria-label="轮询分钟" type="number" min="5" max="1440" value="${(x.interval_sec || x.recommendedIntervalSec || 300) / 60}"> 分钟 <button data-op="schedule">保存来源</button>
 <br><small data-sync="${x.id}">${x.paused_reason ? '已暂停：' + esc(x.paused_reason) + '，请检查来源后重新保存' : '上次成功 ' + time(x.success) + ' · 下次 ' + (s.enabled && x.interval_sec ? time(x.next_due) : '—') + (x.last_changed ? ' · 最近新增 ' + x.last_changed : '') + (x.possibly_missed ? ' · 可能漏采' : '') + ' ' + esc(x.error || '')}</small></p>`,
     )
     .join('') || '请先启用采集源'
 }
 <p><label><input id="lt-on" type="checkbox" ${t.tagging ? 'checked' : ''}> 异步语义打标</label>
 <select aria-label="模型" id="lt-model"><option value="">默认模型</option>${t.providers.map((x) => `<option ${x === t.provider ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
 <label>每日调用 <input id="lt-calls" type="number" min="0" value="${t.calls}"></label>
 <label>每日 Token <input id="lt-tokens" type="number" min="0" value="${t.tokens}"></label>
 <button data-op="budget">保存打标设置</button></p>
 <small>今日已用或预留 ${t.usage?.calls || 0} 次 · ${t.usage?.tokens || 0} Token。额度不足时暂停派发。${esc(t.notice)}</small></details>
 <p><select aria-label="热点范围" id="lt-view"><option value="unread">待处理</option><option value="all">全部（含基线）</option><option value="archive">已归档</option></select>
 <select aria-label="打标状态" id="lt-state"><option value="">全部状态</option>${Object.entries(labels)
   .map(([k, v]) => `<option value="${k}">${v}</option>`)
   .join('')}</select>
 <select aria-label="来源" id="lt-source"><option value="">全部来源</option>${s.items.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('')}</select>
 <select aria-label="发现时间" id="lt-from"><option value="">不限时间</option><option value="3600000">最近 1 小时</option><option value="86400000">最近 24 小时</option><option value="604800000">最近 7 天</option></select>
 <input type="search" id="lt-query" placeholder="全文搜索">
 <input aria-label="分类" id="lt-category" placeholder="分类">
 <select aria-label="地域" id="lt-market"><option value="">全部地域</option><option value="国内">国内</option><option value="国外">国外</option></select>
 <select aria-label="风险" id="lt-risk"><option value="">全部风险</option><option value="低">低</option><option value="中">中</option><option value="高">高</option></select>
 <input aria-label="关键词" id="lt-keyword" placeholder="标签关键词">
 <button data-op="reload">查询 / 刷新</button></p>
 <div id="lt-results"></div>
 <p><button data-op="more" hidden>下一页</button> <button data-op="retry">选中项补标</button>
 <select aria-label="研判时间窗" id="lt-hours">${[168, 120, 72, 48, 24].map((n) => `<option value="${n}">${n} 小时</option>`).join('')}</select>
 <button class="primary-button" data-op="import">选中项建批</button></p><output></output>`;
  const el = (q) => root.querySelector(q);
  let rows = [],
    intent;
  async function load(before = '') {
    const q = new URLSearchParams({
      before,
      view: el('#lt-view').value,
      state: el('#lt-state').value,
      q: el('#lt-query').value,
      source: el('#lt-source').value,
      category: el('#lt-category').value.trim(),
      marketScope: el('#lt-market').value,
      risk: el('#lt-risk').value,
      keyword: el('#lt-keyword').value.trim(),
      from: el('#lt-from').value ? String(Date.now() - Number(el('#lt-from').value)) : '',
    });
    rows = (await api('inbox?' + q)).items;
    el('#lt-results').innerHTML =
      rows
        .map(
          (x, i) => `<p><label><input type="checkbox" value="${i}"> ${esc(x.title)}</label>
  <button data-op="archive" data-index="${i}">${x.archived ? '恢复' : '归档'}</button>
   <br><small>${esc(x.sourceName)} · ${time(x.first_seen)} · v${x.revision} · 使用 ${x.uses} 次 · ${esc([labels[x.state] || x.state, x.error, x.tags?.category, x.tags?.marketScope, x.tags?.riskLevel].filter(Boolean).join(' · '))}${x.related?.length ? ' · 另见 ' + x.related.length + ' 个来源' : ''}</small>
  <br>${esc(String(x.summary || '').slice(0, 180))}</p>`,
        )
        .join('') || '<p>暂无匹配热点。首次同步的内容可在“全部”中查看。</p>';
    el('[data-op="more"]').hidden = rows.length < 50;
  }
  root.onclick = async (e) => {
    const btn = e.target.closest('[data-op]');
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    try {
      const op = btn.dataset.op;
      if (op === 'baseline') {
        el('#lt-view').value = 'all';
        el('#lt-state').value = 'baseline';
        el('#lt-query').value = '';
        el('#lt-source').value = '';
        el('#lt-category').value = '';
        el('#lt-market').value = '';
        el('#lt-risk').value = '';
        el('#lt-keyword').value = '';
        el('#lt-from').value = '';
      }
      if (op === 'reload' || op === 'baseline') await refresh();
      if (op === 'global') await api('schedules/global', { enabled: !s.enabled });
      if (op === 'schedule') {
        const row = btn.closest('p');
        await api('schedules/' + row.dataset.id, {
          enabled: row.querySelector('input').checked,
          intervalSec: Math.round(60 * row.querySelector('input[type=number]').value),
        });
      }
      if (op === 'budget')
        await api('tagging', {
          tagging: el('#lt-on').checked,
          calls: +el('#lt-calls').value,
          tokens: +el('#lt-tokens').value,
          provider: el('#lt-model').value,
        });
      if (['budget', 'schedule', 'global'].includes(op)) return await mountLive(root);
      if (op === 'archive') {
        const x = rows[btn.dataset.index];
        await api('inbox/' + x.id, { revision: x.revision, archived: !x.archived });
      }
      if (['import', 'retry'].includes(op)) {
        const items = [...root.querySelectorAll('#lt-results input:checked')].map((n) => {
          const { id, revision } = rows[n.value];
          return { id, revision };
        });
        if (!items.length) throw Error('请先勾选热点');
        if (op === 'retry') {
          const r = await api('tagging/retry', { items }, 'POST');
          el('output').textContent = '新加入队列 ' + r.queued + ' 条，在途复用 ' + (r.reused || 0) + ' 条';
        } else {
          const args = {
            items,
            date: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date()),
            maxAgeHours: +el('#lt-hours').value,
          };
          const key = JSON.stringify(args);
          if (intent?.key !== key) intent = { key, requestId: crypto.randomUUID() };
          const r = await api('inbox/import', { ...args, requestId: intent.requestId }, 'POST');
          intent = null;
          el('output').textContent =
            '已创建批次 ' +
            r.batchId +
            '，共 ' +
            r.count +
            ' 条，复用标签 ' +
            r.reused +
            ' 条。请到批次页查看。';
        }
      }
      await load(op === 'more' ? rows.at(-1).id : '');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  };
  clearInterval(root.refreshTimer);
  const refresh = async () => {
    if (!root.isConnected) {
      clearInterval(root.refreshTimer);
      return;
    }
    if (document.hidden || !root.getClientRects().length) return;
    const [{ count }, current] = await Promise.all([api('inbox?count=1'), api('schedules')]);
    const active = current.items.filter(x => x.interval_sec);
    const successes = active.filter(x => x.success);
    const failed = active.filter(x => x.error);
    const paused = active.filter(x => x.paused_reason);
    const latest = Math.max(0, ...successes.map(x => x.success));
    el('#lt-progress').textContent = !current.enabled ? '全局轮询已暂停'
      : !active.length ? '尚未设置轮询来源，请勾选并保存来源'
      : `已成功同步 ${successes.length}/${active.length} 个来源`
        + (failed.length ? ` · 最近失败 ${failed.length} 个` : '')
        + (paused.length ? ` · 已暂停 ${paused.length} 个` : '')
        + (latest ? ' · 最近成功 ' + time(latest) : failed.length ? ' · 等待重试' : ' · 等待首次同步');
    for (const x of current.items) {
      const line = el('[data-sync="' + x.id + '"]');
      if (!line) continue;
      const next = !current.enabled || !x.interval_sec ? '—'
        : x.paused_reason ? '已暂停' : x.next_due <= Date.now() ? '已到期，等待结果' : time(x.next_due);
      const health = x.paused_reason ? '已暂停：' + x.paused_reason + '，请检查来源后重新保存'
        : '上次成功 ' + time(x.success) + ' · 下次 ' + next + (x.last_changed ? ' · 最近新增 ' + x.last_changed : '') + (x.possibly_missed ? ' · 可能漏采' : '') + ' ' + (x.error || '');
      line.textContent = health;
    }
    el('#lt-count').textContent = ' · 待处理 ' + count;
  };
  root.refreshTimer = setInterval(() => refresh().catch(() => {}), 15000);
  await Promise.all([refresh(), load()]);
}
