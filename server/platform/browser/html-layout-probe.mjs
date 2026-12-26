import { measureReadability } from './social-readability.mjs';
import puppeteer from 'puppeteer';

export function launchLayoutBrowser() {
  return puppeteer.launch({headless:true,args:['--no-sandbox','--disable-setuid-sandbox']});
}

/** Render a trusted HTML document in Chromium and report element box metrics. */
export async function probeHtmlLayout({ html, width = 375, height = 667, pageSelector = 'body', selectors = [], selectedPage = null, includeContactSheet = false, includeReadability = false, includeDesignMetrics = false, listItems = [], sharedBrowser = null, capturePage = null, afterMeasure = null } = {}) {
  const browser = sharedBrowser || await launchLayoutBrowser();
  let page;
  try {
    page = await browser.newPage();
    await page.setViewport({ width: Number(width) || 375, height: Number(height) || 667, deviceScaleFactor: capturePage ? 3 : 1 });
    // 布局测量需要文档和资源加载完成，无需等待所有网络连接空闲。
    await page.setContent(String(html || ''), { waitUntil: 'load' });
    await page.evaluateHandle(() => document.fonts.ready);

    const measurements = await page.evaluate(({ pageSelector, selectors, selectedPage, includeDesignMetrics, includeReadability, listItems }) => {
      const pages = [...document.querySelectorAll(pageSelector)];
      const imagesSeen = new Map();
      const compositions = [];
      const geometries = [];
      const initialScroll = [scrollX,scrollY];
      const measured = pages.map((pageElement, pageIndex) => {
        const repeated = new Set();
        if (includeReadability) {
          for (const image of pageElement.querySelectorAll('img')) {
            const src = image.currentSrc || image.src;
            if (!src || image.clientWidth<80 || image.clientHeight<60) continue;
            if (imagesSeen.has(src) && imagesSeen.get(src)!==pageIndex+1) repeated.add(imagesSeen.get(src));
            else imagesSeen.set(src,pageIndex+1);
          }
          compositions.push([pageElement.dataset.visualComposition,pageElement.dataset.primaryVisual].join('/'));
        }
        const inspecting = includeReadability && (!selectedPage || selectedPage === pageIndex + 1);
        if (inspecting) pageElement.scrollIntoView({block:'start',behavior:'instant'});
        const owners = new Map();
        const visibleText = [], layoutText = [];
        let canvasOverflow = 0;
        const smallBodySelectors = new Set();
        const pageRect = pageElement.getBoundingClientRect();
        const textRuns = [];
        const readabilityRuns = [];
        const contentTextRuns = [];
        const contentStackElement = pageElement.querySelector('.page-content-stack');
        const walker = document.createTreeWalker(pageElement, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const textNode = walker.currentNode;
          const text = String(textNode.textContent || '').replace(/\s+/g, ' ').trim();
          // [data-ornament] 只标记“承担装饰职责的元素”，不等于把其中可见文字
          // 从阅读内容中删除。模型有时把复用为内容框的容器也标成 frame；只要
          // 它没有 aria-hidden，读者仍然看得到其中的事实与披露，必须参与
          // VISIBLE_FACT、对比度与布局文本的测量。纯装饰的字形请加 aria-hidden。
          if (!text || textNode.parentElement?.closest('[aria-hidden="true"],script,style')) continue;
          let hidden = false, alpha = inspecting ? Number(getComputedStyle(pageElement).opacity) : 1;
          const clip = {left:pageRect.left,right:pageRect.right,top:pageRect.top,bottom:pageRect.bottom};
          for (let element = textNode.parentElement; element && element !== pageElement; element = element.parentElement) {
            const style = getComputedStyle(element);
            alpha *= Number(style.opacity);
            if (inspecting && (style.overflowX !== 'visible' || style.overflowY !== 'visible')) {
              const bounds = element.getBoundingClientRect();
              if (style.overflowX !== 'visible') {
                clip.left = Math.max(clip.left,bounds.left);
                clip.right = Math.min(clip.right,bounds.right);
              }
              if (style.overflowY !== 'visible') {
                clip.top = Math.max(clip.top,bounds.top);
                clip.bottom = Math.min(clip.bottom,bounds.bottom);
              }
            }
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0) { hidden = true; break; }
          }
          if (hidden) continue;
          if (inspecting && alpha >= 0.05) layoutText.push(textNode.textContent);
          const range = document.createRange();
          range.selectNodeContents(textNode);
          let captured = false;
          for (const rect of range.getClientRects()) {
            if (rect.width > 0 && rect.height > 0) {
              const textRun = {
                text: text.slice(0, 90),
                rect: { x: rect.x - pageRect.x, y: rect.y - pageRect.y, width: rect.width, height: rect.height },
              };
              if (inspecting) {
                const el = textNode.parentElement;
                const style = getComputedStyle(el);
                const ink = el instanceof SVGElement ? style.fill : style.webkitTextFillColor || style.color;
                if (alpha >= 0.05 && !(el instanceof SVGElement)) {
                  canvasOverflow = Math.max(canvasOverflow,pageRect.left-rect.left,rect.right-pageRect.right,
                    pageRect.top-rect.top,rect.bottom-pageRect.bottom);
                }
                if (alpha < 0.05 || Math.min(rect.right,clip.right) <= Math.max(rect.left,clip.left) ||
                    Math.min(rect.bottom,clip.bottom) <= Math.max(rect.top,clip.top)) continue;
                if (!captured && (!/^(transparent|none|rgba\(.*,\s*0\))$/.test(ink) || style.backgroundClip === 'text')) {
                  visibleText.push(text);
                  captured = true;
                }
                owners.set(textRun,el);
              }
              textRuns.push(textRun);
              if (includeReadability && (!selectedPage || selectedPage===pageIndex+1)) {
                const el = textNode.parentElement;
                const css = getComputedStyle(el);
                const svg = el instanceof SVGElement;
                const role = el.closest('small,footer,figcaption,sup,sub,[data-shared-anchor],.badge,.xhs-tag,.topbar-num,.topbar-sub,.tag,.tags,.chip,.eyebrow,.kicker,.page-footer,.page-header,.label,.meta,.caption,.footnote,.page-number') ? 'auxiliary'
                  : el.closest('p,li,[data-list-item],.step,.list-item,.body-text,.description,.card-body') ? 'body' : 'other';
                const parts = [];
                for (let node=el; node && node!==pageElement; node=node.parentElement) {
                  const index = Array.prototype.indexOf.call(node.parentElement.children,node)+1;
                  parts.unshift(':nth-child('+index+')');
                }
                const selector = parts.join(' > ');
                if (role === 'body' && parseFloat(css.fontSize) < 12 && selector) {
                  smallBodySelectors.add('> '+selector);
                }
                // selector 只用于把实测低对比文字定位回原元素，供程序生成限定在本页的
                // 颜色覆盖样式；不参与可见文案、事实核对或展示。
                readabilityRuns.push({...textRun,role,selector,svg,ink:svg ? css.fill : css.webkitTextFillColor || css.color,
                  size:parseFloat(css.fontSize),bold:Number(css.fontWeight)>=700,alpha:alpha*(svg ? Number(css.fillOpacity) : 1)});
              }
              if (contentStackElement?.contains(textNode.parentElement)) contentTextRuns.push(textRun);
            }
          }
          range.detach?.();
        }
        if (includeReadability) {
          const blocks = [...pageElement.querySelectorAll('.page-content-stack > *, .page-body > img')];
          const boxes = blocks.map(el => el.getBoundingClientRect()).filter(r => r.width >= 60 && r.height >= 24);
          geometries.push(boxes.length >= 3 ? JSON.stringify(boxes.map(r =>
            [r.x-pageRect.x,r.y-pageRect.y,r.width,r.height].map(n => Math.round(n/12)))) : '');
        }
        return ({
        page: pageIndex + 1,
        ...(includeReadability ? {readabilityRuns,canvasOverflow,layoutText:layoutText.join('').replace(/\s+/g,' ').trim(),visibleText:visibleText.join(' '),smallBodySelectors:[...smallBodySelectors]} : {}),
        pageStyle: (() => {
          const style = getComputedStyle(pageElement);
          const rect = pageElement.getBoundingClientRect();
          const inner = pageElement.querySelector('.page-inner');
          const innerStyle = inner ? getComputedStyle(inner) : null;
          const regionRect = (element) => {
            if (!element) return null;
            const bounds = element.getBoundingClientRect();
            return { x: bounds.x - rect.x, y: bounds.y - rect.y, width: bounds.width, height: bounds.height };
          };
          const textBounds = contentTextRuns.length ? (() => {
            const left = Math.min(...contentTextRuns.map((run) => run.rect.x));
            const top = Math.min(...contentTextRuns.map((run) => run.rect.y));
            const right = Math.max(...contentTextRuns.map((run) => run.rect.x + run.rect.width));
            const bottom = Math.max(...contentTextRuns.map((run) => run.rect.y + run.rect.height));
            return { x: left, y: top, width: right - left, height: bottom - top };
          })() : null;
          return {
            ...(includeReadability ? {
              repeatedGeometry:!!geometries[pageIndex] && geometries[pageIndex]===geometries[pageIndex-1],
              repeatedImagePages:[...repeated],
              repeatedComposition:pageIndex>0 && compositions[pageIndex]!=='/' && compositions[pageIndex]===compositions[pageIndex-1],
            } : {}),
            width: rect.width,
            height: rect.height,
            backgroundColor: style.backgroundColor,
            backgroundImage: style.backgroundImage,
            display: style.display,
            overflow: style.overflow,
            pageNumber: pageElement.dataset.page || '',
            role: pageElement.dataset.pageRole || (pageElement.classList.contains('page-cover') ? 'cover' : pageElement.classList.contains('page-ending') ? 'ending' : ''),
            visualComposition: pageElement.dataset.visualComposition || '',
            primaryVisual: pageElement.dataset.primaryVisual || '',
            backgroundMode: pageElement.dataset.backgroundMode || '',
            accentPlacement: pageElement.dataset.accentPlacement || '',
            coverLayout: pageElement.dataset.coverLayout || '',
            contentRegion: {
              body: regionRect(pageElement.querySelector('.page-body')),
              stack: regionRect(contentStackElement),
              textBounds,
              textRunCount: contentTextRuns.length,
            },
            sharedAnchorIds: [...pageElement.querySelectorAll('[data-shared-anchor]')].filter((element) => {
              const anchorStyle = getComputedStyle(element);
              const anchorRect = element.getBoundingClientRect();
              return anchorStyle.display !== 'none' && anchorStyle.visibility !== 'hidden' && Number(anchorStyle.opacity) > 0 && anchorRect.width > 0 && anchorRect.height > 0;
            }).map((element) => element.dataset.sharedAnchor || '').filter(Boolean),
            ornaments: [...pageElement.querySelectorAll('[data-ornament]')].map((element) => {
              const ornamentStyle = getComputedStyle(element);
              const ornamentRect = element.getBoundingClientRect();
              let ancestorsVisible = true;
              for (let ancestor = element; ancestor && ancestor !== pageElement.parentElement; ancestor = ancestor.parentElement) {
                const ancestorStyle = getComputedStyle(ancestor);
                if (ancestorStyle.display === 'none' || ancestorStyle.visibility === 'hidden' || Number(ancestorStyle.opacity) <= 0) {
                  ancestorsVisible = false;
                  break;
                }
                if (ancestor === pageElement) break;
              }
              const left = Math.max(rect.left, ornamentRect.left);
              const top = Math.max(rect.top, ornamentRect.top);
              const right = Math.min(rect.right, ornamentRect.right);
              const bottom = Math.min(rect.bottom, ornamentRect.bottom);
              const hasOpaqueColor = (color) => color !== 'transparent' && !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/i.test(color);
              const hasVisibleBorder = ['Top', 'Right', 'Bottom', 'Left'].some((side) => Number.parseFloat(ornamentStyle[`border${side}Width`]) > 0
                && ornamentStyle[`border${side}Style`] !== 'none'
                && hasOpaqueColor(ornamentStyle[`border${side}Color`]));
              const hasDirectVisualTreatment = (target, targetStyle) => {
                const hasBorder = ['Top', 'Right', 'Bottom', 'Left'].some((side) => Number.parseFloat(targetStyle[`border${side}Width`]) > 0
                  && targetStyle[`border${side}Style`] !== 'none'
                  && hasOpaqueColor(targetStyle[`border${side}Color`]));
                return hasBorder
                  || hasOpaqueColor(targetStyle.backgroundColor)
                  || targetStyle.backgroundImage !== 'none'
                  || targetStyle.boxShadow !== 'none'
                  || Boolean((target.innerText || target.textContent || '').trim() && hasOpaqueColor(targetStyle.color));
              };
              const hasOwnVisualTreatment = hasVisibleBorder
                || hasOpaqueColor(ornamentStyle.backgroundColor)
                || ornamentStyle.backgroundImage !== 'none'
                || ornamentStyle.boxShadow !== 'none'
                || Boolean((element.innerText || element.textContent || '').trim() && hasOpaqueColor(ornamentStyle.color));
              const hasVisibleDescendantTreatment = !hasOwnVisualTreatment && [...element.querySelectorAll('*')].some((child) => {
                const childRect = child.getBoundingClientRect();
                const intersectsPage = childRect.right > rect.left && childRect.left < rect.right
                  && childRect.bottom > rect.top && childRect.top < rect.bottom;
                if (!intersectsPage || !hasDirectVisualTreatment(child, getComputedStyle(child))) return false;
                for (let ancestor = child; ancestor && ancestor !== element.parentElement; ancestor = ancestor.parentElement) {
                  const ancestorStyle = getComputedStyle(ancestor);
                  if (ancestorStyle.display === 'none' || ancestorStyle.visibility === 'hidden' || Number(ancestorStyle.opacity) <= 0) return false;
                  if (ancestor === element) break;
                }
                return true;
              });
              const hasVisualTreatment = hasOwnVisualTreatment || hasVisibleDescendantTreatment;
              const clippedWidth = right - left;
              const clippedHeight = bottom - top;
              // Rails and rules are intentionally narrow in one dimension; requiring
              // 6px on both axes incorrectly marks visible line ornaments as missing.
              const visibleLinearOrnament = Math.min(clippedWidth, clippedHeight) >= 2
                && Math.max(clippedWidth, clippedHeight) >= 24;
              const visibleBlockOrnament = clippedWidth >= 6 && clippedHeight >= 6;
              const visible = ornamentStyle.display !== 'none'
                && ornamentStyle.visibility !== 'hidden'
                && Number(ornamentStyle.opacity) > 0
                && ancestorsVisible
                && hasVisualTreatment
                && (visibleBlockOrnament || visibleLinearOrnament);
              const relativeRect = { x: ornamentRect.x - rect.x, y: ornamentRect.y - rect.y, width: ornamentRect.width, height: ornamentRect.height };
              const clippedRect = { x: left - rect.x, y: top - rect.y, width: clippedWidth, height: clippedHeight };
              const borderWidth = Math.max(0, ...['Top', 'Right', 'Bottom', 'Left'].map((side) => Number.parseFloat(ornamentStyle[`border${side}Width`]) || 0));
              const frameLike = element.dataset.ornament === 'frame' && !hasOpaqueColor(ornamentStyle.backgroundColor)
                && ornamentStyle.backgroundImage === 'none';
              const textOverlaps = visible ? textRuns.filter((run) => {
                // 文字如果就在该装饰容器内部，它是容器自身的内容，不是另一段
                // 正文与装饰相交；仍由可见事实/对比度/布局审计负责检查它。
                const owner = owners.get(run);
                if (owner && element.contains(owner)) return false;
                const regions = frameLike && borderWidth > 0
                  ? [
                    { x: relativeRect.x, y: relativeRect.y, width: relativeRect.width, height: borderWidth },
                    { x: relativeRect.x, y: relativeRect.y + relativeRect.height - borderWidth, width: relativeRect.width, height: borderWidth },
                    { x: relativeRect.x, y: relativeRect.y, width: borderWidth, height: relativeRect.height },
                    { x: relativeRect.x + relativeRect.width - borderWidth, y: relativeRect.y, width: borderWidth, height: relativeRect.height },
                  ]
                  : [relativeRect];
                return regions.some((region) => Math.min(region.x + region.width, run.rect.x + run.rect.width) - Math.max(region.x, run.rect.x) > (frameLike ? 0.5 : 1)
                  && Math.min(region.y + region.height, run.rect.y + run.rect.height) - Math.max(region.y, run.rect.y) > (frameLike ? 0.5 : 1));
              }).map((run) => run) : [];
              // Check actual paint order at the intersection, including pointer-events:none decorations.
              const layers = [];
              let opaqueLayer = true;
              if (inspecting && textOverlaps.length) {
                for (let node = element; node; node = node.parentElement) {
                  if (Number(getComputedStyle(node).opacity) < 1) opaqueLayer = false;
                  if (node === pageElement) break;
                }
                const saved = element.getAttribute('style');
                element.style.setProperty('pointer-events','auto','important');
                for (const run of textOverlaps) {
                  const box = run.rect;
                  const x = (Math.max(box.x,relativeRect.x)+Math.min(box.x+box.width,relativeRect.x+relativeRect.width))/2;
                  const y = (Math.max(box.y,relativeRect.y)+Math.min(box.y+box.height,relativeRect.y+relativeRect.height))/2;
                  const stack = document.elementsFromPoint(rect.x+x,rect.y+y);
                  const front = stack.indexOf(element), owner = stack.indexOf(owners.get(run));
                  layers.push(front < 0 || owner < 0 ? 'unknown' : front < owner ? 'front' : 'back');
                }
                if (saved === null) element.removeAttribute('style');
                else element.setAttribute('style',saved);
              }
              return {
                backgroundOnly: layers.length > 0 && layers.every(layer => layer === 'back'),
                obscuresText: layers.includes('front') && opaqueLayer && /^rgb\(/.test(ornamentStyle.backgroundColor),
                kind: element.dataset.ornament || '',
                placement: element.dataset.ornamentPlacement || '',
                tag: element.tagName.toLowerCase(),
                className: String(element.getAttribute('class') || '').slice(0, 120),
                visible,
                hasVisualTreatment,
                ancestorsVisible,
                display: ornamentStyle.display,
                visibility: ornamentStyle.visibility,
                opacity: Number(ornamentStyle.opacity),
                transform: ornamentStyle.transform,
                translate: ornamentStyle.translate,
                rect: relativeRect,
                clippedRect,
                textOverlaps,
              };
            }),
            contentAlignment: (() => {
              const body = pageElement.querySelector('.page-body');
              const bodyRect = body?.getBoundingClientRect();
              if (!bodyRect || !contentTextRuns.length) return null;
              const bodyStyle = getComputedStyle(body);
              const availableTop = bodyRect.top + (Number.parseFloat(bodyStyle.paddingTop) || 0) - rect.top;
              const availableBottom = bodyRect.bottom - (Number.parseFloat(bodyStyle.paddingBottom) || 0) - rect.top;
              const contentTop = Math.min(...contentTextRuns.map((run) => run.rect.y));
              const contentBottom = Math.max(...contentTextRuns.map((run) => run.rect.y + run.rect.height));
              const bodyCenterY = (availableTop + availableBottom) / 2;
              const contentCenterY = (contentTop + contentBottom) / 2;
              return {
                verticalCenterOffsetPx: Number((contentCenterY - bodyCenterY).toFixed(1)),
                bodyCenterY: Number(bodyCenterY.toFixed(1)),
                contentCenterY: Number(contentCenterY.toFixed(1)),
                contentBounds: { top: Number(contentTop.toFixed(1)), bottom: Number(contentBottom.toFixed(1)) },
              };
            })(),
            listItemCount: Number(pageElement.dataset.listItemCount) || 0,
            innerDisplay: innerStyle?.display || null,
            innerHeight: inner?.getBoundingClientRect().height ?? null,
          };
        })(),
        coverComponents: [...pageElement.querySelectorAll('[data-cover-component]')].map((element) => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return {
            component: element.dataset.coverComponent || '',
            colorRole: element.dataset.coverColorRole || '',
            text: element.innerText || element.textContent || '',
            color: style.color,
            backgroundColor: style.backgroundColor,
            backgroundImage: style.backgroundImage,
            borderColor: style.borderColor,
            fontSize: Number.parseFloat(style.fontSize) || 0,
            visible: style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0,
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          };
        }),
        designMetrics: includeDesignMetrics ? (() => {
          const styleRecord = (element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0 || rect.width <= 0 || rect.height <= 0) return null;
            return {
              tag: element.tagName.toLowerCase(),
              color: style.color,
              backgroundColor: style.backgroundColor,
              borderColor: style.borderColor,
              fontSize: Number.parseFloat(style.fontSize) || 0,
              lineHeight: Number.parseFloat(style.lineHeight) || 0,
              marginTop: Number.parseFloat(style.marginTop) || 0,
              marginBottom: Number.parseFloat(style.marginBottom) || 0,
              borderRadius: Number.parseFloat(style.borderRadius) || 0,
            };
          };
          const collect = (selector) => [...pageElement.querySelectorAll(selector)].map(styleRecord).filter(Boolean);
          return {
            elements: [...pageElement.querySelectorAll('*')].map(styleRecord).filter(Boolean),
            paragraphs: collect('p'),
            headings: collect('h1,h2,h3,h4'),
            sectionHeadings: collect('h2,h3'),
            images: collect('img'),
            captions: collect('figcaption,[data-caption],small'),
          };
        })() : null,
        listMetrics: (() => {
          let items = [...new Set(pageElement.querySelectorAll('li, [data-list-item], .list-item, .list-card, .feature-item, .flow-card, .step, .check, .risk'))];
          const expected = listItems[pageIndex] || [];
          let inferred = false;
          if (inspecting) {
            const present = el => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && r.bottom > pageRect.top && r.top < pageRect.bottom &&
                r.right > pageRect.left && r.left < pageRect.right && el.checkVisibility({opacityProperty:true,visibilityProperty:true});
            };
            items = items.filter(present);
            // Recover unmarked rows only when each sibling matches its own storyboard item in order.
            if (expected.length >= 3 && items.length < expected.length) {
              const clean = text => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
              const labels = expected.map(clean);
              for (const group of pageElement.querySelectorAll('.page-body, .page-body *')) {
                if (group.children.length !== labels.length) continue;
                const rows = [...group.children];
                if (rows.every((row,i) => {
                  if (!present(row) || !row.innerText) return false;
                  const text = clean(row.innerText);
                  const label = labels[i];
                  return label && (text.includes(label) || (text.length >= 2 && label.includes(text)) ||
                    (label.length >= 6 && text.includes(label.slice(-6))));
                })) {
                  items = rows;
                  inferred = true;
                  break;
                }
              }
            }
          }
          if (!items.length) return { itemCount: 0, averageItemHeight: 0, minItemHeight: 0, totalHeight: 0 };
          const heights = items.map((item) => item.getBoundingClientRect().height);
          return {
            itemCount: items.length, inferred,
            averageItemHeight: heights.reduce((sum, value) => sum + value, 0) / heights.length,
            minItemHeight: Math.min(...heights),
            totalHeight: heights.reduce((sum, value) => sum + value, 0),
          };
        })(),
        containers: selectors.flatMap((selector) => [...pageElement.querySelectorAll(selector)].map((element) => {
          const style = getComputedStyle(element);
          const horizontalOverflowSources = [];
          if (element.scrollWidth > element.clientWidth + 0.5) {
            const box = element.getBoundingClientRect();
            const pathOf = (node) => {
              const parts = [];
              for (let current=node; current && current!==pageElement; current=current.parentElement) {
                parts.unshift(':nth-child('+(Array.prototype.indexOf.call(current.parentElement.children,current)+1)+')');
              }
              return parts.join(' > ');
            };
            for (const child of element.querySelectorAll('*')) {
              for (const pseudo of ['::before','::after']) {
                const pseudoStyle = getComputedStyle(child,pseudo);
                if (pseudoStyle.content === 'none' || pseudoStyle.display === 'none' || pseudoStyle.visibility === 'hidden' || pseudoStyle.position !== 'absolute') continue;
                const rightValue = parseFloat(pseudoStyle.right);
                const leftValue = parseFloat(pseudoStyle.left);
                if (Number.isFinite(rightValue) && rightValue < -0.5) {
                  horizontalOverflowSources.push({kind:'pseudo',pseudo,side:'right',over:Number((-rightValue).toFixed(2)),path:pathOf(child),tag:child.tagName.toLowerCase(),className:String(child.getAttribute('class')||'').slice(0,80)});
                } else if (pseudoStyle.right === 'auto' && Number.isFinite(leftValue) && leftValue < -0.5) {
                  horizontalOverflowSources.push({kind:'pseudo',pseudo,side:'left',over:Number((-leftValue).toFixed(2)),path:pathOf(child),tag:child.tagName.toLowerCase(),className:String(child.getAttribute('class')||'').slice(0,80)});
                }
              }
            }
          }
          return {
            selector,
            visible: style.display !== 'none' && style.visibility !== 'hidden',
            overflowX: style.overflowX,
            overflowY: style.overflowY,
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
            scrollHeight: element.scrollHeight,
            clientHeight: element.clientHeight,
            ...(horizontalOverflowSources.length ? {horizontalOverflowSources:horizontalOverflowSources.slice(0,12)} : {}),
          };
        })),
      });
      }).filter((item) => !selectedPage || item.page === selectedPage);
      if (includeReadability) window.scrollTo({left:initialScroll[0],top:initialScroll[1],behavior:'instant'});
      return measured;
    }, { pageSelector, selectors, selectedPage: Number(selectedPage) || null, includeDesignMetrics, includeReadability, listItems });

    if (capturePage && measurements.every(item=>Math.abs(item.pageStyle.width-width)<=2 && Math.abs(item.pageStyle.height-height)<=2)) {
      const elements = await page.$$(pageSelector);
      for (const item of measurements) {
        const png = await elements[item.page-1].screenshot({type:'png'});
        await capturePage(item.page,png);
      }
    }
    if (includeContactSheet && selectedPage && measurements.length) {
      const element = (await page.$$(pageSelector))[Number(selectedPage)-1];
      const {width,height} = measurements[0].pageStyle;
      if (element && width>0 && height>0 && width<=800 && height<=1400) {
        measurements.previewImageBase64 = await element.screenshot({type:'png',encoding:'base64'});
      }
    }
    if (includeContactSheet && !selectedPage) {
      const pageElements = await page.$$(pageSelector);
      const imageTiles = [];
      for (let index = 0; index < pageElements.length; index += 1) {
        const image = await pageElements[index].screenshot({ type: 'png', encoding: 'base64' });
        imageTiles.push(`<figure><figcaption>第 ${index + 1} 页</figcaption><img src="data:image/png;base64,${image}" alt="第 ${index + 1} 页图文预览"></figure>`);
      }
      const contactSheet = await browser.newPage();
      await contactSheet.setViewport({ width: 584, height: 760, deviceScaleFactor: 1 });
      await contactSheet.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:12px;background:#e8e9e5;color:#222;font:700 11px Arial,sans-serif}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}figure{margin:0;padding:4px;background:#fff;box-shadow:0 1px 4px #0002}figcaption{height:17px}img{display:block;width:100%;height:auto;aspect-ratio:375/667;object-fit:contain;background:#ddd}</style><div class="grid">${imageTiles.join('')}</div></html>`, { waitUntil: 'load' });
      measurements.previewImageBase64 = await contactSheet.screenshot({ type: 'png', encoding: 'base64', fullPage: true });
      await contactSheet.close();
    }
    if (includeReadability) await measureReadability(page,pageSelector,measurements);
    if (afterMeasure) await afterMeasure(page);
    return measurements;
  } finally {
    if (sharedBrowser) await page?.close();
    else await browser.close();
  }
}
