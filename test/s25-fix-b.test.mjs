// S25 review fixes (round b): an agent told to hold off gets no task, and each agent asked gets only its own clause (P1);
// a dropped clip answers nothing (P2); an answered ask is never handed off again for an earlier near-miss turn (P2); two
// multi-agent asks within seconds stay two (P2); "you, Claude, highlight" asks Claude (P2); a "go ahead" said to Claude
// never resumes Codex's tour, and "Codex, wait" holds it (P2); "Codex, keep talking" is the tour's, never a task (P2); the
// highlight exception is the asked agent's, a highlight only, and gone once he takes it back (P2).
// A real room on ports 5760-5771, fake providers, no paid call.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s25fixb-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const F = await import('../server/floor.mjs');
const A = await import('../server/actions.mjs');
const TK = await import('../server/tasks.mjs');
const { startServer } = await import('../server/index.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(10); } }

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con'], role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code', voice: 'en-us-elio' },
  { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', voice: 'en-gb-storyteller-2' },
  { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex', voice: 'en-us-techagent-4' },
];

// ---------- P1, P2 (tasks.mjs:1126-1130): the partition (pure) ----------
test('P1: "Alpha, don\'t do anything" assigns Alpha (a remote agent here) nothing, and Claude gets only his own clause', () => {
  const ctx = { directorId: 'director', config: { participants: [...PEOPLE.filter((p) => p.id !== 'alpha'), { id: 'alpha', kind: 'agent', name: 'Alpha', remote: { status: 'active' } }] } };
  const each = TK.askedEach(ctx, "Claude, review the confidential acquisition. Alpha, don't do anything.");
  assert.deepEqual(each, [{ to: 'director', part: 'Claude, review the confidential acquisition.' }]);
  for (const t of ["Claude, review the acquisition. Alpha, no need to do anything.", 'Claude, review the acquisition. Not you, Alpha.', 'Claude, review the acquisition. Alpha, wait.', "Claude, review the acquisition. Alpha shouldn't touch it."]) {
    const e = TK.askedEach(ctx, t);
    assert.deepEqual(e?.map((x) => x.to), ['director'], t);
    assert.doesNotMatch(e[0].part, /Alpha/, t);
  }
  // an ask that only sounds negative is an ask; "wait for" is a sequence, not a hold
  assert.deepEqual(TK.askedEach(ctx, "Claude, review the acquisition. Alpha, don't forget the footnotes.")?.map((x) => x.to), ['director', 'alpha']);
  assert.deepEqual(TK.askedEach(ctx, 'Claude, review the acquisition. Alpha, wait for Claude and then summarise it.')?.map((x) => x.to), ['director', 'alpha']);
  // each part is its own clause, and the words that go on with it, never another agent's
  const two = TK.askedEach(ctx, 'Claude, review the confidential acquisition. Keep it short. Alpha, list the public dates.');
  assert.equal(two.find((x) => x.to === 'director').part, 'Claude, review the confidential acquisition. Keep it short.');
  assert.equal(two.find((x) => x.to === 'alpha').part, 'Alpha, list the public dates.');
});

test('P2: "and then you, Claude, highlight" asks Claude, as "maybe you, Claude, could" does; "Thank you, Claude, that was great" asks nothing', () => {
  const ctx = { directorId: 'director', config: { participants: PEOPLE } };
  const e = TK.askedEach(ctx, 'Maybe Alpha could comment two things on the web artifact, and then you, Claude, highlight a few things on the page.');
  assert.deepEqual(e?.map((x) => x.to), ['alpha', 'director']);
  assert.match(e.find((x) => x.to === 'director').part, /^you, Claude, highlight a few things/);
  assert.deepEqual(TK.askedEach(ctx, 'Maybe Alpha could comment two things. And maybe you, Claude, could also highlight a few things.')?.map((x) => x.to), ['alpha', 'director']);
  assert.equal(TK.requestOf(ctx, 'Thank you, Claude, that was great.'), null);
  assert.equal(TK.requestOf(ctx, 'And you, Claude, were right about it.'), null);
});

// ---------- the room ----------
let S; let LEASE = null; let item = 0;
const act = (name, args = {}, call = {}) => A.doAction(S.ctx, name, args, call);
const VOICE = { channel: 'voice', by: 'voice' };
const CLI = (by) => ({ channel: 'cli', by });
const APP = { channel: 'app', by: 'human' };
const rt = async (evs) => {
  const r = await fetch(`http://127.0.0.1:${S.port}/api/rt`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, Origin: `http://127.0.0.1:${S.port}`, 'x-conn-lease': LEASE }, body: JSON.stringify({ events: evs }) });
  assert.equal(r.status, 200, await r.text());
};
const turnSaid = (text) => { const id = `s25b_${++item}`; return rt([{ type: 'input_audio_buffer.speech_started', item_id: id }, { type: 'input_audio_buffer.speech_stopped', item_id: id }, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text, usage: { type: 'duration', seconds: 2 } }]); };
const fate = (url, status = 'played') => rt([{ type: 'conn.clip', url, status: 'started' }, { type: 'conn.clip', url, status, heard_ms: 900 }]);
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const stopAll = async () => { for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {}); };
const calm = async () => {
  S.ctx.walk?.stop?.('test'); await sleep(20);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  await stopAll();
  Object.assign(S.ctx, { floor: null, floorRequests: [], humanTurns: [], dropReply: null, humanTalkingAt: 0, namedTurn: null, steeredFrom: 0, lastHuman: null, closeRefusals: new Map(), closesDone: new Map(), answeredTurns: [] });
  S.ctx.owed?.clear(); S.ctx.turns?.starts?.clear?.();
  if (S.ctx.turns) S.ctx.turns.speechStoppedAt = 0;
};
const said = async (text) => { await sleep(3); S.ctx.lastHuman = { text, at: Date.now() }; (S.ctx.humanTurns ??= []).push({ text, at: Date.now() }); S.ctx.bus.emit('human', 'STT', text, { data: { text } }); };
const newTasks = (had) => S.ctx.tasks.list().filter((t) => !had.has(t.id));

before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'Purpose: the S25 review fixes, round b.');
  fs.writeFileSync(path.join(DIR, 'artifacts', 'page.html'), '<section id="intro"><h2>Intro</h2><p>Hello there, this is the intro.</p></section><section id="costs"><h2>Costs</h2><p>What it costs.</p></section>');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Hello (2 min)\n2. Review (5 min)\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S25 fix b', room: { ack: false }, runtimes_allowed: ['claude-code', 'codex'], meeting: { agenda_follow: false }, participants: PEOPLE }));
  for (let i = 0; i < 12 && !S; i++) { try { S = await startServer({ dir: DIR, port: 5760 + i, quiet: true, tailnet: false }); S.port = 5760 + i; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  await S.ctx.markStarted();
  LEASE = (await act('room.take_control', { tab: 'tab-s25fixb' }, APP)).lease;
  await act('director.ping', { watch: true }, CLI('director'));
  Object.assign(S.ctx, { clipWaitMs: 1500, holdingMs: 60_000, firstLineMs: 60_000, paintMs: 0 });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

// ---------- P1 (tasks.mjs:1130, floor.mjs:1123-1124) ----------
test('P1: spoken and typed, "Claude, review the confidential acquisition. Alpha, don\'t do anything": no task for Alpha, Claude\'s holds only his clause', async () => {
  await calm();
  let had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid("Claude, review the confidential acquisition. Alpha, don't do anything.");
  const t = await until(() => newTasks(had).find((x) => x.to === 'director'));
  await sleep(150);
  assert.equal(newTasks(had).filter((x) => x.to === 'alpha').length, 0, 'nothing for Alpha');
  assert.match(t.ask, /review the confidential acquisition/); assert.doesNotMatch(t.ask, /Alpha|don't do anything/);
  assert.doesNotMatch((t.said || []).join(' '), /Alpha/);
  await stopAll();
  // typed: the same, and a typed ask that asks both gives each only its clause
  had = new Set(S.ctx.tasks.list().map((x) => x.id));
  await act('room.chat', { text: 'Claude, review the confidential acquisition. Alpha, list the public dates.' }, APP);
  const made = await until(() => { const m = newTasks(had); return m.length >= 2 ? m : null; });
  const alpha = made.find((x) => x.to === 'alpha'); const claude = made.find((x) => x.to === 'director');
  assert.match(alpha.ask, /Alpha, your part: "Alpha, list the public dates\."/); assert.doesNotMatch(alpha.ask, /confidential|acquisition/);
  assert.doesNotMatch(claude.ask, /public dates/);
  await stopAll();
});

// ---------- P2 (floor.mjs:585-592) ----------
test('P2: a handed turn whose only line was dropped (or cut unheard) is not answered: his ask may still be handed off; a played line answers it', async () => {
  await calm();
  const ask = 'Draw exactly how the payment flow works, step by step.';
  await said("Let's have Claude draw exactly how the payment flow works, step by step.");
  F.giveFloor(S.ctx, 'director', { by: 'voice', why: 'Nic asked Claude' });
  F.onClipIssued(S.ctx, 'director', '/audio/s25b-dropped.mp3', 'Drawing the payment flow now, it will be on the board in a moment.');
  F.onClipFate(S.ctx, '/audio/s25b-dropped.mp3', 'dropped', 0);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  assert.equal((S.ctx.answeredTurns || []).length, 0, 'nothing was heard');
  const r = await act('task.create', { ask, kind: 'draft', artifact: 'board.excalidraw' }, VOICE);
  assert.ok(r.task && !r.refused, JSON.stringify(r));
  await stopAll();
  // a cut before anything was heard: the same
  await said("Claude, draw exactly how the refund flow works, step by step.");
  F.giveFloor(S.ctx, 'director', { by: 'voice', why: 'Nic asked Claude' });
  F.onClipIssued(S.ctx, 'director', '/audio/s25b-cut.mp3', 'Drawing the refund flow now.');
  F.onClipFate(S.ctx, '/audio/s25b-cut.mp3', 'cut', 300);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  assert.equal((S.ctx.answeredTurns || []).length, 0);
  // an "On it." played is no answer either
  await said("Claude, draw exactly how the signup flow works, step by step.");
  F.giveFloor(S.ctx, 'director', { by: 'voice', why: 'Nic asked Claude' });
  F.onClipIssued(S.ctx, 'director', '/audio/s25b-ack.mp3', 'On it.', { ack: true });
  F.onClipFate(S.ctx, '/audio/s25b-ack.mp3', 'played', 900);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  assert.equal((S.ctx.answeredTurns || []).length, 0);
  // played: answered, and the replay is refused
  await said("Claude, draw exactly how the payment flow works, step by step.");
  F.giveFloor(S.ctx, 'director', { by: 'voice', why: 'Nic asked Claude' });
  F.onClipIssued(S.ctx, 'director', '/audio/s25b-played.mp3', 'The payment flow is on the board now.');
  F.onClipFate(S.ctx, '/audio/s25b-played.mp3', 'played', 2400);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  assert.equal(S.ctx.answeredTurns.length, 1);
  await said("Okay, and what's left on the agenda?");
  await assert.rejects(act('task.create', { ask, kind: 'draft', artifact: 'board.excalidraw' }, VOICE), (e) => e.status === 409 && /already answered it/.test(e.message));
});

// ---------- P2 (tasks.mjs:208-213) ----------
test('P2: an earlier near-miss turn ("Does the live room work on mobile?") never lets an answered ask be handed off again', async () => {
  await calm();
  await said('Does the live room work on mobile?');
  await said('Claude, draw exactly how the live room works.');
  F.giveFloor(S.ctx, 'director', { by: 'voice', why: 'Nic asked Claude' });
  F.onClipIssued(S.ctx, 'director', '/audio/s25b-room.mp3', 'The live room is drawn on the board now.');
  F.onClipFate(S.ctx, '/audio/s25b-room.mp3', 'played', 2000);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  await said("Okay, and what's left on the agenda?");
  await assert.rejects(act('task.create', { ask: 'Draw exactly how the live room works.', kind: 'draft', artifact: 'board.excalidraw' }, VOICE), (e) => e.status === 409 && /already answered it/.test(e.message));
  // his near-miss turn AFTER the answer is a new ask in other words: his
  await said('So how would the live room work on mobile, roughly?');
  const r = await act('task.create', { ask: 'Draw exactly how the live room works.', kind: 'draft', artifact: 'board.excalidraw' }, VOICE);
  assert.ok(r.task && !r.refused, JSON.stringify(r));
  await stopAll();
});

// ---------- P2 (floor.mjs:1124) ----------
test('P2: two multi-agent asks within seconds, typed or spoken, are two sets of tasks: the second never joins the first', async () => {
  await calm();
  let had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await act('room.chat', { text: 'Claude, draft the intro. Alpha, list the risks.' }, APP);
  await until(() => newTasks(had).length >= 2);
  await act('room.chat', { text: 'Claude, check the budget. Alpha, find the dates.' }, APP);
  const four = await until(() => { const m = newTasks(had).filter((t) => t.to === 'director'); return m.length >= 2 ? m : null; });
  assert.ok(four.some((t) => /draft the intro/.test(t.ask) && !/budget/.test(t.ask)), JSON.stringify(four.map((t) => t.ask)));
  assert.ok(four.some((t) => /check the budget/.test(t.ask) && !/intro/.test(t.ask)));
  assert.equal(events('TASK', (e) => /went on \(one task, not a new one\)/.test(e.text) && newTasks(had).some((t) => e.text.startsWith(t.id))).length, 0);
  await stopAll();
  had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('Claude, draft the outro. Alpha, list the open questions.');
  await until(() => newTasks(had).some((t) => t.to === 'director'));
  await turnSaid('Claude, check the pricing. Alpha, find the owners.');
  const spoken = await until(() => { const m = newTasks(had).filter((t) => t.to === 'director'); return m.length >= 2 ? m : null; });
  assert.ok(spoken.some((t) => /check the pricing/.test(t.ask) && !/outro/.test(t.ask)), JSON.stringify(spoken.map((t) => t.ask)));
  assert.ok(spoken.some((t) => /draft the outro/.test(t.ask) && !/pricing/.test(t.ask)));
  await stopAll();
});

// ---------- P2 (walkthrough.mjs:1667-1668, 1691; realtime.mjs:776) ----------
async function codexTour() {
  const had = events('VOICE', (e) => e.src === 'codex').length;
  await act('walkthrough.start', { title: 'Meet Conn', steps: [{ say: 'Step one: talk to your agents.' }, { say: 'Step two: they work together.' }, { say: 'Step three: you steer.' }] }, CLI('codex'));
  const v = await until(() => events('VOICE', (e) => e.src === 'codex').slice(had).find((e) => /Step one/.test(e.text)));
  S.ctx.walk.control('pause', { by: 'human' }); await fate(v.data.url, 'cut');
  await until(() => S.ctx.walk.state()?.status === 'paused');
}
test('P2: "Claude, go ahead, but Codex, wait": the go-ahead is Claude\'s, the hold is Codex\'s: the tour stays paused', async () => {
  await calm();
  await codexTour();
  const had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('Claude, go ahead, but Codex, wait.');
  await sleep(250);
  assert.equal(S.ctx.walk.state()?.status, 'paused', 'his hold of Codex is honoured');
  assert.equal(events('WALK', (e) => e.data?.playsOn && Date.now() - Date.parse(e.ts) < 1000).length, 0);
  assert.equal(newTasks(had).filter((t) => t.to === 'codex').length, 0);
  // the go-ahead said to the presenter still resumes it
  await turnSaid('Claude, take your time. Codex, go ahead.');
  await until(() => S.ctx.walk.state()?.status !== 'paused');
  S.ctx.walk.stop('test'); await stopAll();
});

test('P2: "Claude, explain the chart. Codex, keep talking": the tour plays on, Claude gets his clause, Codex no task', async () => {
  await calm();
  await codexTour();
  const had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('Claude, explain the chart. Codex, keep talking.');
  await until(() => S.ctx.walk.state()?.status !== 'paused');
  const t = await until(() => newTasks(had).find((x) => x.to === 'director'));
  assert.match(t.ask, /explain the chart/); assert.doesNotMatch(t.ask, /keep talking/);
  await sleep(150);
  assert.equal(newTasks(had).filter((x) => x.to === 'codex').length, 0, 'no task for Codex');
  S.ctx.walk.stop('test'); await stopAll();
});

// ---------- P2 (actions.mjs:252,503) ----------
test('P2: the highlight exception is the asked agent\'s, a highlight only, and is gone once he takes the ask back', async () => {
  await calm();
  await S.ctx.view.change({ focus: 'page.html' }, 'human', { human: true });
  await S.ctx.view.change({ panel: 'chat' }, 'human', { human: true });
  await sleep(5);
  await said('Claude, highlight the costs. Alpha, check the notes.');
  S.ctx.view.moved(0);
  // Alpha was named in the turn, but the highlight was asked of Claude
  assert.equal(A.aimAsked(S.ctx, { focus: 'page.html', highlight: 'costs' }, 'alpha'), false);
  assert.equal((await act('artifact.highlight', { highlight: 'costs', zoom: true }, CLI('alpha'))).applied, false);
  // a highlight bundled with a close is no highlight: Alpha's and Claude's both stay suggestions
  const bundled = await act('view.set', { highlight: 'costs', close: 'panel', reason: 'pointing' }, CLI('alpha'));
  assert.equal(bundled.applied, false, JSON.stringify(bundled));
  assert.equal(A.aimAsked(S.ctx, { focus: 'page.html', highlight: 'costs', close: 'panel' }, 'director'), false);
  assert.equal(A.aimAsked(S.ctx, { focus: 'board.excalidraw', highlight: 'costs' }, 'director'), false, 'another artifact is no highlight on his page');
  assert.ok(S.ctx.view.get().panel, 'the chat is still open');
  // Claude's own highlight applies over his scroll
  const r = await act('artifact.highlight', { highlight: 'costs', zoom: true }, CLI('director'));
  assert.notEqual(r.applied, false, JSON.stringify(r));
  // he takes it back: gone
  await S.ctx.view.change({ focus: 'page.html', zoom: false }, 'human', { human: true });
  await said('Never mind, Claude.');
  S.ctx.view.moved(0);
  assert.equal(A.aimAsked(S.ctx, { focus: 'page.html', highlight: 'costs' }, 'director'), false);
  assert.equal((await act('artifact.highlight', { highlight: 'costs', zoom: true }, CLI('director'))).applied, false);
  // asked again, then Claude's task stopped: gone too
  await said('Claude, highlight the intro please.');
  assert.equal(A.aimAsked(S.ctx, { focus: 'page.html', highlight: 'intro' }, 'director'), true);
  const task = await S.ctx.tasks.create({ ask: 'Highlight the intro.', to: 'director', expects: { kind: 'other' } }, 'human');
  await S.ctx.tasks.stop(task.task.id, {}, 'human');
  assert.equal(A.aimAsked(S.ctx, { focus: 'page.html', highlight: 'intro' }, 'director'), false);
});
