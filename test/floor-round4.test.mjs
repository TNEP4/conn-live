// The floor, round 4 (10 Dec, Alpha V1 room; docs/backlog.md B44, B54, B55, B56, B57): the real sequences replayed as
// synthetic events. Unit tests on a stub room, then a real server on a port in 4630-4639 with fake providers and the
// fake runtime.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-floor4-test-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { giveFloor, requestFloor, onHumanTurn, onClipIssued, onClipFate, closeFloor, NAMED_FIRST_MS, dropReply, onVoiceResponse, onHumanSpeech, onVoiceAudio, oweAnswer, owes, callsOff, floorState, sayAgain, holdFloor, YIELD_MS, nextAnswer } = await import('../server/floor.mjs');
const { playDirectives } = await import('../server/directives.mjs');
const { createHolding, doingLine, holdingState } = await import('../server/holding.mjs');
const { fakeSpeech, tts, _setFetch } = await import('../server/providers.mjs');
const { hostSay, prerenderHostLine } = await import('../server/actions.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(20); } }

// ---------- a stub room ----------
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'cedar' },
  { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
  { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity', voice: 'coral' },
];
function room(extra = {}) {
  const events = []; const chat = []; const spoken = []; const taps = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) },
    directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {} }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => { const e = { src, tag, text, data: o?.data, ts: new Date().toISOString() }; events.push(e); for (const f of taps) f(e); return e; }, push() {}, onEmit: (f) => taps.push(f), recent: events },
    inject() {}, sysItem: (x) => x, chatPost: (m) => { chat.push(m); return m; },
    floorSpeak: async (by, text) => { spoken.push([by, text]); },
    ...extra,
  };
  return { ctx, events, chat, spoken };
}

// ---------- B88 (11 Dec, 14:34:38 to 14:35:05): an answer the human asked for is never lost ----------
test('B88 replay: Neon\'s answer waits behind Claude, Nic turns to Alpha meanwhile, and it is said when the floor is free', async () => {
  const r = room(); const { ctx } = r;
  ctx.bus.turn = { id: 'turn-1', t0: Date.now() };
  const said = [];
  const { REGISTRY } = await import('../server/actions.mjs');
  const say = REGISTRY.get('room.say'); const real = say.handler;
  say.handler = async (c, a, call) => { said.push([call.by, a.text]); const url = `/audio/${said.length}.mp3`; onClipIssued(c, call.by, url, a.text); setTimeout(() => onClipFate(c, url, 'played'), 20); return { ok: true, spoken: true, url }; };
  try {
    oweAnswer(ctx, 'gemini', 'what do similar apps charge per month'); // Conn passed his question on (t1)
    giveFloor(ctx, 'director', { by: 'director', auto: true }); onClipIssued(ctx, 'director', '/audio/c.mp3', 'I would use this time for the deck.');
    ctx.lastHuman = { text: 'Claude, what do you think?', at: Date.now() - 5000 };
    const done1 = playDirectives(ctx, 'gemini', { plan: [{ say: 'Most charge between 14 and 20 dollars a month.' }], release: true }, { why: 'Neon answers t1' });
    await sleep(30);
    // he asks somebody else for something else, and does not even name Neon
    ctx.lastHuman = { text: 'Alpha, please make a four-slide deck.', at: Date.now() };
    onHumanTurn(ctx, ctx.lastHuman.text);
    assert.equal(ctx.floorRequests.length, 1, 'still in line');
    assert.deepEqual(floorState(ctx).requests, [], 'and it holds nobody back');
    ctx.namedTurn = null; ctx.floorRequests[0].after = 1; // (three seconds later)
    onClipFate(ctx, '/audio/c.mp3', 'played');
    const out = await done1;
    assert.deepEqual(said, [['gemini', 'Most charge between 14 and 20 dollars a month.']]);
    assert.equal(out.stopped, undefined); assert.equal(r.chat.length, 0);
  } finally { say.handler = real; closeFloor(ctx); }
});

test('B88: the reply to his newer words goes first, then the answer he waits for; calling it off ends it, and the chat says why', async () => {
  const r = room(); const { ctx } = r; const pushes = []; ctx.bus.push = (type, p) => pushes.push({ type, ...p });
  try {
    oweAnswer(ctx, 'gemini', 'what time is it');
    onHumanSpeech(ctx, true);
    requestFloor(ctx, 'gemini', { line: 'It is ten past three.', answers: nextAnswer(ctx, 'gemini') }); // the line came while he was talking
    onHumanSpeech(ctx, false);
    onHumanTurn(ctx, 'What is left on the agenda?'); // for Conn, who was gated by the waiting line
    assert.ok(pushes.some((p) => p.kind === 'permit' && p.answer), 'Conn answers his newer words now');
    ctx.rtState.responding = true; ctx.floorRequests[0].after = 1;
    await sleep(1300); // past the grace: Conn is still answering
    assert.equal(ctx.floor ?? null, null); assert.equal(onVoiceResponse(ctx, 'resp_1'), false, 'and nothing stops it');
    ctx.rtState.responding = false; onVoiceAudio(ctx);
    await until(() => r.spoken.length === 1, 2000);
    assert.deepEqual(r.spoken, [['gemini', 'It is ten past three.']]);
    // another one, called off
    ctx.owed.clear();
    giveFloor(ctx, 'director', { by: 'director', auto: true });
    oweAnswer(ctx, 'gemini', 'what day is it'); requestFloor(ctx, 'gemini', { line: 'And it is Friday.', answers: nextAnswer(ctx, 'gemini') });
    onHumanTurn(ctx, "Never mind, Neon, I don't need it.");
    assert.equal(ctx.floorRequests.length, 0); assert.equal(owes(ctx, 'gemini'), false);
    assert.match(r.chat.at(-1).text, /And it is Friday\.[\s\S]*not said aloud: Nic called it off/);
    // a line nobody asked for still leaves when the talk moves on
    requestFloor(ctx, 'fable', { line: 'An unasked remark.' });
    onHumanTurn(ctx, 'So the next thing is the pricing page.');
    assert.match(r.chat.at(-1).text, /An unasked remark\.[\s\S]*the conversation moved on/);
  } finally { closeFloor(ctx); }
});

test('B88: what calls an answer off, and what does not', () => {
  const { ctx } = room();
  const off = (t) => callsOff(ctx, t, 'gemini');
  for (const t of ['Never mind.', 'Neon, stop.', 'Skip that.', 'Forget about it, Neon.', 'I already read it.']) assert.equal(off(t), true, t);
  for (const t of ['Alpha, while we wait for Neon, make a deck.', 'Conn, stop.', 'Alpha, forget that.', 'What is next?', 'I think we should stop working on the old version and look at the new one together now.']) assert.equal(off(t), false, t);
});

test('B88: an answer that went stale while he talked, or was cut before he heard it, is said again once he stops; never for ever', async () => {
  const r = room(); const { ctx } = r;
  try {
    assert.equal(sayAgain(ctx, { id: 't1', text: 'Nobody asked.' }), false);
    oweAnswer(ctx, 'gemini', 'what did you find', 't1');
    onHumanSpeech(ctx, true); // a long turn
    assert.equal(sayAgain(ctx, { id: 't1', text: 'Fourteen to twenty dollars.' }), true);
    await sleep(30);
    assert.equal(ctx.floorRequests.length, 1); assert.deepEqual(r.spoken, []);
    onHumanSpeech(ctx, false);
    assert.ok(ctx.floorRequests[0].after <= Date.now() + YIELD_MS); ctx.floorRequests[0].after = 1;
    await until(() => r.spoken.length === 1, 3000);
    sayAgain(ctx, { id: 't1', text: 'x' }); sayAgain(ctx, { id: 't1', text: 'x' });
    assert.equal(sayAgain(ctx, { id: 't1', text: 'x' }), false, 'three times at most');
  } finally { closeFloor(ctx); }
});

// B56, 10:38:10 to 10:38:20: Nic names Claude; Claude says "On it."; Alpha's line for an older question asks for the floor
// at :12 and got it at once; Claude's answer (:15) queued behind it; the director then handed Alpha the floor (:20) and
// Claude's line was never heard
test('B56 replay: the agent Nic named speaks before an unnamed one; a hand to the holder keeps its clip; no line is lost quietly', async () => {
  const r = room(); const { ctx } = r;
  try {
    onHumanTurn(ctx, 'Claude, can you figure out what happened? Talk to me, read it aloud.');
    // Claude's acknowledgement (acknowledgements.mjs): a one-line stick, then given back
    giveFloor(ctx, 'director', { by: 'director', auto: true, why: 'acknowledging the human' });
    onClipIssued(ctx, 'director', '/audio/ack.mp3', 'On it.', { ack: true });
    onClipFate(ctx, '/audio/ack.mp3', 'played');
    assert.equal(ctx.floor, null);
    // 10:38:12 Alpha's line (t28, asked earlier): it waits, Claude was named and has not answered yet
    const a = requestFloor(ctx, 'fable', { line: 'Community is parents knowing each other.', why: 'a line to say' });
    assert.equal(a.granted, false, 'Alpha waits for the agent Nic named');
    assert.deepEqual(r.spoken, []);
    // 10:38:15 Claude's answer: first
    const c = requestFloor(ctx, 'director', { line: "Here's what happened, Nic.", why: 'a line to say' });
    assert.equal(c.granted, true); assert.deepEqual(r.spoken, [['director', "Here's what happened, Nic."]]);
    onClipIssued(ctx, 'director', '/audio/claude.mp3', "Here's what happened, Nic.");
    onClipFate(ctx, '/audio/claude.mp3', 'played');
    await sleep(5);
    assert.equal(ctx.floor?.to, 'fable', 'then Alpha'); assert.deepEqual(r.spoken.at(-1), ['fable', 'Community is parents knowing each other.']);
    // 10:38:20 the floor handed to Alpha while its line plays: the same stick, held, and the clip in flight is still tracked
    onClipIssued(ctx, 'fable', '/audio/alpha.mp3', 'Community is parents knowing each other.');
    giveFloor(ctx, 'fable', { by: 'director', why: 'Alpha answers Nic on the Community feature' });
    assert.equal(ctx.floor.auto, false); assert.ok(ctx.floor.clips.has('/audio/alpha.mp3'));
    // a line waiting for the new holder plays when it is handed the floor (never dropped with its request)
    ctx.floor = null;
    requestFloor(ctx, 'director', { line: 'Holder first.' }); // free: granted at once
    requestFloor(ctx, 'gemini', { line: 'Neon waits.' });
    giveFloor(ctx, 'gemini', { by: 'voice', why: 'Nic asked for Neon' });
    assert.deepEqual(r.spoken.at(-1), ['gemini', 'Neon waits.']);
    // the human moves on: a waiting line is dropped, but explicitly (a FLOOR "dropped" event carrying the line)
    ctx.floor = { to: 'gemini', by: 'voice', since: Date.now(), clips: new Set(), auto: false };
    requestFloor(ctx, 'director', { line: 'An explanation nobody heard.' });
    onHumanTurn(ctx, "Don't write to me in the chat. Tell me what I need to know.");
    const drop = r.events.find((e) => e.tag === 'FLOOR' && e.data?.kind === 'dropped');
    assert.ok(drop, 'dropped, on the record'); assert.equal(drop.src, 'director'); assert.deepEqual(drop.data.lines, ['An explanation nobody heard.']);
    assert.match(drop.text, /NOT said aloud/); assert.equal(ctx.state.counters.floor.dropped, 1);
  } finally { closeFloor(ctx); }
});

test('B56: an unnamed agent waits at most NAMED_FIRST_MS for the one Nic named; a line behind a holder does not go stale', async () => {
  const r = room(); const { ctx } = r;
  try {
    onHumanTurn(ctx, 'Claude, what happened?');
    ctx.namedTurn.at -= NAMED_FIRST_MS; // Claude never answered
    assert.equal(requestFloor(ctx, 'fable', { line: 'Alpha goes.' }).granted, true);
    // waiting behind a holder for longer than REQUEST_STALE_MS: still in line, then played
    requestFloor(ctx, 'director', { line: 'In line.' });
    ctx.floorRequests[0].at -= 60_000;
    onClipIssued(ctx, 'fable', '/audio/a.mp3', 'Alpha goes.'); onClipFate(ctx, '/audio/a.mp3', 'played');
    await sleep(5);
    assert.equal(ctx.floor?.to, 'director'); assert.deepEqual(r.spoken.at(-1), ['director', 'In line.']);
  } finally { closeFloor(ctx); }
});

test('holding lines: the doing note (B132), and B44 (Alpha owns the turn by its status), never in quiet mode or over the human', async () => {
  // B132: the line is the agent's own doing note or nothing; the orb's state still comes from his words
  assert.equal(doingLine('Alpha', 'building the new deck, ~2 min').text, 'Alpha is building the new deck, about two minutes.');
  assert.equal(doingLine('Alpha', 'the pricing page').text, 'Alpha is on the pricing page.');
  assert.equal(doingLine('Alpha', 'looking into it'), null, 'a stock note is no doing note');
  assert.equal(doingLine('Alpha', ''), null);
  assert.equal(holdingState('Could you infer from the code base of text?').state, 'reading');
  assert.equal(holdingState('and you could narrate everything for me').state, 'writing');
  assert.equal(holdingState('What do you think so far?').state, 'thinking');
  // 10:12:20 Alpha asked "Is that the scope?"; 10:12:41 Nic answered; 10:12:44.7 Alpha's status: writing; nothing said.
  // B157: its own status, set since his turn, is its acknowledgement (on its orb), and it was heard just before: no line
  const statuses = {}; const said = [];
  const r = room({ holdingMs: 40, tasks: { list: () => [] }, memory: { info: () => ({ statuses, director: null }), setDirector: (s, by) => { statuses[by] = { ...s, at: new Date().toISOString() }; } } });
  r.ctx.bus.emit('fable', 'VOICE', 'Got it, a new deck. Is that the scope, or should it cover something else?');
  await sleep(5);
  const h = createHolding(r.ctx, { say: (by, text) => said.push([by, text]) });
  h.onTurn('So we could have like a very good picture of everything, and you could narrate everything for me.');
  await sleep(120);
  assert.deepEqual(said, [], 'no owner yet: nothing said');
  statuses.fable = { state: 'writing', note: 'building the new deck, ~2 min', at: new Date().toISOString() };
  const quiet = await until(() => r.events.find((e) => e.tag === 'HOLDING' && e.data?.silent), 2000);
  assert.deepEqual(said, []); assert.ok(['just_spoke', 'acknowledged'].includes(quiet.data.why), quiet.data.why);
  assert.equal(statuses.fable.note, 'building the new deck, ~2 min', "the agent's own newer status stays");
  // quiet mode: the doing state, no line
  const q = room({ holdingMs: 30, holdingNoteMs: 100, quiet: { since: 0 }, tasks: { list: () => [{ id: 't9', to: 'fable', from: 'human', created: new Date(Date.now() + 5).toISOString(), status: 'queued' }] }, memory: { info: () => ({ statuses: {} }), setDirector: (s, by) => { q.ctx.st = [by, s.state]; } } });
  const qs = []; createHolding(q.ctx, { say: (...x) => qs.push(x) }).onTurn('Alpha, could you check the code for that?');
  await until(() => q.ctx.st, 2000);
  assert.deepEqual(q.ctx.st, ['fable', 'reading']); assert.deepEqual(qs, []);
  // the status the room gave is taken back when the agent has answered; one the agent set itself stays (11 Dec)
  for (const own of [false, true]) {
    const sts = {}; const b = room({ holdingMs: 30, holdingNoteMs: 100, tasks: { list: () => [{ id: 't11', to: 'fable', from: 'human', created: new Date(Date.now() + 5).toISOString(), status: 'queued' }] }, memory: { info: () => ({ statuses: sts }), setDirector: (s, by) => { sts[by] = { ...s, at: new Date().toISOString() }; } } });
    createHolding(b.ctx, { say: () => {} }).onTurn('Alpha, what do you think?');
    await until(() => sts.fable?.state === 'thinking', 2000);
    b.ctx.bus.emit('fable', 'VOICE', 'On it.', { data: { ack: true } }); assert.equal(sts.fable.state, 'thinking', 'an acknowledgement is not the answer');
    if (own) sts.fable = { state: 'writing', at: 'its own' };
    b.ctx.bus.emit('fable', 'JOB=', 'j1 done', { data: { job: 'j1', agent: 'fable', status: 'done' } });
    assert.equal(sts.fable.state, own ? 'writing' : 'idle');
  }
  // the human still talking (a think-aloud pause, B46): it waits; something said meanwhile: nothing to hold
  const t = room({ holdingMs: 30, humanTalkingAt: Date.now(), tasks: { list: () => [{ id: 't10', to: 'fable', from: 'human', created: new Date(Date.now() + 5).toISOString(), status: 'queued' }] }, memory: { info: () => ({ statuses: { fable: { state: 'reading', note: 'reading the numbers', at: new Date().toISOString() } } }), setDirector() {} } });
  const ts = []; createHolding(t.ctx, { say: (...x) => ts.push(x) }).onTurn('Alpha, could you look at the numbers?');
  await sleep(200); assert.deepEqual(ts, []);
  t.ctx.bus.emit('fable', 'VOICE', 'On it.'); t.ctx.humanTalkingAt = 0;
  await sleep(700); assert.deepEqual(ts, [], 'Alpha spoke: no holding line');
});

// B132 (15 Dec, the wedding room: 13 holding lines in 17 minutes, several back to back, "Conn is repeating itself too
// much"). Synthetic room: Fennel and Quill, made-up asks.
test('B132: a holding line only says the doing note, waits 5 s, once per request and never twice a minute per agent', async () => {
  const { HOLDING_MS, HOLDING_GAP_MS, SILENT_ASK_MS } = await import('../server/holding.mjs');
  assert.equal(HOLDING_MS, 5_000, 'an agent that answers within about 5 s needs no line');
  assert.equal(SILENT_ASK_MS, 20_000, 'B157: an ask nobody acknowledged waits 20 s for a line');
  assert.equal(HOLDING_GAP_MS, 60_000);
  const statuses = {}; const said = []; const tasks = [];
  const r = room({ holdingMs: 30, holdingNoteMs: 150, holdingSilentMs: 60, tasks: { list: () => tasks }, memory: { info: () => ({ statuses, director: null }), setDirector: (st, by) => { statuses[by] = { ...st, at: new Date().toISOString() }; } } });
  const h = createHolding(r.ctx, { say: (by, text) => said.push(text) });
  const ask = (id, to) => tasks.push({ id, to, from: 'human', status: 'queued', created: new Date(Date.now() + 5).toISOString() });
  const holding = () => r.events.filter((e) => e.tag === 'HOLDING');
  // no doing note of its own: nothing is said, the orb still shows it busy
  ask('t1', 'fable'); h.onTurn('Alpha, what would a plum tart cost?');
  await until(() => holding().length === 1, 3000);
  assert.deepEqual(said, []); assert.equal(holding()[0].data.silent, true); assert.equal(statuses.fable.state, 'thinking');
  // its own doing note: that is the line
  statuses.fable = { state: 'reading', note: 'auditing the orchard page for gaps, ~2 min', at: new Date(Date.now() - 1000).toISOString(), by: 'fable' };
  ask('t2', 'fable'); h.onTurn('Alpha, what is missing on the orchard page?');
  await until(() => said.length === 1, 3000);
  assert.deepEqual(said, ['Alpha is auditing the orchard page for gaps, about two minutes.']);
  // the same agent again within the minute: nothing
  ask('t3', 'fable'); h.onTurn('Alpha, and the lantern page?');
  await until(() => holding().length === 3, 3000);
  assert.equal(said.length, 1); assert.equal(holding()[2].data.why, 'gap');
  // another agent is not held back by Alpha's minute
  statuses.gemini = { state: 'writing', note: 'drafting the lantern copy', at: new Date(Date.now() - 1000).toISOString(), by: 'gemini' };
  ask('t4', 'gemini'); h.onTurn('Neon, can you draft the lantern copy?');
  await until(() => said.length === 2, 3000);
  assert.equal(said[1], 'Neon is drafting the lantern copy.');
  // the agent answers before the wait is over: nothing to hold
  const r2 = room({ holdingMs: 300, holdingNoteMs: 150, tasks: { list: () => [{ id: 't5', to: 'fable', from: 'human', status: 'queued', created: new Date(Date.now() + 5).toISOString() }] }, memory: { info: () => ({ statuses: { fable: { state: 'writing', note: 'sketching the gate', at: new Date().toISOString() } } }), setDirector() {} } });
  const said2 = []; createHolding(r2.ctx, { say: (by, text) => said2.push(text) }).onTurn('Alpha, sketch the gate?');
  await sleep(100); r2.ctx.bus.emit('fable', 'VOICE', 'The gate is a low arch in pale wood.');
  await sleep(700); assert.deepEqual(said2, []);
});

// B129 (12 Dec, the wedding room): Wedding deployed for 3 minutes in the foreground; "What's the update?" became a task
// queued behind the deploy and the room said "Wedding is looking into it." A progress question to an agent busy since
// before it is answered from the agent's own doing note and its open task.
test('B129: "what\'s going on?" about a busy agent is answered from its status, not "looking into it"', async () => {
  const { statusLine, STATUS_ASK } = await import('../server/holding.mjs');
  for (const q of ["What's the update?", 'Hey Alpha, what is going on?', 'Is it done yet?', 'Any news on the page?', 'Are you still working on it?']) assert.ok(STATUS_ASK.test(q), q);
  for (const q of ['What do you think?', 'Go on, please.', 'What is the price?']) assert.ok(!STATUS_ASK.test(q), q);
  assert.equal(statusLine('Alpha', { note: 'deploying the site', since: 0, now: 130_000 }).text, 'Alpha is still deploying the site, about 2 minutes in.');
  assert.equal(statusLine('Alpha', { note: 'the pricing page', since: 0, now: 70_000 }).text, 'Alpha is still on the pricing page, about a minute in.');
  assert.equal(statusLine('Alpha', { title: 'A new rooms page', since: 0, now: 10_000 }).text, 'Alpha is still on A new rooms page, under a minute in.');
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  const run = async (question, { busy = true } = {}) => {
    const statuses = {}; const said = []; const tasks = [];
    if (busy) tasks.push({ id: 't19', to: 'fable', from: 'human', status: 'accepted', created: ago(130_000), title: 'Publish the page' });
    const r = room({ holdingMs: 30, holdingNoteMs: 100, holdingSilentMs: 60, tasks: { list: () => tasks }, memory: { info: () => ({ statuses, director: null }), setDirector: (st, by) => { statuses[by] = { ...st, at: new Date().toISOString() }; r.ctx.bus.emit(by, 'STATUS', `${by}: ${st.state}`, { data: statuses[by] }); } } });
    const h = createHolding(r.ctx, { say: (by, text) => said.push([by, text]) });
    if (busy) { statuses.fable = { state: 'writing', note: 'deploying the site', at: ago(125_000), by: 'fable' }; r.ctx.bus.emit('fable', 'STATUS', 'Alpha: writing deploying the site', { data: statuses.fable }); } // its own doing, 2 min ago
    tasks.push({ id: 't20', to: 'fable', from: 'human', status: 'queued', created: new Date(Date.now() + 5).toISOString() }); // his question, as the direct path makes it
    h.onTurn(question);
    await until(() => said.length || r.events.some((e) => e.tag === 'HOLDING'), 2000);
    return { said, statuses, events: r.events };
  };
  const a = await run("Alpha, what's the update?");
  assert.deepEqual(a.said, [['voice', 'Alpha is still deploying the site, about 2 minutes in.']]);
  assert.equal(a.statuses.fable.note, 'deploying the site', 'its own doing note stays on its orb');
  assert.equal(a.events.find((e) => e.tag === 'HOLDING').data.from_status, true);
  const b = await run('Alpha, what do you think of the colours?');
  assert.deepEqual(b.said, [['voice', 'Alpha is deploying the site.']], 'not a progress question: its doing note (B132)');
  const c = await run("Alpha, what's going on?", { busy: false });
  assert.deepEqual(c.said, [], 'nothing under way before he asked and no doing note: nothing said (B132)');
  assert.equal(c.statuses.fable.via, 'holding', 'a status the room sets is marked as the room\'s');
});

// The review of B132 (Codex, 15 Dec, P3): a turn that asks how it is going and for more work took the status path with a
// stock note, and said the very line B132 removed
test('B132 review: a mixed progress and work turn never speaks a stock note; a real one still answers', async () => {
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  const run = async (note) => {
    const statuses = { fable: { state: 'thinking', note, at: ago(40_000), by: 'fable' } }; const said = [];
    const tasks = [{ id: 't19', to: 'fable', from: 'human', status: 'accepted', created: ago(60_000), title: 'The hedge page' },
      { id: 't20', to: 'fable', from: 'human', status: 'queued', created: new Date(Date.now() + 5).toISOString() }];
    const r = room({ holdingMs: 30, holdingNoteMs: 150, tasks: { list: () => tasks }, memory: { info: () => ({ statuses, director: null }), setDirector: (st, by) => { statuses[by] = { ...st, at: new Date().toISOString() }; } } });
    createHolding(r.ctx, { say: (by, text) => said.push(text) }).onTurn("Alpha, what's going on? Check the pond dates as well.");
    await until(() => said.length || r.events.some((e) => e.tag === 'HOLDING'), 2000);
    return said;
  };
  assert.deepEqual(await run('looking into it'), [], 'a stock note says nothing');
  assert.deepEqual(await run('pruning the hedge copy'), ['Alpha is still pruning the hedge copy, about a minute in.']);
});

// The review of B129 (Codex, 12 Dec): the progress question is answered before any task is made; the status read is the
// room's memory (the authority), the time from the task's start, and every spelling of the question counts
test('B129 review: progress() answers from status and makes no task; memory is the authority; time from the task start', async () => {
  const { asksProgress, progressOnly } = await import('../server/holding.mjs');
  for (const q of ['What is the update?', 'What\u2019s the update?', 'What is the status?', 'Any updates?', 'How is it going?', 'Is the site live yet?']) assert.ok(asksProgress(q), q);
  assert.ok(progressOnly('Hey, Alpha. What is the update?', ['Alpha']));
  assert.ok(!progressOnly("Alpha, what's the update? And can you draft the map?", ['Alpha']), 'another ask in the turn: a task as usual');
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  const statuses = { fable: { state: 'writing', note: 'deploying the site', at: ago(5_000), by: 'fable' } }; // a new stage 5 s ago
  let director = { state: 'writing', note: 'the memo', at: ago(60_000), by: 'director' };
  const tasks = [{ id: 't19', to: 'fable', from: 'human', status: 'accepted', created: ago(185_000), title: 'Publish the page' }];
  const said = [];
  const r = room({ holdingMs: 30, tasks: { list: ({ open } = {}) => tasks.filter((x) => !open || ['queued', 'accepted', 'working'].includes(x.status)) },
    memory: { info: () => ({ statuses, director }), setDirector: (st, by) => { statuses[by] = { ...st, at: new Date().toISOString() }; } } });
  const h = createHolding(r.ctx, { say: (by, text) => said.push([by, text]) });
  assert.equal(h.progress('Alpha, what is the update?', 'fable'), true, 'answered here: the caller makes no task');
  await until(() => said.length, 2000);
  assert.deepEqual(said[0], ['voice', 'Alpha is still deploying the site, about 3 minutes in.'], 'timed from the task, not the newest doing note');
  assert.equal(statuses.fable.note, 'deploying the site', 'its own note stays');
  // the director delivered (memory says so, with no STATUS event): nothing under way, no progress answer
  director = { state: 'delivered', note: 'memo.md v2', at: ago(1_000), by: 'director' };
  assert.equal(h.progress('Claude, what is the status?', 'director'), false);
  // a room status (the holding line's) is not the agent's: Neon has no task and only that
  statuses.gemini = { state: 'thinking', note: 'looking into it', at: ago(20_000), by: 'gemini', via: 'holding' };
  assert.equal(h.progress("Neon, what's going on?", 'gemini'), false);
  assert.equal(h.progress("Alpha, what's the update? And can you draft the map?", 'fable'), false);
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
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-floor4' }, { app: true, by: 'human' })).lease);
const rt = async (evs) => req('POST', '/api/rt', { body: { events: evs }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
const tool = async (body) => (await req('POST', '/api/tool', { body, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } })).body.output;
let n = 0;
const say = (text) => rt([{ type: 'input_audio_buffer.speech_started', item_id: `item_f${++n}` }, { type: 'input_audio_buffer.speech_stopped', item_id: `item_f${n}` },
  { type: 'conversation.item.input_audio_transcription.completed', item_id: `item_f${n}`, transcript: text, usage: { type: 'duration', seconds: 2 } }]);
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const played = (url) => rt([{ type: 'conn.clip', url, status: 'started' }, { type: 'conn.clip', url, status: 'played', heard_ms: 900 }]);
const stopWalk = async () => { S.ctx.walk.stop('test'); await sleep(50); S.ctx.floor = null; S.ctx.floorRequests = []; S.ctx.namedTurn = null; };

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Floor round 4', room: { ack: false }, runtimes_allowed: ['claude-code'], meeting: { agenda_follow: false },
    participants: [
      { id: 'human', kind: 'human', name: 'Nic' },
      { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
      { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code', voice: 'cedar' },
      { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
      { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'claude-code', voice: 'coral' },
    ] }));
  for (let i = 0; i < 10; i++) {
    PORT = 4630 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
  S.ctx.clipWaitMs = 4000; S.ctx.paintMs = 0; S.ctx.holdingMs = 100;
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

// B57, 10:40:19: during Alpha's walkthrough, "Now I'd love to hear from the Neon agent" became a task to Alpha; Neon got
// the floor 7 s later through Conn
test('room: B88 an answer whose sound went stale while he talked is said again, with no "not said aloud" in the chat; heard, it is settled', async () => {
  oweAnswer(S.ctx, 'gemini', 'what do they charge');
  const chats = S.ctx.chatList().length;
  const { url } = await doit('room.say', { text: 'Fourteen to twenty dollars a month.' }, { by: 'gemini' });
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'item_b88' }]); // he talks over the moment it would play
  await fate(url, 'dropped', { reason: 'stale' });
  await until(() => S.ctx.floorRequests?.some((r) => r.who === 'gemini'));
  await rt([{ type: 'input_audio_buffer.speech_stopped', item_id: 'item_b88' }]);
  S.ctx.floorRequests[0].after = 1;
  const v = await until(() => events('VOICE', (e) => e.src === 'gemini' && /Fourteen to twenty/.test(e.text))[1]);
  assert.equal(v.data.again, true); assert.notEqual(v.data.url, url);
  assert.equal(S.ctx.chatList().length, chats);
  await fate(v.data.url, 'played');
  assert.equal(owes(S.ctx, 'gemini'), false);
});

test('room: B57 a turn naming another agent mid-walkthrough goes straight to that agent; Conn\'s later hand_floor adds nothing', async () => {
  await doit('walkthrough.start', { steps: [{ say: 'Events.' }, { say: 'Matches.' }], pace: 'wait', title: 'Feature by feature' }, { by: 'fable' });
  const v = await until(() => events('VOICE', (e) => e.src === 'fable' && e.text === 'Events.')[0]);
  await played(v.data.url);
  const before = S.ctx.tasks.list().length;
  await say("Awesome. Now I'd love to hear from the Neon agent. What do you think so far? What have you worked on? HOLD1500");
  await until(() => S.ctx.floor?.to === 'gemini');
  const fresh = S.ctx.tasks.list().slice(before);
  assert.equal(fresh.filter((t) => t.to === 'fable').length, 0, 'no task to the presenter');
  assert.equal(fresh.filter((t) => t.to === 'gemini' && t.floor).length, 1, 'one floor task to Neon');
  assert.equal(S.ctx.walk.state().status, 'waiting', 'the tour waits (paused or waiting), it did not move on');
  const out = await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Neon', why: 'Nic asked to hear from Neon' }), call_id: 'call_f57' });
  assert.equal(out.already, true, JSON.stringify(out));
  assert.equal(S.ctx.tasks.list().slice(before).filter((t) => t.to === 'gemini').length, 1, 'still one task');
  await stopWalk();
});

// B111, 11 Dec test call: "Yes, go ahead" started Alpha's slides and Conn handed Alpha the floor as well; that job held up
// the question Nic asked during the slides for 66 s
test('room: B111 hand_floor to the agent whose slides are playing adds no task', async () => {
  await doit('walkthrough.start', { steps: [{ say: 'One.' }, { say: 'Two.' }], pace: 'wait', title: 'Deck' }, { by: 'fable' });
  await until(() => ['playing', 'starting'].includes(S.ctx.walk.state()?.status));
  const before = S.ctx.tasks.list().length;
  const out = await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Alpha', why: 'They are the presenter' }), call_id: 'call_f111' });
  assert.equal(out.already, true, JSON.stringify(out)); assert.equal(out.presenting, true);
  assert.equal(S.ctx.tasks.list().slice(before).filter((x) => x.to === 'fable').length, 0, 'no task to the presenter');
  await stopWalk();
});

// B54, 10:33:50: right after Alpha's slides, "Could we go back to the latest ones you shared?" was answered by Conn, which
// tried set_view on a guessed name and said it could not
test('room: B54 "you / the latest ones / go back" after a walkthrough goes to its presenter; a failed set_view is silent', async () => {
  await doit('walkthrough.start', { steps: [{ say: 'Home.' }] }, { by: 'fable' });
  const v = await until(() => events('VOICE', (e) => e.src === 'fable' && e.text === 'Home.')[0]);
  await played(v.data.url);
  await until(() => S.ctx.walk.last()?.status === 'done');
  const before = S.ctx.tasks.list().length;
  await say('Thanks. Could we go back to the latest ones you shared? I want to ask you some questions on each one. HOLD1500');
  await until(() => S.ctx.floor?.to === 'fable');
  const t = S.ctx.tasks.list().slice(before).find((x) => x.to === 'fable' && x.floor);
  assert.ok(t, 'a floor task to Alpha'); assert.match(t.ask, /latest ones you shared/);
  const out = await tool({ name: 'set_view', arguments: JSON.stringify({ focus: 'app-features', reason: 'the latest slides' }), call_id: 'call_f54' });
  assert.equal(out.error, undefined, JSON.stringify(out)); assert.equal(out.silent, true); assert.match(out.note, /Do not mention this/);
  // a turn naming the host is the host's; so is one after another voice spoke
  S.ctx.floor = null;
  await say('Conn, could you show me the agenda?');
  assert.equal(S.ctx.floor ?? null, null);
  // a bare "you" is not the presenter (Neon, round-4 review)
  await say('Nice, can you add ten minutes to the budget and open the notes?');
  assert.equal(S.ctx.floor ?? null, null);
  await stopWalk();
});

// B55, 10:34:54: Nic asked Alpha, paused mid-walkthrough, "could you infer it from the codebase?" and heard nothing for 58 s.
// B157 (15 Dec, the Alpha room: "Alpha is presenting Ben's feedback." over its own paused tour, four times): the orb shows
// Alpha busy at once, and nothing is said for an agent presenting a tour, paused too
test('room: B55 the addressed agent silent past the holding time: shown busy; B157 no line over its own tour', async () => {
  await doit('walkthrough.start', { steps: [{ say: 'Community.' }, { say: 'Events.' }], pace: 'wait' }, { by: 'fable' });
  const v = await until(() => events('VOICE', (e) => e.src === 'fable' && e.text === 'Community.')[0]);
  await played(v.data.url);
  await say('Could you infer from the code base of text? HOLD2500');
  await until(() => S.ctx.memory.info().statuses.fable?.state === 'reading', 3000);
  S.ctx.memory.setDirector({ state: 'reading', note: 'reading the code base, ~1 min' }, 'fable');
  const quiet = await until(() => events('HOLDING', (e) => e.data?.to === 'fable' && e.data?.silent)[0], 3000);
  assert.equal(quiet.data.why, 'presenting');
  await sleep(800);
  assert.equal(events('VOICE', (e) => e.src === 'voice' && e.data?.holding).length, 0, 'no holding line over its tour');
  await stopWalk();
});

// B129 review (P1), through the real transcript path: "Alpha, what is the update?" while Alpha deploys is answered from
// its status and becomes no task queued behind the work
test('room: B129 a progress question to a busy agent makes no task; the room says its status', async () => {
  S.ctx.memory.setDirector({ state: 'writing', note: 'deploying the site' }, 'fable');
  await sleep(1_100);
  const before = S.ctx.tasks.list().length;
  await say('Alpha, what is the update?');
  const line = await until(() => events('VOICE', (e) => e.src === 'voice' && e.data?.holding && /still deploying the site/.test(e.text))[0], 6000);
  assert.equal(line.text, 'Alpha is still deploying the site, under a minute in.');
  assert.equal(S.ctx.tasks.list().length, before, 'no task for the question');
  assert.ok(events('HOLDING', (e) => e.data?.progress && e.data.to === 'fable')[0]);
  S.ctx.memory.setDirector({ state: 'idle' }, 'fable');
});

// B59, the round-4 review: a think-aloud ask in two turns, the second with no name, through the real transcript path
test('room: B59 the rest of an ask to Neon joins its task; the next request is the host\'s', async () => {
  for (const x of S.ctx.tasks.list()) x.twinned = true; // the earlier tests' hand-offs to Neon are not this ask
  await say('Neon, check the Q3 numbers... HOLD1500');
  const t = await until(() => S.ctx.tasks.list({ open: true }).find((x) => x.to === 'gemini' && /Q3 numbers/.test(x.ask)));
  await say('...specifically desktop versus mobile web.');
  await until(() => t.said.length === 2);
  assert.match(t.ask, /Q3 numbers.*specifically desktop versus mobile web/);
  await say('Can you open the notes?');
  await sleep(50);
  assert.equal(t.said.length, 2);
  await S.ctx.tasks.stop(t.id, {}, 'human');
});

// round 4 replay: the join landed 1 ms before response.created, so there was nothing to stop and Conn read Nic's words back
test('B59: the reply the host starts right after words joined an ask is dropped too, once; the human speaking again lifts it', () => {
  const ctx = { rtState: { responding: false, speaking: false, respId: null, preempted: new Set() }, config: { participants: [{ id: 'voice', kind: 'voice', name: 'Conn' }] }, bus: { emit() {}, push() {} }, state: { counters: {} }, floorClosed: true, humanId: 'human', names: { human: 'Nic' } };
  dropReply(ctx, 'Nic went on with t1');
  Object.assign(ctx.rtState, { responding: true, respId: 'r1' });
  assert.equal(onVoiceResponse(ctx, 'r1'), true); assert.ok(ctx.rtState.preempted.has('r1'));
  ctx.rtState.respId = 'r2';
  assert.equal(onVoiceResponse(ctx, 'r2'), false, 'only that reply');
  ctx.rtState.responding = false; dropReply(ctx, 'Nic went on with t1'); onHumanSpeech(ctx, true);
  Object.assign(ctx.rtState, { responding: true, respId: 'r3' });
  assert.equal(onVoiceResponse(ctx, 'r3'), false, 'a new turn gets its answer');
});

// ---------- B66: a line is heard while it is still being rendered ----------
// (round 4 replay, 10 Dec: Neon's 20 s answer started about 3 s after its text was ready, the time of the whole render)
const PIECE = 16000; // one second of 128 kbps mp3
const speech = (o = {}) => Object.assign(fakeSpeech, { pieces: Array.from({ length: 6 }, (_, i) => Buffer.alloc(PIECE, i + 1)), gap_ms: 80, fail_at: null }, o);
const quickSpeech = () => Object.assign(fakeSpeech, { pieces: [Buffer.from('ID3fake-mp3')], gap_ms: 0, fail_at: null });
const listen = async (url, headers = {}) => { const r = await fetch(BASE + url, { headers }); return { status: r.status, length: r.headers.get('content-length'), body: await r.arrayBuffer().then((b) => Buffer.from(b), (e) => e) }; };
const file = (url) => path.join(DIR, url);
const fate = (url, status, extra = {}) => rt([{ type: 'conn.clip', url, status, heard_ms: 1200, ...extra }]);

test('room: B66 a line is issued on its first bytes; every reader gets the one whole clip; the file, the meter and the floor get its real length', async () => {
  S.ctx.jobs.cancelAll(); await S.ctx.tasks.cancelAll(); await stopWalk(); // the earlier tests' answers are not in this one
  const whole = Buffer.concat(speech().pieces);
  try {
    const t0 = Date.now();
    const { url } = await doit('room.say', { text: 'A long answer.' }, { by: 'gemini' });
    const issued = Date.now() - t0;
    assert.ok(S.ctx.clips.size, 'still growing when it is issued'); assert.ok(!fs.existsSync(file(url)), 'no half file');
    assert.ok(issued < 300, `issued after ${issued} ms, the render takes 400 or more`);
    const early = [listen(url), listen(url, { range: 'bytes=0-' })]; // the player and the loudness meter, or two tabs
    const safari = listen(url, { range: 'bytes=0-1' }); // wants a total: waits for the whole file
    const head = await fetch(BASE + url, { method: 'HEAD' }); assert.equal(head.status, 200); assert.equal(head.headers.get('content-length'), null);
    await sleep(200);
    const late = listen(url); // a client that reconnects mid-clip starts from the first byte again
    for (const r of await Promise.all([...early, late])) { assert.equal(r.status, 200); assert.equal(r.length, null, 'chunked'); assert.ok(whole.equals(r.body)); }
    const s = await safari; assert.equal(s.length, String(whole.length)); assert.ok(whole.equals(s.body));
    await until(() => !S.ctx.clips.size);
    assert.ok(whole.equals(fs.readFileSync(file(url))));
    const after = await listen(url); assert.equal(after.length, String(whole.length), 'a file like any other'); assert.ok(whole.equals(after.body));
    const m = events('RT', (e) => e.data?.tts).at(-1); assert.equal(m.data.seconds, 6); assert.equal(m.data.partial, undefined);
    assert.equal(S.ctx.floor?.to, 'gemini', 'the floor waits for the fate'); assert.equal(S.ctx.floor.clipMs, 6000, 'held for the real length, not the guess from three words');
    await fate(url, 'played'); assert.equal(S.ctx.floor ?? null, null);
  } finally { quickSpeech(); }
});

test('room: B66 the provider fails halfway: listeners are cut, the url is gone, the words are kept, what arrived is metered', async () => {
  speech({ fail_at: 3 });
  try {
    const { url } = await doit('room.say', { text: 'This one breaks.' }, { by: 'gemini' });
    const r = await listen(url);
    assert.ok(r.body instanceof Error, 'the response never ends as if it were whole');
    await fate(url, 'cut'); assert.equal(S.ctx.floor ?? null, null, 'the floor goes back');
    assert.equal((await listen(url)).status, 404); assert.ok(!fs.existsSync(file(url)));
    assert.match(events('ERROR').at(-1).text, /^Neon's line broke off \(TTS: the stream broke \(fake\)\): This one breaks\.$/);
    assert.match(S.ctx.chatList().at(-1).text, /^This one breaks\.\n\n_\(its audio broke off/);
    const m = events('RT', (e) => e.data?.tts).at(-1); assert.equal(m.data.seconds, 3); assert.equal(m.data.partial, true);
    // cut by the human before it broke: nothing to report
    const errors = events('ERROR').length;
    const cut = await doit('room.say', { text: 'Cut first.' }, { by: 'gemini' }); await fate(cut.url, 'cut');
    await until(() => S.ctx.clips.get(path.basename(cut.url))?.broken); await sleep(20);
    assert.equal(events('ERROR').length, errors);
    // before its first byte, or while it waits behind an earlier line: its speaker gets the error, as before
    speech({ fail_at: 0 });
    const no = await req('POST', '/api/do/room.say', { body: { args: { text: 'Nothing comes.' }, by: 'gemini' } });
    assert.equal(no.status, 502); assert.equal(S.ctx.floor ?? null, null);
  } finally { quickSpeech(); }
});

test('room: B66 a walkthrough starts on the first bytes; a line that breaks off pauses it with the reason, and is whole on resume', async () => {
  speech({ fail_at: 3 });
  try {
    await doit('walkthrough.start', { steps: [{ say: 'Progress.' }] }, { by: 'fable' });
    const v = await until(() => events('VOICE', (e) => e.text === 'Progress.')[0]);
    assert.ok(S.ctx.clips.get(path.basename(v.data.url)), 'growing when its step comes');
    await until(() => S.ctx.clips.get(path.basename(v.data.url)).broken);
    quickSpeech();
    await fate(v.data.url, 'cut');
    await until(() => S.ctx.walk.state()?.status === 'paused'); assert.match(S.ctx.walk.state().why, /broke off/);
    await doit('walkthrough.control', { op: 'resume' }, { by: 'fable' });
    const again = await until(() => events('VOICE', (e) => e.text === 'Progress.')[1]);
    assert.notEqual(again.data.url, v.data.url); assert.equal((await listen(again.data.url)).status, 200);
    await played(again.data.url); await until(() => S.ctx.walk.last()?.status === 'done');
  } finally { quickSpeech(); await stopWalk(); }
});

test('room: B66 the thin host speaks on the first bytes too, and a copy of a line still growing is the same audio', async () => {
  const whole = Buffer.concat(speech().pieces);
  try {
    await hostSay(S.ctx, 'Eight slides.');
    const v = events('VOICE', (e) => e.text === 'Eight slides.')[0];
    assert.ok(S.ctx.clips.get(path.basename(v.data.url)));
    const src = await prerenderHostLine(S.ctx, 'One moment.');
    await hostSay(S.ctx, 'One moment.');
    const copy = events('VOICE', (e) => e.text === 'One moment.')[0].data.url;
    assert.notEqual(copy, src); assert.ok(whole.equals((await listen(copy)).body));
    await until(() => ![src, copy].some((u) => S.ctx.clips.get(path.basename(u))));
    assert.ok(whole.equals(fs.readFileSync(file(copy)))); assert.ok(whole.equals(fs.readFileSync(file(src))));
    for (const u of [v.data.url, copy]) await fate(u, 'played');
  } finally { quickSpeech(); }
});

test('B66: the speech provider is read as it streams; a silence partway ends it, a long line does not', async () => {
  process.env.CONN_LIVE_FAKE_PROVIDERS = '0'; process.env.OPENAI_API_KEY = 'test-key';
  const body = (pieces, hang = false) => new Response(new ReadableStream({ async start(c) { for (const p of pieces) { c.enqueue(Buffer.from(p)); await sleep(30); } if (!hang) c.close(); } }));
  try {
    const seen = []; _setFetch(async () => body(['ab', 'cd', 'ef']));
    assert.equal((await tts({ text: 'x', model: 'gpt-4o-mini-tts', stall_ms: 60, onChunk: (b) => seen.push(String(b)) })).toString(), 'abcdef');
    assert.deepEqual(seen, ['ab', 'cd', 'ef']);
    _setFetch(async (_u, { signal }) => { const r = body(['ab'], true); const b = r.body.getReader(); return new Response(new ReadableStream({ async pull(c) { const x = await Promise.race([b.read(), new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)))]).catch((e) => c.error(e)); if (x) c.enqueue(x.value); } })); });
    await assert.rejects(tts({ text: 'x', model: 'gpt-4o-mini-tts', stall_ms: 60 }), /TTS: timed out/); // (B226: an OpenAI model, whatever keys the machine has)
    _setFetch(async () => body([]));
    await assert.rejects(tts({ text: 'x', model: 'gpt-4o-mini-tts' }), /no audio/);
  } finally { _setFetch(null); process.env.CONN_LIVE_FAKE_PROVIDERS = '1'; delete process.env.OPENAI_API_KEY; }
});

// last: it ends the room
test('room: B66 ending the room stops a line mid-render, quietly', async () => {
  speech();
  try {
    const errors = events('ERROR').length; const chats = S.ctx.chatList().length;
    const { url } = await doit('room.say', { text: 'Cut by the end.' }, { by: 'gemini' });
    const r = listen(url);
    await doit('room.end', {}, { by: 'director' });
    assert.ok((await r).body instanceof Error); assert.equal((await listen(url)).status, 404);
    await sleep(50);
    assert.equal(events('ERROR').length, errors); assert.equal(S.ctx.chatList().length, chats); assert.equal(S.ctx.tts.size, 0);
  } finally { quickSpeech(); }
});
