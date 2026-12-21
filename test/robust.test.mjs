// Integration tests for the v1.0 guarantees: transactions under concurrency, rollback on a failed write, restart and
// migration round trips, the controller lease, the voice channel, per-voice inject acks, MCP admission and shutdown
// during job creation. A real server on a port in 4590-4599, fake providers and a fake runtime.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-robust-'));
const DIR = path.join(TMP, 'session'); const CLAUDE_CFG = path.join(TMP, 'claude.json');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE_CONFIG: CLAUDE_CFG,
  CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');

let S; let PORT; let BASE;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(40); } }
async function req(method, p, { body, headers = {}, app = false } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(app ? { Origin: BASE } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const doit = (name, args = {}, { by, app = false, lease, reason } = {}) => req('POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}), ...(reason ? { reason } : {}) }, app, headers: lease ? { 'x-conn-lease': lease } : {} });
const ok = async (...a) => { const r = await doit(...a); assert.equal(r.status, 200, `${a[0]}: ${JSON.stringify(r.body)}`); return r.body; };
const human = { app: true, by: 'human' };
const statuses = (rs) => rs.map((r) => r.status).sort();

// an SSE client for a tab: collects messages until closed
function stream(tab) {
  const ctrl = new AbortController(); const msgs = []; let buf = '';
  const ready = fetch(`${BASE}/api/stream?tab=${tab}`, { signal: ctrl.signal, headers: { 'x-conn-token': S.token } }).then(async (r) => {
    const reader = r.body.getReader();
    (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; buf += new TextDecoder().decode(value); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2); const d = b.indexOf('data: '); if (d >= 0) msgs.push(JSON.parse(b.slice(d + 6))); } } } catch { /* aborted */ } })();
  });
  return { msgs, ready: ready.then(() => until(() => msgs.length)), close: () => ctrl.abort() };
}

const CONFIG = { schema: 1, title: 'Robust room', runtimes_allowed: ['claude-code', 'codex'], participants: [
  { id: 'human', kind: 'human', name: 'Ana' }, { id: 'vox', kind: 'voice', name: 'Vox', role: 'host' }, { id: 'panel', kind: 'voice', name: 'Pan' },
  { id: 'director', kind: 'agent', name: 'Dir', mode: 'director', runtime: 'claude-code' }] };

async function start() {
  for (let i = 0; i < 20; i++) {
    PORT = 4590 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); BASE = `http://127.0.0.1:${PORT}`; return; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  throw new Error('no free port in 4590-4599');
}

before(async () => {
  fs.mkdirSync(path.join(DIR, 'research'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(CONFIG));
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Opening\n2. Pricing\n');
  // a pre-v1 state.json: agenda statuses, layout and captions move to agenda.md and view.json
  fs.writeFileSync(path.join(DIR, 'state.json'), JSON.stringify({ started: '2026-01-01T00:00:00.000Z', agenda: { 2: 'live' }, layout: { orb: 'mini', stage: 'full', panel: 'hidden', stageTab: null, panelTab: 'chat' }, captions: false }));
  // a verification the previous run never finished
  fs.writeFileSync(path.join(DIR, 'research', 'r7.json'), JSON.stringify({ id: 'r7', question: 'Old question', norm: 'old question', quick: { answer: 'old', at: '2026-01-01T00:00:00.000Z' }, deep: { status: 'running' } }));
  fs.writeFileSync(CLAUDE_CFG, JSON.stringify({ mcpServers: { granola: { type: 'http', url: 'https://mcp.example/granola', headers: { Authorization: 'Bearer SECRET-TOKEN-123' } } } }));
  await start();
});
after(async () => { await S?.close(); fs.chmodSync(DIR, 0o755); fs.rmSync(TMP, { recursive: true, force: true }); });

test('migration: legacy state moves to view.json and agenda.md; stranded research fails as interrupted', async () => {
  const st = JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8'));
  assert.ok(!('agenda' in st) && !('layout' in st) && !('captions' in st));
  const view = JSON.parse(fs.readFileSync(path.join(DIR, 'view.json'), 'utf8'));
  assert.equal(view.layout.stage, 'full'); assert.equal(view.captions, false);
  assert.match(fs.readFileSync(path.join(DIR, 'agenda.md'), 'utf8'), /2\. \[now\] Pricing/);
  const r7 = JSON.parse(fs.readFileSync(path.join(DIR, 'research', 'r7.json'), 'utf8'));
  assert.equal(r7.deep.status, 'failed'); assert.match(r7.deep.error, /interrupted/);
  assert.equal((await req('GET', '/api/status')).body.room.started_at, null); // nobody has joined yet
});

test('concurrency: same-revision saves and picks, overlapping corrections and appends, identical research', async () => {
  const rev = S.ctx.view.get().rev;
  assert.deepEqual(statuses(await Promise.all([doit('view.preset', { name: 'work', expected_rev: rev }, human), doit('view.preset', { name: 'review', expected_rev: rev }, human)])), [200, 409]);
  assert.equal(S.ctx.view.get().rev, rev + 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, 'view.json'), 'utf8')).rev, rev + 1);
  const arev = S.ctx.agenda.rev();
  assert.deepEqual(statuses(await Promise.all([doit('agenda.add_item', { text: 'A', expected_rev: arev }, human), doit('agenda.add_item', { text: 'B', expected_rev: arev }, human)])), [200, 409]);
  // two saves from the same base version: exactly one wins
  await ok('artifact.write', { name: 'race.md', content: 'v1' });
  const base = S.ctx.artifacts.find('race.md').version;
  assert.deepEqual(statuses(await Promise.all(['left', 'right'].map((t) => doit('artifact.write', { name: 'race.md', content: t, base_version: base }, human)))), [200, 409]);
  assert.equal((await doit('artifact.write', { name: 'race.md', content: 'no base' }, human)).status, 428); // the app must say what it edited
  const { card } = await ok('choices.show', { title: 'Pick', options: [{ title: 'Red' }, { title: 'Blue' }] });
  assert.deepEqual(statuses(await Promise.all([doit('choices.pick', { card, option: 'a', expected_rev: 1 }, human), doit('choices.pick', { card, option: 'b', expected_rev: 1 }, human)])), [200, 409]);
  const shown = await Promise.all([1, 2, 3].map(() => ok('choices.show', { title: 'Same time', options: [{ title: 'x' }, { title: 'y' }] })));
  assert.equal(new Set(shown.map((s) => s.card)).size, 3); // ids are reserved inside one transaction
  // corrections interleaved with transcript appends: nothing lost, every correction lands
  const lease = (await ok('room.take_control', { tab: 'tab-c' }, human)).lease;
  const line = (n) => ({ type: 'conversation.item.input_audio_transcription.completed', event_id: `e_${n}`, item_id: `it_${n}`, transcript: `line ${n} tpyo` });
  await req('POST', '/api/rt', { body: { events: [line(0), line(1)] }, app: true, headers: { 'x-conn-lease': lease } });
  await Promise.all([doit('room.correct', { item_id: 'it_0', text: 'line 0 fixed' }, human), req('POST', '/api/rt', { body: { events: [line(2), line(3)] }, app: true, headers: { 'x-conn-lease': lease } }),
    doit('room.correct', { item_id: 'it_1', text: 'line 1 fixed' }, human), req('POST', '/api/rt', { body: { events: [line(4)] }, app: true, headers: { 'x-conn-lease': lease } })]);
  await S.ctx.record.flush();
  const tr = fs.readFileSync(path.join(DIR, 'transcript.md'), 'utf8');
  for (const t of ['line 0 fixed', 'line 1 fixed', 'line 2 tpyo', 'line 3 tpyo', 'line 4 tpyo']) assert.ok(tr.includes(t), `${t} in transcript`);
  assert.ok(!tr.includes('line 0 tpyo'));
  // identical research at the same moment: one record, one answer
  const before = fs.readdirSync(path.join(DIR, 'research')).filter((f) => /^r\d+\.json$/.test(f)).length;
  const rs = await Promise.all([1, 2, 3].map(() => ok('research.quick', { query: 'How tall is the CHANGEME mast?' })));
  assert.equal(new Set(rs.map((r) => r.id)).size, 1);
  assert.equal(fs.readdirSync(path.join(DIR, 'research')).filter((f) => /^r\d+\.json$/.test(f)).length, before + 1);
  await until(async () => (await doit('research.show', { id: rs[0].id })).body.deep?.status === 'done');
  const hit = await ok('research.quick', { query: 'how tall is the changeme mast' });
  assert.equal(hit.cached, true); assert.equal(hit.corrected, true); assert.match(hit.answer, /42/); // a cache hit returns the corrected answer
});

test('a failed write changes nothing: view, agenda and settings roll back', async () => {
  const rev = S.ctx.view.get().rev; const items = S.ctx.agenda.list().length; const model = S.ctx.config.brain.model;
  fs.chmodSync(DIR, 0o555); // no temp files can be created: every commit fails
  try {
    const v = await doit('view.preset', { name: 'talk', expected_rev: rev }, human);
    assert.equal(v.status, 500);
    const a = await doit('agenda.add_item', { text: 'never saved' }, human);
    assert.equal(a.status, 500);
    assert.equal((await doit('settings.set', { patch: { brain: { model: 'haiku' } } })).status, 500);
  } finally { fs.chmodSync(DIR, 0o755); }
  assert.equal(S.ctx.view.get().rev, rev); assert.equal(S.ctx.agenda.list().length, items); assert.equal(S.ctx.config.brain.model, model);
  assert.ok(!fs.readFileSync(path.join(DIR, 'agenda.md'), 'utf8').includes('never saved'));
  assert.ok(fs.readdirSync(DIR).every((f) => !f.endsWith('.tmp')));
  assert.equal((await ok('view.preset', { name: 'talk', expected_rev: rev }, human)).applied, true); // and the queue still works
});

test('view: the reason may come in the body; focusing an artifact demotes a full panel', async () => {
  const r = await ok('view.preset', { name: 'review', expected_rev: S.ctx.view.get().rev }, { ...human, reason: 'reading the notes' });
  assert.equal(r.view.reason, 'reading the notes'); assert.equal(r.view.layout.panel, 'full');
  await ok('artifact.write', { name: 'plan.md', content: '# Plan' });
  const p = await ok('artifact.open', { name: 'plan.md', reason: 'look at this' });
  const applied = p.applied ? p : await ok('view.accept', { id: p.proposal.id }, human);
  assert.equal(applied.view.stage.tab, 'plan.md'); assert.notEqual(applied.view.layout.stage, 'hidden'); assert.equal(applied.view.layout.panel, 'open');
});

test('voice channel: only voice participants; injects to all wait for every joined voice; 500 cap', async () => {
  const lease = (await ok('room.take_control', { tab: 'tab-v' }, human)).lease;
  const tool = (body) => req('POST', '/api/tool', { body, app: true, headers: { 'x-conn-lease': lease } });
  for (const participant of ['human', 'director', 'nobody']) {
    const r = await tool({ name: 'add_agenda_item', arguments: '{"text":"impostor"}', call_id: `imp_${participant}`, participant });
    assert.equal(r.status, 403, participant);
  }
  assert.ok(!S.ctx.agenda.list().some((i) => i.text === 'impostor'));
  assert.equal((await doit('room.status', {}, { app: false, by: 'vox' })).status, 403); // the CLI acts for agents only
  // both voices join; an inject to all is pending until each acknowledges
  for (const participant of ['vox', 'panel']) assert.equal((await req('POST', '/api/session', { body: { participant, tab: 'tab-v' }, app: true, headers: { 'x-conn-lease': lease } })).status, 200);
  assert.ok((await req('GET', '/api/status')).body.room.started_at); // the timer starts at the first join
  const id = S.ctx.inject(S.ctx.userItem('[CHOICE x] hello all'), 'no', { to: 'all' });
  const ack = (participant) => req('POST', '/api/rt', { body: { participant, events: [{ type: 'conversation.item.created', event_id: `ack_${participant}`, item: { id } }] }, app: true, headers: { 'x-conn-lease': lease } });
  await ack('vox');
  assert.deepEqual(S.ctx.pendingInjects().find((i) => i.id === id).waiting, ['panel']);
  await ack('panel');
  assert.ok(!S.ctx.pendingInjects().some((i) => i.id === id));
  // never evicted: past the cap, new injects are refused with a clear error
  S.ctx.dropInjects();
  for (let i = 0; i < 500; i++) S.ctx.inject(S.ctx.sysItem(`n${i}`));
  assert.throws(() => S.ctx.inject(S.ctx.sysItem('one more')), (e) => e.status === 503 && /acknowledge/.test(e.message));
  assert.equal(S.ctx.pendingInjects().length, 500);
  S.ctx.dropInjects();
});

test('controller lease: one controlling tab, observers read only, take_control moves it', async () => {
  const A = stream('tab-A'); await A.ready;
  const a = await req('POST', '/api/session', { body: { tab: 'tab-A' }, app: true });
  assert.equal(a.status, 200); assert.ok(a.body.lease); assert.equal(a.body.lease_owner, 'tab-A');
  const B = stream('tab-B'); await B.ready;
  assert.equal(B.msgs[0].control.tab, 'tab-A');
  const b = await req('POST', '/api/session', { body: { tab: 'tab-B' }, app: true });
  assert.equal(b.status, 409); assert.equal(b.body.lease_owner, 'tab-A');
  assert.equal((await doit('view.preset', { name: 'work', expected_rev: S.ctx.view.get().rev }, human)).status, 409); // no lease
  assert.equal((await doit('view.get', {}, human)).status, 200); // reads stay open
  const toolAs = (lease, n) => req('POST', '/api/tool', { body: { name: 'add_agenda_item', arguments: `{"text":"lease ${n}"}`, call_id: `lease_${n}` }, app: true, headers: lease ? { 'x-conn-lease': lease } : {} });
  assert.equal((await toolAs(null, 1)).status, 409);
  assert.equal((await toolAs(a.body.lease, 2)).status, 200);
  assert.equal((await doit('view.preset', { name: 'work', expected_rev: S.ctx.view.get().rev }, { ...human, lease: a.body.lease })).status, 200);
  // B takes control: A's lease is revoked and A hears it on its stream
  const t = await ok('room.take_control', { tab: 'tab-B' }, human);
  assert.equal(t.lease_owner, 'tab-B');
  await until(() => A.msgs.some((m) => m.type === 'control' && m.tab === 'tab-B'));
  assert.equal((await toolAs(a.body.lease, 3)).status, 409);
  assert.equal((await toolAs(t.lease, 4)).status, 200);
  assert.equal((await doit('room.take_control', { tab: 'tab-X' }, { app: false })).status, 403); // agents cannot take the room
  // when the controlling tab goes away, the room is free again
  B.close();
  await until(() => A.msgs.some((m) => m.type === 'control' && m.tab === null));
  const c = await req('POST', '/api/session', { body: { tab: 'tab-A' }, app: true });
  assert.equal(c.status, 200); assert.equal(c.body.lease_owner, 'tab-A');
  A.close();
});

test('jobs: MCP servers by name are resolved at admission into a temp file that never reaches the session folder', async () => {
  assert.equal((await doit('settings.set', { patch: { brain: { mcp_servers: ['nope'] } } })).status, 200);
  const bad = await doit('agent.ask', { question: 'x' });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /"nope".*not in your Claude Code config/);
  await ok('settings.set', { patch: { brain: { mcp_servers: ['granola'], allowed_tools: ['Read', 'mcp__granola__search'] } } });
  process.env.FAKE_ARGS_FILE = path.join(TMP, 'args.json');
  try {
    const r = await ok('agent.ask', { question: 'with mcp' });
    await until(() => S.ctx.jobs.get(r.job_id)?.status === 'done');
    const seen = JSON.parse(fs.readFileSync(process.env.FAKE_ARGS_FILE, 'utf8'));
    const file = seen.argv[seen.argv.indexOf('--mcp-config') + 1];
    assert.equal(JSON.parse(seen.mcp).mcpServers.granola.url, 'https://mcp.example/granola');
    assert.ok(seen.argv.includes('--strict-mcp-config') && seen.argv.includes('--disable-slash-commands'));
    assert.ok(!fs.existsSync(file), 'temp MCP config deleted when the job ended');
    assert.ok(!file.startsWith(DIR));
    const leaked = fs.readdirSync(DIR, { recursive: true }).filter((f) => fs.statSync(path.join(DIR, f)).isFile() && fs.readFileSync(path.join(DIR, f), 'utf8').includes('SECRET-TOKEN-123'));
    assert.deepEqual(leaked, []);
  } finally { delete process.env.FAKE_ARGS_FILE; }
  await ok('settings.set', { patch: { brain: { mcp_servers: [] } } });
});

test('restart: view, agenda, picks, started_at and job chat survive; shutdown during job creation never spawns', async () => {
  const view = S.ctx.view.get(); const agenda = S.ctx.agenda.list(); const started = S.ctx.room().started_at;
  const pickCards = [...S.ctx.picks.entries()].filter(([, p]) => p.options.length);
  // a job admitted in the same tick as shutdown: cancelled before it can spawn
  process.env.FAKE_ARGS_FILE = path.join(TMP, 'never.json');
  const id = S.ctx.jobs.start({ task: 'racing shutdown', prompt: 'HOLD50 race', runtime: 'claude-code', by: 'director' });
  const job = S.ctx.jobs.get(id);
  await S.close();
  delete process.env.FAKE_ARGS_FILE;
  assert.equal(job.status, 'cancelled'); assert.equal(job.child, null);
  assert.ok(!fs.existsSync(path.join(TMP, 'never.json')), 'the runtime never started');
  assert.throws(() => S.ctx.jobs.start({ task: 'late', prompt: 'x', runtime: 'claude-code', by: 'director' }), (e) => e.status === 503);
  await start();
  // B114: the room opens in its first layout (talk); everything else on screen survives, the stage's tab included
  const { layout, rev, by, reason, ...rest } = S.ctx.view.get();
  assert.deepEqual(layout, { orb: 'full', stage: 'hidden', panel: 'hidden' });
  assert.deepEqual(rest, (({ layout: _l, rev: _r, by: _b, reason: _w, ...v }) => v)(view));
  assert.equal(rev, JSON.stringify(view.layout) === JSON.stringify(layout) ? view.rev : view.rev + 1);
  assert.deepEqual(S.ctx.agenda.list(), agenda);
  assert.equal(S.ctx.room().started_at, started);
  for (const [card, p] of pickCards) assert.deepEqual(S.ctx.picks.get(card).options, p.options);
  assert.ok(S.ctx.chatList().some((m) => m.job === id && m.status === 'cancelled'));
});

test('crash recovery: versions continue after the kept snapshots, never overwrite one; comment ids stay unique', async () => {
  const sha = (t) => crypto.createHash('sha1').update(t).digest('hex');
  const A = '# A\n\nfirst\n'; const B = '# A\n\nsecond\n'; const C = '# A\n\nthird\n';
  for (const n of ['crash-a.md', 'crash-b.md']) for (const c of [A, B, C]) await ok('artifact.write', { name: n, content: c });
  const cm = (await ok('comment.add', { name: 'crash-a.md', quote: 'third', text: 'note' }, human)).comment.id;
  await S.close();
  // the crash: state.json was last saved at v1, before the comment counter moved
  const sf = path.join(DIR, 'state.json'); const st = JSON.parse(fs.readFileSync(sf, 'utf8'));
  for (const n of ['crash-a.md', 'crash-b.md']) st.artifacts[n] = { version: 1, hash: sha(A), writer: 'director', kept: 1 };
  st.counters.comments = 0;
  fs.writeFileSync(sf, JSON.stringify(st));
  fs.writeFileSync(path.join(DIR, 'artifacts', 'crash-b.md'), '# A\n\nedited while down\n');
  await start();
  const snap = (n, v) => fs.readFileSync(path.join(DIR, 'artifacts', '.versions', n, `v${v}`), 'utf8');
  assert.equal(S.ctx.artifacts.find('crash-a.md').version, 3); // the file is the last kept version: adopted
  assert.equal(S.ctx.artifacts.find('crash-b.md').version, 4); // changed while down: a new version after the snapshots
  for (const n of ['crash-a.md', 'crash-b.md']) { assert.equal(snap(n, 2), B); assert.equal(snap(n, 3), C); }
  assert.equal((await ok('artifact.write', { name: 'crash-a.md', content: '# A\n\nfourth\n', base_version: 3 })).artifact.version, 4);
  assert.deepEqual((await ok('artifact.history', { name: 'crash-b.md' })).versions.map((x) => x.v), [1, 2, 3, 4]);
  const next = (await ok('comment.add', { name: 'crash-b.md', quote: 'edited while down', text: 'x' }, human)).comment.id;
  assert.notEqual(next, cm);
  assert.equal((await ok('comment.reply', { id: cm, text: 'still here' })).comment.name, 'crash-a.md');
});

test('boards: a board removed mid-burst keeps that burst; recreated, it numbers on after it', async () => {
  const n = 'gone.excalidraw'; const scene = (v) => JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: 'a', type: 'rectangle', x: 0, y: 0, width: 5, height: 5, version: v }] });
  await ok('artifact.write', { name: n, content: scene(1), reason: 'first' });
  await ok('artifact.write', { name: n, content: scene(2) }); // v2 is the open burst
  fs.rmSync(path.join(DIR, 'artifacts', n));
  await S.ctx.artifacts.check(n); // the watcher sees it go
  const dir = path.join(DIR, 'artifacts', '.versions', n);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'v2'), 'utf8')).elements[0].version, 2); // kept, not lost
  assert.equal((await ok('artifact.write', { name: n, content: scene(9) })).artifact.version, 3); // never v2 again
  assert.deepEqual((await ok('artifact.history', { name: n })).versions.map((x) => x.v), [1, 2, 3]);
});

test('boards: an open editing burst is kept when the server stops; numbering continues after the kept snapshots', async () => {
  const n = 'stop.excalidraw'; const scene = (v) => JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: 'a', type: 'rectangle', x: 0, y: 0, width: 5, height: 5, version: v }] });
  for (let i = 1; i <= 3; i++) await ok('artifact.write', { name: n, content: scene(i) });
  const dir = path.join(DIR, 'artifacts', '.versions', n);
  assert.ok(!fs.existsSync(path.join(dir, 'v3'))); // mid-burst: not kept yet
  await S.close();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'v3'), 'utf8')).elements[0].version, 3); // kept on the way down
  const sf = path.join(DIR, 'state.json'); const st = JSON.parse(fs.readFileSync(sf, 'utf8'));
  delete st.artifacts[n]; fs.writeFileSync(sf, JSON.stringify(st)); // a crash lost what state.json knew
  await start();
  assert.equal(S.ctx.artifacts.find(n).version, 3); // the file is the last kept snapshot: adopted, not v1
  assert.equal((await ok('artifact.write', { name: n, content: scene(4), reason: 'after restart' })).artifact.version, 4);
  assert.deepEqual((await ok('artifact.history', { name: n })).versions.map((x) => x.v), [3, 4]);
});
