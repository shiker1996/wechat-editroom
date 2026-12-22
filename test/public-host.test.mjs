import test from 'node:test';
import assert from 'node:assert/strict';
import { clearPublicHostCache, isFakeIpAddress, privateIp, queryPublicDoh, resolvePublicHost } from '../plugins/shared/public-host.mjs';
import { publicTargetError } from '../plugins/url-fetch/adapter.mjs';

const fakeLookup = async () => [{ address: '198.18.0.43', family: 4 }];

test('普通公网 DNS 与字面量地址保持原有路径，不触发额外 DoH', async () => {
  clearPublicHostCache();
  let dohCalls = 0;
  const normal = await resolvePublicHost('normal.example', {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    dohQuery: async () => { dohCalls += 1; return ['93.184.216.34']; },
  });
  assert.deepEqual(normal, [{ address: '93.184.216.34' }]);
  assert.equal(dohCalls, 0);
  assert.equal(isFakeIpAddress('198.18.0.43'), true);
  assert.equal(isFakeIpAddress('198.19.255.254'), true);
  assert.equal(isFakeIpAddress('198.20.0.1'), false);
  assert.equal(privateIp('198.18.0.43'), true, 'fake-IP 段仍属于保留地址，不能直接放行');
  const literal = await resolvePublicHost('198.18.0.43', { dohQuery: async () => { dohCalls += 1; return ['93.184.216.34']; } });
  assert.deepEqual(literal, [{ address: '198.18.0.43' }]);
  assert.equal(dohCalls, 0, '字面量保留地址不能借 DoH 绕过');
  const privateLookup = await resolvePublicHost('private.example', { lookup: async () => [{ address: '127.0.0.1' }], dohQuery: async () => { dohCalls += 1; return []; } });
  assert.equal(privateIp(privateLookup[0].address), true);
  assert.equal(dohCalls, 0);
});

test('仅当系统 DNS 全部是 fake-IP 时用独立公网 DoH 复核，并采用复核后的公网地址', async () => {
  clearPublicHostCache();
  const calls = [];
  const addresses = await resolvePublicHost('public-through-proxy.example', {
    lookup: fakeLookup,
    dohQuery: async host => { calls.push(host); return ['151.101.65.140', '2606:4700:4700::1111']; },
  });
  assert.deepEqual(calls, ['public-through-proxy.example']);
  assert.deepEqual(addresses, [{ address: '151.101.65.140' }, { address: '2606:4700:4700::1111' }]);
  await resolvePublicHost('public-through-proxy.example', { lookup: fakeLookup, dohQuery: async () => { calls.push('cached-hit'); return []; } });
  assert.deepEqual(calls, ['public-through-proxy.example'], '短时间内复用已复核结果');
  clearPublicHostCache();
});

test('fake-IP 的独立 DoH 复核返回内网、保留、混合或空结果时必须拒绝', async () => {
  clearPublicHostCache();
  for (const [index, answers] of [['10.0.0.1'], ['198.18.0.10'], ['93.184.216.34', '192.168.1.1'], ['::ffff:127.0.0.1'], []].entries()) {
    await assert.rejects(
      () => resolvePublicHost(`blocked-${index}.example`, { lookup: fakeLookup, dohQuery: async () => answers }),
      error => error.code === 'PRIVATE_TARGET' && /本机、内网或保留地址/.test(error.message),
      `DoH 结果 ${JSON.stringify(answers)} 应被拒绝`,
    );
  }
  await assert.rejects(
    () => resolvePublicHost('doh-down.example', { lookup: fakeLookup, dohQuery: async () => { throw new Error('network unreachable'); } }),
    error => error.code === 'PUBLIC_DNS_UNVERIFIED' && /fake-IP/.test(error.message),
  );
  assert.equal(await publicTargetError(new URL('https://doh-down.example/a'), privateIp, { dnsLookup: fakeLookup, dohQuery: async () => { throw new Error('offline'); } }), '目标域名使用本机代理 fake-IP，但独立公网 DNS 复核失败：offline');
});

test('URL 抓取器接受经独立复核的 fake-IP 公网目标，仍拒绝真实内网与混合 DNS', async () => {
  clearPublicHostCache();
  const context = { dnsLookup: fakeLookup, dohQuery: async () => ['151.101.65.140'] };
  assert.equal(await publicTargetError(new URL('https://www.reddit.com/r/test'), privateIp, context), '');
  assert.match(await publicTargetError(new URL('https://mixed.example/'), privateIp, {
    dnsLookup: async () => [{ address: '198.18.0.43' }, { address: '192.168.1.5' }],
    dohQuery: async () => ['93.184.216.34'],
  }), /本机或内网/);
  assert.match(await publicTargetError(new URL('http://198.18.0.43/'), privateIp, context), /本机或内网/);
  assert.equal(await publicTargetError(new URL('http://localhost/'), privateIp, context), '不允许抓取本机地址');
});

test('DoH 客户端校验 A/AAAA 应答，首个服务失败或返回非 JSON 时切换到备用服务', async () => {
  const urls = [];
  const fetchImpl = async url => {
    urls.push(url);
    if (new URL(url).hostname === 'dns.google') return new Response('unavailable', { status: 503 });
    const type = new URL(url).searchParams.get('type');
    return new Response(JSON.stringify({
      Status: 0,
      Answer: type === 'A'
        ? [{ type: 5, data: 'edge.example.' }, { type: 1, data: '93.184.216.34' }]
        : [{ type: 28, data: '2606:4700:4700::1111' }],
    }), { status: 200, headers: { 'content-type': 'application/dns-json' } });
  };
  const addresses = await queryPublicDoh('doh.example', { fetchImpl });
  assert.deepEqual(new Set(addresses), new Set(['93.184.216.34', '2606:4700:4700::1111']));
  assert.equal(urls.some(url => new URL(url).hostname === 'dns.google'), true);
  assert.equal(urls.some(url => new URL(url).hostname === 'cloudflare-dns.com'), true);
  await assert.rejects(() => queryPublicDoh('bad.example', { fetchImpl: async () => new Response('{"Status":2}', { status: 200 }) }), /DNS/);
});
