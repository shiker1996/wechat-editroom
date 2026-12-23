import { composeFigures } from './figure.mjs';
import fs from 'node:fs';
import puppeteer from 'puppeteer';
import {readDiagram, pagesFor, relations, assessLabels} from './mobile-quality.mjs';

const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const rect=(x,y,w,h,fill,stroke='none',r=4)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}"/>`;
const label=(x,y,lines,size=15,color='var(--ink)',weight=500)=>lines.map((l,i)=>
  `<text x="${x}" y="${y+(i-(lines.length-1)/2)*(size+4)}" fill="${color}" font-size="${size}" font-weight="${weight}" text-anchor="middle" dominant-baseline="central">${esc(l)}</text>`).join('');
function wrap(str,max){
  const chars=Array.from(str);
  const ends=new Set();
  let pos=0;
  for(const {segment} of new Intl.Segmenter('zh',{granularity:'word'}).segment(str)){
    pos+=Array.from(segment).length; ends.add(pos);
  }
  const out=[];
  for(let i=0;i<chars.length;){
    const rest=chars.length-i, count=Math.ceil(rest/max);
    let n=Math.ceil(rest/count);
    if(count>1){
      const options=Array.from({length:max},(_,j)=>j+1).filter(k=>rest-k<=(count-1)*max &&
        ends.has(i+k) && !/[？。，、！：]/.test(chars[i+k]));
      if(options.length)n=options.sort((a,b)=>Math.abs(a-n)-Math.abs(b-n))[0];
    }
    out.push(chars.slice(i,i+n).join('')); i+=n;
  }
  return out;
}
const weight=lines=>Math.max(...lines.map(l=>Array.from(l).length));
const arrow=(e,d,back=false)=>`<path data-edge="${e.order}" d="${d}" stroke="${back?'var(--return)':'var(--accent)'}" stroke-width="1.6" stroke-linejoin="round" fill="none" marker-end="url(#${back?'return':'head'})" ${e.dashed||back?'stroke-dasharray="5 3"':''}/>`;
function sequence(model,group){
  const actors=[...model.actors], step=328/actors.length;
  if(step<60 || actors.some(([,name])=>name.length>8))return null;
  const x=id=>4+step*(actors.findIndex(([key])=>key===id)+.5);
  const max=Math.floor((step-6)/14);
  const height=16+18*Math.max(...actors.map(([,name])=>wrap(name,max).length));
  let y=height+14, body='';
  function message(e){
    const a=x(e.from), b=x(e.to);
    const lines=wrap(e.label,17), w=weight(lines)*14+8, h=lines.length*18+4;
    const mid=Math.max(w/2+3,Math.min(333-w/2,(a+b)/2));
    body+=rect(mid-w/2,y,w,h,'var(--paper)')+label(mid,y+h/2,lines,14);
    y+=h+6;
    body+=`<circle cx="${a}" cy="${y}" r="3" fill="var(--accent)"/>`;
    body+=arrow(e,a===b?`M${a} ${y}h${a>168?-24:24}v16H${b}`:`M${a} ${y}H${b}`);
    y+=a===b?34:18;
  }
  for(const row of group){
    if(!row.branches){message(row.edges[0]); continue;}
    for(const [i,b] of row.branches.entries()){
      const text=wrap((i?'否则 · ':'如果 · ')+b.title,19),h=text.length*18+10;
      body+=rect(4,y,328,h,i?'var(--ink)':'var(--accent)','none',0)+label(168,y+h/2,text,14,'var(--paper)',700);
      y+=h+9;
      b.edges.forEach(message);
    }
    body+=`<path d="M4 ${y-6}H332" stroke="var(--accent)" stroke-dasharray="4 4"/>`;
  }
  const head=actors.map(([id,name])=>rect(x(id)-step/2+2,2,step-4,height,'var(--ink)')+
    label(x(id),2+height/2,wrap(name,max),14,'var(--paper)',700)+
    `<path d="M${x(id)} ${height+2}V${y}" stroke="var(--accent)" opacity=".55" stroke-dasharray="3 4"/>`).join('');
  return {w:336,h:y+5,body:head+body};
}

async function graph(model,group,columns,strategy){
  const edges=relations(group);
  const nodes=model.rows.filter(r=>group.includes(r)||edges.some(e=>e.to===r.id));
  const children=nodes.map((r,i)=>{
    const lines=wrap(r.title,columns);
    const dot=r.id.startsWith('@');
    return {id:'n'+r.n,width:dot?18:weight(lines)*16+(r.decision?32:16),height:dot?18:lines.length*20+18};
  });
  const node=id=>nodes.find(n=>n.id===id);
  const info=edges.map(e=>{
    const lines=wrap(e.label,5);
    return {id:'e'+e.order,sources:['n'+node(e.from).n],targets:['n'+node(e.to).n],
      labels:e.label?[{text:e.label,width:weight(lines)*14+6,height:lines.length*18+2}]:[]};
  });
  const {default:ELK}=await import('elkjs/lib/elk.bundled.js');
  const g=await new ELK().layout({id:'g',children,edges:info,layoutOptions:{
    'elk.algorithm':'layered','elk.direction':'DOWN','elk.edgeRouting':'ORTHOGONAL',
    'elk.padding':'[top=10,left=7,bottom=10,right=7]','elk.spacing.nodeNode':'14',
    'elk.layered.spacing.nodeNodeBetweenLayers':'36','elk.layered.spacing.edgeNodeBetweenLayers':'10',
    'elk.layered.nodePlacement.strategy':strategy,'elk.layered.considerModelOrder.strategy':'NODES_AND_EDGES',
    'elk.edgeLabels.placement':'CENTER','elk.layered.mergeEdges':'false'
  }});
  let paths='',labels='',boxes='';
  for(const edge of g.edges){
    const e=edges.find(item=>'e'+item.order===edge.id);
    if(edge.sections?.length!==1)return null;
    const s=edge.sections[0],pts=[s.startPoint,...s.bendPoints||[],s.endPoint];
    const d='M'+pts.map(p=>p.x+','+p.y).join(' L');
    const line=arrow(e,d,s.endPoint.y<s.startPoint.y);
    const halo='<path d="'+d+'" fill="none" stroke="var(--paper)" stroke-width="5"/>';
    paths+=halo+line;
    for(const l of edge.labels||[])labels+=rect(l.x,l.y,l.width,l.height,'var(--paper)')+
      label(l.x+l.width/2,l.y+l.height/2,wrap(e.label,5),14);
  }
  for(const {id,x,y,width:w,height:h} of g.children){
    const r=nodes.find(n=>'n'+n.n===id), cx=x+w/2,cy=y+h/2;
    if(r.id.startsWith('@')){
      boxes+=`<circle cx="${cx}" cy="${cy}" r="8" fill="var(--accent)"/>`;
      if(r.id==='@end')boxes+=`<circle cx="${cx}" cy="${cy}" r="6" fill="none" stroke="var(--paper)" stroke-width="2"/>`;
      continue;
    }
    const dark=r.decision||r.focus;
    boxes+=r.decision?`<path d="M${x} ${cy} l12 -${h/2} h${w-24} l12 ${h/2} -12 ${h/2} h-${w-24}Z" fill="var(--ink)" stroke="var(--gold)" stroke-width="2"/>`:
      rect(x,y,w,h,dark?'var(--ink)':'var(--wash)','var(--accent)',model.kind==='state'?h/2:4);
    boxes+=label(cx,cy,wrap(r.title,columns),16,dark?'var(--paper)':'var(--ink)',700);
  }
  return {w:g.width,h:g.height,body:paths+boxes+labels};
}
export async function renderReadingView(options){
  const {source,pngPath,tokens,chrome}=options;
  const model=readDiagram(source);
  if(!model)return null;
  const browser=await puppeteer.launch({headless:true,...(chrome?{executablePath:chrome}:{})});
  try{
    const page=await browser.newPage();
    await page.setViewport({width:336,height:900,deviceScaleFactor:3});
    async function draw(group){
      let best;
      const attempts=model.kind==='sequence'?[[5]]:[8,6,5,4].flatMap(n=>['NETWORK_SIMPLEX','BRANDES_KOEPF'].map(strategy=>[n,strategy]));
      for(const [columns,strategy] of attempts){
        const chart=model.kind==='sequence'?sequence(model,group):await graph(model,group,columns,strategy);
        if(!chart)continue;
        const {w,h,body}=chart;
        const width=Math.min(w*1.12,336), height=Math.ceil(h*width/w);
        const markers=['head','return'].map((id,i)=>`<marker id="${id}" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L10 5L0 10Z" fill="var(--${i?'return':'accent'})"/></marker>`).join('');
        await page.setContent(`<style>body{margin:0;background:var(--paper);font-family:"Microsoft YaHei",sans-serif}svg{display:block;margin:auto}</style><svg width="${width}" height="${height}" viewBox="0 0 ${w} ${h}"><defs>${markers}</defs>${body}</svg>`);
        const metrics=await page.evaluate(async c=>{
          const root=document.documentElement.style;
          for(const [k,v] of Object.entries({accent:c.accent||'#096b60',paper:c.background||'#fff',ink:c.text||'#18343a',gold:c.accentSecondary||'#c28028'}))root.setProperty('--'+k,v);
          root.setProperty('--return','color-mix(in srgb,var(--gold) 80%,var(--ink))');
          root.setProperty('--wash','color-mix(in srgb,var(--accent) 9%,var(--paper))');
          await document.fonts.ready;
          const labels=[...document.querySelectorAll('text')].map(t=>({...t.getBoundingClientRect().toJSON(),fontSize:parseFloat(t.getAttribute('font-size'))*t.getScreenCTM().a}));
          const paths=[...document.querySelectorAll('[data-edge]')];
          const lines=paths.map(p=>p.getAttribute('d').slice(1).split(' L').map(v=>v.split(',').map(Number)));
          let crossings=0;
          for(const a of lines)for(const b of lines)if(a!==b)
            for(let i=1;i<a.length;i++)for(let j=1;j<b.length;j++){
              const [x,y]=a[i],[u,v]=a[i-1],[l,m]=b[j],[r,s]=b[j-1];
              if(x===u && m===s && (x-l)*(x-r)<0 && (m-y)*(m-v)<0)crossings++;
            }
          return {labels,crossings,ids:paths.map(p=>+p.dataset.edge)};
        },tokens.colors||{});
        const scores=[320,336,375].map(v=>assessLabels({width:336,labels:metrics.labels},v));
        const score=scores[0];
        if(score.overlaps||!score.minFontPx)continue;
        const rank=Math.min(14,score.minFontPx)-metrics.crossings*.45-height/1300+columns*.07;
        if(!best||rank>best.rank)best={rank,ids:metrics.ids,check:{scores,height,estimatedCrossings:metrics.crossings,labelCount:metrics.labels.length},
          bytes:height>3400?null:await page.screenshot({clip:{x:0,y:0,width:336,height},captureBeyondViewport:true})};
        if(score.minFontPx>=13 && !metrics.crossings)break;
      }
      return best;
    }
    const full=await draw(model.rows);
    if(!full)return null;
    let views=[full];
    if(full.check.height>1280 || full.check.scores[0].minFontPx<12){
      const groups=pagesFor(model,model.rows.map(()=>Math.max(1121,full.check.height)/model.rows.length));
      if(groups.length>1){
        const parts=[];
        for(const group of groups)parts.push(await draw(group));
        if(parts.every(p=>p&&p.check.scores[0].minFontPx>=12&&p.check.height<full.check.height))views=parts;
      }
    }
    if(views.some(v=>!v.bytes||v.check.scores[0].minFontPx<12))return null;
    const ids=views.flatMap(v=>v.ids);
    if(model.kind!=='sequence')ids.sort((a,b)=>a-b);
    if(ids.length!==model.edges.length || ids.some((id,i)=>id!==i))return null;
    const files=views.map((v,i)=>pngPath.replace(/\.png$/,views.length>1?'-stage-'+(i+1)+'.png':'-graph.png'));
    files.forEach((f,i)=>fs.writeFileSync(f,views[i].bytes));
    await composeFigures(files,options);
    return {files,coverage:ids.length,checks:views.map(v=>v.check)};
  } finally {await browser.close();}
}
