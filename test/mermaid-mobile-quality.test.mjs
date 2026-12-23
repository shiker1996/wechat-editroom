import test from 'node:test';
import assert from 'node:assert/strict';
import { readDiagram, logicalCuts, pagesFor, relations, assessLabels } from '../plugins/mermaid-render/mobile-quality.mjs';
import { needsSplit } from '../plugins/mermaid-render/svg-quality.mjs';

test('流程和状态的分支与回路不跨页，单图优先',()=>{
  for(const header of ['flowchart TB','stateDiagram-v2']){
    const model=readDiagram(header+'\nA --> B\nB --> C\nB --> D\nC --> B\nD --> E\nE --> F');
    assert.deepEqual(logicalCuts(model),[1,4,5]);
    assert.equal(pagesFor(model,Array(6).fill(90)).length,1);
    const pages=pagesFor(model,Array(6).fill(220));
    assert.equal(pages.length,2);
    assert.deepEqual(relations(pages.flat()),model.edges);
  }
});
test('时序只在完整往返后分页，保留条件块和消息顺序',()=>{
  const source='sequenceDiagram\nparticipant A as 读者\nparticipant B as 服务\nA->>B: 请求\nB-->>A: 响应\nA->>B: 查询\nalt 成功\nB-->>A: 完成\nelse 失败\nB-->>A: 重试\nend';
  const model=readDiagram(source);
  assert.deepEqual(logicalCuts(model),[2]);
  const pages=pagesFor(model,[350,300,200,450]);
  assert.equal(pages.length,2);
  assert.deepEqual(relations(pages.flat()),model.edges);
  assert.equal(pages[1][1].branches.length,2);
  assert.equal(readDiagram(source+'\nloop 未完成'),null);
  assert.equal(readDiagram('flowchart TB\nsubgraph X\nA --> B\nend'),null);
});

test('按手机宽度计算字号并识别标签重叠', () => {
  const score=assessLabels({width:800,labels:[
    {fontSize:16,left:0,right:20,top:0,bottom:10},
    {fontSize:14,left:5,right:25,top:0,bottom:10},
  ]},320);
  assert.equal(score.minFontPx,5.6);
  assert.equal(score.overlaps,1);
  assert.equal(needsSplit({scores:[score]}),true);
});
