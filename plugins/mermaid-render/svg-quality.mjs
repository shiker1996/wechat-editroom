import { assessLabels } from './mobile-quality.mjs';
import { pathToFileURL } from 'node:url';

export async function inspectSvg(file, executablePath) {
  let browser;
  try {
    const {default:puppeteer} = await import('puppeteer');
    browser = await puppeteer.launch({headless:true, ...(executablePath ? {executablePath} : {}),
      args:['--no-sandbox','--disable-setuid-sandbox']});
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href);
    await page.evaluate(() => document.fonts.ready);
    const metrics = await page.evaluate(() => {
      const svg = document.querySelector('svg');
      if (!svg) throw new Error('缺少 SVG');
      const width = svg.viewBox.baseVal.width || svg.getBoundingClientRect().width;
      const elements = [...svg.querySelectorAll('foreignObject span.nodeLabel, foreignObject span.edgeLabel, text:not(:has(tspan)), text tspan')];
      const labels = elements.filter(e => e.textContent.trim() && e.getBoundingClientRect().width > 0).map(e => {
        const r=e.getBoundingClientRect();
        return {text:e.textContent, fontSize:parseFloat(getComputedStyle(e).fontSize), left:r.left, right:r.right, top:r.top, bottom:r.bottom};
      });
      const paths = [...svg.querySelectorAll('path.flowchart-link, .edgePath path.path, path.transition, .transition path')]
        .filter(p => typeof p.getTotalLength === 'function' && p.getTotalLength() > 0);
      const samples = paths.map(p => {
        const len=p.getTotalLength(), matrix=p.getScreenCTM();
        if (!matrix) return [];
        return Array.from({length:33}, (_,i) => {
          const point=p.getPointAtLength(len*i/32).matrixTransform(matrix);
          return {x:point.x,y:point.y};
        });
      });
      const cross=(a,b,c)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
      let crossings=0;
      for(let i=0;i<samples.length;i++) for(let j=i+1;j<samples.length;j++) {
        const a=samples[i], b=samples[j];
        if(!a.length || !b.length) continue;
        const near=(p,q)=>Math.hypot(p.x-q.x,p.y-q.y)<5;
        if([a[0],a.at(-1)].some(p=>[b[0],b.at(-1)].some(q=>near(p,q)))) continue;
        let hit=false;
        for(let u=1;u<a.length&&!hit;u++) for(let v=1;v<b.length;v++) {
          if(cross(a[u-1],a[u],b[v-1])*cross(a[u-1],a[u],b[v])<0 &&
             cross(b[v-1],b[v],a[u-1])*cross(b[v-1],b[v],a[u])<0) {hit=true;break;}
        }
        if(hit) crossings++;
      }
      return {width, labels, crossings, height:svg.viewBox.baseVal.height};
    });
    const scores = [320,336,375].map(w => assessLabels(metrics,w));
    return {scores, height:Math.ceil(metrics.height*Math.min(2,336/metrics.width)), width:metrics.width, labelCount:metrics.labels.length, estimatedCrossings:metrics.crossings};
  } catch(error) {
    return {error:String(error.message)};
  } finally { await browser?.close(); }
}

export function needsSplit(quality) {
  const score = quality.scores?.[0];
  return Boolean(score && (quality.height>1280 || score.minFontPx !== null && score.minFontPx < 12 || score.overlaps > 0 || quality.estimatedCrossings > 0));
}
