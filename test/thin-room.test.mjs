// The thin host, live (contract v1.8; server/thin-room.mjs): the shared state fold, shadow decisions beside Conn,
// live thin mode acting as the host, and the conversational and router hosts left as they were. A real server on a
// port in 4560-4569, a temp session, fake providers (the fake thin brain) and a fake runtime.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-thin-test-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { roomTracker, fastPath, makeBrain, FAKE_COST } = await import('../server/thin-host.mjs');
const { thinModeOf } = await import('../server/thin-room.mjs');
const { shadowReport, extract } = await import('../scripts/host-replay.mjs');
const { mintSession, hostMode, thinTurnSession } = await import('../server/realtime.mjs');

let S; let BASE; let PORT; let LEASE = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(25); } }
async function req(method, p, { body, origin, headers = {} } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(origin ? { Origin: origin } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const APP = () => `http://127.0.0.1:${PORT}`;
const doit = async (name, args = {}, { app = false, by } = {}) => { const r = await req('POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, origin: app ? APP() : undefined, headers: app && LEASE ? { 'x-conn-lease': LEASE } : {} }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body; };
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-thin' }, { app: true, by: 'human' })).lease);
const rt = async (events) => req('POST', '/api/rt', { body: { events }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
let n = 0;
/** one human turn as the app relays it: speech started, stopped, transcript completed */
async function say(text) {
  const item = `item_t${++n}`;
  const t0 = Date.now();
  const r = await rt([{ type: 'input_audio_buffer.speech_started', item_id: item }, { type: 'input_audio_buffer.speech_stopped', item_id: item },
    { type: 'conversation.item.input_audio_transcription.completed', item_id: item, transcript: text, usage: { type: 'duration', seconds: 2 } }]);
  assert.equal(r.status, 200);
  return { item, ms: Date.now() - t0 };
}
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const thinFor = (item) => until(() => events('THIN', (e) => e.data?.turn?.item_id === item)[0]);
const settings = (patch) => doit('settings.set', { patch }, { by: 'human', app: true });

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Thin room', room: { ack: false }, runtimes_allowed: ['claude-code'],
    participants: [
      { id: 'human', kind: 'human', name: 'Nic' },
      { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
      { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code' },
      { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
    ] }));
  for (let i = 0; i < 10; i++) {
    PORT = 4560 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

// ---------- the state builder (shared with the replay harness) ----------
test('state fold: floor, quiet, tasks, clips, stage and talk; the turn joins the lines only after its snapshot', () => {
  const config = { participants: [{ id: 'h', kind: 'human', name: 'Nic' }, { id: 'v', kind: 'voice', name: 'Conn', aliases: ['Con'] },
    { id: 'd', kind: 'agent', mode: 'director', name: 'Claude' }, { id: 'a', kind: 'agent', mode: 'job', name: 'Alpha', aliases: ['Alfa'], voice: 'ash' }] };
  const tr = roomTracker(() => config);
  const ev = (tag, src, text, data) => tr.apply({ tag, src, text, data });
  ev('STT', 'h', 'hello', { text: 'hello' });
  ev('SAY', 'v', 'Hi Nic.');
  ev('FLOOR', 'a', 'Alpha holds the floor', { state: { holder: 'a', quiet: true } });
  ev('TASK', 'h', 't1', { task: { id: 't1', to: 'a', status: 'queued', ask: 'walk me through the deck' } });
  ev('CLIP', 'a', 'started', { status: 'started', text: 'Slide one.' });
  ev('JOB+', 'a', 'j1', { job: 'j1', agent: 'a' });
  ev('LAYOUT', 'system', '', { patch: { stage: { tab: 'deck.md' } } });
  const s = tr.snapshot();
  assert.equal(s.human, 'Nic'); assert.equal(s.host, 'Conn'); assert.deepEqual(s.host_aliases, ['Con']);
  assert.deepEqual(s.crew.map((c) => [c.id, c.director, c.voice]), [['d', true, false], ['a', false, true]]);
  assert.equal(s.floor, 'Alpha'); assert.equal(s.quiet, true); assert.deepEqual(s.speaking, ['Alpha']); assert.deepEqual(s.busy, ['Alpha']);
  assert.equal(s.stage, 'deck.md'); assert.match(s.open_tasks[0], /^t1 -> Alpha \(queued\): walk me through the deck/);
  assert.deepEqual(s.last_lines, ['Nic: hello', 'Conn: Hi Nic.', 'Alpha: Slide one.']);
  ev('CLIP', 'a', 'played', { status: 'played' });
  ev('TASK', 'h', 't1', { task: { id: 't1', to: 'a', status: 'delivered' } });
  ev('STT', 'h', 'next one', { text: 'next one' });
  const s2 = tr.snapshot();
  assert.deepEqual(s2.speaking, []); assert.deepEqual(s2.open_tasks, []); assert.equal(s2.last_lines.at(-1), 'Nic: next one');
});

test('fast path: the hearing check and "Conn, shush" (and "Connsúch") need no model; anything else goes to the brain', async () => {
  const st = { host: 'Conn', host_aliases: ['Con'], crew: [{ id: 'a', name: 'Alpha', aliases: [] }] };
  assert.deepEqual(fastPath('Hey, can you hear me all right?', st), { actions: [], say: 'Yes, I hear you.', rule: 'hearing' });
  assert.equal(fastPath('Conn, shush.', st).actions[0].name, 'go_quiet');
  assert.equal(fastPath('Connsúch.', st).rule, 'shush');
  assert.deepEqual(fastPath('Con, shush, I want Alpha to talk', st).actions.map((a) => a.name), ['go_quiet', 'hand_floor']);
  assert.equal(fastPath('Alpha, walk me through it', st), null);
  assert.equal(fastPath('so the shush button on the page', st), null); // not to the host
  const b = await makeBrain('fake');
  const r = await b.decide({ text: 'Alpha, go' }, { ...st, human: 'Nic' });
  assert.deepEqual(r.actions, [{ name: 'hand_floor', args: { to: 'a' } }]);
  assert.equal(r.cost_usd, FAKE_COST);
});

// ---------- shadow: beside Conn, logged only ----------
test('shadow: one THIN line a turn with the decision, latency and cost; Conn hosts and nothing acts', async () => {
  assert.equal(thinModeOf(S.ctx), 'shadow'); // the default (host.shadow true; offline the fake brain needs no key)
  const before = { ...S.ctx.state.counters };
  const { item } = await say('Alpha, walk me through the deck');
  const th = await thinFor(item);
  assert.equal(th.src, 'system');
  assert.equal(th.data.mode, 'shadow');
  assert.equal(th.data.decision, 'route:alpha');
  assert.equal(th.data.brain, 'fake');
  assert.equal(typeof th.data.ms, 'number');
  assert.ok(th.data.conn && Array.isArray(th.data.conn.tools));
  assert.match(th.text, /^shadow: route:alpha \| \d+ ms ~\$0\.00002 \(fake\) \| Conn so far: nothing$/);
  // the STT line came first, and the THIN line names its turn
  const stt = events('STT', (e) => e.data?.item_id === item)[0];
  assert.ok(stt.seq < th.seq); assert.equal(th.data.turn.seq, stt.seq);
  // nothing acted for the host: no host TOOL, no floor grant from the thin brain
  assert.equal(events('TOOL', (e) => e.src === 'voice').length, 0);
  assert.ok(!events('FLOOR', (e) => e.data?.kind === 'granted' && e.data?.by === 'voice').length);
  // the room's own routing still runs: a named address became a task for Alpha (contract v1.3)
  await until(() => events('TASK', (e) => e.data?.task?.to === 'alpha').length);
  // costs: their own key, and the total
  const c = S.ctx.state.counters;
  assert.equal(c.thin_shadow_turns, before.thin_shadow_turns + 1);
  assert.ok(Math.abs(c.thin_shadow_usd - before.thin_shadow_usd - FAKE_COST) < 1e-9);
  assert.ok(c.cost_usd >= before.cost_usd + FAKE_COST - 1e-9);
  assert.equal(c.thin_host_turns, 0);
});

test('shadow: the hearing check is the rule, not the model; Conn is not made to speak', async () => {
  const { item } = await say('Can you hear me?');
  const th = await thinFor(item);
  assert.equal(th.data.rule, 'hearing'); assert.equal(th.data.say, 'Yes, I hear you.'); assert.equal(th.data.cost_usd, 0);
  await sleep(100);
  assert.equal(events('VOICE', (e) => e.src === 'voice').length, 0);
});

test('shadow never delays the room: a slow brain times out in its own THIN line, a failing one too', async () => {
  S.ctx.thinTimeoutMs = 300;
  try {
    const slow = await say('thin-fake-slow is this thing on');
    assert.ok(slow.ms < 250, `the relay waited ${slow.ms} ms`);
    assert.ok(events('STT', (e) => e.data?.item_id === slow.item).length, 'STT is out before any decision');
    assert.ok(!events('THIN', (e) => e.data?.turn?.item_id === slow.item).length);
    const th = await thinFor(slow.item);
    assert.equal(th.data.decision, 'error'); assert.match(th.data.error, /no decision in 0.3 s/);
    const fail = await say('thin-fake-fail please');
    const th2 = await thinFor(fail.item);
    assert.match(th2.data.error, /fake brain failure/);
    assert.equal(events('ERROR', (e) => /thin host/.test(e.text)).length, 0); // logged in its THIN line, nothing else
  } finally { delete S.ctx.thinTimeoutMs; }
});

test('shadow off (host.shadow false): no THIN lines', async () => {
  await settings({ host: { shadow: false } });
  try {
    assert.equal(thinModeOf(S.ctx), null);
    const { item } = await say('Alpha, one more thing');
    await sleep(150);
    assert.equal(events('THIN', (e) => e.data?.turn?.item_id === item).length, 0);
  } finally { await settings({ host: { shadow: true } }); }
});

test('conversational and router hosts are unchanged: a realtime voice is minted, the thin brain only shadows', async () => {
  const conv = await mintSession(S.ctx);
  assert.equal(conv.mode, 'conversational'); assert.equal(conv.model, 'gpt-realtime-2.1'); assert.equal(conv.max_output_tokens, 'inf');
  assert.equal(S.ctx.hostThin, false);
  await settings({ host: { mode: 'router' } });
  try {
    const r = await mintSession(S.ctx);
    assert.equal(r.mode, 'router'); assert.equal(r.model, 'gpt-realtime-2.1'); assert.ok(Number.isInteger(r.max_output_tokens));
    assert.equal(thinModeOf(S.ctx), 'shadow');
    // Conn's own tool call still runs as before, through /api/tool
    const t = await req('POST', '/api/tool', { body: { name: 'go_quiet', arguments: '{}', call_id: 'c-router-1' }, origin: APP(), headers: { 'x-conn-lease': LEASE } });
    assert.equal(t.status, 200); assert.equal(t.body.output.quiet, true);
    await doit('voice.quiet', { on: false }, { by: 'human', app: true });
    // injects still wait for the realtime host
    const id = S.ctx.inject(S.ctx.sysItem('[ROOM] a fact'), 'no');
    assert.ok(id && S.ctx.pendingInjects().some((m) => m.id === id));
    S.ctx.dropInjects();
  } finally { await settings({ host: { mode: 'conversational' } }); }
});

// ---------- live thin mode: the thin brain is the host ----------
test('thin mode: the session is transcription-only with its own turn detection', async () => {
  await settings({ host: { mode: 'thin' } });
  assert.equal(hostMode(S.ctx.config), 'thin');
  const r = await req('POST', '/api/session', { body: { tab: 'tab-thin', host: true }, origin: APP(), headers: { 'x-conn-lease': LEASE } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.mode, 'thin'); assert.equal(r.body.host, true); assert.equal(r.body.model, 'gpt-transcribe');
  assert.deepEqual(r.body.thin, { model: 'gpt-transcribe', turn_detection: 'semantic_vad', brain: 'fake' });
  if (r.body.lease) LEASE = r.body.lease;
  assert.equal(S.ctx.hostThin, true);
  assert.equal(thinModeOf(S.ctx), 'live');
  assert.match(events('CONNECT').at(-1).text, /Conn: thin host \(no realtime voice\): turns from gpt-transcribe with semantic_vad \(low\), decisions by fake/); // the host voice's eagerness, low by default (B46)
  // the session shape (what the key carries): server_vad on request, and a client-commit model is never the turn source
  const sv = thinTurnSession({ host: { thin_vad: 'server_vad' }, transcription: { model: 'gpt-live-transcribe' } }, { eagerness: 'low' });
  assert.equal(sv.type, 'transcription'); assert.equal(sv.audio.input.transcription.model, 'gpt-transcribe');
  assert.equal(sv.audio.input.turn_detection.type, 'server_vad');
  assert.deepEqual(thinTurnSession({ host: {}, transcription: {} }, { eagerness: 'low' }).audio.input.turn_detection, { type: 'semantic_vad', eagerness: 'low' });
  // nothing reads the host's injects now: they are not queued for it
  assert.equal(S.ctx.inject(S.ctx.sysItem('[ROOM] nobody reads this'), 'no'), null);
  assert.equal(S.ctx.pendingInjects().length, 0);
});

test('thin mode: a named agent gets the floor (as the host\'s own hand_floor), a hearing check is spoken in the host\'s voice', async () => {
  const before = S.ctx.state.counters.thin_host_turns;
  const a = await say('Alpha, walk me through the deck');
  const th = await thinFor(a.item);
  assert.equal(th.src, 'voice'); assert.equal(th.data.mode, 'live'); assert.equal(th.data.decision, 'route:alpha');
  assert.deepEqual(th.data.executed, ['hand_floor: done']);
  const tool = events('TOOL', (e) => e.src === 'voice' && e.data?.tool === 'hand_floor').at(-1);
  assert.equal(tool.data.args.to, 'alpha'); assert.equal(tool.data.channel, 'voice');
  assert.equal(S.ctx.floor?.to, 'alpha');
  assert.equal(S.ctx.state.counters.thin_host_turns, before + 1);
  // while Alpha holds the floor, the hearing check is answered by nobody but the presenter: held
  const h1 = await say('Can you hear me?');
  const th1 = await thinFor(h1.item);
  assert.deepEqual(th1.data.executed, ["say: held (the floor is not the host's)"]);
  // the floor back (Nic names the host), then the hearing check is spoken
  await doit('floor.release', {}, { by: 'alpha' });
  await until(() => !S.ctx.floor);
  const h2 = await say('Can you hear me all right?');
  const th2 = await thinFor(h2.item);
  assert.deepEqual(th2.data.executed, ['say: spoken']);
  const voice = await until(() => events('VOICE', (e) => e.src === 'voice').at(-1));
  assert.equal(voice.text, 'Yes, I hear you.'); assert.match(voice.data.url, /^\/audio\/say-/); assert.equal(voice.data.voice, 'marin');
});

test('thin mode: "Conn, shush" and "Connsúch" turn quiet mode on; direct "Claude, ..." hand-offs still become tasks', async () => {
  const q = await say('Connsúch.');
  const th = await thinFor(q.item);
  assert.equal(th.data.rule, 'shush'); assert.deepEqual(th.data.executed, ['go_quiet: done']);
  assert.ok(S.ctx.quiet);
  await doit('voice.quiet', { on: false }, { by: 'human', app: true });
  const tasksBefore = events('TASK', (e) => e.data?.task?.to === 'director').length;
  const d = await say('Claude, can you draft the summary for the board?');
  await thinFor(d.item);
  await until(() => events('TASK', (e) => e.data?.task?.to === 'director').length > tasksBefore);
});

test('the shadow report pairs each THIN line with what the host did, from events.jsonl', async () => {
  await S.ctx.thinHost.idle();
  await sleep(200); // events.jsonl appends are asynchronous
  const { rows, totals } = shadowReport(DIR);
  assert.equal(totals.turns, extract(DIR).length);
  assert.equal(totals.thin_lines, 9); assert.equal(totals.missing, 1); // the turn with the shadow off
  assert.equal(totals.errors, 2); // the slow and the failing turn above
  const alpha = rows.filter((r) => r.text === 'Alpha, walk me through the deck');
  assert.equal(alpha[0].thin.mode, 'shadow'); assert.equal(alpha[0].thin.decision, 'route:alpha');
  assert.equal(alpha[0].conn.decision, 'silent'); assert.equal(alpha[0].agree, false); // no realtime Conn in this test: it did nothing
  assert.equal(alpha[1].thin.mode, 'live'); assert.deepEqual(alpha[1].thin.executed, ['hand_floor: done']); assert.equal(alpha[1].agree, null);
  const heard = rows.filter((r) => r.text === 'Can you hear me all right?')[0];
  assert.equal(heard.thin.decision, 'ack'); assert.deepEqual(heard.thin.executed, ['say: spoken']);
  assert.equal(totals.shadow_lines, 4); assert.equal(totals.agree, rows.filter((r) => r.agree).length);
  assert.ok(totals.p50_ms !== null && totals.thin_usd > 0);
  // the live fold and the replay fold agree: the state the brain saw is the state the replay rebuilds
  const stt = events('STT', (e) => e.data?.text === 'Alpha, walk me through the deck').at(-1);
  const replay = extract(DIR).find((t) => t.seq === stt.seq);
  assert.equal(replay.state.floor, null); assert.equal(replay.text, 'Alpha, walk me through the deck');
});
