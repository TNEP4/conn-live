// B157 and B158 (15 Dec, the Alpha room): Conn was still heard where nobody needed it, and "live agent" was not its name.
// - holding lines over the agent's own work: "Alpha is presenting Ben's feedback." (14:54:20, 15:01:10, 15:07:46),
//   "Alpha is still presenting Ben's feedback, about 2 minutes in." (15:02:31), "Alpha is shooting the phone frames."
//   (15:12:17): a holding line now only answers his own "what's going on?" or an ask nobody acknowledged after a long
//   silence; never while the agent presents, holds the floor, or was just heard (server/holding.mjs)
// - "All set, the agenda is closed again. Back to Alpha." (15:00:21) after a muted filler: the agenda shown or closed
//   again once agreed is a screen change, its own answer (actions.mjs agenda.show `no_reply`, scheduler.ts quietTool)
// - "Use conversation starters as the name... If you want, we can also note a rationale" (14:57:04) after Alpha's own
//   "Noted: conversation starters is the name.": the host's note of a turn that was another agent's says nothing after
//   it (floor.mjs turnFor, the record_note `no_reply`)
// - "I can't change your Mac's audio device from here" + a checklist (16:25:04): muted, and asked again to hand it to
//   the director silently (logic.ts cantOpener, CANT_STEER)
// - B158: "Live agent, can you please show the agenda again while we wait for Alpha to be ready?" (14:59:53) went to
//   the paused presenter: "live agent", "the live agent" and "Con" are the host's names (config.mjs HOST_ALIASES)
// Made-up names and asks below (Fennel, a garden deck); the call's own lines are quoted in the comments only. The app's
// half (no line after a quiet tool, "I can't" handed over) is test/b157-app.test.mjs: its fixture mocks the timers.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { createHolding, SILENT_ASK_MS, JUST_SPOKE_MS } = await import('../server/holding.mjs');
const F = await import('../server/floor.mjs');
const { buildConfig, HOST_ALIASES } = await import('../server/config.mjs');
const { REGISTRY } = await import('../server/actions.mjs');
const L = await import('../app/src/lib/voice/logic.ts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(10); } }
const ago = (ms) => new Date(Date.now() - ms).toISOString();

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Sam' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', aliases: ['Con', ...HOST_ALIASES], voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'cedar' },
  { id: 'fennel', kind: 'agent', mode: 'job', name: 'Fennel', voice: 'coral' },
];
function stub(extra = {}) {
  const events = []; const taps = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })), outputs: { notes: 'notes.md' } }, directorId: 'director', humanId: 'human', names: { human: 'Sam', voice: 'Conn', director: 'Claude' },
    state: { counters: {} }, saveState() {}, now: () => Date.now(), live: () => true, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => { const e = { src, tag, text, data: o?.data, ts: new Date().toISOString() }; events.push(e); for (const f of taps) f(e); return e; }, push() {}, onEmit: (f) => taps.push(f), recent: events },
    chatPost: (m) => m, holdingMs: 30, holdingNoteMs: 60, holdingSilentMs: 200,
    ...extra,
  };
  return { ctx, events };
}
/** A holding module on a stub room: Fennel's open ask t1, its own doing note set a minute before the turn. */
function holdingRoom({ task = { status: 'queued' }, walk = null, floor = null, spokeAgo = null, note = 'shooting the phone frames' } = {}) {
  const statuses = { fennel: { state: 'writing', note, at: ago(60_000), by: 'fennel' } };
  const tasks = [{ id: 't1', to: 'fennel', from: 'human', created: new Date(Date.now() + 5).toISOString(), ...task }];
  const r = stub({ walk: walk ? { state: () => walk } : undefined, floor, tasks: { list: ({ open } = {}) => tasks.filter((x) => !open || ['queued', 'accepted', 'working'].includes(x.status)) },
    memory: { info: () => ({ statuses, director: null }), setDirector: (st, by) => { statuses[by] = { ...st, at: new Date().toISOString() }; } } });
  if (spokeAgo != null) r.events.push({ src: 'fennel', tag: 'VOICE', text: 'The orchard page is next.', ts: ago(spokeAgo) });
  const said = [];
  const h = createHolding(r.ctx, { say: (by, text) => said.push(text) });
  return { ...r, h, said, tasks, statuses, quiet: () => r.events.find((e) => e.tag === 'HOLDING' && e.data?.silent) };
}

// ---------- 1. holding lines ----------
test('B157: the waits: a long silence for an ask nobody acknowledged, and the agent heard just before needs no line', () => {
  assert.equal(SILENT_ASK_MS, 20_000);
  assert.equal(JUST_SPOKE_MS, 30_000);
});

test('B157: no holding line while the agent presents a tour (paused too), holds or asks for the floor, or was just heard', async () => {
  // 14:54:20, 15:01:10, 15:02:31, 15:12:17: Alpha's tour paused for his question
  for (const status of ['paused', 'waiting', 'playing']) {
    const x = holdingRoom({ walk: { id: 'w1', by: 'fennel', status } });
    x.h.onTurn('Fennel, can you explain your last sentence?');
    assert.equal((await until(x.quiet)).data.why, 'presenting', status);
    await sleep(300); assert.deepEqual(x.said, []);
  }
  // a tour that ended is no reason (the long silence still applies)
  const done = holdingRoom({ walk: { id: 'w1', by: 'fennel', status: 'done' } });
  done.h.onTurn('Fennel, can you explain your last sentence?');
  await until(() => done.said.length);
  assert.deepEqual(done.said, ['Fennel is shooting the phone frames.']);
  // 15:07:46, 15:40:42: the floor handed to Alpha
  let x = holdingRoom({ floor: { to: 'fennel' } });
  x.h.onTurn('And send the whole of what I just said to Fennel.');
  assert.equal((await until(x.quiet)).data.why, 'floor');
  x = holdingRoom();
  x.ctx.floorRequests = [{ who: 'fennel' }];
  x.h.onTurn('Fennel, go on.');
  assert.equal((await until(x.quiet)).data.why, 'floor');
  // heard 10 s before his turn; 2 minutes before is not "just"
  x = holdingRoom({ spokeAgo: 10_000 });
  x.h.onTurn('Fennel, what about the gate?');
  assert.equal((await until(x.quiet)).data.why, 'just_spoke');
  x = holdingRoom({ spokeAgo: 120_000 });
  x.h.onTurn('Fennel, what about the gate?');
  await until(() => x.said.length);
  assert.deepEqual(x.said, ['Fennel is shooting the phone frames.']);
});

test('B157: an ask the agent accepted, or answered with a status of its own, gets no line; one nobody acknowledged waits for the long silence', async () => {
  // 14:54:19: t6 accepted by Alpha a second before the line
  let x = holdingRoom();
  const t0 = Date.now();
  x.h.onTurn('Fennel, walk us through the garden deck.');
  await sleep(80); x.tasks[0].status = 'accepted'; x.tasks[0].auto = false;
  assert.equal((await until(x.quiet)).data.why, 'acknowledged');
  await sleep(300); assert.deepEqual(x.said, []);
  // its own status, set since his turn (B44): on its orb, nothing said
  x = holdingRoom();
  x.h.onTurn('Fennel, sketch the gate?');
  await sleep(60); x.statuses.fennel = { state: 'writing', note: 'sketching the gate', at: new Date().toISOString(), by: 'fennel' };
  assert.equal((await until(x.quiet)).data.why, 'acknowledged');
  // nobody acknowledged it (queued, or accepted by the room on arrival): its doing note, after the long silence only
  for (const task of [{ status: 'queued' }, { status: 'accepted', auto: true }]) {
    x = holdingRoom({ task });
    const at = Date.now();
    x.h.onTurn('Fennel, what is missing on the orchard page?');
    await sleep(100); assert.deepEqual(x.said, [], 'not at 5 s any more');
    assert.equal(x.statuses.fennel.note, 'shooting the phone frames', 'its own busy status stays on its orb');
    await until(() => x.said.length);
    assert.ok(Date.now() - at >= 200, 'after the long silence');
    assert.deepEqual(x.said, ['Fennel is shooting the phone frames.']);
  }
  assert.ok(Date.now() - t0 > 0);
});

test('B157: his own "what\'s going on?" is still answered from the status (B129), during the agent\'s tour too', async () => {
  const x = holdingRoom({ walk: { id: 'w1', by: 'fennel', status: 'paused' }, note: 'presenting the garden deck', task: { status: 'accepted', auto: false, created: ago(130_000), title: 'The garden deck' } });
  x.statuses.fennel.at = ago(125_000);
  assert.equal(x.h.progress("Fennel, what's going on?", 'fennel'), true);
  await until(() => x.said.length);
  assert.deepEqual(x.said, ['Fennel is still presenting the garden deck, about 2 minutes in.']);
});

// ---------- 2. the agenda again, a note of another agent's turn: the tool's result is the answer ----------
function actionRoom({ items = [{ id: 1, text: 'Garden deck', status: 'next' }] } = {}) {
  const r = stub();
  const layouts = [];
  Object.assign(r.ctx, {
    agenda: { list: () => items, find: (n) => items.find((it) => it.id === Number(n)) },
    view: { get: () => ({}), setAgenda: async (open, by, reason) => { layouts.push([open, reason]); return { ok: true, applied: true }; } },
    upsertNote: async () => true, walk: { state: () => null },
  });
  return { ...r, layouts };
}
const run = (ctx, name, args, call = { channel: 'voice', by: 'voice', kind: 'voice' }) => REGISTRY.get(name).handler(ctx, args, call);

test('B157: the agenda shown or closed again once agreed is a screen change: no line after it; the opening still goes on', async () => {
  const x = actionRoom();
  let out = await run(x.ctx, 'agenda.show', { open: true });
  assert.ok(!out.no_reply, 'the opening: name the items and ask'); assert.match(out.note, /Name the items/);
  out = await run(x.ctx, 'agenda.show', { open: false });
  assert.ok(!out.no_reply, 'agreed: start the first item'); assert.match(out.note, /Start the first item/);
  // 15:00:05 to 15:00:21: shown again mid-call, then "you can close it off, Con, and now back to Alpha"
  for (const open of [true, false]) {
    out = await run(x.ctx, 'agenda.show', { open });
    assert.equal(out.no_reply, true, `open: ${open}`); assert.match(out.note, /that is the answer/);
  }
  // a room restarted mid-call: an item done says the agenda was agreed
  const y = actionRoom({ items: [{ id: 1, text: 'Garden deck', status: 'done' }, { id: 2, text: 'Orchard', status: 'now' }] });
  assert.equal((await run(y.ctx, 'agenda.show', { open: false })).no_reply, true);
});

test('B157: a turn said to the presenter of a paused tour is its own; the host\'s note of it says nothing after it', async () => {
  const x = actionRoom();
  const turn = (text, to) => { (x.ctx.humanTurns ??= []).push({ text, at: Date.now(), ...(to !== undefined ? { to } : {}) }); };
  x.ctx.walk = { state: () => ({ id: 'w1', by: 'fennel', status: 'paused' }) };
  // 14:56:34 Alpha: "Paused on slide five. Go ahead, I'm listening."; 14:56:58 his decision, no name in it
  x.ctx.bus.emit('fennel', 'VOICE', 'Paused on the orchard slide. Go ahead, I am listening.');
  await sleep(5);
  turn('I want to keep "seed swap" as the name, it is a better word than plant exchange.', null);
  assert.equal(F.turnFor(x.ctx), 'fennel');
  const out = await run(x.ctx, 'notes.record', { section: '1', text: 'Name: seed swap' });
  assert.equal(out.no_reply, true); assert.match(out.note, /talking to Fennel/);
  // the host named, the room called, or the host the last voice heard: the host's
  turn('Conn, note that seed swap is the name.', null); assert.equal(F.turnFor(x.ctx), null);
  turn('Everyone, seed swap is the name.', null); assert.equal(F.turnFor(x.ctx), null);
  x.ctx.bus.emit('voice', 'SAY', 'Which name do you prefer?', { data: { response_id: 'r1' } });
  await sleep(5);
  turn('Seed swap.', null); assert.equal(F.turnFor(x.ctx), null);
  assert.ok(!(await run(x.ctx, 'notes.record', { section: '1', text: 'Name: seed swap' })).no_reply, 'the host\'s own question: its note may go on');
  // ...unless that host line was never heard (muted)
  x.ctx.rtState.preempted = new Set(['r1']);
  assert.equal(F.turnFor(x.ctx), 'fennel');
  // a turn routed to another agent (its record), no tour needed
  x.ctx.walk = { state: () => null };
  turn('Claude, the name is seed swap.', 'director'); assert.equal(F.turnFor(x.ctx), 'director');
  turn('The name is seed swap.', null); assert.equal(F.turnFor(x.ctx), null, 'no tour, nobody: the host\'s');
  // an agent's own note is never quieted
  turn('Claude, the name is seed swap.', 'director');
  assert.ok(!(await run(x.ctx, 'notes.record', { section: '1', text: 'x' }, { channel: 'cli', by: 'director', kind: 'agent' })).no_reply);
});

// ---------- 4. B158: "live agent" is the host ----------
test('B158: "live agent", "the live agent" and "Con" are the host\'s names, in every room, stored aliases or not', () => {
  // the Alpha room's stored roster: Conn with ['Con', 'Khan', 'Kon']
  const cfg = buildConfig('/tmp/x', { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', aliases: ['Con', 'Khan', 'Kon'] },
    { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }, { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', aliases: ['Alpha agent', 'the Alpha agent'], voice: 'coral' }] }).config;
  const conn = cfg.participants.find((p) => p.id === 'voice');
  for (const a of ['Con', 'live agent', 'the live agent']) assert.ok(conn.aliases.includes(a), a);
  // a stored list without "Con" gets it back; a host of another name answers to its role
  assert.ok(buildConfig('/tmp/x', { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Khan'] }] }).config.participants[1].aliases.includes('Con'));
  const iris = buildConfig('/tmp/x', { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'v', kind: 'voice', name: 'Iris', role: 'host' }] }).config.participants[1];
  assert.deepEqual(iris.aliases, HOST_ALIASES);
  // 14:59:53: the host's, not the paused presenter's, though Alpha is named too
  const ctx = { config: cfg };
  const turn = 'Live agent, can you please show up the ShowMe the agenda again while we wait for Alpha to be ready?';
  assert.ok(F.callsHost(ctx, turn), 'the tour routes a turn that calls the host to the host');
  assert.equal(F.turnTarget(ctx, turn), null);
  for (const t of ['The live agent, can you show the agenda?', 'Con, show the agenda.']) assert.ok(F.namesHost(ctx, t), t);
  // the app asks the host for a reply (it named the host, so it is not "for another agent")
  const host = [conn.name, ...conn.aliases];
  assert.equal(L.quietTurn(turn, { host, others: [['Claude'], ['Alpha', 'Alpha agent', 'the Alpha agent']] }), null);
  assert.equal(L.quietTurn(turn, { host: ['Conn', 'Con', 'Khan', 'Kon'], others: [['Claude'], ['Alpha', 'Alpha agent', 'the Alpha agent']] }), 'others', 'before: Alpha\'s');
});

// ---------- the review (Codex GPT-6.3 Astra, 15 Dec): 1 P1, 6 P2, 3 P3 ----------
test('B157 review: a drawer he opened and dismissed himself agrees nothing: the host\'s opening still names the items', async () => {
  const x = actionRoom();
  const human = { channel: 'app', by: 'human', kind: 'human' };
  await run(x.ctx, 'agenda.show', { open: true }, human); await run(x.ctx, 'agenda.show', { open: false }, human);
  let out = await run(x.ctx, 'agenda.show', { open: true });
  assert.ok(!out.no_reply); assert.match(out.note, /Name the items/);
  out = await run(x.ctx, 'agenda.show', { open: false });
  assert.ok(!out.no_reply, 'the host\'s own close is the agreement');
  assert.equal((await run(x.ctx, 'agenda.show', { open: true })).no_reply, true, 'after it, again is a screen change');
});

test('B157 review: whose turn a note answers is read for the turn that made the call, before the write', async () => {
  const x = actionRoom();
  x.ctx.walk = { state: () => null };
  // the tool call races its transcript: the room waits for it (settleTranscript), so the older turn to Claude decides nothing
  x.ctx.humanTurns = [{ text: 'Claude, the name is seed swap.', at: Date.now() - 5000, to: 'director' }];
  x.ctx.turns = { speechStoppedAt: Date.now(), last: { at: Date.now() - 5000 } };
  setTimeout(() => { const at = Date.now(); x.ctx.humanTurns.push({ text: 'Conn, write that down.', at, to: null }); x.ctx.turns.last = { at }; }, 80);
  let out = await run(x.ctx, 'notes.record', { section: '1', text: 'Name: seed swap' });
  assert.ok(!out.no_reply, 'his newest turn, to the host');
  // a turn landing during the write changes nothing: read before it
  x.ctx.turns = {};
  x.ctx.humanTurns.push({ text: 'Claude, the name is seed swap.', at: Date.now(), to: 'director' });
  x.ctx.upsertNote = async () => { x.ctx.humanTurns.push({ text: 'Conn, and the date?', at: Date.now(), to: null }); return true; };
  out = await run(x.ctx, 'notes.record', { section: '1', text: 'Name: seed swap' });
  assert.equal(out.no_reply, true);
});

test('B157 review: a presenter line dropped unheard is not who he answered, nor "just spoken"', async () => {
  const x = actionRoom();
  x.ctx.walk = { state: () => ({ id: 'w1', by: 'fennel', status: 'paused' }) };
  x.ctx.bus.emit('voice', 'SAY', 'Which name do you prefer?', { data: { response_id: 'r1' } });
  x.ctx.bus.emit('fennel', 'VOICE', 'The orchard slide is next.', { data: { url: '/f1.mp3' } }); // issued, never played
  x.ctx.bus.emit('fennel', 'CLIP', 'not played: Sam has moved on', { data: { url: '/f1.mp3', status: 'dropped', heard_ms: 0 } });
  await sleep(5);
  x.ctx.humanTurns = [{ text: 'Seed swap.', at: Date.now(), to: null }];
  assert.equal(F.turnFor(x.ctx), null, 'the host asked; that was the last line heard');
  // the same line played: it is
  x.ctx.bus.recent.splice(-1, 1);
  assert.equal(F.turnFor(x.ctx), 'fennel');
  // holding: a dropped line 10 s before his turn is no reason to stay quiet
  const h = holdingRoom();
  h.events.push({ src: 'fennel', tag: 'VOICE', text: 'The orchard page is next.', ts: ago(10_000), data: { url: '/f2.mp3' } });
  h.events.push({ src: 'fennel', tag: 'CLIP', text: 'not played', ts: ago(9_000), data: { url: '/f2.mp3', status: 'dropped', heard_ms: 0 } });
  h.h.onTurn('Fennel, what about the gate?');
  await until(() => h.said.length);
  assert.deepEqual(h.said, ['Fennel is shooting the phone frames.']);
});

test('B157 review: a task the agent took as working is acknowledged; one the room started a job on is not', async () => {
  let x = holdingRoom({ task: { status: 'working', auto: false, owner: 'fennel' } });
  x.h.onTurn('Fennel, what is missing on the orchard page?');
  assert.equal((await until(x.quiet)).data.why, 'acknowledged');
  x = holdingRoom({ task: { status: 'working', auto: false, owner: 'job:j3' } });
  x.h.onTurn('Fennel, what is missing on the orchard page?');
  await until(() => x.said.length);
  assert.deepEqual(x.said, ['Fennel is shooting the phone frames.']);
  // a status the room set (an idle after a lapse) is not its word
  x = holdingRoom();
  x.h.onTurn('Fennel, sketch the gate?');
  await sleep(60); x.statuses.fennel = { state: 'idle', at: new Date().toISOString(), by: 'fennel', via: 'room' };
  await until(() => x.quiet() || x.said.length);
  assert.notEqual(x.quiet()?.data.why, 'acknowledged');
});

test('B157 review: an agent at its model limit gets no holding line and no busy status (B40)', async () => {
  const x = holdingRoom({ note: '' });
  delete x.statuses.fennel;
  x.ctx.state.limits = { fennel: { detail: 'usage limit' } };
  x.h.onTurn('Fennel, what about the gate?');
  await sleep(400);
  assert.deepEqual(x.said, []); assert.equal(x.statuses.fennel, undefined, 'never shown busy');
});
