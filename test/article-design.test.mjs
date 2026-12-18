import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { illustrateArticle } from '../server/features/articles/application/article-illustration.mjs';
import { readArticleDesign, ensureArticleDesign, saveArticleDesign, matchesArticleTypeset, matchesArticleCover } from '../server/features/articles/application/article-design.mjs';
import { buildGenerateImageHtml, managedSpec, resolveArticleImageTokens } from '../server/features/articles/application/article-image-generator.mjs';
import { applyImagePlan } from '../server/features/articles/application/image-workflow.mjs';
import { handleMediaRoutes } from '../server/platform/http/routes/media-routes.mjs';

const markdown = '# 数据分析\n\n阅读 42 次。\n\n第二段。';
const tokens = { schema_version:1, colors:{background:'#ffffff',text:'#151515',accent:'#087368',muted:'#666666'},
  typography:{heading_family:'mono',body_px:17,line_height:1.8,h2_px:24}, shape:{radius_px:7,border_width_px:2},
  spacing:{section_px:24,paragraph_px:14}, image:{radius_px:4,caption_px:13} };
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'article-design-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'09-FINAL.md'),markdown);
  return dir;
}

test('成稿先规划视觉，图位变化复用，改正文和标题失效，结构图继承字体圆角和配色', async t => {
  const workdir = fixture(t);
  const calls = [];
  const gateway = {complete:async req=>{
    calls.push(req);
    return { content:JSON.stringify(req.purpose === 'magazine-design' ?
      { tokens, schemeMarkdown:'按时间顺序突出转折' } : {placements:[]}) };
  }};
  await illustrateArticle({workdir,markdown,gateway,store:{},visualNeed:'manual'});
  assert.deepEqual(calls.map(x=>x.purpose),['magazine-design','article-visual-plan','article-image-plan']);
  for (const req of calls.slice(1)) assert.match(req.messages.at(-1).content,/按时间顺序突出转折/);
  const planned = applyImagePlan(markdown,[{type:'资料',afterExact:'阅读 42 次。',content:'数据'}]);
  assert.match(planned,/IMG:资料/);
  await ensureArticleDesign({workdir,markdown:planned,gateway});
  assert.equal(calls.length,3);
  assert.equal(readArticleDesign(workdir,markdown.replace('分析','变化')),null);
  assert.equal(readArticleDesign(workdir,markdown+'更新'),null);
  const theme = resolveArticleImageTokens(workdir);
  assert.equal(theme.shape.borderWidthPx,2);
  const {html} = buildGenerateImageHtml({kind:'timeline',title:'进展',items:[{label:'A',value:'一'},{label:'B',value:'二'}]},'16:9',theme);
  assert.match(html,/--heading-family:Consolas/);
  assert.match(html,/--radius:7px/);
  assert.match(html,/--accent:#087368/);
  assert.throws(()=>saveArticleDesign(workdir,markdown,{tokens:{}}),/校验/);
  assert.ok(readArticleDesign(workdir,markdown));
});

test('保留漫画、人工上传和来源截图，仅对自有结构图读取绘制规格',()=>{
  const spec = {kind:'diagram'};
  assert.equal(managedSpec({generated:true,generation:{mode:'diagram',spec}}),spec);
  for (const item of [{generation:{mode:'manual'}},{localPath:'user.png'},{url:'https://example.com/a.png'},
    {generated:true,generation:{mode:'manga-datacard'}},{generated:true,generation:{sourceUrl:'https://example.com'}}])
    assert.equal(managedSpec(item,spec),null);
  assert.equal(managedSpec({}, {kind:'datacard',style:'manga'}),null);
});

test('外部配图接口拒绝非法方案且保留文稿，能回读有效方案',async t=>{
  const root=fixture(t);
  const post=body=>handleMediaRoutes({request:{method:'POST'},pathname:'/api/candidates/1/images/plan',fs,path,root,
    getImageWorkspace:()=>({items:[]}),getCdnUploadConfiguration:async()=>({}),articleWorkdir:()=>root,
    writeUtf8:(file,data)=>fs.writeFileSync(file,data),body:async()=>body,
    store:{getCandidate:()=>({id:1,batch_id:'b'}),getBatch:()=>({id:'b'}),listDocuments:()=>[],saveDocument(){},upsertArtifact(){}},
    json:(_,status,data)=>({status,data})});
  assert.equal((await post({placements:[],designScheme:{}})).status,409);
  assert.equal(fs.readFileSync(path.join(root,'09-FINAL.md'),'utf8'),markdown);
  assert.equal((await post({placements:[]})).status,409);
  saveArticleDesign(root,markdown,{tokens,schemeMarkdown:'数据比较'});
  assert.equal((await post({placements:[],designScheme:{}})).status,422);
  const result=await post({placements:[],designScheme:tokens,schemeMarkdown:'数据比较'});
  assert.equal(result.data.articleDesign.tokens.colors.accent,'#087368');
  assert.equal((await post({})).data.articleDesign.schemeMarkdown,'数据比较');
});

test('封面沿用正文主色和标题字型，保留独立横幅字号和布局',async t=>{
  const {generateCoverDesignScheme}=await import('../server/features/articles/application/cover-design-scheme.mjs');
  const workdir=fixture(t);
  const articleDesign=saveArticleDesign(workdir,markdown,{tokens});
  const payload={schemaVersion:1,semantic:{highlightTerms:[],motifKind:'chart',coreSubject:'数据',coreAction:'对比',narrativeChange:'',emotionalTension:'',primaryFocus:'数据',visualMetaphorCandidates:[]},
    designScheme:{visualDirection:'印刷风格',tokens:{colors:{},typography:{titlePx:44,titleLineHeight:1.2,eyebrowPx:16,subtitlePx:18,metaPx:14},
      spacing:{paddingXPx:40,paddingYPx:32,gapPx:16,metaBottomPx:20},shape:{badgeRadiusPx:4}},
      spec:{layout:'minimal',components:[{type:'canvas',colorRole:'page',texture:'none',gradient:'none'},{type:'title',align:'left'}]}}};
  const result=await generateCoverDesignScheme({workspaceRoot:process.cwd(),workdir,title:'数据分析',
    articleDesign:articleDesign.tokens,gateway:{complete:async()=>({content:JSON.stringify(payload)})}});
  assert.equal(result.designScheme.tokens.colors.accent,tokens.colors.accent);
  assert.equal(result.designScheme.tokens.typography.headingFamily,'mono');
  assert.equal(result.designScheme.tokens.typography.titlePx,44);
  assert.equal(result.designScheme.spec.layout,'minimal');
  assert.ok(matchesArticleTypeset(articleDesign,tokens));
  assert.equal(matchesArticleTypeset(articleDesign,{...tokens,colors:{...tokens.colors,accent:'#123456'}}),false);
  assert.ok(matchesArticleCover(articleDesign,result));
  const changed=structuredClone(result); changed.designScheme.tokens.colors.accent='#123456';
  assert.equal(matchesArticleCover(articleDesign,changed),false);
});
test('外部视觉方案可单独读取，未确认终稿不能提交',async t=>{
  const root=fixture(t);
  const call=method=>handleMediaRoutes({request:{method},pathname:'/api/candidates/1/visual-design',fs,path,root,
    articleWorkdir:()=>root,body:async()=>({designScheme:tokens,schemeMarkdown:'数据比较'}),
    store:{getCandidate:()=>({id:1,batch_id:'b',candidate_id:'c'}),getBatch:()=>({id:'b'}),getDocument:()=>null},
    json:(_,status,data)=>({status,data})});
  const initial=await call('GET');
  assert.equal(initial.data.markdown,markdown);
  assert.equal(initial.data.articleDesign,null);
  assert.equal((await call('POST')).status,409);
  saveArticleDesign(root,markdown,{tokens,schemeMarkdown:'数据比较'});
  assert.equal((await call('GET')).data.articleDesign.schemeMarkdown,'数据比较');
});
