import fs from 'node:fs';
import puppeteer from 'puppeteer';

export async function composeFigures(files, {source, heading, index, tokens, chrome}) {
  const kind = /sequenceDiagram/i.test(source) ? ['交互时序','SEQUENCE'] :
    /stateDiagram/i.test(source) ? ['状态流转','STATES'] : ['流程图解','PROCESS'];
  const colors = tokens.colors || {};
  const browser = await puppeteer.launch({headless:true,...(chrome ? {executablePath:chrome} : {})});
  try {
    const page = await browser.newPage();
    await page.setViewport({width:336,height:720,deviceScaleFactor:3});
    await page.setContent(`<style>
      *{box-sizing:border-box}body{margin:0;font-family:"Microsoft YaHei",sans-serif}
      main{background:var(--paper);color:var(--ink);border-top:4px solid var(--ink)}
      header,footer{display:flex;align-items:center;justify-content:space-between}
      header{margin:0 10px;height:32px;border-bottom:1px solid var(--ink);font:700 10px Arial;letter-spacing:1.6px}
      b{background:var(--accent);color:white;padding:4px 7px;letter-spacing:1px}
      h1{margin:11px 10px 12px;font:700 22px/1.33 "Songti SC",SimSun,serif;text-wrap:balance;overflow-wrap:anywhere}
      img{display:block;max-width:100%;margin:auto}
      footer{margin:9px 10px 0;border-top:1px solid var(--ink);padding:8px 0 10px;font-size:11px;font-weight:700;letter-spacing:1px}
      aside{display:flex;gap:3px}i{width:19px;height:4px;background:var(--accent);opacity:.2}i.active{opacity:1}
    </style><main><header><b></b><span></span></header><h1></h1><img><footer><div></div><aside></aside></footer></main>`);
    const outputs=[];
    for(const [n,file] of files.entries()){
      await page.evaluate(async ({kind,heading,index,n,count,colors,png})=>{
        const el = s=>document.querySelector(s);
        for(const [key,value] of Object.entries({paper:colors.background||'#ffffff',ink:colors.text||'#202522',accent:colors.accent||'#af402f'}))
          el('main').style.setProperty('--'+key,value);
        const num=v=>String(v).padStart(2,'0');
        el('b').textContent='FIG. '+num(index);
        el('span').textContent=kind[1]+'   /   '+num(n+1);
        el('h1').textContent=heading||kind[0];
        el('div').textContent=(heading?kind[0]+'　':'')+'第 '+(n+1)+' / '+count+' 幅';
        el('aside').replaceChildren();
        for(let j=0;j<count;j++)el('aside').append(Object.assign(document.createElement('i'),{className:j===n?'active':''}));
        el('img').src='data:image/png;base64,'+png;
        await el('img').decode();
        await document.fonts.ready;
      },{kind,heading,index,n,count:files.length,colors,png:fs.readFileSync(file,'base64')});
      outputs.push(await (await page.$('main')).screenshot());
    }
    outputs.forEach((data,i)=>fs.writeFileSync(files[i],data));
  } finally {await browser.close();}
}
