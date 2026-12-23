const DEFAULT_COLORS={background:'#FFFFFF',surface:'#FFFFFF',text:'#202522',muted:'#6C736E',accent:'#C4473A',accentSecondary:'#D99A63',line:'#D8D3C9',inverseText:'#FFFFFF'};
function clamp(value,fallback,min,max){const number=Number(value);return Number.isFinite(number)?Math.min(max,Math.max(min,number)):fallback;}
function fontStack(kind='sans'){if(kind==='mono')return 'ui-monospace,"SFMono-Regular",Consolas,"Liberation Mono",monospace';if(kind==='serif')return 'Georgia,"Noto Serif SC","Songti SC","Microsoft YaHei",serif';return '"Microsoft YaHei UI","PingFang SC","Noto Sans SC",sans-serif';}
function theme(tokens = {}) {
  const colors = {...DEFAULT_COLORS, ...tokens.colors};
  const {family = 'sans', headingFamily = family, bodyPx} = tokens.typography || {};
  return {
    colors, fontFamily:fontStack(family), headingFontFamily:fontStack(headingFamily),
    nodeSize:clamp(Number(bodyPx)-2,14,11,17),
    radius:clamp(tokens.shape?.radiusPx,8,0,18),
    borderWidth:clamp(tokens.shape?.borderWidthPx,1,1,3),
    surface:colors.surface,
  };
}

function tint(base, ink, amount) {
  if (![base,ink].every(color => /^#[0-9a-f]{6}$/i.test(color))) return base;
  return '#' + [1,3,5].map(i => {
    const channel = color => parseInt(color.slice(i,i+2),16);
    return Math.round(channel(base)*(1-amount)+channel(ink)*amount).toString(16).padStart(2,'0');
  }).join('');
}

export function mermaidConfigForTheme(tokens = {}, source = "") {
  const t = theme(tokens);
  const {background, text, accent, muted, line, accentSecondary} = t.colors;
  const stateDiagram = /^stateDiagram(?:-v2)?\b/im.test(source);
  const size = stateDiagram ? Math.max(14,t.nodeSize) : Math.max(17,t.nodeSize+2);
  const labelSize = stateDiagram ? size-2 : size-1;
  const soft = tint(background,accent,.09);
  const strong = tint(background,accent,.2);
  const decision = tint(background,accentSecondary,.16);
  const radius = Math.min(4,t.radius);
  return {
    theme:'base',
    themeVariables:{
      background, primaryColor:soft, primaryTextColor:text, primaryBorderColor:accent,
      lineColor:muted, textColor:text, nodeBorder:accent, mainBkg:soft,
      clusterBkg:t.surface, clusterBorder:line, edgeLabelBackground:background,
      secondaryColor:decision, secondaryTextColor:text, secondaryBorderColor:accentSecondary,
      tertiaryColor:background, fontFamily:t.fontFamily, fontSize:size+'px',
      actorBkg:text, actorBorder:text, actorTextColor:background, actorLineColor:muted,
      signalColor:accent, signalTextColor:text, noteBkgColor:decision, noteTextColor:text,
      noteBorderColor:accentSecondary, activationBkgColor:soft, activationBorderColor:accent,
      transitionColor:muted, transitionLabelColor:text, stateBkg:soft, stateLabelColor:text,
    },
    themeCSS:`
      .node rect,.cluster rect,rect.actor{rx:${radius}px;ry:${radius}px}
      .node polygon{fill:${decision};stroke:${accentSecondary}}
      .node .label,.nodeLabel,.actor,.messageText{font-family:${t.fontFamily}}
      .node.aiFocus rect,.node.aiFocus polygon,.node.aiFocus circle{fill:${text}!important;stroke:${text};stroke-width:2px}
      .node.aiFocus .label,.node.aiFocus .nodeLabel,.cluster-label .nodeLabel,text.actor tspan{font-weight:700}
      .node.aiFocus .nodeLabel,.node.aiFocus .nodeLabel p{color:${background}!important}
      .cluster-label .nodeLabel{font-family:${t.headingFontFamily}}
      .cluster rect{stroke-width:${t.borderWidth}px}
      .edgeLabel{color:${text}}
      .edgeLabel .label,.edgeLabel p,.edgeLabel span{font-size:${labelSize}px;font-weight:500}
      .edgePath .path,.flowchart-link,.transition{stroke-width:1.7px}
      .actor-line{stroke-dasharray:4 5;stroke-width:1.2px;opacity:.6}
      .messageLine0,.messageLine1{stroke-width:1.8px}
      .messageLine1{stroke-dasharray:6 4}
      .statediagram-state rect{fill:${strong};stroke:${accent};stroke-width:1.6px}
      .statediagram-state .nodeLabel{font-weight:600}
      .state-start{fill:${accent}}
      .state-end{stroke:${accent}}
      .titleText,.messageText,.labelText{font-family:${t.headingFontFamily}}
      .sequenceNumber{fill:${accent};font-weight:700}
      .note rect,.noteBox{fill:${decision};stroke:${accentSecondary}}
      .statediagram-note rect{fill:${decision};stroke:${accentSecondary}}
      .divider{stroke:${line}}
    `,
    flowchart:{curve:'basis',nodeSpacing:24,rankSpacing:38,padding:12,diagramPadding:14,wrappingWidth:175,htmlLabels:true},
    sequence:{width:86,height:44,actorMargin:24,diagramMarginX:14,diagramMarginY:14,
      actorFontFamily:t.fontFamily,messageFontFamily:t.fontFamily,noteFontFamily:t.fontFamily,
      actorFontSize:size,messageFontSize:size,noteFontSize:size-1,messageMargin:34,
      mirrorActors:false,wrap:true,wrapPadding:6},
    state:{padding:15,nodeSpacing:32,rankSpacing:38},
  };
}

export function mermaidSourceWithTheme(source, tokens = {}) {
  if (/^\s*%%\{init:/i.test(source)) return source;
  // Keep short horizontal diagrams and author-defined subgraph directions intact.
  let body = source.trim();
  const arrowCount = line => ['-->', '==>', '-.->'].reduce((count, arrow) => count + line.split(arrow).length - 1, 0);
  const edges = body.split(/\r?\n/).filter(line => !/^\s*%%/.test(line) && arrowCount(line) > 0);
  const starts = new Set(edges.map(line => line.trim().match(/^[\w-]+/)?.[0]));
  const chain = edges.some(line => arrowCount(line) >= 3);
  if ((chain || starts.size >= 3) && !/^\s*subgraph\b/m.test(body)) {
    body = body.replace(/^((?:flowchart|graph)\s+)LR\b/i,'$1TB');
  }
  return `%%{init: ${JSON.stringify(mermaidConfigForTheme(tokens,body))} }%%\n${body}`;
}
