// B7, B9, B18 (10 Dec round-3 room): Nic asked for Claude to present and speak; the floor went to a director that was
// building, not following the room, and sat silent for 2 minutes; its stand-in told Nic to put the doc on stage himself;
// and any agent's watch ping counted as the director's. Unit tests on a stub room, then a real server on a port in
// 4610-4619 with fake providers and the fake runtime.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-away-test-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { REGISTRY, taskPrompt } = await import('../server/actions.mjs');
const { setQuiet, giveFloor, onClipIssued, FIRST_LINE_MS } = await import('../server/floor.mjs');
const { createTasks } = await import('../server/tasks.mjs');
const { createMemory } = await import('../server/memory.mjs');
const { standInAnswer, askedToSee } = await import('../server/directives.mjs');
const { directorPresence, checkPresence, markAgentSeen } = await import('../server/presence.mjs');
const crewMod = await import('../app/src/lib/crew.ts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(25); } }

// ---------- a stub room ----------
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'cedar' },
  { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
  { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity' },
];
function room(extra = {}) {
  const events = []; const injects = []; const jobs = []; const invites = []; const pushes = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })), tasks: { attach_ms: 60 }, brain: { runtime: 'claude-code' }, search_roots: [], outputs: { notes: 'notes.md' }, title: 'T' },
    directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    store: { readText: async () => '', append: async () => {} },
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, payload) => pushes.push({ type, ...payload }), clients: new Set() },
    inject: (item, respond, o) => injects.push({ text: item, respond, o }), sysItem: (x) => x, chatPost: (m) => m, artifacts: { list: () => [] },
    picks: new Map(), jobs: { cancel() {}, get: () => null }, bench: { invite: async (who, o) => { invites.push({ who, ...o }); } },
    ...extra,
  };
  return { ctx, events, injects, jobs, invites, pushes };
}
const withTasks = async (r) => { r.ctx.tasks = await createTasks(r.ctx, { startJob: (t) => { r.jobs.push(t); return `j${r.jobs.length}`; } }); return r; };
const done = (ctx) => { clearTimeout(ctx.floorTimer); clearTimeout(ctx.floorFirst); };

test('B18: director.ping from another agent never marks the director as watching', async () => {
  const r = await withTasks(room());
  const ping = REGISTRY.get('director.ping').handler;
  const out = ping(r.ctx, { watch: true }, { by: 'fable', kind: 'agent' });
  assert.equal(out.director, false);
  assert.equal(r.ctx.tasks.watchingNow(), false); assert.equal(r.ctx.tasks.autoAccept(), false); assert.equal(r.ctx.tasks.directorLive(), false);
  // a task to the director is still not auto-accepted: a job takes it, as when nobody is attached
  const a = await r.ctx.tasks.create({ ask: 'check the churn' }, 'human');
  assert.equal(a.routed, 'job'); assert.equal(r.jobs.length, 1);
  // the director's own ping does (doAction stamps directorSeen for the director's CLI calls)
  r.ctx.directorSeen = Date.now();
  const mine = ping(r.ctx, { watch: true }, { by: 'director', kind: 'agent' });
  assert.equal(mine.live, true); assert.equal(r.ctx.tasks.watchingNow(), true); assert.equal(mine.auto_accept, true);
});

test('B7 presence: derived from the director\'s actions, pushed on change, in the host\'s Right now, byte-stable', async () => {
  const r = await withTasks(room());
  assert.deepEqual(directorPresence(r.ctx), { live: false, watching: false, last_seen: null });
  const m = createMemory(r.ctx);
  const a = (await m.parts()).now;
  assert.match(a, /Claude \(the director\) is away \(it has not acted in this room yet\): it is not following the room\. A hand_floor to it goes to its stand-in/);
  assert.equal((await m.parts()).now, a, 'byte-identical across refreshes');
  r.ctx.config.director = { away_floor: 'decline' };
  assert.match((await m.parts()).now, /A hand_floor to it is refused/);
  // acted 4 minutes ago: still away, with its last action as a clock time
  r.ctx.directorSeen = Date.now() - 4 * 60_000;
  assert.match((await m.parts()).now, /is away \(last acted \d\d:\d\d\)/);
  // acting now: no away line, and the app is told once
  checkPresence(r.ctx, { quiet: true });
  r.ctx.directorSeen = Date.now();
  assert.doesNotMatch((await m.parts()).now || '', /is away/);
  checkPresence(r.ctx); checkPresence(r.ctx);
  const p = r.pushes.filter((x) => x.type === 'director-presence');
  assert.equal(p.length, 2); assert.equal(p.at(-1).live, true);
  assert.ok(r.events.some((e) => e.tag === 'AGENT' && e.data?.event === 'back'));
  m.stop();
});

test('B7 first-line deadline: a handed floor with no line goes back to the host with one [FLOOR] line; a line cancels it', async () => {
  assert.equal(FIRST_LINE_MS, 10_000);
  const r = await withTasks(room({ firstLineMs: 40 }));
  r.ctx.directorSeen = Date.now(); // live (acted a moment ago) but not following the room
  giveFloor(r.ctx, 'director', { by: 'voice', why: 'Nic asked for Claude' });
  assert.equal(r.ctx.floor?.to, 'director');
  await until(() => r.ctx.floor === null, 1000);
  const rel = r.events.find((e) => e.tag === 'FLOOR' && e.data?.kind === 'released');
  assert.match(rel.data.why, /did not start speaking/);
  const inj = r.injects.filter((i) => /^\[FLOOR\]/.test(i.text));
  assert.equal(inj.length, 1); assert.match(inj[0].text, /Claude was handed the floor .* has not started speaking/); assert.match(inj[0].text, /offer Alpha, Neon or yourself/);
  assert.equal(inj[0].respond, 'now');
  // a clip issued in time cancels it
  giveFloor(r.ctx, 'director', { by: 'voice' });
  onClipIssued(r.ctx, 'director', '/audio/a.mp3', 'Here it is.');
  await sleep(90);
  assert.equal(r.ctx.floor?.to, 'director', 'it started speaking: the floor stays');
  done(r.ctx); r.ctx.floor = null;
  // a floor the holder took itself (a walkthrough, its own request) has no deadline
  giveFloor(r.ctx, 'fable', { by: 'fable' });
  await sleep(90);
  assert.equal(r.ctx.floor?.to, 'fable');
  done(r.ctx); r.ctx.floor = null;
});

test('B7 first-line deadline: exempt while the holder\'s floor answer is being prepared', async () => {
  const r = await withTasks(room({ firstLineMs: 40 }));
  giveFloor(r.ctx, 'fable', { by: 'voice', why: 'Nic asked for Alpha' });
  const { task } = await r.ctx.tasks.create({ to: 'fable', ask: 'answer aloud', floor: { by: 'voice', at: new Date().toISOString() } }, 'voice');
  assert.equal(r.ctx.tasks.get(task.id).status, 'working'); // its job has it
  await sleep(150);
  assert.equal(r.ctx.floor?.to, 'fable', 'its job is working on the answer');
  await r.ctx.tasks.fail(task.id, 'gave up');
  await until(() => r.ctx.floor === null, 1000);
  done(r.ctx);
});

test('B7, B132: a floor grant never invites a bench (only a long walkthrough does), here or not', async () => {
  const r = await withTasks(room());
  giveFloor(r.ctx, 'director', { by: 'voice', why: 'present the test list' });
  assert.equal(r.invites.length, 0);
  done(r.ctx); r.ctx.floor = null;
  giveFloor(r.ctx, 'fable', { by: 'voice', why: 'present the deck' });
  assert.equal(r.invites.length, 0, 'B132: a presentation of unknown length gets no bench');
  done(r.ctx);
});

test('B7 floor.hand to an absent director: declined in one line, or its stand-in answers; never a silent floor', async () => {
  const hand = REGISTRY.get('floor.hand').handler;
  // decline
  let r = await withTasks(room({ view: { get: () => ({ stage: {} }) } }));
  r.ctx.config.director = { away_floor: 'decline' };
  let out = await hand(r.ctx, { to: 'Claude', why: 'Nic asked Claude to present' }, { by: 'voice', kind: 'voice' });
  assert.equal(out.ok, false); assert.equal(out.away, true);
  assert.match(out.note, /Claude is away \(it has not acted in this room yet\)/); assert.match(out.note, /one short line/); assert.match(out.note, /offer Alpha, Neon or yourself/);
  assert.equal(r.ctx.floor ?? null, null); assert.equal(r.ctx.tasks.list().length, 0); assert.equal(r.jobs.length, 0);
  // stand-in (the default)
  r = await withTasks(room({ view: { get: () => ({ stage: { tab: 'test-list.md' } }) } }));
  r.ctx.lastHuman = { text: 'I would like Claude to present it to me', at: Date.now() };
  out = await hand(r.ctx, { to: 'Claude', why: 'Nic asked Claude to present' }, { by: 'voice', kind: 'voice' });
  assert.equal(out.ok, true); assert.equal(out.standin, true); assert.ok(out.task);
  assert.match(out.note, /Say one short line now: Claude is away and its stand-in will answer/);
  assert.equal(r.ctx.floor ?? null, null, 'the floor is not handed to the absent director');
  const t = r.ctx.tasks.get(out.task);
  assert.ok(t.floor); assert.equal(t.to, 'director'); assert.equal(r.jobs.length, 1, 'its stand-in job has it');
  // the stand-in's prompt: the room block guide, the room's artifacts, its floor, and no "Claude applies it"
  r.ctx.artifacts = { list: () => [{ id: 'test-list.md', kind: 'markdown' }] };
  const prompt = taskPrompt(r.ctx, t);
  assert.match(prompt, /```room/); assert.match(prompt, /test-list\.md/); assert.match(prompt, /never ask Nic to do what the room can do/);
  assert.match(prompt, /spoken aloud in Claude's voice, introduced as Claude's stand-in/);
  assert.doesNotMatch(prompt, /Claude applies it/);
  // a live director gets the floor itself, as before
  r.ctx.directorSeen = Date.now();
  out = await hand(r.ctx, { to: 'Claude' }, { by: 'voice', kind: 'voice' });
  assert.equal(out.holder, 'agent'); assert.equal(r.ctx.floor?.to, 'director');
  done(r.ctx);
});

test('B7 extended: floor.hand to an attached agent whose live session is offline is declined; a floor task waiting for it is no exemption', async () => {
  const hand = REGISTRY.get('floor.hand').handler;
  const r = await withTasks(room({ firstLineMs: 40, view: { get: () => ({ stage: {} }) } }));
  r.ctx.config.participants.find((p) => p.id === 'fable').attached = true;
  r.ctx.config.tasks.presence_wait_s = 0; // B38's wait off: declined at once, as B8 did
  r.ctx.directorSeen = Date.now(); // the director is here: it is offered
  const out = await hand(r.ctx, { to: 'Alpha', why: 'Nic asked Alpha to present' }, { by: 'voice', kind: 'voice' });
  assert.equal(out.ok, false); assert.equal(out.away, true); assert.equal(out.to, 'fable');
  assert.match(out.note, /Alpha's live session is offline, so it did not get the floor/); assert.match(out.note, /one short line/);
  assert.match(out.note, /offer Claude, Neon or yourself/);
  assert.equal(r.ctx.floor ?? null, null, 'no silent floor'); assert.equal(r.ctx.tasks.list().length, 0); assert.equal(r.jobs.length, 0);
  assert.equal(r.invites.length, 0);
  assert.ok(r.events.some((e) => e.tag === 'FLOOR' && e.data?.kind === 'away' && e.data.to === 'fable'));
  // an offline agent is not offered for someone else either
  r.ctx.directorSeen = 0;
  r.ctx.config.director = { away_floor: 'decline' };
  const d = await hand(r.ctx, { to: 'Claude' }, { by: 'voice', kind: 'voice' });
  assert.match(d.note, /offer Neon or yourself/); delete r.ctx.config.director;
  // its session is back (a CLI action as it a moment ago): it gets the floor and its task, as before
  r.ctx.agentSeen = new Map([['fable', Date.now()]]);
  const back = await hand(r.ctx, { to: 'Alpha', why: 'Nic asked Alpha' }, { by: 'voice', kind: 'voice' });
  assert.equal(back.holder, 'agent'); assert.ok(back.task); assert.equal(r.ctx.floor?.to, 'fable');
  done(r.ctx); r.ctx.floor = null;
  // a floor that went to it anyway, with its floor task parked for the offline session: released after the deadline
  r.ctx.agentSeen.clear();
  giveFloor(r.ctx, 'fable', { by: 'voice' });
  const { task } = await r.ctx.tasks.create({ to: 'fable', ask: 'answer aloud', floor: { by: 'voice', at: new Date().toISOString() } }, 'voice');
  assert.equal(r.ctx.tasks.get(task.id).offline, true);
  await until(() => r.ctx.floor === null, 1000);
  const inj = r.injects.filter((i) => /^\[FLOOR\] Alpha/.test(i.text));
  assert.equal(inj.length, 1); assert.match(inj[0].text, /its session is offline/);
  done(r.ctx);
});

test('B38: floor.hand to an attached agent not seen lately: its floor task goes out, the host says a neutral line, and its first sign gives it the floor', async () => {
  const hand = REGISTRY.get('floor.hand').handler;
  const r = await withTasks(room({ firstLineMs: 5000, view: { get: () => ({ stage: {} }) } }));
  r.ctx.config.participants.find((p) => p.id === 'fable').attached = true;
  r.ctx.config.tasks.presence_wait_s = 2;
  const out = await hand(r.ctx, { to: 'Alpha', why: 'Nic asked Alpha for the deck readout' }, { by: 'voice', kind: 'voice' });
  assert.equal(out.ok, true); assert.equal(out.waiting, true); assert.equal(out.wait_s, 2); assert.ok(out.task);
  assert.match(out.note, /Say one short neutral line now/); assert.match(out.note, /nothing about Alpha being offline or away/);
  assert.doesNotMatch(out.note, /is offline/);
  assert.equal(r.ctx.floor ?? null, null, 'no floor until the session shows up');
  const task = r.ctx.tasks.get(out.task);
  assert.equal(task.status, 'queued'); assert.equal(task.checking, true); assert.equal(task.offline, undefined); assert.ok(task.floor);
  assert.ok(r.events.some((e) => e.tag === 'FLOOR' && e.data?.kind === 'checking' && e.data.task === out.task));
  assert.equal(r.events.filter((e) => e.tag === 'FLOOR' && e.data?.kind === 'away').length, 0);
  // Alpha's watch heartbeat (or any action as it) lands: it holds the floor, its task waits for it to accept
  markAgentSeen(r.ctx, 'fable', 'heartbeat');
  assert.equal(r.ctx.floor?.to, 'fable');
  assert.equal(r.ctx.tasks.get(out.task).checking, undefined);
  assert.ok(r.events.some((e) => e.tag === 'FLOOR' && e.data?.kind === 'session_here'));
  assert.equal(r.injects.filter((i) => /offline|not answering/.test(i.text)).length, 0, 'the host never heard it was offline');
  done(r.ctx);
});

test('B38: no sign within the window: the floor task is taken back and only then the host says it is not answering', async () => {
  const hand = REGISTRY.get('floor.hand').handler;
  const r = await withTasks(room({ view: { get: () => ({ stage: {} }) } }));
  r.ctx.config.participants.find((p) => p.id === 'fable').attached = true;
  r.ctx.config.tasks.presence_wait_s = 0.1;
  r.ctx.directorSeen = Date.now();
  const out = await hand(r.ctx, { to: 'Alpha', why: 'Nic asked Alpha' }, { by: 'voice', kind: 'voice' });
  assert.equal(out.waiting, true);
  await until(() => r.ctx.tasks.get(out.task).status === 'cancelled', 2000);
  assert.match(r.ctx.tasks.get(out.task).note, /did not pick up the floor within/);
  const inj = r.injects.filter((i) => /^\[FLOOR\] Alpha's live session did not pick up/.test(i.text));
  assert.equal(inj.length, 1); assert.equal(inj[0].respond, 'now');
  assert.match(inj[0].text, /not answering right now/); assert.match(inj[0].text, /offer Claude, Neon or yourself/);
  assert.equal(r.injects.filter((i) => /^\[TASK .* failed\]/.test(i.text)).length, 0, 'a taken-back task is not a failure to report');
  assert.ok(r.events.some((e) => e.tag === 'FLOOR' && e.data?.kind === 'away' && e.data.waited_s === 0));
  assert.equal(r.ctx.floor ?? null, null);
  // a late sign changes nothing: the moment has passed
  markAgentSeen(r.ctx, 'fable');
  assert.equal(r.ctx.floor ?? null, null);
  done(r.ctx);
});

// round-4 review (Neon, Codex): held quiet, and a floor handed over while Alpha's paused tour holds it
test('B38: in held quiet nobody speaks for an agent that does not show up; a session that does takes the floor from the one who held it', async () => {
  const hand = REGISTRY.get('floor.hand').handler;
  const r = await withTasks(room({ firstLineMs: 5000, view: { get: () => ({ stage: {} }) } }));
  r.ctx.config.participants.find((p) => p.id === 'fable').attached = true;
  r.ctx.config.tasks.presence_wait_s = 0.1;
  setQuiet(r.ctx, true, 'director');
  const out = await hand(r.ctx, { to: 'Alpha', why: 'Nic asked Alpha' }, { by: 'voice', kind: 'voice' });
  assert.match(out.note, /Say nothing now/); assert.doesNotMatch(out.note, /neutral line/);
  await until(() => r.ctx.tasks.get(out.task).status === 'cancelled', 2000);
  const inj = r.injects.filter((i) => /did not pick up the floor/.test(i.text));
  assert.equal(inj.length, 1); assert.equal(inj[0].respond, 'no'); assert.match(inj[0].text, /do not say this now/);
  setQuiet(r.ctx, false, 'director');
  // Neon holds the floor (its tour paused); the host hands it to Alpha, whose session shows up in time
  r.ctx.config.tasks.presence_wait_s = 2;
  giveFloor(r.ctx, 'gemini', { by: 'gemini' });
  await hand(r.ctx, { to: 'Alpha' }, { by: 'voice', kind: 'voice' });
  markAgentSeen(r.ctx, 'fable', 'heartbeat');
  assert.equal(r.ctx.floor?.to, 'fable');
  done(r.ctx);
});

test('B38: the agent asks for the floor itself inside the window: it keeps it (no second grant)', async () => {
  const hand = REGISTRY.get('floor.hand').handler;
  const r = await withTasks(room({ firstLineMs: 5000, view: { get: () => ({ stage: {} }) } }));
  r.ctx.config.participants.find((p) => p.id === 'fable').attached = true;
  r.ctx.config.tasks.presence_wait_s = 2;
  const out = await hand(r.ctx, { to: 'Alpha' }, { by: 'voice', kind: 'voice' });
  REGISTRY.get('floor.request').handler(r.ctx, { why: 'the deck' }, { by: 'fable', kind: 'agent' });
  const f = r.ctx.floor; assert.equal(f?.to, 'fable');
  markAgentSeen(r.ctx, 'fable'); // the floor.request was a CLI action as it: doAction marks it seen after
  assert.equal(r.ctx.floor, f, 'the same floor, not re-granted');
  assert.equal(r.ctx.tasks.get(out.task).status, 'queued');
  done(r.ctx);
});

test('B7/B9 the stand-in\'s answer: labelled and spoken on a floor task; only shown otherwise', () => {
  const r = room();
  const floorTask = { id: 't1', to: 'director', ask: 'present it', floor: { by: 'voice' } };
  let x = standInAnswer(r.ctx, floorTask, 'The list has three parts.\n\n```room\n{"say": "Three parts: setup, orbs, thin host.", "show": "test-list.md"}\n```');
  assert.equal(x.summary, 'The list has three parts.'); assert.equal(x.standin, true); assert.equal(x.aloud, true);
  assert.equal(x.plan.release, true);
  assert.deepEqual(x.plan.plan[0], { show: 'test-list.md', say: "Claude's stand-in here: Three parts: setup, orbs, thin host." });
  // no block: the answer's speakable opening, labelled
  x = standInAnswer(r.ctx, floorTask, 'It is in good shape. Two open items.\n\nSources: a.md');
  assert.equal(x.plan.plan[0].say, "Claude's stand-in here: It is in good shape. Two open items.");
  // no floor: the show only, never a line aloud
  x = standInAnswer(r.ctx, { id: 't2', to: 'director', ask: 'focus the artifact' }, 'Done.\n\n```room\n{"show": "test-list.md", "say": "There."}\n```');
  assert.deepEqual(x.plan, { plan: [{ show: 'test-list.md' }], release: false }); assert.equal(x.aloud, false);
  assert.equal(standInAnswer(r.ctx, { id: 't3', to: 'director', ask: 'x' }, 'Plain answer.').plan, null);
  // asks to see that the 10 Dec room used
  assert.ok(askedToSee({}, 'can you please focus the artifact where we have this information?'));
  assert.ok(askedToSee({}, 'Claude, put test-list-round-3.md on the stage'));
  assert.ok(!askedToSee({}, "let's focus on the churn numbers"));
});

test('B7 crew orb: an absent director reads Away; its stand-in at work is marked', () => {
  const now = Date.now();
  const members = [{ id: 'director', director: true, away: true }, { id: 'fable' }];
  let s = crewMod.crewStates({ members, events: [], tasks: [], now });
  assert.equal(s.get('director').state, 'offline'); assert.equal(s.get('director').note, 'Away');
  assert.equal(s.get('fable').state, 'idle');
  const tasks = [{ id: 't1', from: 'voice', to: 'director', ask: 'x', title: 'Answering Nic', status: 'working', owner: 'job:j1', created: new Date(now - 5000).toISOString() }];
  s = crewMod.crewStates({ members, events: [], tasks, now });
  assert.equal(s.get('director').state, 'thinking'); assert.equal(s.get('director').note, 'Stand-in');
  s = crewMod.crewStates({ members: [{ id: 'director', director: true }], events: [], tasks: [], now });
  assert.equal(s.get('director').state, 'idle');
});

// ---------- a real room ----------
let S; let BASE; let PORT; let LEASE = null;
async function req(method, p, { body, origin, headers = {} } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(origin ? { Origin: origin } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const APP = () => `http://127.0.0.1:${PORT}`;
const doit = async (name, args = {}, { app = false, by } = {}) => { const r = await req('POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, origin: app ? APP() : undefined, headers: app && LEASE ? { 'x-conn-lease': LEASE } : {} }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body; };
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-away' }, { app: true, by: 'human' })).lease);
const rt = async (events) => req('POST', '/api/rt', { body: { events }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
const tool = async (body) => (await req('POST', '/api/tool', { body, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } })).body.output;
let n = 0;
const say = (text) => rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: `item_a${++n}`, transcript: text, usage: { type: 'duration', seconds: 2 } }]);
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));

before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'artifacts', 'test-list.md'), '# Conn test list, round 3\n\n1. Thin host\n2. Orbs\n');
  fs.writeFileSync(path.join(DIR, 'artifacts', 'other.md'), '# Other\n\nSomething else.\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Away room', room: { ack: false }, runtimes_allowed: ['claude-code'],
    participants: [
      { id: 'human', kind: 'human', name: 'Nic' },
      { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
      { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code', voice: 'cedar' },
      { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
    ] }));
  for (let i = 0; i < 10; i++) {
    PORT = 4610 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
  S.ctx.clipWaitMs = 4000;
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('room: an absent director\'s stand-in shows the doc and speaks in Claude\'s voice, labelled; the floor comes back', async () => {
  assert.equal(S.ctx.status().director.live, false);
  assert.equal((await req('GET', '/api/status')).body.director.live, false);
  await doit('view.set', { focus: 'other.md', expected_rev: S.ctx.view.get().rev }, { app: true, by: 'human' }).catch(() => {});
  await say('I would like Claude to present the test list to me FAKEROOM:{"say": "Round three has two parts.", "show": "test-list.md"}');
  const out = await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Claude', why: 'Nic asked Claude to present' }), call_id: 'call_away_1' });
  assert.equal(out.away, true, JSON.stringify(out)); assert.equal(out.standin, true);
  assert.equal(S.ctx.floor ?? null, null, 'no silent floor');
  const voice = await until(() => events('VOICE', (e) => e.src === 'director')[0]);
  assert.equal(voice.text, "Claude's stand-in here: Round three has two parts.");
  assert.equal(S.ctx.floor?.to, 'director', 'the stand-in took the floor to speak');
  assert.equal(S.ctx.view.get().stage.tab, 'test-list.md', 'it showed the doc itself');
  const msg = S.ctx.chatList().find((m) => m.standin);
  assert.ok(msg, 'the chat card is marked as the stand-in'); assert.equal(msg.who, 'director'); assert.doesNotMatch(msg.text, /```room/);
  await rt([{ type: 'conn.clip', event_id: 'clip_away_1', url: voice.data.url, status: 'played' }]);
  await until(() => S.ctx.floor === null);
  assert.equal(S.ctx.tasks.get(out.task).status, 'delivered');
  assert.equal(S.ctx.status().director.live, false, 'the stand-in speaking does not make the director live');
});

test('room: the stand-in focuses the artifact it was asked to (B9), says nothing aloud without the floor', async () => {
  await doit('view.set', { focus: 'other.md', expected_rev: S.ctx.view.get().rev }, { app: true, by: 'human' }).catch(() => {});
  const before = events('VOICE', (e) => e.src === 'director').length;
  const out = await tool({ name: 'handoff', arguments: JSON.stringify({ ask: 'can you please focus the artifact where we have this information? FAKEROOM:{"show": "test-list.md", "say": "There it is."}' }), call_id: 'call_away_2' });
  const id = out.task.id;
  await until(() => S.ctx.tasks.get(id)?.status === 'delivered');
  await until(() => S.ctx.view.get().stage.tab === 'test-list.md');
  await sleep(100);
  assert.equal(events('VOICE', (e) => e.src === 'director').length, before, 'no line aloud without the floor');
  assert.doesNotMatch(S.ctx.tasks.get(id).result, /Please put|```room/);
});

test('room: B38 on the wire: a status poll and an SSE stream as a named agent (with the token) are signs of its live session', async () => {
  S.ctx.agentSeen?.delete('alpha'); S.ctx.agentSeenVia?.delete('alpha');
  // no token, an app Origin, or the director's id: no sign of anyone
  await fetch(`${BASE}/api/status?as=alpha`);
  await req('GET', '/api/status?as=alpha', { origin: APP() });
  await req('GET', '/api/status?as=director');
  assert.equal(S.ctx.agentSeen?.get('alpha'), undefined);
  // `conn-live status --as alpha`
  const st = await req('GET', '/api/status?as=alpha');
  assert.equal(st.status, 200);
  assert.ok(S.ctx.agentSeen.get('alpha') > Date.now() - 5000); assert.equal(S.ctx.agentSeenVia.get('alpha'), 'status');
  assert.equal(st.body.sessions.alpha.live, true);
  assert.ok(S.ctx.state.agent_seen.alpha, 'kept in state.json for a restart');
  // a stream as alpha: live while it is open
  const ac = new AbortController();
  const r = await fetch(`${BASE}/api/stream?as=alpha`, { headers: { 'x-conn-token': S.token }, signal: ac.signal });
  assert.equal(r.status, 200);
  await until(() => S.ctx.agentStreams?.get('alpha') === 1);
  assert.equal(S.ctx.status().sessions.alpha.streaming, true);
  ac.abort();
  await until(() => !S.ctx.agentStreams.has('alpha'));
  // the watch heartbeat (`conn-live watch --as alpha` sends director.ping as it every 30 s)
  S.ctx.agentSeen.delete('alpha');
  await doit('director.ping', { watch: true }, { by: 'alpha' });
  assert.equal(S.ctx.agentSeenVia.get('alpha'), 'heartbeat');
});

test('room: decline mode, B18 on the wire, and the first-line deadline for a live director that does not speak', async () => {
  S.ctx.config.director = { away_floor: 'decline' };
  const tasksBefore = S.ctx.tasks.list().length;
  let out = await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Claude' }), call_id: 'call_away_3' });
  assert.equal(out.ok, false); assert.equal(out.away, true); assert.equal(S.ctx.floor ?? null, null); assert.equal(S.ctx.tasks.list().length, tasksBefore);
  delete S.ctx.config.director;
  // Alpha's watch ping: Alpha is live, the director is not
  const p = await doit('director.ping', { watch: true }, { by: 'alpha' });
  assert.equal(p.director, false);
  assert.equal(S.ctx.tasks.watchingNow(), false); assert.equal(S.ctx.tasks.directorLive(), false);
  assert.ok(S.ctx.agentSeen.get('alpha') > Date.now() - 5000);
  // the director's own ping: live, and the app hears it at once
  const pushes = []; S.ctx.bus.tap((type, x) => { if (type === 'director-presence') pushes.push(x); });
  assert.equal((await doit('director.ping', { watch: true })).live, true);
  assert.equal(pushes.at(-1)?.live, true); assert.equal(pushes.at(-1)?.watching, true);
  // live but not speaking: the floor goes back after the deadline, with one [FLOOR] line for the host
  S.ctx.firstLineMs = 200;
  out = await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Claude' }), call_id: 'call_away_4' });
  assert.equal(out.holder, 'agent'); assert.equal(S.ctx.floor?.to, 'director');
  await until(() => S.ctx.floor === null, 3000);
  assert.ok(events('FLOOR', (e) => e.data?.kind === 'released' && /did not start speaking/.test(e.data?.why))[0]);
  assert.ok(S.ctx.pendingInjects().some((i) => /^\[FLOOR\] Claude was handed the floor/.test(i.item.content[0].text)));
});
