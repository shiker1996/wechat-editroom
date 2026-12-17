import { createHash } from 'node:crypto';

export const layouts = {
  milestones:'短时间轴，横向并列', rail:'纵向时间轴，长文优先', alternating:'交错叙事，短事件', turning:'突出有依据的关键转折',
  comparison:'同单位零起点比例条，区间分色', metrics:'独立指标矩阵', ledger:'逐行明细，长文字或异质指标',
  spotlight:'有明确核心指标时放大该项', versus:'双指标对照，保留原始顺序', folio:'非对称数字专题',
  flow:'纵向流程和分支', layers:'分层技术架构', sequence:'单链步骤编号', hub:'突出中心分发节点',
  pair:'双实体直接连接', lanes:'多关系逐行对照', network:'自动正交布线与属性表', hierarchy:'自左向右的层级关系',
};

export function comparison(items) {
  if (!items.length) return null;
  const matches = items.map(i => i.value.trim().match(/^(\d+(?:\.\d+)?)(?:\s*[-–—~～至]\s*(\d+(?:\.\d+)?))?\s*(%|％|元(?:\/天|\/月|\/年)?|人|次|家|件|台|万|亿|万元|亿元|秒|分钟|小时|天|公里|GB|MB)$/u));
  if (!matches.every(m => m && m[3] === matches[0][3])) return null;
  const intervals = matches.map(([,a,b]) => [+a, +(b ?? a)]);
  const max = Math.max(...intervals.map(([,b]) => b));
  if (!Number.isFinite(max) || !max || intervals.some(([a,b]) => b < a)) return null;
  return intervals.map(([a,b]) => [100 * (a/max), 100 * (b/max)]);
}

export function choices(s) {
  const rows = s.items || [];
  switch (s.kind) {
    case 'timeline': {
      const compact = rows.every(i => i.label.length <= 9 && i.value.length <= 20);
      return [...(compact && rows.length <= 3 ? ['milestones'] : []),'rail',...(compact ? ['alternating'] : []),'turning'];
    }
    case 'datacard': {
      const compact = rows.length <= 4 && rows.every(i => i.value.length <= 12);
      return [...(comparison(rows) ? ['comparison'] : []),...(compact ? ['metrics'] : []),'ledger',
        ...(compact ? ['spotlight',rows.length === 2 ? 'versus' : 'folio'] : [])];
    }
    case 'diagram': {
      const degree = (n,k) => s.edges.filter(e => e[k] === n.id).length;
      const chain = s.edges.length === s.nodes.length-1 && s.nodes.every(n => degree(n,'from')<=1 && degree(n,'to')<=1);
      return ['flow','layers',...(chain ? ['sequence'] : []),...(s.nodes.some(n => degree(n,'from')>1) ? ['hub'] : [])];
    }
    case 'erdiagram': return s.entities.length === 2 && s.relationships.length === 1 ? ['pair'] : ['network','hierarchy','lanes'];
    default: return [];
  }
}

export function selectDesign(spec, proposal) {
  const allowed = choices(spec);
  const signature = createHash('sha256').update(JSON.stringify(spec)).digest('hex');
  const index = proposal?.highlightIndex;
  const valid = allowed.includes(proposal?.layout) && (!proposal.signature || proposal.signature === signature)
    && (!['turning','spotlight','folio'].includes(proposal.layout) || (Number.isInteger(index) && index >= 0 && index < spec.items.length));
  const layout = valid ? proposal.layout : allowed[0];
  const highlightIndex = ['turning','spotlight','folio'].includes(layout) ? index : null;
  return { layout, highlightIndex, signature };
}
