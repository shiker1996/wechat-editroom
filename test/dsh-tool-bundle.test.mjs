import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { JIANZI_TOOLS } from '../scripts/agent-integration/tools.mjs';

test('DSH checked-in bundle and built MCP catalog match the source',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jianzi-bundle-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  execFileSync(process.execPath,['agent-integrations/dsh-workbench/build.mjs',path.join(dir,'shared')]);
  for (const file of fs.readdirSync(path.join(dir,'shared'))) {
    assert.equal(fs.readFileSync(path.join(dir,'shared',file),'utf8'),
      fs.readFileSync('agent-integrations/dsh-workbench/shared/'+file,'utf8'),file);
  }
  fs.copyFileSync('agent-integrations/dsh-workbench/mcp-server.mjs',path.join(dir,'mcp-server.mjs'));
  fs.copyFileSync('agent-integrations/dsh-workbench/package.json',path.join(dir,'package.json'));
  const run=spawnSync(process.execPath,[path.join(dir,'mcp-server.mjs')],{
    input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n',encoding:'utf8',
  });
  assert.equal(run.status,0,run.stderr);
  const names=JSON.parse(run.stdout.trim()).result.tools.map(t=>t.name);
  assert.deepEqual(names,JIANZI_TOOLS.map(t=>t.name));
  assert.ok(names.includes('jianzi_article_review_issues'));
  assert.ok(names.includes('jianzi_article_review_confirm'));
  const groupedNames=new Set();
  for (const group of ['core','research','studio']) {
    const grouped=spawnSync(process.execPath,[path.join(dir,'mcp-server.mjs'),'--group',group],{
      input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n',encoding:'utf8',
    });
    assert.equal(grouped.status,0,grouped.stderr);
    const list=JSON.parse(grouped.stdout.trim()).result.tools.map(t=>t.name);
    assert.ok(list.length>0 && list.length<=45,`${group}: ${list.length}`);
    for (const name of list) {
      assert.equal(groupedNames.has(name),false,`duplicate ${name}`);
      groupedNames.add(name);
    }
  }
  assert.deepEqual([...groupedNames].sort(),JIANZI_TOOLS.map(t=>t.name).sort());
});
