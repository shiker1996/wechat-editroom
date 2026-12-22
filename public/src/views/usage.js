import { request } from '../core/http.js';
import { escapeHtml as esc, toast } from '../core/ui.js';
import { modelKey, summarizeUsage } from './usage-model.js';

const storageKey = 'workbench.model-rates.cny.v1';
const num = n => n.toLocaleString('zh-CN');
const seconds = n => (n / 1000).toFixed(2) + ' 秒';
const price = row => row.priced ? '¥' + row.cost.toFixed(6) + (row.priced < row.calls ? '（部分）' : '') : '未计价';
const table = (headers, rows) => '<div class="usage-scroll"><table><thead><tr>' +
  headers.map(h => '<th>' + h + '</th>').join('') + '</tr></thead><tbody>' +
  rows.map(row => '<tr>' + row.map(cell => '<td>' + esc(String(cell)) + '</td>').join('') + '</tr>').join('') +
  '</tbody></table></div>';

export function bindUsage() {
  const panel = document.getElementById('usage-panel');
  if (!panel || panel.dataset.bound) return;
  panel.dataset.bound = 'true';
  panel.querySelector('a').onclick = () => { panel.open = false; };
  const scope = panel.querySelector('#usage-scope'), result = panel.querySelector('#usage-result');
  const prices = panel.querySelector('#usage-prices'), refresh = panel.querySelector('#usage-refresh');
  let scopes = [], models = [], rates = {};
  try { rates = JSON.parse(localStorage.getItem(storageKey)) || {}; } catch {}
  function render() {
    const selected = scopes.find(s => s.key === scope.value);
    const { total: t, rows } = summarizeUsage(selected ? [selected] : scopes, rates);
    const feedback = selected?.feedback;
    const cards = [['模型调用', t.calls + ' 次'], ['累计调用耗时', seconds(t.ms)],
      ['已记录输入 / 输出', t.calls > t.unknown ? num(t.input) + ' / ' + num(t.output) : '未知'], ['估算费用', price(t)]];
    result.innerHTML = '<div class="usage-cards">' + cards.map(([label,value]) => '<div><small>' + label +
      '</small><b>' + value + '</b></div>').join('') + '</div>' +
      '<p>计价覆盖 ' + t.priced + '/' + t.calls + ' 次 · 失败 ' + t.failed + ' 次 · 用量不完整 ' + t.unknown +
      ' 次（预估输入 ' + num(t.estimatedInput) + ' Token，未计费）</p>' +
      '<p>可比调用 ' + t.comparable + ' 次，其中重复输入 ' + t.repeats + ' 次。重复可能来自主动重跑。</p>' +
      (feedback ? '<p>已匹配文章 · ' + esc(feedback.date) + '　阅读 ' + num(feedback.reads) + '　分享 ' +
        num(feedback.shares) + '　读后关注 ' + num(feedback.follows) + '</p>' : '') +
      (rows.length ? table(['阶段 / 用途','服务 / 模型','调用','累计耗时','输入 / 输出','重复','估算费用'],
        rows.map(r => [r.stage, r.provider + ' / ' + r.model, r.calls, seconds(r.ms),
          r.calls > r.unknown ? num(r.input) + ' / ' + num(r.output) : '未知', r.repeats, price(r)])) : '<p>暂无模型调用记录</p>') +
      '<p>仅统计留存记录，按耗时降序。并行调用分别累计，按当前费率估算，不含缓存折扣及其他服务费用。</p>';
  }
  async function load() {
    if (refresh.disabled) return;
    refresh.disabled = true;
    result.textContent = '正在读取用量…';
    try {
      const data = await request('/api/system/usage', { cache: 'no-store' });
      const topic = data.topic;
      const confidence = { high: '高', medium: '中', low: '低' }[topic?.confidence] || '未标注';
      panel.querySelector('#usage-topic').textContent = topic
        ? ['账号选题建议', topic.end && '截至 ' + topic.end, topic.text, topic.basis, '置信度' + confidence].filter(Boolean).join(' · ')
        : '暂无账号选题建议，可在内容反哺页检查历史文章匹配情况。';
      const previous = scope.value;
      scopes = data.scopes.map(s => ({ ...s, key: JSON.stringify([s.batch,s.candidate,s.title]) }));
      scope.innerHTML = '<option value="">全部留存调用</option>' + scopes.map(s =>
        '<option value="' + esc(s.key) + '">' + esc(s.title + ' · ' + (s.batch || '无创作记录')) + '</option>').join('');
      if (scopes.some(s => s.key === previous)) scope.value = previous;
      models = [...new Map(scopes.flatMap(s => s.groups.map(row => [modelKey(row),row]))).values()];
      prices.innerHTML = models.map((row,i) => '<div><b>' + esc(row.provider + ' / ' + row.model) + '</b>' +
        ['输入','输出'].map((label,j) => '<label>' + label + '<input type="number" min="0" step="any" name="p' + i + j +
          '" value="' + esc(String(rates[modelKey(row)]?.[j] ?? '')) + '"></label>').join('') + '</div>').join('') +
        '<button class="outline-button" type="submit">保存到本浏览器</button> 每组留空可取消计价';
      panel.querySelector('#usage-health').innerHTML = data.sources.length ?
        table(['来源','成功 / 执行','成功率','成功但无内容','采集条数'], data.sources.map(s =>
          [s.name, s.successes + ' / ' + s.runs, Math.round(100*s.successes/s.runs) + '%', s.empty, s.items])) : '暂无采集记录';
      render();
    } catch (error) { result.textContent = '统计加载失败，请刷新。' + error.message; }
    finally { refresh.disabled = false; }
  }
  prices.onsubmit = event => {
    event.preventDefault();
    const next = { ...rates };
    for (const [i,row] of models.entries()) {
      const values = [0,1].map(j => prices.elements.namedItem('p'+i+j).value);
      if (values.every(v => v === '')) delete next[modelKey(row)];
      else if (values.includes('')) return toast('请同时填写输入和输出费率','error');
      else next[modelKey(row)] = values.map(Number);
    }
    try { localStorage.setItem(storageKey,JSON.stringify(next)); }
    catch { return toast('浏览器未能保存费率','error'); }
    rates = next;
    render();
    toast('模型费率已保存');
  };
  scope.onchange = render;
  refresh.onclick = load;
  panel.ontoggle = () => {
    panel.querySelector('summary em').textContent = panel.open ? '收起' : '查看';
    if (panel.open) load();
  };
  panel.onkeydown = event => {
    if (event.key === 'Escape') { panel.open = false; panel.querySelector('summary').focus(); }
  };
  if (panel.open) load();
}
