// Integration tests: a real server on a port in 4590-4599, a temp session, fake providers and a fake runtime.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-test-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home'); const OUTSIDE = path.join(TMP, 'outside');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'),
  CONN_LIVE_AGY: path.join(ROOT, 'test/fixtures/fake-agy.mjs'), CONN_LIVE_HERMES: path.join(ROOT, 'test/fixtures/fake-hermes.mjs'), FAKE_HERMES_STATE: path.join(TMP, 'hermes-sessions.json') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { ACTIONS, endAllowed, voiceTools } = await import('../server/actions.mjs');

let S; let PORT; let BASE;
const CLOCK = { offset: 0, now: () => Date.now() + CLOCK.offset }; // injected: tests move time forward
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(50); } }

async function req(method, p, { body, token = S.token, origin, headers = {}, raw } = {}) {
  const r = await fetch(BASE + p, { method, headers: { ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'x-conn-token': token } : {}), ...(origin ? { Origin: origin } : {}), ...headers },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j, headers: r.headers };
}
const APP = () => `http://127.0.0.1:${PORT}`;
const doit = (name, args = {}, opts = {}) => req('POST', `/api/do/${name}`, { body: { args, ...(opts.by ? { by: opts.by } : {}) }, origin: opts.app ? APP() : undefined });
const ok = async (name, args, opts) => { const r = await doit(name, args, opts); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body; };
const viewRev = () => S.ctx.view.get().rev;
const voiceToolNames = (id) => voiceTools(S.ctx, id).map((t) => t.name);
// the controlling tab: take control, then send the lease on /api/tool and /api/rt
let LEASE = null;
const takeControl = async (tab = 'tab-test') => (LEASE = (await ok('room.take_control', { tab }, { app: true, by: 'human' })).lease);
const tool = async (body) => req('POST', '/api/tool', { body, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
const rt = async (events) => req('POST', '/api/rt', { body: { events }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });

before(async () => {
  fs.mkdirSync(DIR, { recursive: true }); fs.mkdirSync(OUTSIDE); fs.mkdirSync(path.join(DIR, 'jobs'));
  fs.writeFileSync(path.join(OUTSIDE, 'secret.txt'), 'top secret');
  fs.writeFileSync(path.join(DIR, 'jobs', 'j50.jsonl'), ''); // job ids continue after the highest existing one
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. First question\n2. [live] Second question\n');
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test brief.');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Test room', participants: { human: { name: 'Ana' }, voice: { name: 'Vox' }, director: { name: 'Dir' } },
    room: { ack: false }, search_roots: [OUTSIDE + '-nope'], runtimes_allowed: ['claude-code', 'codex'] })); // old object roster: migrated on load; acknowledgements have their own integration tests
  // a busy port first, so the failed-start cleanup path is exercised on every run
  let busy;
  for (let p = 4590; p <= 4599 && !busy; p++) busy = await new Promise((r) => { const b = http.createServer().once('error', () => r(null)).listen(p, '127.0.0.1', () => r(b)); });
  await assert.rejects(startServer({ dir: DIR, port: busy.address().port, quiet: true }), /in use/);
  await new Promise((r) => busy.close(r));
  for (let i = 0; i < 10; i++) {
    PORT = 4590 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true, clock: CLOCK }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  S.ctx.settingsBatchMs = 0; // B97: the line about an agent's settings change comes at once, not in the middle of a later test
  BASE = `http://127.0.0.1:${PORT}`;
  S.ctx.endGraceMs = 300;
  // before anyone joins, a result is context only, never an opener (dogfood #1)
  const pre = S.ctx.inject(S.ctx.sysItem('[DIRECTOR RESULT j0] early'), 'when_idle');
  const early = S.ctx.pendingInjects().find((i) => i.id === pre);
  assert.equal(early.respond, 'no');
  assert.match(early.item.content[0].text, /before the call started/);
  S.ctx.dropInjects();
  await S.ctx.markStarted(); // the rest of the suite runs as if the human is on the call
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('boundary: token, Host, Origin, malformed URLs', async () => {
  assert.equal((await req('POST', '/api/do/room.status', { body: {}, token: null })).status, 401);
  assert.equal((await req('POST', '/api/do/room.status', { body: {}, token: 'x'.repeat(48) })).status, 401);
  assert.equal((await req('GET', '/api/status', { origin: 'http://evil.example' })).status, 403);
  assert.equal((await req('GET', '/api/status', { origin: 'http://localhost:4477' })).status, 403);
  assert.equal((await req('GET', '/api/status')).status, 200);
  const raw = (p, host) => new Promise((resolve) => { const r = http.request({ host: '127.0.0.1', port: PORT, path: p, headers: { Host: host } }, (res) => { res.resume(); resolve(res.statusCode); }); r.on('error', () => resolve('error')); r.end(); });
  assert.equal(await raw('/api/status', `rebind.example:${PORT}`), 421);
  assert.equal(await raw('//[', `127.0.0.1:${PORT}`), 400);
  assert.equal(await raw('/artifacts/%E0%A4%A', `127.0.0.1:${PORT}`), 400);
  assert.equal((await req('GET', '/api/status')).status, 200); // still alive
  const html = await (await fetch(BASE + '/')).text();
  assert.ok(html.includes(`content="${S.token}"`) || html.includes('not built yet'));
});

test('config migration: old roster, neutral ids, legacy agenda status', async () => {
  const st = (await req('GET', '/api/status')).body;
  assert.deepEqual(st.participants.map((p) => [p.id, p.kind, p.name]), [['human', 'human', 'Ana'], ['voice', 'voice', 'Vox'], ['director', 'agent', 'Dir']]);
  assert.equal(st.agenda[1].status, 'now'); // [live] -> now
  assert.equal(st.status, 'active');
});

// sample arguments for every action: [args, { by, app }]
const SAMPLES = {
  'view.get': [{}], 'view.set': [{ preset: 'work', reason: 'test' }], 'view.preset': [{ name: 'talk' }], 'view.focus': [{ target: 'chat' }],
  'view.telemetry': [{ view: 'trace', source: 'voice' }], 'room.status': [{}], 'room.steer': [{ text: 'slow down', respond: 'no' }],
  'room.say': [{ text: 'hello room' }], 'room.chat': [{ text: 'a note from the director' }], 'room.correct': [{ item_id: 'nope', text: 'fixed' }, { app: true, by: 'human' }],
  'notes.record': [{ section: '1', text: 'An answer.' }], 'director.message': [{ text: 'heads up' }, { app: true, by: 'voice' }],
  'files.search': [{ query: 'secret things' }], 'files.read': [{ path: 'brief.md' }], 'artifact.write': [{ name: 'memo.md', content: '# Memo\n\n## Options\n' }],
  'board.section': [{ name: 'sample.excalidraw', title: 'Options', items: [{ title: 'A', chips: ['a.dev:free'] }], focus: false }], 'board.focus': [{ name: 'sample.excalidraw', section: 'options' }], 'board.clear': [{ name: 'sample.excalidraw' }], // (S25 B332: the undo and the voice mapping are in test/s25-host.test.mjs)
  'artifact.open_url': [{ url: 'http://localhost:5199/canvas', title: 'Canvas' }], 'artifact.set_url': [{ name: 'canvas.url', url: 'http://localhost:5199/canvas#v2' }], 'artifact.probe_url': [{ url: 'http://localhost:5199/' }],
  'page.open': [{ url: 'http://localhost:5199/canvas#v3', title: 'Canvas' }], // B260: after open_url, so the room already shows that local site
  'artifact.open': [{ name: 'memo.md' }], 'artifact.highlight': [{ name: 'memo.md', highlight: '## Options' }], 'artifact.flag': [{ name: 'memo.md', on: false }],
  'usage.report': [{ model: 'claude-opus-5-5', provider: 'anthropic', input: 100, cached_input: 900, output: 20, tools: { web_search: 1 } }], 'usage.snapshot': [{}], 'usage.summary': [{}], 'usage.tag': [{ match: 'Fix B99', work: 'build' }],
  'artifact.list': [{}], 'artifact.history': [{ name: 'memo.md' }], 'artifact.read': [{ name: 'memo.md', version: 1 }], 'artifact.diff': [{ name: 'memo.md', from: 1 }],
  'artifact.restore': [{ name: 'memo.md', version: 1, reason: 'sample' }], 'comment.add': [{ name: 'memo.md', quote: 'Options', text: 'say more' }],
  'comment.reply': [{ id: 'cm1', text: 'on it' }], 'comment.resolve': [{ id: 'cm1' }], 'comment.list': [{ name: 'memo.md', all: true }], 'agenda.set_item': [{ item: 1, status: 'done', outcome: 'landed', text: 'First question, reworded' }], 'agenda.add_item': [{ text: 'A new thread', status: 'parked' }], 'agenda.add_items': [{ items: ['A batch item one', 'A batch item two'] }], 'agenda.remove_item': [{ item: 99 }, { app: true, by: 'human' }],
  'meeting.budget': [{ minutes: 0 }], 'agenda.close': [{ item: 1, decision: 'ship it', next_steps: [{ step: 'write the memo', owner: 'Ana' }] }], 'meeting.deliverable': [{}],
  'choices.show': [{ title: 'Which frame?', options: [{ title: 'Cost' }, { title: 'Speed', detail: 'ship sooner' }] }], 'choices.pick': [{ card: 'c1', option: 'a' }, { app: true, by: 'human' }],
  'pause.offer': [{ question: 'What would change your mind?', seconds: 30 }], 'pause.end': [{}], 'research.quick': [{ query: 'height of a test tower' }],
  'research.list': [{}], 'research.show': [{ id: 'r1' }], 'agent.ask': [{ question: 'What is X?' }], 'floor.hand': [{ to: 'voice', why: 'test' }],
  'floor.request': [{ why: 'test' }], 'floor.release': [{}], 'voice.quiet': [{ on: false }],
  'walkthrough.start': null, 'walkthrough.control': [{ op: 'next' }], 'walkthrough.insert': [{ steps: [{ say: 'An answer.' }], at: 'now' }], 'walkthrough.remove': [{ inserted: 'last' }], 'walkthrough.undo_insert': [{}], 'walkthrough.state': [{}], // start: played in test/agent-room.test.mjs (it holds the floor)
  'bench.accept': [{ bench: 'bnope' }], 'bench.stop': [{ bench: 'bnope' }], // full bench lifecycle tested in test/host-voice.test.mjs
  'image.find': [{ query: 'a red bicycle' }], 'image.generate': [{ prompt: 'a simple flat illustration of a bicycle' }], 'illustrate': [{ prompt: 'x' }],
  'transcript.read': [{}, { last: 3 }], 'memory.get': [{}], 'memory.set': [{ text: '## Facts\n- The launch is on 6 Oct.\n\n## Do not say\n- brokerage-first' }],
  'memory.cast': [{ parts: [{ who: 'Claude', part: 'researcher' }] }],
  'director.status': [{ state: 'writing', note: 'the memo' }], 'agent.status': [{ state: 'ok' }], 'room.whisper': [{ text: 'let them finish' }], 'room.hold': [{ seconds: 2, note: 'a fact is coming' }],
  'voice.instructions': [{}, { app: true, by: 'human' }],
  'task.create': [{ ask: 'Draft the closing paragraph', kind: 'draft', artifact: 'memo.md' }], 'task.list': [{ all: true }],
  'note.read': [{}], // S23 B309: the director's private notes to the caller (none here); test/s23-route.test.mjs reads one
  'room.end_intent': [{}, { app: true, by: 'human' }], 'task.accept': null, 'task.update': null, 'task.deliver': null, 'task.decline': null, 'task.cancel': null, 'director.ping': [{}],
  'agents.list': [{}], 'agents.mint': [{ name: 'Sample Bot', runtime: 'claude-code', color: '#3366ff', avatar: 'glyph:S', scope: ['context'] }, { app: true, by: 'human' }],
  'agents.pause': [{ id: 'sample-bot', paused: true }, { app: true, by: 'human' }], 'agents.revoke': [{ id: 'sample-bot' }, { app: true, by: 'human' }],
  'agent.add': [{ preset: 'hermes' }], 'agent.engines': [{}], 'agent.forget': [{ agent: 'hermes' }], 'agent.grant_write': [{ agent: 'hermes', roots: ['artifacts'] }], 'agent.remove': [{ id: 'hermes' }],
  'lease.claim': [{ path: 'artifacts/sample-lease.md', ttl_s: 60 }], 'lease.list': [{}], 'lease.release': [{ path: 'artifacts/sample-lease.md' }], 'agents.listen': [{ off: true }],
  'settings.set': [{ patch: { brain: { model: 'sonnet' } } }], 'settings.undo': [{ batch: 'none' }], 'settings.changes': [{}], 'settings.seen': [{}, { app: true, by: 'human' }], 'room.take_control': [{ tab: 'tab-test' }, { app: true, by: 'human' }], 'view.accept': null, 'view.undo': null, 'room.end': null,
  'room.opening': [{ plan: 'returning', note: 'A sample note', topic: 'A sample topic' }], 'history.list': [{ last: 5 }], 'agenda.show': [{ open: true, reason: 'sample' }],
  'room.reopen': [{}], 'room.release_control': [{}, { app: true, by: 'human' }], 'device.pair': [{}, { app: true, by: 'human' }], 'device.list': [{}, { app: true, by: 'human' }],
  'device.revoke': [{ id: 'dnope' }, { app: true, by: 'human' }],
  // pages (B99): artifact.append writes the page the others read; its full behaviour is in test/pages.test.mjs
  'artifact.append': [{ name: 'sample.html', html: '<header><h1>Sample</h1></header><section id="costs"><h2>Costs</h2><p>Ten dollars.</p><label>Seats <input type="range" name="seats" min="1" max="9" value="2"></label></section>', done: true }],
  'artifact.parts': [{ name: 'sample.html' }], 'artifact.page': [{ name: 'sample.html' }], 'artifact.use': [{ name: 'sample.html', control: 'seats', value: '3' }], 'artifact.edit': [{ name: 'sample.html', part: 'costs', find: 'Ten', with: 'Nine' }],
  'artifact.report': [{ name: 'sample.html', state: {} }, { app: true, by: 'human' }], 'view.moved': [{ how: 'scrolled' }, { app: true, by: 'human' }],
  'artifact.archive': [{ name: 'memo.md', on: false }], 'ui.get': [{}], 'ui.set': [{ captions: true, captions_mode: 'both', reason: 'sample' }],
  'client.error': [{ message: 'sample error', kind: 'error', source: 'App.tsx:1' }, { app: true, by: 'human' }],
  // B107: no canvas has said ready here, so the drive is the room's own refusal at once; the round trip is in test/canvas-drive.test.mjs
  'canvas.drive': [{ steps: [{ do: 'state' }] }], 'canvas.state': [{}], 'canvas.report': [{ tab: 'canvas.url', status: 'gone' }, { app: true, by: 'human' }],
  // S18 (B254): the swarm; the whole round (fan-out, ballots from jobs, the tally into the ledger) is in test/s18-swarm.test.mjs
  'ledger.append': [{ name: 'sample-ledger.md', columns: ['Name', 'Score'], rows: [{ Name: 'Bandstand', Score: '8' }] }],
  'vote.open': [{ items: ['Bandstand', 'Stagedoor'], voters: ['director'], dispatch: false }], 'vote.cast': [{ id: 'v1', scores: { Bandstand: 8, Stagedoor: 7 } }],
  'vote.close': [{ id: 'v1' }], 'vote.list': [{}], 'swarm.goal': [{ intent: 'A sample goal' }],
  // S19 (B273): the room's mode; recording and back is in test/s19-panel.test.mjs
  'room.mode': [{ mode: 'working' }],
};
// illustrate is off by default; this room is not on the tailnet (test/phone.test.mjs pairs for real); no such device
const EXPECT = { 'illustrate': 403, 'device.pair': 409, 'device.revoke': 404, 'agent.grant_write': 400, 'bench.accept': 404, 'bench.stop': 404, 'settings.undo': 404, 'agenda.remove_item': 404 }; // agenda.remove_item: an item that is not there, so the shared agenda never moves (its happy path: test/agenda-dropdown.test.mjs). Hermes cannot hold a write grant (v1.5)

test('every action: happy path and a validation error', async () => {
  for (const a of ACTIONS) assert.ok(a.name in SAMPLES, `add a sample for ${a.name}`);
  for (const [name, sample] of Object.entries(SAMPLES)) {
    if (!sample) continue;
    const [args, opts = {}] = sample;
    const r = await doit(name, args, opts);
    assert.equal(r.status, EXPECT[name] || 200, `${name}: ${JSON.stringify(r.body).slice(0, 300)}`);
    const bad = await doit(name, { ...args, bogus_field: 1 }, opts);
    assert.equal(bad.status, 400, `${name} should reject unknown fields`);
    assert.match(bad.body.error, /bogus_field/);
  }
  assert.equal((await doit('no.such')).status, 404);
  assert.equal((await doit('room.steer', {})).status, 400);
  assert.equal((await doit('agenda.set_item', { item: 99, status: 'done' })).status, 404);
});

test('v1.5 links: open_url dedupes by address, set_url moves a tab, probe reads framing headers, the voice can open Settings', async () => {
  const a1 = await ok('artifact.open_url', { url: 'http://LOCALHOST:5300/deck/', title: 'Deck' }, { app: true, by: 'human' });
  assert.equal(a1.artifact.kind, 'app'); assert.ok(!a1.existing);
  const a2 = await ok('artifact.open_url', { url: 'http://localhost:5300/deck' }); // same address, other spelling
  assert.equal(a2.existing, true); assert.equal(a2.artifact.id, a1.artifact.id);
  const other = await ok('artifact.open_url', { url: 'http://localhost:5300/deck#slide-2' }, { app: true, by: 'human' }); // the hash routes SPAs: a new tab
  assert.notEqual(other.artifact.id, a1.artifact.id);
  assert.equal(S.ctx.view.get().stage.tab, other.artifact.id);
  await ok('artifact.open_url', { url: 'http://localhost:5300/deck' }, { app: true, by: 'human' });
  assert.equal(S.ctx.view.get().stage.tab, a1.artifact.id, 'the open tab is brought forward');
  // the address bar: set_url moves the tab in place (a new version), keeps its title
  const moved = await ok('artifact.set_url', { name: a1.artifact.id, url: 'http://localhost:5301/board' });
  assert.equal(moved.artifact.id, a1.artifact.id); assert.equal(moved.artifact.url, 'http://localhost:5301/board');
  assert.equal(moved.artifact.version, a1.artifact.version + 1); assert.equal(moved.artifact.title, 'Deck');
  assert.match(fs.readFileSync(path.join(DIR, 'artifacts', a1.artifact.id), 'utf8'), /^http:\/\/localhost:5301\/board\nDeck\n$/);
  // moving onto an address another tab already shows brings that tab forward instead
  const onto = await ok('artifact.set_url', { name: a1.artifact.id, url: 'http://localhost:5300/deck#slide-2' });
  assert.equal(onto.existing, true); assert.equal(onto.artifact.id, other.artifact.id);
  // the same title on another address opens its own tab, and never moves the moved one back (dogfood gap)
  const same = await ok('artifact.open_url', { url: 'http://localhost:5300/deck-v1/', title: 'Deck' }, { app: true, by: 'human' });
  assert.notEqual(same.artifact.id, a1.artifact.id); assert.ok(!same.existing);
  assert.equal((await ok('artifact.list', {})).artifacts.find((x) => x.id === a1.artifact.id).url, 'http://localhost:5301/board');
  assert.equal((await doit('artifact.set_url', { name: 'memo.md', url: 'http://localhost:1/' })).status, 404);
  assert.equal((await doit('artifact.set_url', { name: a1.artifact.id, url: 'ftp://x/' })).status, 400);
  // B39: a tab name from another room (none here) opens a new URL tab under that name, then moves it like any tab
  const fresh = await ok('artifact.set_url', { name: 'alpha-walkthrough.url', url: 'http://localhost:5310/#/f/alpha-walkthrough/01-cover' }, { app: true, by: 'human' });
  assert.equal(fresh.created, true); assert.equal(fresh.artifact.id, 'alpha-walkthrough.url');
  assert.equal(fresh.artifact.url, 'http://localhost:5310/#/f/alpha-walkthrough/01-cover'); assert.equal(fresh.artifact.title, 'alpha-walkthrough');
  assert.equal(S.ctx.view.get().stage.tab, 'alpha-walkthrough.url', 'opened on the stage');
  const next = await ok('artifact.set_url', { name: 'alpha-walkthrough.url', url: 'http://localhost:5310/#/f/alpha-walkthrough/02-why' });
  assert.ok(!next.created); assert.equal(next.artifact.id, 'alpha-walkthrough.url'); assert.equal(next.artifact.version, fresh.artifact.version + 1);
  // a bare name gets .url and the given title; an address already open is brought forward, as open_url does
  const bare = await ok('artifact.set_url', { name: 'b39-tour', url: 'http://localhost:5311/tour', title: 'The tour' });
  assert.equal(bare.created, true); assert.equal(bare.artifact.id, 'b39-tour.url'); assert.equal(bare.artifact.title, 'The tour');
  const again = await ok('artifact.set_url', { name: 'b39-tour', url: 'http://localhost:5311/tour#2' }); // the same bare name moves it (was a 404)
  assert.equal(again.artifact.id, 'b39-tour.url'); assert.equal((await ok('artifact.set_url', { name: 'b39-tour', url: 'http://localhost:5311/tour' })).artifact.id, 'b39-tour.url');
  const dup = await ok('artifact.set_url', { name: 'b39-other.url', url: 'http://localhost:5311/tour' });
  assert.equal(dup.existing, true); assert.equal(dup.artifact.id, 'b39-tour.url'); assert.ok(!S.ctx.artifacts.find('b39-other.url'));
  assert.equal((await doit('artifact.set_url', { name: 'b39-bad.url', url: 'ftp://x/' })).status, 400);
  // probe: local is framable without a fetch; header verdicts
  assert.equal((await ok('artifact.probe_url', { url: 'http://localhost:5300/' })).framable, true);
  const { framableFrom } = await import('../server/probe.mjs');
  assert.equal(framableFrom({ 'x-frame-options': 'DENY' }), false);
  assert.equal(framableFrom({ 'x-frame-options': 'SAMEORIGIN' }), false);
  assert.equal(framableFrom({ 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" }), false);
  assert.equal(framableFrom({ 'content-security-policy': 'frame-ancestors https://a.example' }), false);
  assert.equal(framableFrom({ 'content-security-policy': 'frame-ancestors *' }), true);
  assert.equal(framableFrom({ 'content-security-policy': "default-src 'self'" }), true);
  assert.equal(framableFrom(new Headers({})), true);
  // the voice's set_view takes panel settings
  const sv = ACTIONS.find((x) => x.name === 'view.set').voice.find((v) => v.name === 'set_view');
  assert.ok(sv.schema.properties.panel.enum.includes('settings'));
  assert.match(sv.description, /settings/);
  assert.deepEqual(sv.map({ panel: 'settings', reason: 'asked' }), { panel: 'settings', reason: 'asked' });
})


test('URL tabs under concurrency: one title and two addresses make two tabs, one address and two titles make one (review v1.5, 6)', async () => {
  const H = { app: true, by: 'human' };
  const urls = async () => (await ok('artifact.list', {})).artifacts.filter((x) => /\.url$/.test(x.id));
  const [a, b] = await Promise.all([ok('artifact.open_url', { url: 'http://localhost:5400/a', title: 'Race' }, H), ok('artifact.open_url', { url: 'http://localhost:5401/b', title: 'Race' }, H)]);
  assert.notEqual(a.artifact.id, b.artifact.id);
  let all = await urls();
  assert.equal(all.find((x) => x.id === a.artifact.id).url, 'http://localhost:5400/a');
  assert.equal(all.find((x) => x.id === b.artifact.id).url, 'http://localhost:5401/b');
  const [c, d] = await Promise.all([ok('artifact.open_url', { url: 'http://localhost:5402/same', title: 'One' }, H), ok('artifact.open_url', { url: 'http://localhost:5402/same/', title: 'Two' }, H)]);
  assert.equal(c.artifact.id, d.artifact.id); assert.ok(!!c.existing !== !!d.existing, 'one opened it, the other found it');
  all = await urls();
  assert.equal(all.filter((x) => /localhost:5402\/same/.test(x.url)).length, 1);
  // a tab moved to an address while another open of that address races it: one tab shows it
  await Promise.all([ok('artifact.set_url', { name: a.artifact.id, url: 'http://localhost:5403/x' }, H), ok('artifact.open_url', { url: 'http://localhost:5403/x', title: 'Other' }, H)]);
  all = await urls();
  assert.equal(all.filter((x) => x.url === 'http://localhost:5403/x').length, 1);
});
test('one head: room memory, director status and whispers reach the voice as context, never as speech', async () => {
  const injects = S.ctx.pendingInjects().length;
  const m = await ok('memory.set', { text: '## Facts\n- Pilot live in November.\n\n## Do not say\n- the Gizmo follow-up slipped' });
  assert.equal((await doit('memory.set', { text: 'stale', base_version: m.version - 1 })).status, 409);
  await ok('director.status', { state: 'writing', note: 'Q9 and Q10' });
  await ok('room.whisper', { text: 'Nic is reading; stay quiet.' });
  await ok('artifact.write', { name: 'copy.md', content: '# Copy\n' });
  const { instructions } = await ok('voice.instructions', {}, { app: true, by: 'human' });
  assert.match(instructions, /# Room memory[\s\S]*Pilot live in November/);
  assert.match(instructions, /Do not say[\s\S]*Gizmo follow-up slipped/);
  assert.match(instructions, /Nic is reading; stay quiet\./);
  assert.match(instructions, /Last delivered: copy\.md v1 by Dir/);
  const said = S.ctx.pendingInjects().slice(injects).map((i) => i.item.content[0].text).join('\n');
  assert.doesNotMatch(said, /Pilot live|stay quiet|Q9 and Q10/, 'memory, status and whispers are never injected as turns');
  assert.match(fs.readFileSync(path.join(DIR, 'room.md'), 'utf8'), /Pilot live/);
  assert.equal((await doit('director.status', { state: 'dancing' })).status, 400);
});

test('B10 flag FYI: a tab flag reaches every voice and job as one silent line; no task, no speech, no stage change; it survives a reload', async () => {
  await ok('artifact.write', { name: 'fyi-a.md', content: '# Test list round 3\n' });
  await ok('artifact.write', { name: 'fyi-b.md', content: '# Other\n' });
  const injects = new Set(S.ctx.pendingInjects().map((i) => i.id));
  const tasks = S.ctx.tasks.list().length;
  const view = JSON.stringify(S.ctx.view.get());
  const r = await ok('artifact.flag', { name: 'fyi-a.md' }, { app: true, by: 'human' });
  assert.deepEqual(r.flags.map((f) => [f.name, f.by]), [['fyi-a.md', 'human']]);
  const { instructions } = await ok('voice.instructions', {}, { app: true, by: 'human' });
  const lines = instructions.split('\n').filter((l) => /flagged .* FYI/.test(l));
  assert.equal(lines.length, 1); assert.match(lines[0], /^- Ana flagged "Test list round 3" \(fyi-a\.md\) FYI at \d\d:\d\d: .*Never bring the flag up/);
  assert.equal(S.ctx.tasks.list().length, tasks, 'no task');
  assert.deepEqual(S.ctx.pendingInjects().filter((i) => !injects.has(i.id)), [], 'nothing injected: no speech');
  assert.equal(JSON.stringify(S.ctx.view.get()), view, 'the stage did not move');
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'FLAG' && /Ana flagged fyi-a\.md FYI/.test(e.text)), 'a FLAG line for the watch feed');
  const { brainPromptForTest } = await import('../server/actions.mjs');
  assert.match(brainPromptForTest(S.ctx, 'x', 'human'), /Flagged FYI .*artifacts\/fyi-a\.md by Ana/, 'jobs see it too');
  // the snapshot and state.json carry it: a reload keeps the glyph
  assert.deepEqual((await req('GET', '/api/config')).body.history.flags.map((f) => f.name), ['fyi-a.md']);
  await until(() => JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8')).flags?.[0]?.name === 'fyi-a.md');
  // newest first, at most five; flagging again moves it to the front; off removes it
  for (const n of ['fyi-b.md', 'memo.md', 'copy.md', 'canvas.url']) await ok('artifact.flag', { name: n }, { app: true, by: 'human' });
  await ok('artifact.write', { name: 'fyi-c.md', content: '# C\n' });
  const six = await ok('artifact.flag', { name: 'fyi-c.md', note: 'for later' }, { app: true, by: 'human' });
  assert.deepEqual(six.flags.map((f) => f.name), ['fyi-c.md', 'canvas.url', 'copy.md', 'memo.md', 'fyi-b.md'], 'the oldest dropped');
  const off = await ok('artifact.flag', { name: 'fyi-c.md', on: false }, { app: true, by: 'human' });
  assert.ok(!off.flags.some((f) => f.name === 'fyi-c.md'));
  for (const f of off.flags) await ok('artifact.flag', { name: f.name, on: false }, { app: true, by: 'human' });
  assert.doesNotMatch((await ok('voice.instructions', {}, { app: true, by: 'human' })).instructions, /flagged .* FYI/);
  assert.equal((await doit('artifact.flag', { name: 'nope.md' }, { app: true, by: 'human' })).status, 404);
});

test('v1.10 agent-native parity: captions mode, mute with its privacy rule, hold, theme, close, archive; by action and by voice', async () => {
  const human = { app: true, by: 'human' };
  const pushes = []; S.ctx.bus.tap((type, p) => { if (type === 'ui' || type === 'archived') pushes.push({ type, ...p }); });
  // captions: whose words, applied at once even right after the human moved the view (captions are not layout)
  await ok('view.focus', { target: 'chat', expected_rev: viewRev() }, human);
  const c = await ok('ui.set', { captions_mode: 'me', reason: 'checking the transcription' });
  assert.equal(S.ctx.view.get().captions_mode, 'me'); assert.equal(S.ctx.view.get().captions, true); assert.deepEqual(c.changed, ['captions on (only the human)']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, 'view.json'), 'utf8')).captions_mode, 'me', 'persisted in view.json');
  assert.equal((await doit('ui.set', { captions_mode: 'nobody' })).status, 400);
  await ok('view.set', { captions_mode: 'agents', expected_rev: viewRev() }, human);
  assert.equal((await ok('ui.get', {})).ui.captions_mode, 'agents');
  // mute: anyone; the controlling tab gets SSE ui { mute }; ui.get reads it back
  const m = await ok('ui.set', { mute: true, reason: 'you asked for quiet' });
  assert.equal(m.ui.muted, true); assert.deepEqual(pushes.filter((x) => x.type === 'ui').at(-1), { type: 'ui', mute: true, by: 'director', reason: 'you asked for quiet', ui: m.ui });
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'UI' && /Dir muted Ana - you asked for quiet/.test(e.text)), 'a UI line for the feed');
  // unmute: the director cannot (room.unmute_by defaults to "host"); the host only right after the human asks
  const d = await doit('ui.set', { mute: false });
  assert.equal(d.status, 403); assert.match(d.body.error, /only Ana or the host voice can unmute/);
  S.ctx.lastHuman = { text: 'what is next on the agenda', at: Date.now() };
  const early = await tool({ name: 'set_ui', arguments: JSON.stringify({ mute: false }), call_id: 'call_ui_unmute_0' });
  assert.match(early.body.output.error, /only right after Ana asks/);
  assert.equal(S.ctx.state.ui.muted, true);
  await ok('room.chat', { text: 'ok unmute me please' }, human); // typed: a muted mic hears nothing
  const v = await tool({ name: 'set_ui', arguments: JSON.stringify({ mute: false }), call_id: 'call_ui_unmute_1' });
  assert.equal(v.status, 200); assert.equal(v.body.output.ui.muted, false); assert.match(v.body.output.note, /Confirm in two or three words/);
  // the human's own setting decides: "human" refuses even the host, "agents" lets the director
  await ok('settings.set', { patch: { room: { unmute_by: 'human' } } }, human);
  await ok('ui.set', { mute: true });
  await ok('room.chat', { text: 'unmute me' }, human);
  assert.match((await tool({ name: 'set_ui', arguments: JSON.stringify({ mute: false }), call_id: 'call_ui_unmute_2' })).body.output.error, /room\.unmute_by is "human"/);
  await ok('settings.set', { patch: { room: { unmute_by: 'agents' } } }, human);
  assert.equal((await ok('ui.set', { mute: false })).ui.muted, false);
  assert.equal((await doit('settings.set', { patch: { room: { unmute_by: 'everyone' } } }, human)).status, 400);
  await ok('settings.set', { patch: { room: { unmute_by: 'host' } } }, human);
  // who may unmute the human is the human's own setting: an agent cannot widen it
  assert.match((await doit('settings.set', { patch: { room: { unmute_by: 'agents' } } })).body.error, /human's own setting/);
  // hold (the dock's Pause) and resume follow the same rule; the human always may
  await ok('ui.set', { hold: true, reason: 'one sec' });
  assert.equal((await doit('ui.set', { hold: false })).status, 403);
  assert.equal((await ok('ui.set', { hold: false }, human)).ui.held, false);
  S.ctx.lastHuman = null;
  // theme: ui.set and settings.set both reach it; every tab gets it
  assert.equal((await ok('ui.set', { theme: 'dark' })).ui.theme, 'dark');
  await ok('settings.set', { patch: { theme: 'light' } }, human);
  assert.equal(S.ctx.state.ui.theme, 'light'); assert.equal(pushes.filter((x) => x.type === 'ui').at(-1).theme, 'light');
  assert.equal((await req('GET', '/api/config')).body.history.ui.theme, 'light', 'the snapshot carries it');
  // close: the settings panel by action (human) and by voice when the human asked
  await ok('view.focus', { target: 'settings', expected_rev: viewRev() }, human);
  assert.equal((await ok('view.set', { close: 'panel', expected_rev: viewRev() }, human)).view.layout.panel, 'hidden');
  await ok('view.focus', { target: 'settings', expected_rev: viewRev() }, human); CLOCK.offset += 21000;
  S.ctx.lastHuman = { text: 'close the settings', at: Date.now() };
  const cl = await tool({ name: 'set_view', arguments: JSON.stringify({ close: 'panel', reason: 'as asked' }), call_id: 'call_view_close' });
  assert.equal(cl.body.output.applied, true); assert.equal(cl.body.output.view.layout.panel, 'hidden');
  S.ctx.lastHuman = null;
  assert.ok(voiceToolNames('voice').includes('set_ui'), 'the host has set_ui');
  // archive: off the tab bar and the voices' list, still listed, the stage lets go, restored by opening it
  await ok('artifact.write', { name: 'arch-a.md', content: '# Draft A\n' });
  await ok('artifact.write', { name: 'arch-b.md', content: '# Draft B\n' });
  await ok('view.focus', { target: 'arch-a.md', expected_rev: viewRev() }, human); CLOCK.offset += 21000;
  const ar = await ok('artifact.archive', { name: 'arch-a.md', reason: 'done with it' });
  assert.equal(ar.archived, true); assert.deepEqual(ar.list.map((x) => x.name), ['arch-a.md']);
  assert.notEqual(S.ctx.view.get().stage.tab, 'arch-a.md', 'the stage let go of it');
  assert.equal((await ok('artifact.list', {})).artifacts.find((x) => x.id === 'arch-a.md').archived, true, 'still listed');
  assert.deepEqual((await ok('artifact.list', { archived: true })).artifacts.map((x) => x.id), ['arch-a.md']);
  assert.ok(!(await ok('artifact.list', { archived: false })).artifacts.some((x) => x.id === 'arch-a.md'));
  assert.ok(fs.existsSync(path.join(DIR, 'artifacts', 'arch-a.md')), 'the file stays');
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'ARCHIVE' && /Dir archived arch-a\.md: done with it/.test(e.text)));
  assert.deepEqual(pushes.filter((x) => x.type === 'archived').at(-1).archived.map((x) => x.name), ['arch-a.md']);
  await until(() => JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8')).archived?.['arch-a.md']?.by === 'director');
  const { instructions } = await ok('voice.instructions', {}, human);
  const artLine = instructions.split('\n').find((l) => l.startsWith('- Artifacts'));
  assert.ok(!artLine.includes('arch-a.md'), 'not in the voices\' artifact list');
  assert.match(instructions, /- Archived \(off the tab bar; set_ui unarchive="<name>" brings one back\): arch-a\.md\./);
  assert.equal((await ok('ui.get', {})).archived[0].name, 'arch-a.md');
  // by voice: archive the other, then opening an archived one brings it back
  const vb = await tool({ name: 'set_ui', arguments: JSON.stringify({ archive: 'arch-b.md' }), call_id: 'call_ui_arch' });
  assert.equal(vb.status, 200); assert.deepEqual(vb.body.output.changed, ['archived arch-b.md']);
  S.ctx.lastHuman = { text: 'open draft b', at: Date.now() };
  const back = await tool({ name: 'set_view', arguments: JSON.stringify({ artifact: 'arch-b.md', reason: 'as asked' }), call_id: 'call_view_arch' });
  assert.equal(back.body.output.view.stage.tab, 'arch-b.md');
  assert.equal(S.ctx.state.archived['arch-b.md'], undefined, 'opening it brought it back');
  S.ctx.lastHuman = null;
  // unarchive by ui.set and by artifact.archive on: false; the human through the app
  assert.deepEqual((await ok('ui.set', { unarchive: 'arch-a.md' }, human)).changed, ['brought back arch-a.md']);
  assert.equal((await ok('artifact.archive', { name: 'arch-a.md', on: false })).changed, false);
  assert.equal((await doit('artifact.archive', { name: 'no-such.md' })).status, 404);
  // FYI flag through ui.set (the tab menu's Flag FYI), and off again
  assert.deepEqual((await ok('ui.set', { flag: 'arch-a.md' })).changed, ['flagged arch-a.md FYI']);
  assert.ok(S.ctx.state.flags.some((f) => f.name === 'arch-a.md'));
  await ok('ui.set', { unflag: 'arch-a.md' }); assert.ok(!S.ctx.state.flags.some((f) => f.name === 'arch-a.md'));
  await ok('ui.set', { captions_mode: 'both', theme: 'system' }, human);
});

test('handoff: a live director accepts and delivers; no director means a job takes it; asks reach the right owner', async () => {
  // a live director (it pinged) has the accept window; it accepts, works, delivers an artifact
  await ok('director.ping', {});
  S.ctx.config.tasks = { accept_ms: 400 };
  const v = await tool({ name: 'handoff', arguments: JSON.stringify({ ask: 'Rewrite Q9 from what Ana just said', kind: 'edit', artifact: 'memo.md' }), call_id: 'call_hand_1' });
  const t1 = v.body.output.task;
  assert.equal(v.body.output.routed, 'live'); assert.equal(t1.status, 'queued'); assert.equal(t1.from, 'voice');
  await ok('task.accept', { id: t1.id });
  assert.equal((await doit('task.accept', { id: 'nope' })).status, 404);
  await ok('task.update', { id: t1.id, note: 'drafting', status: 'working' });
  await ok('artifact.write', { name: 'memo.md', content: '# Memo\n\nQ9 rewritten.\n' });
  const d = await ok('task.deliver', { id: t1.id, artifact: 'memo.md', summary: 'Q9 rewritten' });
  assert.equal(d.status, 'delivered'); assert.equal(d.artifact.id, 'memo.md');
  assert.ok(S.ctx.pendingInjects().some((i) => i.item.content[0].text.startsWith(`[TASK ${t1.id} delivered by Dir]`)));
  assert.equal((await doit('task.deliver', { id: t1.id })).status, 409);
  // not accepted in time: a background job takes it and delivers
  const t2 = (await ok('task.create', { ask: 'What is the capital of France?', kind: 'research' })).task;
  await until(() => S.ctx.tasks.get(t2.id).status === 'delivered', 15000);
  assert.match(S.ctx.tasks.get(t2.id).owner, /^job:/);
  // the voice sees what is in flight, and never answers it itself
  const { instructions } = await ok('voice.instructions', {}, { app: true, by: 'human' });
  assert.match(instructions, /# Tasks[\s\S]*Rewrite Q9/);
  // a delivery naming a missing doc changes nothing; a job-owned task cannot be declined; a stray job cannot deliver
  const t3 = (await ok('task.create', { ask: 'Check the launch date', kind: 'research' })).task;
  assert.equal((await doit('task.deliver', { id: t3.id, artifact: 'nope.md' })).status, 404);
  await until(() => S.ctx.tasks.get(t3.id).status === 'delivered', 15000); // the fallback still ran
  const t4 = (await ok('task.create', { ask: 'Another quick one', kind: 'research' })).task;
  await until(() => String(S.ctx.tasks.get(t4.id).owner).startsWith('job:'), 15000);
  assert.equal((await doit('task.decline', { id: t4.id, reason: 'late' })).status, 409);
  assert.ok(S.ctx.chatList().some((m) => m.task === t3.id) && S.ctx.bus.recent.some((e) => e.tag === 'CHAT' && e.data?.msg?.task === t3.id), 'text deliveries are in the chat and rebuildable');
  // tasks survive a reload of the file
  assert.ok(fs.readFileSync(path.join(DIR, 'tasks.jsonl'), 'utf8').includes(t1.id));
  S.ctx.config.tasks = undefined;
});

test('capabilities come from the channel', async () => {
  assert.equal((await doit('room.steer', { text: 'x' }, { app: true, by: 'human' })).status, 403); // humans cannot steer
  assert.equal((await doit('room.status', {}, { by: 'human' })).status, 403); // the CLI cannot act as the human
  assert.equal((await doit('room.status', {}, { app: true, by: 'director' })).status, 403); // the app cannot act as an agent
  assert.equal((await doit('view.accept', { id: 'p1' })).status, 403); // agents cannot accept proposals
});

test('view: expected_rev from the app, 409 when stale, human wins with proposals, undo', async () => {
  assert.equal((await doit('view.preset', { name: 'work' }, { app: true, by: 'human' })).status, 400); // rev required from the app
  assert.equal((await doit('view.preset', { name: 'work', expected_rev: viewRev() + 5 }, { app: true, by: 'human' })).status, 409);
  const h = await ok('view.preset', { name: 'focus', expected_rev: viewRev() }, { app: true, by: 'human' });
  assert.equal(h.applied, true); assert.deepEqual(h.view.layout, { orb: 'mini', stage: 'full', panel: 'hidden' });
  // the human just moved the view: an agent change becomes a proposal and nothing is persisted
  const p = await ok('view.preset', { name: 'talk', reason: 'back to talking' });
  assert.equal(p.applied, false); assert.ok(p.proposal.id);
  assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, 'view.json'), 'utf8')).layout.stage, 'full');
  const acc = await ok('view.accept', { id: p.proposal.id }, { app: true, by: 'human' });
  assert.deepEqual(acc.view.layout, { orb: 'full', stage: 'hidden', panel: 'hidden' });
  assert.equal((await doit('view.accept', { id: p.proposal.id }, { app: true, by: 'human' })).status, 404);
  // an applied agent change carries an undo token (after 20 s of human quiet on the injected clock)
  CLOCK.offset += 21000;
  const a = await ok('view.focus', { target: 'memo.md', reason: 'look' });
  assert.equal(a.applied, true); assert.equal(a.undo, a.rev); assert.equal(a.view.stage.tab, 'memo.md');
  const u = await ok('view.undo', { rev: a.rev }, { app: true, by: 'human' });
  assert.deepEqual(u.view.layout, { orb: 'full', stage: 'hidden', panel: 'hidden' });
  assert.equal((await doit('view.undo', { rev: a.rev }, { app: true, by: 'human' })).status, 409);
  // set_view through a voice tool
  const t = await tool({ name: 'set_view', arguments: JSON.stringify({ telemetry: { view: 'usage' }, reason: 'costs' }), call_id: 'call_view_1' });
  assert.equal(t.status, 200); assert.ok(t.body.output.proposal || t.body.output.applied);
});

test('view: an agent change that would hide something is a suggestion unless the human asked (dogfood #9); focus by name (#22)', async () => {
  const human = { app: true, by: 'human' };
  await ok('view.preset', { name: 'work', expected_rev: viewRev() }, human);
  await ok('view.focus', { target: 'chat', expected_rev: viewRev() }, human);
  CLOCK.offset += 21000; S.ctx.lastHuman = null;
  assert.deepEqual(S.ctx.view.get().layout, { orb: 'side', stage: 'open', panel: 'open' });
  // the director's `layout focus` would hide the chat: a suggestion that says so, nothing applied
  const p = await ok('view.preset', { name: 'focus', reason: 'reading closely' });
  assert.equal(p.applied, false); assert.deepEqual(p.proposal.hides, ['panel']);
  assert.match(p.proposal.summary, /the focus layout \(hides the chat\)/);
  assert.equal(S.ctx.view.get().layout.panel, 'open');
  // opening, focusing and switching tabs hide nothing: applied
  assert.equal((await ok('view.focus', { target: 'memo.md', reason: 'look' })).applied, true);
  // the human asked (speech or chat within 30 s): applied at once, undoable
  await ok('room.chat', { text: 'can you go full screen on the memo' }, human);
  const asked = await ok('view.preset', { name: 'focus', reason: 'as asked' });
  assert.equal(asked.applied, true); assert.ok(asked.undo);
  S.ctx.lastHuman = null; CLOCK.offset += 21000;
  await ok('view.undo', { rev: asked.rev }, human); CLOCK.offset += 21000;
  // a voice preset that hides the stage is a suggestion too
  const v = await tool({ name: 'set_view', arguments: JSON.stringify({ preset: 'talk', reason: 'back to talking' }), call_id: 'call_view_hide' });
  assert.equal(v.body.output.applied, false); assert.deepEqual(v.body.output.proposal.hides.sort(), ['panel', 'stage']);
  // #22: the voice opens a doc by name, a panel tab by panel; "files" plus a named doc means that doc
  const d = await tool({ name: 'set_view', arguments: JSON.stringify({ artifact: 'memo', highlight: 'Options', reason: 'the memo' }), call_id: 'call_view_doc' });
  assert.equal(d.body.output.view.stage.tab, 'memo.md'); assert.equal(d.body.output.view.stage.highlight, 'Options');
  const f = await tool({ name: 'set_view', arguments: JSON.stringify({ panel: 'files', reason: 'the file list' }), call_id: 'call_view_files' });
  assert.equal(f.body.output.view.panel.tab, 'files');
  const old = await ok('view.set', { focus: 'files', highlight: 'memo.md:The principle', reason: 'show the principle' });
  assert.equal(old.view.stage.tab, 'memo.md'); assert.equal(old.view.stage.highlight, 'The principle');
  assert.equal((await ok('view.focus', { target: 'files', reason: 'Opening examples' })).view.panel.tab, 'files'); // no doc named: the file list
  const miss = await doit('view.focus', { target: 'no-such-doc', reason: 'x' });
  assert.equal(miss.status, 404); assert.match(miss.body.error, /memo\.md/); assert.match(miss.body.error, /files/);
  // a session minted before v1.2 still sends focus: the same resolution applies (the H2 room's exact call)
  const old2 = await tool({ name: 'set_view', arguments: JSON.stringify({ preset: 'work', focus: 'files', highlight: 'memo.md', reason: 'Opening the memo' }), call_id: 'call_view_old' });
  assert.equal(old2.body.output.view.stage.tab, 'memo.md'); assert.equal(old2.body.output.view.stage.highlight, null);
  // a typed panel beside an artifact stays visible, even from a full-screen stage (Codex r1 #6)
  await S.ctx.view.change({ preset: 'focus' }, 'human', { human: true }); CLOCK.offset += 21000;
  const both = await tool({ name: 'set_view', arguments: JSON.stringify({ artifact: 'memo.md', panel: 'chat', reason: 'memo and chat' }), call_id: 'call_view_both' });
  assert.equal(both.body.output.applied, true); assert.equal(both.body.output.view.stage.tab, 'memo.md');
  assert.equal(both.body.output.view.layout.panel, 'open'); assert.equal(both.body.output.view.panel.tab, 'chat');
  // panel "files" is the file list, even when the reason names a doc
  const list = await tool({ name: 'set_view', arguments: JSON.stringify({ panel: 'files', reason: 'Find memo.md' }), call_id: 'call_view_list' });
  assert.equal(list.body.output.view.panel.tab, 'files');
  // "don't hide the chat" is not a request to rearrange, and a later human view change outranks an earlier ask (Codex r1 #4)
  S.ctx.lastHuman = { text: "don't hide the chat", at: Date.now() };
  assert.equal((await ok('view.preset', { name: 'focus', reason: 'x' })).applied, false);
  S.ctx.lastHuman = { text: 'go full screen', at: Date.now() - 1000 };
  await S.ctx.view.change({ panel: 'transcript' }, 'human', { human: true }); CLOCK.offset += 21000;
  assert.equal((await ok('view.preset', { name: 'focus', reason: 'y' })).applied, false);
  S.ctx.lastHuman = null;
});

test('view: split view, a second artifact beside the focused one (Nic, 9 Dec: two artifacts at once)', async () => {
  const human = { app: true, by: 'human' };
  await ok('artifact.write', { name: 'notes-b.md', content: '# Notes B\n\nSecond doc.\n' });
  await S.ctx.view.change({ preset: 'work' }, 'human', { human: true }); CLOCK.offset += 21000; S.ctx.lastHuman = null;
  // an agent opens a doc with another beside it: both on screen, the stage opened
  const a = await ok('artifact.open', { name: 'memo.md', beside: 'notes-b.md', reason: 'compare' });
  assert.equal(a.applied, true); assert.equal(a.view.stage.tab, 'memo.md'); assert.equal(a.view.stage.beside, 'notes-b.md');
  assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, 'view.json'), 'utf8')).stage.beside, 'notes-b.md');
  // view.focus on another artifact keeps the split; focusing the right-hand one swaps the panes
  const sw = await ok('view.focus', { target: 'notes-b.md', reason: 'the other one' });
  assert.equal(sw.view.stage.tab, 'notes-b.md'); assert.equal(sw.view.stage.beside, 'memo.md');
  // beside resolves loosely like focus, never to a panel tab, never to the focused artifact itself
  const loose = await ok('view.set', { beside: 'memo', reason: 'loose' });
  assert.equal(loose.view.stage.beside, 'memo.md');
  assert.equal((await doit('view.set', { beside: 'notes-b.md', reason: 'same' })).status, 400);
  const miss = await doit('view.focus', { target: 'memo.md', beside: 'chat', reason: 'x' });
  assert.equal(miss.status, 404); assert.match(miss.body.error, /beside/);
  // the voice's set_view takes beside too
  const v = await tool({ name: 'set_view', arguments: JSON.stringify({ artifact: 'memo.md', beside: 'notes-b.md', reason: 'side by side' }), call_id: 'call_view_beside' });
  assert.equal(v.body.output.view.stage.tab, 'memo.md'); assert.equal(v.body.output.view.stage.beside, 'notes-b.md');
  // an agent closing a split the human can see is a suggestion that says what it hides
  const close = await ok('view.set', { beside: '', reason: 'tidy' });
  assert.equal(close.applied, false); assert.deepEqual(close.proposal.hides, ['beside']); assert.match(close.proposal.summary, /notes-b\.md/);
  assert.equal(S.ctx.view.get().stage.beside, 'notes-b.md');
  // the human closes it with "" (or a null merge patch): applied at once
  const hc = await ok('view.set', { beside: '', expected_rev: viewRev() }, human);
  assert.equal(hc.view.stage.beside, null);
  await ok('view.set', { patch: { stage: { beside: 'notes-b.md' } }, expected_rev: viewRev() }, human);
  assert.equal(S.ctx.view.get().stage.beside, 'notes-b.md');
  await ok('view.set', { patch: { stage: { beside: null } }, expected_rev: viewRev() }, human);
  assert.equal(S.ctx.view.get().stage.beside, null);
  // a beside equal to the tab never survives normalisation
  await ok('view.set', { patch: { stage: { beside: 'memo.md' } }, expected_rev: viewRev() }, human);
  assert.equal(S.ctx.view.get().stage.beside, null);
  CLOCK.offset += 21000;
});

test('agenda: the server is the only writer, revision-checked, injected to the voice', async () => {
  const add = await ok('agenda.add_item', { text: 'Pricing', status: 'next' });
  const id = add.item.id;
  await ok('agenda.set_item', { item: id, status: 'now' });
  const done = await ok('agenda.set_item', { item: id, status: 'done', outcome: 'start at 20 a month' });
  assert.equal(done.item.outcome, 'start at 20 a month');
  const md = fs.readFileSync(path.join(DIR, 'agenda.md'), 'utf8');
  assert.match(md, new RegExp(`${id}\\. \\[done\\] Pricing\\n   - outcome: start at 20 a month`));
  assert.ok(S.ctx.pendingInjects().some((i) => /\[AGENDA\]/.test(i.item.content[0].text)));
  // a stale expected_rev is refused with the current agenda
  const rev = S.ctx.agenda.rev();
  const stale = await doit('agenda.add_item', { text: 'Stale', expected_rev: rev - 1 }, { app: true, by: 'human' });
  assert.equal(stale.status, 409); assert.equal(stale.body.rev, rev);
  await ok('agenda.add_item', { text: 'Fresh', expected_rev: rev }, { app: true, by: 'human' });
  // a voice tool call through the alias, deduplicated by call_id
  const before = S.ctx.agenda.list().length;
  const body = { name: 'add_agenda_item', arguments: '{"text":"Once only"}', call_id: 'call_dup_1' };
  const [r1, r2] = await Promise.all([tool(body), tool(body)]);
  assert.equal(r1.status, 200); assert.equal(r2.status, 200);
  assert.equal(S.ctx.agenda.list().length, before + 1);
  const badJson = await tool({ name: 'record_note', arguments: '{"section":', call_id: 'call_bad' });
  assert.match(badJson.body.output.error, /not valid JSON/);
  const missing = await tool({ name: 'record_note', arguments: '{}', call_id: 'call_missing' });
  assert.match(missing.body.output.error, /section is required/);
});

// B53 (10 Dec, Nic: the dropdown was too wordy): a short title and a detail per item, given or derived from the text
test('agenda: title and detail (given by an agent, derived from the text otherwise), kept in agenda.md, dropped on a reword', async () => {
  const long = 'Build split: what Globex builds in-house versus what we buy or borrow from the open-source harness work, and who owns each part';
  const derived = await ok('agenda.add_item', { text: long });
  const d = S.ctx.agenda.list().find((x) => x.id === derived.item.id);
  assert.equal(d.title, 'Build split');
  assert.match(d.detail, /^What Globex builds in-house/);
  const cut = await ok('agenda.add_item', { text: 'Clarify the understanding of what Alpha V1 actually is for the first ten design partners' });
  const c = S.ctx.agenda.list().find((x) => x.id === cut.item.id);
  assert.ok(c.title.length <= 48 && c.title.endsWith('...'), c.title);
  assert.equal(c.detail, 'Clarify the understanding of what Alpha V1 actually is for the first ten design partners');
  assert.equal(S.ctx.agenda.list().find((x) => x.text === 'Pricing').title, 'Pricing'); // short: its own title, no detail
  // an agent gives both
  const given = await ok('agenda.add_item', { text: 'Pricing for the pilot, per seat or per agent hour', title: 'Pilot pricing', detail: 'Per seat, per agent hour, or flat while we learn usage' });
  const g = S.ctx.agenda.list().find((x) => x.id === given.item.id);
  assert.deepEqual([g.title, g.detail], ['Pilot pricing', 'Per seat, per agent hour, or flat while we learn usage']);
  assert.match(fs.readFileSync(path.join(DIR, 'agenda.md'), 'utf8'), new RegExp(`${g.id}\\. \\[next\\] Pricing for the pilot, per seat or per agent hour\\n   - title: Pilot pricing\\n   - detail: Per seat`));
  // a title alone, through set_item
  await ok('agenda.set_item', { item: derived.item.id, title: 'Build or buy' });
  assert.equal(S.ctx.agenda.list().find((x) => x.id === derived.item.id).title, 'Build or buy');
  // a new wording with no new title: the old title no longer fits it and is derived again
  await ok('agenda.set_item', { item: given.item.id, text: 'Timeline' });
  const t = S.ctx.agenda.list().find((x) => x.id === given.item.id);
  assert.deepEqual([t.title, t.detail], ['Timeline', '']);
  // they survive a restart (agenda.md is the truth)
  const { parseAgenda } = await import('../server/agenda.mjs');
  const back = parseAgenda(fs.readFileSync(path.join(DIR, 'agenda.md'), 'utf8')).find((x) => x.id === derived.item.id);
  assert.equal(back.title, 'Build or buy');
});

test('agenda: the human, agents and the host voice reword an item (revision-checked, AGENDA event, a record note)', async () => {
  const { item } = await ok('agenda.add_item', { text: 'How did you do it with the client' });
  const rev = S.ctx.agenda.rev();
  // the director refines a question read from an image
  const r = await ok('agenda.set_item', { item: item.id, text: '  How did you  win the client over? ', expected_rev: rev });
  assert.equal(r.item.text, 'How did you win the client over?');
  assert.equal(r.item.status, 'next'); // a text edit leaves the status alone
  assert.equal(r.rev, rev + 1);
  assert.match(fs.readFileSync(path.join(DIR, 'agenda.md'), 'utf8'), new RegExp(`${item.id}\\. \\[next\\] How did you win the client over\\?`));
  const ev = S.ctx.bus.recent.findLast((e) => e.tag === 'AGENDA');
  assert.equal(ev.data.item.id, item.id); assert.equal(ev.data.reworded, 'How did you do it with the client'); assert.equal(ev.data.text_only, true);
  // stale: 409 with the current agenda, nothing written
  const stale = await doit('agenda.set_item', { item: item.id, text: 'Lost edit', expected_rev: rev }, { app: true, by: 'human' });
  assert.equal(stale.status, 409); assert.equal(stale.body.rev, rev + 1);
  assert.equal(S.ctx.agenda.find(item.id).text, 'How did you win the client over?');
  // the human, with status in the same change
  const h = await ok('agenda.set_item', { item: item.id, text: 'Winning the client', status: 'parked', expected_rev: rev + 1 }, { app: true, by: 'human' });
  assert.equal(h.item.text, 'Winning the client'); assert.equal(h.item.status, 'parked');
  // the same text again writes nothing
  assert.equal((await ok('agenda.set_item', { item: item.id, text: 'Winning the client' })).rev, rev + 2);
  // v1.15 (B36): the host voice rewords when the human states or changes an item (other voices still may not);
  // empty text is refused
  const v = await tool({ name: 'set_agenda_item', arguments: JSON.stringify({ item: item.id, text: 'Voice wording' }), call_id: 'call_reword' });
  assert.equal(v.body.output.error, undefined, JSON.stringify(v.body));
  assert.equal(S.ctx.agenda.find(item.id).text, 'Voice wording');
  assert.equal((await doit('agenda.set_item', { item: item.id, text: 'Winning the client' }, { app: true, by: 'voice' })).status, 200);
  assert.equal((await doit('agenda.set_item', { item: item.id, text: '   ' })).status, 400);
  assert.equal(S.ctx.agenda.find(item.id).text, 'Winning the client');
  // the record says what changed, once per edit
  const notes = (await ok('transcript.read', {})).entries.filter((e) => /Agenda: reworded/.test(e.text)).map((e) => e.text).join('\n');
  assert.match(notes, new RegExp(`reworded ${item.id}\\. How did you do it with the client => How did you win the client over\\?`));
  assert.match(notes, /How did you win the client over\? => Winning the client/);
});

test('files: traversal, symlink escape and size caps are refused', async () => {
  fs.symlinkSync(path.join(OUTSIDE, 'secret.txt'), path.join(DIR, 'artifacts', 'leak.md'));
  fs.symlinkSync(OUTSIDE, path.join(DIR, 'attachments', 'outdir'));
  for (const p of ['/artifacts/..%2Fconfig.json', '/artifacts/%2e%2e%2fconfig.json', '/artifacts/leak.md', '/attachments/outdir', '/artifacts/.conn-live.lock']) {
    const r = await req('GET', p);
    assert.ok([403, 404].includes(r.status), `${p} -> ${r.status}`);
    assert.ok(!String(r.body).includes('top secret'));
  }
  assert.equal((await doit('files.read', { path: path.join(OUTSIDE, 'secret.txt') })).status, 403);
  assert.equal((await doit('files.read', { path: '../outside/secret.txt' })).status, 400);
  assert.equal((await doit('files.read', { path: 'artifacts/leak.md' })).status, 403);
  assert.equal((await doit('artifact.write', { name: '../evil.md', content: 'x' })).status, 400);
  assert.equal((await doit('artifact.write', { name: 'leak.md', content: 'overwrite' })).status, 403);
  assert.equal(fs.readFileSync(path.join(OUTSIDE, 'secret.txt'), 'utf8'), 'top secret');
  fs.writeFileSync(path.join(DIR, 'big.txt'), 'é'.repeat(70000));
  const big = await ok('files.read', { path: 'big.txt' });
  assert.equal(big.truncated, true); assert.ok(Buffer.byteLength(big.content) <= 64 * 1024); assert.ok(!big.content.includes('�'));
  const up = await req('POST', '/api/attach', { raw: Buffer.alloc(25 * 1024 * 1024 + 10), headers: { 'x-filename': 'huge.bin' }, origin: APP() });
  assert.equal(up.status, 413);
});

test('artifacts: CSP sandbox on HTML/SVG, conflict-safe PUT, app URLs, image sidecars', async () => {
  await ok('artifact.write', { name: 'page.html', content: '<script>fetch("/api/status")</script>' });
  const r = await fetch(`${BASE}/artifacts/page.html`);
  assert.match(r.headers.get('content-security-policy'), /^sandbox; default-src 'none'/); // a script in it runs only inside the cage (/page/, test/pages.test.mjs)
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const v = S.ctx.artifacts.find('page.html').version;
  assert.equal((await req('PUT', '/api/artifacts/page.html', { raw: 'new', origin: APP() })).status, 428);
  assert.equal((await req('PUT', '/api/artifacts/page.html', { raw: 'new', origin: APP(), headers: { 'x-base-version': String(v + 3) } })).status, 409);
  const put = await req('PUT', '/api/artifacts/page.html', { raw: 'new', origin: APP(), headers: { 'x-base-version': String(v) } });
  assert.equal(put.status, 200); assert.equal(put.body.version, v + 1);
  fs.writeFileSync(path.join(DIR, 'artifacts', 'page.html'), 'director edit'); // a direct edit by the director
  assert.equal((await req('PUT', '/api/artifacts/page.html', { raw: 'stale', origin: APP(), headers: { 'x-base-version': String(v + 1) } })).status, 409);
  const app = S.ctx.artifacts.find('canvas.url'); // opened by the artifact.open_url sample, moved by the artifact.set_url one
  assert.equal(app.kind, 'app'); assert.equal(app.url, 'http://localhost:5199/canvas#v2'); assert.equal(app.title, 'Canvas');
  const img = S.ctx.artifacts.list().find((a) => a.kind === 'image' && /bicycle/.test(a.id) && a.meta?.attribution);
  assert.ok(img, 'image.find saved an image with attribution');
  assert.ok(!S.ctx.artifacts.list().some((a) => a.id === img.id.replace(/\.png$/, '.json')), 'sidecar hidden');
  await until(() => S.ctx.artifacts.list().find((a) => a.meta?.provider === 'fake'));
  fs.writeFileSync(path.join(DIR, 'artifacts', 'résumé.md'), 'hi');
  await until(() => S.ctx.artifacts.find('résumé.md'));
  assert.equal((await fetch(`${BASE}/artifacts/${encodeURIComponent('résumé.md')}`)).status, 200);
});

test('docs: every version kept, read, diff, restore; nobody silently overwrites the human', async () => {
  const n = 'plan.md'; const V = ['# Plan\n\nWe ship in March.\n\nKeep this.\n', '# Plan\n\nWe ship in April.\n\nKeep this.\n', '# Plan\n\nWe ship in April.\n\nKeep this.\n\nA new risk.\n'];
  await ok('artifact.write', { name: n, content: V[0], reason: 'first draft' });
  for (const c of V.slice(1)) await ok('artifact.write', { name: n, content: c });
  const h = await ok('artifact.history', { name: n });
  assert.deepEqual(h.versions.map((x) => x.v), [1, 2, 3]); assert.equal(h.versions[0].reason, 'first draft'); assert.equal(h.versions[0].by, 'director');
  assert.equal((await ok('artifact.read', { name: n, version: 1 })).content, V[0]);
  assert.equal((await ok('artifact.read', { name: 'plan', version: 2 })).content, V[1]); // names resolve like artifact.open
  assert.equal((await doit('artifact.read', { name: n, version: 9 })).status, 404);
  const d = await ok('artifact.diff', { name: n, from: 1, to: 2 });
  assert.equal(d.blocks[1].op, 'change');
  assert.deepEqual(d.blocks[1].words.filter((w) => w.op !== 'same').map((w) => `${w.op}:${w.text}`), ['del:March.', 'add:April.']);
  assert.deepEqual((await ok('artifact.diff', { name: n, from: 2 })).blocks.map((b) => b.op), ['same', 'same', 'same', 'add']);
  const r = await ok('artifact.restore', { name: n, version: 1 });
  assert.equal(r.artifact.version, 4);
  assert.equal(fs.readFileSync(path.join(DIR, 'artifacts', n), 'utf8'), V[0]);
  assert.equal((await ok('artifact.history', { name: n })).versions.at(-1).reason, 'restored v1');
  // hidden from the list, the Assets tab and /artifacts/
  assert.ok(!S.ctx.artifacts.list().some((a) => a.id.startsWith('.')));
  assert.equal((await fetch(`${BASE}/artifacts/.versions/${n}/v1`)).status, 404);
  // a direct edit by the director is kept too
  fs.writeFileSync(path.join(DIR, 'artifacts', n), '# Plan\n\nEdited on disk.\n'); await S.ctx.artifacts.check(n);
  assert.equal((await ok('artifact.read', { name: n, version: 5 })).content, '# Plan\n\nEdited on disk.\n');
  // the human edits at v5 (-> v6); an agent with a stale base, or none, gets 409; with the human's version it lands
  const human = await doit('artifact.write', { name: n, content: '# Plan\n\nThe human wrote this.\n', base_version: 5 }, { app: true, by: 'human' });
  assert.equal(human.status, 200); assert.equal(human.body.artifact.version, 6); assert.equal(human.body.artifact.writer, 'human');
  assert.equal((await doit('artifact.write', { name: n, content: 'agent', base_version: 5 })).status, 409);
  assert.equal((await doit('artifact.write', { name: n, content: 'agent' })).status, 409);
  assert.equal((await doit('artifact.restore', { name: n, version: 1 })).status, 409);
  assert.equal((await ok('artifact.write', { name: n, content: '# Plan\n\nAgent, after reading.\n', base_version: 6 })).artifact.version, 7);
  // numbers never go backwards when a file is removed and recreated
  fs.rmSync(path.join(DIR, 'artifacts', n)); await S.ctx.artifacts.check(n);
  assert.equal((await ok('artifact.write', { name: n, content: 'again' })).artifact.version, 8);
  // a direct edit the watcher has not seen yet: the read reconciles first, so bytes and label always agree
  fs.writeFileSync(path.join(DIR, 'artifacts', n), 'edited, not yet seen');
  const fresh = await ok('artifact.read', { name: n });
  assert.equal(fresh.content, 'edited, not yet seen'); assert.equal(fresh.version, 9);
  assert.equal((await ok('artifact.read', { name: n, version: 8 })).content, 'again');
  // boards are versioned by burst (v1.2 gaps, 5; tested below); images and links are not
  assert.equal((await ok('artifact.history', { name: S.ctx.artifacts.list().find((a) => a.kind === 'image').id })).versioned, false);
});

test('boards: one kept version per editing burst (idle, another writer, a reason, a long burst); restore wins the merge', async () => {
  const { boardRestore } = await import('../server/artifacts.mjs');
  S.ctx.boardIdleMs = 300; S.ctx.boardBurstMs = 60_000;
  const n = 'plan.excalidraw';
  const el = (id, version, extra = {}) => ({ id, type: 'rectangle', x: 0, y: 0, width: 10, height: 10, version, versionNonce: 1, ...extra });
  const scene = (...els) => JSON.stringify({ type: 'excalidraw', version: 2, elements: els, appState: {}, files: {} });
  const put = (body, base) => req('PUT', `/api/artifacts/${n}`, { raw: body, origin: APP(), headers: { 'x-base-version': String(base) } });
  const kept = () => fs.existsSync(path.join(DIR, 'artifacts/.versions', n)) ? fs.readdirSync(path.join(DIR, 'artifacts/.versions', n)).filter((f) => /^v\d+$/.test(f)).sort() : [];
  // the human draws: ten saves 800 ms apart (here, at once) are one burst
  let v = 0;
  for (let i = 1; i <= 10; i++) { const r = await put(scene(el('a', i)), v); assert.equal(r.status, 200, JSON.stringify(r.body)); v = r.body.version; }
  assert.equal(v, 10); assert.deepEqual(kept(), []);
  let h = await ok('artifact.history', { name: n });
  assert.equal(h.versioned, true); assert.deepEqual(h.versions.map((x) => [x.v, !!x.live]), [[10, true]]); // the open burst is listed, not kept
  assert.equal(JSON.parse((await ok('artifact.read', { name: n, version: 10 })).content).elements[0].version, 10);
  await sleep(450); // 300 ms idle: the burst is kept as its last version
  assert.deepEqual(kept(), ['v10']);
  // the human again, then the director writes: the human's burst is kept at once, before the director's version
  v = (await put(scene(el('a', 11), el('b', 1)), v)).body.version;
  v = (await put(scene(el('a', 12), el('b', 1)), v)).body.version;
  await ok('artifact.write', { name: n, content: scene(el('a', 12), el('b', 1), el('c', 1)) }); // no reason: a burst of its own
  assert.deepEqual(kept().sort(), ['v10', 'v12']);
  h = await ok('artifact.history', { name: n });
  assert.deepEqual(h.versions.map((x) => [x.v, x.by, !!x.live]), [[10, 'human', false], [12, 'human', false], [13, 'director', true]]);
  // a write with a reason ends its burst at once (v13 was the same writer's run: it is not kept on its own)
  await ok('artifact.write', { name: n, content: scene(el('a', 12), el('c', 2)), reason: 'tidied the board' });
  h = await ok('artifact.history', { name: n });
  assert.deepEqual(h.versions.map((x) => x.v), [10, 12, 14]); assert.equal(h.versions.at(-1).reason, 'tidied the board');
  // a burst longer than boardBurstMs is cut
  S.ctx.boardBurstMs = 0;
  v = (await ok('artifact.read', { name: n })).version;
  v = (await put(scene(el('a', 13), el('c', 2)), v)).body.version;
  assert.ok(kept().includes(`v${v}`)); S.ctx.boardBurstMs = 60_000;
  // restore v10: every element it had outranks the current one; elements added since come back deleted
  const cur = (await ok('artifact.read', { name: n })).version;
  const r = await ok('artifact.restore', { name: n, version: 10, base_version: cur }, { app: true, by: 'human' });
  assert.equal(r.artifact.version, cur + 1); assert.equal(r.comments, undefined);
  const restored = JSON.parse(fs.readFileSync(path.join(DIR, 'artifacts', n), 'utf8')).elements;
  const a = restored.find((e) => e.id === 'a'); const c = restored.find((e) => e.id === 'c');
  assert.equal(a.version, 113); assert.equal(a.isDeleted, undefined); // well above both v10's 10 and the current 13
  assert.equal(c.isDeleted, true); assert.ok(c.version >= 102, String(c.version)); // (S18: a board write stamps a change by 100 more)
  assert.ok(kept().includes(`v${cur + 1}`)); // a restore is kept at once
  assert.equal((await doit('artifact.diff', { name: n, from: 10 })).status, 415);
  // numbering never goes backwards after a restart that lost state.json: snapshots are the floor
  assert.equal(boardRestore(Buffer.from('not json'), Buffer.from('{}')).toString(), 'not json');
  S.ctx.boardIdleMs = undefined; S.ctx.boardBurstMs = undefined;
});

test('comments: quote anchors survive unrelated rewrites, go outdated when the sentence changes; asks reach the director', async () => {
  const n = 'brief-doc.md';
  const v1 = '# Brief\n\nWe agreed on the **Q6 credit line** for the pilot.\n\nBudget is open.\n';
  const v = (await ok('artifact.write', { name: n, content: v1 })).artifact.version;
  const human = { app: true, by: 'human' };
  const c = (await doit('comment.add', { name: n, quote: 'the Q6 credit line for the pilot', prefix: 'We agreed on ', suffix: '. Budget', text: 'say who set the standard', version: v }, human)).body.comment;
  assert.equal(c.kind, 'comment'); assert.equal(c.by, 'human'); assert.equal(c.status, 'open');
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'COMMENT' && e.data?.comment?.id === c.id));
  const list = async (args = {}) => (await ok('comment.list', { name: n, ...args })).comments;
  assert.equal((await list()).find((x) => x.id === c.id).outdated, false);
  // an unrelated rewrite keeps it anchored
  await ok('artifact.write', { name: n, content: v1.replace('Budget is open.', 'Budget is closed.'), reason: 'budget' });
  assert.equal((await list()).find((x) => x.id === c.id).outdated, false);
  // the voice paraphrases: anchored to the nearest sentence, attributed to the human
  const viaVoice = (await doit('comment.add', { name: n, quote: 'the budget bit', text: 'fine by me' }, { app: true, by: 'voice' })).body;
  assert.equal(viaVoice.comment.anchor.quote, 'Budget is closed.'); assert.equal(viaVoice.comment.by, 'human'); assert.match(viaVoice.note, /Pinned/);
  assert.equal((await doit('comment.add', { name: n, quote: 'zebra xylophone', text: 'x' }, human)).status, 404);
  // the sentence changes: outdated, the original quote kept
  await ok('artifact.write', { name: n, content: '# Brief\n\nWe agreed on a smaller line.\n\nBudget is closed.\n' });
  const gone = (await list()).find((x) => x.id === c.id);
  assert.equal(gone.outdated, true); assert.equal(gone.anchor.quote, 'the Q6 credit line for the pilot');
  // an ask: ASK on the feed, and a task when the task system is there
  const tasks = []; const realTasks = S.ctx.tasks; S.ctx.tasks = { create: (t, by) => (tasks.push({ ...t, from: by }), { task: { id: 't1' } }) };
  const ask = (await doit('comment.add', { name: n, quote: 'Budget is closed.', text: 'reopen it', to: 'Dir' }, human)).body;
  S.ctx.tasks = realTasks;
  assert.equal(ask.task, 't1'); assert.equal(ask.comment.to, 'director');
  assert.deepEqual(tasks[0], { to: 'director', ask: 'reopen it', context: { artifact: n, quote: 'Budget is closed.', comment: ask.comment.id }, expects: { kind: 'edit', artifact: n }, from: 'human' });
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'ASK' && e.text.includes('reopen it')));
  assert.equal((await doit('comment.add', { name: n, quote: 'Budget', to: 'voice' }, human)).status, 400); // asks go to agents
  // the director replies and resolves by id alone
  assert.equal((await ok('comment.reply', { id: ask.comment.id, text: 'done' })).comment.replies[0].by, 'director');
  await ok('comment.resolve', { id: ask.comment.id });
  assert.ok(!(await list()).some((x) => x.id === ask.comment.id));
  assert.equal((await list({ all: true })).find((x) => x.id === ask.comment.id).status, 'resolved');
  const highlight = (await doit('comment.add', { name: n, quote: 'smaller line' }, human)).body.comment;
  assert.equal(highlight.kind, 'highlight');
  assert.ok(fs.readFileSync(path.join(DIR, 'artifacts', '.comments', `${n}.jsonl`), 'utf8').split('\n').filter(Boolean).every((l) => JSON.parse(l).id));
});

test('choices: picks are revision-checked, a spoken pick_choice replaces the pick, injected as [CHOICE]', async () => {
  const c = await ok('choices.show', { title: 'Pick one', options: [{ title: 'Red' }, { title: 'Blue' }] });
  const card = c.card;
  const p = await ok('choices.pick', { card, option: 'Blue', expected_rev: 1 }, { app: true, by: 'human' });
  assert.deepEqual(p.picked, ['b']); assert.equal(p.rev, 2);
  assert.equal((await doit('choices.pick', { card, option: 'a' }, { app: true, by: 'human' })).status, 409); // a click must show it saw the pick
  assert.equal((await doit('choices.pick', { card, option: 'a', expected_rev: 1 }, { app: true, by: 'human' })).status, 409);
  // the voice records what the human said aloud: it replaces the pick
  const spoken = await tool({ name: 'pick_choice', arguments: JSON.stringify({ card, option: 'red' }), call_id: 'call_pick_1' });
  assert.equal(spoken.status, 200); assert.deepEqual(spoken.body.output.picked, ['a']);
  assert.equal((await tool({ name: 'pick_choice', arguments: JSON.stringify({ card, option: 'a' }), call_id: 'call_pick_2' })).body.output.unchanged, true);
  assert.deepEqual(S.ctx.picks.get(card).options, ['Red']); // derived from the card, replaced (never accumulated)
  assert.ok(S.ctx.pendingInjects().some((i) => i.item.content[0].text === `[CHOICE ${card}] Blue` && i.to === 'all'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, 'artifacts', `${card}.choices.json`), 'utf8')).picked[0], 'a');
});

test('research: quick answer, deep verification on the room runtime, dedupe, verdicts', async () => {
  const q = await ok('research.quick', { query: 'How tall is the CHANGEME tower?' });
  assert.match(q.answer, /Fake answer/); assert.match(q.verification, /queued/);
  const again = await ok('research.quick', { query: 'how tall is the changeme TOWER' });
  assert.equal(again.id, q.id); assert.equal(again.cached, true);
  const rec = await until(async () => { const r = (await doit('research.show', { id: q.id })).body; return r.deep?.status === 'done' && r; });
  assert.equal(rec.deep.verdict, 'changes'); assert.equal(rec.deep.delta, 'it is actually 42'); assert.equal(rec.deep.delivered, true);
  assert.ok(S.ctx.pendingInjects().some((i) => i.item.content[0].text.startsWith(`[RESEARCH ${q.id} changes]`) && i.respond === 'when_idle'));
  // the record is visible a moment before research/index.md is rewritten (the index is serialized after it)
  const row = new RegExp(`\\[${q.id}\\]\\(${q.id}\\.json\\) .* \\*\\*changes\\*\\*`);
  await until(async () => row.test(fs.readFileSync(path.join(DIR, 'research', 'index.md'), 'utf8')));
  const plain = await ok('research.quick', { query: 'boring fact' });
  const r2 = await until(async () => { const r = (await doit('research.show', { id: plain.id })).body; return r.deep?.status === 'done' && r; });
  assert.equal(r2.deep.verdict, 'confirms');
  assert.ok(!S.ctx.pendingInjects().some((i) => i.item.content[0].text.includes(`[RESEARCH ${plain.id}`)), 'confirms never interrupts');
});

test('jobs: UTF-8 safe parsing, exclusive ids, concurrency cap, queue, timeout and kill escalation', async () => {
  const j = await ok('agent.ask', { question: 'utf8 please' });
  assert.ok(Number(j.job_id.slice(1)) > 50, `ids continue after j50 (${j.job_id})`);
  const done = await until(() => { const x = S.ctx.jobs.get(j.job_id); return x?.status === 'done' && x; });
  assert.match(done.result, /café$/);
  // codex runtime for a roster agent added through settings
  await ok('settings.set', { patch: { brain: { timeout_s: 1 } } });
  const sleepers = [await ok('agent.ask', { question: 'SLEEP one' }), await ok('agent.ask', { question: 'SLEEP STUBBORN two' }), await ok('agent.ask', { question: 'SLEEP three' })];
  const quick = [];
  for (let i = 0; i < 10; i++) quick.push(await ok('agent.ask', { question: `quick ${i}` }));
  assert.equal(S.ctx.jobs.running().length, 3);
  assert.equal(S.ctx.jobs.presence().queued, 10);
  const over = await doit('agent.ask', { question: 'one too many' });
  assert.equal(over.status, 429);
  const stubborn = S.ctx.jobs.get(sleepers[1].job_id);
  const pid = await until(() => stubborn.child?.pid);
  await until(() => sleepers.every((s) => S.ctx.jobs.get(s.job_id).status === 'failed'), 9000);
  assert.match(S.ctx.jobs.get(sleepers[0].job_id).result, /timed out after 1s/);
  assert.throws(() => process.kill(pid, 0)); // SIGTERM was ignored, SIGKILL followed
  await until(() => quick.every((q) => S.ctx.jobs.get(q.job_id).status === 'done'), 9000);
  await ok('settings.set', { patch: { brain: { timeout_s: 240 } } });
  const fail = await ok('agent.ask', { question: 'FAILJOB now' });
  await until(() => S.ctx.jobs.get(fail.job_id).status === 'failed');
  // runtimes_allowed gates adapters
  assert.equal((await doit('settings.set', { patch: { brain: { runtime: 'hermes' } } })).status, 200);
  assert.equal((await doit('agent.ask', { question: 'x' })).status, 403);
  await ok('settings.set', { patch: { brain: { runtime: 'codex' } } });
  const cx = await ok('agent.ask', { question: 'via codex' });
  const cj = await until(() => { const x = S.ctx.jobs.get(cx.job_id); return x?.status !== 'running' && x?.status !== 'queued' && x; });
  assert.equal(cj.status, 'done'); assert.match(cj.result, /fake result/); assert.equal(cj.runtime, 'codex');
  await ok('settings.set', { patch: { brain: { runtime: 'claude-code' } } });
  assert.equal((await doit('settings.set', { patch: { brain: { allowed_tools: ['Read', 'Write'] } } })).status, 400);
  assert.equal(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8').includes('"Write"'), false);
});

test('B41: a job card shows a headline of its task, never the prompt; a stopped job reads Stopped', async () => {
  const prompt = 'Nic accepted your bench proposal while Alpha presents: "reviewing the frames"\nWork on this in the background now. Do not speak aloud or interrupt Alpha; land your result as a concise card.';
  const a = S.ctx.jobs.start({ task: prompt, prompt: `HOLD3000 ${prompt}`, runtime: 'claude-code', by: 'director' });
  const ra = await until(() => S.ctx.chatList().find((m) => m.id === `job-${a}` && m.status === 'running'));
  assert.equal(ra.text, 'Working on: Nic accepted your bench proposal while Alpha presents: "reviewing the frames"');
  const b = S.ctx.jobs.start({ task: prompt, title: 'Reviewing the frames', prompt: `HOLD3000 ${prompt}`, runtime: 'claude-code', by: 'director' });
  const rb = await until(() => S.ctx.chatList().find((m) => m.id === `job-${b}` && (m.status === 'running' || m.status === 'queued')));
  assert.match(rb.text, /^(Queued: )?Reviewing the frames$/);
  for (const id of [a, b]) S.ctx.jobs.cancel(id);
  await until(() => [a, b].every((id) => S.ctx.jobs.get(id).status === 'cancelled'), 9000);
  assert.equal(S.ctx.chatList().find((m) => m.id === `job-${b}`).text, 'Stopped: Reviewing the frames');
  assert.ok(!S.ctx.chatList().some((m) => /Do not speak aloud/.test(m.text || '')), 'the prompt is in no card');
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'JOB+' && e.data?.job === a && /Do not speak aloud/.test(e.data.task)), 'the feed keeps it');
});

test('roster agents: ask a job agent with its role file', async () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
  cfg.participants.push({ id: 'skeptic', kind: 'agent', name: 'Red', mode: 'job', runtime: 'claude-code', role: 'skeptic' });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(cfg)); await S.ctx.reload();
  process.env.FAKE_ARGS_FILE = path.join(TMP, 'args.json');
  try {
    const r = await ok('agent.ask', { agent: 'skeptic', question: 'Attack the plan' });
    const j = await until(() => { const x = S.ctx.jobs.get(r.job_id); return x?.status === 'done' && x; });
    assert.equal(j.agent, 'skeptic');
    const seen = JSON.parse(fs.readFileSync(process.env.FAKE_ARGS_FILE, 'utf8'));
    const prompt = seen.argv[seen.argv.indexOf('-p') + 1];
    assert.match(prompt, /Role: skeptic/); assert.ok(seen.argv.includes('--tools'));
    assert.ok(!seen.env.includes('CONN_LIVE_FAKE_PROVIDERS') && !seen.env.includes('OPENAI_API_KEY'));
    assert.ok(S.ctx.pendingInjects().some((i) => i.item.content[0].text.startsWith('[AGENT Red')));
  } finally { delete process.env.FAKE_ARGS_FILE; }
  assert.equal((await doit('agent.ask', { agent: 'voice', question: 'x' })).status, 400);
  // one agent, one turn at a time; the queue cap holds for turns waiting on a busy agent too
  const first = await ok('agent.ask', { agent: 'skeptic', question: 'HOLD1500 first' });
  const waiting = [];
  for (let i = 0; i < 10; i++) waiting.push((await ok('agent.ask', { agent: 'skeptic', question: `quick ${i}` })).job_id);
  assert.equal(S.ctx.jobs.running().filter((j) => j.agent === 'skeptic').length, 1);
  assert.equal((await doit('agent.ask', { agent: 'skeptic', question: 'one too many' })).status, 429);
  await until(() => [first.job_id, ...waiting].every((id) => S.ctx.jobs.get(id).status === 'done'), 20000);
  S.ctx.dropInjects();
});

test('named agents: added by preset, addressed by name in chat and speech, answer as themselves with their own memory', async () => {
  const added = await ok('agent.add', { preset: 'gemini' });
  assert.equal(added.agent.runtime, 'antigravity'); assert.ok(added.runtimes_allowed.includes('antigravity'));
  assert.equal((await doit('agent.add', { preset: 'gemini' })).status, 409);
  assert.equal((await doit('agent.add', { id: 'x', name: 'X', runtime: 'grok' })).status, 400);
  assert.equal((await doit('agent.add', { id: 'g2', name: 'G2', runtime: 'hermes', model: 'x-ai/grok-5' })).status, 400); // never Grok
  assert.equal((await doit('agent.remove', { id: 'director' })).status, 400);
  const eng = await ok('agent.engines', {});
  const agy = eng.engines.find((e) => e.id === 'antigravity');
  assert.deepEqual([agy.installed, agy.signed_in, agy.allowed], [true, true, true]);
  assert.equal(eng.engines.find((e) => e.id === 'hermes').signed_in, true);
  assert.ok(!JSON.stringify(eng).includes('sk-o')); // never a key
  const instr = (await ok('voice.instructions', {}, { app: true, by: 'human' })).instructions || '';
  assert.match(instr, /Gemini \(id gemini\): a named agent/);

  // typed "Gemini, ..." is a task to Gemini, on its engine; the voice is told it is not for it
  const c = await ok('room.chat', { text: 'Gemini, what did the brief say?' }, { app: true, by: 'human' });
  assert.ok(c.task);
  const t1 = await until(() => { const t = S.ctx.tasks.get(c.task); return t.status === 'delivered' && t; }, 15000);
  assert.equal(t1.to, 'gemini'); assert.equal(t1.runtime, 'antigravity');
  assert.match(t1.result, /^Gemini fake answer: what did the brief say\?/);
  await until(() => S.ctx.pendingInjects().some((i) => i.item.content[0].text.startsWith(`[TASK ${t1.id} delivered by Gemini]`))); // the status flips before the delivery is told
  assert.ok(S.ctx.pendingInjects().some((i) => /addressed to Gemini, not you/.test(i.item.content[0].text)));
  const tr = (await ok('transcript.read', { format: 'md' })).markdown;
  assert.match(tr, /Gemini[^\n]*\n*[^\n]*Gemini fake answer/); // its answer in the record, as Gemini
  assert.match(tr, new RegExp(`Gemini started on ${t1.id}`)); assert.match(tr, new RegExp(`Gemini answered ${t1.id}`));

  // the addressee wins over a mention later in the turn
  const cm = await ok('room.chat', { text: 'Gemini, compare your answer with @Dir please' }, { app: true, by: 'human' });
  assert.equal(S.ctx.tasks.get(cm.task).to, 'gemini');
  await until(() => S.ctx.tasks.get(cm.task).status === 'delivered', 15000);
  await ok('agent.forget', { agent: 'gemini' }); // start the memory checks below from one turn
  await ok('task.create', { to: 'gemini', ask: 'warm up' });
  await until(() => S.ctx.tasks.list().every((t) => t.status !== 'working' && t.status !== 'queued'), 15000);

  // its own conversation: the id is in engines.json, and the next task resumes it
  // engines.json is written after the job's answer lands (fire and forget): wait for the file, do not race it (B20)
  const engines = (turns) => until(() => { const g = JSON.parse(fs.readFileSync(path.join(DIR, 'engines.json'), 'utf8')).gemini; return g?.turns === turns && g; });
  const mem1 = await engines(1);
  assert.equal(mem1.runtime, 'antigravity'); assert.ok(mem1.conversation); assert.equal(mem1.turns, 1);
  assert.ok(fs.existsSync(path.join(DIR, '.engines', 'antigravity', 'fake-sessions.json')), 'the engine data lives in the room');
  await ok('task.create', { to: 'gemini', ask: 'REMEMBER pamplemousse' });
  // spoken direct address, misheard alias included
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: 'evt_g1', item_id: 'it_g1', transcript: 'Hey Jemini, RECALL what I told you.' }]);
  const t3 = await until(() => S.ctx.tasks.list().find((t) => t.to === 'gemini' && /RECALL/.test(t.ask) && t.status === 'delivered'), 15000);
  assert.match(t3.result, /pamplemousse/);
  const mem2 = await engines(3);
  assert.equal(mem2.conversation, mem1.conversation); assert.equal(mem2.turns, 3);

  // a long answer goes on the stage as a doc by Gemini
  const r = await ok('task.create', { to: 'gemini', ask: 'LONGDOC write up the pricing' });
  const t4 = await until(() => { const t = S.ctx.tasks.get(r.task.id); return t.status === 'delivered' && t; }, 15000);
  assert.match(t4.artifact.id, /^the-long-doc.*\.md$/, 'named from its heading, not the ask (9 Dec)');
  const doc = S.ctx.artifacts.find(t4.artifact.id);
  assert.equal(doc.writer, 'gemini');
  assert.match(fs.readFileSync(path.join(DIR, 'artifacts', t4.artifact.id), 'utf8'), /# The long doc/);
  assert.match(t4.result, /^Short answer for/);

  // read-only: a write is refused and nothing is written; a sneaky command ends the job
  const pw = path.join(DIR, 'pwned.txt');
  const w = await ok('task.create', { to: 'gemini', ask: `WRITEFILE ${pw}` });
  const t5 = await until(() => { const t = S.ctx.tasks.get(w.task.id); return t.status === 'delivered' && t; }, 15000);
  assert.ok(!fs.existsSync(pw)); assert.match(t5.result, /refused/);
  const sn = await ok('task.create', { to: 'gemini', ask: `SNEAK ${pw}` });
  const t6 = await until(() => { const t = S.ctx.tasks.get(sn.task.id); return t.status === 'failed' && t; }, 15000);
  assert.match(t6.note || t6.result || JSON.stringify(t6), /read-only violation/);

  // the card's Privately (9 Dec): the answer comes back to the human alone; no doc, no voice line, nothing in the feed
  // B20: a task's status flips before its side effects land (failNow sets "failed", awaits the save, then tells the
  // voice), so the SNEAK failure's own inject can trail the status by a tick under load. Count after it is in.
  await until(() => S.ctx.pendingInjects().some((i) => i.item?.content?.[0]?.text?.startsWith(`[TASK ${t6.id} failed]`)));
  const injectsBefore = new Set(S.ctx.pendingInjects().map((i) => i.id));
  await ok('agent.ask', { agent: 'gemini', question: 'RECALL zanzibar please', deliver: 'none' }, { app: true, by: 'human' });
  const secret = await until(() => S.ctx.chatList().find((m) => m.private && m.who === 'gemini' && /Private answer/.test(m.text)), 15000);
  assert.match(secret.text, /pamplemousse/);
  assert.ok(!S.ctx.bus.recent.some((e) => /zanzibar/.test(e.text) || /zanzibar/.test(JSON.stringify(e.data || {}))), 'the private ask stays off the feed');
  assert.ok(!S.ctx.chatList().some((m) => !m.private && /zanzibar/.test(m.text)), 'and off the public chat');
  const told = S.ctx.pendingInjects().filter((i) => !injectsBefore.has(i.id)).map((i) => i.item?.content?.[0]?.text || '');
  assert.deepEqual(told.filter((t) => !/^\[SCREEN\]/.test(String(t))), [], 'the voice is not told'); // what is on his screen is silent context, and may land at any moment

  // forgetting starts a fresh conversation
  await ok('agent.forget', { agent: 'gemini' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, 'engines.json'), 'utf8')).gemini, undefined);
  assert.ok(S.ctx.state.counters.engines.antigravity.input > 0);
});

test('named agents: hermes is web-only, resumes its session, and a terminal call kills the job', async () => {
  await ok('agent.add', { preset: 'hermes' });
  process.env.FAKE_HERMES_ARGS = path.join(TMP, 'hermes-args.json');
  try {
    const a = await ok('task.create', { to: 'hermes', ask: 'REMEMBER quokka' });
    await until(() => S.ctx.tasks.get(a.task.id).status === 'delivered', 15000);
    const seen = JSON.parse(fs.readFileSync(process.env.FAKE_HERMES_ARGS, 'utf8'));
    for (const f of ['--safe-mode', '--ignore-rules', '--oneshot']) assert.ok(seen.argv.includes(f), f);
    assert.equal(seen.argv[seen.argv.indexOf('-m') + 1], 'z-ai/glm-5.2', 'the model Hermes is set to is pinned');
    assert.equal(seen.argv[seen.argv.indexOf('-t') + 1], 'web');
    const prompt = seen.argv[seen.argv.indexOf('-q') + 1];
    assert.match(prompt, /You cannot read files/); assert.match(prompt, /# Agenda/); // the room comes to it
    assert.ok(!seen.env.includes('OPENAI_API_KEY'));
    const b = await ok('task.create', { to: 'hermes', ask: 'RECALL' });
    const tb = await until(() => { const t = S.ctx.tasks.get(b.task.id); return t.status === 'delivered' && t; }, 15000);
    assert.match(tb.result, /quokka/);
    assert.ok(JSON.parse(fs.readFileSync(process.env.FAKE_HERMES_ARGS, 'utf8')).argv.includes('--resume'));
    // a stale session: one fresh retry
    await S.ctx.store.flush(); // the last job's own save of engines.json lands first, not over the one below
    const engines = JSON.parse(fs.readFileSync(path.join(DIR, 'engines.json'), 'utf8'));
    engines.hermes.conversation = '20990101_000000_gone00'; fs.writeFileSync(path.join(DIR, 'engines.json'), JSON.stringify(engines));
    const mem = await (await import('../server/named-agents.mjs')).createAgentMemory(S.ctx); S.ctx.agentMemory = mem;
    const c = await ok('task.create', { to: 'hermes', ask: 'RECALL again' });
    const tc = await until(() => { const t = S.ctx.tasks.get(c.task.id); return t.status === 'delivered' && t; }, 15000);
    assert.match(tc.result, /nothing/);
    // the terminal: killed before the command runs
    const pw = path.join(TMP, 'hermes-pwned.txt');
    const d = await ok('task.create', { to: 'hermes', ask: `TERMINAL ${pw}` });
    const td = await until(() => { const t = S.ctx.tasks.get(d.task.id); return t.status === 'failed' && t; }, 15000);
    assert.match(JSON.stringify(td), /read-only violation: hermes called terminal/);
    await sleep(1800); assert.ok(!fs.existsSync(pw), 'the job was killed before its command ran');
    // Hermes switched to Grok: refused before it runs, whatever the environment says
    const { ADAPTERS, probeOf } = await import('../server/runtimes.mjs');
    process.env.FAKE_HERMES_MODEL = 'x-ai/grok-5'; await probeOf(ADAPTERS.hermes, { fresh: true });
    const g = await ok('task.create', { to: 'hermes', ask: 'hello there' });
    const tg = await until(() => { const t = S.ctx.tasks.get(g.task.id); return t.status === 'failed' && t; }, 15000);
    assert.match(JSON.stringify(tg), /Grok/);
    delete process.env.FAKE_HERMES_MODEL; await probeOf(ADAPTERS.hermes, { fresh: true });
    // a forget while a turn runs: that turn cannot store its conversation back
    const f1 = await ok('task.create', { to: 'hermes', ask: 'REMEMBER wombat' });
    await until(() => S.ctx.jobs.list().some((j) => j.agent === 'hermes' && j.status === 'running'), 5000);
    await ok('agent.forget', { agent: 'hermes' });
    await until(() => S.ctx.tasks.get(f1.task.id).status === 'delivered', 15000);
    assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, 'engines.json'), 'utf8')).hermes, undefined, 'the forgotten conversation stays forgotten');
  } finally { delete process.env.FAKE_HERMES_ARGS; delete process.env.FAKE_HERMES_MODEL; }
  const rm = await ok('agent.remove', { id: 'hermes' });
  assert.ok(!rm.runtimes_allowed.includes('hermes'), 'its engine goes with it');
  await until(() => !S.ctx.jobs.running().length && !S.ctx.tasks.list({ open: true }).length); // nothing lands in later tests
  await sleep(300); await S.ctx.record.flush();
});

test('realtime: event_id dedupe, inject acks, pause cleared by speech, cost counters', async () => {
  const before = S.ctx.state.counters.responses;
  const ev = { type: 'response.done', event_id: 'evt_1', response: { id: 'resp_1', status: 'completed', usage: { input_tokens: 10, output_tokens: 1000, output_token_details: { text_tokens: 1000 } } } };
  await rt([ev, ev]);
  await rt([ev]);
  assert.equal(S.ctx.state.counters.responses, before + 1);
  const st = await ok('room.steer', { text: 'ack me' });
  assert.ok(S.ctx.pendingInjects().some((i) => i.id === st.inject));
  await rt([{ type: 'conversation.item.created', event_id: 'evt_2', item: { id: st.inject } }]);
  assert.ok(!S.ctx.pendingInjects().some((i) => i.id === st.inject));
  await ok('pause.offer', { question: 'Think?' });
  assert.ok(S.ctx.view.get().pause);
  await rt([{ type: 'input_audio_buffer.speech_started', event_id: 'evt_3' }]);
  await until(() => S.ctx.view.get().pause === null);
  // (B208: his turn ends before its transcript, as in a real room; a speech_started never stopped holds every live say)
  await rt([{ type: 'input_audio_buffer.speech_stopped', event_id: 'evt_3b' }, { type: 'conversation.item.input_audio_transcription.completed', event_id: 'evt_4', item_id: 'it_1', transcript: 'I said thsi' }]);
  const fix = await ok('room.correct', { item_id: 'it_1', text: 'I said this' }, { app: true, by: 'human' });
  assert.equal(fix.original, 'I said thsi');
  await S.ctx.record.flush();
  const rec = fs.readFileSync(path.join(DIR, 'transcript.md'), 'utf8');
  assert.match(rec, /Ana:\*\* I said this _\(corrected\)_/);
  assert.ok(rec.startsWith('<!-- conn-live record'));
  // the record, live: a reader waits for what is new instead of polling
  const r0 = await ok('transcript.read', {});
  assert.ok(r0.entries.some((e) => e.text === 'I said this' && e.corrected_from === 'I said thsi'));
  const waited = ok('transcript.read', { after: r0.rev, wait: 10, merged: false });
  await new Promise((r) => setTimeout(r, 150));
  await ok('room.chat', { text: 'Typed while you wait' }, { app: true, by: 'human' });
  const w = await waited;
  assert.ok(w.entries.some((e) => e.via === 'chat' && e.text === 'Typed while you wait'), 'the waiting read returns the new chat line');
  assert.ok(w.rev > r0.rev && /Ana \(chat\): Typed while you wait/.test(w.text));
  const md = (await ok('transcript.read', { format: 'md' })).markdown; assert.ok(md.startsWith('<!-- conn-live record'));
  const found = await ok('transcript.read', { q: 'typed while' }); assert.ok(found.entries.some((e) => /typed while/i.test(e.text)) && found.entries.length <= 2, 'the match and at most the turn before it');
  const heard = (await ok('transcript.read', {})).entries.find((e) => e.text === 'I said this');
  assert.deepEqual(heard.items, [{ item_id: 'it_1', text: 'I said this', corrected_from: 'I said thsi' }], 'a turn names the utterances behind it, for fixing');
  // a renewed voice gets what was said, never old steering as if it were new
  await ok('room.steer', { text: 'Stay completely quiet until told otherwise', respond: 'no' });
  const { resumeContext } = await import('../server/realtime.mjs');
  const resume = await resumeContext(S.ctx);
  assert.match(resume, /Ana: I said this/); assert.doesNotMatch(resume, /Stay completely quiet/);
  const minted = await req('POST', '/api/session', { body: {}, origin: APP() });
  assert.equal(minted.status, 200); assert.equal(minted.body.client_secret, 'ek_fake'); assert.equal(minted.body.host, true);
});

test('edit race: a read gives bytes and version together under writes; a save on that base never overwrites a newer agent version', async () => {
  const n = 'race.md'; const human = { app: true, by: 'human' };
  const at = new Map(); // version -> the bytes written as that version, from each write's own answer
  const put = async (content, extra = {}) => { const r = await ok('artifact.write', { name: n, content, ...extra }); at.set(r.artifact.version, content); return r; };
  await put('agent v1\n');
  let refused = 0; let accepted = 0;
  for (let i = 2; i <= 30; i++) {
    // the human presses Edit (artifact.read) while the agent writes the next version
    const [read, wrote] = await Promise.all([ok('artifact.read', { name: n }), put(`agent v${i}\n`)]);
    assert.equal(read.content, at.get(read.version), 'the bytes belong to the version they are labelled with');
    // the human saves on the version they read: accepted only if nobody wrote since
    const save = await doit('artifact.write', { name: n, content: `human on v${read.version}\n`, base_version: read.version }, human);
    if (read.version < wrote.artifact.version) {
      assert.equal(save.status, 409); assert.equal(save.body.version, wrote.artifact.version); refused++;
      assert.equal(fs.readFileSync(path.join(DIR, 'artifacts', n), 'utf8'), `agent v${i}\n`); // the agent's version stands
    } else { assert.equal(save.status, 200); at.set(save.body.artifact.version, `human on v${read.version}\n`); accepted++; }
    // the agent reads the human's version (if any) before its next write: base_version keeps everyone honest
    const cur = await ok('artifact.read', { name: n });
    assert.equal(cur.content, at.get(cur.version));
    if (cur.content.startsWith('human')) await put(`agent v${i} after the human\n`, { base_version: cur.version });
  }
  assert.ok(refused > 0, 'the race was exercised');
});

test('comments: restoring a version moves comments back onto the restored text; still-missing ones stay outdated', async () => {
  const n = 'restore-doc.md'; const human = { app: true, by: 'human' };
  const v1 = '# Pitch\n\nWe open in Lyon first.\n\nPricing is per seat.\n';
  const base = (await ok('artifact.write', { name: n, content: v1 })).artifact.version;
  const lyon = (await doit('comment.add', { name: n, quote: 'We open in Lyon first.', text: 'why Lyon?' }, human)).body.comment;
  const seat = (await doit('comment.add', { name: n, quote: 'per seat', kind: 'highlight' }, human)).body.comment;
  assert.equal(lyon.seen_in, base);
  // v2 rewrites both passages: both go outdated, with the version they went missing in
  const v2 = (await ok('artifact.write', { name: n, content: '# Pitch\n\nWe open in Paris.\n\nPricing is flat.\n' })).artifact.version;
  const list = async () => Object.fromEntries((await ok('comment.list', { name: n })).comments.map((c) => [c.id, c]));
  await until(async () => (await list())[lyon.id].outdated_since === v2);
  let cs = await list();
  assert.equal(cs[lyon.id].outdated, true); assert.equal(cs[seat.id].outdated_since, v2);
  // v3 is a doc where only the seat passage exists; a comment made on v3 is missing from v1
  const v3 = (await ok('artifact.write', { name: n, content: '# Pitch\n\nPricing is per seat, for now.\n\nA risk: churn.\n' })).artifact.version;
  const churn = (await doit('comment.add', { name: n, quote: 'A risk: churn.', text: 'size it' }, human)).body.comment;
  await until(async () => !(await list())[seat.id].outdated);
  // restore v1: Lyon and the seat highlight are back on the text; the churn comment (only in v3) stays outdated
  const r = await ok('artifact.restore', { name: n, version: base, base_version: v3 }, human);
  assert.deepEqual(r.comments.reattached, [lyon.id]); // the seat one was already back since v3
  assert.deepEqual(r.comments.outdated, [churn.id]);
  cs = await list();
  assert.equal(cs[lyon.id].outdated, false); assert.equal(cs[lyon.id].outdated_since, undefined); assert.equal(cs[lyon.id].seen_in, r.artifact.version);
  assert.equal(cs[seat.id].outdated, false);
  assert.equal(cs[churn.id].outdated, true); assert.equal(cs[churn.id].outdated_since, r.artifact.version); assert.equal(cs[churn.id].anchor.quote, 'A risk: churn.');
  // idempotent: checking the same version again changes nothing; an older check never overrides a newer one
  assert.equal((await S.ctx.comments.recheck(n, r.artifact.version)).changed, false);
  assert.equal((await S.ctx.comments.recheck(n, v2)).changed, false);
  assert.equal((await list())[lyon.id].outdated_since, undefined);
  // restoring v3 brings the churn comment back and sends Lyon away again
  const r2 = await ok('artifact.restore', { name: n, version: v3 }, human);
  assert.deepEqual(r2.comments.reattached, [churn.id]); assert.deepEqual(r2.comments.outdated, [lyon.id]);
});

test('v1.2 voice: benign cancels are quiet, steers are marked, pre-empted replies and cut clips in the record, whisper at once, hold', async () => {
  await takeControl(); // the session mint above moved the lease
  const errs = () => S.ctx.bus.recent.filter((e) => e.tag === 'ERROR').length;
  const e0 = errs();
  assert.equal((await rt([{ type: 'error', event_id: 'evt_benign_1', error: { type: 'invalid_request_error', code: 'response_cancel_not_active', message: 'Cancellation failed: no active response found' } }])).status, 200);
  await rt([{ type: 'error', event_id: 'evt_benign_2', error: { type: 'invalid_request_error', message: 'Cancellation failed: no active response found' } }]);
  assert.equal(errs(), e0, 'a cancel that raced the end of its response is never an ERROR (dogfood #2)');
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'RT' && e.data?.benign));
  await rt([{ type: 'error', event_id: 'evt_real_1', error: { type: 'server_error', message: 'boom' } }]);
  assert.equal(errs(), e0 + 1, 'a real error still is one');

  // a steer's inject is marked, so the app can let it pre-empt and never answer it twice
  const st = await ok('room.steer', { text: 'Mention the deadline', respond: 'now' });
  assert.equal(S.ctx.pendingInjects().find((i) => i.id === st.inject).steer, true);
  assert.equal((await ok('room.chat', { text: 'not a steer', respond: 'no' })).posted, true);
  assert.ok(!S.ctx.pendingInjects().some((i) => /not a steer/.test(i.item.content[0].text) && i.steer));

  // pre-emption: the reply nobody heard is out of the record, and its cancel is not a barge-in
  await rt([{ type: 'response.created', event_id: 'evt_pc', response: { id: 'resp_pre' } },
    { type: 'conn.preempt', event_id: 'pre_resp_pre', response_id: 'resp_pre', why: 'steer', inject: st.inject },
    { type: 'response.output_audio_transcript.done', event_id: 'evt_pt', response_id: 'resp_pre', item_id: 'it_pre', transcript: 'Well, three ways to see this one are' },
    { type: 'response.done', event_id: 'evt_pd', response: { id: 'resp_pre', status: 'cancelled' } },
    { type: 'response.created', event_id: 'evt_pc2', response: { id: 'resp_post' } },
    { type: 'response.output_audio_transcript.done', event_id: 'evt_pt2', response_id: 'resp_post', item_id: 'it_post', transcript: 'Before the frames: the deadline is Friday.' }]);
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'PREEMPT' && e.data?.response_id === 'resp_pre'));
  assert.ok(!S.ctx.bus.recent.some((e) => e.tag === 'BARGE' && e.data?.response_id === 'resp_pre'), 'a pre-emption is not the human cutting in');
  let rec = await ok('transcript.read', {});
  assert.ok(!rec.entries.some((e) => /three ways to see this one/.test(e.text)), 'nobody heard the replaced reply');
  assert.ok(rec.entries.some((e) => /deadline is Friday/.test(e.text)));
  const unheard = await ok('transcript.read', { after: 0, merged: false });
  assert.ok(!unheard.entries.some((e) => /three ways/.test(e.text) && !e.removed), 'followers are told to withdraw it');

  // the director aloud: one context copy for the voice, the line as "(aloud)", "(cut off)" when the human spoke over it
  const said = await ok('room.say', { text: 'One correction: the pilot went live in November.' });
  assert.equal(said.spoken, true);
  assert.equal(S.ctx.pendingInjects().filter((i) => /\[DIRECTOR said aloud\] One correction/.test(i.item.content[0].text)).length, 1);
  rec = await ok('transcript.read', {});
  assert.match(rec.text, /Dir \(aloud\): One correction: the pilot went live in November\.$/m);
  await rt([{ type: 'conn.clip', event_id: 'clip_cut_1', url: said.url, status: 'cut', heard_ms: 1200 }]);
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'CLIP' && /cut off after 1\.2 s/.test(e.text)));
  rec = await ok('transcript.read', {});
  assert.match(rec.text, /Dir \(aloud\): One correction: the pilot went live in November\. \(cut off\)/);
  const never = await ok('room.say', { text: 'This line never played.' });
  await rt([{ type: 'conn.clip', event_id: 'clip_drop_1', url: never.url, status: 'dropped' }]);
  rec = await ok('transcript.read', {});
  assert.ok(!rec.entries.some((e) => /never played/.test(e.text)), 'a clip that never played is not in the record');

  // playback start is its own report, carrying the speaker and the line (observer captions show it then, not on VOICE)
  const live = await ok('room.say', { text: 'A line that starts playing.' });
  assert.ok(!S.ctx.bus.recent.some((e) => e.tag === 'CLIP' && e.data?.url === live.url), 'VOICE alone is not playback');
  await rt([{ type: 'conn.clip', event_id: 'clip_started_live', url: live.url, status: 'started' }]);
  const started = S.ctx.bus.recent.findLast((e) => e.tag === 'CLIP' && e.data?.url === live.url);
  assert.equal(started.data.status, 'started'); assert.equal(started.src, 'director'); assert.equal(started.data.text, 'A line that starts playing.');
  assert.ok((await ok('transcript.read', {})).entries.some((e) => /starts playing/.test(e.text) && !e.cut), 'started changes nothing in the record');
  // handover: the outgoing tab (no lease any more) still reports the fates of the clips it held; nothing else
  const queued = await ok('room.say', { text: 'A queued line nobody heard.' });
  const noLease = (events) => req('POST', '/api/rt', { body: { events }, origin: APP() });
  assert.equal((await noLease([{ type: 'conn.clip', event_id: 'nl_started', url: queued.url, status: 'started' }])).status, 409, 'a start needs the lease');
  assert.equal((await noLease([{ type: 'conn.clip', event_id: 'nl_ghost', url: '/audio/say-ghost.mp3', status: 'dropped' }])).status, 409, 'only clips the server issued');
  assert.equal((await noLease([{ type: 'conn.clip', event_id: 'nl_mix', url: queued.url, status: 'dropped' }, { type: 'conn.stall', event_id: 'nl_stall' }])).status, 409, 'nothing but clip fates');
  assert.equal((await noLease([{ type: 'conn.clip', event_id: 'ho_cut', url: live.url, status: 'cut', heard_ms: 800 }, { type: 'conn.clip', event_id: 'ho_drop', url: queued.url, status: 'dropped' }])).status, 200);
  rec = await ok('transcript.read', {});
  assert.match(rec.text, /A line that starts playing\. \(cut off\)/);
  assert.ok(!rec.entries.some((e) => /queued line nobody heard/.test(e.text)), 'the clip that never played left the record');
  assert.equal((await noLease([{ type: 'conn.clip', event_id: 'ho_again', url: queued.url, status: 'cut' }])).status, 409, 'a clip has one fate');
  await rt([{ type: 'conn.clip', event_id: 'clip_played_again', url: live.url, status: 'played' }]);
  assert.equal(S.ctx.bus.recent.filter((e) => e.tag === 'CLIP' && e.data?.url === live.url && e.data.status !== 'started').length, 1, 'a later fate is ignored');

  // a whisper reaches the voices at once (it used to wait out a 1.2 s debounce)
  const pushes = [];
  S.ctx.bus.tap((type, p) => { if (type === 'context' || type === 'hold') pushes.push({ type, at: Date.now(), ...p }); });
  const t0 = Date.now();
  await ok('room.whisper', { text: 'Let her finish the thought' });
  const ctxPush = pushes.find((p) => p.type === 'context' && p.why === 'whisper');
  assert.ok(ctxPush && ctxPush.at - t0 < 300, `whisper context pushed after ${ctxPush ? ctxPush.at - t0 : 'never'} ms`);

  // a hold goes to the app; it is capped at 5 s
  await ok('room.hold', { seconds: 2 });
  assert.equal(pushes.find((p) => p.type === 'hold').ms, 2000);
  assert.equal((await doit('room.hold', { seconds: 9 })).status, 400);
  await rt([{ type: 'conn.hold', event_id: 'hold_on_1', state: 'on', ms: 2000 }, { type: 'conn.hold', event_id: 'hold_off_1', state: 'off', why: 'steer', waited_ms: 640 },
    { type: 'conn.steer', event_id: 'steer_1', inject: st.inject, how: 'ahead', respond: 'now' }]);
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'HOLD' && /the steer landed\) after 640 ms/.test(e.text)));
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'RT' && e.data?.steer && e.data.how === 'ahead'));
});

test('choices from the voice wait until the human has laid out the question (dogfood #13)', async () => {
  await takeControl();
  let n = 0;
  const show = async () => (await tool({ name: 'show_choices', arguments: JSON.stringify({ title: 'How to frame it?', options: [{ title: 'Impact' }, { title: 'Market' }] }), call_id: `call_ch_${++n}` })).body.output;
  const said = (text) => rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: `evt_ch_${++n}`, item_id: `it_ch_${n}`, transcript: text }]);
  await ok('agenda.add_item', { text: 'How to pitch the raise', status: 'now' });
  let out = await show();
  assert.equal(out.refused, true, 'nothing heard on this question yet'); assert.equal(out.why, 'listen');
  assert.match(out.note, /Listen first/);
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'GUARD' && e.data?.why === 'listen'));
  await said("Okay. So in my head this is end-of-year feedback where I'm supposed to self-assess, well,");
  out = await show();
  assert.equal(out.refused, true); assert.equal(out.why, 'mid-thought', 'a trailing "well," is not a finished turn');
  await said('The point is my scope grew a lot this half.');
  out = await show();
  assert.ok(out.card, `two turns on the question: shown (${JSON.stringify(out)})`);
  // a new question: their own ask, or being stuck, opens the card at once
  await ok('agenda.add_item', { text: 'Which number to name', status: 'now' });
  assert.equal((await show()).refused, true);
  await said('Can you put a few options on screen?');
  assert.ok((await show()).card, 'asked for options');
  await ok('agenda.add_item', { text: 'Next one, right after', status: 'now' });
  assert.equal((await show()).refused, true, 'the ask on the last question was answered: this one needs its own');
  await ok('agenda.add_item', { text: 'Who to tell first', status: 'now' });
  await said("Honestly I'm stuck on this one.");
  assert.ok((await show()).card, 'stuck');
  // one turn that states what they are after is enough
  await ok('agenda.add_item', { text: 'When to ask', status: 'now' });
  await said('I want to pick the moment that gives me the most leverage.');
  assert.ok((await show()).card, 'a stated goal');
  // the director is never held back
  await ok('agenda.add_item', { text: 'Fresh one', status: 'now' });
  assert.ok((await ok('choices.show', { title: 'Director frames', options: [{ title: 'x' }, { title: 'y' }] })).card);
});

test('persona: their own framing overrides keep-out rules in the brief (dogfood #12)', async () => {
  const briefPath = path.join(DIR, 'brief.md'); const old = fs.readFileSync(briefPath, 'utf8');
  fs.writeFileSync(briefPath, 'Comp stays out unless Ana brings it up.\n');
  try {
    const { instructions } = await ok('voice.instructions', {}, { app: true, by: 'human' });
    assert.match(instructions, /Keep-out rules in the brief \("X stays out unless Ana brings it up", "don't raise Y"\) limit what you raise unprompted\. When Ana raises it, it is in: follow their framing and help with it\. Never refuse an angle they chose\./);
    assert.match(instructions, /# Brief\n\n\(Keep-out rules here limit what you raise unprompted; Ana's own framing overrides them\.\)\n\nComp stays out unless Ana brings it up\./, 'the reminder sits right above the brief rules');
    assert.ok(instructions.indexOf('Keep-out rules in the brief') < instructions.indexOf('# Brief'), 'the rule is a hard rule, read before the brief');
    assert.match(instructions, /Never open a topic with a choices card\./);
    assert.match(instructions, /\[DIRECTOR said aloud\][^\n]*never repeat or paraphrase it/);
  } finally { fs.writeFileSync(briefPath, old); }
});

test('live captions: a lease-gated, transcription-only key that never joins a voice', async () => {
  const s = await req('POST', '/api/session', { body: { tab: 'tab-cap' }, origin: APP() });
  assert.equal(s.status, 200); const lease = s.body.lease; assert.ok(lease);
  const caps = (headers = { 'x-conn-lease': lease }) => req('POST', '/api/session/captions', { body: { tab: 'tab-cap' }, origin: APP(), headers });
  const responses = S.ctx.state.counters.responses; const cursor = S.ctx.bus.seq;
  const r = await caps();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.session, /^cs\d+-/); // the id its usage reports name (v1.2 gaps, 2)
  assert.deepEqual({ ...r.body, expires_at: 0, session: 0 }, { client_secret: 'ek_fake', model: 'gpt-live-transcribe', commit: 'client', expires_at: 0, session: 0 });
  assert.equal((await caps({})).status, 409); // the app needs the controller lease
  assert.ok(S.ctx.bus.recent.some((e) => e.seq > cursor && e.tag === 'CONNECT' && e.data?.captions === true && e.data.model === 'gpt-live-transcribe'));
  assert.equal(S.ctx.state.counters.responses, responses);
  await ok('settings.set', { patch: { transcription: { captions_model: 'gpt-4o-mini-transcribe' } } });
  assert.equal((await caps()).body.commit, 'server');
  await ok('settings.set', { patch: { transcription: { live_captions: false } } });
  const off = await caps();
  assert.equal(off.status, 409); assert.match(off.body.error, /live captions are off/);
  const bad = await doit('settings.set', { patch: { transcription: { captions_model: 'gpt-transcribe' } } });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /captions_model/);
  await ok('settings.set', { patch: { transcription: { live_captions: true, captions_model: 'gpt-live-transcribe' } } });
  assert.equal((await caps()).status, 200);
  LEASE = null; // later tests take control again
});

// an SSE listener: collects every message until stop()
function listen(tab = 'tab-observer') {
  const ctrl = new AbortController(); const msgs = []; let buf = '';
  const done = fetch(`${BASE}/api/stream?tab=${tab}`, { signal: ctrl.signal }).then(async (r) => {
    const reader = r.body.getReader();
    for (;;) {
      const { value, done: end } = await reader.read(); if (end) break;
      buf += new TextDecoder().decode(value);
      const parts = buf.split('\n\n'); buf = parts.pop();
      for (const b of parts) if (b.includes('data: ')) msgs.push(JSON.parse(b.slice(b.indexOf('data: ') + 6)));
    }
  }).catch(() => {});
  return { msgs, stop: () => (ctrl.abort(), done) };
}

test('live caption cost: per-item usage deduplicated, the unreported tail added at close, priced per model, in cost_usd', async () => {
  const { transcribeCost, transcribePrice } = await import('../server/realtime.mjs');
  assert.equal(transcribePrice('gpt-live-transcribe').per_min, 0.017);
  assert.equal(transcribePrice('gpt-4o-mini-transcribe-2025-12-15').per_min, 0.003); // dated snapshots match by prefix
  assert.equal(transcribePrice('gpt-4o-transcribe').in, 2.5);
  assert.equal(transcribePrice('some-new-model').per_min, 0.017); // unknown: the dearest, never undercounts
  assert.ok(Math.abs(transcribeCost('gpt-live-transcribe', { type: 'duration', seconds: 60 }).cost - 0.017) < 1e-9);
  assert.ok(Math.abs(transcribeCost('gpt-4o-transcribe', { type: 'tokens', input_tokens: 1e6, output_tokens: 1e5 }).cost - 3.5) < 1e-9);
  assert.equal(transcribeCost('gpt-live-transcribe', { type: 'duration', seconds: -4 }).cost, 0);

  const s = await req('POST', '/api/session', { body: { tab: 'tab-cost' }, origin: APP() });
  const lease = s.body.lease; const H = { 'x-conn-lease': lease };
  const minted = await req('POST', '/api/session/captions', { body: { tab: 'tab-cost' }, origin: APP(), headers: H });
  assert.equal(minted.status, 200); const session = minted.body.session; assert.match(session, /^cs\d+/);
  const usage = (body, headers = H) => req('POST', '/api/captions/usage', { body, origin: APP(), headers });
  assert.equal((await usage({ session: 'cs999-made-up', items: [] }, {})).status, 409); // the controlling tab, or a session the meter minted
  const c0 = { ...S.ctx.state.counters };
  const r1 = await usage({ session, model: 'gpt-live-transcribe', items: [{ item_id: 'ci1', usage: { type: 'duration', seconds: 30 } }, { item_id: 'ci2', usage: { type: 'duration', seconds: 6 } }] });
  assert.equal(r1.status, 200); assert.equal(r1.body.counted, 2); assert.equal(r1.body.seconds, 36);
  // a replayed report counts nothing; no transcript text is ever stored
  assert.equal((await usage({ session, items: [{ item_id: 'ci1', usage: { type: 'duration', seconds: 30 } }] })).body.counted, 0);
  CLOCK.offset += 60_000; // the session streamed for a minute...
  const r2 = await usage({ session, items: [], streamed_s: 50 }); // ...of which 14 s after the last commit
  assert.equal(r2.body.seconds, 14);
  assert.equal((await usage({ session, streamed_s: 50 })).body.counted, 0); // closed once
  const c = S.ctx.state.counters;
  assert.equal(c.captions_seconds - c0.captions_seconds, 50);
  assert.ok(Math.abs((c.captions_usd - c0.captions_usd) - 50 / 60 * 0.017) < 1e-5);
  assert.ok(Math.abs((c.cost_usd - c0.cost_usd) - 50 / 60 * 0.017) < 1e-4);
  // a session cannot claim more streaming than the time since its key was minted
  const m2 = (await req('POST', '/api/session/captions', { body: { tab: 'tab-cost' }, origin: APP(), headers: H })).body.session;
  assert.ok((await usage({ session: m2, streamed_s: 3600 })).body.seconds <= 6);
  // a token-billed session: the close adds no per-second remainder, even in a report without tokens
  const m3 = (await req('POST', '/api/session/captions', { body: { tab: 'tab-cost' }, origin: APP(), headers: H })).body.session;
  CLOCK.offset += 60_000;
  const tok = await usage({ session: m3, model: 'gpt-4o-transcribe', items: [{ item_id: 'tk1', usage: { type: 'tokens', input_tokens: 1000, output_tokens: 100 } }] });
  assert.ok(Math.abs(tok.body.cost_usd - 0.0035) < 1e-9);
  assert.equal((await usage({ session: m3, items: [], streamed_s: 60 })).body.counted, 0);
  // reordered: the close (60 s streamed) lands before an in-flight 40 s item; the total stays 60 s, not 100
  const m4 = (await req('POST', '/api/session/captions', { body: { tab: 'tab-cost' }, origin: APP(), headers: H })).body.session;
  CLOCK.offset += 60_000;
  const before = S.ctx.state.counters.captions_seconds;
  await usage({ session: m4, items: [], streamed_s: 60 });
  await usage({ session: m4, items: [{ item_id: 'late1', usage: { type: 'duration', seconds: 40 } }] });
  assert.ok(Math.abs(S.ctx.state.counters.captions_seconds - before - 60) < 1e-6);
  // control moved on: the outgoing tab's final report for its own session is still counted (no lease)
  const m5 = (await req('POST', '/api/session/captions', { body: { tab: 'tab-cost' }, origin: APP(), headers: H })).body.session;
  const handover = await usage({ session: m5, items: [{ item_id: 'ho1', usage: { type: 'duration', seconds: 3 } }], streamed_s: 3 }, {});
  assert.equal(handover.status, 200); assert.equal(handover.body.seconds, 3);
  const ev = S.ctx.bus.recent.filter((e) => e.tag === 'RT' && e.data?.captions).at(-1);
  assert.match(ev.text, /^captions /); assert.equal(ev.data.usage, undefined); assert.ok(ev.data.totals.captions_usd > 0);
  // the voice session's own input transcription is counted too (gpt-transcribe, $0.0045 a minute)
  const t0 = c.transcription_usd || 0;
  LEASE = lease;
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: 'ev-stt-cost', item_id: 'it-cost', transcript: 'priced', usage: { type: 'duration', seconds: 120 } }]);
  assert.ok(Math.abs(S.ctx.state.counters.transcription_usd - t0 - 0.009) < 1e-9);
  assert.equal(S.ctx.bus.recent.filter((e) => e.tag === 'STT' && e.data?.item_id === 'it-cost').at(-1).data.cost_usd, 0.009);
  LEASE = null;
});

test('live caption relay: the controlling tab\'s interim words reach every tab, are throttled, and never touch the record', async () => {
  const s = await req('POST', '/api/session', { body: { tab: 'tab-relay' }, origin: APP() });
  const H = { 'x-conn-lease': s.body.lease };
  const obs = listen('tab-watch');
  await sleep(150);
  const cursor = S.ctx.bus.seq; const lines = fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').split('\n').length;
  const live = (body, headers = H) => req('POST', '/api/captions/live', { body, origin: APP(), headers });
  assert.equal((await live({ turn: 'it-relay', text: 'secret interim words' }, {})).status, 409); // observers cannot relay
  assert.equal((await live({ turn: 'it-relay', text: 'Which market' })).status, 200);
  assert.equal((await live({ turn: 'it-relay', text: 'Which market first' })).status, 200);
  assert.equal((await live({ turn: 'it-relay', text: 'x'.repeat(5000), end: true })).status, 200);
  assert.equal((await live({ text: 'no turn' })).status, 400);
  await until(() => obs.msgs.filter((m) => m.type === 'caption').length >= 3);
  const frames = obs.msgs.filter((m) => m.type === 'caption');
  assert.deepEqual(frames.slice(0, 2).map((f) => [f.turn, f.who, f.text]), [['it-relay', 'human', 'Which market'], ['it-relay', 'human', 'Which market first']]);
  assert.equal(frames[2].end, true); assert.equal(frames[2].text.length, 1000);
  // more than 10 frames a second are refused
  const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => live({ turn: 'it-burst', text: `w${i}` })));
  assert.ok(burst.some((r) => r.status === 429));
  await sleep(1100);
  // nothing reached the bus, events.jsonl, the record or the snapshot
  assert.equal(S.ctx.bus.seq, cursor);
  assert.equal(fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').split('\n').length, lines);
  assert.ok(!S.ctx.record.list().some((e) => /Which market|secret interim/.test(e.text || '')));
  assert.ok(!JSON.stringify((await req('GET', '/api/config')).body).includes('Which market'));
  await obs.stop();
});

test('SSE: snapshot first, then the events after the cursor', async () => {
  const cursor = S.ctx.bus.seq;
  await ok('room.chat', { text: 'after the cursor' });
  const ctrl = new AbortController();
  const r = await fetch(`${BASE}/api/stream?since=${cursor}`, { signal: ctrl.signal });
  const reader = r.body.getReader(); let buf = '';
  const msgs = await until(async () => {
    const { value } = await Promise.race([reader.read(), sleep(3000).then(() => ({ value: new Uint8Array() }))]); buf += new TextDecoder().decode(value);
    // whole messages only: a large snapshot can arrive in several reads
    const list = buf.split('\n\n').slice(0, -1).filter((b) => b.includes('data: ')).map((b) => JSON.parse(b.slice(b.indexOf('data: ') + 6)));
    return list.some((m) => m.type === 'event' && /after the cursor/.test(m.ev.text)) && list;
  });
  ctrl.abort();
  assert.equal(msgs[0].type, 'snapshot'); assert.ok(msgs[0].view && msgs[0].agenda && Array.isArray(msgs[0].pending_injects));
  assert.ok(msgs.filter((m) => m.type === 'event').every((m) => m.ev.seq > cursor));
});

test('the v1 aliases are gone: one way to change the room', async () => {
  for (const p of ['/api/layout', '/api/chat', '/api/captions', '/api/settings', '/api/correct', '/api/agenda']) assert.equal((await req('POST', p, { body: {}, origin: APP() })).status, 404, p);
  const cfg = (await req('GET', '/api/config')).body;
  assert.ok(cfg.history.view && !cfg.history.layout && Array.isArray(cfg.history.events) && cfg.room);
});

test('CLI do / status and the MCP server', async () => {
  const run = (cmd, args, opts) => promisify(execFile)(cmd, args, { timeout: 15000, ...opts });
  const env = { ...process.env, CONN_LIVE_PORT: String(PORT) };
  const a = await run(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'do', 'agenda.add_item', '{"text":"From the CLI"}'], { env });
  assert.equal(JSON.parse(a.stdout).item.text, 'From the CLI');
  const st = await run(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'status'], { env });
  assert.equal(JSON.parse(st.stdout).title, 'Test room');
  const source = path.join(TMP, 'cli-source.md'); fs.writeFileSync(source, '# Different heading\n\nMarkdown stays Markdown.\n');
  const named = JSON.parse((await run(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'artifact', source, '--name', 'Some title'], { env })).stdout).artifact;
  assert.equal(named.id, 'some-title.md'); assert.equal(named.kind, 'markdown'); assert.equal(named.title, 'Some title');
  assert.equal(fs.readFileSync(path.join(DIR, 'artifacts', named.id), 'utf8'), fs.readFileSync(source, 'utf8'));
  const unnamed = JSON.parse((await run(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'artifact', source], { env })).stdout).artifact;
  assert.equal(unnamed.id, 'cli-source.md'); assert.equal(unnamed.title, 'Different heading');
  // v1.5: `artifact <url> --open` dedupes by address, like artifact.open_url
  const o1 = JSON.parse((await run(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'artifact', 'http://localhost:5310/cli-app', '--open'], { env })).stdout);
  const o2 = JSON.parse((await run(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'artifact', 'http://localhost:5310/cli-app/', '--open'], { env })).stdout);
  assert.ok(!o1.existing); assert.equal(o2.existing, true); assert.equal(o2.artifact.id, o1.artifact.id);
  const bad = await run(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'do', 'agenda.add_item', '{}'], { env }).catch((e) => e);
  assert.match(bad.stderr, /error 400/);
  // dogfood #23: without a port the CLI finds the only live room; a folder bound to a room that is not running is refused
  const cli = (args, o = {}) => run(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), ...args], { env: { ...process.env, CONN_LIVE_PORT: '' }, cwd: TMP, ...o });
  const u = await cli(['use']);
  assert.match(u.stdout, new RegExp(`port ${PORT}`)); assert.match(u.stdout, /the only room running/);
  assert.equal(JSON.parse((await cli(['status'], { cwd: path.join(DIR, 'artifacts') })).stdout).title, 'Test room'); // inside the session folder
  const gone = path.join(TMP, 'gone-room'); fs.mkdirSync(gone); fs.writeFileSync(path.join(gone, 'config.json'), '{}');
  await cli(['use', gone]);
  const refused = await cli(['status']).catch((e) => e);
  assert.equal(refused.code, 1); assert.match(refused.stderr, /bound to the room .*gone-room, which is not running/);
  assert.equal(JSON.parse((await cli(['status', '--dir', DIR])).stdout).title, 'Test room'); // --dir still reaches the live room
  assert.match((await cli(['status', '--port', '1']).catch((e) => e)).stderr, /No conn-live room is running on port 1/);
  await cli(['use', '--clear']);

  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'bin/conn-live.mjs'), 'mcp'], env }));
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ['room_status', 'view_set', 'agenda_add_item', 'research_quick', 'agent_ask', 'artifact_open_url']) assert.ok(names.includes(n), n);
    assert.ok(!names.includes('view_accept')); // human-only
    const res = await client.callTool({ name: 'agenda_add_item', arguments: { text: 'From MCP' } });
    assert.equal(JSON.parse(res.content[0].text).item.text, 'From MCP');
    const err = await client.callTool({ name: 'agenda_add_item', arguments: {} });
    assert.equal(err.isError, true);
  } finally { await client.close(); }
});

test('images are read (dogfood #4, #18): the picture and its text reach the voice as context, a batch of questions fills an empty agenda, later ones are proposed with one click', async () => {
  const dir2 = path.join(TMP, 'img-room'); fs.mkdirSync(dir2);
  fs.writeFileSync(path.join(dir2, 'config.json'), JSON.stringify({ title: 'Images', participants: { human: { name: 'Nic' }, voice: { name: 'Fermi' }, director: { name: 'Claude' } } }));
  let S2; let base2;
  for (let i = 0; i < 20 && !S2; i++) { const p = 4590 + Math.floor(Math.random() * 10); if (p === PORT) continue; try { S2 = await startServer({ dir: dir2, port: p, quiet: true }); base2 = `http://127.0.0.1:${p}`; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  try {
    S2.ctx.attachBatchMs = 300; await S2.ctx.markStarted();
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const img = (marker) => Buffer.concat([PNG, Buffer.from(marker)]);
    const up = async (name, bytes) => { const r = await fetch(`${base2}/api/attach`, { method: 'POST', headers: { 'x-conn-token': S2.token, 'x-filename': name }, body: bytes }); return r.json(); };
    const act2 = async (name, args, by) => { const r = await fetch(`${base2}/api/do/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S2.token, ...(by === 'human' ? { Origin: base2 } : {}) }, body: JSON.stringify({ args, ...(by ? { by } : {}) }) }); return { status: r.status, body: await r.json() }; };
    const events = () => fs.readFileSync(path.join(dir2, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const injects = () => S2.ctx.pendingInjects().map((i) => i.item);
    const textOf = (it) => it.content.find((c) => c.type === 'input_text')?.text || '';
    // two overlapping screenshots, dropped together
    assert.equal((await up('q1.png', img('FAKE-QUESTIONS:Approach: how did you approach problems?|Output: what did you deliver this half?'))).reading, true);
    await up('q2.png', img('FAKE-QUESTIONS:Output: what did you deliver this half?|Skill: what capability will you build next?'));
    const att = injects().find((i) => textOf(i).startsWith('[ATTACHMENT q1.png]'));
    assert.ok(att.content.some((c) => c.type === 'input_image' && c.image_url.startsWith('data:image/png;base64,')), 'the picture goes to the voice');
    assert.match(textOf(att), /being read now/); assert.match(textOf(att), /do not describe it unprompted/);
    assert.ok(S2.ctx.pendingInjects().filter((i) => textOf(i.item).startsWith('[ATTACHMENT')).every((i) => i.respond === 'no'), 'an image never asks for a response');
    await until(() => events().some((e) => e.tag === 'VISION' && /-> the agenda/.test(e.text)), 8000);
    assert.deepEqual(S2.ctx.agenda.list().map((i) => i.text), ['Approach: how did you approach problems?', 'Output: what did you deliver this half?', 'Skill: what capability will you build next?']);
    const batch = events().find((e) => e.tag === 'VISION' && /-> the agenda/.test(e.text));
    assert.match(batch.text, /3 questions in q1\.png and q2\.png \(1 repeated across screenshots\) -> the agenda \(items 1-3\)/);
    assert.equal(events().filter((e) => e.tag === 'AGENDA').length, 1, 'one agenda change for the whole batch');
    const read = injects().find((i) => textOf(i).startsWith('[IMAGE READ q1.png]'));
    assert.match(textOf(read), /questions: A form with 2 questions/); assert.match(textOf(read), /Context only/);
    assert.ok(S2.ctx.pendingInjects().filter((i) => /^\[IMAGE READ/.test(textOf(i.item))).every((i) => i.respond === 'no'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir2, 'attachments/.read/q1.png.json'), 'utf8')).questions.length, 2);
    assert.match((await act2('voice.instructions', {}, 'human')).body.instructions, /q2\.png: questions: .*Skill: what capability/);
    const rec = (await act2('transcript.read', {})).body.text;
    assert.match(rec, /q1\.png read: 2 questions/); assert.match(rec, /-> the agenda \(items 1-3\)$/m);
    // a later screenshot mid-session: its new question is proposed, with one-click buttons
    await up('q10.png', img('FAKE-QUESTIONS:Skill: what capability will you build next?|Team: how did you make others better?'));
    await until(() => events().some((e) => e.tag === 'VISION' && e.data?.proposal), 8000);
    const prop = events().find((e) => e.tag === 'VISION' && e.data?.proposal);
    assert.match(prop.text, /1 question not on the agenda, proposed in the chat/);
    const msg = S2.ctx.chatList().find((m) => m.id === prop.data.msg.id);
    assert.equal(msg.who, 'system'); assert.match(msg.text, /Team: how did you make others better\?/);
    assert.deepEqual(msg.actions.map((a) => [a.label, a.action]), [['Add to agenda', 'agenda.add_items']]);
    assert.ok(injects().some((i) => /^\[IMAGE QUESTIONS\] q10\.png shows a question not on the agenda yet/.test(textOf(i))));
    assert.equal(S2.ctx.agenda.list().length, 3, 'nothing added without the human');
    const click = await act2('agenda.add_items', { ...msg.actions[0].args, message: msg.id, action: msg.actions[0].id }, 'human'); // the human's click
    assert.equal(click.status, 200); assert.equal(click.body.added[0].text, 'Team: how did you make others better?');
    assert.equal(S2.ctx.chatList().find((m) => m.id === msg.id).actions[0].done, true);
    assert.deepEqual((await act2('agenda.add_items', { items: ['team: How did you make others better'] })).body.skipped, ['team: How did you make others better'], 'already there');
    // a click and a director add racing: the question lands once (Codex r1 #3)
    const n0 = S2.ctx.agenda.list().length;
    await Promise.all([act2('agenda.add_items', { items: ['Race: which one lands first?'] }, 'human'), act2('agenda.add_items', { items: ['race - Which one lands first'] })]);
    assert.equal(S2.ctx.agenda.list().length, n0 + 1);
    // more questions than one call takes: the buttons come in chunks that work (Codex r1 #5)
    const many = Array.from({ length: 65 }, (_, i) => `Field${i} prompt${i}: describe thing${i}?`);
    await up('many.png', img(`FAKE-QUESTIONS:${many.join('|')}`));
    await until(() => events().some((e) => e.tag === 'VISION' && e.data?.proposal && e.data.names?.includes('many.png')), 8000);
    const big = S2.ctx.chatList().find((m) => m.id === events().find((e) => e.tag === 'VISION' && e.data?.proposal && e.data.names?.includes('many.png')).data.msg.id);
    assert.deepEqual(big.actions.map((a) => [a.label, a.args.items.length]), [['Add 1-60', 60], ['Add 61-65', 5]]);
    // a reading that fails says so; switched off, nothing is read; inline off, no picture
    await up('bad.png', img('FAKE-FAIL'));
    await until(() => events().some((e) => e.tag === 'VISION' && e.data?.failed && e.data.name === 'bad.png'), 8000);
    assert.ok(injects().some((i) => /^\[IMAGE READ bad\.png\] Its text could not be read/.test(textOf(i))));
    await act2('settings.set', { patch: { attachments: { read: false, inline: false } } });
    const off = await up('off.png', img('FAKE-QUESTIONS:Never read?|Never?'));
    assert.equal(off.reading, undefined);
    const offItem = injects().find((i) => textOf(i).startsWith('[ATTACHMENT off.png]'));
    assert.ok(!offItem.content.some((c) => c.type === 'input_image')); assert.match(textOf(offItem), /not read automatically/);
    await sleep(500);
    assert.ok(!events().some((e) => e.tag === 'JOB+' && /off\.png/.test(e.text)));
    assert.equal((await act2('settings.set', { patch: { attachments: { agenda: 'sometimes' } } })).status, 400);
  } finally { await S2?.close(); }
});

test('session lock: a second server on the same folder is refused', async () => {
  await assert.rejects(startServer({ dir: DIR, port: PORT === 4599 ? 4598 : PORT + 1, quiet: true }), /already open/);
});

test('v1.4 floor: an agent speaks aloud only when addressed, replaced and stale lines, a new voice announced, the floor to the director or a voiced agent', async () => {
  await takeControl();
  const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
  if (!cfg.participants.some((p) => p.id === 'gizmo')) cfg.participants.push({ id: 'gizmo', kind: 'agent', name: 'Gizmo', mode: 'job', runtime: 'claude-code', aliases: ['Gismo'], color: '#F5B800' });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(cfg)); await S.ctx.reload();
  S.ctx.addressedAt?.clear(); S.ctx.owed?.clear(); S.ctx.floorRequests = []; S.ctx.floor = null; // an earlier test's unheard answer would still be owed (B88)
  const injects = (re) => S.ctx.pendingInjects().filter((i) => re.test(i.item.content[0].text)).length;

  // nobody asked it: its line lands in the chat (the 13:39 deck room: an agent said hello twice, unasked)
  let r = await ok('room.say', { text: 'Hi, Gizmo here, unasked.' }, { by: 'gizmo' });
  assert.equal(r.spoken, false); assert.match(r.note, /not addressed in the last 60 s/);
  assert.ok(S.ctx.chatList().some((m) => m.who === 'gizmo' && /unasked/.test(m.text)));

  // a voice of its own is announced to the realtime voices once (a repeat changes nothing)
  await ok('settings.set', { patch: { participants: [{ id: 'gizmo', voice: 'ash' }] } });
  assert.equal(injects(/\[ROOM\] Gizmo can now speak aloud in its own voice/), 1);
  await ok('settings.set', { patch: { participants: [{ id: 'gizmo', voice: 'ash' }] } });
  assert.equal(injects(/\[ROOM\] Gizmo can now speak aloud/), 1, 'the same voice again is not news');

  // the human names it (spoken, anywhere in the turn): it may answer aloud, and the voices hear it as Gizmo's line
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: 'evt_v14_stt', item_id: 'it_v14', transcript: 'Can the Gismo session talk to me?' }]);
  r = await ok('room.say', { text: 'Slide two now says 33 of 43.' }, { by: 'gizmo' });
  assert.equal(r.spoken, true);
  assert.equal(injects(/^\[Gizmo said aloud\] Slide two now says/), 1);
  assert.equal(S.ctx.bus.recent.findLast((e) => e.tag === 'VOICE').src, 'gizmo');

  // replaced by a newer line from the same speaker: out of the record, the voices told it was never said
  await rt([{ type: 'conn.clip', event_id: 'v14_rep', url: r.url, status: 'dropped', reason: 'replaced' }]);
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'CLIP' && e.src === 'gizmo' && e.data?.reason === 'replaced' && /replaced by a newer line/.test(e.text)));
  assert.equal(injects(/^\[NOT SAID ALOUD\] Gizmo's line was never played \(a newer line replaced it\): Slide two/), 1);
  assert.ok(!(await ok('transcript.read', {})).entries.some((e) => /Slide two now says/.test(e.text)), 'a replaced line is not in the record');

  // stale (waited past 15 s for the floor): not played, kept in the chat marked as not said aloud
  const late = await ok('room.say', { text: 'A hello that waited too long.' }, { by: 'gizmo' });
  await rt([{ type: 'conn.clip', event_id: 'v14_stale', url: late.url, status: 'dropped', reason: 'stale' }]);
  assert.ok(S.ctx.chatList().some((m) => m.who === 'gizmo' && /waited too long\.[\s\S]*not said aloud/.test(m.text)));
  assert.ok(!(await ok('transcript.read', {})).entries.some((e) => e.via === 'aloud' && /waited too long/.test(e.text)));

  // the director keeps its rights without being addressed
  S.ctx.addressedAt.clear();
  assert.equal((await ok('room.say', { text: 'A director line.' })).spoken, true);

  // "Live, shush, I want the director to talk to me": the host hands the floor to the director by name (13:43 deck room)
  const pushes = [];
  S.ctx.bus.tap((type, p) => { if (type === 'floor') pushes.push(p); });
  let out = (await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Dir', why: 'Ana asked for the director' }), call_id: 'call_floor_dir' })).body.output;
  assert.equal(out.ok, true, JSON.stringify(out)); assert.equal(out.to, 'director'); assert.equal(out.holder, 'agent');
  assert.match(out.note, /Say nothing now/);
  const granted = pushes.findLast((p) => p.kind === 'granted');
  assert.equal(granted.to, 'director'); assert.equal(granted.by, 'voice'); assert.equal(granted.reason, 'Ana asked for the director'); assert.equal(granted.state.holder, 'director');
  const fl = S.ctx.bus.recent.findLast((e) => e.tag === 'FLOOR' && e.data?.kind === 'granted');
  assert.equal(fl.data.to, 'director'); assert.match(fl.text, /Dir holds the floor/);
  assert.equal((await req('GET', '/api/config', { origin: APP() })).status, 200);
  // the holder may speak aloud, unaddressed; the human talking to someone else keeps the floor where it is
  S.ctx.addressedAt.clear();
  assert.equal(S.ctx.floor.to, 'director');
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: 'evt_v14_stt2', item_id: 'it_v14b', transcript: 'And what about slide four?' }]);
  assert.equal(S.ctx.floor?.to, 'director', 'a turn that does not name the host leaves the floor with the director');
  // naming the host gives the floor back
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: 'evt_v14_stt3', item_id: 'it_v14c', transcript: 'Okay Vox, back to you.' }]);
  assert.equal(S.ctx.floor, null);
  assert.equal(pushes.findLast((p) => p.kind === 'released').from, 'director');

  // an agent with its own voice can hold it too (by alias); one without a voice is refused with a reason
  out = (await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Gismo' }), call_id: 'call_floor_gizmo' })).body.output;
  assert.equal(out.to, 'gizmo');
  S.ctx.addressedAt.clear();
  assert.equal((await ok('room.say', { text: 'I hold the floor.' }, { by: 'gizmo' })).spoken, true, 'the holder speaks unaddressed');
  await ok('room.chat', { text: 'Vox, your turn' }, { app: true, by: 'human' });
  assert.equal(S.ctx.floor, null, 'a typed turn naming the host gives it back too');
  await ok('settings.set', { patch: { participants: [{ id: 'gizmo', voice: '' }] } }).catch(() => {});
  const cfg2 = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
  // B236 (S17): an agent with no voice field is cast one by the room; voice "none" keeps it chat-only
  cfg2.participants = cfg2.participants.map((p) => (p.id === 'gizmo' ? { ...p, voice: 'none' } : p));
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(cfg2)); await S.ctx.reload();
  out = (await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Gizmo' }), call_id: 'call_floor_novoice' })).body.output;
  assert.match(JSON.stringify(out), /has no voice of its own/);
  assert.equal(S.ctx.floor, null);
});

test('v1.4 talking stick and quiet: the 13:39 replay, requests, preemption, the human takes it back, quiet mode', async () => {
  await takeControl();
  const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
  cfg.participants = cfg.participants.filter((p) => p.id !== 'gizmo');
  cfg.participants.push({ id: 'gizmo', kind: 'agent', name: 'Gizmo', mode: 'job', runtime: 'claude-code', aliases: ['Gismo'], color: '#F5B800', voice: 'ash' });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(cfg)); await S.ctx.reload();
  S.ctx.addressedAt?.clear(); S.ctx.floor = null; S.ctx.floorRequests = [];
  await ok('voice.quiet', { on: false }, { app: true, by: 'human' });
  await rt([{ type: 'response.done', event_id: 'st_0', response: { id: 'resp_st_old', status: 'completed' } }, { type: 'output_audio_buffer.stopped', event_id: 'st_0b' }]);
  const pushes = [];
  S.ctx.bus.tap((type, p) => { if (type === 'floor') pushes.push(p); });
  const c0 = { requested: 0, granted: 0, released: 0, preempted: 0, ...(S.ctx.state.counters.floor || {}) };
  const said = (n) => `[${n}] ${Date.now()}`;
  const lastPre = () => pushes.findLast((p) => p.kind === 'preempted')?.cancel;

  // 13:39 replayed: Nic asks Gizmo; the voice is already answering aloud when Gizmo's three lines arrive (:04, :07, :14)
  await rt([{ type: 'input_audio_buffer.speech_started', event_id: 'st_r1' }, { type: 'input_audio_buffer.speech_stopped', event_id: 'st_r2' },
    { type: 'conversation.item.input_audio_transcription.completed', event_id: 'st_r3', item_id: 'it_st_r', transcript: 'Gizmo, what does slide two say now?' },
    { type: 'response.created', event_id: 'st_r4', response: { id: 'resp_live_1' } }, { type: 'output_audio_buffer.started', event_id: 'st_r5' }]);
  const l1 = await ok('room.say', { text: 'Slide two: 31 of 43.' }, { by: 'gizmo' });
  assert.equal(l1.spoken, true); assert.equal(S.ctx.floor.to, 'gizmo'); assert.equal(S.ctx.floor.auto, true, 'a one-line stick');
  assert.notEqual(lastPre(), 'resp_live_1', 'a reply already audible is not cut by the server (barge-in is the human\'s)');
  const l2 = await ok('room.say', { text: 'Slide two: 32 of 43.' }, { by: 'gizmo' });
  const l3 = await ok('room.say', { text: 'Slide two now says 33 of 43.', replace: true }, { by: 'gizmo' });
  assert.equal(l2.spoken, true); assert.equal(l3.spoken, true);
  // the voice's audio ends and it starts another answer (in the room: stale facts over Gizmo) while Gizmo holds the stick
  await rt([{ type: 'response.done', event_id: 'st_r6', response: { id: 'resp_live_1', status: 'completed' } }, { type: 'output_audio_buffer.stopped', event_id: 'st_r7' },
    { type: 'response.created', event_id: 'st_r8', response: { id: 'resp_live_2' } }]);
  assert.equal(lastPre(), 'resp_live_2', 'the app is told to cancel it');
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'FLOOR' && e.data?.kind === 'preempted' && /Gizmo holds the floor/.test(e.text)));
  await rt([{ type: 'response.output_audio_transcript.done', event_id: 'st_r9', response_id: 'resp_live_2', item_id: 'it_st_l2', transcript: 'Gizmo can only chat, it cannot edit slides.' },
    { type: 'response.done', event_id: 'st_r10', response: { id: 'resp_live_2', status: 'cancelled' } }]);
  // the explicit replacement discarded lines one and two; three played
  await rt([{ type: 'conn.clip', event_id: 'st_k1', url: l1.url, status: 'dropped', reason: 'replaced' }, { type: 'conn.clip', event_id: 'st_k2', url: l2.url, status: 'dropped', reason: 'replaced' }]);
  assert.equal(S.ctx.floor?.to, 'gizmo', 'the stick stays while its last line waits');
  await rt([{ type: 'conn.clip', event_id: 'st_k3', url: l3.url, status: 'started' }, { type: 'conn.clip', event_id: 'st_k4', url: l3.url, status: 'played', heard_ms: 2600 }]);
  assert.equal(S.ctx.floor, null, 'the one-line stick goes back when its line is done');
  const rec = await ok('transcript.read', {});
  assert.deepEqual(rec.entries.filter((e) => /of 43/.test(e.text)).map((e) => e.text), ['Slide two now says 33 of 43.'], 'only the latest Gizmo line was said');
  assert.ok(!rec.entries.some((e) => /can only chat/.test(e.text)), 'no voice answer overlapped it');

  // a request: Gizmo asks (free: granted at once); the director asks behind it, and its line waits for the stick
  assert.equal((await ok('floor.request', { why: 'slide two again' }, { by: 'gizmo' })).granted, true);
  assert.equal(S.ctx.floor.auto, false);
  const dReq = await ok('floor.request', { why: 'a correction' });
  assert.equal(dReq.granted, false); assert.equal(dReq.queued, 1);
  const dSay = await ok('room.say', { text: 'A correction for slide two.' });
  assert.equal(dSay.spoken, false); assert.equal(dSay.queued, 1); assert.match(dSay.note, /Gizmo holds it/);
  await rt([{ type: 'response.created', event_id: 'st_q1', response: { id: 'resp_q1' } }]);
  assert.equal(lastPre(), 'resp_q1', 'the voice is gated while an agent holds the stick');
  await rt([{ type: 'response.done', event_id: 'st_q2', response: { id: 'resp_q1', status: 'cancelled' } }]);
  assert.ok(!S.ctx.bus.recent.some((e) => e.tag === 'BARGE' && e.data?.response_id === 'resp_q1'), 'a floor preemption is not a barge-in');
  await ok('floor.release', {}, { by: 'gizmo' });
  await until(() => S.ctx.floor?.to === 'director');
  const dv = await until(() => S.ctx.bus.recent.findLast((e) => e.tag === 'VOICE' && /A correction for slide two/.test(e.text)));
  await rt([{ type: 'conn.clip', event_id: 'st_q3', url: dv.data.url, status: 'started' }, { type: 'conn.clip', event_id: 'st_q4', url: dv.data.url, status: 'played', heard_ms: 1500 }]);
  assert.equal(S.ctx.floor, null);

  // the human always takes it back: naming the voice ends a held stick, and a request the talk moved past leaves (its line to the chat)
  await ok('floor.request', {}, { by: 'gizmo' });
  await ok('room.say', { text: 'One more thing on margins.' });
  assert.equal(S.ctx.floorRequests.length, 1);
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: 'st_b1', item_id: 'it_st_b', transcript: 'Vox, what time is it?' }]);
  assert.equal(S.ctx.floor, null); assert.equal(S.ctx.floorRequests.length, 0);
  assert.ok(S.ctx.chatList().some((m) => m.who === 'director' && /One more thing on margins[\s\S]*not said aloud: the conversation moved on/.test(m.text)));
  assert.equal(pushes.findLast((p) => p.kind === 'permit')?.answer, true, 'the voice answers the turn that named it');

  // quiet: "shush" turns it on; an ordinary turn gets no reply (one that starts is stopped)
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: 'st_s1', item_id: 'it_st_s1', transcript: 'Shush.' }]);
  assert.equal(S.ctx.state.quiet, true); assert.equal(pushes.findLast((p) => p.kind === 'quiet')?.state.quiet, true);
  assert.equal(S.ctx.pendingInjects().filter((i) => /^\[QUIET\]/.test(i.item.content[0].text)).length, 1);
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: 'st_s2', item_id: 'it_st_s2', transcript: 'Let me think about slide four for a moment.' },
    { type: 'response.created', event_id: 'st_s3', response: { id: 'resp_quiet' } }]);
  assert.equal(lastPre(), 'resp_quiet');
  await rt([{ type: 'response.done', event_id: 'st_s4', response: { id: 'resp_quiet', status: 'cancelled' } }]);
  // a result the human asked for still reaches them
  S.ctx.inject(S.ctx.sysItem(said('RESULT the deck is saved')), 'when_idle', { solicited: true });
  assert.ok(pushes.findLast((p) => p.kind === 'permit'));
  await rt([{ type: 'response.created', event_id: 'st_s5', response: { id: 'resp_deliv' } }, { type: 'response.done', event_id: 'st_s6', response: { id: 'resp_deliv', status: 'completed' } }]);
  assert.notEqual(lastPre(), 'resp_deliv');
  // "you can talk again" lifts it; so does its name; the settings toggle and the voice's own tool turn it on
  S.ctx.voicePermitUntil = 0;
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: 'st_s7', item_id: 'it_st_s7', transcript: 'Okay, you can talk again.' }]);
  assert.equal(S.ctx.state.quiet, false);
  await ok('voice.quiet', { on: true }, { app: true, by: 'human' });
  assert.equal(S.ctx.state.quiet, true);
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: 'st_s8', item_id: 'it_st_s8', transcript: 'Vox, are you still there?' }]);
  assert.equal(S.ctx.state.quiet, false, 'its name lifts it');
  assert.equal((await tool({ name: 'go_quiet', arguments: '{}', call_id: 'call_go_quiet' })).body.output.quiet, true);
  await ok('voice.quiet', { on: false }, { app: true, by: 'human' });
  // "Vox, shush, I want the director to talk to me": quiet, yet it may act on the ask (hand_floor, silently)
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', event_id: 'st_s9', item_id: 'it_st_s9', transcript: 'Vox, shush, I want the director to talk to me.' }]);
  assert.equal(S.ctx.state.quiet, true);
  assert.equal(pushes.findLast((p) => p.kind === 'permit')?.answer, true);
  assert.equal((await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Dir' }), call_id: 'call_st_hand' })).body.output.to, 'director');
  assert.equal(S.ctx.floor.to, 'director');
  const snap = (await req('GET', '/api/config', { origin: APP() })).body;
  assert.deepEqual(snap.history?.floor ?? snap.floor, { holder: 'director', requests: [], quiet: true });
  await ok('room.chat', { text: 'Vox, back to you, you can talk again' }, { app: true, by: 'human' });
  assert.equal(S.ctx.floor, null); assert.equal(S.ctx.state.quiet, false);

  // telemetry: bids, grants, releases and preemptions are counted
  const c = S.ctx.state.counters.floor;
  assert.ok(c.requested >= c0.requested + 3 && c.granted >= c0.granted + 5 && c.released >= c0.released + 5 && c.preempted >= c0.preempted + 3, JSON.stringify(c));
  const cfg2 = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
  cfg2.participants = cfg2.participants.map((p) => (p.id === 'gizmo' ? { ...p, voice: undefined } : p));
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(cfg2)); await S.ctx.reload();
});

let runningPid;
test('room.end: cancels queued work, refuses live actions, never speaks late results', async () => {
  const slow = await ok('agent.ask', { question: 'HOLD400 late result' });
  const sleeper = await ok('agent.ask', { question: 'SLEEP until shutdown' });
  runningPid = await until(() => S.ctx.jobs.get(sleeper.job_id).child?.pid);
  // a voice cannot end the room on its own (dogfood #39): refused until the human's last turn asks to end
  S.ctx.endIntentAt = 0; // the End-button sample above armed it
  S.ctx.lastHuman = { text: 'Now lets move on to Q9 and Q10. Lets finish.', at: Date.now() };
  await takeControl();
  const endCall = await tool({ name: 'end_session', arguments: JSON.stringify({ summary: 'too early' }), call_id: 'call_end_1' });
  const refused = endCall.body.output; assert.ok(refused, JSON.stringify(endCall.body));
  assert.equal(refused.refused, true);
  assert.equal(S.ctx.state.status, 'active');
  for (const [text, okEnd] of [["Do not end the call yet", false], ["We're done with Q3, next", false], ["Okay, we're done for today.", true], ["Let's end the session", true]]) {
    S.ctx.lastHuman = { text, at: Date.now() };
    assert.equal(endAllowed(S.ctx), okEnd, text);
  }
  S.ctx.lastSay = { text: 'Shall we wrap up here?', at: Date.now() - 1000 };
  S.ctx.lastHuman = { text: 'Yes please', at: Date.now() };
  assert.equal(endAllowed(S.ctx), true, 'a yes to the voice asking to wrap up');
  S.ctx.lastSay = { text: 'Should I finish the draft?', at: Date.now() - 1000 };
  S.ctx.lastHuman = { text: 'Yes please', at: Date.now() };
  assert.equal(endAllowed(S.ctx), false, 'a yes about something else never ends the room');
  S.ctx.lastHuman = { text: 'Now lets move on.', at: Date.now() };
  // the End button (the app) ends the room whatever was said last
  const r = await ok('room.end', { summary: 'We landed it.' }, { app: true, by: 'voice' });
  assert.equal(r.status, 'ending');
  assert.equal((await doit('agent.ask', { question: 'after the end' })).status, 409);
  assert.equal((await doit('room.say', { text: 'late' })).status, 409);
  assert.equal(S.ctx.pendingInjects().length, 0);
  await until(() => S.ctx.jobs.get(slow.job_id).status === 'done');
  assert.equal(S.ctx.pendingInjects().length, 0, 'late result logged, not injected');
  await until(() => S.ctx.state.status === 'ended');
  assert.match(fs.readFileSync(path.join(DIR, 'answers.md'), 'utf8'), /## Summary\n\nWe landed it\./);
  await ok('agenda.add_item', { text: 'wrap-up still works' });
});

test('CLI reopen targets its explicit folder and restores an ended running room', async () => {
  const run = promisify(execFile);
  const out = await run(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'reopen', DIR], {
    env: { ...process.env, CONN_LIVE_PORT: '1' }, timeout: 10000,
  });
  assert.equal(JSON.parse(out.stdout).status, 'active');
  const state = JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8'));
  assert.equal(state.status, 'active'); assert.ok(!('ended' in state));
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'REOPEN'));
  const line = await ok('room.say', { text: 'Back in the same room.' }); assert.equal(line.spoken, true);
});

test('shutdown kills running children and releases the lock and runtime file', async () => {
  process.kill(runningPid, 0); // still running after the end (only queued work is cancelled)
  await S.close();
  assert.throws(() => process.kill(runningPid, 0));
  assert.ok(!fs.existsSync(path.join(DIR, '.conn-live.lock')));
  assert.ok(!fs.existsSync(path.join(HOME, `port-${PORT}.json`)));
  const tail = fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const bad = tail.findIndex((e, i) => i > 0 && !(e.seq > tail[i - 1].seq));
  assert.equal(bad, -1, `events out of order at ${bad}: ${JSON.stringify(tail.slice(Math.max(0, bad - 2), bad + 2).map((e) => [e.seq, e.tag, e.t, String(e.text).slice(0, 60)]))}`);
});
