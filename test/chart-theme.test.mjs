import test from 'node:test';
import assert from 'node:assert/strict';
import { echartsOptionWithTheme, mermaidConfigForTheme, mermaidSourceWithTheme } from '../server/features/articles/rendering/chart-theme.mjs';

test('Mermaid receives article design colors without replacing explicit init', () => {
  const themed = mermaidSourceWithTheme('flowchart TB\nA-->B', { colors:{ accent:'#123456', background:'#FAFAFA' } });
  assert.match(themed, /"primaryBorderColor":"#123456"/);
  assert.match(themed, /flowchart TB/);
  assert.equal(mermaidSourceWithTheme('%%{init: {"theme":"dark"} }%%\nflowchart LR\nA-->B'), '%%{init: {"theme":"dark"} }%%\nflowchart LR\nA-->B');
});

test('Mermaid edge labels keep readable contrast against the page background', () => {
  const config = mermaidConfigForTheme({ colors:{ background:'#FFFFFF', text:'#1A1A1A', accent:'#D61F26' } });
  assert.equal(config.themeVariables.edgeLabelBackground, '#FFFFFF');
  assert.match(config.themeCSS, /\.edgeLabel\{color:#1A1A1A\}/);
});

test('ECharts inherits theme defaults while article option keeps priority', () => {
  const option = echartsOptionWithTheme({ title:{ text:'数据' }, grid:{ left:80 }, series:[{type:'bar',data:[1]}] }, { colors:{ accent:'#123456' } });
  assert.equal(option.color[0], '#123456');
  assert.equal(option.title.text, '数据');
  assert.equal(option.title.left, 'left');
  assert.equal(option.grid.left, 80);
  assert.equal(option.animation, false);
});

test('ECharts article presets improve labels and chart-type hierarchy', () => {
  const option = echartsOptionWithTheme({
    xAxis:{ data:['第一个特别长的横轴标签','第二个特别长的横轴标签'] },
    yAxis:{ data:[] },
    series:[{ type:'line', data:[12, 18] }],
  }, { colors:{ background:'#F5EFE3', text:'#30261F', muted:'#786F66', accent:'#76533B', line:'#D8CDBF' } });
  assert.equal(option.legend.show, false);
  assert.equal(option.grid.bottom, 82);
  assert.equal(option.series[0].smooth, .25);
  assert.equal(option.series[0].lineStyle.width, 3);
  assert.equal(option.xAxis.axisLabel.rotate, 24);
  assert.equal(option.xAxis.axisTick.show, false);
  assert.equal(option.series[0].symbol, 'circle');
});

test('Mermaid 手机布局保留简单分支、子图及显式主题，仅调整较长横向流程', () => {
  const source = 'flowchart LR\nA --> B\nB --> C\nC --> D';
  assert.ok(mermaidSourceWithTheme(source).endsWith(source.replace('LR','TB')));
  for (const unchanged of [
    'graph LR\nA --> B\nA --> C\nA --> D',
    source+'\nsubgraph group\nD --> E\nend',
    '%%{init: {"theme":"dark"}}%%\n'+source,
  ]) assert.ok(mermaidSourceWithTheme(unchanged).endsWith(unchanged));
});

test('时序图和状态图沿用文章色彩，分别调整消息和状态标签', () => {
  const theme = mermaidConfigForTheme({colors:{accent:'#006655'}});
  assert.equal(theme.themeVariables.signalColor,'#006655');
  assert.equal(theme.sequence.mirrorActors,false);
  assert.ok(theme.sequence.messageFontSize >= 17);
  assert.match(theme.themeCSS,/statediagram-state/);
  assert.match(mermaidSourceWithTheme('stateDiagram-v2\n[*] --> 草稿'),/"fontSize":"14px"/);
});
