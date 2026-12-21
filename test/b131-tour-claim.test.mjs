// B131 (wedding room 2, 15 Dec, 08:04 to 08:17 UTC): the paused-tour presenter still captured lines meant for others.
// S10's lesson: give its claim the narrowest scope. While a tour is paused or held, the presenter receives only
// navigation (the room runs it), a turn that names it, and an unnamed question or request about the page while he was
// last talking to it; everything else goes the normal way. Also: a declined task goes to whom it was meant for, never to
// a stand-in job of the same agent; a stand-in never resumes a held tour; the presenter's own line plays at once; an
// answer inserted in its tour replaces its unheard lines; a scroll neither pauses the tour nor cuts its voice.
// Pure parts first, then the stub player on a mock canvas, then a real room (ports 4760-4769, fake providers, no paid
// call) replaying the call's order from test/fixtures/b131-replay.json (its words made up).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-b131-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const F = await import('../server/floor.mjs');
const { parseControl, asksAboutPage, createWalkthrough } = await import('../server/walkthrough.mjs');
const { progressOnly } = await import('../server/holding.mjs');
const { createCanvas } = await import('../server/canvas.mjs');
const { playDirectives } = await import('../server/directives.mjs');
const REPLAY = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/b131-replay.json'), 'utf8'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(10); } }

// ---------- 1. the words ----------
test('B131: a navigation word with a trailing phrase is still the room\'s control; a remark after it is only context', () => {
  const n = { names: ['Orchard'] };
  // 08:12:57: "move to the next slide then, to the next section of the website from there" (3.4 s as a task)
  assert.deepEqual(parseControl('Okay, Orchard, move to the next slide then, to the next part of the site from there.', n), { op: 'next', rest: 'to the next part of the site from there.' });
  // 08:13:32: two controls in one turn: the last is his word
  assert.equal(parseControl('Okay. Now back, now move back up to the next slide.', n)?.op, 'next');
  // 08:13:25: "Stop. I'm eating." : the pause, and a remark (no request in it)
  assert.deepEqual(parseControl("Stop. I'm eating.", n), { op: 'pause', rest: "I'm eating." });
  // 08:12:10: a continue between remarks, his name a clause of its own
  const c = parseControl("I just scrolled up, but you can continue, Orchard. I didn't mean to cut you off. I was just looking at the screen.", n);
  assert.equal(c.op, 'resume'); assert.match(c.rest, /^I just scrolled up\. I didn't mean/);
  // a "wait" leading a question is how he asks: the whole turn is routed as one
  assert.equal(parseControl('Wait, who decides in this room?', n), null);
  assert.equal(parseControl('Hold on, Claude, what do you think?', n), null);
  // never a control: a request, a sentence that only contains the words
  for (const t of ['Okay, so the feedback I got is that we need to, like, keep the main price per night.', 'Tell me what happens next.', 'Go to the transfer page and fix the typo.', 'If you go back, the price is wrong.']) assert.equal(parseControl(t, n), null, t);
});

test('B131: what the presenter still answers unnamed is a question or request about the page; remarks, thanks and feedback are not', () => {
  const yes = ['What did we leave out here?', 'Tell me what happens next.', 'I can already see the left column widening. This is nice. Not just the gallery, it needs to have at least one more picture.',
    "Do you have a page for when the seed payment has come in and it's been approved?", 'Okay, so the feedback I got is that we need to, like, keep the main price per night.',
    'So right now, two nights. The big number should be for one night.', 'And the per night price small next to it, please.', 'I wanted the fill window view, which is different.', 'Is the room still free on Friday?'];
  const no = ['I need to actually think about that.', "I'm eating.", 'Nice, that was quick.', 'Very well done. I like it.', 'Okay, this is great, thank you.', 'I think this is fine. Thank you, please.',
    "Like it's really slow right now, the motion and everything.", 'From this call so far.', "I just scrolled up. I didn't mean to cut you off.", 'Hmm.', 'Sweet.', 'Is the test list updated?'];
  for (const t of yes) assert.ok(asksAboutPage(t), t);
  for (const t of no) assert.ok(!asksAboutPage(t), t);
});

test('B131 (08:16:14): "what\'s the actual status?" is a progress question like "what\'s the status?"', () => {
  assert.ok(progressOnly("What's going on right now? Can you please tell me what's the actual status?", ['Orchard']));
  assert.ok(progressOnly("What's the current status?"));
  assert.ok(!progressOnly("What's going on with the price on this page? Make it bigger."));
});

// ---------- 2. a scroll is reading, not taking over (stub player, mock canvas) ----------
const PEOPLE0 = [
  { id: 'human', kind: 'human', name: 'Sam' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'orchard', kind: 'agent', mode: 'job', name: 'Orchard', runtime: 'claude-code', voice: 'coral' },
];
const CANVAS = { id: 'garden-canvas.url', kind: 'app', url: 'http://localhost:4811/#/b/site-garden?s=garden' };
function stubRoom(extra = {}) {
  const events = []; const pushes = []; const created = [];
  const ctx = {
    config: { participants: PEOPLE0.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Sam' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE0.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, payload) => pushes.push({ type, ...payload }), clients: new Set(['tab']), recent: [] },
    chatPost: (m) => m, artifacts: { list: () => [CANVAS], find: (x) => (x === CANVAS.id ? CANVAS : null) }, view: { get: () => ({ stage: { tab: CANVAS.id } }) },
    tasks: { create: async (spec, by) => { created.push({ ...spec, by }); return { task: { id: `t${created.length}` } }; } }, addressOf: () => null,
    inject() {}, sysItem: (x) => x, paintMs: 0, clipWaitMs: 3000, floorWaitMs: 300, wheelMs: 120,
    ...extra,
  };
  return { ctx, events, pushes, created };
}
function stubPlayer(r, answer) {
  const issued = []; const sent = []; let n = 0;
  r.ctx.walk = createWalkthrough(r.ctx, {
    render: async () => { await sleep(2); return `/audio/say-${++n}.mp3`; }, clone: async (u) => `${u}-again-${++n}`,
    issue: (by, text, url) => { issued.push({ text, url }); F.onClipIssued(r.ctx, by, url); },
    show: async (by, x) => { (r.shown ??= []).push(x); return { ok: true }; },
    drive: async (by, steps) => { sent.push({ steps, at: Date.now() }); if (steps[0].do !== 'prepare') await sleep(20); return { ...answer(steps, sent.length), tab: CANVAS.id }; },
    canvasOf: () => ({ id: CANVAS.id, url: CANVAS.url }),
  });
  return { issued, sent, walk: r.ctx.walk };
}
const OK = { ok: true, visible: true, done: 1, ms: 20, state: {} };
const GARDEN = [{ drive: [{ do: 'play', frame: 'garden/beds' }], say: 'Here are the beds.' }, { drive: [{ do: 'play', frame: 'garden/water' }], say: 'And the water plan.' }];

test('B131 (08:11:56, 08:14:17): a wheel on the canvas neither pauses the tour nor cuts its line; a press still does', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r, () => OK);
  walk.start('orchard', GARDEN, { pace: 'auto' });
  await until(() => issued.length === 1, 3000);
  walk.onCanvasHand(CANVAS.id, 'wheel', {}); walk.onCanvasHand(CANVAS.id, 'wheel', {});
  assert.equal(walk.state().status, 'playing'); assert.ok(!r.pushes.some((p) => p.cancel), 'the voice goes on');
  walk.onCanvasHand(CANVAS.id, 'press', {});
  assert.equal(walk.state().status, 'paused'); assert.ok(r.pushes.some((p) => p.cancel), 'a press stops it');
  walk.stop();
});

test('review P1: after a wheel interrupted a move, only what had not landed is sent again, and only when it names its page', async () => {
  const r = stubRoom(); let k = 0;
  const STEP = [{ drive: [{ do: 'next' }, { do: 'play', frame: 'garden/water' }], say: 'And the water plan.' }];
  const { issued, sent, walk } = stubPlayer(r, (steps) => (steps[0].do === 'prepare' ? OK : ++k === 1 ? { ok: false, done: 1, error: { code: 'interrupted', input: 'wheel' } } : OK));
  walk.start('orchard', STEP, { pace: 'auto' });
  await until(() => issued.length === 1, 3000);
  const moves = sent.filter((x) => x.steps[0].do !== 'prepare');
  assert.deepEqual(moves.map((x) => x.steps.map((y) => y.do)), [['next', 'play'], ['play']], 'the next that landed is not sent twice');
  walk.stop();
  // a relative step that did not land is not guessed at: the tour pauses, as for his hand
  const r2 = stubRoom(); let k2 = 0;
  const p2 = stubPlayer(r2, (steps) => (steps[0].do === 'prepare' ? OK : ++k2 === 1 ? { ok: false, done: 0, error: { code: 'interrupted', input: 'wheel' } } : OK));
  p2.walk.start('orchard', [{ drive: [{ do: 'next' }], say: 'Next bed.' }], { pace: 'auto' });
  await until(() => p2.walk.state()?.status === 'paused', 3000);
  assert.equal(p2.sent.filter((x) => x.steps[0].do !== 'prepare').length, 1);
  p2.walk.stop();
});

test('review 2 P1: a wheel-retried move that meets his typing waits for it like any move, and never shows the page by its address over it', async () => {
  const r = stubRoom({ heldMs: 250, heldPollMs: 40 }); let k = 0;
  const { walk } = stubPlayer(r, (steps) => (steps[0].do === 'prepare' ? OK : steps[0].do === 'state' ? { ok: true, state: { held: true } }
    : ++k === 1 ? { ok: false, done: 0, error: { code: 'interrupted', input: 'wheel' } } : { ok: false, error: { code: 'held', message: 'he is typing' } }));
  walk.start('orchard', [{ drive: [{ do: 'play', frame: 'garden/beds' }], say: 'Here are the beds.' }], { pace: 'auto' });
  await until(() => walk.state()?.status === 'paused', 3000);
  assert.match(walk.state().why, /typing/);
  assert.equal((r.shown || []).length, 0, 'nothing shown over his typing');
  walk.stop();
});

test('B131: a move his scroll interrupted goes again once the wheel settles: the tour is not paused', async () => {
  const r = stubRoom(); let k = 0;
  const { issued, walk } = stubPlayer(r, (steps) => (steps[0].do === 'prepare' ? OK : ++k === 1 ? { ok: false, error: { code: 'interrupted', input: 'wheel' } } : OK));
  walk.start('orchard', GARDEN, { pace: 'auto' });
  await until(() => issued.length === 1, 3000);
  assert.equal(walk.state().status, 'playing'); assert.equal(issued[0].text, 'Here are the beds.');
  walk.stop();
});

test('B131: after his wheel any canvas move waits a moment and then runs (never refused for it); after a press it is refused', async () => {
  const r = stubRoom(); const c = createCanvas(r.ctx);
  c.report({ tab: CANVAS.id, status: 'ready', version: '0.47.0', steps: ['play', 'next', 'state'] });
  c.report({ tab: CANVAS.id, hand: 'wheel', state: {} });
  const t0 = Date.now();
  const p = c.drive([{ do: 'next' }], {}); // (a tour's own move too: review P2, whatever the hand rule)
  await sleep(40);
  assert.equal(r.pushes.filter((x) => x.type === 'canvas' && x.drive).length, 0, 'held for a moment');
  await until(() => r.pushes.some((x) => x.type === 'canvas' && x.drive), 2000);
  assert.ok(Date.now() - t0 >= 100);
  const sent = r.pushes.find((x) => x.type === 'canvas' && x.drive);
  c.report({ tab: CANVAS.id, answer: { id: sent.drive.cmd.id, ok: true, state: {} } });
  assert.equal((await p).ok, true);
  c.report({ tab: CANVAS.id, hand: 'press', state: {} });
  assert.equal((await c.drive([{ do: 'next' }], { humanWins: true })).error.code, 'hand');
  c.close();
});

// ---------- 3. a real room ----------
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
const doit = async (name, args = {}, { app = false, by } = {}) => { const r = await req('POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, origin: app ? APP() : undefined, headers: app && LEASE ? { 'x-conn-lease': LEASE } : {} }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body; };
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-b131' }, { app: true, by: 'human' })).lease);
const rt = async (evs) => req('POST', '/api/rt', { body: { events: evs }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const fate = (url, status = 'played') => rt([{ type: 'conn.clip', url, status: 'started' }, { type: 'conn.clip', url, status, heard_ms: 900 }]);
let item = 0;
const turnSaid = (text) => { const id = `b131_${++item}`; return rt([{ type: 'input_audio_buffer.speech_started', item_id: id }, { type: 'input_audio_buffer.speech_stopped', item_id: id }, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text, usage: { type: 'duration', seconds: 2 } }]); };
function age(ms) {
  if (!ms) return;
  const back = (v) => (typeof v === 'number' && v > 0 ? v - ms : v);
  for (const [k, v] of S.ctx.addressedAt || []) S.ctx.addressedAt.set(k, back(v));
  for (const h of S.ctx.humanTurns || []) h.at = back(h.at);
  if (S.ctx.namedTurn) S.ctx.namedTurn.at = back(S.ctx.namedTurn.at);
  for (const o of S.ctx.owed?.values() || []) o.at = back(o.at);
  for (const r of S.ctx.floorRequests || []) { r.at = back(r.at); r.since = back(r.since); }
  for (const v of S.ctx.turns?.starts?.values() || []) v.at = back(v.at);
  for (const t of S.ctx.tasks.list()) { for (const k of ['created', 'said_at']) if (t[k]) t[k] = new Date(Date.parse(t[k]) - ms).toISOString(); }
  if (S.ctx.lastHuman) S.ctx.lastHuman.at = back(S.ctx.lastHuman.at);
  for (const [k, v] of S.ctx.agentSeen || []) S.ctx.agentSeen.set(k, back(v));
}
const calm = async () => {
  S.ctx.walk.stop('test'); await sleep(30);
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {});
  Object.assign(S.ctx, { floor: null, floorRequests: [], humanTurns: [], stoppedAt: 0, dropReply: null, humanTalkingAt: 0, namedTurn: null, steeredFrom: 0 });
  S.ctx.owed?.clear(); S.ctx.liveClips?.clear(); S.ctx.addressedAt?.clear(); S.ctx.agentSeen?.clear();
};
const asked = (t) => !t.bench && !t.context?.bench; // (bench work the room starts while someone presents is not his)
const STEPS = (n) => Array.from({ length: n }, (_, i) => ({ say: `Bed ${i + 1} of ${n}, the seeds in it.` }));
/** Orchard's tour starts, its first line is out, and his cut-in pauses it on that line */
async function pausedTour(n, extra = {}) {
  const had = events('VOICE', (e) => e.src === 'orchard').length;
  await doit('walkthrough.start', { title: 'The beds', steps: STEPS(n), ...extra }, { by: 'orchard' });
  const v = await until(() => events('VOICE', (e) => e.src === 'orchard').slice(had).find((e) => /Bed 1 of/.test(e.text)));
  S.ctx.walk.control('pause', { by: 'human' }); await fate(v.data.url, 'cut');
  await until(() => S.ctx.walk.state()?.status === 'paused');
}

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Garden room replay', room: { ack: false }, runtimes_allowed: ['claude-code', 'codex'], meeting: { agenda_follow: false }, participants: PEOPLE }));
  for (let i = 0; i < 10; i++) {
    PORT = 4760 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
  await doit('director.ping', { watch: true }); // the director is here, following the room
  Object.assign(S.ctx, { clipWaitMs: 1500, holdingMs: 60_000, firstLineMs: 60_000, paintMs: 0 });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

/** One row of the call, and what the room made of it */
async function row(x) {
  const had = new Set(S.ctx.tasks.list().map((t) => t.id));
  const mark = S.ctx.bus.recent.at(-1)?.seq || 0;
  const since = (tag, f = () => true) => events(tag, (e) => e.seq > mark && f(e));
  await turnSaid(x.text);
  await sleep(120);
  const made = S.ctx.tasks.list().filter((t) => !had.has(t.id) && asked(t));
  const toOrchard = made.filter((t) => t.to === 'orchard');
  const orchardAsked = since('WALK', (e) => /(asked|went on to) Orchard/.test(e.text)).length;
  const granted = (id) => since('FLOOR', (e) => e.data?.kind === 'granted' && e.data?.to === id).length;
  const what = `"${x.text}"`;
  if (x.expect === 'stop' || x.expect === 'context') {
    assert.equal(made.length, 0, `${what}: nobody's task (${made.map((t) => `${t.id}->${t.to}`).join(', ')})`);
    assert.equal(orchardAsked, 0, `${what}: not the presenter's`);
    assert.equal(granted('mango') + granted('director'), 0, `${what}: nobody handed the floor`);
  } else if (x.expect === 'control') {
    assert.equal(made.length, 0, `${what}: a control is never a task`);
    if (x.op) assert.ok(since('WALK', (e) => e.data?.op === x.op).length, `${what}: the tour's ${x.op}`);
  } else if (x.expect === 'presenter') {
    assert.ok(toOrchard.length || orchardAsked || since('TASK', (e) => e.data?.task?.to === 'orchard' && /went on/.test(e.text)).length, `${what}: the presenter's`);
  } else if (x.expect === 'joins') {
    assert.equal(made.length, 0, `${what}: no new task`);
    assert.ok(since('TASK', (e) => e.data?.task?.to === x.to && /went on/.test(e.text)).length, `${what}: joins ${x.to}'s ask`);
  } else if (x.expect === 'progress') {
    assert.equal(made.length, 0, `${what}: no task queued behind the work`);
    assert.ok(since('HOLDING', (e) => e.data?.progress && e.data?.to === 'orchard').length, `${what}: answered from Orchard's status`);
  } else { // an agent's
    assert.equal(toOrchard.length, 0, `${what}: never the presenter's (${toOrchard.map((t) => t.id).join(', ')})`);
    assert.equal(orchardAsked, 0, `${what}: never a tour question`);
    assert.ok(granted(x.expect) || made.some((t) => t.to === x.expect), `${what}: ${x.expect}'s`);
    if (S.ctx.floor?.to === x.expect) F.releaseFloor(S.ctx, 'test'); // its answer is not this test's
  }
}
async function replay(rows) {
  let lastMs = 0;
  for (const x of rows) {
    age(x.ms - lastMs); lastMs = x.ms; // the call's own spacing
    if (x.type === 'cut') { S.ctx.walk.control('pause', { by: 'human' }); continue; }
    await row(x);
  }
}

test('replay 08:04:27 to 08:09:33: with the tour paused, only questions about the page and turns naming the presenter are the presenter\'s', async () => {
  await calm();
  await pausedTour(8);
  await replay(REPLAY.tour_1.filter((x) => x.type !== 'cut')); // (his cut-in: the pause above)
  assert.ok(['paused', 'waiting', 'playing'].includes(S.ctx.walk.state()?.status), 'the tour is still his');
});

test('replay 08:12:01 to 08:17:04: controls with trailing words, a stop with a remark, a fragment for Claude, the progress question, thanks', async () => {
  await calm();
  await pausedTour(8, { pace: 'wait' });
  await replay(REPLAY.tour_2);
});

/** What the host was told, from here on */
function hostLines() { const got = []; const inject = S.ctx.inject; S.ctx.inject = (item, respond, o) => { got.push(JSON.stringify(item)); return inject(item, respond, o); }; return { got, done: () => { S.ctx.inject = inject; } }; }

test('B131 (08:07:27), review P1: a named agent\'s decline goes to the host with one line, never to a stand-in job of its own; the paused presenter gives its floor back, the tour still paused', async () => {
  await calm();
  await pausedTour(4);
  S.ctx.agentSeen.set('orchard', Date.now()); // its live session is here: its tasks wait for it
  F.giveFloor(S.ctx, 'orchard', { by: 'orchard', why: 'its tour' }); // the paused presenter holds the floor
  const t = (await S.ctx.tasks.create({ to: 'orchard', ask: 'Sam said, during your walkthrough (step 1 of 4): "..."', said: 'That was a note for Claude to check, not for Orchard.', title: 'Question at step 1', expects: { kind: 'other' } }, 'human')).task;
  F.oweAnswer(S.ctx, 'orchard', 'the note', t.id);
  const jobs = events('JOB+').length; const h = hostLines();
  try { await doit('task.decline', { id: t.id, reason: 'meant for Claude, not Orchard; staying quiet' }, { by: 'orchard' }); } finally { h.done(); }
  assert.equal(S.ctx.tasks.get(t.id).status, 'cancelled'); assert.match(S.ctx.tasks.get(t.id).note, /the host has it/);
  assert.ok(h.got.some((x) => new RegExp(`\\[TASK ${t.id} declined by Orchard: meant for Claude[^\\]]*\\] Sam had said: \\\\"That was a note for Claude`).test(x)), 'the host has it, in his words');
  assert.equal(F.owed(S.ctx, t.id), null, 'its answer is no longer owed');
  assert.notEqual(S.ctx.floor?.to, 'orchard', 'the floor went back');
  assert.equal(S.ctx.walk.state()?.status, 'paused', 'the tour still waits for him');
  await sleep(100);
  assert.equal(events('JOB+').slice(jobs).filter((e) => /as orchard/.test(e.text)).length, 0, 'no stand-in job of Orchard\'s');
});

test('review P1: a spoken request to a voiced agent (the floor task the host made) declined: the host is told', async () => {
  await calm();
  S.ctx.agentSeen.set('mango', Date.now());
  await turnSaid('Mango, can you check the planting dates?');
  const t = await until(() => S.ctx.tasks.list({ open: true }).find((x) => x.to === 'mango'));
  const h = hostLines();
  try { await doit('task.decline', { id: t.id, reason: 'not mine' }, { by: 'mango' }); } finally { h.done(); }
  assert.ok(h.got.some((x) => x.includes(`[TASK ${t.id} declined by Mango: not mine]`)), 'the host is told, whoever made the task');
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
});

test('review P1: a turn that names another agent is never the tour\'s control: "Claude, can you repeat that?" is Claude\'s', async () => {
  await calm();
  await pausedTour(4);
  for (const text of ['Claude, can you repeat that?', 'Claude, go ahead.']) {
    const mark = S.ctx.bus.recent.at(-1)?.seq || 0;
    await turnSaid(text); await sleep(80);
    const since = (tag, f) => events(tag, (e) => e.seq > mark && f(e));
    assert.equal(since('WALK', (e) => ['repeat', 'resume'].includes(e.data?.op)).length, 0, `${text}: not the tour's`);
    assert.ok(since('FLOOR', (e) => e.data?.kind === 'granted' && e.data?.to === 'director').length || since('TASK', (e) => e.data?.task?.to === 'director').length, `${text}: Claude's`);
    if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  }
});

test('review P1: during a tour only the rest of the ask of the agent he was talking to joins it: not a room call, not praise for the presenter', async () => {
  await calm();
  await pausedTour(4);
  await turnSaid('What did we leave out here?');
  const q = await until(() => S.ctx.tasks.list({ open: true }).find((x) => x.to === 'orchard' && x.said?.length));
  const permits = events('FLOOR').length;
  await turnSaid('Everyone, what do you think?');
  await turnSaid('Very well done.');
  await sleep(80);
  assert.deepEqual(S.ctx.tasks.get(q.id).said, ['What did we leave out here?'], 'nothing joined the presenter\'s question');
  assert.equal(F.voiceGated(S.ctx), false, 'the host answers the room call');
  // the rest of his ask to Mango joins Mango's (the floor task the host made carries his words)
  await turnSaid('Mango, can you check the planting dates?');
  const m = await until(() => S.ctx.tasks.list({ open: true }).find((x) => x.to === 'mango' && x.said?.length));
  await turnSaid('From this season so far.');
  await until(() => S.ctx.tasks.get(m.id).said?.length === 2, 3000);
  assert.ok(events('FLOOR').length >= permits);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
});

test('review 2 P1: asking Mango during a playing tour keeps Mango his addressee: "What do you think?" next is Mango\'s, not the presenter\'s', async () => {
  await calm();
  const had = events('VOICE', (e) => e.src === 'orchard').length;
  await doit('walkthrough.start', { title: 'The beds', steps: STEPS(4) }, { by: 'orchard' });
  await until(() => events('VOICE', (e) => e.src === 'orchard').slice(had).length);
  assert.equal(S.ctx.walk.state().status, 'playing');
  await turnSaid('Mango, can you check the planting dates? HOLD3000');
  await sleep(80);
  assert.equal(S.ctx.walk.addressee(), 'mango', 'the room\'s own pause kept whom he talks to');
  const before = S.ctx.tasks.list().length; const mark = S.ctx.bus.recent.at(-1)?.seq || 0;
  await turnSaid('What do you think?'); await sleep(100);
  assert.equal(S.ctx.tasks.list().slice(before).filter((t) => t.to === 'orchard').length, 0, 'not a question for the presenter');
  assert.equal(events('WALK', (e) => e.seq > mark && /asked Orchard/.test(e.text)).length, 0);
  assert.ok(events('FLOOR', (e) => e.seq > mark && e.data?.kind === 'granted' && e.data?.to === 'mango').length, 'Mango has the floor for it');
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
});

test('review 2 P1: a follow-up question to Mango after its answer landed is its own new task, never merged into the delivered one', async () => {
  await calm();
  await pausedTour(4);
  const had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('Mango, can you look up the frost dates for the seed beds?');
  const first = await until(() => S.ctx.tasks.list().find((x) => !had.has(x.id) && x.to === 'mango' && x.status === 'delivered'), 8000);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  const before = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('What if it rains?');
  const next = await until(() => S.ctx.tasks.list().find((x) => !before.has(x.id) && x.to === 'mango'), 4000);
  assert.notEqual(next.id, first.id);
  assert.match(next.ask, /What if it rains\?/);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
});

test('review 2 P2: a joint request with the presenter is the host\'s; "Mango, any update?" makes Mango his addressee; a device list is no move', async () => {
  assert.equal(parseControl('Can you compare mobile, tablet, and desktop?', { names: ['Orchard'] }), null);
  await calm();
  await pausedTour(4);
  // let anything still settling from the earlier tests land first (a late floor grant to Mango made this flaky under load)
  for (let last = -1, t = Date.now(); Date.now() - t < 3000;) { const seq = S.ctx.bus.recent.at(-1)?.seq || 0; if (seq === last) break; last = seq; await sleep(200); }
  const mark = S.ctx.bus.recent.at(-1)?.seq || 0;
  await turnSaid('Can Orchard and Mango compare notes?'); await sleep(80);
  assert.equal(events('FLOOR', (e) => e.seq > mark && e.data?.kind === 'granted' && e.data?.to === 'mango').length, 0, 'not Mango alone');
  assert.equal(S.ctx.walk.addressee(), null, 'the host coordinates');
  assert.equal(F.voiceGated(S.ctx), false);
});

test('review P2: after he spoke to Claude, a stage button is said to the tour: the next question about the page is the presenter\'s', async () => {
  await calm();
  await pausedTour(4);
  await turnSaid('Claude, can you check the dates?'); await sleep(50);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  assert.equal(S.ctx.walk.addressee(), 'director');
  await doit('walkthrough.control', { op: 'next' }, { app: true, by: 'human' });
  assert.equal(S.ctx.walk.addressee(), 'orchard');
  assert.equal(S.ctx.humanTurns.at(-1)?.to, 'director', '(the button is no turn of his)');
  await turnSaid('Next.');
  assert.equal(S.ctx.humanTurns.at(-1)?.to, 'orchard', 'a spoken control is on record, said to the presenter');
});

test('B131: a stand-in job never resumes or moves a tour held for him: its answer is one line, the tour stays on his page', async () => {
  await calm();
  await pausedTour(4);
  const at = S.ctx.walk.state().at; const n = S.ctx.walk.state().n;
  F.markAddressed(S.ctx, 'orchard');
  const out = await playDirectives(S.ctx, 'orchard', { plan: [{ say: 'Got it, that one was for Claude.' }, { show: 'beds.html', say: 'We are still on the first bed.' }], thenSay: 'Bed two, shorter.' }, { standin: true });
  assert.equal(out.walkthrough, undefined, 'nothing inserted in the tour');
  const st = S.ctx.walk.state();
  assert.equal(st.at, at); assert.equal(st.n, n, 'no step added'); assert.ok(['paused', 'waiting'].includes(st.status), `still held (${st.status})`);
  assert.ok(events('VOICE', (e) => e.src === 'orchard' && /that one was for Claude\. We are still on the first bed\./.test(e.text)).length, 'said as one line of its own');
});

test('B131 (08:16:22): the paused presenter\'s own line plays at once, not 15 s behind a line said again that nobody heard', async () => {
  await calm();
  await pausedTour(4);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  // Mango says again what nobody heard (its first clip was dropped: he had moved on)
  F.oweAnswer(S.ctx, 'mango', 'three titles', 't9131');
  F.sayAgain(S.ctx, { id: 't9131', text: 'My pick is the first title, then two others.' });
  S.ctx.floorRequests.find((r) => r.who === 'mango').after = 0; F.tryGrant(S.ctx);
  const again = await until(() => events('VOICE', (e) => e.src === 'mango' && /My pick/.test(e.text)).at(-1));
  await rt([{ type: 'conn.clip', url: again.data.url, status: 'started' }]);
  assert.equal(S.ctx.floor?.to, 'mango'); assert.equal(S.ctx.floor.retry, true);
  const t0 = Date.now();
  const r = await doit('room.say', { text: 'The biggest gap: nothing is saved yet.' }, { by: 'orchard' });
  assert.ok(r.spoken, JSON.stringify(r));
  await until(() => events('VOICE', (e) => e.src === 'orchard' && /biggest gap/.test(e.text)).length, 3000);
  assert.ok(Date.now() - t0 < 3000, 'at once');
  assert.ok(events('FLOOR', (e) => e.data?.kind === 'released' && e.data?.from === 'mango' && /answers Sam first/.test(e.text)).length);
  assert.equal(F.owed(S.ctx, 't9131'), null, 'the repeat is not owed again');
});

test('B131 (08:16:37): an answer inserted in its own tour replaces its lines for that ask nobody has heard yet: not said twice', async () => {
  await calm();
  await pausedTour(4);
  F.giveFloor(S.ctx, 'mango', { by: 'voice', why: 'he asked Mango' }); // someone else holds the floor, with a line playing
  S.ctx.floor.spoke = true; S.ctx.floor.clips.add('/audio/mango-playing.mp3');
  F.oweAnswer(S.ctx, 'orchard', 'what is missing', 't9132');
  await doit('room.say', { text: 'The first gap: nothing is stored yet.', task: 't9132' }, { by: 'orchard' });
  await doit('room.say', { text: 'After that, the bank details are placeholders.', task: 't9132' }, { by: 'orchard' });
  assert.equal(S.ctx.floorRequests.find((r) => r.who === 'orchard')?.lines.length, 2, 'both wait for the floor');
  const r = await doit('walkthrough.insert', { at: 'now', task: 't9132', steps: [{ say: 'The gap list is ready: nothing is saved yet, and the bank details are placeholders.' }] }, { by: 'orchard' });
  assert.equal(r.replaced, 2);
  assert.ok(!(S.ctx.floorRequests.find((x) => x.who === 'orchard')?.lines.length), 'its waiting lines are gone');
  F.releaseFloor(S.ctx, 'test');
  await until(() => events('VOICE', (e) => e.src === 'orchard' && /gap list is ready/.test(e.text)).length, 4000);
  await sleep(200);
  assert.equal(events('VOICE', (e) => e.src === 'orchard' && ['The first gap: nothing is stored yet.', 'After that, the bank details are placeholders.'].includes(e.text)).length, 0, 'the replaced lines are never said');
});
