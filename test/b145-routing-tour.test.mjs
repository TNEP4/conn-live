// B145 to B148 (wedding room 3, 15 Dec, 12:02 to 12:30 UTC): routing misses, a director's floor that never came back,
// tour controls that became tasks, and the stage and view around a tour.
// - B146: a stick handed over goes back once its answer is said; a paused tour never stops because the floor is busy.
// - B145: a reply to the agent that just answered is its task; a bare name is a summons.
// - B147: "stop again", "take it away", "continue without me", "be autonomous ... a few seconds after each frame".
// - B148: a canvas tour has its canvas on the stage alone and waits for it; the split closes (null, close, focus, asked);
//   the task a tour answered closes when the tour ends.
// Pure parts and stub players first, then a real room (ports 4870-4879, fake providers, no paid call).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-b145-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const F = await import('../server/floor.mjs');
const { parseControl, asksAutoPace, gapOf, createWalkthrough } = await import('../server/walkthrough.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(10); } }

// ---------- 1. the words (B147) ----------
test('B147: "stop again", "take it away" and the presenter\'s name after a lead-in are tour controls; other uses of the words are not', () => {
  assert.equal(parseControl('Okay, Claude, stop again.', { names: ['Claude'] })?.op, 'pause'); // 12:14:01
  assert.equal(parseControl('All right, now, Wedding, take it away.', { names: ['Wedding'] })?.op, 'resume'); // 12:18:26
  const long = parseControl('Please do it. I\'m asking you kindly. Thank you. All right, now, wedding, take it away.', { names: ['Wedding'] });
  assert.equal(long?.op, 'resume'); assert.match(long.rest, /^Please do it\./); assert.equal(long.asks, true, 'what else he asked is the presenter\'s');
  assert.equal(parseControl('Next again.', { names: ['Wedding'] })?.op, 'next');
  assert.equal(parseControl('Wedding, continue the tour.', { names: ['Wedding'] })?.op, 'resume');
  assert.equal(parseControl('Say that again.', { names: ['Wedding'] })?.op, 'repeat', 'a repeat stays a repeat');
  for (const t of ['Do it again.', 'Try that again.', 'Wedding, take it away and fix the price.', 'Take the header away from the page.', 'We should probably stop here because the canvas is old.', 'I want to stop again later today.'])
    assert.equal(parseControl(t, { names: ['Wedding'] }), null, t);
});

test('B147: "continue without me" and "be autonomous ... full walkthrough" ask for pace auto; a beat after each frame is a gap', () => {
  const yes = ['Okay, continue the tour please without me.', 'I want you to be autonomous. Doing it, full walkthrough and talk through it. And maybe pause for a few seconds after each frame so I can maybe react to it.',
    'continue autonomously and fully through the slide deck, one slide at a time', 'Go on by yourself.'];
  const no = ['Can you continue without me?', "I don't want you to continue on your own.", 'I want the agents to be more autonomous next time.', 'Please don\'t go through it autonomously.', 'The full walkthrough is in the chat.', 'Continue.'];
  for (const t of yes) assert.ok(asksAutoPace(t), t);
  for (const t of no) assert.ok(!asksAutoPace(t), t);
  assert.equal(gapOf('And maybe pause for a few seconds after each frame so I can maybe react to it.'), 3);
  assert.equal(gapOf('Wait 5 seconds between slides.'), 5);
  assert.equal(gapOf('Give me two seconds after each page.'), 2);
  assert.equal(gapOf('Leave a beat after each slide.'), 2);
  assert.equal(gapOf('Wait 90 seconds after each step.'), 30, 'at most 30 s');
  for (const t of ['Pause after each frame.', 'Wait a few seconds.', 'Next.']) assert.equal(gapOf(t), null, t);
});

// ---------- 2. the floor (B146), on a stub room ----------
const PEOPLE0 = [
  { id: 'human', kind: 'human', name: 'Sam' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'orchard', kind: 'agent', mode: 'job', name: 'Orchard', runtime: 'claude-code', voice: 'coral' },
  { id: 'mango', kind: 'agent', mode: 'job', name: 'Mango', runtime: 'codex', voice: 'ash' },
];
const CANVAS = { id: 'garden-canvas.url', kind: 'app', url: 'http://localhost:4811/#/b/site-garden?s=garden' };
function stubRoom(extra = {}) {
  const events = []; const pushes = []; const created = []; const hands = [];
  const ctx = {
    config: { participants: PEOPLE0.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Sam' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE0.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, payload) => pushes.push({ type, ...payload }), clients: new Set(['tab']), recent: [] },
    chatPost: (m) => m, artifacts: { list: () => [CANVAS], find: (x) => (x === CANVAS.id ? CANVAS : null) }, view: { get: () => ({ stage: { tab: CANVAS.id } }) },
    tasks: { create: async (spec, by) => { created.push({ ...spec, by }); return { task: { id: `t${created.length}` } }; }, list: () => [] }, addressOf: () => null,
    handFloor: async (to, why) => { hands.push({ to, why }); },
    inject() {}, sysItem: (x) => x, paintMs: 0, clipWaitMs: 3000, floorWaitMs: 300, wheelMs: 120,
    ...extra,
  };
  return { ctx, events, pushes, created, hands };
}
const released = (r) => r.events.filter((e) => e.tag === 'FLOOR' && e.data?.kind === 'released');

test('B146 (12:07:13 to 12:08:55): a one-line stick the host handed over mid-line goes back when that line has played, or was dropped', () => {
  for (const fate of ['played', 'dropped']) {
    const r = stubRoom(); const ctx = r.ctx;
    F.giveFloor(ctx, 'director', { by: 'director', auto: true }); // its room.say: a one-line stick
    F.onClipIssued(ctx, 'director', '/audio/a.mp3', 'Nic, first routing check.');
    F.giveFloor(ctx, 'director', { by: 'voice', why: 'Nic went on with Claude' }); // the tour's routing hands it over meanwhile
    assert.equal(ctx.floor.auto, false); assert.equal(ctx.floor.handed, true);
    F.onClipFate(ctx, '/audio/a.mp3', fate);
    assert.equal(ctx.floor, null, `the floor came back (${fate})`);
    assert.match(released(r).at(-1).text, /its answer is done/);
  }
});

test('B146: a handed stick stays while its answer is still being prepared, while a tour of its own runs, or once it took it for several lines', () => {
  // a named agent handed the floor says "Give me a second." and its floor task is still at work: it keeps the floor
  const r = stubRoom(); const ctx = r.ctx;
  ctx.tasks.list = () => [{ id: 't1', to: 'mango', floor: { by: 'voice' }, status: 'working', created: new Date().toISOString() }];
  F.giveFloor(ctx, 'mango', { by: 'voice', why: 'Sam asked Mango' });
  F.onClipIssued(ctx, 'mango', '/audio/ack.mp3', 'Give me a second.', { ack: true });
  F.onClipFate(ctx, '/audio/ack.mp3', 'played');
  assert.equal(ctx.floor?.to, 'mango', 'its answer is still coming');
  ctx.tasks.list = () => []; // delivered: its answer plays, then the floor goes back
  F.onClipIssued(ctx, 'mango', '/audio/answer.mp3', 'Yes, it works on a phone.');
  F.onClipFate(ctx, '/audio/answer.mp3', 'played');
  assert.equal(ctx.floor, null);
  // taken for several lines (holdFloor: a room block, a tour): the holder's own, given back by its player
  const r2 = stubRoom(); const c2 = r2.ctx;
  F.giveFloor(c2, 'orchard', { by: 'voice', why: 'Sam asked Orchard' });
  return F.holdFloor(c2, 'orchard', 'its answer').then((ok) => {
    assert.ok(ok); assert.equal(c2.floor.handed, false);
    F.onClipIssued(c2, 'orchard', '/audio/1.mp3', 'First of three lines.');
    F.onClipFate(c2, '/audio/1.mp3', 'played');
    assert.equal(c2.floor?.to, 'orchard', 'its next lines still have the floor');
  });
});

// a stub player on a mock canvas
function stubPlayer(r, answer = () => OK, extra = {}) {
  const issued = []; const sent = []; let n = 0;
  r.ctx.walk = createWalkthrough(r.ctx, {
    render: async () => { await sleep(2); return `/audio/say-${++n}.mp3`; }, clone: async (u) => `${u}-again-${++n}`,
    issue: (by, text, url) => { issued.push({ text, url, at: Date.now() }); F.onClipIssued(r.ctx, by, url); setTimeout(() => F.onClipFate(r.ctx, url, 'played'), 15); },
    show: async (by, x) => { (r.shown ??= []).push(x); return { ok: true }; },
    drive: async (by, steps) => { sent.push({ steps, at: Date.now() }); if (steps[0].do !== 'prepare') await sleep(10); return { ...answer(steps, sent.length), tab: CANVAS.id }; },
    canvasOf: () => ({ id: CANVAS.id, url: CANVAS.url }),
    ...extra,
  });
  return { issued, sent, walk: r.ctx.walk };
}
const OK = { ok: true, visible: true, done: 1, ms: 20, state: {} };
const BEDS = (n) => Array.from({ length: n }, (_, i) => ({ drive: [{ do: 'play', frame: `garden/bed-${i + 1}` }], say: `Bed ${i + 1}.` }));

test('B146 (12:08:08): a tour paused while it waits for a busy floor stays paused (never "stopped, the floor stayed busy"), and plays once he goes on', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r);
  F.giveFloor(r.ctx, 'director', { by: 'director', why: 'held' }); // somebody else holds the floor
  walk.start('orchard', BEDS(2), { pace: 'auto' });
  await sleep(30);
  walk.control('pause', { by: 'human' }); // his question pauses it while it waits
  await until(() => r.events.some((e) => e.tag === 'WALK' && /stays paused/.test(e.text)), 2000);
  assert.equal(walk.state().status, 'paused');
  assert.ok(!r.events.some((e) => e.tag === 'WALK' && /floor stayed busy/.test(e.text)));
  F.releaseFloor(r.ctx, 'done');
  walk.control('resume', { by: 'human' });
  await until(() => issued.length === 2, 3000);
  await until(() => walk.state()?.status === 'done' || !walk.running(), 3000);
});

test('review P1: a stop while a paused tour waits for the floor again holds: no line after the floor frees, and it stays stopped', async () => {
  for (const how of ['granted', 'timeout']) {
    const r = stubRoom(); const { issued, walk } = stubPlayer(r);
    F.giveFloor(r.ctx, 'director', { by: 'director', why: 'held' });
    walk.start('orchard', BEDS(2), { pace: 'auto' });
    await sleep(30);
    walk.control('pause', { by: 'human' });
    await until(() => r.events.some((e) => e.tag === 'WALK' && /stays paused/.test(e.text)), 2000); // its first wait ran out, paused
    walk.control('resume', { by: 'human' }); // it asks for the floor again
    await sleep(40);
    walk.control('stop', { by: 'human' });
    if (how === 'granted') F.releaseFloor(r.ctx, 'done'); // the floor frees while it still waits
    await sleep(how === 'granted' ? 200 : 450);
    assert.equal(issued.length, 0, `${how}: nothing said after the stop`);
    assert.equal(walk.state()?.status ?? walk.last()?.status, 'stopped', how);
  }
});

test('review P2: a gap is never taken from a question or a no; a switch to wait in the beat holds; an explicit wait survives his resume', async () => {
  for (const t of ['Why do you wait five seconds after each slide?', "Don't pause for five seconds between slides.", 'Don’t pause for five seconds between slides.']) assert.equal(gapOf(t), null, t);
  const r = stubRoom(); const { issued, walk } = stubPlayer(r);
  walk.start('orchard', BEDS(3), { pace: 'auto', gap: 0.3 });
  await until(() => issued.length === 1, 2000);
  await sleep(60); // in the beat after step 1
  walk.control('pace', { pace: 'wait', by: 'director' });
  await sleep(400);
  assert.equal(issued.length, 1, 'no next step after a switch to wait'); assert.equal(walk.state().status, 'waiting');
  walk.stop();
  // an auto tour he paused (held), set to wait: his "continue" keeps wait
  const r2 = stubRoom(); const p2 = stubPlayer(r2);
  p2.walk.start('orchard', BEDS(3), { pace: 'auto' });
  await until(() => p2.issued.length === 1, 2000);
  p2.walk.control('pause', { by: 'human' });
  p2.walk.control('pace', { pace: 'wait', by: 'director' });
  p2.walk.control('resume', { by: 'human' });
  assert.equal(p2.walk.state().pace, 'wait');
  p2.walk.stop();
});

test('review P2: a canvas reload in the beat after a line never says that line again', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r);
  walk.start('orchard', BEDS(2), { pace: 'auto', gap: 0.3 });
  await until(() => issued.length === 1, 2000);
  await sleep(60);
  walk.onCanvasReload(CANVAS.id);
  await until(() => issued.length === 2, 2000);
  assert.deepEqual(issued.map((x) => x.text), ['Bed 1.', 'Bed 2.']);
  walk.stop();
});

test('review P2, P3: an explicit floor.request by a handed holder keeps it past its first line; a deleted stage with focus or close beside is no crash', async () => {
  const r = stubRoom(); const ctx = r.ctx;
  F.giveFloor(ctx, 'director', { by: 'voice', why: 'Sam asked Claude' });
  assert.equal(F.requestFloor(ctx, 'director', {}).granted, true);
  F.onClipIssued(ctx, 'director', '/audio/1.mp3', 'First of two.');
  F.onClipFate(ctx, '/audio/1.mp3', 'played');
  assert.equal(ctx.floor?.to, 'director', 'reserved until its floor.release');
});

// ---------- 3. tour pace (B147) and its canvas (B148), on the stub player ----------
test('B147 (12:20:25, 12:20:40): "continue the tour without me" plays on; "pause a few seconds after each frame" sets the beat; the pace op does it for an agent', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r);
  walk.start('orchard', BEDS(4), { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting', 3000);
  assert.equal(walk.onHuman('Okay, continue the tour please without me.'), 'control');
  assert.equal(r.created.length, 0, 'no task');
  assert.equal(walk.state().pace, 'auto');
  await until(() => issued.length >= 2, 3000);
  walk.control('pause', { by: 'human' });
  assert.equal(walk.onHuman('I want you to be autonomous. Doing it, full walkthrough and talk through it. And maybe pause for a few seconds after each frame so I can maybe react to it.'), 'control');
  assert.equal(walk.state().gap_s, 3); assert.equal(walk.state().pace, 'auto'); assert.equal(r.created.length, 0);
  walk.stop();
  // the pace op: an agent (or the human) switches it; gap_s is the beat after each line
  const r2 = stubRoom(); const p2 = stubPlayer(r2);
  p2.walk.start('orchard', BEDS(3), { pace: 'wait' });
  await until(() => p2.walk.state()?.status === 'waiting', 3000);
  const s = p2.walk.control('pace', { pace: 'auto', gap: 0.25, by: 'director' });
  assert.equal(s.pace, 'auto'); assert.equal(s.gap_s, 0.25);
  await until(() => p2.issued.length === 3, 4000);
  assert.ok(p2.issued[2].at - p2.issued[1].at >= 240, `a beat between lines (${p2.issued[2].at - p2.issued[1].at} ms)`);
  assert.throws(() => p2.walk.control('pace', { pace: 'fast' }), /auto/);
  // a turn naming another agent is never the tour's pace ("Mango, continue on your own")
  const r3 = stubRoom(); const p3 = stubPlayer(r3);
  p3.walk.start('orchard', BEDS(3), { pace: 'wait' });
  await until(() => p3.walk.state()?.status === 'waiting', 3000);
  assert.notEqual(p3.walk.onHuman('Mango, continue the research on your own.'), 'control');
  assert.equal(p3.walk.state().pace, 'wait');
  p3.walk.stop();
});

test('B147 (12:14:01): "Okay, Claude, stop again." during Claude\'s tour pauses it and makes no task', async () => {
  const r = stubRoom(); const { walk } = stubPlayer(r);
  walk.start('director', BEDS(3), { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting', 3000);
  walk.control('next', { by: 'human' });
  await sleep(5);
  assert.equal(walk.onHuman('Okay, Claude, stop again.'), 'control');
  assert.equal(walk.state().status, 'paused'); assert.equal(r.created.length, 0);
  walk.stop();
});

test('B148 (12:06:43): step 1 of a canvas tour waits for its canvas to say ready', async () => {
  const r = stubRoom(); let ready = false;
  setTimeout(() => { ready = true; }, 150);
  const { sent, walk } = stubPlayer(r, () => OK, {
    canvasInfo: () => ({ status: ready ? 'ready' : 'connecting', events: [] }),
    canvasReady: async (tab, ms) => { await until(() => ready, ms).catch(() => null); return ready; },
  });
  const t0 = Date.now();
  walk.start('orchard', BEDS(1), { pace: 'auto', canvas: CANVAS.id });
  await until(() => sent.some((x) => x.steps[0].do === 'play'), 3000);
  assert.ok(sent.find((x) => x.steps[0].do === 'play').at - t0 >= 140, 'no play before the canvas is ready');
  assert.ok(r.events.some((e) => e.tag === 'WALK' && /is ready \(\d+ ms\)/.test(e.text)));
  walk.stop();
});

test('B148 (12:22:23): the task a walkthrough answered closes when it ends (or stops); a new tour of the same agent keeps it', async () => {
  const closed = [];
  const r = stubRoom(); r.ctx.tasks.closeHeld = async (by, why, id) => { closed.push({ by, why, id }); return {}; };
  const { walk } = stubPlayer(r);
  const w = walk.start('orchard', BEDS(1).map(({ say }) => ({ say })), { pace: 'auto', task: 't22' });
  await w.done; await sleep(5);
  assert.deepEqual(closed.map((x) => [x.by, x.id]), [['orchard', 't22']]); assert.match(closed[0].why, /gave its walkthrough/);
  // stopped by him: closed too
  const w2 = walk.start('orchard', BEDS(3).map(({ say }) => ({ say })), { pace: 'wait', task: 't23' });
  await until(() => walk.state()?.status === 'waiting', 3000);
  walk.control('stop', { by: 'human' }); await w2.done; await sleep(5);
  assert.equal(closed.at(-1).id, 't23'); assert.match(closed.at(-1).why, /stopped/);
  // replaced by its own new tour: the new one answers the same task
  walk.start('orchard', BEDS(3).map(({ say }) => ({ say })), { pace: 'wait', task: 't24' });
  await until(() => walk.state()?.status === 'waiting', 3000);
  const n = closed.length;
  walk.start('orchard', BEDS(2).map(({ say }) => ({ say })), { pace: 'wait' });
  await sleep(30);
  assert.equal(closed.length, n, 'not closed while its own new tour runs');
  walk.stop(); await sleep(30);
  assert.equal(closed.at(-1).id, 't24');
});

// ---------- 4. a real room ----------
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Sam' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'cedar' },
  { id: 'mango', kind: 'agent', mode: 'job', name: 'Mango', runtime: 'codex', voice: 'ash' },
  { id: 'orchard', kind: 'agent', mode: 'job', name: 'Orchard', runtime: 'claude-code', voice: 'coral' },
];
let S; let BASE; let PORT; let LEASE = null;
async function req(method, p, { body, origin, headers = {} } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(origin ? { Origin: origin } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const APP = () => `http://127.0.0.1:${PORT}`;
const call = (name, args = {}, { app = false, by } = {}) => req('POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, origin: app ? APP() : undefined, headers: app && LEASE ? { 'x-conn-lease': LEASE } : {} });
const doit = async (name, args = {}, o = {}) => { const r = await call(name, args, o); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body; };
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-b145' }, { app: true, by: 'human' })).lease);
const rt = async (evs) => req('POST', '/api/rt', { body: { events: evs }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const fate = (url, status = 'played') => rt([{ type: 'conn.clip', url, status: 'started' }, { type: 'conn.clip', url, status, heard_ms: 900 }]);
let item = 0;
const turnSaid = (text) => { const id = `b145_${++item}`; return rt([{ type: 'input_audio_buffer.speech_started', item_id: id }, { type: 'input_audio_buffer.speech_stopped', item_id: id }, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text, usage: { type: 'duration', seconds: 2 } }]); };
const calm = async () => {
  S.ctx.walk.stop('test'); await sleep(30);
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {});
  Object.assign(S.ctx, { floor: null, floorRequests: [], humanTurns: [], stoppedAt: 0, dropReply: null, humanTalkingAt: 0, namedTurn: null, steeredFrom: 0, lastSpoken: null, steeredTurn: null });
  S.ctx.owed?.clear(); S.ctx.liveClips?.clear(); S.ctx.addressedAt?.clear(); S.ctx.agentSeen?.clear();
};
const asked = (t) => !t.bench && !t.context?.bench;
const viewNow = () => S.ctx.view.get();
const appView = (args) => doit('view.set', { ...args, expected_rev: viewNow().rev }, { app: true, by: 'human' });

before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Garden room 3', room: { ack: false }, runtimes_allowed: ['claude-code', 'codex'], meeting: { agenda_follow: false }, participants: PEOPLE }));
  for (let i = 0; i < 10; i++) {
    PORT = 4870 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
  await doit('director.ping', { watch: true });
  Object.assign(S.ctx, { clipWaitMs: 1500, holdingMs: 60_000, firstLineMs: 60_000, paintMs: 0, canvasReadyMs: 200 });
  await doit('artifact.write', { name: 'checklist.md', content: '# Checklist\n\n- one\n' }, { by: 'director' });
  await doit('artifact.write', { name: 'notes.md', content: '# Notes\n' }, { by: 'director' });
  await doit('artifact.write', { name: 'garden-canvas.url', content: 'http://localhost:4811/#/b/site-garden?s=garden', title: 'Garden canvas' }, { by: 'orchard' });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

/** Mango answers aloud and its line plays to the end */
async function mangoAnswers(text = 'Yes, the concept could work on a phone: stack the sections and keep the art full width.') {
  const had = events('VOICE', (e) => e.src === 'mango').length;
  await doit('room.say', { text }, { by: 'mango' });
  const v = await until(() => events('VOICE', (e) => e.src === 'mango').slice(had)[0]);
  await fate(v.data.url, 'played');
  await until(() => S.ctx.lastSpoken?.who === 'mango');
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {}); // its ask is answered
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
}
const floorTasks = (had) => S.ctx.tasks.list().filter((t) => !had.has(t.id) && asked(t));

test('B145 (12:09:22): his follow-up to the agent that just answered is that agent\'s task (the room hands it the floor); thanks are not', async () => {
  await calm();
  await turnSaid('Mango, would this home page work on a phone?');
  await until(() => S.ctx.tasks.list().some((t) => t.to === 'mango'));
  await mangoAnswers();
  let had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('Okay, thanks.');
  await sleep(150);
  assert.equal(floorTasks(had).length, 0, 'thanks alone are nobody\'s task');
  had = new Set(S.ctx.tasks.list().map((t) => t.id));
  const mark = S.ctx.bus.recent.at(-1)?.seq || 0;
  await turnSaid('Hey, dumdum. Actually, we should have designed this frame to work on the phone. Or but we tried that.');
  const t = await until(() => floorTasks(had).find((x) => x.to === 'mango'), 3000);
  assert.ok(t.floor, 'a floor task: it answers aloud');
  assert.match(t.ask, /designed this frame to work on the phone/, 'it carries his words');
  assert.ok(events('STEER', (e) => e.seq > mark && /room handed Mango the floor/.test(e.text)).length, 'the host is told to say nothing');
  assert.ok(!events('STEER', (e) => e.seq > mark && /This was for Mango, not you/.test(e.text)).length, 'not only "say nothing"');
});

test('B145 (12:10:20): a bare name is a summons: "Mango." gives Mango the floor with his last turns; a name in a sentence about it is not', async () => {
  await calm();
  let had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('I asked the canvas to check because the home page is responsive.');
  await turnSaid('Mango.');
  const t = await until(() => floorTasks(had).find((x) => x.to === 'mango'), 3000);
  assert.ok(t.floor); assert.match(t.ask, /home page is responsive/, 'his turns before it are in the ask');
  assert.ok(F.summoned(S.ctx, 'Hey Mango?')); assert.ok(F.summoned(S.ctx, 'Mango, you there?'));
  for (const x of ['Mango is slow today.', 'Mango and Orchard.', 'Conn, Mango.', 'Thanks, Mango, that was great.']) assert.equal(F.summoned(S.ctx, x), null, x);
  await calm();
  had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('Mango is slow today.');
  await sleep(150);
  assert.equal(floorTasks(had).filter((x) => x.to === 'mango').length, 0);
});

test('B146 (12:07:53): the director\'s one-line answer, said with the floor handed to it, gives the floor back when it has played', async () => {
  await calm();
  const had = events('VOICE', (e) => e.src === 'director').length;
  await doit('room.say', { text: 'Nic, first routing check. Please say: Mango, would this home page work on a phone?' }, { by: 'director' });
  const v = await until(() => events('VOICE', (e) => e.src === 'director').slice(had)[0]);
  F.giveFloor(S.ctx, 'director', { by: 'voice', why: 'Sam went on with Claude' }); // the tour's routing, as at 12:07:13
  assert.equal(S.ctx.floor?.to, 'director');
  await fate(v.data.url, 'played');
  await until(() => !S.ctx.floor, 2000);
  // and its next line takes a one-line stick, given back when it has played
  await doit('room.say', { text: 'Canvas is on the new version.' }, { by: 'director' });
  const v2 = await until(() => events('VOICE', (e) => e.src === 'director').slice(had)[1]);
  assert.equal(S.ctx.floor?.auto, true);
  await fate(v2.data.url, 'played');
  await until(() => !S.ctx.floor, 2000);
});

test('B148 (b): beside null clears the split, close "beside" closes it, the focus preset drops it, "none" clears it', async () => {
  await calm();
  await appView({ focus: 'checklist.md', beside: 'notes.md' });
  assert.equal(viewNow().stage.beside, 'notes.md');
  await appView({ beside: null });
  assert.equal(viewNow().stage.beside, null, 'null clears the split');
  await appView({ beside: 'notes.md' });
  await appView({ close: 'beside' });
  assert.equal(viewNow().stage.beside, null); assert.equal(viewNow().stage.tab, 'checklist.md'); assert.notEqual(viewNow().layout.stage, 'hidden', 'the stage stays');
  await appView({ beside: 'notes.md' });
  await doit('view.preset', { name: 'focus', expected_rev: viewNow().rev }, { app: true, by: 'human' });
  assert.equal(viewNow().stage.beside, null, 'focus is one artifact');
  await appView({ beside: 'notes.md' });
  await doit('view.set', { beside: 'none', expected_rev: viewNow().rev }, { app: true, by: 'human' });
  assert.equal(viewNow().stage.beside, null);
  assert.equal((await call('view.set', { beside: 5 }, { by: 'director' })).status, 400, 'a number is no artifact');
  // review P3: a patch that deletes the stage, with focus or close beside, is rebuilt, never a crash
  assert.equal((await call('view.set', { patch: { stage: null }, preset: 'focus', expected_rev: viewNow().rev }, { app: true, by: 'human' })).status, 200);
  assert.equal((await call('view.set', { patch: { stage: null }, close: 'beside', expected_rev: viewNow().rev }, { app: true, by: 'human' })).status, 200);
});

test('review P2: a tour naming a tab that is missing, or an outside site, stages nothing in its place', async () => {
  await calm();
  await doit('artifact.write', { name: 'outside-site.url', content: 'https://example.com/', title: 'Outside' }, { by: 'director' });
  await appView({ focus: 'checklist.md', beside: 'notes.md' });
  for (const tab of ['missing-canvas.url', 'outside-site.url']) {
    await doit('walkthrough.start', { title: 'Named', steps: [{ show: tab, drive: [{ do: 'play', frame: 'garden/beds' }], say: 'Here.' }] }, { by: 'orchard' });
    assert.equal(viewNow().stage.tab, 'checklist.md', tab); assert.equal(viewNow().stage.beside, 'notes.md', tab);
    S.ctx.walk.stop('test'); await sleep(30);
  }
});

test('B148 (b) (12:17:32, 12:18:09): an agent closing the split he asked to close applies; unasked it is a proposal', async () => {
  await calm();
  const close = async (by, args = { patch: { stage: { beside: null } } }) => doit('view.set', args, { by });
  await appView({ focus: 'checklist.md', beside: 'notes.md' });
  await turnSaid('Okay.');
  assert.equal((await close('director')).applied, false, 'unasked: a proposal'); assert.equal(viewNow().stage.beside, 'notes.md');
  await turnSaid('So we stop the split view to focus only on the checklist.');
  const yes = await close('director', { patch: { stage: { tab: 'checklist.md', beside: null, highlight: null } } });
  assert.notEqual(yes.applied, false, 'asked: applied'); assert.equal(viewNow().stage.beside, null);
  await appView({ beside: 'notes.md' });
  await turnSaid('Stop, guys. We need to stop the right side of the split view.');
  assert.notEqual((await close('orchard', { beside: '' })).applied, false); assert.equal(viewNow().stage.beside, null);
});

test('review P1: a mention of the split, a "no need", a "keep", or a question never closes it for an agent', async () => {
  await calm();
  await appView({ focus: 'checklist.md', beside: 'notes.md' });
  for (const said of ['How should we split the budget?', 'No need to close the split.', 'Please keep the split view.', 'I like the split view.', 'Keep the split, do not close it.']) {
    await turnSaid(said);
    const r = await doit('view.set', { close: 'beside' }, { by: 'orchard' });
    assert.equal(r.applied, false, said); assert.equal(viewNow().stage.beside, 'notes.md', said);
  }
});

test('review P1: a newer human choice wins: his view change after asking, or an old task asking it, never closes the split', async () => {
  await calm();
  await appView({ focus: 'checklist.md', beside: 'notes.md' });
  await turnSaid('Close the split view please.');
  await appView({ beside: 'notes.md', highlight: 'Checklist' }); // he moved the view himself after saying it
  assert.equal((await doit('view.set', { close: 'beside' }, { by: 'orchard' })).applied, false, 'his own view change since wins');
  // an open task of his asking it (as Wedding's t24), then "Please keep the split view."
  const t = (await S.ctx.tasks.create({ to: 'orchard', ask: 'Sam said: "we need to stop the right side of the split view"', said: 'we need to stop the right side of the split view', title: 'Question at step 1', expects: { kind: 'other' } }, 'human')).task;
  await doit('task.accept', { id: t.id }, { by: 'orchard' });
  await turnSaid('Please keep the split view.');
  assert.equal((await doit('view.set', { close: 'beside' }, { by: 'orchard' })).applied, false, 'his newer word wins over the task');
  assert.equal(viewNow().stage.beside, 'notes.md');
});

test('review P1: a late transcript of an older "Mango." summons nobody and never stops the reply to his newer turn', async () => {
  await calm();
  const had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'late_a' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'late_a' }]);
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'late_b' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'late_b' }]);
  await rt([{ type: 'response.created', response: { id: 'resp_late_b' } }]); // the host's reply to the newer turn, being made
  const mark = S.ctx.bus.recent.at(-1)?.seq || 0;
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'late_a', transcript: 'Mango.', usage: { type: 'duration', seconds: 1 } }]);
  await sleep(150);
  assert.equal(floorTasks(had).filter((t) => t.to === 'mango').length, 0, 'no summons');
  assert.ok(!events('STEER', (e) => e.seq > mark && /room handed Mango/.test(e.text)).length);
  assert.ok(!events('PREEMPT', (e) => e.seq > mark).length, 'the newer reply is not stopped');
  await rt([{ type: 'response.done', response: { id: 'resp_late_b', status: 'completed' } }]);
});

test('review P2: "Mango, you there?" through the realtime path is a summons (his last turns), not a task of "you there?"', async () => {
  await calm();
  const had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('The home page is responsive, I checked it on my laptop.');
  await turnSaid('Mango, you there?');
  const t = await until(() => floorTasks(had).find((x) => x.to === 'mango'), 3000);
  assert.ok(t.floor); assert.match(t.ask, /home page is responsive/);
  assert.equal(floorTasks(had).filter((x) => x.to === 'mango').length, 1, 'one task');
});

test('review P2: his reply while the agent\'s answer still plays goes to that agent', async () => {
  await calm();
  await turnSaid('Mango, would this home page work on a phone?');
  await until(() => S.ctx.tasks.list().some((t) => t.to === 'mango'));
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {});
  const had0 = events('VOICE', (e) => e.src === 'mango').length;
  await doit('room.say', { text: 'Yes: one column, the art full width, big buttons for a thumb.' }, { by: 'mango' });
  const v = await until(() => events('VOICE', (e) => e.src === 'mango').slice(had0)[0]);
  await rt([{ type: 'conn.clip', url: v.data.url, status: 'started' }]); // still playing, holding its one-line floor
  assert.equal(S.ctx.floor?.to, 'mango');
  const had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('Actually the canvas already has a phone layout for the home page.');
  const t = await until(() => floorTasks(had).find((x) => x.to === 'mango'), 3000);
  assert.ok(t.floor);
  await fate(v.data.url, 'played');
});

test('B148 (a), (c): a canvas tour puts its canvas on the stage alone; the task it answered closes when it is done', async () => {
  await calm();
  await appView({ focus: 'checklist.md', beside: 'notes.md' });
  const t = (await S.ctx.tasks.create({ to: 'orchard', ask: 'Sam asked for your presentation now.', expects: { kind: 'other' } }, 'director')).task;
  await doit('task.accept', { id: t.id }, { by: 'orchard' });
  await doit('walkthrough.start', { title: 'The garden', steps: [{ drive: [{ do: 'play', frame: 'garden/beds' }], say: 'Here are the beds.' }] }, { by: 'orchard' });
  assert.equal(viewNow().stage.tab, 'garden-canvas.url', 'its canvas is on the stage');
  assert.equal(viewNow().stage.beside, null, 'alone');
  assert.equal(S.ctx.walk.state()?.by, 'orchard');
  await until(() => events('WALK', (e) => /its canvas garden-canvas\.url (?:is ready|not ready)/.test(e.text)).length, 3000);
  const v = await until(() => events('VOICE', (e) => e.src === 'orchard' && /Here are the beds/.test(e.text)).at(-1), 8000);
  await fate(v.data.url, 'played');
  await until(() => !S.ctx.walk.running(), 5000);
  await until(() => S.ctx.tasks.get(t.id).status === 'delivered', 3000);
  assert.match(S.ctx.tasks.get(t.id).closed_by_room, /walkthrough/);
});

test('B147: walkthrough.control pace from an agent switches a waiting tour to auto with a beat', async () => {
  await calm();
  await doit('walkthrough.start', { title: 'Notes', pace: 'wait', steps: [{ say: 'One.' }, { say: 'Two.' }] }, { by: 'orchard' });
  const v = await until(() => events('VOICE', (e) => e.src === 'orchard' && e.text === 'One.').at(-1), 8000);
  await fate(v.data.url, 'played');
  await until(() => S.ctx.walk.state()?.status === 'waiting', 3000);
  const r = await doit('walkthrough.control', { op: 'pace', pace: 'auto', gap_s: 1 }, { by: 'director' });
  assert.equal(r.walkthrough.pace, 'auto'); assert.equal(r.walkthrough.gap_s, 1);
  await until(() => events('VOICE', (e) => e.src === 'orchard' && e.text === 'Two.').length, 8000);
  assert.equal((await call('walkthrough.control', { op: 'pace' }, { by: 'director' })).status, 400, 'pace needs auto or wait');
  S.ctx.walk.stop('test');
});
