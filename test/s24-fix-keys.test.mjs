// S24 review-fix round (keys): findings 1-7 and 22 of the S24 review. (1) the form's own post refused under
// no-referrer, (2) chat bypassing redaction, (3) quoted and short named credentials surviving redaction, (4) one token,
// two concurrent saves, (5) an expired form still writing, (6) a key sent to the wrong provider, (7) a failed keychain
// delete reported as success, (22) only the first exported alias warned about. No test reaches the network or the real
// keychain.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s24keys-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const K = await import('../server/keys.mjs');
const { redactSecrets, redactData, looksSecret, KEY_REMOVED_NOTE } = await import('../server/keys-redact.mjs');
const { startKeysForm, REFERRER_POLICY } = await import('../server/keys-form.mjs');
const { keysCommand } = await import('../server/keys-cli.mjs');
const { createBus } = await import('../server/bus.mjs');

const OPENAI = 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789wxyz';
const GEMINI = 'AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q';
const ELEVEN = 'sk_0123456789abcdef0123456789abcdef0123456789abcdef';
const ELEVEN_HEX = '0123456789abcdef0123456789abcdef';
const ANTHROPIC = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const ALL = [OPENAI, GEMINI, ELEVEN];
const noKey = (s, what = 'output') => { for (const k of ALL) assert.ok(!String(s).includes(k), `${what} holds a key: ${String(s).slice(0, 300)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(10); } }

function fakeFetch() {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, headers: init.headers }); return new Response('{}', { status: 200 }); };
  f.calls = calls;
  return f;
}
function req(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: d }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}
const statusOf = () => K.PROVIDER_IDS.map((p) => ({ provider: p, source: 'missing', name: null, last4: '' }));
const postOf = (port) => (fields, headers = {}) => req(port, { method: 'POST', path: '/keys/save', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: `http://127.0.0.1:${port}`, ...headers }, body: new URLSearchParams(fields).toString() });
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };

// ---------- (1) the browser's own form post ----------
test('S24 fix (1): the form is strict-origin, never no-referrer; a native form post (its Origin, Referer and Sec-Fetch-*) saves; Origin null is refused', async () => {
  assert.equal(REFERRER_POLICY, 'strict-origin');
  const saved = [];
  const form = await startKeysForm({ status: statusOf, verify: async () => ({ status: 'valid' }), save: async (p, k) => { saved.push([p, k]); }, timeoutMs: 20000 });
  const { port, token } = form; const own = `http://127.0.0.1:${port}`;
  const g = await req(port, { path: `/keys?t=${token}`, headers: { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } });
  assert.equal(g.status, 200);
  assert.equal(g.headers['referrer-policy'], 'strict-origin');
  assert.match(g.body, /<meta name="referrer" content="strict-origin">/);
  assert.doesNotMatch(g.body + JSON.stringify(g.headers), /no-referrer"|'no-referrer'|"referrer-policy":"no-referrer"/);
  const post = postOf(port);
  // what a browser sends for a form on this page under no-referrer: Origin: null. Still refused (strict Origin check)
  assert.equal((await post({ t: token, openai: OPENAI }, { Origin: 'null', 'Sec-Fetch-Site': 'same-origin' })).status, 403);
  assert.equal(saved.length, 0);
  // the shape of a native submission under strict-origin: its own Origin, an origin-only Referer, Sec-Fetch-* of a
  // same-origin navigation, the urlencoded body with the hidden token
  const native = await post({ t: token, openai: OPENAI, gemini: '', elevenlabs: '' }, {
    Origin: own, Referer: `${own}/`, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-User': '?1',
    'Upgrade-Insecure-Requests': '1', 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html',
  });
  assert.equal(native.status, 200, native.body);
  assert.match(native.body, /Keys saved/);
  assert.deepEqual(saved, [['openai', OPENAI]]);
  assert.equal((await form.done).reason, 'saved');
});

// ---------- (3) redaction ----------
test('S24 fix (3): quoted and short named credentials are redacted inside event data; ordinary words are not', () => {
  const SECRET32 = 'Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0Lm';
  // the review's case: a string holding APP_TOKEN="<32 characters>" inside event.data (escaped quotes once serialized)
  const d = redactData({ log: `config: APP_TOKEN="${SECRET32}"`, nested: [{ line: `export STRIPE_SECRET='${SECRET32}'` }], n: 3 });
  assert.equal(d.log, 'config: APP_TOKEN="[redacted]"'); assert.equal(d.nested[0].line, "export STRIPE_SECRET='[redacted]'"); assert.equal(d.n, 3);
  // a serialized JSON string inside a string: its own escaped quotes
  const j = redactData({ body: JSON.stringify({ APP_TOKEN: SECRET32 }) });
  assert.ok(!JSON.stringify(j).includes(SECRET32), JSON.stringify(j));
  // every written form, from 16 characters (the shortest key the key form accepts)
  for (const [s, want] of [
    ['API_KEY=abc123def456ghi7', 'API_KEY=[redacted]'], // 16
    ['MY_TOKEN: a1b2c3d4e5f6g7h8i9', 'MY_TOKEN: [redacted]'],
    ['"x-api-key": "9f8e7d6c5b4a39281706"', '"x-api-key": "[redacted]"'],
    ['client_secret = "Q1w2E3r4T5y6U7i8"', 'client_secret = "[redacted]"'],
    ["password='hunter2hunter2xx'", "password='[redacted]'"],
    ['Authorization: Bearer abcd1234efgh5678', 'Authorization: Bearer [redacted]'],
  ]) assert.equal(redactSecrets(s), want, s);
  // a field named like a credential is replaced whole, its scheme kept
  const f = redactData({ headers: { Authorization: 'Bearer a1b2c3d4e5f6', apiKey: 'k1k2k3k4k5k6' }, GEMINI_API_KEY: 'zz11zz22zz33', secret: true, input_tokens: 1234567 });
  assert.deepEqual(f, { headers: { Authorization: 'Bearer [redacted]', apiKey: '[redacted]' }, GEMINI_API_KEY: '[redacted]', secret: true, input_tokens: 1234567 });
  // ordinary words after a credential's name stay; so do counts and words that merely contain "token" or "sk"
  for (const keep of ['api_key: your-api-key-goes-here', 'Authorization: required-for-every-request', 'MAX_TOKEN=unlimited_by_default_here',
    'the secret: everyone-loves-a-good-cake', '"input_tokens":1234567', 'max_tokens=4096', 'task-abcdefghijklmnopqrstuvwxyz', 'API_KEY=short123',
    'set OPENAI_API_KEY in your profile', 'secret = not-a-real-value-at-all'])
    assert.equal(redactSecrets(keep), keep, keep);
  assert.equal(looksSecret('your-api-key-goes-here'), false); assert.equal(looksSecret('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'), true); assert.equal(looksSecret('abc123def456ghi7'), true);
  const clean = { a: 1, b: ['x', { c: 'the task-123 is done' }] };
  assert.equal(redactData(clean), clean, 'nothing to redact: the same object');
  const cyc = { a: OPENAI }; cyc.self = cyc;
  assert.equal(redactData(cyc).a, '[redacted]', 'a cycle does not hang');
});

test('S24 fix (2, 3): the bus redacts pushes, snapshots and the replay of events written before redaction', () => {
  const old = [{ seq: 1, ts: new Date().toISOString(), src: 'human', tag: 'CHAT', text: `Nic: here is my key ${OPENAI}`, data: { msg: { id: 'c1', who: 'human', text: `APP_TOKEN="${OPENAI}"` } } }];
  const bus = createBus({ store: { events: { append: async () => {} } }, prior: old });
  const frames = [];
  const res = Object.assign(new EventEmitter(), { writeHead() {}, write: (s) => { frames.push(s); return true; } });
  bus.addClient(new EventEmitter(), res, 0, () => ({ chat: [{ id: 'c1', text: `pasted ${GEMINI}` }] }));
  bus.push('chat', { msg: { id: 'c2', text: `again ${ELEVEN}` } });
  bus.push('inject', { item: { content: [{ type: 'input_text', text: `[CHAT from Nic] ${OPENAI}` }] } });
  const all = frames.join('');
  noKey(all, 'stream'); assert.match(all, /\[redacted\]/);
  assert.equal(frames.filter((f) => f.includes('"type":"event"')).length, 1, 'the replay carried the old event');
  res.emit('close');
});

// ---------- (2) the room's chat ----------
let S;
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code' },
  { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', attached: true },
];
before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'Purpose: the S24 key fixes.');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S24 keys', room: { ack: false }, runtimes_allowed: ['claude-code'], meeting: { agenda_follow: false }, participants: PEOPLE }));
  const { startServer } = await import('../server/index.mjs');
  for (let i = 0; i < 12 && !S; i++) { try { S = await startServer({ dir: DIR, port: 5410 + i, quiet: true, tailnet: false }); S.port = 5410 + i; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  await S.ctx.markStarted();
  const { doAction } = await import('../server/actions.mjs');
  S.act = (name, args = {}, call = {}) => doAction(S.ctx, name, args, call);
  await S.act('director.ping', { watch: true }, { channel: 'cli', by: 'alpha' });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('S24 fix (2): a key pasted into the chat is never stored, streamed, routed or injected; the chat says to rotate it', async () => {
  const frames = [];
  const client = { write: (s) => { frames.push(s); return true; }, end() {} };
  S.ctx.bus.clients.add(client);
  try {
    const out = await S.act('room.chat', { text: `Alpha, please check this key works: ${OPENAI} and OPENAI_API_KEY="${GEMINI}"` }, { channel: 'app', by: 'human' });
    assert.equal(out.redacted, true);
    // the routed task carries the redacted words
    const task = await until(() => S.ctx.tasks.list({}).find((t) => t.to === 'alpha'));
    noKey(JSON.stringify(task), 'task'); assert.match(task.ask, /\[redacted\]/);
    // the chat list (what a snapshot carries), the notice after the message
    const chat = S.ctx.chatList();
    noKey(JSON.stringify(chat), 'chat list');
    const mine = chat.find((m) => m.id === out.id); assert.match(mine.text, /check this key works: \[redacted\]/);
    const notice = chat.find((m) => m.id === out.notice);
    assert.equal(notice.who, 'system'); assert.equal(notice.text, KEY_REMOVED_NOTE); assert.match(notice.text, /rotate it/);
    // a private message too, its notice in the same thread
    const priv = await S.act('room.chat', { text: `my key is ${ELEVEN}`, to: ['alpha'] }, { channel: 'app', by: 'human' });
    assert.equal(priv.redacted, true);
    const pn = S.ctx.chatList().find((m) => m.id === priv.notice); assert.equal(pn.private, true); assert.equal(pn.thread, priv.thread);
    await sleep(300);
    noKey(frames.join(''), 'live stream (chat, inject, events)');
    assert.ok(frames.some((f) => f.includes('"type":"inject"') && f.includes('[CHAT from Nic]')), 'the voice heard the redacted line');
    // what was written to disk: chat.md, events.jsonl, feed.log, the record
    await S.ctx.record.flush();
    await sleep(200);
    for (const f of fs.readdirSync(DIR, { recursive: true })) {
      const p = path.join(DIR, String(f));
      if (fs.statSync(p).isFile()) noKey(fs.readFileSync(p, 'utf8'), `session file ${f}`);
    }
    assert.match(fs.readFileSync(path.join(DIR, 'chat.md'), 'utf8'), /\[redacted\]/);
    // a reconnect: the snapshot and the replay
    const ac = new AbortController();
    const r = await fetch(`http://127.0.0.1:${S.port}/api/stream?since=0`, { headers: { 'x-conn-token': S.token, Origin: `http://127.0.0.1:${S.port}` }, signal: ac.signal });
    const reader = r.body.getReader(); let body = ''; const t0 = Date.now();
    while (Date.now() - t0 < 1500 && !body.includes('"type":"snapshot"')) { const { value, done } = await reader.read(); if (done) break; body += Buffer.from(value).toString(); }
    await sleep(100); ac.abort();
    assert.match(body, /"type":"snapshot"/); noKey(body, 'snapshot and replay');
  } finally { S.ctx.bus.clients.delete(client); }
});

// ---------- (4) one token, one save at a time ----------
test('S24 fix (4): the token is reserved before the check: an overlapping save is refused; a refused key releases it, a full save spends it', async () => {
  const gate = deferred(); const saves = []; let checks = 0;
  const verify = async (p, key) => { checks += 1; if (key.includes('BAD')) return { status: 'invalid' }; await gate.p; return { status: 'valid' }; };
  const form = await startKeysForm({ status: statusOf, verify, save: async (p, k) => { saves.push([p, k]); }, timeoutMs: 20000 });
  const post = postOf(form.port);
  // a retryable failure first: the link still works afterwards
  const bad = await post({ t: form.token, gemini: 'AIzaBADBADBADBADBADBADBADBADBADBADBAD00' });
  assert.equal(bad.status, 200); assert.match(bad.body, /not saved/);
  // two at once: the second is refused while the first is being checked
  const first = post({ t: form.token, openai: OPENAI });
  await until(() => checks === 2);
  const second = await post({ t: form.token, openai: 'sk-proj-SecondSecondSecondSecond0000000000' });
  assert.equal(second.status, 409); assert.match(second.body, /already running/);
  gate.resolve();
  const r1 = await first; assert.equal(r1.status, 200); assert.match(r1.body, /Keys saved/);
  assert.deepEqual(saves, [['openai', OPENAI]], 'one write, the first');
  assert.equal(checks, 2, 'the refused one was never checked');
  // spent: a third is refused
  assert.equal((await post({ t: form.token, openai: OPENAI })).status, 403);
  assert.equal(saves.length, 1);
  await form.done;
});

// ---------- (5) expiry ----------
test('S24 fix (5): expiry aborts a pending check and blocks the write; the result is settled and immutable', async () => {
  let aborted = false; const saves = [];
  const verify = (p, key, { signal } = {}) => new Promise((resolve) => {
    signal?.addEventListener('abort', () => { aborted = true; });
    setTimeout(() => resolve({ status: 'valid' }), 400); // a check that answers late anyway
  });
  const form = await startKeysForm({ status: statusOf, verify, save: async (p, k) => { saves.push([p, k]); }, timeoutMs: 150 });
  const res = postOf(form.port)({ t: form.token, openai: OPENAI });
  const done = await form.done;
  assert.equal(aborted, true, 'the pending check was aborted');
  assert.equal(done.reason, 'timeout');
  assert.deepEqual(saves, [], 'nothing written after expiry');
  assert.deepEqual(done.results.map((r) => [r.provider, r.saved, r.status]), [['openai', false, 'expired']], 'done waited for the submission');
  assert.ok(Object.isFrozen(done) && Object.isFrozen(done.results) && Object.isFrozen(done.results[0]));
  const r = await res; assert.equal(r.status, 410); assert.match(r.body, /expired/); noKey(r.body);

  // a write already under way when it expires: it finishes, and done reports it, after it
  const slow = deferred(); const order = [];
  const f2 = await startKeysForm({ status: statusOf, verify: async () => ({ status: 'valid' }), save: async () => { order.push('write-start'); await slow.p; order.push('write-end'); }, timeoutMs: 20000 });
  const pr = postOf(f2.port)({ t: f2.token, openai: OPENAI, elevenlabs: ELEVEN });
  await until(() => order.length === 1);
  f2.close();
  let settled = false; f2.done.then(() => { settled = true; });
  await sleep(50); assert.equal(settled, false, 'done waits for the write in flight');
  slow.resolve();
  const d2 = await f2.done;
  assert.deepEqual(d2.results.map((x) => [x.provider, x.saved, x.status]), [['openai', true, 'valid'], ['elevenlabs', false, 'expired']]);
  assert.deepEqual(order, ['write-start', 'write-end'], 'the second key was never written');
  await pr;
  assert.throws(() => { d2.results.push({}); }, TypeError, 'immutable');
});

// ---------- (6) the wrong provider ----------
test('S24 fix (6): a key recognisably another provider\'s is refused locally: no request reaches any provider', async () => {
  assert.deepEqual(K.keyFormatOf(OPENAI), { id: 'openai', label: 'OpenAI' });
  assert.equal(K.keyFormatOf(GEMINI).id, 'gemini'); assert.equal(K.keyFormatOf(ELEVEN).id, 'elevenlabs'); assert.equal(K.keyFormatOf(ELEVEN_HEX).id, 'elevenlabs');
  assert.equal(K.keyFormatOf(ANTHROPIC).id, 'anthropic'); assert.equal(K.keyFormatOf('some-new-format-0000000000'), null);
  for (const [p, key] of [['gemini', OPENAI], ['elevenlabs', OPENAI], ['openai', GEMINI], ['openai', ELEVEN], ['gemini', ELEVEN_HEX], ['openai', ANTHROPIC]]) {
    const why = K.keyShapeError(p, key);
    assert.match(why, /looks like an? \w+ key, not an? \w+ one/, `${p} ${key.slice(0, 6)}`); noKey(why);
    const f = fakeFetch();
    const v = await K.verifyKey(p, key, { fetchImpl: f });
    assert.equal(v.status, 'wrong provider'); assert.equal(f.calls.length, 0, `${p}: nothing sent`);
  }
  for (const [p, key] of [['openai', OPENAI], ['gemini', GEMINI], ['elevenlabs', ELEVEN], ['elevenlabs', ELEVEN_HEX], ['openai', 'sk-from-env-0000000000000000'], ['gemini', 'some-new-format-0000000000']])
    assert.equal(K.keyShapeError(p, key), null, `${p} accepts its own`);
  // the form: refused before verify
  let checked = 0; const saved = [];
  const form = await startKeysForm({ status: statusOf, verify: async () => { checked += 1; return { status: 'valid' }; }, save: async (p, k) => { saved.push(p); }, timeoutMs: 20000 });
  const r = await postOf(form.port)({ t: form.token, gemini: OPENAI });
  assert.equal(r.status, 200); assert.match(r.body, /not saved/); assert.match(r.body, /looks like an OpenAI key/); noKey(r.body);
  assert.equal(checked, 0); assert.deepEqual(saved, []);
  form.close(); await form.done;
  // doctor / keys status, with or without --check: an env variable holding another provider's key is never sent
  for (const check of [false, true]) {
    const f = fakeFetch();
    const rep = await K.keyReport({ check, env: { GEMINI_API_KEY: OPENAI, OPENAI_API_KEY: OPENAI }, keychain: false, fetchImpl: f });
    const g = rep.find((x) => x.provider === 'gemini');
    assert.equal(g.status, 'wrong provider');
    assert.ok(!f.calls.some((c) => c.url.includes('googleapis')), 'Google never sees it');
    const warn = K.envWarnings(rep).join('\n'); assert.match(warn, /GEMINI_API_KEY holds what looks like an OpenAI key/); noKey(warn);
  }
  // writeKeychain refuses it as well
  await assert.rejects(K.writeKeychain('gemini', OPENAI, { spawnImpl: () => { throw new Error('must not run'); }, read: () => null }), /not stored: that looks like an OpenAI key/);
});

// ---------- (7) keychain deletion ----------
const secErr = (status) => Object.assign(new Error(`security exited ${status}`), { status });
test('S24 fix (7): delete tells not-found (exit 44) from failure, verifies removal; the CLI exits nonzero on failure and labels a surviving item right', async () => {
  const runOf = (del, find) => (args) => { if (args[0] === 'delete-generic-password') { if (del) throw del; return; } if (find) throw find; };
  assert.deepEqual(K.deleteKeychain('openai', { run: runOf(secErr(44)) }), { status: 'not-found' });
  const locked = K.deleteKeychain('openai', { run: runOf(secErr(51)) }); assert.equal(locked.status, 'failed'); assert.match(locked.note, /exited 51/);
  const timeout = K.deleteKeychain('openai', { run: runOf(Object.assign(new Error('t'), { code: 'ETIMEDOUT', signal: 'SIGTERM' })) }); assert.equal(timeout.status, 'failed'); assert.match(timeout.note, /did not answer/);
  assert.deepEqual(K.deleteKeychain('openai', { run: runOf(null, secErr(44)) }), { status: 'removed' });
  const still = K.deleteKeychain('openai', { run: runOf(null, null) }); assert.equal(still.status, 'failed'); assert.match(still.note, /still in the keychain/);
  assert.equal(K.deleteKeychain('openai', { run: runOf(null, secErr(36)) }).status, 'failed', 'removal not confirmed');

  const out = []; const lines = () => out.join('\n');
  const base = { platform: 'darwin', env: {}, out: (s) => out.push(s), err: (s) => out.push(s) };
  // a locked keychain: exit 1, never "no item to remove"
  assert.equal(await keysCommand(['remove', 'openai'], {}, { ...base, read: () => null, deleteRun: runOf(secErr(51)) }), 1);
  assert.match(lines(), /could not remove the conn-live keychain item/); assert.doesNotMatch(lines(), /no conn-live keychain item to remove/);
  // removed (verified), nothing else left: exit 0
  out.length = 0; K.clearKeyCache();
  assert.equal(await keysCommand(['remove', 'openai'], {}, { ...base, read: () => null, deleteRun: runOf(null, secErr(44)) }), 0);
  assert.match(lines(), /removed the conn-live keychain item/);
  // not found: exit 0, said as such
  out.length = 0; K.clearKeyCache();
  assert.equal(await keysCommand(['remove', 'openai'], {}, { ...base, read: () => null, deleteRun: runOf(secErr(44)) }), 0);
  assert.match(lines(), /no conn-live keychain item to remove/);
  // the conn-live item survives (a delete that returned 0 but the item reads back): exit 1, never called legacy
  out.length = 0; K.clearKeyCache();
  const items = { 'conn-live|openai': OPENAI };
  assert.equal(await keysCommand(['remove', 'openai'], {}, { ...base, read: (s, a) => items[`${s}|${a || ''}`] ?? null, deleteRun: runOf(null, secErr(44)) }), 1);
  assert.match(lines(), /the conn-live keychain item is still there/); assert.doesNotMatch(lines(), /legacy/);
  noKey(lines());
  // a real legacy item is still labelled legacy (and left alone)
  out.length = 0; K.clearKeyCache();
  const legacy = { 'openai-api-key|': OPENAI };
  assert.equal(await keysCommand(['remove', 'openai'], {}, { ...base, read: (s, a) => legacy[`${s}|`] ?? null, deleteRun: runOf(secErr(44)) }), 0);
  assert.match(lines(), /still found: legacy keychain item "openai-api-key"/);
  K.clearKeyCache();
});

// ---------- (22) every exported alias ----------
test('S24 fix (22): doctor, keys status and keys set warn about every exported alias, not only the one that wins', async () => {
  const rep = await K.keyReport({ env: { GEMINI_API_KEY: GEMINI, GOOGLE_API_KEY: GEMINI, ELEVENLABS_API_KEY: ELEVEN, XI_API_KEY: ELEVEN, OPENAI_API_KEY: OPENAI }, keychain: false });
  const w = K.envWarnings(rep);
  for (const n of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ELEVENLABS_API_KEY', 'XI_API_KEY']) assert.equal(w.filter((l) => l.startsWith(`warning  ${n} is exported`)).length, 1, n);
  assert.match(w.find((l) => l.startsWith('warning  GOOGLE_API_KEY')), /GEMINI_API_KEY wins over it now; it would be used once GEMINI_API_KEY is gone/);
  noKey(w.join('\n'));
  // a shadowed alias alone (the first unset) still warns, as the one in use
  assert.equal(K.envWarnings(await K.keyReport({ env: { XI_API_KEY: ELEVEN }, keychain: false })).length, 1);
  // the real CLI (doctor's key part, keys status)
  const out = execFileSync(process.execPath, [path.join(ROOT, 'bin', 'conn-live.mjs'), 'keys', 'status'], { env: { PATH: process.env.PATH, HOME: os.tmpdir(), CONN_LIVE_NO_KEYCHAIN: '1', GEMINI_API_KEY: GEMINI, GOOGLE_API_KEY: GEMINI }, encoding: 'utf8' });
  noKey(out);
  assert.match(out, /warning {2}GEMINI_API_KEY is exported/); assert.match(out, /warning {2}GOOGLE_API_KEY is exported/);
  // keys set: both exported aliases named
  const said = [];
  const fakeTty = () => { const i = new EventEmitter(); i.setRawMode = () => {}; i.resume = () => {}; setImmediate(() => i.emit('data', `${ELEVEN}\r`)); return { input: i, output: { write: () => {} }, close: () => {} }; };
  const store = new Map();
  const spawnImpl = () => { const p = new EventEmitter(); p.kill = () => {}; p.stdin = new EventEmitter(); p.stdin.end = (d) => { const m = String(d).match(/-s (\S+) -a (\S+) .*-w "([^"]+)"/); if (m) store.set(`${m[1]}|${m[2]}`, m[3]); setImmediate(() => p.emit('close', 0)); }; return p; };
  assert.equal(await keysCommand(['set', 'elevenlabs'], {}, { platform: 'darwin', env: { ELEVENLABS_API_KEY: 'x'.repeat(20), XI_API_KEY: 'y'.repeat(20) }, read: (s, a) => store.get(`${s}|${a}`) ?? null, spawnImpl, fetchImpl: fakeFetch(), openTty: fakeTty, out: (s) => said.push(s), err: (s) => said.push(s) }), 0);
  assert.match(said.join('\n'), /ELEVENLABS_API_KEY is exported/); assert.match(said.join('\n'), /XI_API_KEY is exported/);
  noKey(said.join('\n'));
});
