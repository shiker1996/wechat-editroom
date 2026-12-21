// Executed in Chromium with a detached canvas so document CSS cannot alter the sampling canvas.
async function readPixels({png,runs}) {
  const image = new Image();
  image.src = 'data:image/png;base64,' + png;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width/devicePixelRatio);
  canvas.height = Math.round(image.height/devicePixelRatio);
  const ctx = canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  const luminance = rgb => rgb.reduce((sum,c,i) => {
    const v = c/255;
    return sum + [0.2126,0.7152,0.0722][i]*(v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
  },0.05);
  const contrast = (a,b) => { const ratio = luminance(a)/luminance(b); return Math.max(ratio,1/ratio); };
  const rgbHex = rgb => '#' + rgb.map(v => Math.max(0,Math.min(255,Math.round(v))).toString(16).padStart(2,'0')).join('');
  // Deterministic fallback for plain boxed text on a stable background: move the
  // measured ink toward black or white by the smallest step that clears every
  // sampled background with a margin. The caller still has to re-run the real
  // browser audit before accepting the override.
  const readableInk = (ink,backgrounds,minimum) => {
    let best = null;
    for (const target of [0,255]) {
      for (let step=1; step<=20; step++) {
        const t = step/20;
        const candidate = ink.map(v => Math.round(v+(target-v)*t));
        const guaranteed = Math.min(...backgrounds.map(bg => contrast(candidate,bg)));
        if (guaranteed >= minimum+0.15) {
          if (!best || t < best.t-1e-9 || (Math.abs(t-best.t)<1e-9 && guaranteed > best.ratio)) best = {t,ink:rgbHex(candidate),ratio:guaranteed};
          break;
        }
      }
    }
    return best;
  };
  const issues = [], warnings = [];
  for (const run of runs) {
    const {text,rect:r,ink,size,bold,alpha,role} = run;
    if (r.width < 3 || r.height < 3) continue;
    const minimumSize = role === 'body' ? 14 : role === 'auxiliary' ? 10 : 12;
    if (size < minimumSize) warnings.push({code:'SMALL_TEXT',text,size,role,minimumSize});
    if (!ink || ink==='none' || ink==='transparent' || /color\(/.test(ink) && !/^color\(srgb /.test(ink)) {
      warnings.push({code:'CHECK_COMPLEX_BACKGROUND',text,size});
      continue;
    }
    let channels;
    if (/^rgba?\(/.test(ink)) channels=ink.match(/[\d.]+/g).map(Number);
    else if (/^color\(srgb /.test(ink)) {
      const values=ink.slice(11,-1).match(/[\d.]+/g)?.map(Number);
      if (values?.length>=3) channels=[...values.slice(0,3).map(v=>v*255),values[3] ?? 1];
    }
    if (!channels || channels.length<3 || (channels[3] ?? 1)<=0 || alpha<=0) {
      warnings.push({code:'CHECK_COMPLEX_BACKGROUND',text,size});
      continue;
    }
    const [red,green,blue,a=1] = channels;
    const samples = [0.15,0.33,0.5,0.67,0.85].map(f => {
      const x = Math.floor(r.x+r.width*f), y = Math.floor(r.y+r.height/2);
      if (x<0 || y<0 || x>=canvas.width || y>=canvas.height) return null;
      const bg = Array.from(ctx.getImageData(x,y,1,1).data.slice(0,3));
      const fg = [red,green,blue].map((v,i) => bg[i]+(v-bg[i])*alpha*a);
      return {bg,ratio:contrast(fg,bg)};
    }).filter(Boolean);
    const ratios = samples.map(sample => sample.ratio);
    const minimum = size>=24 || (bold && size>=18.67) ? 3 : 4.5;
    if (!samples.length || Math.min(...ratios)>=minimum) continue;
    const detail = {text,ink,size,minimum,ratio:+Math.min(...ratios).toFixed(2)};
    if (samples.length===5 && Math.max(...ratios)<minimum && Math.max(...ratios)-Math.min(...ratios)<0.25) {
      // An ancestor opacity below 1 cannot be repaired by changing the text
      // colour alone; leave those for the model repair pass.
      const suggestion = alpha>=0.999 ? readableInk([red,green,blue],samples.map(sample=>sample.bg),minimum) : null;
      issues.push({...detail,code:'TEXT_CONTRAST_LOW',...(run.selector?{selector:run.selector}:{ }),...(run.svg===true?{svg:true}:{}),
        ...(suggestion?{suggestedInk:suggestion.ink,suggestedInkRatio:+suggestion.ratio.toFixed(2)}:{})});
    } else warnings.push({...detail,code:'CHECK_COMPLEX_BACKGROUND'});
  }
  return {issues,warnings};
}

export async function measureReadability(page,selector,measurements) {
  const elements = await page.$$(selector);
  // Preserve currentColor backgrounds, borders and geometry while hiding glyphs.
  await page.addStyleTag({content:'*{-webkit-text-fill-color:transparent!important;text-shadow:none!important}svg text,svg tspan{fill:transparent!important;stroke:none!important}'});
  for (const item of measurements) {
    const {width,height} = item.pageStyle;
    const runs = item.readabilityRuns;
    delete item.readabilityRuns;
    if (!runs.length || width<1 || height<1 || width>800 || height>1400) continue;
    const png = await elements[item.page-1].screenshot({encoding:'base64'});
    item.pageStyle.readability = await page.evaluate(readPixels,{png,runs});
  }
}
