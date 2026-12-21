// B119 (a coding agent's spoken answer: about 20 s at most; a short first line, then the rest as a second line) and B120
// (a question with no name goes to whoever he was talking to: the host is steered to hand it over; that agent's line
// waits behind the host's voice; a TIME notice never rides in an answer). Nic's 12 Dec test call, docs/backlog.md. Unit
// tests, a stub room, then a real server on a port in 4730-4739 with fake providers (no paid call), and the call's event
// order and timing replayed from test/fixtures/b120-replay.json (its words made up).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-speech-routing-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { capSpoken, spokenMs } = await import('../server/speech.mjs');
const F = await import('../server/floor.mjs');
const { behindHost, takeClip, ADDRESSED_WAIT_MS, STALE_CLIP_MS } = await import('../app/src/lib/voice/logic.ts');
const REPLAY = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/b120-replay.json'), 'utf8')).rows;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(20); } }
const LONG = REPLAY.find((x) => x.type === 'director_say').text; // about 49 s, as on the call

// ---------- the pure parts ----------
test('B119: the cap cuts at the last sentence before about 20 s, never inside one sentence', () => {
  assert.ok(spokenMs(LONG) > 45_000, String(spokenMs(LONG)));
  const c = capSpoken(LONG, 20_000);
  assert.equal(c.cut, true); assert.ok(spokenMs(c.said) <= 20_000, String(spokenMs(c.said)));
  assert.ok(LONG.startsWith(c.said) && /[.!?]$/.test(c.said), 'whole sentences, from the start');
  assert.doesNotMatch(c.said, /chat/i, 'never a word about the cut');
  assert.deepEqual(capSpoken('Short and sweet.', 20_000), { said: 'Short and sweet.', cut: false });
  const one = `${'word '.repeat(120).trim()}.`;
  assert.deepEqual(capSpoken(one, 5_000), { said: one, cut: false }, 'a single long sentence is said whole');
});

test('B120 (b): behind the host\'s own voice, a line of the speaker he addresses does not age, for at most ADDRESSED_WAIT_MS; others do', () => {
  const T = 1_000_000;
  const q = [{ id: 'c', url: '/c', who: 'director', text: '', at: T, addressed: true }, { id: 'a', url: '/a', who: 'fable', text: '', at: T }];
  const after19 = behindHost(q, T, T + 19_000); // 12 Dec 09:21:31 to 09:21:50: Conn's reply
  const took = takeClip(after19, T + 19_000 + 100);
  assert.equal(took.clip?.id, 'c', 'the addressed line plays'); assert.deepEqual(took.stale.map((x) => x.id), [], 'and is not stale');
  assert.deepEqual(takeClip(after19.filter((x) => x.id === 'a'), T + 19_000 + 100).stale.map((x) => x.id), ['a'], 'any other line ages as before');
  // bounded: a host that talks for two minutes does not keep it forever
  const long = behindHost(q, T, T + 120_000);
  assert.equal(long[0].behind, ADDRESSED_WAIT_MS);
  assert.deepEqual(takeClip(long, T + 120_000).stale.map((x) => x.id), ['c', 'a']);
  assert.ok(ADDRESSED_WAIT_MS + STALE_CLIP_MS <= 60_000);
});

// ---------- B120 (a): the recent addressee, on a stub room ----------
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'cedar' },
  { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
  { id: 'mute', kind: 'agent', mode: 'job', name: 'Scout', runtime: 'claude-code' },
];
function room() {
  const events = []; const injects = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) },
    directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {} }, saveState() {}, now: () => Date.now(), live: () => true, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => { const e = { src, tag, text, data: o?.data }; events.push(e); return e; }, push() {}, recent: events },
    inject: (item, respond, o) => injects.push({ text: item, respond, ...o }), sysItem: (x) => x, chatPost: (m) => m,
  };
  // as realtime.mjs does: who his last turns spoke to is read before the turn joins them
  const turn = (text, at = Date.now()) => {
    const to = F.recentAddressee(ctx, text, at); F.onHumanTurn(ctx, text);
    ctx.humanTurns.at(-1).at = at; F.noteTurnTarget(ctx, text, to ?? F.turnTarget(ctx, text));
    return to;
  };
  return { ctx, events, injects, turn };
}

test('B120 (a): an unnamed turn is for the agent his last turns spoke to; the host, the room, two names or a long gap make it the host\'s', () => {
  const r = room(); const { ctx } = r; const T = Date.now();
  try {
    assert.equal(r.turn("I'd like Claude to go over the plan.", T - 215_000), null, 'it names Claude: the host hands it over, as ever');
    assert.equal(r.turn('One more thing to add about the watering.', T - 105_000), 'director');
    assert.equal(r.turn('It has to stay quick.', T - 91_000), 'director', 'turns 100 s and 13 s apart: still Claude');
    assert.equal(F.recentAddressee(ctx, 'What do you think?', T), 'director', '91 s after the last: Claude');
    assert.equal(F.recentAddressee(ctx, 'What do you think?', T + 30_000), null, 'over two minutes after his last turn: the host\'s');
    assert.equal(F.recentAddressee(ctx, 'Conn, what do you think?', T), null, 'it names the host');
    assert.equal(F.recentAddressee(ctx, 'Okay everyone, what do you think?', T), null, 'to the room');
    assert.equal(F.recentAddressee(ctx, 'Alpha, what do you think?', T), null, 'it names someone');
    r.turn('Conn, what time is it?', T - 5_000);
    assert.equal(F.recentAddressee(ctx, 'What do you think?', T), null, 'his last turn was the host\'s');
    r.turn('Claude and Alpha, look at this.', T - 4_000);
    assert.equal(F.recentAddressee(ctx, 'What do you think?', T), null, 'two named');
    r.turn('Scout, look it up.', T - 3_000);
    assert.equal(F.recentAddressee(ctx, 'What do you think?', T), null, 'an agent with no voice: the host relays it');
    r.turn('Alpha, check the beds.', T - 2_000);
    assert.equal(F.recentAddressee(ctx, 'And the second one?', T), 'fable');
    assert.equal(F.recentAddressee(ctx, 'Can you hear me?', T), null, 'a hearing check is the host\'s');
  } finally { F.closeFloor(ctx); }
});

test('review P2: a long exchange keeps its agent past the history\'s eight turns; a team in the words is not the room; requests are recognised', () => {
  const r = room(); const { ctx } = r; const T = Date.now();
  try {
    r.turn('Claude, one thing.', T - 100_000);
    // (B153: the history keeps 40 turns, so a long dictation stays whole)
    for (let i = 0; i < 44; i += 1) assert.equal(r.turn(`It has to stay quick, point ${i}.`, T - 90_000 + i * 2_000), 'director', `follow-up ${i + 1}`);
    assert.equal(ctx.humanTurns.length, 40, 'the history is bounded'); assert.ok(!ctx.humanTurns.some((h) => /one thing/.test(h.text)), 'the naming turn has left it');
    assert.equal(F.recentAddressee(ctx, 'What do you think?', T + 5_000), 'director', 'the ninth and later still Claude\'s');
    assert.equal(F.turnTarget(ctx, 'Alpha, what does the team plan cost?'), 'fable', 'a team plan is no call to the room');
    r.turn('Alpha, what does the team plan cost?', T + 6_000);
    assert.equal(F.recentAddressee(ctx, 'Which plan does the sales team need?', T + 7_000), 'fable');
    for (const t of ['Okay everyone, what is next?', 'Thanks, team.', 'Does anyone have thoughts?', "Let's move on."]) assert.equal(F.turnTarget(ctx, t), null, t);
    for (const t of ['Add a pricing slide.', 'I need you to make it shorter.', 'It looks ready. Check the link.', 'Read the second paragraph aloud.', 'What do you think?']) assert.equal(F.asksSomething(t), true, t);
    for (const t of ['It has to stay quick.', 'So the schedule is ready ahead of time.', 'Right, you know?']) assert.equal(F.asksSomething(t), false, t);
  } finally { F.closeFloor(ctx); }
});

test('review P1-2: a transcript that lands after a newer turn\'s steer (its speech began earlier) does not override it', () => {
  const r = room(); const { ctx } = r;
  try {
    assert.equal(F.steerToAddressee(ctx, 'director', 'What do you think?', { start: 2_000 }).hand, true);
    const n = r.injects.length;
    assert.equal(F.steerToAddressee(ctx, 'director', 'So the schedule is set the evening before.', { start: 1_000 }), null, 'the older remark is not steered');
    assert.equal(r.injects.length, n); assert.match(r.injects.at(-1).text, /hand_floor to Claude/);
    assert.equal(F.steerToAddressee(ctx, 'director', 'And one more thing.', { start: 3_000 }).hand, false, 'a newer one still is');
  } finally { F.closeFloor(ctx); }
});

test('B120 (a): the steer: a question hands the floor over, anything else only keeps the host out; nothing when it is not needed', () => {
  const r = room(); const { ctx } = r;
  try {
    assert.deepEqual(F.steerToAddressee(ctx, 'director', 'What do you think?'), { to: 'director', hand: true });
    assert.deepEqual(r.injects.at(-1), { text: '[DIRECTOR] This is for Claude: hand_floor to Claude, say nothing yourself.\n(Private steering. Act on it; never read it out or mention a director.)', respond: 'no', steer: true, route: true });
    assert.ok(F.addressedRecently(ctx, 'director'));
    assert.equal(F.steerToAddressee(ctx, 'director', 'Read the second paragraph aloud.').hand, true, 'a request');
    assert.equal(F.steerToAddressee(ctx, 'director', 'It has to stay quick.').hand, false);
    assert.match(r.injects.at(-1).text, /^\[DIRECTOR\] This was for Claude, not you: say nothing\./);
    assert.match(r.events.at(-1).text, /^\[no\] This was for Claude/);
    const n = r.injects.length;
    F.giveFloor(ctx, 'director', { by: 'voice', why: 'x' });
    assert.equal(F.steerToAddressee(ctx, 'director', 'What next?'), null, 'its turn already');
    ctx.floor = { to: 'fable', auto: false, clips: new Set() };
    assert.equal(F.steerToAddressee(ctx, 'director', 'What next?'), null, 'someone else presents');
    ctx.floor = null; ctx.config.participants.find((p) => p.id === 'director').paused = true;
    assert.equal(F.steerToAddressee(ctx, 'director', 'What next?'), null, 'paused: the host answers');
    ctx.config.participants.find((p) => p.id === 'director').paused = false; ctx.quiet = { since: 0 };
    assert.equal(F.steerToAddressee(ctx, 'director', 'What next?'), null, 'quiet mode: the host says nothing anyway');
    assert.equal(r.injects.length, n);
  } finally { F.closeFloor(ctx); }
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
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-b119m' }, { app: true, by: 'human' })).lease);
const rt = async (evs) => req('POST', '/api/rt', { body: { events: evs }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
const tool = async (body) => (await req('POST', '/api/tool', { body, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } })).body.output;
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const fate = (url, status = 'played') => rt([{ type: 'conn.clip', url, status: 'started' }, { type: 'conn.clip', url, status, heard_ms: 900 }]);
const pushes = [];
const says = [];

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Speech and routing', room: { ack: false }, runtimes_allowed: ['claude-code'], meeting: { agenda_follow: false },
    participants: [...PEOPLE.filter((p) => p.id !== 'mute'), { id: 'beta', kind: 'agent', mode: 'job', name: 'Beta Agent', runtime: 'claude-code', voice: 'sage' }] }));
  for (let i = 0; i < 10; i++) {
    PORT = 4730 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
  await doit('director.ping', { watch: true }); // the director is here, following the room
  S.ctx.clipWaitMs = 4000; S.ctx.holdingMs = 60_000; S.ctx.firstLineMs = 60_000;
  S.ctx.bus.tap((type, p) => { if (type === 'floor') pushes.push(p); if (type === 'say') says.push(p); });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('room: B119 a coding agent\'s answer is about 20 s at most: whole sentences said, the whole answer in the chat, nothing said about it', async () => {
  S.ctx.floor = null;
  // (S18, B267: the director's long line is split into clips, never cut; the cap is a room agent's)
  const { doAction } = await import('../server/actions.mjs');
  const say = (args) => { F.markAddressed(S.ctx, 'beta'); return doAction(S.ctx, 'room.say', args, { by: 'beta', channel: 'room' }); };
  const chats = S.ctx.chatList().length;
  const r = await say({ text: LONG });
  assert.equal(r.capped, true, JSON.stringify(r));
  const said = events('VOICE', (e) => e.data?.url === r.url)[0].text;
  assert.ok(spokenMs(said) <= 20_000 && LONG.startsWith(said), said);
  assert.doesNotMatch(said, /chat/i);
  const posted = S.ctx.chatList().slice(chats);
  assert.equal(posted.length, 1); assert.equal(posted[0].text, LONG, 'the whole answer, as written, no note');
  assert.ok(events('SPEECH', (e) => e.data?.capped && e.data.cap_s === 20).length);
  await fate(r.url); await until(() => S.ctx.floor === null);
  const w = await say({ text: LONG, whole: true }); // asked to hear it read
  assert.equal(w.capped, undefined); assert.equal(events('VOICE', (e) => e.data?.url === w.url)[0].text, LONG.replace(/\s+/g, ' '));
  await fate(w.url); await until(() => S.ctx.floor === null);
  S.ctx.config.meeting.spoken_cap_s = 0; // off
  try { const o = await say({ text: LONG }); assert.equal(o.capped, undefined); await fate(o.url); await until(() => S.ctx.floor === null); }
  finally { delete S.ctx.config.meeting.spoken_cap_s; }
});

test('room: B119 a short first line, then the rest as a second say: both play, in order, under one floor hold', async () => {
  S.ctx.floor = null;
  const grants = events('FLOOR', (e) => e.data?.kind === 'granted').length;
  const a = await doit('room.say', { text: "One sec, here's where we are." });
  const b = await doit('room.say', { text: 'The beds stay where they are, and watering is at dawn.' });
  assert.equal(a.spoken, true); assert.equal(b.spoken, true);
  const voices = events('VOICE', (e) => e.data?.url === a.url || e.data?.url === b.url);
  assert.deepEqual(voices.map((e) => e.data.url), [a.url, b.url], 'issued in order');
  assert.deepEqual(says.filter((p) => p.url === a.url || p.url === b.url).map((p) => [p.url, !!p.replace]), [[a.url, false], [b.url, false]], 'neither replaces the other');
  await fate(a.url);
  assert.equal(S.ctx.floor?.to, 'director', 'the first played: the floor stays for the second');
  await fate(b.url);
  await until(() => S.ctx.floor === null);
  assert.equal(events('FLOOR', (e) => e.data?.kind === 'granted').length, grants + 1, 'one grant for both');
});

test('room: B120 (c) a TIME notice waits while a line of the director is queued or playing, and says never inside an answer', async () => {
  S.ctx.floor = null;
  await doit('meeting.budget', { minutes: 30 });
  await S.ctx.setState({ call_started_at: new Date(Date.now() - 16 * 60_000).toISOString() });
  S.ctx.meeting.state().nudged = {};
  const l = await doit('room.say', { text: 'Yes, the schedule is set the evening before.' });
  S.ctx.floor = null; // (even with the floor already free, its line is still out)
  const at = S.ctx.pendingInjects().length;
  S.ctx.meeting.sweep();
  assert.ok(!S.ctx.pendingInjects().slice(at).some((i) => /^\[TIME\]/.test(i.item.content[0].text)), 'held while the line is out');
  await fate(l.url);
  S.ctx.meeting.sweep();
  const time = S.ctx.pendingInjects().slice(at).find((i) => /^\[TIME\].*half time/.test(i.item.content[0].text));
  assert.ok(time, 'the notice lands once it is said');
  assert.match(time.item.content[0].text, /say ONE line on its own.*Never inside an answer to a question, yours or anyone's/);
});

// ---------- the 12 Dec call, replayed in its own order ----------
test('replay 12 Dec 09:17 to 09:22: "What do you think?" brings one hand_floor to Claude, Conn answers nothing, and Claude\'s line is said, waited for', async () => {
  S.ctx.floor = null; S.ctx.floorRequests = []; S.ctx.humanTurns = []; S.ctx.addressedAt?.clear();
  const steers = () => events('STEER', (e) => e.data?.auto);
  const steers0 = steers().length;
  const hands = () => events('TOOL', (e) => e.data?.tool === 'hand_floor' && e.data?.args?.to === 'director');
  let item = 0; let resp = 0; const used = new Set(); let handDue = false;
  const rows = REPLAY.filter((x) => x.ms < 240_000 && ['turn', 'speech_started', 'speech_stopped', 'host_response_created', 'host_tool', 'director_say', 'director_chat'].includes(x.type));
  let lastMs = 0; // the call's spacing between his turns, for the addressee window: earlier turns are moved back by it
  for (const x of rows) {
    if (x.type === 'speech_started') await rt([{ type: 'input_audio_buffer.speech_started', item_id: `rp_${++item}` }]);
    else if (x.type === 'speech_stopped') await rt([{ type: 'input_audio_buffer.speech_stopped', item_id: `rp_${item}` }]);
    else if (x.type === 'turn') {
      for (const h of S.ctx.humanTurns || []) h.at -= x.ms - lastMs;
      // (B125: "I'd like Claude to ..." is Claude's task now; its words are as old as the call says, not as the replay runs)
      for (const t of S.ctx.tasks.list()) if (t.said_at) t.said_at = new Date(Date.parse(t.said_at) - (x.ms - lastMs)).toISOString();
      lastMs = x.ms;
      // a transcript belongs to its own speech: the one at 216020 is the long turn begun before the question (it lands
      // 0.5 s after the question's, as on the call)
      const it = used.has(item) ? item - 1 : item; used.add(it);
      const steered = steers().length;
      await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: `rp_${it}`, transcript: x.text, usage: { type: 'duration', seconds: 2 } }]);
      if (handDue) {
        // review P1-2: the late transcript of the older speech does not override the question's steer
        assert.equal(steers().length, steered, 'no "say nothing" after the question\'s hand-off steer');
        handDue = false;
        // the host acts on that steer now (on the call its reply had begun 0.4 s before the transcript: the app redoes a
        // reply nobody heard yet with a steer that lands, scheduler.ts preempt; test/handover.test.mjs covers that part)
        const before = hands().length;
        const out = await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Claude', why: 'Nic asked Claude' }), call_id: 'call_rp_q' });
        assert.equal(out.to, 'director'); assert.equal(hands().length, before + 1);
        assert.equal(S.ctx.floor?.to, 'director');
        continue;
      }
      if (x.text === 'What do you think?') {
        const st = steers().at(-1);
        assert.match(st.text, /This is for Claude: hand_floor to Claude, say nothing yourself\./, 'the host is steered before it replies');
        const inj = S.ctx.pendingInjects().findLast((i) => /This is for Claude/.test(i.item.content[0].text));
        assert.equal(inj.steer, true); assert.equal(inj.respond, 'no'); assert.equal(inj.route, true);
        handDue = true; // its hand-off comes after the next transcript, the older speech's (unmasked: review P1-2)
      } else if (x.ms === 10731) assert.equal(steers().length, steers0, 'a turn that names Claude needs no steer');
      else assert.match(steers().at(-1)?.text || '', /This was for Claude, not you: say nothing\./, 'a remark to Claude: the host stays out');
    } else if (x.type === 'host_response_created') {
      const id = `resp_rp_${++resp}`;
      await rt([{ type: 'response.created', response: { id } }, { type: 'response.done', response: { id, status: 'completed' } }]);
    } else if (x.type === 'host_tool') {
      const out = await tool({ name: 'hand_floor', arguments: JSON.stringify(x.args), call_id: `call_rp_${x.ms}` });
      assert.equal(out.to, 'director');
    } else if (x.type === 'director_say') {
      const r = await doit('room.say', { text: x.text });
      assert.equal(r.spoken, true, JSON.stringify(r));
      // B120 (b): the app is told Claude is being addressed, so its line waits behind Conn's voice
      assert.equal(says.find((p) => p.url === r.url)?.addressed, true);
      for (const u of r.clips || [r.url]) await fate(u); // (S18, B267: a line of 49 s is said whole, as clips in a row)
      await doit('floor.release', {});
      await until(() => S.ctx.floor === null);
    } else if (x.type === 'director_chat') await doit('room.chat', { text: x.text });
  }
  assert.equal(hands().filter((e) => /Nic asked Claude/.test(e.data?.args?.why || '')).length, 1, 'one hand_floor to Claude for the question');
  assert.equal(events('SAY', (e) => e.src === 'voice').length, 0, 'Conn answered nothing');
  assert.equal(events('FLOOR', (e) => e.data?.kind === 'dropped').length, 0, 'no line dropped');
  assert.equal(events('CLIP', (e) => /waited too long/.test(e.text)).length, 0);
});

// ---------- the review of the minimal build (Codex, 12 Dec) ----------
const turnSaid = (text, id) => rt([{ type: 'input_audio_buffer.speech_started', item_id: id }, { type: 'input_audio_buffer.speech_stopped', item_id: id },
  { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text, usage: { type: 'duration', seconds: 2 } }]);
const lastTurn = () => S.ctx.humanTurns.at(-1);

test('room: review P1-1 a steered follow-up question is its own task, never folded into the earlier one the agent had', async () => {
  S.ctx.floor = null; S.ctx.floorRequests = []; S.ctx.humanTurns = [];
  await turnSaid('Alpha, what does the team plan cost? HOLD300', 'p11_a');
  const first = await until(() => S.ctx.tasks.list().findLast((t) => t.to === 'fable' && /team plan/.test(S.ctx.tasks.askOf(t))));
  await until(() => S.ctx.tasks.get(first.id).status === 'delivered', 6000).catch(() => {}); // delivered or not, it is not this question
  await turnSaid('And the yearly one?', 'p11_b');
  assert.match(events('STEER', (e) => e.data?.auto).at(-1).text, /This is for Alpha: hand_floor to Alpha/);
  const out = await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Alpha', why: 'Nic asked Alpha' }), call_id: 'call_p11' });
  assert.ok(out.task && out.task !== first.id, JSON.stringify(out));
  assert.match(S.ctx.tasks.askOf(S.ctx.tasks.get(out.task)), /yearly/);
  await S.ctx.tasks.stop(out.task, {}, 'human').catch(() => {});
  S.ctx.floor = null;
});

// B159 (15 Dec 14:51:52-55): "Alpha, ... a deck ..." made t1, then "Is that right?" was steered to Alpha and the host's
// hand_floor made t2 for the same ask: two tasks, two chat lines from Alpha. A turn that only checks back adds no ask.
test('room: B159 a hand-off after his own ask to the agent, for a turn that only checks back, is that ask: one task', async () => {
  S.ctx.floor = null; S.ctx.floorRequests = []; S.ctx.humanTurns = [];
  const before = S.ctx.tasks.list().length;
  await turnSaid('Alpha, make me a deck of the orchard notes to review, and walk us through it. HOLD3000', 'b159_a');
  const first = await until(() => S.ctx.tasks.list().findLast((t) => t.to === 'fable' && /orchard notes/.test(S.ctx.tasks.askOf(t))));
  await turnSaid('Is that right?', 'b159_b');
  assert.match(events('STEER', (e) => e.data?.auto).at(-1).text, /This is for Alpha: hand_floor to Alpha/);
  const out = await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Alpha', why: 'Alpha should make the deck' }), call_id: 'call_b159' });
  assert.equal(out.task, first.id, JSON.stringify(out));
  assert.equal(S.ctx.tasks.list().length, before + 1, 'one task for the ask, not two');
  assert.ok(S.ctx.tasks.get(first.id).floor, 'its answer is spoken: the host handed it the floor');
  await S.ctx.tasks.stop(first.id, {}, 'human').catch(() => {});
  S.ctx.floor = null;
});

// review P1: once his ask is answered, "Is that right?" is a follow-up of its own: a new task, never the delivered one
test('room: B159 review: a check-back after the agent has answered gets its own task', async () => {
  S.ctx.floor = null; S.ctx.floorRequests = []; S.ctx.humanTurns = [];
  await turnSaid('Alpha, what does the orchard plan cost?', 'b159_c');
  const first = await until(() => S.ctx.tasks.list().findLast((t) => t.to === 'fable' && /orchard plan/.test(S.ctx.tasks.askOf(t))));
  await until(() => S.ctx.tasks.get(first.id).status === 'delivered', 8000);
  S.ctx.floor = null;
  await turnSaid('Is that right?', 'b159_d');
  const out = await tool({ name: 'hand_floor', arguments: JSON.stringify({ to: 'Alpha', why: 'Nic checks the answer' }), call_id: 'call_b159_d' });
  assert.ok(out.task && out.task !== first.id, JSON.stringify(out));
  await S.ctx.tasks.stop(out.task, {}, 'human').catch(() => {});
  S.ctx.floor = null;
});

test('B159: the turns that only check back, and the ones that ask something', async () => {
  const { checksBack } = await import('../server/actions.mjs');
  for (const t of ['Is that right?', 'Does that make sense?', 'Right?', 'OK?', 'You know?', 'So is that clear?', 'Got it?', 'Can you do that?']) assert.ok(checksBack(t), t);
  for (const t of ['And the yearly one?', 'What do you think?', 'Is that right for the yearly plan?', 'Right, and the cake?', '']) assert.ok(!checksBack(t), t);
});

test('room: review P2 the recipient a turn really names wins: a typed @mention of a two-word name, the director\'s STT alias', async () => {
  S.ctx.floor = null; S.ctx.floorRequests = []; S.ctx.humanTurns = [];
  await turnSaid('Alpha, look at the beds with me.', 'p2r_a');
  const steers = events('STEER', (e) => e.data?.auto).length;
  await doit('room.chat', { text: '@Beta-Agent can you give us the details?' }, { app: true, by: 'human' });
  assert.equal(events('STEER', (e) => e.data?.auto).length, steers, 'no steer to Alpha');
  assert.equal(lastTurn().to, 'beta', 'the turn is Beta Agent\'s');
  await doit('room.chat', { text: 'and the second one?' }, { app: true, by: 'human' });
  assert.match(events('STEER', (e) => e.data?.auto).at(-1).text, /This is for Beta Agent: hand_floor to Beta Agent/, 'the next unnamed one follows Beta Agent');
  await turnSaid('Cloud, what do you think of it?', 'p2r_b'); // the director, as the transcript hears it
  assert.equal(lastTurn().to, 'director');
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {});
  S.ctx.floor = null; S.ctx.floorRequests = [];
});

test('room: review P2 a capped room-block line whose words the chat card lacks reaches the chat; P3 the result reports what is said', async () => {
  S.ctx.floor = null; S.ctx.floorRequests = [];
  const { doAction } = await import('../server/actions.mjs');
  F.markAddressed(S.ctx, 'fable');
  S.ctx.chatPost({ who: 'fable', text: 'The plan is in, short version.', via: 'chat' }); // the delivery's card: a short summary
  const chats = S.ctx.chatList().length;
  const r = await doAction(S.ctx, 'room.say', { text: LONG }, { by: 'fable', channel: 'room' });
  assert.equal(r.capped, true);
  assert.equal(S.ctx.chatList().slice(chats).filter((m) => m.text === LONG).length, 1, 'the whole of it, once');
  await fate(r.url); await until(() => S.ctx.floor === null);
  const again = S.ctx.chatList().length;
  const r2 = await doAction(S.ctx, 'room.say', { text: LONG }, { by: 'fable', channel: 'room' });
  assert.equal(S.ctx.chatList().length, again, 'already in the chat: not twice');
  await fate(r2.url); await until(() => S.ctx.floor === null);
  // a list said in long sentences: what the result and the CHAT event report is what is said, capped
  const md = 'The beds:\n- North bed\n- South bed';
  F.markAddressed(S.ctx, 'fable');
  const r3 = await doAction(S.ctx, 'room.say', { text: md, spoken: LONG }, { by: 'fable', channel: 'room' }); // (S18, B267: an agent's; the director's is split)
  assert.deepEqual(r3.diverted, ['list']); assert.equal(r3.capped, true);
  assert.ok(spokenMs(r3.said) <= 20_000 && LONG.startsWith(r3.said));
  assert.equal(events('VOICE', (e) => e.data?.url === r3.url)[0].text, r3.said);
  assert.equal(events('CHAT', (e) => e.data?.diverted && e.data?.msg?.text === md).at(-1).data.said, r3.said);
  await fate(r3.url); await until(() => S.ctx.floor === null);
});

test('room: review P2 a clip whose fate never came stops holding TIME notices after LINE_GATE_MS', async () => {
  const { LINE_GATE_MS } = await import('../server/meeting.mjs');
  S.ctx.floor = null; S.ctx.floorRequests = [];
  S.ctx.lastHuman = null; // B240 (S17): a nudge waits 10 s after his last words
  await S.ctx.setState({ call_started_at: new Date(Date.now() - 16 * 60_000).toISOString() });
  S.ctx.meeting.state().nudged = {};
  S.ctx.liveClips.set('/audio/lost.mp3', { who: 'director', id: null, at: Date.now() - LINE_GATE_MS - 1000 }); // a tab that went away
  const at = S.ctx.pendingInjects().length;
  S.ctx.meeting.sweep();
  assert.ok(S.ctx.pendingInjects().slice(at).some((i) => /^\[TIME\].*half time/.test(i.item.content[0].text)), 'delivered, not held for three minutes');
  S.ctx.liveClips.delete('/audio/lost.mp3');
});
