import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const script=path.join(root,'plugins','url-fetch','scripts','fetch-hotspot-url.py');
const fixture=path.join(root,'test','fixtures','article.html');
const bundled=path.join(process.env.USERPROFILE||'','.cache','codex-runtimes','codex-primary-runtime','dependencies','python','python.exe');
const python=process.env.WRITE_ASSISTANT_PYTHON||(fs.existsSync(bundled)?bundled:null);

test('Python 抓取器从 HTML 提取结构化来源和正文', (t) => {
  if(!python)return t.skip('未发现可用 Python 3 运行时');
  const code=`import importlib.util,json,pathlib,sys\ns=importlib.util.spec_from_file_location('fetcher',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\np=m.ArticleParser();p.feed(pathlib.Path(sys.argv[2]).read_text(encoding='utf-8'));print(json.dumps(p.result(),ensure_ascii=False))`;
  const output=execFileSync(python,['-X','utf8','-c',code,script,fixture],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  const result=JSON.parse(output);
  assert.equal(result.title,'结构化标题'); assert.equal(result.author,'测试作者');
  assert.match(result.content,/第一段包含明确事实/); assert.doesNotMatch(result.content,/导航内容/);
});

test('Python 抓取器拒绝本机与内网 URL', (t) => {
  if(!python)return t.skip('未发现可用 Python 3 运行时');
  const output=execFileSync(python,['-X','utf8',script,'--url','http://127.0.0.1:4317/'],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  const result=JSON.parse(output); assert.equal(result.status,'error'); assert.match(result.error,/拒绝访问/);
});

test('Python 抓取器对 fake-IP 只放行经独立公网 DNS 复核的地址', (t) => {
  if(!python)return t.skip('未发现可用 Python 3 运行时');
  const code=`import importlib.util,ipaddress,pathlib,sys
spec=importlib.util.spec_from_file_location('fetcher',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
m.socket.getaddrinfo=lambda host,port,*a,**k:[(2,1,6,'',('198.18.0.43',port))]
calls=[]
m.public_doh_addresses=lambda host:(calls.append(host) or [ipaddress.ip_address('93.184.216.34')])
assert m.validate_url('https://public.example/article')=='https://public.example/article'
assert calls==['public.example']
m.public_doh_addresses=lambda host:[ipaddress.ip_address('10.0.0.7')]
try:
 m.validate_url('https://private.example/a')
 raise AssertionError('复核到内网地址时不应放行')
except ValueError as error:
 assert '复核' in str(error)
m.public_doh_addresses=lambda host:[ipaddress.ip_address('198.18.0.10')]
try:
 m.validate_url('https://still-fake.example/a')
 raise AssertionError('复核到 fake-IP 保留段时不应放行')
except ValueError as error:
 assert '复核' in str(error)
try:
 m.validate_url('http://198.18.0.43/')
 raise AssertionError('字面量 fake-IP 不应放行')
except ValueError as error:
 assert '拒绝访问' in str(error)
print('python-fake-ip-ok')`;
  const output=execFileSync(python,['-X','utf8','-c',code,script],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.match(output,/python-fake-ip-ok/);
});
