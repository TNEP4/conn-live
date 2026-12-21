// B124 to B126, the server's half (the app's is test/wedding-room.test.mjs): "stop" stops all speech and is nobody's
// task; a request to a named agent becomes its task; a paused tour gives way. A stub room for the pure parts, then a real
// server on a port in 4750-4759 with fake providers (no paid call), replaying the wedding room's event order (12 Dec,
// test/fixtures/b124-replay.json, its words made up).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-wedding-room-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const F = await import('../server/floor.mjs');
const { requestOf } = await import('../server/tasks.mjs');
const { createHolding } = await import('../server/holding.mjs');
const REPLAY = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/b124-replay.json'), 'utf8'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(20); } }

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Sam' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'cedar' },
  { id: 'mango', kind: 'agent', mode: 'job', name: 'Mango', runtime: 'codex', voice: 'ash' },
  { id: 'orchard', kind: 'agent', mode: 'job', name: 'Orchard', runtime: 'claude-code', voice: 'coral' },
];

// ---------- the pure parts ----------
test('B125: a sentence that asks one named agent for work is its request; talking about an agent is not', () => {
  const ctx = { directorId: 'director', config: { participants: PEOPLE.map((p) => ({ ...p })) } };
  const asks = [REPLAY.request_1[3].text, REPLAY.request_2[3].text, 'Could Mango please look at the whole page?', 'Before we move on, Mango, could you read the draft?', 'Mango, please compare Orchard and Claude.', 'Could Mango tell me why the page does not load?', 'I want Mango to revise the budget, not the schedule.', 'Can you ask Mango to draw it?', 'Mango should build a second page.', 'So, what I mean is that Mango, I want you to look at it.', 'Mango, make it blue.', "I'd like Mango to compare it with what Orchard did."];
  for (const t of asks) assert.equal(requestOf(ctx, t)?.to, 'mango', t);
  assert.equal(requestOf(ctx, 'Mango, make it blue.').ask, 'make it blue.', 'a direct address keeps its own words');
  assert.equal(requestOf(ctx, REPLAY.request_1[3].text).ask, REPLAY.request_1[3].text, 'the whole turn is the ask');
  for (const t of ['Look how I had to type while Mango was speaking. Very annoying.', "Mango doesn't stop. That is a bother.", 'Is Mango done?', 'I think Mango did well.', 'I want Mango and Orchard to compare.', 'Can Mango and Orchard compare their notes?', 'The mango is ripe.',
    "Don't ask Mango to publish the draft.", "I don't want Mango to build it.", 'Mango should not build it.', 'I love the new design by Mango.', "I'd prefer Mango figure it out himself.", "Can Mango's changes be reverted?", "Could you get Mango's output?",
    'Can Mango review the draft, and can Orchard check the numbers?', 'Can Mango review the draft and can Orchard check the numbers?', 'Mango should draft it; Orchard should review it.',
    "Mango can't open the file.", 'Mango should definitely not publish this.', 'Can Mango please not publish it?', 'Mango, review the draft. Orchard, check the numbers.', 'Can you get cloud storage prices?', 'We need a forecast for cloud storage.', 'Can you get Mangosteen prices?']) assert.equal(requestOf(ctx, t), null, t);
  assert.equal(requestOf(ctx, 'Cloud, what do you think?')?.to, 'director', 'a misheard name still works where it opens the turn');
  // a want is a request (the B120 steer hands it over, never only silences the host)
  for (const t of ['I want a separate page.', "I'd love a second version.", 'We need the list by noon.']) assert.equal(F.asksSomething(t), true, t);
  assert.equal(F.asksSomething('I like it.'), false);
});

function stub() {
  const events = []; const injects = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Sam', voice: 'Conn', director: 'Claude' },
    state: { counters: {} }, saveState() {}, now: () => Date.now(), live: () => true, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => { const e = { src, tag, text, data: o?.data, ts: new Date().toISOString() }; events.push(e); return e; }, push() {}, recent: events },
    inject: (item, respond, o) => injects.push({ text: item, respond, ...o }), sysItem: (x) => x, chatPost: (m) => m,
  };
  return { ctx, events, injects };
}

test('B124 (15:52:08): a "say nothing" steer also stops the host\'s reply to that turn, being made or about to be; his next turn lifts it', () => {
  const { ctx, events } = stub();
  try {
    F.steerToAddressee(ctx, 'director', 'It has to stay quick.');
    F.onHumanTurn(ctx, 'What is on the list today?', { typed: true });
    assert.equal(ctx.dropReply, null, 'a newer turn (typed: no speech start) is answered');
    ctx.steeredFrom = 0;
    assert.equal(F.steerToAddressee(ctx, 'director', 'It has to stay quick.').hand, false);
    assert.ok(ctx.dropReply && ctx.dropReply.until > Date.now(), 'the next reply is dropped');
    assert.equal(F.onVoiceResponse(ctx, 'resp_after'), false, 'nothing is responding yet in the stub'); // (preemptVoice needs a reply being made)
    ctx.rtState = { responding: true, speaking: false, respId: 'resp_now', preempted: new Set() };
    F.steerToAddressee(ctx, 'director', 'And one more thing about the beds.');
    assert.ok(events.some((e) => e.tag === 'PREEMPT' && e.data?.response_id === 'resp_now'), 'the reply being made is stopped');
    // a request hands the floor over: nothing is dropped
    ctx.rtState = { responding: true, speaking: false, respId: 'resp_q', preempted: new Set() }; ctx.dropReply = null;
    assert.equal(F.steerToAddressee(ctx, 'director', 'I want a second version of it.').hand, true);
    assert.ok(!events.some((e) => e.tag === 'PREEMPT' && e.data?.response_id === 'resp_q'));
  } finally { F.closeFloor(ctx); }
});

test('B124 (15:45:53): no holding line once the agent\'s own line played after his last words', async () => {
  const { ctx, events } = stub();
  const said = [];
  ctx.holdingMs = 30;
  const task = { id: 't19', to: 'orchard', from: 'human', said: ['x'], created: new Date().toISOString(), said_at: new Date().toISOString() };
  ctx.tasks = { list: () => [task] };
  // B132: the line says the agent's own doing note
  ctx.memory = { info: () => ({ statuses: { orchard: { state: 'writing', note: 'putting the dates up', at: new Date().toISOString(), by: 'orchard' } } }), setDirector() {} };
  const h = createHolding(ctx, { say: async (by, text) => said.push(text) });
  ctx.bus.emit('orchard', 'VOICE', 'Putting it up now, about two minutes.', { data: { url: '/o.mp3' } }); // issued before his words
  await sleep(5);
  h.onTurn('and the dates too');
  ctx.bus.emit('orchard', 'CLIP', 'started', { data: { url: '/o.mp3', status: 'started' } }); // heard after them
  await sleep(120);
  assert.deepEqual(said, []); assert.ok(!events.some((e) => e.tag === 'HOLDING'));
  // nothing heard since, but heard just before his turn: B157, no line either (it was said before B157)
  h.onTurn('and the prices'); await sleep(120);
  assert.deepEqual(said, []);
  assert.equal(events.find((e) => e.tag === 'HOLDING' && e.data?.silent)?.data.why, 'just_spoke');
  h.stop();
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
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-b124' }, { app: true, by: 'human' })).lease);
const rt = async (evs) => req('POST', '/api/rt', { body: { events: evs }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const fate = (url, status = 'played') => rt([{ type: 'conn.clip', url, status: 'started' }, { type: 'conn.clip', url, status, heard_ms: 900 }]);
const pushes = [];
let item = 0;
/** One spoken turn of his, as the app reports it: its speech, then its transcript */
const turnSaid = (text) => { const id = `w_${++item}`; return rt([{ type: 'input_audio_buffer.speech_started', item_id: id }, { type: 'input_audio_buffer.speech_stopped', item_id: id }, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text, usage: { type: 'duration', seconds: 2 } }]); };
/** Replay rows in their own order: speech starts and stops, and transcripts under the speech they belong to. The first
 *  turn carries the fake runtime's HOLD word, so its job is still at work when the next words come, as on the call */
async function replay(rows) {
  const ids = {}; let first = true; let lastMs = 0;
  for (const x of rows) {
    age(x.ms - lastMs); lastMs = x.ms; // the call's own spacing
    if (x.type === 'speech_started') await rt([{ type: 'input_audio_buffer.speech_started', item_id: (ids[x.item] = `rp_${x.item}_${++item}`) }]);
    else if (x.type === 'speech_stopped') await rt([{ type: 'input_audio_buffer.speech_stopped', item_id: ids[x.item] }]);
    else if (x.type === 'turn') { await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: ids[x.item], transcript: first ? `${x.text} HOLD5000` : x.text, usage: { type: 'duration', seconds: 2 } }]); first = false; }
  }
}
/** The room's clocks moved back by `ms`, as if that much time had passed (the server runs on the wall clock) */
function age(ms) {
  if (!ms) return;
  const back = (v) => (typeof v === 'number' && v > 0 ? v - ms : v);
  for (const [k, v] of S.ctx.addressedAt || []) S.ctx.addressedAt.set(k, back(v));
  for (const h of S.ctx.humanTurns || []) h.at = back(h.at);
  if (S.ctx.namedTurn) S.ctx.namedTurn.at = back(S.ctx.namedTurn.at);
  if (S.ctx.floor) { S.ctx.floor.since = back(S.ctx.floor.since); S.ctx.floor.idleSince = back(S.ctx.floor.idleSince); }
  for (const o of S.ctx.owed?.values() || []) o.at = back(o.at);
  for (const r of S.ctx.floorRequests || []) { r.at = back(r.at); r.since = back(r.since); }
  for (const v of S.ctx.turns?.starts?.values() || []) v.at = back(v.at);
  for (const t of S.ctx.tasks.list()) { for (const k of ['created', 'said_at']) if (t[k]) t[k] = new Date(Date.parse(t[k]) - ms).toISOString(); }
  if (S.ctx.lastHuman) S.ctx.lastHuman.at = back(S.ctx.lastHuman.at);
}
const calm = async () => {
  S.ctx.walk.stop('test'); await sleep(30);
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {});
  Object.assign(S.ctx, { floor: null, floorRequests: [], humanTurns: [], stoppedAt: 0, dropReply: null, humanTalkingAt: 0, namedTurn: null, steeredFrom: 0 });
  S.ctx.owed?.clear(); S.ctx.liveClips?.clear(); S.ctx.addressedAt?.clear();
};

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Wedding room replay', room: { ack: false }, runtimes_allowed: ['claude-code', 'codex'], meeting: { agenda_follow: false }, participants: PEOPLE }));
  for (let i = 0; i < 10; i++) {
    PORT = 4750 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
  await doit('director.ping', { watch: true }); // the director is here, following the room
  Object.assign(S.ctx, { clipWaitMs: 4000, holdingMs: 60_000, firstLineMs: 60_000, paintMs: 0 });
  S.ctx.bus.tap((type, p) => { if (type === 'ui' || type === 'floor') pushes.push({ type, ...p }); });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B124: a turn that is only a stop stops every waiting line and the tour, and is nobody\'s task; a stop beside other words is an ordinary turn', async () => {
  await calm();
  await doit('walkthrough.start', { title: 'The beds', steps: [{ say: 'Here are the beds, one by one.' }, { say: 'And here is the water plan.' }] }, { by: 'orchard' });
  const first = await until(() => events('VOICE', (e) => e.src === 'orchard' && /beds, one by one/.test(e.text)).at(-1));
  F.markAddressed(S.ctx, 'mango'); // he asked Mango something a moment ago
  const m = await doit('room.say', { text: 'I can name the page, but I need a picture of it.' }, { by: 'mango' }); // waits for the floor
  assert.equal(m.spoken, false); assert.equal(F.floorState(S.ctx).requests.includes('mango'), true);
  const tasks = S.ctx.tasks.list().length; const stops = pushes.filter((p) => p.type === 'ui' && p.stop).length;
  await turnSaid('Hey, stop it please.');
  assert.deepEqual(F.floorState(S.ctx).requests, [], 'no line waits');
  assert.ok(S.ctx.chatList().some((c) => c.who === 'mango' && /not said aloud: Sam said stop/.test(c.text)), 'Mango\'s line is in the chat, marked');
  assert.ok(S.ctx.stoppedClips?.has(first.data.url), 'the tour\'s line out now is ended');
  assert.equal(S.ctx.walk.state().status, 'paused');
  assert.equal(S.ctx.tasks.list().length, tasks, 'nobody\'s task: not a question for the presenter');
  assert.equal(pushes.filter((p) => p.type === 'ui' && p.stop).length, stops, 'spoken: the tab stops itself from the same final');
  await fate(first.data.url, 'cut');
  // typed: the tab is told, and the host gets it as context only
  await doit('room.chat', { text: 'Stop.' }, { app: true, by: 'human' });
  assert.equal(pushes.filter((p) => p.type === 'ui' && p.stop).length, stops + 1);
  assert.equal(S.ctx.pendingInjects().findLast((i) => /\[CHAT from Sam\] Stop\./.test(i.item.content[0].text))?.respond, 'no');
  // a stop beside other words: an ordinary turn (here a request: Mango's task)
  await turnSaid('Stop. Mango should build a second page HOLD5000.');
  await until(() => S.ctx.tasks.list().length > tasks);
  assert.deepEqual(S.ctx.tasks.list().slice(tasks).map((t) => t.to), ['mango'], 'Mango\'s, not the presenter\'s');
});

test('replay 15:37:40: "I\'d like Mango to ..." is Mango\'s task, and what he says next joins it; the host is not told to say nothing', async () => {
  await calm();
  const steers = events('STEER').length; const tasks = S.ctx.tasks.list().length;
  await replay(REPLAY.request_1);
  const made = S.ctx.tasks.list().slice(tasks);
  assert.deepEqual(made.map((t) => t.to), ['mango'], 'one task, Mango\'s');
  const t = await until(() => S.ctx.tasks.get(made[0].id).said?.length === 2 && S.ctx.tasks.get(made[0].id));
  assert.match(S.ctx.tasks.askOf(t), /second take on the seeds page/); assert.match(S.ctx.tasks.askOf(t), /seed rows/);
  assert.ok(!events('STEER').slice(steers).some((e) => /say nothing/.test(e.text) && !/hand_floor/.test(e.text)), 'never only "say nothing"');
});

test('replay 15:50:34 to 15:52:08: "I want a separate page ... made by Mango" is Mango\'s task, once', async () => {
  await calm();
  const tasks = S.ctx.tasks.list().length;
  await replay(REPLAY.request_2);
  const made = S.ctx.tasks.list().slice(tasks);
  assert.deepEqual(made.map((t) => t.to), ['mango'], 'one task, Mango\'s');
  assert.match(S.ctx.tasks.askOf(made[0]), /made by Mango/);
});

test('replay 15:47:42 to 15:49:24: with Orchard\'s tour paused, his turns to Claude go to Claude, a room call is nobody\'s question, and Orchard\'s own lines play', async () => {
  await calm();
  await doit('walkthrough.start', { title: 'The shop', steps: [{ say: 'This is the shop page.' }, { say: 'And this is the order form.' }] }, { by: 'orchard' });
  const v = await until(() => events('VOICE', (e) => e.src === 'orchard' && /shop page/.test(e.text)).at(-1));
  S.ctx.walk.control('pause', { by: 'human' }); await fate(v.data.url, 'cut');
  await until(() => S.ctx.walk.state()?.status === 'paused');
  const handed = events('FLOOR', (e) => e.data?.kind === 'granted' && e.data?.to === 'director').length;
  let lastMs = 0; const waiting = [];
  const playOut = async (text) => {
    await until(() => events('VOICE', (e) => e.src === 'orchard' && e.text === text).length, 4000);
    await fate(events('VOICE', (e) => e.src === 'orchard' && e.text === text).at(-1).data.url);
  };
  for (const x of REPLAY.paused_tour) {
    age(x.ms - lastMs); lastMs = x.ms; // the call's own spacing: Orchard's first line comes 88 s in, past the 60 s of "addressed"
    if (x.type === 'turn') await turnSaid(x.text);
    else if (x.type === 'director_say') {
      await until(() => S.ctx.floor?.to === 'director', 4000).catch(() => {});
      const r = await doit('room.say', { text: x.text }); if (r.url) await fate(r.url);
      for (const t of waiting.splice(0)) await playOut(t); // B146: Claude's answer done, its floor goes back and Orchard's line plays
    } else if (x.type === 'presenter_say') {
      const r = await doit('room.say', { text: x.text }, { by: 'orchard' });
      assert.ok(r.spoken || r.queued, JSON.stringify(r));
      // said now: a paused presenter takes back a floor whose holder has said its piece. B146: a floor just handed to Claude
      // for his newer question (its last answer gave the floor back) is Claude's to answer first (B56); the line waits
      // in line, never lost, and plays once that answer is done
      if (r.spoken || events('VOICE', (e) => e.src === 'orchard' && e.text === x.text).length) await playOut(x.text);
      else waiting.push(x.text);
    }
  }
  for (const t of waiting.splice(0)) await playOut(t);
  assert.ok(events('FLOOR', (e) => e.data?.kind === 'granted' && e.data?.to === 'director').length > handed, 'his turns to Claude are Claude\'s');
  // a call to the whole room is not the paused presenter's question
  const asked = events('WALK', (e) => /asked Orchard/.test(e.text)).length;
  await turnSaid('Okay everyone, what do you think?');
  assert.equal(events('WALK', (e) => /asked Orchard/.test(e.text)).length, asked);
  assert.equal(S.ctx.walk.state()?.status, 'paused', 'the tour still waits for him');
  assert.equal(events('FLOOR', (e) => e.data?.kind === 'dropped' && e.data?.who === 'orchard').length, 0, 'none of Orchard\'s lines lost');
});

test('B124: a "Stop." whose transcript lands after his next turn began stops nothing of that turn (by their start times)', async () => {
  await calm();
  F.markAddressed(S.ctx, 'mango'); F.giveFloor(S.ctx, 'director', { by: 'voice', why: 'x' });
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'ls_a' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'ls_a' }]);
  await sleep(5);
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'ls_b' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'ls_b' }]);
  await doit('room.say', { text: 'Here is the answer to his second turn.' }, { by: 'mango' }); // waits behind Claude
  const chats = S.ctx.chatList().length;
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'ls_a', transcript: 'Stop.', usage: { type: 'duration', seconds: 1 } }]);
  assert.ok(S.ctx.floorRequests.some((r) => r.who === 'mango'), 'the newer turn\'s answer still waits');
  assert.ok(!S.ctx.chatList().slice(chats).some((c) => /said stop/.test(c.text)));
  F.releaseFloor(S.ctx, 'test');
});

test('B124: a stop cancels the holding line already armed for the work he gave', async () => {
  await calm();
  S.ctx.holdingMs = 400;
  try {
    const h = events('HOLDING').length;
    await turnSaid('Orchard, please check the order form HOLD5000');
    await turnSaid('Stop.');
    await sleep(900);
    assert.equal(events('HOLDING').length, h, 'no "Orchard is looking into it" after his stop');
  } finally { S.ctx.holdingMs = 60_000; }
});

test('B125 review P1: during Orchard\'s tour, a request to Mango that mentions Orchard is Mango\'s only', async () => {
  await calm();
  await doit('walkthrough.start', { title: 'The beds', steps: [{ say: 'Here are the beds again.' }, { say: 'And the water.' }] }, { by: 'orchard' });
  const v = await until(() => events('VOICE', (e) => e.src === 'orchard' && /beds again/.test(e.text)).at(-1));
  const tasks = S.ctx.tasks.list().length; const asked = events('WALK', (e) => /asked Orchard/.test(e.text)).length;
  await turnSaid("I'd like Mango to compare it with what Orchard did HOLD5000.");
  await sleep(50);
  assert.deepEqual([...new Set(S.ctx.tasks.list().slice(tasks).map((t) => t.to))], ['mango']);
  assert.equal(events('WALK', (e) => /asked Orchard/.test(e.text)).length, asked);
  await fate(v.data.url, 'cut');
});

test('B124 review 3: an older remark transcribed after his newer turn began neither steers nor drops that turn\'s answer; an older "Conn, be quiet." changes nothing', async () => {
  await calm();
  await turnSaid('Mango, look at the beds with me HOLD5000.'); // he is talking with Mango
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'lr_a' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'lr_a' }]);
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'lr_b' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'lr_b' }]);
  await rt([{ type: 'response.created', response: { id: 'resp_lr_b' } }]);
  const steers = events('STEER').length; const pre = events('PREEMPT').length;
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'lr_a', transcript: 'And the soil is dry there.', usage: { type: 'duration', seconds: 1 } }]);
  assert.equal(events('STEER').length, steers, 'no "say nothing" for the older remark');
  assert.equal(events('PREEMPT').length, pre, 'the reply being made for his newer turn stands');
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'lr_b', transcript: 'Conn, what time is it?', usage: { type: 'duration', seconds: 1 } }, { type: 'response.done', response: { id: 'resp_lr_b', status: 'completed' } }]);
  // a stale "Conn, be quiet." turns nothing on
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'lq_a' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'lq_a' }, { type: 'input_audio_buffer.speech_started', item_id: 'lq_b' }]);
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'lq_a', transcript: 'Conn, be quiet.', usage: { type: 'duration', seconds: 1 } }]);
  assert.equal(F.isQuiet(S.ctx), false);
  await rt([{ type: 'input_audio_buffer.speech_stopped', item_id: 'lq_b' }]);
});

test('B126 review 3: during a tour, a typed control with a request for Mango makes one Mango task; a room call while paused lets the host answer', async () => {
  await calm();
  await doit('walkthrough.start', { title: 'The dates', steps: [{ say: 'Here are the dates.' }, { say: 'And the venue.' }] }, { by: 'orchard' });
  const v = await until(() => events('VOICE', (e) => e.src === 'orchard' && /the dates/.test(e.text)).at(-1));
  const tasks = S.ctx.tasks.list().length;
  await doit('room.chat', { text: 'Pause. @Mango, check the dates HOLD5000.' }, { app: true, by: 'human' });
  await sleep(100);
  assert.deepEqual(S.ctx.tasks.list().slice(tasks).map((t) => t.to), ['mango'], 'once');
  await fate(v.data.url, 'cut');
  await until(() => S.ctx.walk.state()?.status !== 'playing');
  F.giveFloor(S.ctx, 'orchard', { by: 'orchard', why: 'its tour' }); // the paused presenter still holds the floor
  const permits = pushes.filter((p) => p.type === 'floor' && p.kind === 'permit').length;
  await turnSaid('Okay everyone, what do you think?');
  assert.equal(F.voiceGated(S.ctx), false, 'the host is let in');
  assert.ok(pushes.filter((p) => p.type === 'floor' && p.kind === 'permit').length > permits);
});

test('B126 (15:50:11): releasing a floor it does not hold keeps the agent\'s waiting lines in line', async () => {
  await calm();
  F.giveFloor(S.ctx, 'director', { by: 'voice', why: 'x' }); F.markAddressed(S.ctx, 'mango');
  await doit('room.say', { text: 'One line that waits.' }, { by: 'mango' });
  const r = await doit('floor.release', {}, { by: 'mango' });
  assert.equal(r.kept, 1); assert.equal(r.withdrawn, false);
  assert.ok(F.floorState(S.ctx).requests.includes('mango') || S.ctx.floorRequests.some((x) => x.who === 'mango'));
  F.releaseFloor(S.ctx, 'test');
  await until(() => events('VOICE', (e) => e.src === 'mango' && e.text === 'One line that waits.').length);
});
