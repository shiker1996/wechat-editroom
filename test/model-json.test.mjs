import test from 'node:test';
import assert from 'node:assert/strict';
import { MODEL_JSON_ERROR_CODES, locateJsonValue, parseModelJson, parseModelJsonWithRepair, completeJsonWithRetry } from '../server/platform/llm/model-json.mjs';
import { repairJsonSyntaxOnly } from '../server/platform/llm/model-json-repair.mjs';

test('统一 JSON 解析剥离围栏并定位说明文字中的主对象',()=>{assert.deepEqual(parseModelJson({content:'说明如下：\n```json\n{"ok":true,"text":"} 不结束"}\n```'}),{ok:true,text:'} 不结束'});assert.equal(locateJsonValue('prefix [1,2] suffix').text,'[1,2]');});
test('JSON 内容已由模型适配器解析时仍接受对象载荷',()=>{assert.deepEqual(parseModelJson({content:{type:'final',assistantReply:'完成'}}),{type:'final',assistantReply:'完成'});});
test('length 和未闭合结构统一分类为稳定截断错误码',()=>{for(const result of [{content:'{"x":',finishReason:'stop'},{content:'{"x":1}',finishReason:'length'}])assert.throws(()=>parseModelJson(result),(error)=>error.code===MODEL_JSON_ERROR_CODES.TRUNCATED);});
test('无 JSON 与语法错误使用稳定无效输出错误码并写审计',()=>{const updates=[];assert.throws(()=>parseModelJson({callId:7,content:'not json'},{store:{updateModelCall(id,value){updates.push({id,value});}},label:'测试'}),(error)=>error.code===MODEL_JSON_ERROR_CODES.INVALID);assert.equal(updates[0].value.status,'invalid_output');assert.match(updates[0].value.error,/MODEL_JSON_INVALID/);});
test('结构修复最多调用一次并返回统一结果',async()=>{let repairs=0;const parsed=await parseModelJsonWithRepair({content:'bad'},{label:'测试',repair:async()=>{repairs+=1;return {content:'```json\n{"fixed":true}\n```'};}});assert.deepEqual(parsed,{fixed:true});assert.equal(repairs,1);repairs=0;await assert.rejects(()=>parseModelJsonWithRepair({content:'bad'},{label:'测试',repair:async()=>{repairs+=1;return {content:'still bad'};}}),(error)=>error.code===MODEL_JSON_ERROR_CODES.REPAIR_FAILED);assert.equal(repairs,1);});
test('结构修复允许按次数把具体失败反馈继续交给模型',async()=>{let repairs=0;const parsed=await parseModelJsonWithRepair({content:'bad'},{label:'测试',maxRepairAttempts:2,repair:async(error,{attempt,maxAttempts})=>{repairs+=1;assert.equal(error.code,'MODEL_JSON_INVALID');assert.equal(attempt,repairs);assert.equal(maxAttempts,2);return repairs===1?{content:'still bad'}:{content:'{"fixed":true}'};}});assert.deepEqual(parsed,{fixed:true});assert.equal(repairs,2);});
test('工具请求只缺最外层右花括号时可确定性补全',()=>{const raw='{"type":"tool_requests","assistant_note":"写 CSS","requests":[{"requestId":"tr_css","capability":"cap_filesystem_project_write","arguments":{"mode":"set_head","content":"<style>.page{color:#fff}</style>"},"reason":"写入"}]';const parsed=parseModelJson({content:raw,finishReason:'length'},{label:'CSS Agent'});assert.equal(parsed.type,'tool_requests');assert.equal(parsed.requests[0].arguments.mode,'set_head');});
test('工具请求缺少请求对象右花括号时可确定性补全',()=>{const raw='{"type":"tool_requests","assistant_note":"追加 HTML","requests":[{"requestId":"tr_visual","capability":"cap_filesystem_project_document_write","arguments":{"operation":"append","content":"<style>.x{}</style>"},"reason":"追加"]}' ;const parsed=parseModelJson({content:raw,finishReason:'length'},{label:'AI 视觉 Agent'});assert.equal(parsed.type,'tool_requests');assert.equal(parsed.requests[0].arguments.operation,'append');});
test('AI 视觉分块请求缺 reason 但只缺尾部括号时可先恢复再由入口补齐',()=>{const raw='{"type":"tool_requests","assistant_note":"写入主题 CSS 与通用骨架","requests":[{"requestId":"tr_visual_append_3","capability":"cap_filesystem_project_document_write","arguments":{"resourceId":"project:current","path":"ai-beautified.html","operation":"append","sessionId":"ai-visual-test","expectedRevision":0,"content":"</body>\\n"}]}' ;const parsed=parseModelJson({content:raw,finishReason:'length'},{label:'AI 视觉 Agent',allowMissingToolRequestReason:true});assert.equal(parsed.type,'tool_requests');assert.equal(parsed.requests[0].reason,undefined);assert.equal(parsed.requests[0].arguments.content,'</body>\n');});
test('AI 视觉分块请求缺 assistant_note 和 reason 但只缺尾部括号时仍可先恢复',()=>{const raw='{"type":"tool_requests","requests":[{"requestId":"tr_visual_append_4","capability":"cap_filesystem_project_document_write","arguments":{"operation":"append","content":"</body>\\n"}]}' ;const parsed=parseModelJson({content:raw,finishReason:'length'},{label:'AI 视觉 Agent',allowMissingToolRequestReason:true,allowMissingToolRequestAssistantNote:true});assert.equal(parsed.type,'tool_requests');assert.equal('assistant_note' in parsed,false);assert.equal('reason' in parsed.requests[0],false);});
test('JSON 尾部字段缺失或字符串截断时不执行程序修复',()=>{
  assert.equal(repairJsonSyntaxOnly('{"type":"tool_requests","assistant_note":"写入","requests":[{"requestId":"tr_1","capability":"cap_filesystem_project_document_write","arguments":{}}]'), null);
  assert.equal(repairJsonSyntaxOnly('{"type":"tool_requests","assistant_note":"写入","requests":[{"requestId":"tr_1","capability":"cap_filesystem_project_document_write","arguments":{"content":"<style>') , null);
});

test('结构化输出撞上长度上限时自动扩大预算并重试一次，保留完整字段', async () => {
  const calls = [];
  const gateway = {
    config: { defaultProvider: 'mock', providers: { mock: { maxOutputTokens: 16384 } } },
    async complete(input) {
      calls.push(input);
      if (calls.length === 1) return { callId: 1, content: '{"pass":false,"issues":[', finishReason: 'length' };
      return { callId: 2, content: '{"pass":false,"issues":[{"type":"fact","message":"需核对来源"}],"evidence_checks":[]}', finishReason: 'stop' };
    },
  };
  const parsed = await completeJsonWithRetry({ gateway, store: { updateModelCall() {} }, label: '审稿', request: {
    provider: 'mock', purpose: 'article-review-gate', jsonMode: true, maxOutputTokens: 3500,
    messages: [{ role: 'user', content: '审稿' }],
  } });
  assert.equal(parsed.pass, false);
  assert.equal(parsed.issues[0].message, '需核对来源');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].maxOutputTokens, 3500);
  assert.equal(calls[1].maxOutputTokens, 7000);
  assert.match(calls[1].messages.at(-1).content, /压缩重复措辞/);
});

test('模型返回多余闭合括号等非法 JSON 时同预算重试一次而不是报成内容失败', async () => {
  const calls = [];
  const gateway = {
    config: { defaultProvider: 'mock', providers: { mock: { maxOutputTokens: 16384 } } },
    async complete(input) {
      calls.push(input);
      if (calls.length === 1) return { callId: 1, content: '{"placements":[{"type":"资料","generate":{}}}]}', finishReason: 'stop' };
      return { callId: 2, content: '{"placements":[]}', finishReason: 'stop' };
    },
  };
  const parsed = await completeJsonWithRetry({ gateway, store: { updateModelCall() {} }, label: '配图规划', request: {
    provider: 'mock', purpose: 'article-image-plan', jsonMode: true, maxOutputTokens: 5000,
    messages: [{ role: 'user', content: '规划' }],
  } });
  assert.deepEqual(parsed, { placements: [] });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].maxOutputTokens, 5000);
  assert.match(calls[1].messages.at(-1).content, /JSON 结构不合法/);
});

test('JSON 修复重试次数有限，非解析错误不自动重试', async () => {
  const calls = [];
  const gateway = {
    config: { defaultProvider: 'mock', providers: { mock: { maxOutputTokens: 16384 } } },
    async complete(input) {
      calls.push(input);
      if (input.messages[0].content === 'network') throw new Error('连接中断');
      return { content: '不是 JSON', finishReason: 'stop' };
    },
  };
  await assert.rejects(() => completeJsonWithRetry({ gateway, store: { updateModelCall() {} }, label: '测试', request: {
    provider: 'mock', purpose: 'article-review-gate', jsonMode: true, maxOutputTokens: 3500, messages: [{ role: 'user', content: 'bad' }],
  } }), (error) => error.code === MODEL_JSON_ERROR_CODES.INVALID);
  assert.equal(calls.length, 2);
  calls.length = 0;
  await assert.rejects(() => completeJsonWithRetry({ gateway, store: { updateModelCall() {} }, label: '测试', request: {
    provider: 'mock', purpose: 'article-review-gate', jsonMode: true, maxOutputTokens: 3500, messages: [{ role: 'user', content: 'network' }],
  } }), /连接中断/);
  assert.equal(calls.length, 1);
});
