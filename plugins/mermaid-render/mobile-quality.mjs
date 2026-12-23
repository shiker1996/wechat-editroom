export function assessLabels({width, labels}, displayWidth = 336) {
  const sizes = labels.map(l => l.fontSize * displayWidth / width);
  return {displayWidth, minFontPx:sizes.length ? Math.round(Math.min(...sizes)*10)/10 : null,
    overlaps:labels.reduce((n,a,i) => n + labels.slice(i+1).filter(b =>
      Math.min(a.right,b.right)-Math.max(a.left,b.left)>2 &&
      Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>2).length,0)};
}

// Only translate the unambiguous subset. All other syntax keeps the native PNG.
export function readDiagram(source) {
  const lines=source.trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const header=lines.shift();
  if (!lines.length || lines.length>120 || lines.some(s=>/[<>;&`]/.test(s.replace(/--?>>?/g,'')))) return null;
  if (header==='sequenceDiagram') return readSequence(lines);
  const state=header==='stateDiagram-v2';
  if (!state && !/^(graph|flowchart) (TB|TD|LR|RL|BT)$/.test(header)) return null;
  const nodes=new Map(), edges=[], focus=new Set();
  function node(value, from) {
    const m=state ? /^(\[\*\]|[\p{L}\d_]+)$/u.exec(value) :
      /^([\p{L}_][\p{L}\d_-]*)(?:\[([^\[\]"]+)\]|\{([^{}"]+)\}|\(([^()"]+)\))?$/u.exec(value);
    if(!m) return null;
    const id=m[1]==='[*]' ? (from?'@start':'@end') : m[1];
    const title=m[2]||m[3]||m[4];
    const current=nodes.get(id) || {id,n:nodes.size+1,title:id==='@start'?'开始':id==='@end'?'结束':id,edges:[]};
    if(title) {
      if(current.declaration && current.declaration!==value) return null;
      Object.assign(current,{title,decision:!!m[3],declaration:value});
    }
    nodes.set(id,current);
    return current;
  }
  for(const line of lines) {
    if(!state && line==='classDef aiFocus stroke-width:4px') continue;
    const cls=!state && /^class ([\w,-]+) aiFocus$/.exec(line);
    if(cls){for(const id of cls[1].split(',')) focus.add(id);continue;}
    const m=state ? /^(\S+)\s*-->\s*([^:\s]+)(?:\s*:\s*(.+))?$/.exec(line) :
      /^(.+?)\s*-->\s*(?:\|([^|]+)\|\s*)?(.+)$/.exec(line);
    if(!m) return null;
    const a=node(m[1],true), b=node(m[state?2:3],false);
    if(!a||!b) return null;
    const edge={from:a.id,to:b.id,label:m[state?3:2]||'',raw:line,order:edges.length};
    a.edges.push(edge); edges.push(edge);
  }
  if(!edges.length || [...focus].some(id=>!nodes.has(id))) return null;
  const rows=[...nodes.values()];
  for(const row of rows) row.focus=focus.has(row.id);
  return {kind:state?'state':'flow',rows,edges};
}

function readSequence(lines) {
  const actors=new Map(), rows=[], edges=[];
  let block=null, branch=null;
  for(const line of lines) {
    const actor=/^participant (\w+) as (.+)$/.exec(line);
    if(actor && !rows.length && !actors.has(actor[1])) {actors.set(actor[1],actor[2]);continue;}
    if(line.startsWith('alt ') && !block) {
      block={branches:[]}; rows.push(block);
      branch={title:line.slice(4),edges:[]};block.branches.push(branch);continue;
    }
    if(line.startsWith('else ') && block && branch.edges.length) {
      branch={title:line.slice(5),edges:[]};block.branches.push(branch);continue;
    }
    if(line==='end' && block && branch.edges.length){block=branch=null;continue;}
    const m=/^(\w+)(--?>>)(\w+)\s*:\s*(.+)$/.exec(line);
    if(!m || !actors.has(m[1]) || !actors.has(m[3])) return null;
    const edge={from:m[1],to:m[3],dashed:m[2]==='-->>',label:m[4],raw:line,order:edges.length};
    edges.push(edge);
    if(branch) branch.edges.push(edge); else rows.push({edges:[edge]});
  }
  if(block || !edges.length || new Set(actors.values()).size!==actors.size ||
     [...actors.keys()].some(id=>!edges.some(e=>e.from===id||e.to===id))) return null;
  return {kind:'sequence',actors,rows,edges};
}

export function relations(rows) {
  return rows.flatMap(row=>row.branches ? row.branches.flatMap(b=>b.edges) : row.edges);
}

// Allow only a single forward bridge between complete stages. An open
// exchange or a conditional sequence cannot straddle a page boundary.
export function logicalCuts(model) {
  const {rows,edges,kind}=model, cuts=[];
  if(kind==='sequence') {
    const pending=[];
    for(const [i,row] of rows.entries()) {
      if(row.branches) break;
      const [e]=row.edges;
      if(!e.dashed) pending.push(e);
      else if(pending.at(-1)?.from===e.to && pending.at(-1)?.to===e.from) pending.pop();
      else break;
      if(!pending.length && i+1<rows.length) cuts.push(i+1);
    }
  } else {
    const left=new Set();
    for(let i=1;i<rows.length;i++) {
      left.add(rows[i-1].id);
      const crossing=edges.filter(e=>left.has(e.from)!==left.has(e.to));
      if(crossing.length===1 && crossing[0].from===rows[i-1].id &&
         crossing[0].to===rows[i].id && rows[i-1].edges.length===1 &&
         !rows[i-1].decision && !rows[i-1].id.startsWith('@') && !rows[i].id.startsWith('@')) cuts.push(i);
    }
  }
  return cuts;
}

export function pagesFor(model, heights, limit=1120) {
  const sum=xs=>xs.reduce((a,b)=>a+b,0);
  if(sum(heights)<=limit) return [model.rows];
  const cuts=logicalCuts(model).filter(i=>i>=2 && model.rows.length-i>=2);
  const cost=i=>Math.max(sum(heights.slice(0,i)),sum(heights.slice(i)));
  const at=cuts.sort((a,b)=>cost(a)-cost(b))[0];
  if(!at || cost(at)>limit) return [model.rows];
  return [model.rows.slice(0,at),model.rows.slice(at)];
}
