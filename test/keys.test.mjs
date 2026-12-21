// docs/keys.md: the key flow. No test here reaches the network or the real keychain: fetch, spawn, the keychain read and
// the terminal are all injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const K = await import('../server/keys.mjs');
const { redactSecrets, redactData } = await import('../server/keys-redact.mjs');
const { startKeysForm } = await import('../server/keys-form.mjs');
const { keysCommand } = await import('../server/keys-cli.mjs');

const OPENAI = 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789wxyz';
const GEMINI = 'AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q';
const ELEVEN = 'sk_0123456789abcdef0123456789abcdef0123456789abcdef';
const ALL = [OPENAI, GEMINI, ELEVEN];
const noKey = (s, what = 'output') => { for (const k of ALL) assert.ok(!String(s).includes(k), `${what} holds a key: ${String(s).slice(0, 200)}`); };

// a fake fetch: answers by URL, records every call
function fakeFetch(byHost = {}) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const host = new URL(url).host;
    const a = byHost[host] || { status: 200, body: '{}' };
    if (a.throw) throw Object.assign(new Error('boom'), { name: a.throw });
    return new Response(a.body ?? '', { status: a.status });
  };
  f.calls = calls;
  return f;
}
// a fake `security -i`: records argv and stdin, "stores" into a map the fake read sees
function fakeKeychain(initial = {}) {
  const items = new Map(Object.entries(initial));
  const spawned = [];
  const spawnImpl = (cmd, args) => {
    const p = new EventEmitter();
    const rec = { cmd, args, stdin: '' };
    spawned.push(rec);
    p.kill = () => {};
    p.stdin = new EventEmitter();
    p.stdin.end = (data) => {
      rec.stdin += data || '';
      const m = rec.stdin.match(/-s (\S+) -a (\S+) .*-w "([^"]+)"/);
      if (m) items.set(`${m[1]}|${m[2]}`, m[3]);
      setImmediate(() => p.emit('close', 0));
    };
    return p;
  };
  const read = (svc, acct) => items.get(`${svc}|${acct || ''}`) ?? (acct ? null : [...items].find(([k]) => k.startsWith(`${svc}|`))?.[1] ?? null);
  return { items, spawned, spawnImpl, read };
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

test('redaction: provider key shapes and secret headers become [redacted]; ordinary text is left alone', () => {
  const s = redactSecrets(`openai ${OPENAI} gemini ${GEMINI} eleven ${ELEVEN} Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789 xi-api-key: 0123456789abcdef0123456789abcdef x-goog-api-key=zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz OPENAI_API_KEY=whatever-1234567890abcdefghij xi-0123456789abcdefABCDEF`);
  noKey(s, 'redacted text');
  assert.ok(!/abcdefghijklmnopqrstuvwxyz0123456789|0123456789abcdef0123456789abcdef|zzzzzzzzzzzzzzzzzzzz|whatever-1234567890|xi-0123456789abcdefABCDEF/.test(s), s);
  assert.match(s, /Authorization: Bearer \[redacted\]/);
  for (const keep of ['task-abcdefghijklmnopqrstuvwxyz', 'desk_0123456789abcdef0123', '"input_tokens":1234567', 'the skeptic said sk- is a prefix'])
    assert.equal(redactSecrets(keep), keep);
  const clean = { a: 1, b: ['x'] };
  assert.equal(redactData(clean), clean, 'nothing to redact: the same object');
  const d = redactData({ headers: { 'xi-api-key': 'abcdef0123456789abcdef0123456789' }, err: `bad key ${OPENAI}`, n: 3 });
  noKey(JSON.stringify(d)); assert.equal(d.n, 3); assert.equal(d.headers['xi-api-key'], '[redacted]');
});

test('redaction: the bus never writes a key to events.jsonl, feed.log or a stream', async () => {
  const { createBus } = await import('../server/bus.mjs');
  const lines = [];
  const bus = createBus({ store: { events: { append: async (ev, feed) => { lines.push(JSON.stringify(ev), feed); } } } });
  const ev = bus.emit('system', 'ERROR', `OpenAI said: Incorrect API key provided: ${OPENAI}`, { data: { request: { headers: { Authorization: `Bearer ${OPENAI}`, 'x-goog-api-key': GEMINI } } } });
  noKey(JSON.stringify(ev), 'event'); for (const l of lines) noKey(l, 'log line');
  assert.match(ev.text, /\[redacted\]/);
});

test('resolution: env wins, then the conn-live item, then legacy items, else missing; never a value in the report', async () => {
  const kc = fakeKeychain({ 'conn-live|openai': OPENAI, 'gemini-api-key|': GEMINI });
  K.clearKeyCache();
  assert.deepEqual(K.resolveKey('openai', { env: { OPENAI_API_KEY: ' sk-from-env-0000000000000000 ' }, read: kc.read, keychain: true }), { provider: 'openai', value: 'sk-from-env-0000000000000000', source: 'env', name: 'OPENAI_API_KEY' });
  K.clearKeyCache();
  assert.equal(K.resolveKey('openai', { env: {}, read: kc.read, keychain: true }).source, 'keychain');
  K.clearKeyCache();
  const g = K.resolveKey('gemini', { env: {}, read: kc.read, keychain: true });
  assert.equal(g.source, 'legacy'); assert.equal(g.name, 'gemini-api-key'); assert.equal(g.value, GEMINI);
  K.clearKeyCache();
  assert.equal(K.resolveKey('gemini', { env: { GOOGLE_API_KEY: 'from-google-env-000000' }, read: kc.read, keychain: true }).name, 'GOOGLE_API_KEY');
  K.clearKeyCache();
  assert.equal(K.resolveKey('elevenlabs', { env: {}, read: kc.read, keychain: true }).source, 'missing');
  K.clearKeyCache();
  assert.equal(K.resolveKey('openai', { env: { CONN_LIVE_NO_KEYCHAIN: '1' }, read: () => { throw new Error('must not read'); } }).source, 'missing');

  // doctor's source reporting: source, last 4, the env warning; with --check the live status
  K.clearKeyCache();
  const f = fakeFetch({ 'api.openai.com': { status: 200 }, 'generativelanguage.googleapis.com': { status: 403, body: 'PERMISSION_DENIED' } });
  const rep = await K.keyReport({ check: true, env: { ELEVENLABS_API_KEY: ELEVEN }, read: kc.read, keychain: true, fetchImpl: f });
  assert.deepEqual(rep.map((r) => [r.provider, r.source, r.last4, r.status]), [['openai', 'keychain', '...wxyz', 'valid'], ['gemini', 'legacy', `...${GEMINI.slice(-4)}`, 'no permission'], ['elevenlabs', 'env', `...${ELEVEN.slice(-4)}`, 'valid']]);
  const lines = [...rep.map(K.reportLine), ...K.envWarnings(rep)];
  noKey(lines.join('\n'), 'report');
  assert.match(lines[0], /keychain conn-live\s+\.\.\.wxyz\s+valid/);
  assert.match(lines[1], /legacy item "gemini-api-key"/);
  assert.match(lines[2], /env ELEVENLABS_API_KEY/);
  assert.match(lines[3], /ELEVENLABS_API_KEY is exported .*agent shell/);
  K.clearKeyCache();
});

test('storing: `security -i` on stdin; the key is never in argv; -U, service conn-live, account = provider, the label; confirmed by reading back', async () => {
  const kc = fakeKeychain();
  const r = await K.writeKeychain('openai', OPENAI, { spawnImpl: kc.spawnImpl, read: kc.read });
  assert.deepEqual(r, { service: 'conn-live', account: 'openai', label: 'Conn Live: OpenAI API key' });
  assert.equal(kc.spawned.length, 1);
  const s = kc.spawned[0];
  assert.equal(s.cmd, '/usr/bin/security'); assert.deepEqual(s.args, ['-i']);
  noKey(s.cmd + s.args.join(' '), 'argv');
  assert.equal(s.stdin, `add-generic-password -U -s conn-live -a openai -l "Conn Live: OpenAI API key" -w "${OPENAI}"\n`);
  assert.ok(!/\s-A\b/.test(s.stdin), 'never -A');
  // a keychain that does not keep it: an error that names no key
  await assert.rejects(K.writeKeychain('gemini', GEMINI, { spawnImpl: kc.spawnImpl, read: () => null }), (e) => { noKey(e.message); return /did not keep it/.test(e.message); });
  // a shape that could break out of the stdin line is refused before anything runs
  const n = kc.spawned.length;
  for (const bad of ['sk-abc" -A -w "x0000000000', 'sk-has space 00000000000', 'short']) await assert.rejects(K.writeKeychain('openai', bad, { spawnImpl: kc.spawnImpl, read: kc.read }), /not stored/);
  assert.equal(kc.spawned.length, n);
});

test('checking: one read-only GET per provider, key in a header (never the URL); 200/401/403 map to valid/invalid/no permission', async () => {
  const f = fakeFetch();
  await K.verifyKey('openai', OPENAI, { fetchImpl: f });
  await K.verifyKey('gemini', GEMINI, { fetchImpl: f });
  await K.verifyKey('elevenlabs', ELEVEN, { fetchImpl: f });
  assert.deepEqual(f.calls.map((c) => c.url), ['https://api.openai.com/v1/models', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', 'https://api.elevenlabs.io/v1/models']);
  for (const c of f.calls) noKey(c.url, 'url');
  assert.equal(f.calls[0].headers.Authorization, `Bearer ${OPENAI}`);
  assert.equal(f.calls[1].headers['x-goog-api-key'], GEMINI);
  assert.equal(f.calls[2].headers['xi-api-key'], ELEVEN);
  const cases = [
    ['openai', { status: 200 }, 'valid'], ['openai', { status: 401, body: `Incorrect API key provided: ${OPENAI}` }, 'invalid'], ['openai', { status: 403 }, 'no permission'],
    ['gemini', { status: 200 }, 'valid'], ['gemini', { status: 400, body: '{"error":{"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}' }, 'invalid'], ['gemini', { status: 403 }, 'no permission'],
    ['elevenlabs', { status: 200 }, 'valid'], ['elevenlabs', { status: 401, body: '{"detail":{"status":"invalid_api_key"}}' }, 'invalid'],
    ['elevenlabs', { status: 401, body: '{"detail":{"status":"missing_permissions","message":"missing the permission models_read"}}' }, 'no permission'],
    ['openai', { status: 429 }, 'unchecked'], ['openai', { status: 500 }, 'unchecked'], ['openai', { throw: 'TimeoutError' }, 'unchecked'],
  ];
  const host = { openai: 'api.openai.com', gemini: 'generativelanguage.googleapis.com', elevenlabs: 'api.elevenlabs.io' };
  for (const [p, a, want] of cases) {
    const v = await K.verifyKey(p, { openai: OPENAI, gemini: GEMINI, elevenlabs: ELEVEN }[p], { fetchImpl: fakeFetch({ [host[p]]: a }) });
    assert.equal(v.status, want, `${p} ${JSON.stringify(a)}`);
    noKey(JSON.stringify(v), 'verify result');
  }
});

test('the form: 127.0.0.1, a one-time token, Host and Origin checked, write-only, closes after saving', async () => {
  const kc = fakeKeychain(); const logs = []; let opened = null;
  const status = () => K.PROVIDER_IDS.map((p) => ({ provider: p, source: kc.items.has(`conn-live|${p}`) ? 'keychain' : 'missing', name: null, last4: K.last4(kc.items.get(`conn-live|${p}`)) }));
  const verify = async (p, key) => (key.includes('BAD') ? { status: 'invalid' } : { status: 'valid' });
  const form = await startKeysForm({ status, verify, save: (p, key) => K.writeKeychain(p, key, { spawnImpl: kc.spawnImpl, read: kc.read }), open: (u) => { opened = u; }, log: (r) => logs.push(JSON.stringify(r)), timeoutMs: 20000 });
  assert.equal(opened, form.url);
  assert.match(form.url, /^http:\/\/127\.0\.0\.1:\d+\/keys\?t=[A-Za-z0-9_-]{32}$/);
  const { port, token } = form;
  const own = `http://127.0.0.1:${port}`;
  const formBody = (fields) => new URLSearchParams(fields).toString();
  const post = (fields, headers = {}) => req(port, { method: 'POST', path: '/keys/save', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: own, ...headers }, body: formBody(fields) });

  // GET: the token, the Host, the Origin
  assert.equal((await req(port, { path: '/keys?t=wrong' })).status, 403);
  assert.equal((await req(port, { path: '/keys' })).status, 403);
  assert.equal((await req(port, { path: `/keys?t=${token}`, headers: { Host: `evil.example:${port}` } })).status, 403, 'DNS rebinding');
  assert.equal((await req(port, { path: `/keys?t=${token}`, headers: { Origin: 'http://evil.example' } })).status, 403);
  assert.equal((await req(port, { path: `/keys?t=${token}`, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  const g = await req(port, { path: `/keys?t=${token}` });
  assert.equal(g.status, 200);
  assert.equal((g.body.match(/type="password"/g) || []).length, 3);
  assert.match(g.headers['content-security-policy'], /default-src 'none'/); assert.equal(g.headers['cache-control'], 'no-store');
  assert.equal((await req(port, { path: `/keys?t=${token}`, headers: { Host: `localhost:${port}` } })).status, 200);

  // POST: its own Origin, the token, the encoding
  assert.equal((await post({ t: token, openai: OPENAI }, { Origin: '' })).status, 403, 'no Origin');
  assert.equal((await post({ t: token, openai: OPENAI }, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await post({ t: token, openai: OPENAI }, { Host: `evil.example:${port}` })).status, 403);
  assert.equal((await post({ t: 'wrong', openai: OPENAI })).status, 403);
  assert.equal((await post({ t: token, openai: OPENAI }, { 'Content-Type': 'application/json' })).status, 415);
  assert.equal(kc.spawned.length, 0, 'nothing refused was stored');

  // an invalid key is not stored and the form comes back; nothing echoes a key
  const bad = await post({ t: token, gemini: 'AIzaBADBADBADBADBADBADBADBADBADBADBAD00' });
  assert.equal(bad.status, 200); assert.match(bad.body, /not saved/); assert.ok(!bad.body.includes('AIzaBADBADBAD'));
  assert.equal(kc.spawned.length, 0);
  // the good ones: stored, answered with status and last 4 only, then the server closes
  const ok = await post({ t: token, openai: OPENAI, elevenlabs: ELEVEN, gemini: '' });
  assert.equal(ok.status, 200); noKey(ok.body, 'response'); assert.match(ok.body, /Keys saved/); assert.ok(ok.body.includes('...wxyz'));
  assert.equal(kc.items.get('conn-live|openai'), OPENAI); assert.equal(kc.items.get('conn-live|elevenlabs'), ELEVEN);
  for (const s of kc.spawned) noKey(s.args.join(' '), 'argv');
  const res = await form.done;
  assert.equal(res.reason, 'saved'); noKey(JSON.stringify(res), 'result'); for (const l of logs) noKey(l, 'log');
  await new Promise((r) => setTimeout(r, 400));
  await assert.rejects(req(port, { path: `/keys?t=${token}` }), 'the form is gone');
  // once more after the keys are in: the page shows where they are and their last 4, never them
  const f2 = await startKeysForm({ status, verify, save: async () => {}, timeoutMs: 300 });
  const page = await req(f2.port, { path: `/keys?t=${f2.token}` });
  noKey(page.body, 'page'); assert.ok(page.body.includes('...wxyz'));
  assert.equal((await f2.done).reason, 'timeout');
});

test('keys (the CLI form path): prints the link and status, never a key; the agent note is there', async () => {
  const kc = fakeKeychain(); const out = [];
  const code = keysCommand([], {}, {
    platform: 'darwin', env: {}, read: kc.read, spawnImpl: kc.spawnImpl, fetchImpl: fakeFetch(), timeoutMs: 20000,
    out: (s) => out.push(s), err: (s) => out.push(s),
    open: (url) => {
      const u = new URL(url);
      setImmediate(() => req(Number(u.port), { method: 'POST', path: '/keys/save', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: u.origin }, body: new URLSearchParams({ t: u.searchParams.get('t'), openai: OPENAI }).toString() }));
    },
  });
  assert.equal(await code, 0);
  const text = out.join('\n');
  noKey(text);
  assert.match(text, /one-time key form is open in your browser: http:\/\/127\.0\.0\.1:\d+\/keys\?t=/);
  assert.match(text, /never ask the user to paste an API key into the chat/);
  assert.match(text, /openai\s+saved\s+\.\.\.wxyz\s+valid/);
});

test('keys set: hidden input from the terminal, never argv; no terminal -> guidance; a key in argv is refused', async () => {
  // readHidden: raw mode on, nothing echoed, arrows and backspace handled, raw mode off again
  const input = new EventEmitter(); const modes = []; input.setRawMode = (m) => modes.push(m); input.resume = () => {}; input.pause = () => {};
  let shown = ''; const output = { write: (s) => { shown += s; } };
  const p = K.readHidden('key: ', { input, output });
  input.emit('data', `${OPENAI.slice(0, 10)}\u001b[A`); input.emit('data', 'X\u007f'); input.emit('data', `${OPENAI.slice(10)}\r`);
  assert.equal(await p, OPENAI);
  assert.deepEqual(modes, [true, false]); noKey(shown, 'terminal echo'); assert.equal(shown, 'key: \n');
  const c = new EventEmitter(); c.setRawMode = () => {}; c.resume = () => {};
  const pc = K.readHidden('key: ', { input: c, output }); c.emit('data', 'abc\u0003');
  await assert.rejects(pc, /cancelled/);

  // the command, with a fake terminal
  const kc = fakeKeychain(); const out = [];
  const fakeTty = () => { const i = new EventEmitter(); i.setRawMode = () => {}; i.resume = () => {}; setImmediate(() => i.emit('data', `${GEMINI}\r`)); return { input: i, output: { write: (s) => out.push(s) }, close: () => {} }; };
  const deps = { platform: 'darwin', env: {}, read: kc.read, spawnImpl: kc.spawnImpl, fetchImpl: fakeFetch(), openTty: fakeTty, out: (s) => out.push(s), err: (s) => out.push(s) };
  assert.equal(await keysCommand(['set', 'gemini'], {}, deps), 0);
  assert.equal(kc.items.get('conn-live|gemini'), GEMINI);
  assert.deepEqual(kc.spawned.map((s) => s.args), [['-i']]);
  noKey(out.join('\n')); assert.match(out.join('\n'), /gemini\s+saved to the keychain \(conn-live\), \.\.\.\w{4}, valid/);
  // invalid: not stored
  out.length = 0;
  const bad = { ...deps, fetchImpl: fakeFetch({ 'api.openai.com': { status: 401 } }), openTty: () => { const t = fakeTty(); t.input.removeAllListeners(); setImmediate(() => t.input.emit('data', `${OPENAI}\r`)); return t; } };
  assert.equal(await keysCommand(['set', 'openai'], {}, bad), 1);
  assert.equal(kc.items.has('conn-live|openai'), false); noKey(out.join('\n'));
  // no terminal (an agent's shell)
  out.length = 0;
  assert.equal(await keysCommand(['set', 'openai'], {}, { ...deps, openTty: () => { throw new Error('ENXIO'); } }), 1);
  assert.match(out.join('\n'), /Open your own Terminal window, not this chat/);
  // a key on the command line: refused, not stored, not printed back
  out.length = 0; const before = kc.spawned.length;
  assert.equal(await keysCommand(['set', 'openai', OPENAI], {}, deps), 2);
  assert.equal(await keysCommand(['set', 'openai'], { key: OPENAI }, deps), 2);
  assert.equal(await keysCommand([OPENAI], {}, deps), 2);
  assert.equal(kc.spawned.length, before); noKey(out.join('\n')); assert.match(out.join('\n'), /rotate it/);
});

test('doctor/keys status: the real CLI reports the source and last 4 of an env key, warns, and prints no key', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'bin', 'conn-live.mjs'), 'keys', 'status'], { env: { PATH: process.env.PATH, HOME: os.tmpdir(), CONN_LIVE_NO_KEYCHAIN: '1', OPENAI_API_KEY: OPENAI }, encoding: 'utf8' });
  noKey(out);
  assert.match(out, /openai\s+env OPENAI_API_KEY \(exported in this shell\)\s+\.\.\.wxyz/);
  assert.match(out, /gemini\s+missing/);
  assert.match(out, /warning {2}OPENAI_API_KEY is exported/);
  assert.match(out, /run `conn-live keys`/);
});

test('harness guardrails: detected from the settings files, printed as a snippet, never applied', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keys-home-'));
  try {
    let h = K.harnessStatus({ home });
    assert.deepEqual(h, { claude_missing: null, codex_strips_keys: null });
    const advice = K.harnessAdvice(h).join('\n');
    for (const r of K.CLAUDE_DENY) assert.ok(advice.includes(r), r);
    assert.match(advice, /\[shell_environment_policy\]\n\s+ignore_default_excludes = false/);
    assert.match(advice, /never edits these files/);
    fs.mkdirSync(path.join(home, '.claude')); fs.mkdirSync(path.join(home, '.codex'));
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { SECRET_THING: 'not read' }, permissions: { deny: [...K.CLAUDE_DENY, 'Bash(rm -rf*)'] } }));
    fs.writeFileSync(path.join(home, '.codex', 'config.toml'), '[shell_environment_policy]\nignore_default_excludes = false\n');
    h = K.harnessStatus({ home });
    assert.deepEqual(h, { claude_missing: [], codex_strips_keys: true });
    assert.equal(K.harnessAdvice(h).length, 1, 'all present: one status line, no snippet');
    assert.equal(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8').includes('Bash(rm -rf*)'), true, 'untouched');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('every provider env name is stripped from background jobs', async () => {
  const { jobEnv } = await import('../server/runtimes.mjs');
  const saved = { ...process.env };
  try {
    for (const p of Object.values(K.PROVIDERS)) for (const n of p.env) process.env[n] = 'x';
    const env = jobEnv();
    for (const p of Object.values(K.PROVIDERS)) for (const n of p.env) assert.equal(env[n], undefined, n);
  } finally { process.env = saved; }
});
