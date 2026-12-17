import { choices, comparison } from '../../articles/application/infographic-design.mjs';

export const visualBrief = {
  directions:['科技杂志·非对称排印','产品发布·主体特写','工程蓝图·结构线与注解','数据新闻·标尺与口径',
    '操作手册·截图及局部标记','情境漫画·分镜叙事','瑞士网格·标题与色块','数字工业·终端与仪表'],
  covers:[
    '主标题 · 两到三行，关键词对齐同一基线，下方仅保留一条解释',
    '产品特写 · 主体占半幅，标题放在对象外侧，保留识别特征',
    '前后对照 · 同尺度并列，两侧标清输入和结果，避免虚构效果',
    '关键数字 · 单一数字与单位组成焦点，紧邻标注样本及统计范围',
    '痛点场景 · 用人物动作或任务对象表现困境，标题置于动作反方向留白',
    '结构解剖 · 中央主体配两到三根引线，注释不穿越标题',
    '杂志专题 · 非对称分栏，一主一辅，次栏仅承载证据或来源',
    '实测截图 · 仅限已确认实测，裁出关键界面并标注一个操作点',
  ],
  instructions:'遵循已选范式和冻结事实，从候选方向中选取或自拟。封面以缩略图能认出对象和作用为目标，只保留一个视觉焦点。将选择落实到已有 visualDirection、focus、treatment、primaryVisual 字段。用不同阅读任务安排疏密，避免连续矩形列表。素材仅是待核验线索，须确认来源和用途，不引用外链图、不伪造实测。比例条须同口径且零起点，保留单位与区间。组件建议不能改变事实、页序或允许版式。',
};

export function statIntervals(items) {
  if (items.length<2 || items.length>8) return null;
  return comparison(items.map(i => ({value:String(i?.num ?? i?.value ?? i ?? '')})));
}

function component(block) {
  const items = Array.isArray(block.items) ? block.items : [];
  if (block.type==='stats') {
    const bars = statIntervals(items);
    return bars ? {kind:'comparison',percentRanges:bars} : {kind:'metrics'};
  }
  if (block.type==='timeline' && items.length) {
    const events = items.map(i => ({label:String(i?.time || i?.date || ''),value:String(i?.title || i?.event || i?.label || '')}));
    return {kind:choices({kind:'timeline',items:events})[0]};
  }
  return {kind:({steps:'编号路径与关键动作',compare:'同维对照',diagram:'依赖节点与分支',note:'口径脚注',list:'分组索引'})[block.type] || '摘要'};
}

export function editorialPlan(pages, facts='') {
  const media = [];
  const used = new Set();
  // Keep only references. Rendering never fetches a remote URL from a fact sheet.
  const source = String(facts).slice(0,300000);
  for (const m of source.matchAll(/!\[([^\]\n]{0,90})\]\(([^\s)]+)\)|<img\b[^>]{0,300}?\bsrc=["']([^"']+)["']/gi)) {
    const ref = m[2] || m[3];
    if (!/^(?:https:\/\/|[\w./-]+\.(?:png|jpg|jpeg|webp|gif)$)/i.test(ref) || ref.length>350 ||
        /badge|shields\.io|^\/|\.\.\//i.test(ref) || media.some(v=>v.ref===ref)) continue;
    media.push({ref,label:m[1] || ''});
    if (media.length===24) break;
  }
  return pages.map((page,i) => {
    const blocks = Array.isArray(page.content_blocks) ? page.content_blocks.filter(Boolean) : [];
    const components = blocks.map(component);
    const topic = [page.title,page.goal,page.lead,...blocks.map(b=>b.title)].join(' ');
    const tokens = [...new Set([...(topic.toLowerCase().match(/[a-z0-9]{3,}/g) || []),
      ...Array.from(topic.matchAll(/(?=([\u4e00-\u9fff]{2}))/g),m=>m[1])])];
    const candidates = media.filter(m=>!used.has(m.ref)).map(m=>({...m,score:tokens.filter(t=>(m.label+' '+m.ref).toLowerCase().includes(t)).length})).sort((a,b)=>b.score-a.score);
    const asset = candidates.find(m=>m.score>0);
    if (asset) used.add(asset.ref);
    const cover = i===0, end = i===pages.length-1;
    const task = cover ? '识别对象与用途' : end ? '总结适用边界' : page.goal || page.title;
    const density = cover || end ? '低' : blocks.some(b=>b.type==='steps') || blocks.length>=3 ? '高' : '中';
    const coverFocus = /对比|差异|前后/.test(topic) ? '前后对照' : asset ? '产品特写' :
      components.some(c=>c.kind==='comparison') ? '关键数字' : /架构|原理|机制/.test(topic) ? '结构解剖' : '主标题';
    return {page:i+1,task,density,components,...(cover ? {coverFocus} : {}),
      ...(asset ? {assetCandidate:{ref:asset.ref,label:asset.label,usage:cover?'主体特写':'局部放大与编号标注'}} : {})};
  });
}
