// S20 (17 Dec, Tests 8 and 9: Alpha presents, take 1 stopped, take 2 recorded): B282 to B287, B289.
// - B286: two dials. The floor (presentation, panel, working) and recording (on, off); a room where an agent presents
//   starts on presentation; the human's words set them; Conn is told to; the director picks from the purpose, never the cast.
// - B282: "set up the deck", "a good starting screen": staged, step 1's page silent, waiting for his go.
// - B283: no bench task nobody asked for (opt-in), and none while the presenter is alone.
// - B284: the director's private note to one agent.
// - B285: a panel of one never votes on its own point: a fixed bar.
// - B287: "Keep going." with an ask: no acknowledgement over the playing line; a cut line is said again.
// - B289: "restart from slide five" on "Swing five" (slide 16) is that slide.
// The human's lines follow the 17 Dec Test 8 and Test 9 rooms; the brief (test/fixtures/s20-t8-brief.md) is made up.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// S20 review (P1): the room's runtime home and its providers are the test's own, set before any server module loads
// (never the user's ~/.conn-live current.json or call history)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s20-')));
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const F = await import('../server/floor.mjs');
const M = await import('../server/room-mode.mjs');
const P = await import('../server/panel.mjs');
const D = await import('../server/directives.mjs');
const { parseControl, createWalkthrough, asksStage, takesOffer, titleNumber, ackOnly, MAX_STEPS } = await import('../server/walkthrough.mjs');
const { ACTIONS } = await import('../server/actions.mjs');
const { benchSkip } = await import('../server/bench.mjs');
const { buildConfig, validate } = await import('../server/config.mjs');
const { createBus, seesPrivate } = await import('../server/bus.mjs');
const { deckSteps } = await import('../server/deck.mjs');

const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(5); } }

// Nic's exact words
const T8_INTRO = "Yes. Please make sure all the agents are ready to go. I'm gonna introduce the presentation to my colleagues, and then I'm gonna ask you guys to jump in and Alpha to present. Alpha could already get the slide deck set up at the start so we have a good starting screen."; // 20:14:29
const T8_NO_PANEL = 'Hey guys, no panel please. This is a presentation. Keep going.'; // 20:18:52
const T8_STOP = "Okay, we have to stop, guys. This is bad. Claude already said that with the presentation, there is no panel, there is no blind votes. It's only the presentation going through and the other agents don't interfere the presenter."; // 20:19:24
const T8_START = 'Alpha, please start the presentation.'; // 20:16:23
const T9_RESTART = "You're stuck. Please restart from slide five, please."; // 20:29:24
const T8_BRIEF = src('test/fixtures/s20-t8-brief.md');

// ---------- a stub room and player (test/s19-tour.test.mjs) ----------
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'en-us-elio' },
  { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'coral', attached: true },
  { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex', runtime: 'codex', voice: 'auto' },
];
const TAB = 'alpha-canvas.url'; const URL0 = 'http://localhost:4805/';
function stubRoom(extra = {}) {
  const events = []; const created = []; const pushes = []; const chat = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })), panel: {} }, directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: { chat: 0 }, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src0, tag, text, o) => events.push({ src: src0, tag, text, data: o?.data, at: Date.now() }), push: (type, payload) => pushes.push({ type, ...payload }), clients: new Set(['tab']), recent: [] },
    chatPost: (m) => { chat.push(m); return { id: `m${chat.length}`, ...m }; }, artifacts: { list: () => [], find: () => null }, view: { get: () => ({ stage: { tab: TAB } }) },
    tasks: { create: async (spec, by) => { created.push({ ...spec, by, at: Date.now() }); return { task: { id: `t${created.length}` } }; }, list: () => [] }, addressOf: () => null,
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
const moves = (sent) => sent.filter((x) => !['prepare', 'state'].includes(x.steps[0].do));
const lastFrame = (sent) => moves(sent).at(-1)?.steps.find((x) => x.do === 'play')?.frame;
const said = (issued) => issued.map((x) => x.text);
const play = (frame, say) => ({ drive: [{ do: 'play', frame }], say });

// ---------- B286: the two dials ----------
test('B286: two dials, the floor and recording; the old single mode still reads and sets', () => {
  const r = stubRoom(); const { ctx } = r;
  assert.equal(M.floorOf(ctx), 'working', 'no config, no purpose: an open session'); assert.equal(M.recordingOn(ctx), false);
  ctx.purposeFloor = M.purposeFloor(T8_BRIEF);
  assert.equal(ctx.purposeFloor, 'presentation', 'Test 8\'s brief: Alpha presents');
  assert.equal(M.floorOf(ctx), 'presentation'); assert.equal(M.recordingOn(ctx), false, 'a presentation is not a recording by default');
  assert.equal(M.purposeFloor('Purpose: decide the Q1 pricing together.\nMode: presentation'), null, 'the Mode line is not the purpose');
  // config.json wins over the purpose; the old mode maps
  ctx.config.mode = 'working'; assert.equal(M.floorOf(ctx), 'panel'); assert.equal(M.recordingOn(ctx), false);
  ctx.config.mode = 'recording'; assert.equal(M.floorOf(ctx), 'presentation'); assert.equal(M.recordingOn(ctx), true);
  ctx.config.floor = 'working'; ctx.config.recording = false; assert.equal(M.floorOf(ctx), 'working'); assert.equal(M.recordingOn(ctx), false);
  delete ctx.config.mode; delete ctx.config.floor; delete ctx.config.recording;
  // either dial, at any time
  const a = M.setRoom(ctx, { recording: true }, 'human');
  assert.equal(a.changed, true); assert.equal(a.floor, 'presentation'); assert.equal(a.recording, true);
  assert.ok(r.pushes.some((p) => p.type === 'room-mode' && p.floor === 'presentation' && p.recording === true));
  assert.ok(r.events.some((e) => e.tag === 'MODE' && /Nic set the room to Presentation · Rec/.test(e.text)));
  assert.equal(M.setRoom(ctx, { floor: 'panel' }, 'director').recording, true, 'one dial leaves the other');
  assert.equal(M.panelOn(ctx), false, 'recording: no panel, even on floor panel');
  M.setRoom(ctx, { recording: false }, 'voice');
  assert.equal(M.panelOn(ctx), true);
  assert.equal(M.setMode(ctx, 'recording', 'human').mode, 'recording');
  assert.deepEqual([M.floorOf(ctx), M.recordingOn(ctx)], ['presentation', true], 'old "recording": presentation, recording on');
  assert.throws(() => M.setRoom(ctx, { floor: 'meeting' }, 'human'), /floor must be one of presentation, panel, working/);
  assert.deepEqual(validate({ ...buildConfig('/tmp/x', { participants: PEOPLE }).config, floor: 'presentation', recording: true }), []);
  assert.ok(validate({ ...buildConfig('/tmp/x', { participants: PEOPLE }).config, floor: 'show' }).some((e) => /floor must be one of/.test(e)));
});

test('B286: Nic\'s Test 8 lines set the dials on his own turn: "no panel" and "this is a presentation" the floor, "I\'m recording" recording', () => {
  assert.ok(M.asksPresentation(T8_NO_PANEL)); assert.ok(!M.asksRecordingOn(T8_NO_PANEL), 'a presentation, not a recording');
  assert.ok(M.asksPresentation(T8_INTRO), '"introduce the presentation to my colleagues"');
  assert.ok(M.asksPresentation(T8_STOP));
  assert.ok(M.asksRecordingOn("We're recording this for the team.")); assert.ok(M.asksRecordingOn("I'm recording."));
  for (const t of ['Is this a presentation?', 'This is not a presentation, we work on it together.', 'Can you present it?', 'Go to the next slide.']) assert.ok(!M.asksRecording(t), t);
  assert.deepEqual(M.roomFromWords(T8_NO_PANEL), { floor: 'presentation' });
  assert.deepEqual(M.roomFromWords("I'm recording this. No panel."), { recording: true, floor: 'presentation' });
  assert.equal(M.modeFromWords(T8_NO_PANEL), 'recording', 'the old single value: the presenter alone');
  // the room acts on his turn itself (floor.mjs onHumanTurn), before anything else reads it
  const r = stubRoom(); const { ctx } = r;
  ctx.state.floor = 'panel'; ctx.state.recording = false;
  F.onHumanTurn(ctx, T8_NO_PANEL);
  assert.equal(M.floorOf(ctx), 'presentation'); assert.equal(M.recordingOn(ctx), false);
  F.onHumanTurn(ctx, "Okay, we're recording now.");
  assert.equal(M.recordingOn(ctx), true);
});

test('B286: presentation holds the others unless Nic pulls one in; recording also stops the room\'s "Shall I continue?"', async () => {
  const tour = { id: 'w1', by: 'alpha', status: 'playing' };
  const r = stubRoom({ walk: { state: () => tour } }); const { ctx } = r;
  ctx.state.floor = 'presentation'; ctx.state.recording = false;
  assert.equal(F.heldByRecording(ctx, 'codex'), true, 'presentation: Codex waits');
  assert.equal(F.heldByRecording(ctx, 'alpha'), false);
  ctx.namedTurn = { at: Date.now(), ids: ['codex'], answered: new Set() };
  assert.equal(F.heldByRecording(ctx, 'codex'), false, 'Nic pulled Codex in: it answers');
  ctx.namedTurn = null;
  ctx.state.floor = 'working'; assert.equal(F.heldByRecording(ctx, 'codex'), false, 'an open session');
  ctx.state.recording = true; assert.equal(F.heldByRecording(ctx, 'codex'), true, 'recording: nothing interrupts the presenter');
  // the nudge: a paused tour says "Shall I continue?" on presentation, never while recording
  for (const [rec, want] of [[false, 1], [true, 0]]) {
    const q = stubRoom({ nudgeMs: 40 }); q.ctx.state.floor = 'presentation'; q.ctx.state.recording = rec;
    const { issued, walk } = stubPlayer(q);
    walk.start('alpha', [play('na-deck/01-cover', 'One.'), play('na-deck/02-three-circles', 'Two.')], { pace: 'wait' });
    await until(() => walk.state()?.status === 'waiting');
    await sleep(250);
    assert.equal(issued.filter((x) => x.o?.nudge).length, want, `recording ${rec}`);
    walk.stop(); F.closeFloor(q.ctx);
  }
});

test('B286: Conn has both dials; the director picks them from the room\'s purpose, never from the cast', () => {
  const room = ACTIONS.find((a) => a.name === 'room.mode');
  assert.deepEqual(Object.keys(room.schema.properties).sort(), ['floor', 'mode', 'reason', 'recording']);
  const tool = room.voice.find((v) => v.name === 'set_room_mode');
  assert.deepEqual(Object.keys(tool.schema.properties).sort(), ['floor', 'mode', 'recording']);
  assert.match(tool.description, /recording: true when the human says they are recording/);
  assert.match(tool.description, /"no panel"/); assert.match(tool.description, /introduce the presentation to my colleagues/);
  assert.match(tool.description, /floor: "presentation" when they say it is a presentation or "no panel"/, 'the instruction rides on the tool (the persona is at its budget)');
  const swarm = src('skill/director/swarm.md');
  assert.match(swarm, /Choose the dials from the room's purpose at setup, never from the cast \(B286\)/);
  assert.match(src('skill/director/room.md'), /never from the cast \(B286\)/);
  assert.equal(buildConfig('/tmp/x', { participants: PEOPLE }).config.floor, undefined, 'no default floor: the purpose decides');
});

test('B286, B284 server: the brief sets the floor; an agenda change is pushed; the director\'s private note reaches its agent alone and its answer stays private', async () => {
  const { startServer } = await import('../server/index.mjs');
  const { doAction } = await import('../server/actions.mjs');
    const dir = path.join(TMP, 'room');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.md'), 'Purpose: decide the referral plan together. This is a working session, not a presentation.');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'S20 room', room: { ack: false }, participants: PEOPLE }));
  const home = process.env.CONN_LIVE_HOME;
  let srv = null;
  for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: 5290 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  const ctx = srv.ctx;
  const DIRECTOR = { channel: 'cli' };
  try {
    await ctx.markStarted();
    assert.ok(fs.existsSync(home) && fs.readdirSync(home).length > 0, 'the runtime files are under the test\'s own home');
    assert.deepEqual([ctx.status().mode.floor, ctx.status().mode.recording], ['working', false], '"not a presentation" is no presentation');
    // S20 review (P2): an agenda that now says an agent presents moves the floor, and the tabs hear it
    const pushes = []; ctx.bus.tap((type, p) => { if (type === 'room-mode') pushes.push(p); });
    await doAction(ctx, 'agenda.add_item', { text: 'Alpha presents its updated deck', status: 'now' }, DIRECTOR);
    await until(() => ctx.status().mode.floor === 'presentation');
    assert.ok(pushes.some((p) => p.floor === 'presentation'), 'a room-mode push');
    // an explicit floor is kept even when it changes nothing, and outlives the agenda (S20 review P2)
    await doAction(ctx, 'room.mode', { floor: 'presentation' }, DIRECTOR);
    assert.equal(ctx.state.floor, 'presentation');
    const out = await doAction(ctx, 'room.mode', { recording: true }, { channel: 'voice' });
    assert.equal(out.recording, true); assert.equal(out.floor, 'presentation');
    await doAction(ctx, 'room.mode', { mode: 'working' }, DIRECTOR);
    assert.deepEqual([ctx.status().mode.floor, ctx.status().mode.recording], ['panel', false], 'the old value still works');
    // S23 B306: an agent in the room may set it (agents are first-class)
    const byAgent = await doAction(ctx, 'room.mode', { floor: 'panel' }, { channel: 'cli', by: 'codex' });
    assert.equal(byAgent.floor, 'panel');

    // B284, S23 B309: a note is context, never a task: an attached agent reads it once with note.read; nobody else does
    const tasks0 = ctx.tasks.list({ all: true }).length;
    const n1 = await doAction(ctx, 'room.chat', { text: 'ZEBRA hold on the cover until Nic says start.', to: ['alpha'] }, DIRECTOR);
    assert.equal(n1.task, null); assert.equal(ctx.tasks.list({ all: true }).length, tasks0, 'no task');
    assert.ok(!fs.existsSync(path.join(dir, 'tasks.jsonl')) || !fs.readFileSync(path.join(dir, 'tasks.jsonl'), 'utf8').includes('ZEBRA'));
    assert.ok(!ctx.bus.recent.some((e) => JSON.stringify(e).includes('ZEBRA')), 'the words are not in the feed');
    assert.ok(ctx.bus.recent.some((e) => e.tag === 'NOTE' && e.data?.to === 'alpha'), 'its watch is told a note waits');
    assert.deepEqual((await doAction(ctx, 'note.read', {}, { channel: 'cli', by: 'codex' })).notes, [], 'nobody else reads it');
    const read = await doAction(ctx, 'note.read', {}, { channel: 'cli', by: 'alpha' });
    assert.match(read.notes[0].text, /ZEBRA hold on the cover/);
    assert.deepEqual((await doAction(ctx, 'note.read', {}, { channel: 'cli', by: 'alpha' })).notes, [], 'read once');
    assert.ok(ctx.chatList().some((m) => m.private && m.thread === 'alpha' && /ZEBRA/.test(m.text)), 'it is in the private thread');
    // a local job agent: no job now; its next job carries the note's words in its prompt
    ctx.config.tasks = { ...(ctx.config.tasks || {}), accept_ms: 50, attach_ms: 50 };
    const jobs0 = ctx.jobs.list().length;
    const n2 = await doAction(ctx, 'room.chat', { text: 'WALRUS keep your point for the end.', to: ['codex'] }, DIRECTOR);
    assert.equal(n2.task, null); assert.equal(ctx.jobs.list().length, jobs0, 'no job started');
    const t2 = (await doAction(ctx, 'task.create', { to: 'codex', ask: 'One line on the referral plan.' }, DIRECTOR)).task;
    const owner = await until(() => String(ctx.tasks.get(t2.id)?.owner || '').startsWith('job:') && ctx.tasks.get(t2.id).owner);
    const job = ctx.jobs.get(owner.slice(4));
    assert.match(job.spec.prompt, /WALRUS keep your point/); assert.match(job.spec.prompt, /not a request, nothing to answer/);
    assert.ok(!ctx.bus.recent.some((e) => e.tag === 'JOB+' && /WALRUS/.test(JSON.stringify(e))));
  } finally { await srv.close(); }
});

test('B284 (S20 review P1): an agent\'s stream never carries another agent\'s private thread; the human and the director see it', () => {
  const store = { events: { append: async () => {} }, append: async () => {} };
  const bus = createBus({ store });
  const got = {};
  const client = (name, extra) => { const c = { name, write: (s) => { (got[name] ??= []).push(s); }, ...extra }; bus.clients.add(c); return c; };
  client('app', {}); client('director', { fermiCli: true }); client('alpha', { fermiCli: true, fermiAgent: 'alpha' }); client('codex', { fermiCli: true, fermiAgent: 'codex' });
  bus.push('chat', { msg: { id: 'n1', who: 'director', private: true, to: ['alpha'], thread: 'alpha', text: 'ZEBRA' } });
  assert.deepEqual(Object.keys(got).sort(), ['alpha', 'app', 'director'], 'never Codex');
  bus.push('chat', { msg: { id: 'c1', who: 'human', text: 'hello all' } });
  assert.equal(got.codex.length, 1, 'a public line reaches everyone');
  assert.equal(seesPrivate({ fermiCli: true, fermiAgent: 'codex' }, { private: true, to: ['alpha'], who: 'director' }), false);
  assert.equal(seesPrivate({ fermiCli: true, fermiAgent: 'director' }, { private: true, to: ['alpha'], who: 'director' }), true, 'its writer');
  assert.equal(seesPrivate(null, { private: true, to: ['alpha'] }), true, 'the human\'s app (and a snapshot with no stream)');
  assert.match(src('server/http.mjs'), /chat: ctx\.chatList\(\)\.filter\(\(m\) => seesPrivate\(c, m\)\)/, 'a reconnect snapshot is filtered too');
});

// ---------- B282: stage ----------
test('B282: "get the slide deck set up ... a good starting screen" is a stage, never a start', () => {
  assert.ok(asksStage(T8_INTRO));
  for (const t of ['Set up the deck.', 'Get it ready, Alpha.', 'Stand by.', 'Have the first slide up as a starting screen.']) assert.ok(asksStage(t), t);
  for (const t of [T8_START, 'Go ahead and present.', 'Take it away.', 'Next slide.']) assert.ok(!asksStage(t), t);
  assert.equal(takesOffer('Get it ready.', ['Alpha']), false);
  assert.ok(src('server/actions.mjs').includes('asked you to set it up, not to present: walkthrough.start with "stage": true'), 'the hand-off task says stage');
  for (const f of ['skill/agent/teaching.md', 'skill/agent/marver.md']) assert.match(src(f), /Set it up means stage it/, f);
  const start = ACTIONS.find((a) => a.name === 'walkthrough.start');
  assert.ok(start.schema.properties.stage); assert.match(start.description, /stage: true \(B282\)/);
});

test('B282: walkthrough.start {stage: true}: step 1\'s page on screen, no line, waiting with the floor free; "start the presentation" presents it', async () => {
  const r = stubRoom({ nudgeMs: 30 }); const { issued, sent, walk } = stubPlayer(r);
  const deck = [play('na-deck/01-cover', 'This is about the parents who are not at Alpha yet.'), play('na-deck/02-three-circles', 'Ben put it simply.')];
  walk.start('alpha', deck, { pace: 'auto', stage: true, title: 'Non-Alpha parents' });
  await until(() => walk.state()?.status === 'waiting');
  assert.equal(lastFrame(sent), 'na-deck/01-cover');
  assert.equal(walk.state().staged, true); assert.equal(walk.state().pace, 'wait');
  await sleep(150);
  assert.deepEqual(said(issued), [], 'silent: no narration over his intro, no "Shall I continue?"');
  assert.notEqual(r.ctx.floor?.to, 'alpha', 'the floor stays free for his intro');
  // his intro is his own, nobody's task
  assert.equal(walk.onHuman("I'm going to introduce what we did this week."), null);
  assert.equal(r.created.length, 0);
  assert.equal(walk.onHuman(T8_START), 'control');
  await until(() => issued.length >= 2);
  assert.deepEqual(said(issued).slice(0, 2), deck.map((s) => s.say), 'step 1 with its line, then on at pace auto');
  assert.equal(walk.state()?.staged, undefined);
  walk.stop(); F.closeFloor(r.ctx);
});

// ---------- B283: no unasked work ----------
test('B283: t2 "Ideas for while Alpha presents" came from the bench invite: opt-in now, and never while the presenter is alone', () => {
  const r = stubRoom(); const { ctx } = r;
  assert.match(benchSkip(ctx, 'alpha', { steps: 54 }), /opt-in/, 'off unless a room asks for it');
  ctx.config.bench = { enabled: true };
  ctx.state.floor = 'working'; assert.equal(benchSkip(ctx, 'alpha', { steps: 54 }), null);
  ctx.state.floor = 'presentation'; assert.match(benchSkip(ctx, 'alpha', { steps: 54 }), /presenter alone/);
  ctx.state.floor = 'panel'; ctx.state.recording = true; assert.match(benchSkip(ctx, 'alpha', { steps: 54 }), /presenter alone/);
  assert.match(src('server/bench.mjs'), /const inviter = director\?\.id \|\|/, 'the room\'s invite, never Conn\'s');
  assert.match(src('server/persona.md'), /Never create work nobody asked for/);
});

// ---------- B284: the director's private note ----------
test('B284, S23 B309: the director sends a private note to one agent, as context (no task); no agent sends one to another', async () => {
  const chatAct = ACTIONS.find((a) => a.name === 'room.chat');
  const r = stubRoom(); const { ctx } = r;
  const out = await chatAct.handler(ctx, { text: 'Hold on the cover until Nic says start.', to: ['alpha'] }, { kind: 'agent', by: 'director' });
  assert.equal(out.private, true); assert.deepEqual(out.to, ['alpha']); assert.equal(out.task, null);
  assert.equal(r.created.length, 0, 'never a task');
  assert.equal(ctx.agentNotes.get('alpha')[0].text, 'Hold on the cover until Nic says start.');
  const line = r.events.find((e) => e.tag === 'NOTE');
  assert.equal(line.data.to, 'alpha'); assert.doesNotMatch(line.text, /Hold on the cover/);
  assert.equal(r.chat.at(-1).private, true);
  await assert.rejects(chatAct.handler(ctx, { text: 'x', to: ['alpha', 'codex'] }, { kind: 'agent', by: 'director' }), /one agent at a time/);
  await assert.rejects(chatAct.handler(ctx, { text: 'psst', to: ['alpha'] }, { kind: 'agent', by: 'codex' }), /only Nic sends privately/);
  await assert.rejects(chatAct.handler(ctx, { text: 'psst', to: ['alpha'] }, { kind: 'voice', by: 'voice' }), /only Nic sends privately/);
  assert.equal(chatAct.secret({ to: ['alpha'], text: 'x' }, 'agent'), true, 'the words stay off the feed');
});

// ---------- B285: a panel of one ----------
const T8_SLIDES = [
  'This is about the parents who are not at Alpha yet. They hear about it. They are curious. And today they hit a wall. Here is what we could build for them.',
  'Ben put it simply. The child is covered, and so is the Alpha parent. The third circle, everyone else, is the biggest and the emptiest.',
  'These are not leads. They are people. A friend who saw a nine-year-old pitch. A founder dad. A grandmother. Each one needs a different first touch.',
  'Today, every door ends at a sign-in screen. Inside, the room is empty. The real steps happen somewhere else. And nobody writes first.',
  "Let's strip it back. It is always about my child. Seeing beats being told. People join people. Scarcity creates value.",
  'Every idea serves a feeling. Proud of my child. We design for pride and wonder. Never for guilt.',
  'Look at the two lines. The dotted grey one is today. The blue line is what we want to build.',
  'The most wanted clubs in the world are never bought. You get in because a member invites you. Over to the panel.',
];
const CODEX_T8 = { point: 'Make the invitation personal without making connections a prerequisite.', say: 'What happens to the parent who knows nobody at Alpha? Give them a button that says, "Introduce me to a host," so they get the same personal welcome as a friend of a member.' };

test('B285: one panelist, no vote: Codex\'s Test 8 point is checked against the fixed bar', async () => {
  const seen = T8_SLIDES.join(' ');
  const ok = P.soloCheck(CODEX_T8, seen);
  assert.equal(ok.pass, true); assert.ok(ok.score >= 5);
  const echo = P.soloCheck({ point: 'Members invite people, scarcity creates value', say: 'The most wanted clubs are never bought: a member invites you, and scarcity creates value for every parent.' }, seen);
  assert.equal(echo.pass, false); assert.match(echo.why, /already say/);
  assert.equal(P.soloCheck({ point: 'none', none: true }, seen).pass, false);
  assert.equal(P.soloCheck({ point: 'Too short', say: 'Hmm, yes.' }, seen).pass, false);
  // the panel itself: Codex alone, the room on floor panel; no vote opens
  const r = stubRoom(); const { ctx } = r;
  ctx.state.floor = 'panel'; ctx.panelPollMs = 10; ctx.panelMinPrepMs = 0;
  const tasks = new Map();
  ctx.tasks = { create: async (spec) => { const t = { id: `t${tasks.size + 1}`, to: spec.to, context: spec.context || {}, status: 'queued', created: new Date().toISOString() }; tasks.set(t.id, t); return { task: t }; }, get: (id) => tasks.get(id), list: () => [...tasks.values()] };
  ctx.swarm = { votes: new Map(), voteOpen: async () => { throw new Error('a panel of one voted'); } };
  assert.deepEqual(P.panelMembers(ctx, 'alpha'), ['codex']);
  const panel = P.createPanel(ctx, { render: async () => '/audio/codex.mp3' });
  const steps = T8_SLIDES.map((say, i) => ({ say, slide: i + 1, ...(i === 7 ? { panel: true, seam: 'w1#1' } : {}) }));
  const st = await panel.sendPreRead({ id: 'w1', by: 'alpha', at: 5, gap: 0, steps }, 7, 60);
  await st.dispatched;
  panel.candidate('codex', CODEX_T8, st.tasks.codex);
  await until(() => st.status === 'decided');
  assert.deepEqual(st.winners.map((w) => w.who), ['codex']);
  assert.ok(r.events.some((e) => e.tag === 'PANEL' && /one panelist, no vote: Codex's point clears the bar/.test(e.text)));
  assert.ok(!ctx.swarm.votes.size);
  assert.match(src('server/panel.mjs'), /B285[^\n]*a panel of one/);
});

// ---------- B287: keep going means no acknowledgement over the line ----------
test('B287: "No panel please. This is a presentation. Keep going.": the room acts, no task; an acknowledgement over the playing line is dropped', async () => {
  const r = stubRoom(); const { ctx } = r; ctx.state.floor = 'panel';
  const { issued, walk } = stubPlayer(r, { auto: false });
  const deck = [play('na-deck/08-clubs', 'The most wanted clubs in the world are never bought.'), play('na-deck/09-schools', 'The best schools do not win families with a tour.'), play('na-deck/10-products', 'The products people lined up for.')];
  walk.start('alpha', deck, { pace: 'auto' });
  await until(() => issued.length === 1); F.onClipFate(ctx, issued[0].url, 'played');
  await until(() => issued.length === 2); // slide 9 plays
  assert.deepEqual(parseControl(T8_NO_PANEL, { names: ['Alpha'] }).op, 'resume');
  F.onHumanTurn(ctx, T8_NO_PANEL); // the room sets the floor first
  assert.equal(M.floorOf(ctx), 'presentation');
  assert.equal(walk.onHuman(T8_NO_PANEL), 'control');
  await sleep(20);
  assert.equal(r.created.length, 0, 'no task for Alpha: the mode words are the room\'s');
  assert.ok(ackOnly([{ say: 'Understood, no panel. I will present straight through. Shall I continue?' }]));
  const drop = walk.insert('alpha', [{ say: 'Understood, no panel. I will present straight through. Shall I continue?' }], { at: 'now' });
  assert.equal(drop.dropped, 'ack');
  await sleep(30);
  assert.equal(issued.length, 2, 'slide 9 was not cut');
  assert.equal(walk.state().at, 1);
  // a real answer waits for the line, never over it
  const q = walk.insert('alpha', [{ say: 'Three schools, one idea: the child brings the parent back.' }], { at: 'now' });
  assert.equal(q.queued, true);
  await sleep(30); assert.equal(issued.length, 2);
  F.onClipFate(ctx, issued[1].url, 'played');
  await until(() => issued.length === 3);
  assert.equal(issued[2].text, 'Three schools, one idea: the child brings the parent back.');
  F.onClipFate(ctx, issued[2].url, 'played');
  await until(() => issued.length === 4);
  assert.equal(issued[3].text, deck[2].say, 'then the tour plays on');
  walk.stop(); F.closeFloor(ctx);
  for (const f of ['skill/agent/teaching.md', 'skill/agent/marver.md']) assert.match(src(f), /drop the\s+acknowledgement/, f);
});

test('B287: a line an insert at "now" cuts is said again after it', async () => {
  const r = stubRoom(); const { ctx } = r;
  const { issued, walk } = stubPlayer(r, { auto: false });
  const deck = [play('na-deck/08-clubs', 'Slide eight.'), play('na-deck/09-schools', 'Slide nine, the schools.'), play('na-deck/10-products', 'Slide ten.')];
  walk.start('alpha', deck, { pace: 'auto' });
  await until(() => issued.length === 1); F.onClipFate(ctx, issued[0].url, 'played');
  await until(() => issued.length === 2);
  walk.insert('alpha', [{ say: 'A quick answer.' }], { at: 'now' });
  await until(() => issued.length === 3); F.onClipFate(ctx, issued[2].url, 'played');
  await until(() => issued.length === 4);
  assert.equal(issued[3].text, 'Slide nine, the schools.', 'the cut line again');
  assert.notEqual(issued[3].url, issued[1].url, 'its own clip');
  F.onClipFate(ctx, issued[3].url, 'played');
  await until(() => issued.length === 5);
  assert.equal(issued[4].text, 'Slide ten.');
  walk.stop(); F.closeFloor(ctx);
});

// ---------- B289: numbered titles ----------
const T9_DECK = [
  ['01-cover', 'This is about the parents who are not at Alpha yet.'], ['02-three-circles', 'Ben put it simply.'], ['03-who', 'These are not leads.'],
  ['04-today', 'Today, every door ends at a sign-in screen.'], ['05-principles', 'Eight reasons a parent joins anything.'], ['06-feelings', 'Every idea serves a feeling.'],
  ['07-journey', 'Look at the two lines.'], ['08-clubs', 'The most wanted clubs are never bought.'], ['09-schools', 'The best schools do not win families with a tour.'],
  ['10-products', 'The products people lined up for.'], ['11-idea-wall', 'Here is every idea on one wall.'],
  ['12-swing-showcase', 'Swing one: the showcase is the tour.'], ['13-swing-pride', 'Swing two: pride that travels.'], ['14-swing-circle', 'Swing three: belong before you buy.'],
  ['15-swing-rooms', 'Swing four: handpicked rooms.'], ['16-swing-founding', 'Swing five: founding families. In a city without a campus, the waiting list becomes a movement.'],
  ['17-swing-fair', "Swing six: the kids' business fair, as a kit."], ['18-swing-seen', 'Swing seven: your child, seen.'],
].map(([f, say]) => play(`na-deck/${f}`, say));

test('B289: "restart from slide five" on Swing five (slide 16) is slide 16; far from the swings, slide five is slide five', async () => {
  assert.equal(titleNumber(T9_DECK[15]), 5); assert.equal(titleNumber(T9_DECK[11]), 1);
  assert.equal(titleNumber({ say: "Swing nine, from today's review: play first." }), 9);
  assert.equal(titleNumber(T9_DECK[4]), null, '"Eight reasons a parent joins anything." is no title');
  assert.equal(titleNumber({ say: 'Slide three: the plan.' }), null, 'a position, not a title');
  assert.deepEqual(parseControl(T9_RESTART, { names: ['Alpha'] }), { op: 'goto', n: 5, present: true, rest: "You're stuck." });
  assert.deepEqual(parseControl('Restart from five.', { names: ['Alpha'] }), { op: 'goto', n: 5, present: true });
  const r = stubRoom(); const { ctx } = r;
  const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', T9_DECK, { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting');
  walk.control('goto', { n: 16, by: 'alpha' }); // where Test 9 was (20:28:52)
  await until(() => walk.state()?.at === 15 && walk.state()?.status === 'waiting');
  const before = issued.length;
  assert.equal(walk.onHuman(T9_RESTART), 'control');
  await until(() => issued.length > before);
  assert.equal(lastFrame(sent), 'na-deck/16-swing-founding');
  assert.equal(walk.state().slide, 16);
  assert.match(issued.at(-1).text, /^Swing five: founding families/, 'presented again');
  assert.ok(r.events.some((e) => e.tag === 'WALK' && /"5" read as the numbered title "Swing five"/.test(e.text)));
  // on slide 3, nowhere near the swings: slide five is slide five
  walk.control('goto', { n: 3, by: 'alpha' });
  await until(() => walk.state()?.slide === 3 && walk.state()?.status === 'waiting');
  walk.onHuman('Go to slide five.');
  await until(() => walk.state()?.slide === 5 && lastFrame(sent) === 'na-deck/05-principles');
  // near the swings, the nearest of two series wins: slide 13 and "slide two" is Swing two
  walk.control('goto', { n: 14, by: 'alpha' });
  await until(() => walk.state()?.slide === 14 && walk.state()?.status === 'waiting');
  walk.onHuman('Slide two, please.');
  await until(() => walk.state()?.slide === 13 && lastFrame(sent) === 'na-deck/13-swing-pride');
  walk.stop(); F.closeFloor(ctx);
});

// ---------- the review of fix/s20-present (Codex, 17 Dec) ----------
test('review P1: "Over to you, Codex" while Alpha presents: the floor check already sees he asked Codex, so Codex speaks', async () => {
  const r = stubRoom(); const { ctx } = r; ctx.state.floor = 'presentation';
  const seen = [];
  ctx.handFloor = async (id) => { seen.push({ id, held: F.heldByRecording(ctx, id) }); };
  const { issued, walk } = stubPlayer(r);
  walk.start('alpha', [play('na-deck/08-clubs', 'Slide eight.'), play('na-deck/09-schools', 'Slide nine.')], { pace: 'wait' });
  await until(() => issued.length === 1 && walk.state()?.status === 'waiting');
  F.onHumanTurn(ctx, 'Over to you, Codex.');
  await until(() => seen.length > 0);
  assert.deepEqual(seen[0], { id: 'codex', held: false }, 'handed, and not held by the presentation');
  walk.stop(); F.closeFloor(ctx);
});

test('review P1: staging rides the task into a background presenter\'s job and its room block', async () => {
  const { agentPrompt } = await import('../server/named-agents.mjs');
  const r = stubRoom(); const { ctx } = r;
  ctx.config.search_roots = []; ctx.config.memory_roots = []; ctx.config.brain = { runtime: 'claude-code' }; ctx.config.outputs = { notes: 'notes.md' }; ctx.dir = TMP;
  const p = ctx.config.participants.find((x) => x.id === 'codex');
  const prompt = agentPrompt(ctx, p, 'Set up the deck.', 'voice', { task: { id: 't1', ask: 'Set up the deck.', floor: { by: 'voice', stage: true } } });
  assert.match(prompt, /SET IT UP, not to present/);
  assert.doesNotMatch(agentPrompt(ctx, p, 'What are the numbers?', 'voice', { task: { id: 't2', ask: 'What are the numbers?', floor: { by: 'voice' } } }), /SET IT UP/);
  const d = D.validateDirectives({ steps: [{ title: 'Swing five', drive: [{ do: 'play', frame: 'na-deck/16-swing-founding' }], say: 'Founding families.' }], stage: true });
  assert.equal(d.stage, true); assert.equal(d.plan[0].title, 'Swing five');
  // the room block is played staged: step 1 in silence, waiting
  const { issued, sent } = stubPlayer(r);
  void D.playDirectives(ctx, 'alpha', { plan: [play('na-deck/01-cover', 'The cover.'), play('na-deck/02-three-circles', 'Two.')], stage: true }, { asked: true });
  await until(() => r.ctx.walk.state()?.staged && r.ctx.walk.state().status === 'waiting');
  assert.equal(lastFrame(sent), 'na-deck/01-cover'); assert.deepEqual(said(issued), []);
  r.ctx.walk.stop(); F.closeFloor(ctx);
  assert.match(src('server/index.mjs'), /stage: !!t\.floor\?\.stage/, 'a floor task\'s answer is played staged');
  assert.match(src('server/named-agents.mjs'), /t\?\.floor\?\.stage \? \{ stage: true \}/, 'a voiced deck made for it is staged');
  assert.match(src('server/actions.mjs'), /stage: true \} : \{\}\) \},/, 'the floor task carries stage');
});

test('review P2: recording off is never on; staging is about the deck, and its no counts', () => {
  assert.equal(M.asksRecordingOn('Turn the recording off. Keep going.'), false);
  assert.deepEqual(M.roomFromWords('Turn the recording off.'), { recording: false });
  const r = stubRoom(); r.ctx.state.recording = true; r.ctx.state.floor = 'presentation';
  F.onHumanTurn(r.ctx, 'Okay, stop recording.'); assert.equal(M.recordingOn(r.ctx), false);
  assert.ok(M.asksRecordingOn('Turn the recording on.'));
  assert.equal(asksStage('Can we set up a meeting tomorrow?'), false);
  assert.equal(asksStage('Do not set up the deck.'), false);
  assert.equal(asksStage("Set up the deck but don't start the presentation."), true);
  assert.equal(asksStage('Codex, what are the numbers?'), false, 'a later ask to someone else is no stage');
  assert.match(src('server/actions.mjs'), /const stage = asksStage\(whole \? run\.map\(\(x\) => x\.text\)\.join\(' '\) : h\);/, 'from this hand-off\'s own request');
});

test('review P2: a go while the staged cover is landing, or after a pause, presents it once; an answer before the go is not said again', async () => {
  // the go while the page is still landing
  const a = stubRoom(); const pa = stubPlayer(a);
  const slow = createWalkthrough(a.ctx, { render: async () => '/audio/x.mp3', clone: async (u) => `${u}-2`, issue: (by, text, url) => { pa.issued.push({ text, url }); F.onClipIssued(a.ctx, by, url); setTimeout(() => F.onClipFate(a.ctx, url, 'played'), 10); },
    show: async () => ({ ok: true }), drive: async (by, steps) => { if (steps[0].do !== 'prepare') await sleep(120); return { ...OK, tab: TAB }; }, canvasOf: () => ({ id: TAB, url: URL0 }) });
  a.ctx.walk = slow;
  slow.start('alpha', [play('na-deck/01-cover', 'The cover.'), play('na-deck/02-three-circles', 'Two.')], { stage: true });
  await sleep(20);
  slow.control('resume', { by: 'human' });
  await until(() => pa.issued.length >= 2);
  assert.deepEqual(said(pa.issued).slice(0, 2), ['The cover.', 'Two.']);
  slow.stop(); F.closeFloor(a.ctx);
  // staged, paused, then the go; and an answer before it
  const b = stubRoom(); const { issued, walk } = stubPlayer(b);
  walk.start('alpha', [play('na-deck/01-cover', 'The cover.'), play('na-deck/02-three-circles', 'Two.')], { stage: true });
  await until(() => walk.state()?.status === 'waiting');
  walk.insert('alpha', [{ say: 'It is about non-Alpha parents.' }], { at: 'now' });
  await until(() => issued.length === 1 && walk.state()?.status === 'waiting');
  walk.control('pause', { by: 'human' });
  walk.control('resume', { by: 'human' });
  await until(() => issued.length >= 3);
  assert.deepEqual(said(issued), ['It is about non-Alpha parents.', 'The cover.', 'Two.'], 'the cover once, the answer never again');
  assert.equal(walk.state()?.staged, undefined);
  walk.stop(); F.closeFloor(b.ctx);
});

test('review P2: a staged page that did not land is not reported as staged: it waits to be tried again', async () => {
  const r = stubRoom(); const issued = []; let fail = true;
  r.ctx.walk = createWalkthrough(r.ctx, { render: async () => '/audio/y.mp3', clone: async (u) => `${u}-2`, issue: (by, text, url) => { issued.push(text); F.onClipIssued(r.ctx, by, url); setTimeout(() => F.onClipFate(r.ctx, url, 'played'), 10); },
    show: async () => (fail ? { ok: false, error: 'no tab' } : { ok: true }) });
  r.ctx.walk.start('alpha', [{ show: 'cover.html', say: 'The cover.' }, { show: 'two.html', say: 'Two.' }], { stage: true });
  await until(() => r.ctx.walk.state()?.status === 'paused');
  assert.equal(r.ctx.walk.state().staged, true); assert.match(r.ctx.walk.state().why, /did not land/);
  assert.ok(!r.events.some((e) => e.data?.op === 'staged'), 'never said to be on screen');
  fail = false; r.ctx.walk.control('resume', { by: 'human' });
  await until(() => r.ctx.walk.state()?.status === 'waiting' && r.events.some((e) => e.data?.op === 'staged'));
  assert.deepEqual(issued, [], 'staged now, still silent');
  r.ctx.walk.stop(); F.closeFloor(r.ctx);
});

test('review P2: mode words are taken out clause by clause; a turn of only mode words is nobody\'s task', async () => {
  assert.equal(M.withoutRoomWords('No panel please, make the price bigger.'), 'make the price bigger.');
  const r = stubRoom(); const { ctx } = r;
  const { issued, walk } = stubPlayer(r);
  walk.start('alpha', [play('na-deck/08-clubs', 'Slide eight.'), play('na-deck/09-schools', 'Slide nine.')], { pace: 'wait' });
  await until(() => issued.length === 1 && walk.state()?.status === 'waiting');
  F.onHumanTurn(ctx, 'No panel please.');
  assert.equal(M.floorOf(ctx), 'presentation');
  assert.equal(walk.onHuman('No panel please.'), 'control'); await sleep(20);
  assert.equal(r.created.length, 0, 'no task, no pause for it');
  assert.equal(walk.onHuman('No panel please, make the price bigger. Keep going.'), 'control'); await sleep(20);
  assert.equal(r.created.length, 1); assert.match(r.created[0].ask, /make the price bigger/); assert.doesNotMatch(r.created[0].said, /panel/);
  walk.stop(); F.closeFloor(ctx);
});

test('review P2: only a whole acknowledgement is dropped; an answer that opens with "Yes" is queued', () => {
  assert.ok(ackOnly([{ say: 'Understood, no panel. I will present straight through. Shall I continue?' }]));
  assert.ok(ackOnly([{ say: 'Got it.' }]));
  assert.equal(ackOnly([{ say: 'Yes, the contract expires on June 30.' }]), false);
  assert.equal(ackOnly([{ say: 'Right, the clubs slide matters most.' }]), false);
});

test('review P2, P3, B288: a cut line said again puts its page back first, counts in the size, and is one utterance when it was never heard', async () => {
  const r = stubRoom(); const { ctx } = r;
  const { issued, sent, walk } = stubPlayer(r, { auto: false });
  walk.start('alpha', [play('na-deck/08-clubs', 'Slide eight.'), play('na-deck/09-schools', 'Slide nine.')], { pace: 'auto' });
  await until(() => issued.length === 1);
  // the cut line never started: the copy is the same utterance (retry_of), its old clip retired
  walk.insert('alpha', [{ drive: [{ do: 'play', frame: 'na-deck/08b-answer' }], say: 'The answer, on its own slide.' }], { at: 'now' });
  await until(() => issued.length === 2); F.onClipFate(ctx, issued[1].url, 'played');
  await until(() => issued.length === 3);
  assert.equal(issued[2].text, 'Slide eight.');
  assert.equal(lastFrame(sent), 'na-deck/08-clubs', 'its page back before its line');
  assert.equal(issued[2].o?.retry_of, issued[0].url); assert.equal(issued[2].o?.again, true);
  walk.stop(); F.closeFloor(ctx);
  // the size: 59 steps, an insert of one that cuts a line would make 61
  const q = stubRoom(); const pq = stubPlayer(q, { auto: false });
  pq.walk.start('alpha', Array.from({ length: 12 }, (_, i) => ({ say: `Line ${i + 1}.` })), { pace: 'auto' });
  for (let k = 0; k < 47; k++) pq.walk.insert('alpha', [{ say: `More ${k}.` }], { at: 'end' });
  await until(() => pq.issued.length === 1);
  assert.equal(pq.walk.state().n, MAX_STEPS - 1);
  assert.throws(() => pq.walk.insert('alpha', [{ say: 'One more.' }], { at: 'now' }), /at most 60 steps/);
  pq.walk.stop(); F.closeFloor(q.ctx);
});

test('review P2, P3: a step\'s title survives validation and a generated deck; the nearest title wins by pages', async () => {
  assert.deepEqual(deckSteps('d.html', { slides: [{ head: 'Swing five', say: 'Founding families.' }] })[0], { show: 'd.html#1', title: 'Swing five', say: 'Founding families.' });
  assert.equal(titleNumber({ title: 'Swing five', say: 'In a city without a campus.' }), 5);
  assert.ok(ACTIONS.find((a) => a.name === 'walkthrough.start') && D.validateDirectives({ steps: [{ title: 'Part two', say: 'x' }] }).plan[0].title === 'Part two');
  // two "Part two"s; narration-only steps between: the nearer page wins
  const steps = [play('d/01-part-one', 'Part one: here.'), play('d/02-part-two', 'Part two: near.'), { say: 'a' }, { say: 'b' }, { say: 'c' }, { say: 'd' }, { say: 'e' },
    play('d/03-part-three', 'Part three: middle.'), play('d/04-part-two-again', 'Part two: far.')];
  const r = stubRoom(); const { sent, walk } = stubPlayer(r);
  walk.start('alpha', steps, { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting');
  walk.control('goto', { name: 'd/03-part-three', by: 'alpha' });
  await until(() => lastFrame(sent) === 'd/03-part-three' && walk.state()?.status === 'waiting');
  walk.onHuman('Slide two, please.');
  await until(() => lastFrame(sent) === 'd/02-part-two');
  walk.stop(); F.closeFloor(r.ctx);
});

test('review P2: the purpose needs a presentation, never a stray "present"; an explicit floor is kept', () => {
  assert.equal(M.purposeFloor('Purpose: a working session, not a presentation.\n1. Check who is present'), null);
  assert.equal(M.purposeFloor(T8_BRIEF), 'presentation');
  const r = stubRoom(); const { ctx } = r;
  ctx.purposeFloor = null;
  assert.equal(M.setRoom(ctx, { floor: 'working' }, 'director').changed, false);
  assert.equal(ctx.state.floor, 'working', 'kept though nothing changed');
  M.setPurposeFloor(ctx, 'presentation');
  assert.equal(M.floorOf(ctx), 'working', 'the agenda never overrides it');
  const q = stubRoom(); q.ctx.purposeFloor = null;
  assert.equal(M.setPurposeFloor(q.ctx, 'presentation'), true);
  assert.ok(q.pushes.some((p) => p.type === 'room-mode' && p.floor === 'presentation'), 'the tabs hear a purpose change');
});
