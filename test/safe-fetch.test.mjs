// Codex v1.5 findings 1, 9 and 10: the shared safe fetch (private destinations, rebinding, redirects), the SVG
// refusal under any namespace prefix, and the avatar size limit counted while the body streams. No network: names
// resolve through a fake lookup, and the one real server is on loopback, reached only through a test-only allowance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { safeFetch, readLimited, blockedAddress, BlockedError } from '../server/safe-fetch.mjs';
import { probeFramable } from '../server/probe.mjs';
import { cacheImage, unsafeSvg } from '../server/brand.mjs';

const fakeLookup = (table, calls = []) => async (host) => {
  calls.push(host);
  if (!(host in table)) throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' });
  return [].concat(table[host]).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
};

test('blockedAddress: every private, local and reserved form, IPv4-mapped and NAT64 included; public stays open', () => {
  for (const ip of ['10.1.2.3', '127.0.0.1', '127.9.9.9', '0.0.0.0', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1',
    '100.64.0.1', '100.101.102.103', '100.127.255.255', '224.0.0.1', '255.255.255.255', '192.0.2.1', '198.18.0.1',
    '::', '::1', '::ffff:192.168.1.1', '::ffff:c0a8:101', '::ffff:7f00:1', '::ffff:0:10.0.0.1', '::127.0.0.1', '::a00:1',
    '64:ff9b::a00:1', '64:ff9b::192.168.0.1', '64:ff9b:1::1', '2002:c0a8:101::1', '2001:0:4136:e378::1', '2001:db8::1',
    'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%en0', 'fec0::1', 'ff02::1', 'not-an-ip', '']) assert.equal(blockedAddress(ip), true, ip);
  for (const ip of ['93.184.216.34', '8.8.8.8', '100.63.255.255', '100.128.0.1', '172.32.0.1', '2606:4700::1111', '::ffff:8.8.8.8',
    '64:ff9b::808:808', '2002:808:808::1']) assert.equal(blockedAddress(ip), false, ip);
});

test('safeFetch refuses private literals however written, private resolutions, and mixed answers, before any connection', async () => {
  const calls = [];
  const lookup = fakeLookup({ 'inside.test': '10.0.0.5', 'mixed.test': ['93.184.216.34', '192.168.0.9'], 'mapped.test': '::ffff:127.0.0.1' }, calls);
  for (const u of ['http://[::ffff:192.168.1.1]/', 'http://[::ffff:7f00:1]:4560/', 'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/',
    'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'http://100.100.100.100/', 'http://[64:ff9b::a00:1]/',
    'http://inside.test/', 'http://mixed.test/', 'http://mapped.test/']) {
    await assert.rejects(safeFetch(u, { lookup }), (e) => e instanceof BlockedError, u);
  }
  assert.deepEqual(calls, ['inside.test', 'mixed.test', 'mapped.test'], 'literals never reach DNS');
  await assert.rejects(safeFetch('file:///etc/passwd', { lookup }), BlockedError);
  await assert.rejects(safeFetch('http://user:pw@inside.test/', { lookup }), /credentials/);
  await assert.rejects(safeFetch('http://93.184.216.34/', { lookup, protocols: ['https:'] }), /only https/);
});

test('safeFetch pins the vetted address and re-vets every redirect: to 127.0.0.1, to a name that resolves private, past 3 hops', async () => {
  let hits = 0;
  const srv = http.createServer((req, res) => {
    hits++;
    const port = srv.address().port;
    const go = (loc) => { res.writeHead(302, { location: loc }); res.end(); };
    if (req.url === '/to-loopback') return go(`http://127.0.0.1:${port}/secret`);
    if (req.url === '/to-mapped') return go(`http://[::ffff:127.0.0.1]:${port}/secret`);
    if (req.url === '/to-inside') return go(`http://inside.test:${port}/secret`);
    if (req.url === '/to-other-public') return go(`http://public.test:${port}/ok`);
    if (req.url.startsWith('/loop')) return go(`/loop${Number(req.url.slice(5) || 0) + 1}`);
    if (req.url === '/secret') { res.writeHead(200); return res.end('SECRET'); }
    res.writeHead(200, { 'content-type': 'text/plain', 'x-frame-options': 'DENY' }); res.end(`ok ${req.headers.host}`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    // public.test "resolves" to the loopback test server; the allowance covers that name only, so every other hop is judged for real
    const calls = [];
    const opts = { lookup: fakeLookup({ 'public.test': '127.0.0.1', 'inside.test': '10.0.0.5' }, calls), blocked: (ip, host) => (host === 'public.test' ? false : blockedAddress(ip)) };
    const r = await safeFetch(`http://public.test:${port}/hello`, opts);
    assert.equal(r.status, 200); assert.equal(await r.text(), `ok public.test:${port}`, 'the Host header is the name, the socket is the pinned address');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    for (const p of ['/to-loopback', '/to-mapped', '/to-inside']) {
      hits = 0;
      await assert.rejects(safeFetch(`http://public.test:${port}${p}`, opts), BlockedError, p);
      assert.equal(hits, 1, `${p}: the private hop is never requested`);
    }
    const ok = await safeFetch(`http://public.test:${port}/to-other-public`, opts);
    assert.equal(await ok.text(), `ok public.test:${port}`);
    await assert.rejects(safeFetch(`http://public.test:${port}/loop`, opts), /more than 3 redirects/);
    // the probe goes through the same door: a public name that resolves private is unknown, and never fetched
    hits = 0;
    assert.equal(await probeFramable(`http://inside.test:${port}/`, { lookup: opts.lookup }), null);
    assert.equal(await probeFramable('http://[::ffff:192.168.1.1]/', { fetchImpl: () => { throw new Error('fetched'); } }), null);
    assert.equal(await probeFramable(`http://localhost:${port}/`), true, 'the human\'s own local tools: framable, not fetched');
    assert.equal(hits, 0);
  } finally { srv.close(); }
});

const streamOf = (chunk, count, pulled) => new ReadableStream({
  pull(c) { if (pulled.n >= count) return c.close(); pulled.n++; c.enqueue(chunk); },
});

test('avatar bodies: refused on Content-Length, or the moment the stream passes 512 KB; never buffered whole', async () => {
  const LIMIT = 512 * 1024;
  const pulled = { n: 0 };
  // 64 KB chunks of a 100 MB body: the reader stops on the 9th
  await assert.rejects(readLimited(new Response(streamOf(new Uint8Array(64 * 1024), 1600, pulled)), LIMIT), (e) => e.tooBig);
  assert.ok(pulled.n <= 10, `pulled ${pulled.n} chunks`);
  let read = false;
  const big = new Response(new ReadableStream({ pull(c) { read = true; c.enqueue(new Uint8Array(10)); c.close(); } }), { headers: { 'content-length': String(LIMIT + 1) } });
  await assert.rejects(readLimited(big, LIMIT), (e) => e.tooBig);
  assert.equal(read, false, 'a declared size over the limit is refused before a byte is read');
  assert.equal((await readLimited(new Response(new Uint8Array(LIMIT)), LIMIT)).length, LIMIT, 'exactly the limit is fine');
  // through cacheImage: the same refusal, nothing written
  const writes = [];
  const ctx = { store: { write: async (k) => { writes.push(k); } } };
  const p2 = { n: 0 };
  await assert.rejects(cacheImage(ctx, 'https://cdn.test/huge.png', 'x', async () => new Response(streamOf(new Uint8Array(64 * 1024), 1600, p2), { headers: { 'content-type': 'image/png' } })), /512 KB/);
  assert.ok(p2.n <= 10); assert.equal(writes.length, 0);
  // the default fetcher is the safe one: https on every hop, private destinations refused
  await assert.rejects(cacheImage(ctx, 'https://[::ffff:10.0.0.1]/a.png', 'x'), /could not fetch the image: refused/);
});

test('SVG refusal is namespace-aware: prefixed script, prefixed handlers, encoded javascript:, data: hrefs; plain logos pass', () => {
  for (const bad of [
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script></svg>',
    '<s:svg xmlns:s="http://www.w3.org/2000/svg"><s:foreignObject><div/></s:foreignObject></s:svg>',
    '<svg><script>alert(1)</script></svg>', '<svg/onload=alert(1)>', '<svg x:onload="alert(1)"/>', '<svg><g ONCLICK="x()"/></svg>',
    '<svg><a xlink:href="jav&#x61;script:alert(1)"><text>x</text></a></svg>', '<svg><a href="java&#9;script:alert(1)">x</a></svg>',
    '<svg><a href="  JAVASCRIPT:alert(1)">x</a></svg>', '<svg><image href="data:image/svg+xml;base64,PHN2Zz4="/></svg>',
    '<svg><use xlink:href="data:image/svg+xml,&lt;svg onload=alert(1)&gt;"/></svg>', '<!DOCTYPE svg [<!ENTITY x "&#60;script&#62;">]><svg>&x;</svg>',
    '<svg><set attributeName="href" to="javascript:alert(1)"/></svg>', '<svg><handler type="text/javascript">x</handler></svg>',
    '<svg><iframe src="https://e.com"/></svg>', '<svg>&#60;script&#62;alert(1)&#60;/script&#62;</svg>',
  ]) assert.equal(unsafeSvg(bad), true, bad);
  for (const good of [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#FCB316" d="M0 0h24v24H0z"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><defs><style>.a{fill:#4E82EE}</style><linearGradient id="g"/></defs><metadata/><circle class="a" r="4"/><use href="#g"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#a"/><a href="https://example.com"><text>Example</text></a></svg>',
  ]) assert.equal(unsafeSvg(good), false, good);
});

test('re-review v1.5: a silent resolver cannot outlast the deadline; an unreachable first address falls back to the next', async () => {
  // DNS that never answers: refused at the deadline, not left pending
  const t0 = Date.now();
  await assert.rejects(safeFetch('http://slow.test/', { lookup: () => new Promise(() => {}), timeoutMs: 300 }), /timed out/);
  assert.ok(Date.now() - t0 < 2000, 'resolution raced against the deadline');
  const ac = new AbortController(); setTimeout(() => ac.abort(), 50);
  await assert.rejects(safeFetch('http://slow.test/', { lookup: () => new Promise(() => {}), signal: ac.signal, timeoutMs: 5000 }), /timed out/);
  // ::1 refuses (the server listens on IPv4 only), 127.0.0.1 answers: the second vetted address is used
  const srv = http.createServer((req, res) => { res.writeHead(200); res.end('dual ok'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const r = await safeFetch(`http://dual.test:${srv.address().port}/`, { lookup: fakeLookup({ 'dual.test': ['::1', '127.0.0.1'] }), blocked: () => false });
    assert.equal(r.status, 200); assert.equal(await r.text(), 'dual ok');
  } finally { srv.close(); }
});
