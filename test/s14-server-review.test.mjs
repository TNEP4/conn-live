// The Codex review of fix/s14-server (3 P1, 12 P2, 2 P3), one reproduction each. A real server on a port in
// 4970-4979 for the live parts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s14r-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;
const F = await import('../server/floor.mjs');
const D = await import('../server/diagnose.mjs');
const K = await import('../server/agenda-keeper.mjs');
const SC = await import('../scripts/scorecard.mjs');
const { configBudget } = await import('../server/meeting.mjs');
const { startServer } = await import('../server/index.mjs');
const { doAction } = await import('../server/actions.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(30); } }

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true, aliases: ['Con'] },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }, { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', voice: 'coral' },
];
function room(agenda = []) {
  const events = []; const injects = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {} }, saveState() {}, now: () => Date.now(), live: () => true, rtState: {}, agenda: { list: () => agenda },
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => { const e = { src, tag, text, data: o?.data }; events.push(e); return e; }, push() {}, recent: events },
    inject: (item, respond, o) => injects.push({ text: item, respond, ...o }), sysItem: (x) => x, chatPost: (m) => m,
  };
  const turn = (text, at = Date.now()) => { const to = F.recentAddressee(ctx, text, at); F.onHumanTurn(ctx, text); ctx.humanTurns.at(-1).at = at; F.noteTurnTarget(ctx, text, to ?? F.turnTarget(ctx, text)); return to; };
  return { ctx, events, injects, turn };
}

// ---------- P1: B120 inheritance kept for ordinary follow-ups ----------
test('review P1: "this one", "that one", "how long" stay with the agent unless they point at the agenda or the clock', () => {
  const r = room(); const T = Date.now();
  try {
    r.turn('Claude, here is the draft.', T - 5_000);
    assert.equal(F.recentAddressee(r.ctx, 'Could you rewrite this one in French?', T), 'director');
    assert.equal(F.recentAddressee(r.ctx, 'How long will the migration take?', T), 'director');
    assert.equal(F.recentAddressee(r.ctx, 'And what about that one?', T), 'director');
    assert.equal(F.recentAddressee(r.ctx, 'How much time is left?', T), null, 'the clock');
    assert.equal(F.recentAddressee(r.ctx, "What's the next item on the agenda?", T), null, 'the agenda');
  } finally { F.closeFloor(r.ctx); }
});

// ---------- P2: screen state; wordsFor ----------
test('review P2: a question about what the screen shows now is the host\'s', () => {
  const r = room(); const T = Date.now();
  try {
    r.turn('Claude, here is the draft.', T - 5_000);
    for (const q of ['What is on my screen?', 'Is the chat open?', 'Are the captions on?']) assert.equal(F.recentAddressee(r.ctx, q, T), null, q);
    assert.equal(F.recentAddressee(r.ctx, 'Is the draft ready?', T), 'director');
  } finally { F.closeFloor(r.ctx); }
});

test('review P2: a room question yields an owed answer queued by the agent his last turns spoke to (onHumanTurn wordsFor)', () => {
  const r = room(); const T = Date.now();
  try {
    r.turn('Claude, what changed in the deck?', T - 5_000);
    r.ctx.owed = new Map([['a1', { who: 'director', at: Date.now(), line: 'waiting', again: 0 }]]);
    r.ctx.floorRequests = [{ who: 'director', at: Date.now(), lines: [{ text: 'Three slides changed.' }], answers: ['a1'] }];
    F.onHumanTurn(r.ctx, 'How much time is left?');
    const q = r.ctx.floorRequests.find((x) => x.who === 'director');
    assert.ok(q?.after > Date.now(), 'the answer waits for the host\'s reply to his newer words');
    // a follow-up for Claude does not make it wait
    r.ctx.floorRequests = [{ who: 'director', at: Date.now(), lines: [{ text: 'Three slides changed.' }], answers: ['a1'] }];
    F.onHumanTurn(r.ctx, 'And the second one?');
    assert.equal(r.ctx.floorRequests[0].after, undefined);
  } finally { F.closeFloor(r.ctx); }
});

// ---------- P2: negated steers ----------
test('review P2: a prohibition is no action steer, with every verb in its clause', () => {
  for (const t of ['Do not say anything.', 'Do nothing.', 'Never ask questions or open the chat.', "Don't open the board, just listen."]) assert.deepEqual(D.actionSteer(t), [], t);
  assert.deepEqual(D.actionSteer("Finish Nic's last ask now, both remaining parts, no words: set the theme to dark, then open the chat panel."), ['finish', 'set', 'open'], 'a "no words" clause does not cancel the others');
});

// ---------- P2: circular closing items ----------
test('review P2: two closing items never wait for each other: only the items before one are its prerequisites', () => {
  const agenda = [{ id: 1, text: 'Review customer feedback', status: 'next' }, { id: 2, text: 'Wrap', status: 'next' }];
  const been = new Set();
  assert.equal(K.refusal({ op: 'start', item: 1, asked: false }, { agenda, been }), null);
  assert.match(K.refusal({ op: 'start', item: 2, asked: false }, { agenda, been }), /item 2 closes the meeting: 1 not on yet/);
});

// ---------- P2: budget removed ----------
test('review P2: removing the configured budget (or 0) clears the clock the config set; a room-set budget stays', () => {
  const ctxOf = (b) => ({ config: { meeting: b === undefined ? {} : { budget_min: b } }, now: () => 0, saveState() {} });
  const st = {}; configBudget(ctxOf(10), st);
  assert.equal(configBudget(ctxOf(undefined), st), true); assert.equal(st.budget_min, null);
  const st2 = {}; configBudget(ctxOf(10), st2); configBudget(ctxOf(0), st2); assert.equal(st2.budget_min, null, '0 too');
  const st3 = {}; configBudget(ctxOf(10), st3); Object.assign(st3, { budget_min: 25, set_by: 'voice' });
  assert.equal(configBudget(ctxOf(undefined), st3), false); assert.equal(st3.budget_min, 25);
});

// ---------- P2: diagnose ----------
test('review P2: diagnose never invents time past the log: a floor held 5 s at the log\'s end is not flagged', () => {
  let seq = 0; const T0 = Date.parse('2026-12-16T21:00:00Z');
  const ev = (s, src, tag, text, data) => ({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, ...(data ? { data } : {}) });
  const evs = [ev(0, 'voice', 'FLOOR', 'g', { kind: 'granted', to: 'alpha', state: { holder: 'alpha' } }), ev(1, 'alpha', 'CLIP', 's', { status: 'started' }), ev(5, 'alpha', 'CLIP', 'p', { status: 'played' }), ev(10, 'human', 'STT', 'ok', { text: 'ok' })];
  assert.equal(D.diagnose(evs).filter((h) => h.code === 'floor-held').length, 0);
  assert.equal(D.diagnose(evs, { until: T0 + 40_000 }).filter((h) => h.code === 'floor-held').length, 1, 'a time the caller knows');
});

test('review P2: a repeat keeps its direction: "turn on the captions" then "turn the captions off" is no repeat', () => {
  assert.equal(D.sameAsk('Turn on the captions.', 'Could you please turn the captions off for the rest of the meeting?'), null);
  assert.ok(D.sameAsk('Turn on the captions.', 'I said turn the captions on.'));
  assert.ok(D.sameAsk('close the side panel and open up the whiteboard', 'I ask you to open up the whiteboard'));
});

test('review P3: the live detector knows the items that were on before a restart (no false agenda-early)', () => {
  const det = D.createDetector({ seed: [{ id: 1, status: 'next' }, { id: 2, status: 'now' }], visited: [1] });
  const items = [{ id: 1, status: 'done', title: 'One' }, { id: 2, status: 'now', title: 'Two' }];
  assert.deepEqual(det.push({ seq: 1, ts: new Date().toISOString(), src: 'system', tag: 'AGENDA', text: '1 done', data: { item: items[0], items, via: 'keeper' } }), []);
});

// ---------- P2/P3: the scorecard ----------
test('review P2: the scorecard matches a muted reply\'s audio start by its response id, before or after the PREEMPT', () => {
  const R = SC.rosterOf({ participants: PEOPLE });
  const T0 = Date.parse('2026-12-16T21:00:00Z'); let seq = 0;
  const ev = (s, src, tag, text, data) => ({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, ...(data ? { data } : {}) });
  const muteFirst = ev(1, 'voice', 'PREEMPT', 'filler: muted', { response_id: 'r1' });
  const a1 = ev(1.2, 'voice', 'RT', 'audio started', { response_id: 'r1' });
  const a2 = ev(5, 'voice', 'RT', 'audio started', { response_id: 'r2' }); // heard
  const lateMute = ev(5.3, 'voice', 'PREEMPT', 'filler: muted', { response_id: 'r3' }); // another reply's mute
  const u = SC.unheardOf([muteFirst, a1, a2, lateMute], R);
  assert.ok(u.has(a1), 'muted before its audio started'); assert.ok(!u.has(a2), 'a later reply\'s mute does not touch it');
});

test('review P3: "turn the captions off" is a view ask in either word order; a remark about captions is not', () => {
  const R = SC.rosterOf({ participants: PEOPLE });
  const dir = path.join(TMP, 'card'); fs.mkdirSync(dir, { recursive: true });
  const T0 = Date.parse('2026-12-16T21:00:00Z'); let seq = 0;
  const ev = (s, src, tag, text, data) => ({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, ...(data ? { data } : {}) });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), [ev(0, 'system', 'CONNECT', 'ready'), ev(1, 'human', 'STT', 'Conn, can you turn the captions off?', { text: 'Conn, can you turn the captions off?' }),
    ev(6, 'human', 'LAYOUT', 'captions off'), ev(6, 'human', 'ACTION', 'view.set', { action: 'view.set' })].map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ participants: PEOPLE }));
  assert.ok(SC.run(dir).detail.requests[0].manual_fix, 'he did it himself');
  assert.equal(R.host, 'voice');
});

// ---------- the live room ----------
let S; let ctx;
const DIRECTOR = { channel: 'cli' };
const events = (tag, f = () => true) => ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const pushes = [];
const LONG = Array.from({ length: 14 }, (_, i) => `This is sentence number ${i + 1} of a long explanation that keeps going for a while.`).join(' ');
before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test brief.');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Voice\n2. Wrap\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S14 review room', participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code', voice: 'cedar' },
    { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', voice: 'coral' }] }));
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4970 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  ctx = S.ctx; ctx.endGraceMs = 300;
  await ctx.markStarted();
  ctx.bus.tap((type, p) => pushes.push({ type, ...p }));
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('review P1: the capped answer\'s chat reveal does not hold up its line: two lines queued at once keep their order', async () => {
  await ctx.view.change({ close: 'panel' }, 'human', { human: true });
  // (S18, B267: the director's long line is split, not capped: the capped speaker is an agent, the holder the director)
  F.giveFloor(ctx, 'director', { by: 'director', why: 'busy' }); // someone holds the floor: lines queue
  F.markAddressed(ctx, 'alpha'); const ALPHA = { by: 'alpha', channel: 'room' };
  const [a, b] = await Promise.all([doAction(ctx, 'room.say', { text: LONG }, ALPHA), doAction(ctx, 'room.say', { text: 'Short second line.' }, ALPHA)]);
  assert.equal(a.capped, true); assert.equal(a.queued, 1); assert.equal(b.queued, 1);
  const lines = ctx.floorRequests.find((r) => r.who === 'alpha').lines.map((l) => l.text);
  assert.ok(lines[0].startsWith('This is sentence number 1'), JSON.stringify(lines)); assert.equal(lines[1], 'Short second line.');
  F.releaseFloor(ctx, 'test'); ctx.floorRequests.length = 0;
});

test('review P1: the reveal shows the room thread, never a private one, applied or accepted from a suggestion', async () => {
  ctx.floor = null; ctx.floorRequests.length = 0;
  await ctx.view.change({ close: 'panel' }, 'system', { asked: true }); // closed, not by him lately
  const real = ctx.now; ctx.now = () => real() + 60_000; // his last move on the view is a minute old
  pushes.length = 0;
  F.markAddressed(ctx, 'alpha'); const ALPHA = { by: 'alpha', channel: 'room' }; // (S18, B267: an agent's line is capped; the director's is split)
  try {
    await doAction(ctx, 'room.say', { text: LONG }, ALPHA);
    await until(() => pushes.find((p) => p.type === 'chat-thread'));
    assert.equal(ctx.view.get().panel.tab, 'chat');
  } finally { ctx.now = real; }
  assert.equal(pushes.find((p) => p.type === 'chat-thread').thread, 'room');
  // he just moved the view: a suggestion, which carries the room thread when he accepts it
  ctx.floor = null; ctx.floorRequests.length = 0;
  await ctx.view.change({ close: 'panel' }, 'human', { human: true });
  pushes.length = 0;
  F.markAddressed(ctx, 'alpha');
  await doAction(ctx, 'room.say', { text: LONG }, ALPHA);
  const p = await until(() => pushes.find((x) => x.type === 'view-proposal'));
  assert.equal(p.thread, 'room');
  await ctx.view.accept(p.id, 'human');
  assert.ok(pushes.some((x) => x.type === 'chat-thread' && x.thread === 'room'));
  ctx.floor = null; ctx.floorRequests.length = 0;
});

test('review P2: the steer CLI sends no respond when none is given (the server decides); an explicit no is kept', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'bin/conn-live.mjs'), 'utf8');
  assert.match(src, /'room\.steer', \{ text: pos\[0\], \.\.\.\(pos\[1\] \|\| fl\.respond \? \{ respond: pos\[1\] \|\| fl\.respond \} : \{\}\) \}/);
  assert.equal((await doAction(ctx, 'room.steer', { text: 'Open the chat panel.' }, DIRECTOR)).respond, 'when_idle');
  assert.equal((await doAction(ctx, 'room.steer', { text: 'Open the chat panel.', respond: 'no' }, DIRECTOR)).respond, 'no');
});

const quietRoom = () => { ctx.floor = null; ctx.floorRequests.length = 0; ctx.liveClips?.clear(); ctx.sayChains?.clear(); };
const nudge = async (minutes, ahead) => { quietRoom(); ctx.meeting.setBudget({ minutes }, 'human'); ctx.meeting.sweep({ t: Date.now() + ahead }); };
test('review P2: a muted reply carrying the nudge\'s words is not the nudge said, the PREEMPT before or after it', async () => {
  ctx.nudgeSaidMs = 400; ctx.nudgeConfirmMs = 100;
  const n0 = events('TIME', (e) => 'said' in (e.data || {})).length;
  await nudge(1, 70_000);
  ctx.rtState.preempted?.add?.('rm1');
  ctx.bus.emit('voice', 'SAY', "We're at time. Wrap up now?", { data: { text: "We're at time. Wrap up now?", response_id: 'rm1' } }); // already preempted
  await nudge(2, 130_000); // (the same kind: the first ends unsaid)
  ctx.bus.emit('voice', 'SAY', "We're at time. Wrap up now?", { data: { text: "We're at time. Wrap up now?", response_id: 'rm2' } });
  ctx.bus.emit('voice', 'PREEMPT', "Conn's reply was muted", { data: { response_id: 'rm2' } }); // muted after its transcript
  await until(() => events('TIME', (e) => 'said' in (e.data || {})).length >= n0 + 2, 3000);
  assert.ok(events('TIME', (e) => 'said' in (e.data || {})).slice(n0).every((e) => e.data.said === false));
});

test('review P2: overlapping nudges of different kinds each get their own result', async () => {
  ctx.nudgeSaidMs = 300; ctx.nudgeConfirmMs = 50;
  const n0 = events('TIME', (e) => 'said' in (e.data || {})).length;
  quietRoom();
  ctx.meeting.setBudget({ minutes: 40 }, 'human');
  ctx.meeting.sweep({ t: Date.now() + 21 * 60_000 }); // half time
  ctx.meeting.setBudget({ minutes: 3 }, 'human');
  ctx.meeting.sweep({ t: Date.now() + 4 * 60_000 }); // at time, while half time still waits
  ctx.bus.emit('voice', 'SAY', 'Half time, two items open.', { data: { text: 'Half time, two items open.', response_id: 'h1' } });
  await until(() => events('TIME', (e) => 'said' in (e.data || {})).length >= n0 + 2, 3000);
  const got = events('TIME', (e) => 'said' in (e.data || {})).slice(n0);
  assert.deepEqual(got.map((e) => [e.data.kind, e.data.said]).sort(), [['end', false], ['half', true]]);
});

test('review P2: a thin host\'s nudge is confirmed by its clip playing', async () => {
  ctx.nudgeSaidMs = 2000;
  const n0 = events('TIME', (e) => 'said' in (e.data || {})).length;
  ctx.hostThin = true;
  try {
    await nudge(5, 6 * 60_000);
    const v = await until(() => events('VOICE', (e) => e.src === 'voice' && e.data?.url).at(-1), 5000);
    F.onClipFate(ctx, v.data.url, 'played');
    const r = await until(() => events('TIME', (e) => 'said' in (e.data || {})).slice(n0)[0], 3000);
    assert.equal(r.data.said, true);
  } finally { ctx.hostThin = false; }
});
