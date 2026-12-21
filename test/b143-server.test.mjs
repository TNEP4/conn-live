// B143 and B144, the server's half (the app's is test/b143-quiet.test.mjs): a named ask is handed to its agent silently,
// a dropped host reply tells the app the turn was not the host's (naming that turn), and "guys" addresses every agent.
// (B144's round of turns was taken out after the review: back in the backlog.) Real timers: no scheduler fixture here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const F = await import('../server/floor.mjs');

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Sam' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con'], voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'cedar' },
  { id: 'wedding', kind: 'agent', mode: 'job', name: 'Wedding', aliases: ['the wedding agent'], voice: 'coral' },
  { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex', voice: 'ash' },
];
function stub() {
  const events = []; const injects = []; const pushes = []; const hands = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Sam' },
    state: { counters: {} }, saveState() {}, now: () => Date.now(), live: () => true, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => { const e = { src, tag, text, data: o?.data }; events.push(e); return e; }, push: (channel, msg) => pushes.push({ channel, ...msg }), recent: events },
    inject: (item, respond, o) => injects.push({ text: item, respond, ...o }), sysItem: (x) => x, chatPost: (m) => m,
  };
  ctx.handFloor = async (to, why) => { hands.push({ to, why }); F.giveFloor(ctx, to, { by: 'voice', why }); return { ok: true }; };
  return { ctx, events, injects, pushes, hands };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('B143: the room hands a named ask to its agent silently; a remark, the wedding page or a turn to the host is no hand-off', () => {
  const { ctx } = stub();
  assert.equal(F.namedAsk(ctx, "What about Codex? What's going on, Codex?"), 'codex');
  assert.equal(F.namedAsk(ctx, 'Please focus on the different sections, Claude.'), 'director');
  assert.equal(F.namedAsk(ctx, 'Not you, Conn. Claude, what do you think?'), 'director');
  assert.equal(F.namedAsk(ctx, 'Could the wedding agent show the home page?'), 'wedding');
  for (const t of ['I was talking to Codex.', 'Should we ask the wedding to go through a presentation?', 'What does the wedding page look like?', 'Conn, ask Codex what it thinks?', 'Everyone, what do you think?', 'Claude and Codex, what do you think?']) assert.equal(F.namedAsk(ctx, t), null, t);
});

test('B143: dropping the host\'s reply tells the app the turn was not the host\'s', () => {
  const { ctx, pushes } = stub();
  try {
    F.dropReply(ctx, 'Sam was talking to Claude');
    assert.ok(pushes.some((p) => p.channel === 'floor' && p.kind === 'not_yours' && p.why === 'Sam was talking to Claude' && !('item' in p)), 'a typed turn names none');
    ctx.turnItem = 'item_7'; // the realtime logger routing that spoken turn
    F.dropReply(ctx, 'Sam was talking to Codex');
    assert.equal(pushes.at(-1).item, 'item_7', 'the push names the turn it routes');
  } finally { F.closeFloor(ctx); }
});

test('B144 (kept part): "guys", "everyone", "all of you" address every agent, so their room.say is spoken', () => {
  const { ctx } = stub();
  try {
    assert.ok(!F.addressedRecently(ctx, 'codex'));
    F.onHumanTurn(ctx, 'Hey guys, what do you think of the page?');
    for (const id of ['director', 'wedding', 'codex']) assert.ok(F.addressedRecently(ctx, id), id);
  } finally { F.closeFloor(ctx); }
});

// the realtime logger's own routing of a spoken turn, on a stub room
async function logTurn(text, { floor = null, item = 'i1' } = {}) {
  const { createRealtimeLogger } = await import('../server/realtime.mjs');
  const { ctx, pushes, hands } = stub();
  Object.assign(ctx, {
    floor, transcribe: () => ({ time: '', name: 'Sam' }), turns: { human() {}, starts: new Map(), latest: item },
    config: { ...ctx.config, transcription: {} }, tasks: { created: [], async create(t) { this.created.push(t); return { task: { id: 't1' } }; }, async goOn() {}, continues: () => null, list: () => [] },
  });
  ctx.bus.span = () => ({}); ctx.bus.turn = { id: 't', t0: 0 }; ctx.bus.newTurn = () => {};
  ctx.handFloor = async (to, why) => { hands.push({ to, why }); return { ok: true }; };
  try {
    createRealtimeLogger(ctx).onEvent({ type: 'conversation.item.input_audio_transcription.completed', event_id: `e_${item}_${text.length}`, item_id: item, transcript: text }, 'voice');
    await sleep(20);
  } finally { F.closeFloor(ctx); }
  return { ctx, pushes: pushes.filter((p) => p.channel === 'floor' && p.kind === 'not_yours'), hands, tasks: ctx.tasks.created };
}

test('B143 review: a new question to an agent saying a one-line answer reaches it; a joint ask and another turn are left to the host', async () => {
  // Codex is saying a one-line answer (an automatic floor): his new question is a new ask, handed by the room
  let r = await logTurn('What do you think about the budget, Codex?', { floor: { to: 'codex', auto: true, since: Date.now(), clips: new Set() } });
  assert.deepEqual(r.hands.map((h) => h.to), ['codex']);
  assert.deepEqual(r.pushes.map((p) => p.item), ['i1'], 'not_yours names the turn it routes');
  // a joint ask has no single route: nobody hands it, the app asks the host (quietTurn null), which coordinates it
  r = await logTurn('Can Codex and Claude compare their notes?');
  assert.equal(r.hands.length, 0); assert.equal(r.pushes.length, 0); assert.equal(r.tasks.length, 0);
  const L = await import('../app/src/lib/voice/logic.ts');
  const who = { host: ['Conn'], others: [['Claude'], ['Wedding', 'the wedding agent'], ['Codex']], all: ['Claude', 'Wedding', 'the wedding agent', 'Codex', 'Echo'] };
  assert.equal(L.quietTurn('Can Codex and Claude compare their notes?', who), null);
  assert.equal(L.quietTurn('Echo, what do you think?', who), null, 'another voice (not an agent the room routes to) stays the host\'s');
  assert.equal(L.quietTurn('Codex, what do you think?', who), 'others');
  // a direct request makes its task and names its turn
  r = await logTurn('Codex, check the dates.');
  assert.equal(r.tasks.length, 1); assert.deepEqual(r.pushes.map((p) => p.item), ['i1']);
});

test('B143 with B145: a bare name still summons, a reply to the agent that just spoke still goes to it, and Conn is told it is not its turn on both', async () => {
  const L = await import('../app/src/lib/voice/logic.ts');
  const who = { host: ['Conn', 'Con'], others: [['Claude'], ['Wedding', 'the wedding agent'], ['Codex']] };
  for (const t of ['Codex.', 'Hey Codex, you there?']) assert.equal(L.quietTurn(t, who), 'others', `the app asks Conn for nothing: ${t}`);
  // a bare name: the room's summons, never the named-ask hand-off as well
  let { ctx, pushes, hands } = stub();
  try {
    assert.equal(F.summoned(ctx, 'Codex.'), 'codex');
    F.roomHand(ctx, 'codex', 'Sam called Codex', { summons: true }); await sleep(20);
    assert.deepEqual(hands.map((h) => h.to), ['codex']);
    assert.ok(pushes.some((p) => p.channel === 'floor' && p.kind === 'not_yours'), 'Conn: not yours');
  } finally { F.closeFloor(ctx); }
  // a reply, naming nobody, to the agent that just spoke: handed to it by the room, and Conn told
  ({ ctx, pushes, hands } = stub());
  try {
    ctx.lastSpoken = { who: 'codex', at: Date.now() - 2000 };
    const r = F.steerToAddressee(ctx, 'codex', 'Actually we should have designed this frame to work on the phone.');
    assert.equal(r?.room, true); await sleep(20);
    assert.deepEqual(hands.map((h) => h.to), ['codex']);
    assert.ok(pushes.some((p) => p.channel === 'floor' && p.kind === 'not_yours'));
  } finally { F.closeFloor(ctx); }
  // the realtime logger: a bare name is the summons only, never also a named ask (one hand-off)
  const r = await logTurn('Codex.');
  assert.deepEqual(r.hands.map((h) => h.to), ['codex']);
  assert.deepEqual(r.pushes.map((p) => p.item), ['i1']);
  const index = fs.readFileSync(path.join(ROOT, 'app/src/lib/voice/index.ts'), 'utf8');
  assert.match(index, /scheduler\.notYours\(msg\.why \|\| "", msg\.item\)/);
});
