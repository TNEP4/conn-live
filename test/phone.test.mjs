// Phone and tailnet (contract v1.3): the tailscale serve lifecycle (a fake tailscale CLI), the tailnet boundary,
// pairing (single use, expiry, rate limit), device tokens (cookie scope, revocation) and control handover.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-phone-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home'); const TS = path.join(TMP, 'tailscale.json');
const FAKE = path.join(ROOT, 'test/fixtures/fake-tailscale.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_TAILSCALE: FAKE, FAKE_TAILSCALE_STATE: TS,
  CONN_LIVE_TAILNET_READY_MS: '6000', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { serveStatus } = await import('../server/tailnet.mjs');

const TSHOST = 'test-mac.tail0000.ts.net:8443';
const TSORIGIN = `https://${TSHOST}`;
const CLOCK = { offset: 0, now: () => Date.now() + CLOCK.offset };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tsState = () => { try { return JSON.parse(fs.readFileSync(TS, 'utf8')); } catch { return {}; } };
const setTs = (s) => fs.writeFileSync(TS, JSON.stringify(s));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(50); } }

let S; let PORT;
async function start(opts = {}) {
  for (let i = 0; i < 10; i++) {
    PORT = 4590 + Math.floor(Math.random() * 10);
    try { return await startServer({ dir: DIR, port: PORT, quiet: true, clock: CLOCK, tailnet: { https_port: 8443 }, ...opts }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  throw new Error('no free port in 4590-4599');
}

// a request to either listener; remote requests carry the ts.net Host unless told otherwise
function hreq(method, p, { remote = true, host, headers = {}, body } = {}) {
  const port = remote ? S.ctx.remotePort : PORT;
  const h = Object.fromEntries(Object.entries({ host: host ?? (remote ? TSHOST : `127.0.0.1:${PORT}`), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }).filter(([, v]) => v !== undefined));
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, (res) => {
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => { let j; try { j = JSON.parse(t); } catch { j = t; } resolve({ status: res.statusCode, headers: res.headers, body: j, text: t }); });
    });
    r.on('error', reject);
    r.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
}
// the laptop tab (loopback, token, app Origin)
const LOCAL_ORIGIN = () => `http://127.0.0.1:${PORT}`;
const laptop = (name, args = {}, headers = {}) => hreq('POST', `/api/do/${name}`, { remote: false, headers: { 'x-conn-token': S.token, origin: LOCAL_ORIGIN(), ...headers }, body: { args, by: 'human' } });
const phone = (name, args = {}, cookie, headers = {}) => hreq('POST', `/api/do/${name}`, { headers: { cookie, origin: TSORIGIN, ...headers }, body: { args, by: 'human' } });
const exchange = (body, headers = {}) => hreq('POST', '/api/pair', { headers: { origin: TSORIGIN, 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', ...headers }, body });
async function pairPhone() {
  const p = await laptop('device.pair');
  assert.equal(p.status, 200, JSON.stringify(p.body));
  const r = await exchange({ secret: p.body.url.split('#p=')[1] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { cookie: r.headers['set-cookie'][0].split(';')[0], device: r.body.device };
}
// an SSE stream; resolves `closed` when the server ends it
function stream(p, opts) {
  const frames = []; let res;
  const closed = new Promise((resolve) => {
    const port = opts.remote === false ? PORT : S.ctx.remotePort;
    const r = http.get({ host: '127.0.0.1', port, path: p, headers: { host: opts.remote === false ? `127.0.0.1:${PORT}` : TSHOST, ...(opts.headers || {}) } }, (x) => {
      res = x; x.setEncoding('utf8');
      let buf = '';
      x.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const m = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = m.split('\n').find((l) => l.startsWith('data: '));
          if (line) { try { frames.push(JSON.parse(line.slice(6))); } catch { /* not JSON */ } }
        }
      });
      x.on('end', () => resolve('end')); x.on('close', () => resolve('close'));
    });
    r.on('error', () => resolve('error'));
  });
  return { frames, closed, close: () => res?.destroy() };
}

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Phone room' }));
  setTs({});
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('tailnet: refuses a port someone else already maps, and leaves it alone', async () => {
  const theirs = { TCP: { 8443: { HTTPS: true } }, Web: { [`${TSHOST}`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } };
  setTs({ bg: theirs });
  await assert.rejects(start(), /already maps HTTPS port 8443[\s\S]*does not overwrite/);
  assert.deepEqual(await serveStatus(), theirs);
  assert.equal(Object.keys(tsState().fg || {}).length, 0);
  setTs({});
});

test('tailnet: Serve not enabled for the tailnet fails fast with the enable link and leaves nothing', async () => {
  setTs({ notEnabled: true });
  const t0 = Date.now();
  await assert.rejects(start(), /not turned on for your tailnet[\s\S]*login\.tailscale\.com\/f\/serve/);
  assert.ok(Date.now() - t0 < 5000, 'fails fast, not after the readiness timeout');
  await until(async () => JSON.stringify(await serveStatus()) === '{}');
  setTs({});
});

test('tailnet: start maps the HTTPS port to the tailnet listener (foreground, never funnel), stop restores serve status', async () => {
  setTs({});
  const before = await serveStatus();
  S = await start();
  assert.equal(S.ctx.remote.url, `https://${TSHOST}/`);
  const st = await serveStatus();
  assert.equal(st.Foreground && Object.values(st.Foreground)[0].Web[TSHOST].Handlers['/'].Proxy, `http://127.0.0.1:${S.ctx.remotePort}`);
  assert.notEqual(S.ctx.remotePort, PORT);
  const calls = tsState().calls.map((c) => c.join(' '));
  assert.ok(calls.some((c) => c === `serve --https=8443 --yes http://127.0.0.1:${S.ctx.remotePort}`), calls.join('\n'));
  assert.ok(!calls.some((c) => /funnel|--bg|reset/.test(c)), 'never funnel, --bg or reset');
  assert.equal((await hreq('GET', '/api/config', { remote: false })).body.tailnet.url, `https://${TSHOST}/`);
  await S.close();
  assert.equal(S.ctx.tailnetStopped.clean, true);
  assert.deepEqual(await serveStatus(), before);
  S = null;
});

test('tailnet: a SIGKILLed room takes its serve mapping with it (the watchdog)', async () => {
  setTs({});
  // a free port in 4590-4599 (other suites may hold some of them)
  const code = `const { startServer } = await import(${JSON.stringify(path.join(ROOT, 'server/index.mjs'))});
    for (let i = 0, p = 4590 + Math.floor(Math.random() * 10); ; i++, p = 4590 + ((p - 4589) % 10)) {
      try { await startServer({ dir: ${JSON.stringify(path.join(TMP, 'crash'))}, port: p, quiet: true, tailnet: { https_port: 9443 } }); break; }
      catch (e) { if (e.code !== 'EADDRINUSE' || i >= 9) throw e; }
    }
    console.log('READY');`;
  fs.mkdirSync(path.join(TMP, 'crash'), { recursive: true });
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  await until(() => out.includes('READY') || /Error/.test(out), 10000);
  assert.match(out, /READY/, out);
  assert.ok(JSON.stringify(await serveStatus()).includes(':9443'));
  child.kill('SIGKILL');
  await until(async () => JSON.stringify(await serveStatus()) === '{}', 6000);
});

test('boundary: every tailnet request needs a device or the token; Host and Origin are the ts.net ones', async () => {
  setTs({});
  S = await start();
  for (const p of ['/api/status', '/api/config', '/api/stream?tab=x', '/artifacts/x.md', '/attachments/a.png', '/assets/index.js'])
    assert.equal((await hreq('GET', p)).status, 401, p);
  assert.equal((await hreq('POST', '/api/do/room.status', { body: { args: {} }, headers: { origin: TSORIGIN } })).status, 401);
  const page = await hreq('GET', '/');
  assert.equal(page.status, 401);
  assert.match(page.text, /not paired/);
  assert.ok(!page.text.includes(S.token), 'the pair page never carries the session token');
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal((await hreq('GET', '/pair')).status, 200);
  assert.notEqual((await hreq('GET', '/manifest.webmanifest')).status, 401);
  // Host and Origin
  assert.equal((await hreq('GET', '/api/status', { host: `127.0.0.1:${PORT}`, headers: { 'x-conn-token': S.token } })).status, 421);
  assert.equal((await hreq('GET', '/api/status', { host: 'evil.example', headers: { 'x-conn-token': S.token } })).status, 421);
  assert.equal((await hreq('GET', '/api/status', { host: `127.0.0.1:${S.ctx.remotePort}`, headers: { 'x-forwarded-host': TSHOST, 'x-conn-token': S.token } })).status, 200);
  assert.equal((await hreq('GET', '/api/status', { headers: { origin: `http://127.0.0.1:${PORT}`, 'x-conn-token': S.token } })).status, 403);
  assert.equal((await hreq('GET', '/api/status', { headers: { 'x-conn-token': S.token } })).status, 200); // the token still works (phase 2 seam)
  // the loopback listener never accepts the ts.net origin or host
  assert.equal((await hreq('GET', '/api/status', { remote: false, headers: { origin: TSORIGIN } })).status, 403);
  assert.equal((await hreq('GET', '/api/status', { remote: false, host: TSHOST })).status, 421);
  // pairing only on the tailnet listener
  assert.equal((await hreq('POST', '/api/pair', { remote: false, headers: { 'x-conn-token': S.token }, body: {} })).status, 404);
});

test('pairing: one-time secret, single-use code, expiry, nothing secret in the log', async () => {
  assert.equal((await laptop('device.list')).body.tailnet.url, `https://${TSHOST}/`);
  const p = (await laptop('device.pair')).body;
  assert.match(p.url, new RegExp(`^https://${TSHOST.replace(/\./g, '\\.')}/pair#p=[A-Za-z0-9_-]{43}$`));
  assert.match(p.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.match(p.svg, /^<svg[\s\S]*<path d="M/);
  const secret = p.url.split('#p=')[1];
  // the pairing must come from the room page
  assert.equal((await exchange({ secret }, { origin: 'https://evil.example' })).status, 403);
  const ok = await exchange({ secret });
  assert.equal(ok.status, 200);
  const cookie = ok.headers['set-cookie'][0];
  assert.match(cookie, /^__Host-fermi-[0-9a-f]{12}=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
  assert.equal(ok.body.device.name, 'iPhone');
  // replay: the secret worked once
  assert.equal((await exchange({ secret })).status, 401);
  // the code works once too, and a new pairing cancels the last
  const a = (await laptop('device.pair')).body; const b = (await laptop('device.pair')).body;
  assert.equal((await exchange({ code: a.code })).status, 401);
  assert.equal((await exchange({ code: b.code.toLowerCase().replace('-', ' ') })).status, 200);
  assert.equal((await exchange({ code: b.code })).status, 401);
  // expiry: 5 minutes
  const c = (await laptop('device.pair')).body;
  CLOCK.offset += 5 * 60e3 + 1000;
  assert.equal((await exchange({ code: c.code })).status, 410);
  assert.equal((await exchange({ code: c.code })).status, 401); // used up
  // the log keeps neither the secret nor the code
  const log = fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8');
  for (const x of [secret, a.code, b.code, c.code, a.url.split('#p=')[1]]) assert.ok(!log.includes(x), 'pairing secrets never reach events.jsonl');
  assert.match(log, /"tag":"DEVICE"/);
  // stored hashed, mode 0600, outside the session folder
  const file = path.join(HOME, 'devices', `${S.ctx.devices.key}.json`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(cookie.split('=')[1].split(';')[0]));
  CLOCK.offset += 10 * 60e3; // let the failures above age out for the next tests
});

test('pairing: ten failures in ten minutes lock it for everyone', async () => {
  const p = (await laptop('device.pair')).body;
  for (let i = 0; i < 10; i++) assert.equal((await exchange({ code: 'AAAA-AAAA' })).status, 401);
  assert.equal((await exchange({ code: p.code })).status, 429);
  CLOCK.offset += 10 * 60e3 + 1000;
  const q = (await laptop('device.pair')).body;
  assert.equal((await exchange({ code: q.code })).status, 200);
});

test('device: acts as the app with its Origin; cannot manage devices or widen what jobs reach', async () => {
  const { cookie, device } = await pairPhone();
  assert.equal((await hreq('GET', '/api/status', { headers: { cookie } })).status, 200);
  const html = await hreq('GET', '/', { headers: { cookie } });
  assert.equal(html.status, 200);
  assert.ok(!html.text.includes(S.token), 'the page on the tailnet never carries the session token');
  if (html.text.includes('__CONN_LIVE__')) assert.match(html.text, /"token":null,"remote":true,"device":\{"id":"d[0-9a-f]+"/);
  assert.equal((await hreq('GET', '/pair', { headers: { cookie } })).status, 302);
  assert.equal((await phone('room.chat', { text: 'hello from the phone' }, cookie)).status, 200);
  assert.equal((await phone('room.chat', { text: 'no origin' }, cookie, { origin: undefined })).status, 403);
  assert.equal((await phone('room.chat', { text: 'wrong origin' }, cookie, { origin: 'https://evil.example' })).status, 403);
  for (const n of ['device.pair', 'device.revoke']) assert.equal((await phone(n, n === 'device.revoke' ? { id: device.id } : {}, cookie)).status, 403, n);
  assert.equal((await phone('device.list', {}, cookie)).body.current, device.id);
  assert.equal((await phone('settings.set', { patch: { brain: { allowed_tools: ['Read', 'Bash'] } } }, cookie)).status, 403);
  assert.equal((await phone('settings.set', { patch: { search_roots: ['/'] } }, cookie)).status, 403);
  assert.equal((await phone('settings.set', { patch: { brain: { model: 'sonnet' } } }, cookie)).status, 200);
  // v1.3 integration: a phone cannot widen the engines (adding Gemini allows antigravity) nor mint a remote agent's token
  assert.equal((await phone('agent.add', { preset: 'gemini' }, cookie)).status, 403);
  assert.equal((await phone('agents.mint', { name: 'Pocket', runtime: 'codex' }, cookie)).status, 403);
  // the loopback listener ignores device cookies
  assert.equal((await hreq('POST', '/api/do/room.chat', { remote: false, headers: { cookie, origin: LOCAL_ORIGIN() }, body: { args: { text: 'x' } } })).status, 401);
  // another room's cookie name is not this room's
  assert.equal((await hreq('GET', '/api/status', { headers: { cookie: cookie.replace(/__Host-fermi-[0-9a-f]+/, '__Host-fermi-000000000000') } })).status, 401);
});

test('device: revoke stops the cookie at once, closes its streams and drops its control', async () => {
  const { cookie, device } = await pairPhone();
  const sse = stream('/api/stream?tab=tab-phone', { headers: { cookie } });
  await until(() => sse.frames.some((f) => f.type === 'snapshot'));
  const take = await phone('room.take_control', { tab: 'tab-phone' }, cookie);
  assert.equal(take.status, 200);
  assert.equal(S.ctx.control.lease.device, device.id);
  const r = await laptop('device.revoke', { id: device.id });
  assert.equal(r.status, 200);
  assert.ok(['end', 'close'].includes(await sse.closed));
  assert.equal(S.ctx.control.lease, null);
  assert.equal((await hreq('GET', '/api/status', { headers: { cookie } })).status, 401);
  assert.equal((await laptop('device.revoke', { id: device.id })).status, 404);
  assert.ok(!(await laptop('device.list')).body.devices.some((d) => d.id === device.id));
});

test('device: page loads, boot and stream renew the cookie, so an active phone stays paired past 30 days', async () => {
  const { cookie, device } = await pairPhone();
  for (const p of ['/', '/api/config']) {
    const r = await hreq('GET', p, { headers: { cookie } });
    assert.equal(r.status, 200, p);
    const set = String(r.headers['set-cookie']?.[0] || '');
    assert.ok(set.startsWith(`${cookie};`) && /Max-Age=2592000/.test(set) && /HttpOnly/.test(set) && /Secure/.test(set), `${p}: ${set}`);
  }
  // other calls and unpaired requests never get a cookie
  assert.equal((await hreq('GET', '/api/status', { headers: { cookie } })).headers['set-cookie'], undefined);
  assert.equal((await hreq('GET', '/api/config', { headers: { cookie: 'x=1' } })).headers['set-cookie'], undefined);
  await laptop('device.revoke', { id: device.id });
});

test('control: the phone takes the room from the laptop and gives it back (the laptop is offered it)', async () => {
  const { cookie } = await pairPhone();
  const lap = stream('/api/stream?tab=tab-laptop', { remote: false });
  const ph = stream('/api/stream?tab=tab-phone2', { headers: { cookie } });
  await until(() => lap.frames.some((f) => f.type === 'snapshot') && ph.frames.some((f) => f.type === 'snapshot'));
  assert.equal((await laptop('room.take_control', { tab: 'tab-laptop' })).status, 200);
  const t = await phone('room.take_control', { tab: 'tab-phone2' }, cookie);
  assert.equal(t.status, 200);
  await until(() => lap.frames.some((f) => f.type === 'control' && f.tab === 'tab-phone2'));
  // the laptop, now watching, cannot give the phone's room away; the phone can
  assert.equal((await laptop('room.release_control')).status, 409);
  const rel = await phone('room.release_control', {}, cookie, { 'x-conn-lease': t.body.lease });
  assert.equal(rel.status, 200);
  assert.equal(rel.body.offer, 'tab-laptop');
  await until(() => lap.frames.some((f) => f.type === 'control' && f.tab === null && f.offer === 'tab-laptop'));
  assert.equal(S.ctx.control.lease, null);
  lap.close(); ph.close();
});

test('qr: versions grow with the text, finder patterns sit in three corners, too long refuses', async () => {
  const { qrMatrix, qrSvg, qrText } = await import('../server/qr.mjs');
  assert.equal(qrMatrix('hi').length, 21);
  const link = `https://${TSHOST}/pair#p=${'A'.repeat(43)}`;
  const m = qrMatrix(link);
  assert.equal((m.length - 17) % 4, 0);
  const finder = (x, y) => [0, 6].every((d) => m[y][x + d] && m[y + d][x]) && m[y + 3][x + 3] && !m[y + 1][x + 1];
  assert.ok(finder(0, 0) && finder(m.length - 7, 0) && finder(0, m.length - 7));
  assert.equal(qrMatrix('x'.repeat(400)).length, 77);
  assert.throws(() => qrMatrix('x'.repeat(500)), /too long/);
  assert.deepEqual(qrMatrix(link), m, 'deterministic');
  assert.match(qrSvg(link), /viewBox="0 0 \d+ \d+"/);
  assert.ok(!qrText(link, { color: false }).includes('\x1b'));
});
