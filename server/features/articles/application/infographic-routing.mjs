import { escapeHtml } from '../../../shared/rendering/html-utils.mjs';

const cardinality = {one:'1',zero_or_one:'0..1',many:'N',zero_or_many:'0..N',one_or_many:'1..N'};
const measure = text => Array.from(text).length * 26 + 32;

// Reserve space for relation labels in the graph itself. Never shrink dense maps to fit.
export async function routeEntities(spec, layout, width) {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
  const ids = new Map(spec.entities.map((e,i) => [e.id,`node${i}`]));
  const children = spec.entities.map(e => ({
    id:ids.get(e.id), width:Math.max(114,measure(e.name)), height:64, name:e.name,
  }));
  const edges = spec.relationships.map((r,i) => ({
    id:`edge${i}`, sources:[ids.get(r.from)], targets:[ids.get(r.to)],
    labels:[[r.label,'CENTER'],[cardinality[r.fromCardinality],'TAIL'],[cardinality[r.toCardinality],'HEAD']]
      .map(([text,placement]) => ({text,width:measure(text)-16,height:34,
        layoutOptions:{'elk.edgeLabels.placement':placement}})),
  }));
  const elk = new ELK();
  for (const direction of layout === 'hierarchy' ? ['RIGHT','DOWN'] : ['DOWN','RIGHT']) {
    const graph = await elk.layout({id:'root',children,edges,layoutOptions:{
      'elk.algorithm':'layered','elk.direction':direction,'elk.edgeRouting':'ORTHOGONAL',
      'elk.spacing.nodeNode':'40','elk.spacing.edgeEdge':'30','elk.spacing.edgeNode':'28',
      'elk.layered.spacing.nodeNodeBetweenLayers':'26','elk.layered.mergeEdges':'false',
    }});
    if (graph.width > width || graph.height > 1550) continue;
    const boxes = [...graph.children,...graph.edges.flatMap(e => e.labels)];
    if (boxes.some((a,i) => !Number.isFinite(a.x+a.y) || boxes.slice(i+1).some(b =>
      a.x < b.x+b.width && b.x < a.x+a.width && a.y < b.y+b.height && b.y < a.y+a.height))) continue;
    const lines = graph.edges.map(e => e.sections.map(s => {
      const points = [s.startPoint,...(s.bendPoints||[]),s.endPoint].map(p => `${p.x},${p.y}`).join(' ');
      return `<polyline points="${points}" fill="none" stroke="var(--accent)" stroke-width="3"/>`;
    }).join('')).join('');
    const labels = boxes.map(b => `<g transform="translate(${b.x} ${b.y})">
      <rect width="${b.width}" height="${b.height}" rx="8" fill="${b.name ? 'var(--wash)' : 'var(--bg)'}"/>
      <text x="${b.width/2}" y="${b.height/2+8}" text-anchor="middle" font-size="${b.name ? 26 : 22}" font-weight="700" fill="var(--ink)">${escapeHtml(b.name || b.text)}</text></g>`).join('');
    return `<svg class="er-network" width="${graph.width}" height="${graph.height}" style="display:block;margin:auto">${lines}${labels}</svg>`;
  }
  return null;
}
