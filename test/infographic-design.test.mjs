import test from 'node:test';
import assert from 'node:assert/strict';
import { planVisuals } from '../server/features/articles/application/article-image-pipeline.mjs';
import { choices, layouts, selectDesign } from '../server/features/articles/application/infographic-design.mjs';
import { prepareInfographic } from '../server/features/articles/application/article-image-generator.mjs';

const items = ['10人','20人','30人'].map((value,i) => ({label:'组'+i,value}));
const card = {kind:'datacard',items,title:'示例'};
const entities = ['用户','订单','商品'].map((name,i) => ({name,id:String(i)}));
const relationships = ['创建','包含'].map((label,i) => ({from:String(i),to:String(i+1),label}));
const er = {kind:'erdiagram',entities,relationships};

test('batch planner requests only eligible slots and cannot edit facts',async () => {
  const slots = [{id:'a',generate:card},{id:'b',generate:{...card,style:'manga'}},{id:'c',generate:{kind:'comic'}},{id:'d'}];
  const plans = await planVisuals({},slots,new Map([['d',{action:'datacard',spec:card}]]),async request => {
    assert.deepEqual(request.input.slots.map(s => s.imageId),['a','d']);
    return {plans:[{imageId:'a',layout:'folio',highlightIndex:1,title:'改写'},{imageId:'d',layout:'invalid'}]};
  });
  assert.deepEqual([...plans],[['a',{layout:'folio',highlightIndex:1}]]);
  const result = await prepareInfographic(card,'4:3',{},null,plans.get('a'));
  assert.match(result.html,/data-focus><span>组1/);
  assert.equal(selectDesign({...card,title:'改稿'},result.design).layout,'comparison');
  assert.equal(selectDesign(card,{layout:'folio',highlightIndex:99}).layout,'comparison');
  assert.deepEqual(selectDesign(card,result.design),result.design);
});

test('orthogonal graph retains all labels and falls back when too wide',async () => {
  const result = await prepareInfographic(er,'4:3');
  assert.equal(result.design.layout,'network');
  assert.equal(result.html.match(/<polyline/g).length,2);
  for (const {label} of relationships) assert.ok(result.html.includes(label));
  const dense = await prepareInfographic({...er,entities:entities.map(e=>({...e,name:e.name.repeat(20)}))},'1:1');
  assert.equal(dense.design.layout,'lanes');
  assert.equal(dense.html.match(/class="relation"/g).length,2);
});

test('catalog offers only layouts supported by each spec', async () => {
  const nodes = entities.map(({id,name},level)=>({id,label:name,level}));
  const specs = [card,{...card,items:items.slice(0,2)},{kind:'timeline',items},er,
    {...er,entities:entities.slice(0,2),relationships:relationships.slice(0,1)},
    {kind:'diagram',nodes,edges:relationships},{kind:'diagram',nodes,edges:[relationships[0],{from:'0',to:'2'}]}];
  const seen = new Set();
  for (const spec of specs) for (const layout of choices(spec)) {
    const {html,design} = await prepareInfographic(spec,'16:9',{},null,{layout,highlightIndex:1});
    assert.equal(design.layout,layout);
    assert.ok(html.includes(`data-layout="${layout}"`));
    seen.add(layout);
  }
  assert.deepEqual(seen,new Set(Object.keys(layouts)));
});
