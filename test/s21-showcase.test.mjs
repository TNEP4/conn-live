// S21 (19 Dec, the showcase: Claude explains the room, Codex introduces itself, Alpha builds a deck live):
// B293 to B300. Words and times follow the 19 Dec call.
// - B293: a tour that drives a canvas and finds none opens the presenter's known canvas and waits for it.
// - B294: a page landed in silence whose line he had cut is presented with its line on the go.
// - B295: a task to an attached agent with no sign from it in about 4 s gets one short host line, once.
// - B296: "On it. Drawing how the room works now." keeps the director's task open.
// - B297: "please Alpha get ready for presentation later on" is Alpha's task.
// - B298: an agent's clip that is no presentation step goes silent (held) about 0.3 s into his voice, on any mic
//   (the scheduler-level tests are in test/s21-audio.test.mjs, on the mocked clock).
// - B299: a host request for what already is says so, never "Done".
// - B300: an attached agent's line beside its own paused tour gives the floor back after it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s21-')));
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const F = await import('../server/floor.mjs');
const TK = await import('../server/tasks.mjs');
const { ACTIONS, answerAct, onlyPromises, knownCanvas } = await import('../server/actions.mjs');
const { createWalkthrough } = await import('../server/walkthrough.mjs');
const { createHolding, ATTACHED_ACK_MS } = await import('../server/holding.mjs');
const { createView } = await import('../server/view.mjs');
const { setUi } = await import('../server/ui.mjs');
const T = await import('../app/src/lib/voice/turn.ts');

const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(5); } }
const action = (name) => ACTIONS.find((a) => a.name === name);

// the call's roster (config.json of 2026-12-19-family-showcase, voices left out)
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', aliases: ['Con', 'Khan', 'Kon'] },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'en-us-elio' },
  { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'coral', aliases: ['Alpha agent', 'the Alpha agent', 'Alfa'], attached: true },
  { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex', runtime: 'codex', voice: 'auto' },
];
const TAB = 'alpha-canvas.url'; const URL0 = 'http://localhost:4805/#/b/non-alpha-deck';
function stubRoom(extra = {}) {
  const events = []; const created = []; const pushes = []; const chat = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })), panel: {} }, directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: { chat: 0 }, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src0, tag, text, o) => { const e = { src: src0, tag, text, data: o?.data, ts: new Date().toISOString(), at: Date.now() }; events.push(e); return e; }, push: (type, payload) => pushes.push({ type, ...payload }), clients: new Set(['tab']), recent: events },
    chatPost: (m) => { chat.push(m); return { id: `m${chat.length}`, ...m }; }, artifacts: { list: () => [], find: () => null }, view: { get: () => ({ stage: { tab: TAB } }) },
    tasks: { create: async (spec, by) => { created.push({ ...spec, by, at: Date.now() }); return { task: { id: `t${created.length}` } }; }, list: () => [], attached: (id) => id === 'alpha' }, addressOf: () => null,
    handFloor: async () => {}, inject() {}, sysItem: (x) => x, paintMs: 0, clipWaitMs: 5000, floorWaitMs: 300, wheelMs: 120, nudgeMs: 0,
    ...extra,
  };
  return { ctx, events, created, pushes, chat };
}
const OK = { ok: true, visible: true, done: 1, ms: 20, state: {} };
function stubPlayer(r, { auto = true } = {}) {
  const issued = []; const sent = []; let n = 0;
  r.ctx.walk = createWalkthrough(r.ctx, {
    render: async () => { await sleep(2); return `/audio/say-${++n}.mp3`; }, clone: async (u) => `${u}-again-${++n}`,
    issue: (by, text, url, o) => { issued.push({ text, url, at: Date.now(), o }); F.onClipIssued(r.ctx, by, url); if (auto) setTimeout(() => F.onClipFate(r.ctx, url, 'played'), 15); },
    show: async () => ({ ok: true }),
    drive: async (by, steps, o) => {
      if (o?.alive && !o.alive()) return { ok: false, error: { code: 'cancelled' } };
      sent.push({ steps, at: Date.now() }); if (steps[0].do !== 'prepare') await sleep(10);
      return { ...OK, tab: o?.tab || TAB };
    },
    canvasOf: () => ({ id: TAB, url: URL0 }),
  });
  return { issued, sent, walk: r.ctx.walk };
}
const said = (issued) => issued.map((x) => x.text);
const DECK = (n) => Array.from({ length: n }, (_, i) => ({ drive: [{ do: 'play', frame: `na-deck/0${i + 1}-slide` }], say: `Slide ${i + 1}.` }));

// ---------- B296: a promise keeps the task open ----------
test('B296 (16:44:10): "On it. Drawing how the room works now." only promises; t1 stays open until the board lands', () => {
  assert.equal(answerAct('room.say', { text: 'On it. Drawing how the room works now.' }), null, 'the call\'s own line');
  for (const t of ['Drawing it now.', 'On it, pulling up the canvas now.', "I'm building a short deck now.", "I'll draw how the room works.", 'Let me sketch it.', 'Okay, one sec. Building the board next.']) assert.ok(onlyPromises(t), t);
  // answers stay answers (B132 review), and a long line is never only a promise
  for (const t of ['On item two, the date is Friday.', 'Friday.', 'Everything is ready now.', 'Nothing now.', "Yes, I'll be there.", 'Showing the costs now: twelve thousand a month.',
    'Pausing. I am building a short new deck now, and you will see it appear on the canvas as I make it.']) assert.equal(onlyPromises(t), false, t);
  assert.equal(answerAct('room.say', { text: 'Four of the six lanterns are ticked.' }), 'said its answer');
});

// ---------- B297: an ask to a named agent is its task ----------
const ROSTER = { directorId: 'director', config: { participants: PEOPLE } };
test('B297 (16:44:01): "please Alpha get ready for presentation later on" is Alpha\'s task', () => {
  const t = 'And then, in the meantime, please Alpha get ready for presentation later on.';
  assert.equal(TK.requestOf(ROSTER, t)?.to, 'alpha', 'the call\'s own words');
  assert.equal(TK.requestOf(ROSTER, 'Can you please, Alpha, make a new slide deck?')?.to, 'alpha');
  assert.equal(TK.requestOf(ROSTER, 'Please Alpha, start.')?.to, 'alpha');
  // not an ask: praise, talk about it, its work, two agents (the host coordinates), a refusal
  for (const x of ['Thanks please Alpha is great.', 'I said please to Alpha earlier.', "please Alpha's deck first", 'Please Alpha and Claude draw it.', "Please don't, Alpha, touch that.",
    'Claude, draw the board. And please Alpha get ready.']) assert.equal(TK.requestOf(ROSTER, x), null, x);
});

// ---------- B299: a no-op says so ----------
test('B299 (16:43:29): show_agenda on a drawer already closed says it already is, never "Done"', async () => {
  const r = stubRoom(); const { ctx } = r;
  let open = false;
  ctx.agenda = { list: () => [{ id: 1, status: 'now', text: 'Introductions' }] };
  ctx.view = { get: () => ({ agenda: open }), setAgenda: async (o) => (o === open ? { applied: false, unchanged: true } : ((open = o), { applied: true })) };
  const show = action('agenda.show').handler;
  const first = await show(ctx, { open: false }, { by: 'voice', kind: 'voice' });
  assert.equal(first.applied, false); assert.equal(first.already, true); assert.equal(first.no_reply, undefined, 'the host may say it is already closed');
  assert.match(first.note, /already closed/); assert.match(first.note, /never "Done"/);
  open = true; ctx.agendaAgreed = true;
  const close = await show(ctx, { open: false }, { by: 'voice', kind: 'voice' });
  assert.equal(close.applied, true); assert.equal(close.no_reply, true, 'a real close once agreed: the screen is the answer (B157)');
  const again = await show(ctx, { open: false }, { by: 'voice', kind: 'voice' });
  assert.equal(again.already, true); assert.match(again.note, /already closed/);
});

test('B299: set_view and set_ui on a screen already so: nothing is written, the result says so', async () => {
  const r = stubRoom(); const { ctx } = r;
  ctx.config.layout = 'talk';
  ctx.store = { writeJson: async () => {}, readJson: async () => null, serial: (_k, fn) => fn() };
  const list = [{ id: 'board.excalidraw', kind: 'board' }];
  ctx.artifacts = { list: () => list, find: (n) => list.find((a) => a.id === n) || null };
  ctx.view = await createView(ctx, { artifacts: ctx.artifacts });
  const set = action('view.set').handler;
  const one = await set(ctx, { focus: 'board.excalidraw', reason: 'the board' }, { by: 'voice', kind: 'voice', channel: 'voice' });
  assert.notEqual(one.applied, false);
  const layouts = r.events.filter((e) => e.tag === 'LAYOUT').length;
  const two = await set(ctx, { focus: 'board.excalidraw', reason: 'the board' }, { by: 'voice', kind: 'voice', channel: 'voice' });
  assert.equal(two.applied, false); assert.equal(two.unchanged, true); assert.equal(two.already, true);
  assert.match(two.note, /already up/); assert.equal(r.events.filter((e) => e.tag === 'LAYOUT').length, layouts, 'no "no change" layout line');
  // an agent's tour showing the page it is on is untouched (a walkthrough step that shows the same page again)
  const tour = await ctx.view.change({ focus: 'board.excalidraw' }, 'director', { asked: true });
  assert.equal(tour.applied, true);
  // set_ui: the theme already dark
  ctx.state.ui = { theme: 'dark' };
  const ui = await setUi(ctx, { theme: 'dark' }, { by: 'voice', kind: 'voice' });
  assert.equal(ui.already, true); assert.match(ui.note, /never "Done"/);
  const ui2 = await setUi(ctx, { theme: 'light' }, { by: 'voice', kind: 'voice' });
  assert.equal(ui2.already, undefined); assert.match(ui2.note, /^Done/);
});

// ---------- B300: the floor after an attached agent's line ----------
test('B300 (16:48:52 to 16:49:23): Alpha\'s line beside its own paused tour gives the floor back; its tour lines still hold it', async () => {
  const r = stubRoom({ followMs: 40 }); const { ctx } = r;
  const tourLines = new Set(['/a/step.mp3']);
  let status = 'paused';
  ctx.walk = { state: () => ({ by: 'alpha', status }), owns: (u) => tourLines.has(u), running: () => true };
  F.giveFloor(ctx, 'alpha', { why: 'Non-Alpha parents - the walkthrough' });
  assert.equal(ctx.floor?.to, 'alpha');
  // a line of the tour itself: the paused tour keeps the floor
  F.onClipIssued(ctx, 'alpha', '/a/step.mp3', 'Six parents, six first touches.');
  F.onClipFate(ctx, '/a/step.mp3', 'played');
  await sleep(80);
  assert.equal(ctx.floor?.to, 'alpha', 'a tour line between its pages holds the floor');
  // the call's line, said beside the paused tour while Alpha builds the new deck
  F.onClipIssued(ctx, 'alpha', '/a/say.mp3', 'The five slides are on the canvas now, still empty. Watch them fill in as I write each one.');
  F.onClipFate(ctx, '/a/say.mp3', 'played');
  await until(() => !ctx.floor, 1000);
  assert.ok(r.events.some((e) => e.tag === 'FLOOR' && /B300/.test(e.text)), 'released with its reason');
  // a playing tour holds it, as before
  status = 'playing';
  F.giveFloor(ctx, 'alpha', { why: 'tour' });
  F.onClipIssued(ctx, 'alpha', '/a/say2.mp3', 'A line.');
  F.onClipFate(ctx, '/a/say2.mp3', 'played');
  await sleep(80);
  assert.equal(ctx.floor?.to, 'alpha');
  // an agent not attached (a job): unchanged (its room block releases it)
  ctx.floor = null; status = 'done';
  F.giveFloor(ctx, 'codex', { why: 'its answer' });
  F.onClipIssued(ctx, 'codex', '/c/1.mp3', 'I am Codex.');
  F.onClipFate(ctx, '/c/1.mp3', 'played');
  await sleep(80);
  assert.equal(ctx.floor?.to, 'codex');
});

// ---------- B294: the go presents a page landed in silence whose line was cut ----------
test('B294 (16:46:35 to 16:47:12): the cover line cut, a goto back to it lands in silence, "Go for it" says the cover line', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r, { auto: false });
  walk.start('alpha', DECK(3), { pace: 'auto' });
  await until(() => issued.length === 1);
  F.onClipFate(r.ctx, issued[0].url, 'cut'); // "Stop" at 16:46:35: the cover line cut after 6.7 s
  await until(() => walk.state()?.status === 'paused');
  walk.control('goto', { n: 1, by: 'alpha' }); // Alpha's own goto at 16:46:56
  await until(() => walk.state()?.status === 'waiting');
  await sleep(40);
  assert.equal(issued.length, 1, 'the goto itself is silent (B156)');
  assert.ok(r.events.some((e) => e.tag === 'WALK' && /in silence: waits for Nic \(continue says its line/.test(e.text)));
  walk.control('resume', { by: 'alpha' }); // Alpha's resume at 16:46:59: its own page, its line may be finished on it
  await until(() => issued.length === 2);
  assert.deepEqual(said(issued), ['Slide 1.', 'Slide 1.'], 'the cover line, not slide 2');
  assert.equal(walk.state().at, 0);
  walk.stop();
});

test('B294: Nic\'s go on the cut page presents it; a page heard in full still goes on (B156)', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r, { auto: false });
  walk.start('alpha', DECK(3), { pace: 'auto' });
  await until(() => issued.length === 1);
  F.onClipFate(r.ctx, issued[0].url, 'cut');
  await until(() => walk.state()?.status === 'paused');
  walk.control('goto', { n: 1, by: 'alpha' });
  await until(() => walk.state()?.status === 'waiting');
  assert.equal(walk.onHuman('Yes, we can see the slide deck. Go for it.'), 'control');
  await until(() => issued.length === 2);
  assert.equal(issued[1].text, 'Slide 1.', 'his go: the cover with its line');
  F.onClipFate(r.ctx, issued[1].url, 'played');
  await until(() => issued.length === 3);
  assert.equal(issued[2].text, 'Slide 2.');
  F.onClipFate(r.ctx, issued[2].url, 'played');
  // heard in full: back lands in silence, continue goes on to the next page (B156 unchanged)
  await until(() => issued.length === 3 && walk.state()?.at >= 1);
  walk.control('goto', { n: 1, by: 'human' });
  await until(() => walk.state()?.status === 'waiting' && walk.state().at === 0);
  const n = issued.length;
  walk.control('resume', { by: 'human' });
  await until(() => issued.length === n + 1);
  assert.equal(issued.at(-1).text, 'Slide 2.', 'a line he heard in full is not said again');
  walk.stop();
});

// ---------- B293: the presenter's canvas ----------
const BRIEF = 'Purpose: Sam shows Conn to a friend. Alpha presents its pricing deck for new customers (~/acme-site design/scenes/na-deck) on its Marver canvas (http://localhost:4805/#/b/non-alpha-deck), using its saved walkthrough design/scenes/na-deck/_walkthrough.json exactly as saved.';
const PLAN = [{ drive: [{ do: 'ui', all: false }, { do: 'play', frame: 'na-deck/01-cover', as: 'prototype', device: 'laptop' }], say: 'This is about the customers who have not tried Acme yet.' }];
test('B293: the presenter\'s known canvas, from the brief (the call\'s own), the settings or an archived tab of its own', async () => {
  const r = stubRoom(); const { ctx } = r;
  ctx.store = { readText: async (k) => (k === 'brief.md' ? BRIEF : '') };
  assert.deepEqual(await knownCanvas(ctx, PLAN, 'alpha'), { url: URL0, from: 'the room\'s brief' });
  // two local addresses: the one next to the deck it plays
  ctx.store.readText = async () => 'Codex builds on http://localhost:5173/ (its app). Alpha presents na-deck at http://localhost:4805/#/b/non-alpha-deck.';
  assert.equal((await knownCanvas(ctx, PLAN, 'alpha'))?.url, URL0);
  ctx.store.readText = async () => 'Two apps: http://localhost:5173/ and http://localhost:3000/.';
  assert.equal(await knownCanvas(ctx, PLAN, 'alpha'), null, 'nothing says which: no guess');
  ctx.config.participants.find((p) => p.id === 'alpha').canvas = 'http://localhost:4805/#/b/family-demo';
  assert.equal((await knownCanvas(ctx, PLAN, 'alpha'))?.url, 'http://localhost:4805/#/b/family-demo', 'its canvas in the settings');
  ctx.artifacts.list = () => [{ id: TAB, kind: 'app', url: URL0, writer: 'director', title: 'Alpha canvas', archived: true, at: '2026-12-19T15:46:37Z' }];
  assert.deepEqual(await knownCanvas(ctx, PLAN, 'alpha'), { url: URL0, id: TAB, archived: true, from: 'an archived tab' });
});

test('B293 (16:46:27): walkthrough.start with no canvas in the room opens the known one, on the stage, and step 1 waits for it', async () => {
  const r = stubRoom(); const { ctx } = r;
  ctx.store = { readText: async (k) => (k === 'brief.md' ? BRIEF : '') };
  const opened = []; const changes = []; let started = null;
  let list = [];
  ctx.artifacts = { list: () => list, find: (n) => list.find((a) => a.id === n) || null,
    openUrl: async (url, title, by) => { const a = { id: TAB, kind: 'app', url, title, writer: by, at: new Date().toISOString() }; list = [...list, a]; opened.push({ url, title, by }); return { artifact: a }; } };
  let view = { rev: 1, layout: { orb: 'full', stage: 'hidden', panel: 'hidden' }, stage: { tab: null } };
  ctx.view = { get: () => view, change: async (spec, by, o) => { changes.push({ spec, by, o }); view = { ...view, layout: { ...view.layout, stage: 'open' }, stage: { tab: spec.focus } }; return { applied: true }; } };
  ctx.canvas = { candidate: () => null };
  ctx.walk = { start: (by, plan, o) => { started = o; return { state: { id: 'w2', by } }; } };
  const out = await action('walkthrough.start').handler(ctx, { steps: PLAN, title: 'Non-Alpha parents - the walkthrough' }, { by: 'alpha', kind: 'agent' });
  assert.equal(out.ok, true);
  assert.deepEqual(opened, [{ url: URL0, title: 'Alpha canvas', by: 'alpha' }]);
  assert.equal(changes[0].spec.focus, TAB, 'on the stage, alone'); assert.equal(changes[0].o.asked, true);
  assert.equal(started.canvas, TAB, 'step 1 waits for it to say ready (B148)');
  assert.ok(r.events.some((e) => e.tag === 'CANVAS' && /opened http:\/\/localhost:4805.*the room's brief.*B293/.test(e.text)));
  // a canvas already in the room: nothing new is opened
  opened.length = 0;
  await action('walkthrough.start').handler(ctx, { steps: PLAN }, { by: 'alpha', kind: 'agent' });
  assert.equal(opened.length, 0);
});

test('B293: the director\'s setup opens the presenter\'s canvas before handing over', () => {
  const s = src('skill/SKILL.md');
  assert.match(s, /Open the presenter's canvas before handing over/);
  assert.match(src('skill/director/room.md'), /setup step 9 in SKILL\.md/);
});

// ---------- B295: an attached agent's silence after his ask ----------
function holdingRoom({ task = {}, extra = {} } = {}) {
  const r = stubRoom({ attachedAckMs: 40, holdingMs: 10_000, ...extra });
  const lines = [];
  const tasks = [{ id: 't7', from: 'human', to: 'alpha', status: 'queued', owner: null, created: new Date().toISOString(), said_at: new Date().toISOString(), ...task }];
  r.ctx.tasks = { list: () => tasks, attached: (id) => id === 'alpha', sessionLive: (id) => id === 'alpha' };
  r.ctx.memory = { info: () => ({ statuses: {} }) };
  const h = createHolding(r.ctx, { say: async (by, text) => lines.push({ by, text }) });
  return { ...r, h, lines, tasks };
}
test('B295 (16:48:04): a task to Alpha (attached) with nothing from it after about 4 s: "Alpha\'s on it.", once', async () => {
  assert.equal(ATTACHED_ACK_MS, 4000);
  const x = holdingRoom();
  x.h.onTurn('Alpha, can you pause and just, like, make a new slide deck where on the Canva and show me the Canva when you do it?');
  await until(() => x.lines.length === 1, 1000);
  assert.deepEqual(x.lines, [{ by: 'voice', text: "Alpha's on it." }]);
  assert.ok(x.events.some((e) => e.tag === 'HOLDING' && /B295/.test(e.text) && e.data?.attached));
  // his "went on" re-arms the turn: the same task never gets a second line
  x.h.onTurn("But we don't know about Alpha's school yet, so it needs to be clear.");
  await sleep(120);
  assert.equal(x.lines.length, 1);
  x.h.stop();
});

test('B295: no line when Alpha accepted, spoke, showed something or is not attached, or the room is not quiet', async () => {
  const cases = [
    ['accepted', { task: { status: 'accepted', owner: 'alpha' } }],
    ['a job', { task: { owner: 'job:j3' } }],
  ];
  for (const [name, o] of cases) {
    const x = holdingRoom(o);
    x.h.onTurn('Alpha, make a new slide deck.');
    await sleep(120);
    assert.equal(x.lines.length, 0, name); x.h.stop();
  }
  for (const tag of ['VOICE', 'ACTION', 'CHAT']) {
    const x = holdingRoom();
    x.h.onTurn('Alpha, make a new slide deck.');
    x.ctx.bus.emit('alpha', tag, 'something of its own', { data: tag === 'ACTION' ? { action: 'walkthrough.control', ok: true } : {} });
    await sleep(120);
    assert.equal(x.lines.length, 0, tag); x.h.stop();
  }
  const codex = holdingRoom({ task: { to: 'codex' } });
  codex.h.onTurn('Codex, check it.');
  await sleep(120);
  assert.equal(codex.lines.length, 0, 'not attached'); codex.h.stop();
  const busy = holdingRoom({ extra: { rtState: { speaking: true } } });
  busy.h.onTurn('Alpha, make a new slide deck.');
  await sleep(600);
  assert.equal(busy.lines.length, 0, 'Conn speaking: no line over it'); busy.h.stop();
});

test('B295: the agent guide says accept first', () => {
  assert.match(src('skill/agent/SKILL.md'), /Accept first, then work \(B295\)/);
  assert.match(src('skill/agent/voice.md'), /Accept before\s+you read, plan or build \(B295\)/);
});

// ---------- B298: an agent's clip goes silent about 0.3 s into his voice ----------
function keeperRun({ near = false, step = false, kind = 'clip', heard = '', ms = 3000 } = {}) {
  let now = 0; let cutAt = null; let holdAt = null;
  const k = new T.TurnKeeper(
    { now: () => now, listening: () => true, captions: () => true, heard: () => ({ text: now > 300 ? heard : '', lastWordAt: heard && now > 300 ? 300 : 0, finished: false }), voiceAt: () => now, strongAt: () => now, clear: () => true, nearMic: () => near, names: () => ['Claude', 'Codex', 'Alpha'], patienceMs: () => 800 },
    { finish() {}, take() {}, cut: () => { if (cutAt === null) cutAt = now; }, hold: () => { if (holdAt === null) holdAt = now; }, judged() {} });
  k.started('t', { kind, step, line: () => "I'm Codex, OpenAI's coding agent, and I run on GPT-6.", playing: () => cutAt === null, ducked: true });
  for (now = 50; now <= ms && cutAt === null; now += 50) k.look();
  return { cutAt, holdAt };
}
test('B298 (16:44:39, Codex 1.6 s into Nic\'s words): a clip that is no presentation step is held silent about 0.3 s into his voice, on a laptop mic too', () => {
  assert.equal(T.CLIP_HOLD_RUN_MS, 250);
  const far = keeperRun();
  assert.ok(far.holdAt !== null && far.holdAt <= 300, `held at ${far.holdAt} ms on a laptop mic`);
  assert.ok(far.cutAt >= T.HOST_SILENT_MS, 'a hold is not a cut: the cut rules are as before');
  const near = keeperRun({ near: true });
  assert.ok(near.holdAt <= 300 && near.cutAt >= 400, 'near mic: held, then cut by B235\'s run');
  // a presentation step keeps its tolerance; Conn's own voice is never held; a "yeah" holds nothing
  assert.equal(keeperRun({ step: true }).holdAt, null);
  assert.ok(keeperRun({ step: true }).cutAt >= T.HOST_SILENT_MS);
  assert.equal(keeperRun({ kind: 'voice' }).holdAt, null);
  const yeah = keeperRun({ heard: 'Yeah.', ms: 1000, near: true });
  assert.equal(yeah.cutAt, null); assert.ok(yeah.holdAt !== null && yeah.holdAt <= 300, 'held before the captions had it; it goes on when his sound ends (B173)');
});

// ---------- review of fix/s21-showcase (Codex, 19 Dec) ----------
test('review P1, P2, P3: the known canvas is a loopback address, the most specific match, no guess between two, agenda details read', async () => {
  const r = stubRoom(); const { ctx } = r;
  const brief = (t) => { ctx.store = { readText: async (k) => (k === 'brief.md' ? t : '') }; };
  brief('Alpha presents on its canvas at https://localhost.example.com/ tonight.');
  assert.equal(await knownCanvas(ctx, PLAN, 'alpha'), null, 'never a host that only starts with "localhost"');
  ctx.config.participants.find((p) => p.id === 'alpha').canvas = 'http://localhost.evil.test/';
  assert.equal(await knownCanvas(ctx, PLAN, 'alpha'), null, 'nor in the settings');
  delete ctx.config.participants.find((p) => p.id === 'alpha').canvas;
  const SALES = [{ drive: [{ do: 'play', frame: 'alpha-sales/01-cover' }], say: 'Sales.' }];
  brief('Alpha has two canvases: http://localhost:4805/#/b/alpha-notes and http://localhost:4806/#/b/alpha-sales.');
  assert.equal((await knownCanvas(ctx, SALES, 'alpha'))?.url, 'http://localhost:4806/#/b/alpha-sales', 'the deck it plays, not the first "alpha"');
  assert.equal(await knownCanvas(ctx, [{ drive: [{ do: 'play', frame: 'other/01-x' }], say: 'x' }], 'alpha'), null, 'both name only Alpha: a tie, no guess');
  brief('');
  ctx.agenda = { text: () => '1. Alpha presents', list: () => [{ id: 1, text: 'Alpha presents', title: 'Deck', detail: 'Canvas: http://localhost:4805/#/b/non-alpha-deck' }] };
  assert.equal((await knownCanvas(ctx, PLAN, 'alpha'))?.url, URL0, 'an item\'s detail');
});

test('review P2: "Pricing is final now." and "Training starts now." are answers, not promises', () => {
  for (const t of ['Pricing is final now.', 'Training starts now.', 'Shipping closed now.']) assert.equal(onlyPromises(t), false, t);
  for (const t of ['Building slides now.', 'Pulling this up now.', 'On it. Drawing how the room works now.']) assert.ok(onlyPromises(t), t);
});

test('review P2: "please <agent>" keeps its refusals and never routes a product or a verb', () => {
  for (const t of ["Please Alpha don't do that.", 'Please Alpha never publish the slides.', 'The goal is to please Alpha customers.', 'So please Alpha Academy parents.']) assert.equal(TK.requestOf(ROSTER, t), null, t);
  assert.equal(TK.requestOf(ROSTER, 'And then, in the meantime, please Alpha get ready for presentation later on.')?.to, 'alpha');
});

test('review P2, P3: agenda.show no-op semantics are the host\'s only; a short room\'s already-open drawer never reads the items', async () => {
  const r = stubRoom(); const { ctx } = r;
  let open = true;
  ctx.agenda = { list: () => [{ id: 1, status: 'now', text: 'Introductions' }] };
  ctx.view = { get: () => ({ agenda: open }), setAgenda: async (o) => (o === open ? { applied: false, unchanged: true } : ((open = o), { applied: true })) };
  const show = action('agenda.show').handler;
  const agent = await show(ctx, { open: true }, { by: 'director', kind: 'agent' });
  assert.equal(agent.applied, true); assert.equal(agent.already, undefined, 'an agent gets what it got before');
  ctx.agendaAgreed = true;
  const human = await show(ctx, { open: true }, { by: 'human', kind: 'human' });
  assert.equal(human.applied, true); assert.equal(human.no_reply, true);
  ctx.agendaAgreed = false;
  const src0 = src('server/actions.mjs');
  assert.match(src0, /openingShortOf\(ctx\) \? 'Never read the items out/, 'the short-room script for an unchanged open');
});

test('review P2: no "on it" while the session is unconfirmed, on a routing WALK line alone, past the cooldown, or in a pause', async () => {
  const checking = holdingRoom({ task: { checking: true } });
  checking.h.onTurn('Alpha, make a new slide deck.'); await sleep(120);
  assert.equal(checking.lines.length, 0, 'still checking its presence'); checking.h.stop();
  const gone = holdingRoom();
  gone.ctx.tasks.sessionLive = () => false;
  gone.h.onTurn('Alpha, make a new slide deck.'); await sleep(120);
  assert.equal(gone.lines.length, 0, 'not seen'); gone.h.stop();
  // the room's own WALK line in the presenter's name ("Nic went on to Alpha: t7") is no sign from Alpha
  const walk = holdingRoom();
  walk.h.onTurn('Alpha, make a new slide deck.');
  walk.ctx.bus.emit('alpha', 'WALK', "Alpha's walkthrough w2: Nic went on to Alpha: t7");
  await until(() => walk.lines.length === 1, 1000); walk.h.stop();
  // a second task for Alpha within a minute: B132's gap
  const two = holdingRoom();
  two.h.onTurn('Alpha, make a deck.'); await until(() => two.lines.length === 1, 1000);
  two.tasks.push({ id: 't8', from: 'human', to: 'alpha', status: 'queued', owner: null, created: new Date().toISOString(), said_at: new Date().toISOString() });
  two.h.onTurn('Alpha, and a second one.'); await sleep(150);
  assert.equal(two.lines.length, 1, 'one line a minute'); two.h.stop();
  // B266: "give me a second" paused the room
  const paused = holdingRoom({ extra: { humanPause: { at: Date.now() } } });
  paused.h.onTurn('Alpha, make a new slide deck.'); await sleep(120);
  assert.equal(paused.lines.length, 0, 'paused'); paused.h.stop();
});

test('review P2: the "on it" retries outlive the doing-note line\'s settle (B157)', async () => {
  const x = holdingRoom({ extra: { holdingMs: 30, rtState: { speaking: true } } });
  x.ctx.walk = { state: () => ({ by: 'alpha', status: 'paused' }) }; // presenting: the doing-note line settles at 30 ms
  x.h.onTurn('Alpha, make a new slide deck.');
  await sleep(150);
  assert.ok(x.events.some((e) => e.tag === 'HOLDING' && /presenting/.test(e.text)), 'the doing-note line let go');
  x.ctx.rtState.speaking = false; // the room goes quiet while the "on it" still retries
  await until(() => x.lines.length === 1, 2000);
  x.h.stop();
});

test('review P2: a tour line after a line beside the paused tour cancels the release armed for the first', async () => {
  const r = stubRoom({ followMs: 60 }); const { ctx } = r;
  const tourLines = new Set(['/a/step.mp3']);
  let status = 'paused';
  ctx.walk = { state: () => ({ by: 'alpha', status }), owns: (u) => tourLines.has(u), running: () => true };
  F.giveFloor(ctx, 'alpha', { why: 'tour' });
  F.onClipIssued(ctx, 'alpha', '/a/say.mp3', 'An update beside the tour.');
  F.onClipFate(ctx, '/a/say.mp3', 'played'); // the release is armed (60 ms)
  status = 'playing';
  F.onClipIssued(ctx, 'alpha', '/a/step.mp3', 'The next slide.');
  status = 'waiting';
  F.onClipFate(ctx, '/a/step.mp3', 'played');
  await sleep(120);
  assert.equal(ctx.floor?.to, 'alpha', 'the tour spoke again: it holds the floor');
});

test('review P2: what was said in full moves with its step when an insert shifts it', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r);
  walk.start('alpha', DECK(3), { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting');
  walk.onHuman('Next.');
  await until(() => issued.length === 2 && walk.state()?.status === 'waiting');
  walk.control('goto', { n: 1, by: 'human' });
  await until(() => walk.state()?.status === 'waiting' && walk.state().at === 0);
  walk.insert('alpha', [{ say: 'An aside.' }], { at: 'next' });
  // slide 2 moved to step 3; a goto to it (the deck's slide 2) lands in silence and continue goes on (said in full)
  walk.control('goto', { n: 2, by: 'human' });
  await until(() => walk.state()?.status === 'waiting' && walk.state().at === 2);
  await sleep(40);
  assert.ok(!r.events.some((e) => e.tag === 'WALK' && /continue says its line, which was cut/.test(e.text)), 'slide 2 is still said in full');
  walk.stop();
});

// ---------- the contract ----------
test('S21: the contract has its section', () => {
  const c = src('docs/contract.md');
  assert.match(c, /^## S21 /m);
});
