// B153 and B154 (the Alpha room, 15 Dec 2026, 15:04:36 to 15:10:13 UTC), replayed on the call's clock with made-up words
// (test/fixtures/b153-replay.json: STT, VAD and the lines heard in the shape of the call, the words made up):
// - B153: the human's three-minute brief to Alpha came as ten pieces; the one that asked Alpha ("What do you think, Alpha?
//   Could you please create a web artifact ...") was taken as a call to the room ("we move on to maybe the next one"),
//   and the hand-off that came later carried only his last 4 turns. A dictation that ends by asking one agent is that
//   agent's, whole, when its turn routes (a late transcript, as on the call, still routes nothing: review round); a
//   watching agent reads his words whole; the rest of his ask joins a room-made hand-off in full.
// - B154: the floor handed to Alpha was never used and never came back; "send the full transcript to Alpha", said to
//   Claude, handed Alpha the floor; the director's answers waited "until his last words are answered" on themselves.
// Pure parts on a stub first, then a real room (ports 4890-4899, fake providers, no paid call).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-b153-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const F = await import('../server/floor.mjs');
const { watchLine, feedLine } = await import('../server/bus.mjs');

const REPLAY = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/b153-replay.json'), 'utf8')).events;
const said = (hhmmss) => REPLAY.find((e) => e.kind === 'turn' && e.ts.slice(11, 19) === hhmmss).text;
const BRIEF = said('15:07:20'); // the 124-second turn that ends by asking Alpha
const PIECES = REPLAY.filter((e) => e.kind === 'turn' && e.ts >= '2026-12-15T15:04:36' && e.ts <= '2026-12-15T15:07:21').map((e) => e.text);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(10); } }

// the Alpha room's roster (in the shape of the call's config.json)
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Sam' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con', 'Khan', 'Kon'], voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'cedar' },
  { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', aliases: ['Alpha agent', 'the Alpha agent', 'Alfa'], runtime: 'claude-code', voice: 'coral', attached: true },
  { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex', aliases: ['Codex agent', 'OpenAI', 'Astra'], runtime: 'codex', voice: 'ash' },
];
function stub(extra = {}) {
  const events = []; const pushes = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Sam' },
    state: { counters: {} }, saveState() {}, now: () => Date.now(), live: () => true, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => { const e = { src, tag, text, data: o?.data }; events.push(e); return e; }, push: (channel, msg) => pushes.push({ channel, ...msg }), recent: events },
    inject() {}, sysItem: (x) => x, chatPost: (m) => m, tasks: { list: () => [] },
    ...extra,
  };
  return { ctx, events, pushes };
}
/** his turns into the stub's history, as onHumanTurn and the realtime logger record them */
function turns(ctx, list) { const T = Date.now() - list.length * 1000; ctx.humanTurns = list.map(([text, to], i) => ({ text, at: T + i * 1000, ...(to !== undefined ? { to } : {}) })); }

// ---------- 1. the words (pure) ----------
test('B153 (15:07:20): the brief that ends "What do you think, Alpha? Could you please create a web artifact" is Alpha\'s, though it says "move on to" on the way', () => {
  const { ctx } = stub();
  try {
    assert.equal(F.toRoom(BRIEF), true, 'the cause: "we move on to maybe the next one" reads as a call to the room');
    assert.equal(F.namedAsk(ctx, BRIEF), null, 'so the named ask found nobody, and nothing was handed');
    turns(ctx, PIECES.map((p) => [p]));
    assert.equal(F.dictation(ctx).length, PIECES.length, 'no line was heard between the pieces: one dictation');
    assert.equal(F.dictationAsk(ctx, BRIEF), 'alpha');
    // a short turn is no dictation; a dictation asking nobody, or a room call at its end, is not routed this way
    turns(ctx, [['Okay, let\'s move on to the next item. Alpha, what do you think?']]);
    assert.equal(F.dictationAsk(ctx, 'Okay, let\'s move on to the next item. Alpha, what do you think?'), null);
    turns(ctx, PIECES.map((p) => [p]).concat([['So that is the plan. Everyone, what do you think?']]));
    assert.equal(F.dictationAsk(ctx, 'So that is the plan. Everyone, what do you think?'), null);
    // a line heard between two pieces ends the dictation
    turns(ctx, PIECES.map((p) => [p]));
    F.noteHeard(ctx, ctx.humanTurns.at(-2).at + 1);
    assert.deepEqual(F.dictation(ctx).map((x) => x.text), [BRIEF]);
  } finally { F.closeFloor(ctx); }
});

test('B153: a watching agent reads his words whole: a 1,700-character turn, the ask made of it, the words that joined it', () => {
  const ts = '2026-12-15T15:07:20.166Z';
  const stt = { ts, tag: 'STT', src: 'human', text: BRIEF, data: { text: BRIEF } };
  assert.ok(feedLine(stt).length < BRIEF.length, 'the feed line cut it at 1,000 characters');
  assert.ok(watchLine(stt).endsWith('so we can align on the different features?'));
  const ask = `Sam's last words, in full:\n"${PIECES.join(' ')}"`;
  const task = { id: 't11', ask, said: [BRIEF] };
  const created = { ts, tag: 'TASK', src: 'voice', text: `t11 Conn -> Alpha: ${ask.replace(/\s+/g, ' ').slice(0, 300)} [on screen: acme-feedback/13-next]`, data: { task } };
  assert.match(watchLine(created), /could you please create a web artifact so we can align on the different features\?" \[on screen/i);
  const joined = { ts, tag: 'TASK', src: 'alpha', text: `t11 Sam went on (one task, not a new one): "${BRIEF.slice(0, 200)}"`, data: { task } };
  assert.match(watchLine(joined), /align on the different features\?"$/);
  const other = { ts, tag: 'FLOOR', src: 'alpha', text: 'Alpha holds the floor' };
  assert.equal(watchLine(other), feedLine(other));
});

test('B154 (15:07:41): "And send the full transcript of what I just said to Alpha", after asking Claude, is Claude\'s; Alpha is only its object', () => {
  const { ctx } = stub();
  try {
    const ask = said('15:07:37'); // "... Maybe Claude, if you caught it, could you please sort it?"
    assert.equal(F.turnTarget(ctx, ask), null, 'it names Alpha and Claude');
    assert.equal(F.namedAsk(ctx, ask), 'director', 'and asks Claude (realtime.mjs now records it as Claude\'s)');
    const send = said('15:07:41');
    turns(ctx, [[ask, 'director']]);
    assert.equal(F.objectAddressee(ctx, send), 'director');
    assert.equal(F.objectAddressee(ctx, said('15:08:04')), 'director', '"Can you figure out what happened and then send the full transcript to Alpha?"');
    turns(ctx, [[ask, null]]);
    assert.equal(F.objectAddressee(ctx, send), null, 'his last turns spoke to nobody: as before');
    turns(ctx, [[ask, 'director']]);
    for (const t of ['Alpha, send the transcript to Codex.', 'Over to Alpha.', 'What do you think, Alpha?', 'Send it to Alpha, Conn.', 'Send the transcript to Claude.'])
      assert.equal(F.objectAddressee(ctx, t), null, t);
    turns(ctx, [['Codex, check the numbers.', 'codex']]);
    assert.equal(F.objectAddressee(ctx, 'Then show the table to Alpha.'), 'codex');
  } finally { F.closeFloor(ctx); }
});

test('B154 (a): a floor handed over and not used goes back quietly while its answer is prepared; a line, a request or a tour keeps it', async () => {
  const open = [{ id: 't11', to: 'alpha', floor: { by: 'voice' }, status: 'queued', created: new Date().toISOString() }];
  const mk = () => stub({ unusedFloorMs: 60, firstLineMs: 60_000, tasks: { list: () => open } });
  // unused: released, with no word to the host (its answer asks for the floor when it is ready)
  let { ctx, events } = mk();
  try {
    F.giveFloor(ctx, 'alpha', { by: 'voice', why: 'Sam asked Alpha' });
    await until(() => !ctx.floor, 1000);
    assert.match(events.find((e) => e.data?.kind === 'released').text, /not used within \d+ s/);
  } finally { F.closeFloor(ctx); }
  // a line said, a floor.request by the holder, its own tour: kept
  for (const use of [(c) => F.onClipIssued(c, 'alpha', '/audio/x.mp3', 'Yes, I think that is the right shape.'), (c) => F.requestFloor(c, 'alpha'), (c) => { c.walk = { state: () => ({ by: 'alpha', status: 'waiting' }) }; }]) {
    ({ ctx } = mk());
    try {
      F.giveFloor(ctx, 'alpha', { by: 'voice', why: 'Sam asked Alpha' });
      use(ctx);
      await sleep(150);
      assert.equal(ctx.floor?.to, 'alpha');
    } finally { F.closeFloor(ctx); }
  }
  // nothing being prepared for it: B7's deadline decides (and tells the host), not this one
  ({ ctx } = stub({ unusedFloorMs: 60, firstLineMs: 60_000 }));
  try {
    F.giveFloor(ctx, 'alpha', { by: 'voice', why: 'Sam asked Alpha' });
    await sleep(150);
    assert.equal(ctx.floor?.to, 'alpha');
  } finally { F.closeFloor(ctx); }
});

test('B154 (b): the director\'s queued answer is not held "until his last words are answered" when his last words are for the director', () => {
  const run = (history, text) => {
    const { ctx, events } = stub();
    try {
      ctx.humanTurns = history.map(([t, to], i) => ({ text: t, at: Date.now() - 5000 + i, to }));
      const id = F.oweAnswer(ctx, 'director', 'a question', 't14');
      ctx.humanTalkingAt = Date.now(); // he is talking: the line waits for the floor
      F.requestFloor(ctx, 'director', { line: 'Yes, that is safe: type slash model in Alpha\'s terminal.', answers: id });
      F.onHumanTurn(ctx, text);
      const r = (ctx.floorRequests || []).find((x) => x.who === 'director');
      return { yielded: events.some((e) => e.data?.kind === 'yield'), after: r?.after || 0, named: ctx.namedTurn?.ids || [] };
    } finally { F.closeFloor(ctx); }
  };
  // 15:09:58: "Something to own right now." goes on with "Claude, I just asked a question. Can you please answer?"
  let r = run([[said('15:09:56'), 'director']], said('15:09:58'));
  assert.equal(r.yielded, false); assert.equal(r.after, 0);
  // 15:09:03: "... the Alpha Sandbox session?" goes on with "Claude, I have a quick question for you."; Alpha Sandbox is no call
  r = run([[said('15:08:48'), 'director']], said('15:09:03'));
  assert.equal(r.yielded, false); assert.deepEqual(r.named, [], 'Alpha Sandbox names no agent to wait for');
  // his words for someone else still go first (B88)
  r = run([[said('15:08:48'), 'director']], 'Codex, what do you think about the budget?');
  assert.equal(r.yielded, true); assert.ok(r.after > 0);
});

test('B153 review: pieces in the order he said them; a call to the host in the turn keeps it the host\'s', () => {
  const { ctx } = stub();
  try {
    const T = Date.now();
    // the second piece's transcript landed first; the first piece's speech followed a long silence (Infinity: the first sound)
    ctx.humanTurns = [
      { text: 'Before.', at: T - 9000, start: T - 9500, gap: 60_000 },
      { text: 'and second', at: T - 3000, start: T - 4000, gap: 300 },
      { text: 'First piece,', at: T - 2500, start: T - 6000, gap: Infinity },
      { text: 'third and last. Alpha, could you put it together?', at: T - 1000, start: T - 2000, gap: 400 },
    ];
    assert.deepEqual(F.dictation(ctx).map((x) => x.text), ['First piece,', 'and second', 'third and last. Alpha, could you put it together?']);
    // "Conn, this one is for you." in the same turn: the tail's other agent does not take it from the host
    const t = 'Conn, this one is for you. We need some new buttons. Alpha is busy today. Could you summarize this for me?';
    ctx.humanTurns = [{ text: 'So here is the thing about the buttons.', at: T - 2000 }, { text: t, at: T }];
    assert.equal(F.dictationAsk(ctx, t), null);
  } finally { F.closeFloor(ctx); }
});

test('B154 review: a transfer needs a real ask; its addressee holds the floor\'s priority; a product mention keeps the history\'s addressee', () => {
  const { ctx, events } = stub();
  try {
    turns(ctx, [['Claude, check the schedule.', 'director']]);
    for (const x of ['I promised to send my notes to Alpha.', "Don't send it to Alpha.", 'We never share the deck with Alpha.']) assert.equal(F.objectAddressee(ctx, x), null, x);
    assert.equal(F.objectAddressee(ctx, 'And send it to Alpha.'), 'director');
    // Claude's queued answer neither yields nor waits for Alpha, who was only where it goes
    const id = F.oweAnswer(ctx, 'director', 'check the schedule', 't3');
    ctx.humanTalkingAt = Date.now();
    F.requestFloor(ctx, 'director', { line: 'The schedule holds.', answers: id });
    F.onHumanTurn(ctx, 'And send it to Alpha.', { to: 'director' });
    assert.ok(!events.some((e) => e.data?.kind === 'yield'));
    assert.deepEqual(ctx.namedTurn?.ids, ['director']);
    assert.deepEqual(F.namedWaiting(ctx), ['director']);
    // 15:08:48 then 15:09:03: the Alpha Sandbox question records Claude, so "send it to Codex" after it is Claude's
    turns(ctx, [[said('15:08:48'), 'director'], [said('15:09:03')]]);
    assert.equal(F.turnTarget(ctx, said('15:09:03')), 'alpha', 'by name alone it was Alpha');
    const to = F.agentTarget(ctx, said('15:09:03'), F.turnTarget(ctx, said('15:09:03')));
    assert.equal(to, 'director');
    F.noteTurnTarget(ctx, said('15:09:03'), to);
    assert.equal(F.objectAddressee(ctx, 'And send it to Codex.'), 'director');
  } finally { F.closeFloor(ctx); }
});

test('B154 review: after an unused floor goes back, the no-answer deadline still runs for a task nobody accepts', async () => {
  const open = [{ id: 't11', to: 'alpha', floor: { by: 'voice' }, status: 'queued', created: new Date().toISOString() }];
  const injects = [];
  let { ctx } = stub({ unusedFloorMs: 40, firstLineMs: 120, config: { participants: PEOPLE.map((p) => ({ ...p })), tasks: { attach_ms: 100 } }, tasks: { list: () => open }, inject: (x) => injects.push(x) });
  try {
    F.giveFloor(ctx, 'alpha', { by: 'voice', why: 'Sam asked Alpha' });
    await until(() => !ctx.floor, 1000);
    assert.equal(injects.length, 0, 'released quietly while its answer may still come');
    await until(() => injects.some((x) => /Alpha was handed the floor \d+ s ago and has not started speaking/.test(x) && /not answering right now/.test(x)), 2000);
  } finally { F.closeFloor(ctx); }
  // it spoke after the release: nobody is told anything
  injects.length = 0;
  open[0].created = new Date().toISOString();
  ({ ctx } = stub({ unusedFloorMs: 40, firstLineMs: 120, config: { participants: PEOPLE.map((p) => ({ ...p })), tasks: { attach_ms: 100 } }, tasks: { list: () => open }, inject: (x) => injects.push(x) }));
  try {
    F.giveFloor(ctx, 'alpha', { by: 'voice', why: 'Sam asked Alpha' });
    await until(() => !ctx.floor, 1000);
    ctx.lastSpoken = { who: 'alpha', at: Date.now() };
    await sleep(600);
    assert.equal(injects.length, 0);
  } finally { F.closeFloor(ctx); }
});

// ---------- 2. a real room, replaying the call ----------
let S; let BASE; let PORT; let LEASE = null;
async function req(method, p, { body, origin, headers = {} } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(origin ? { Origin: origin } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const APP = () => `http://127.0.0.1:${PORT}`;
const call = (name, args = {}, { app = false, by } = {}) => req('POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, origin: app ? APP() : undefined, headers: app && LEASE ? { 'x-conn-lease': LEASE } : {} });
const doit = async (name, args = {}, o = {}) => { const r = await call(name, args, o); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body; };
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-b153' }, { app: true, by: 'human' })).lease);
const rt = async (evs) => req('POST', '/api/rt', { body: { events: evs }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const seqNow = () => S.ctx.bus.recent.at(-1)?.seq || 0;
const alphaHere = () => doit('director.ping', { watch: true }, { by: 'alpha' }); // its live session's watch heartbeat (B38)
/** the call's events from..to (UTC hh:mm:ss.mmm), in order, a few ms apart: his speech and turns, and the lines heard */
async function replay(from, to, { skip = () => false } = {}) {
  for (const e of REPLAY.filter((x) => x.ts.slice(11, 23) >= from && x.ts.slice(11, 23) <= to && !skip(x))) {
    if (e.kind === 'start') await rt([{ type: 'input_audio_buffer.speech_started', item_id: e.item }]);
    else if (e.kind === 'stop') await rt([{ type: 'input_audio_buffer.speech_stopped', item_id: e.item }]);
    else if (e.kind === 'turn') await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: e.item, transcript: e.text, usage: { type: 'duration', seconds: 2 } }]);
    else if (e.kind === 'heard') F.noteHeard(S.ctx);
    await sleep(8);
  }
}

before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Alpha room', room: { ack: false }, runtimes_allowed: ['claude-code', 'codex'], meeting: { agenda_follow: false }, participants: PEOPLE }));
  for (let i = 0; i < 10; i++) {
    PORT = 4890 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
  await doit('director.ping', { watch: true });
  await alphaHere();
  Object.assign(S.ctx, { clipWaitMs: 1500, holdingMs: 60_000, firstLineMs: 60_000, unusedFloorMs: 400, paintMs: 0 });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

// (15:07:18: a 2 s sound of his began before the brief's transcript landed, which made it late; a late transcript routes
// nothing (review round), so the replay of the routing leaves that sound out; the last test keeps it)
const STRAY = (e) => e.kind === 'start' && /^app_/.test(e.item || '');
test('B153 + B154 replay (15:04:23 to 15:07:41): Alpha gets the whole brief; its unused floor comes back; "send the full transcript to Alpha" is Claude\'s', async () => {
  const mark = seqNow();
  await replay('15:04:23.000', '15:07:20.200', { skip: STRAY });
  // the brief's last turn asked Alpha: the room handed it the floor, its task carrying every piece in full
  const t11 = await until(() => S.ctx.tasks.list().find((t) => t.to === 'alpha' && t.floor && t.said), 3000);
  for (const p of PIECES) assert.ok(t11.ask.includes(p), `the ask carries "${p.slice(0, 40)}"`);
  assert.match(t11.ask, /one dictation in 7 pieces/);
  assert.doesNotMatch(t11.ask, /last 4 turns/);
  assert.match(t11.ask, /handed you the floor: Sam asked Alpha: "\.\.\..*create a web artifact so we can align on the different features\?"/, 'the reason quotes the ask at its end');
  assert.ok(events('STEER', (e) => e.seq > mark && /room handed Alpha the floor/.test(e.text)).length, 'the host is told to say nothing');
  assert.equal(S.ctx.floor?.to, 'alpha');
  // B154 (a): Alpha's session does not use the floor (it accepted 23 s later on the call): it comes back, quietly
  await until(() => !S.ctx.floor, 3000);
  assert.ok(events('FLOOR', (e) => e.seq > mark && e.data?.kind === 'released' && /not used within/.test(e.text)).length);
  assert.ok(['queued', 'accepted'].includes(S.ctx.tasks.get(t11.id).status), 'its task stays open: its answer asks for the floor when ready');
  // his words are in it as his (the rest of his ask joins it in full, "Sam went on")
  assert.deepEqual(t11.said, [PIECES.join(' ')]);
  // 15:07:36 to 15:07:41: "... Maybe Claude, could you please sort it?" (its transcript late: a new turn had begun), then
  // "And send the full transcript of what I just said to Alpha."
  const hands = events('STEER', (e) => /room handed Alpha the floor/.test(e.text)).length;
  const alphaTasks = S.ctx.tasks.list().filter((t) => t.to === 'alpha').length;
  await replay('15:07:20.300', '15:07:41.950');
  const mine = await until(() => S.ctx.tasks.list().find((t) => t.to === 'director' && /send the full transcript/.test(t.ask)), 3000);
  assert.ok(mine, 'Claude\'s task');
  assert.equal(events('STEER', (e) => /room handed Alpha the floor/.test(e.text)).length, hands, 'no floor handed to Alpha for it');
  assert.equal(S.ctx.tasks.list().filter((t) => t.to === 'alpha').length, alphaTasks, 'no new task for Alpha');
  assert.notEqual(S.ctx.floor?.to, 'alpha');
});

const calm = async () => {
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {});
  F.releaseFloor(S.ctx, 'test');
  Object.assign(S.ctx, { floorRequests: [], humanTurns: [], dropReply: null, humanTalkingAt: 0, namedTurn: null, steeredFrom: 0, lastSpoken: null, steeredTurn: null, heardAt: [] });
  S.ctx.owed?.clear(); S.ctx.liveClips?.clear();
  await alphaHere();
};

test('B153: the rest of his ask, after the room handed the brief to Alpha, joins Alpha\'s task in full ("Sam went on"), never cut at 600 characters', async () => {
  await calm();
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'b153_a' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'b153_a' }, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'b153_a', transcript: BRIEF }]);
  const t = await until(() => S.ctx.tasks.list({ open: true }).find((x) => x.to === 'alpha' && x.floor && x.said), 3000);
  assert.deepEqual(t.said, [BRIEF], 'his words are in it as his');
  // (the words go on: "and what to really focus on" reads as a new question to goesOn, so a plain continuation)
  const more = `plus the sales map, ${'with the progress of each shop over the season, the helper chat and its gentle nudges, the shared link that suppliers open without an account, '.repeat(5)}all in one easy format.`;
  assert.ok(more.length > 600);
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'b153_b' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'b153_b' }, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'b153_b', transcript: more }]);
  await until(() => S.ctx.tasks.get(t.id).said?.length === 2, 3000);
  assert.equal(S.ctx.tasks.get(t.id).said[1], more, 'whole');
  assert.ok(S.ctx.tasks.get(t.id).ask.includes(more));
  assert.equal(S.ctx.tasks.list().filter((x) => x.to === 'alpha' && x.id !== t.id && x.status !== 'cancelled' && Date.parse(x.created) >= Date.parse(t.created)).length, 0, 'one task');
});

test('B154 (b) replay (15:09:52 to 15:10:01): the director\'s answer, queued behind a busy floor, is never held by "Claude, I just asked a question" or "Something to own right now."', async () => {
  await calm();
  F.giveFloor(S.ctx, 'alpha', { by: 'alpha', why: 'its own lines' }); // the floor is busy (Alpha holds it, as on the call)
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'b154_q' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'b154_q' }, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'b154_q', transcript: said('15:09:28') }]);
  const t14 = await until(() => S.ctx.tasks.list({ open: true }).find((t) => t.to === 'director' && /hear me out/.test(t.ask)), 3000);
  const r = await doit('room.say', { text: 'Yes, I\'m here. And on your model question: yes, change it with slash model in Alpha\'s terminal.', task: t14.id }, { by: 'director' });
  assert.equal(r.spoken, false, 'queued behind Alpha');
  const queued = () => (S.ctx.floorRequests || []).find((x) => x.who === 'director');
  assert.ok(queued()?.answers.includes(t14.id), 'an answer he waits for');
  const mark = seqNow();
  await replay('15:09:52.000', '15:09:58.700');
  assert.equal(events('FLOOR', (e) => e.seq > mark && e.data?.kind === 'yield').length, 0, 'no "waits until his last words are answered"');
  assert.ok(queued() && !(queued().after > Date.now()), 'still in line, not pushed back');
  F.releaseFloor(S.ctx, 'Alpha is done');
  await replay('15:10:01.000', '15:10:02.000'); // he stops: the director's answer plays
  await until(() => events('VOICE', (e) => e.seq > mark && e.src === 'director' && e.data?.answers === t14.id).length, 4000);
});

test('B153 review: a room-made hand-off holds his words from its first snapshot: words said while it is still being made join it', async () => {
  await calm();
  const keep = S.ctx.screenContext; let asked = 0;
  S.ctx.screenContext = async () => { asked += 1; await sleep(400); return null; };
  try {
    await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'b153_s1' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'b153_s1' }, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'b153_s1', transcript: 'What do you think about this slide, Alpha?' }]);
    const t = await until(() => S.ctx.tasks.list({ open: true }).find((x) => x.to === 'alpha' && x.floor), 3000);
    assert.deepEqual(t.said, ['What do you think about this slide, Alpha?'], 'before the screen is read');
    await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'b153_s2' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'b153_s2' }, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'b153_s2', transcript: 'plus the new cards for customers' }]);
    await until(() => S.ctx.tasks.get(t.id).said?.length === 2, 3000);
    assert.ok(asked > 0, 'the hand-off waited for the screen');
    await sleep(500);
    assert.match(S.ctx.tasks.get(t.id).ask, /plus the new cards for customers/);
  } finally { S.ctx.screenContext = keep; }
});

test('B153 review: a muted or stopped host reply does not end a dictation; one he heard does', async () => {
  await calm();
  const n = () => (S.ctx.heardAt || []).length;
  const before = n();
  await rt([{ type: 'response.created', response: { id: 'r_b153_m' } }, { type: 'output_audio_buffer.started' }, { type: 'conn.preempt', response_id: 'r_b153_m', why: 'filler', said: 'Let me think.' },
    { type: 'response.output_audio_transcript.done', response_id: 'r_b153_m', item_id: 'it_b153_m', transcript: 'Let me think.' }, { type: 'output_audio_buffer.stopped' }, { type: 'response.done', response: { id: 'r_b153_m', status: 'completed' } }]);
  assert.equal(n(), before, 'muted');
  await rt([{ type: 'response.created', response: { id: 'r_b153_h' } }, { type: 'output_audio_buffer.started' },
    { type: 'response.output_audio_transcript.done', response_id: 'r_b153_h', item_id: 'it_b153_h', transcript: 'The budget is twelve thousand.' }, { type: 'output_audio_buffer.stopped' }, { type: 'response.done', response: { id: 'r_b153_h', status: 'completed' } }]);
  assert.equal(n(), before + 1, 'heard');
});

test('B153 review: watch prints his words from the payload (past the event\'s 4,000 characters) and a preview cut at a space', () => {
  const long = `${'and then the customers see the cards '.repeat(180)}the very end.`;
  assert.ok(long.length > 6000);
  S.ctx.bus.emit('human', 'STT', long, { data: { text: long } });
  assert.ok(watchLine(S.ctx.bus.recent.at(-1)).endsWith('the very end.'));
  const unsure = 'Hello there.';
  S.ctx.bus.emit('human', 'STT', `(most likely an agent's own line heard back through the speakers, not a request) ${unsure}`, { data: { text: unsure, unsure: true } });
  assert.match(watchLine(S.ctx.bus.recent.at(-1)), /\(most likely an agent's own line .*\) Hello there\.$/);
  const ask = `${'word '.repeat(1200)}end.`;
  S.ctx.bus.emit('voice', 'TASK', `t99 Conn -> Alpha: ${ask.replace(/\s+/g, ' ').slice(0, 300)}`, { data: { task: { id: 't99', ask } } });
  assert.ok(watchLine(S.ctx.bus.recent.at(-1)).endsWith('word end.'));
});

test('B153 (review round): a late transcript routes nothing, as before: the call\'s 15:07:18 sound left the brief unrouted', async () => {
  await calm();
  const had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await replay('15:04:23.000', '15:07:20.200');
  await sleep(300);
  assert.notEqual(S.ctx.turns.latest, 'item_EvONXGZwOSIIRLQpbro5J', 'its transcript was late');
  assert.equal(S.ctx.tasks.list().filter((t) => !had.has(t.id) && t.to === 'alpha').length, 0);
});
