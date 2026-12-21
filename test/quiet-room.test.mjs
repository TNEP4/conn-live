// B132 and B133 (15 Dec, the wedding room: "Conn is repeating itself too much"; Claude's orb "thinking" for minutes on
// tasks it had done). Synthetic events with made-up words: the host's meta lines muted and never asked again, the
// opening after a mic check, a line he moved on from never said later, and the director's tasks closing themselves.
// Unit tests first, then a real server on a port in 4640-4649 with fake providers and the fake runtime. The host's meta
// lines are in quiet-voice.test.mjs (the real scheduler, with mocked timers); the holding lines and the bench in
// floor-round4 and host-voice.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-quiet-test-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { hearingCheck, openingAfterCheck, openingSection, OPENING_STEER } = await import('../server/opening.mjs');
const { answerAct, onlyPromises } = await import('../server/actions.mjs');
const { oweAnswer, owes } = await import('../server/floor.mjs');
const { doAction } = await import('../server/actions.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(20); } }

// ---------- B132: the opening follows the mic check ----------
const openRoom = (recent = [], extra = {}) => {
  const injected = []; const events = [];
  const ctx = {
    openingLive: true, hostThin: false, rtState: { preempted: new Set() },
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' }, { id: 'quill', kind: 'agent', name: 'Quill' }] },
    bus: { recent, emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }) },
    sysItem: (text) => ({ role: 'system', content: [{ type: 'input_text', text }] }), inject: (item, respond, o) => injected.push({ text: item.content[0].text, respond, ...o }),
    ...extra,
  };
  return { ctx, injected, events };
};
test('B132: a hearing check at the start of the call is followed by the opening, unprompted, once', () => {
  for (const t of ['Hi, can you hear me all right?', 'Can you hear me?', 'Is my mic working?', 'Testing, one, two.', 'Do you hear me okay?', 'Hello? Hello. Can you hear me?']) assert.ok(hearingCheck(t), t);
  // B132 review: only a turn that checks the line and nothing else
  for (const t of ['I can hear the rain on the barn.', 'What do you hear in this plan?', 'Can we hear from Fennel?', 'Am I on track to finish?', 'Can you hear me? Please start the tour.']) assert.ok(!hearingCheck(t), t);
  // 08:01:03 "Hi, can you hear me all right?": the host is steered to answer it and go straight on with its opening
  let r = openRoom();
  assert.equal(openingAfterCheck(r.ctx, 'Hi, can you hear me all right?'), true);
  assert.equal(r.injected.length, 1);
  assert.equal(r.injected[0].respond, 'now'); assert.equal(r.injected[0].steer, true);
  assert.match(r.injected[0].text, /go straight on with your opening/);
  assert.ok(r.events.some((e) => e.tag === 'STEER' && e.data?.opening));
  assert.equal(openingAfterCheck(r.ctx, 'Can you hear me now?'), false, 'once');
  // an ordinary turn first, then the check a second time is still the start; a third is not
  r = openRoom();
  assert.equal(openingAfterCheck(r.ctx, 'Morning.'), false);
  assert.equal(openingAfterCheck(r.ctx, 'Can you hear me?'), true);
  r = openRoom();
  openingAfterCheck(r.ctx, 'Morning.'); openingAfterCheck(r.ctx, 'So, the barn.');
  assert.equal(openingAfterCheck(r.ctx, 'Can you hear me?'), false, 'mid-call: no opening');
  // a check spoken to someone else is theirs (B132 review)
  r = openRoom();
  assert.equal(openingAfterCheck(r.ctx, 'Quill, can you hear me?'), false);
  assert.equal(openingAfterCheck(r.ctx, 'Can you hear me?', { addressed: 'quill' }), false);
  assert.equal(r.injected.length, 0);
  // the host already opened (a real line before his check, heard): nothing to push
  const line = 'Hello Nic, Quill and Fennel are here, and we are picking the menu and the lanterns for the barn party today.';
  r = openRoom([{ tag: 'SAY', src: 'voice', text: line, data: { response_id: 'r1' } }]);
  assert.equal(openingAfterCheck(r.ctx, 'Can you hear me?'), false);
  // B132 review: the same line muted (preempted) was never heard: the opening is still owed
  r = openRoom([{ tag: 'SAY', src: 'voice', text: line, data: { response_id: 'r1' } }], { rtState: { preempted: new Set(['r1']) } });
  assert.equal(openingAfterCheck(r.ctx, 'Can you hear me?'), true);
  // B132 review: no opening in this host's instructions (a router, a rejoined host with its resume block, a thin host)
  for (const extra of [{ openingLive: false }, { hostThin: true }]) { r = openRoom([], extra); assert.equal(openingAfterCheck(r.ctx, 'Can you hear me?'), false, JSON.stringify(extra)); }
  // the instructions say it too
  const section = openingSection({ names: { human: 'Nic', director: 'Quill' }, config: { participants: [] }, state: {}, historyBefore: { count: 2 } });
  assert.match(section, /first words only check the line \("can you hear me\?"\), answer in a few words and go straight on with your opening in the same reply/);
  assert.ok(!/\u2014/.test(OPENING_STEER + section), 'no em dash');
});

// ---------- B133: which acts answer a task ----------
test('B133: the director\'s acts that answer the task it holds, and the lines that only promise', () => {
  assert.equal(answerAct('walkthrough.start', {}), 'started the walkthrough');
  assert.equal(answerAct('walkthrough.insert', { at: 'now' }), 'answered in its walkthrough');
  assert.equal(answerAct('walkthrough.insert', { at: 'end' }), null, 'more slides answer nothing');
  assert.equal(answerAct('walkthrough.insert', {}), null);
  assert.equal(answerAct('artifact.append', { name: 'plums.html', done: true }), 'posted plums.html');
  assert.equal(answerAct('artifact.append', { name: 'plums.html' }), null, 'a page still being written');
  assert.equal(answerAct('artifact.write', { name: 'menu.md' }), 'posted menu.md');
  // B132 review: every clause must only promise; a short answer is an answer
  for (const t of ['On it.', 'Give me a second.', 'One moment.', 'Working on it, about two minutes.', "I'll take a look.", 'About two minutes.', 'Okay, one moment please.', 'Okay.']) assert.equal(answerAct('room.say', { text: t }), null, t);
  assert.ok(onlyPromises('Hang on, checking now.'));
  for (const t of ['Four of the six lanterns are ticked.', "It's on screen now: the menu, with a box to tick for each dish.", 'Nothing, that was my mistake.', 'On item two, the date is Friday.', 'Friday.']) assert.equal(answerAct('room.say', { text: t }), 'said its answer', t);
  assert.equal(answerAct('view.set', {}), null);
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
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-quiet' }, { app: true, by: 'human' })).lease);
const rt = async (evs) => req('POST', '/api/rt', { body: { events: evs }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
const fate = (url, status, extra = {}) => rt([{ type: 'conn.clip', url, status, heard_ms: 1200, ...extra }]);
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Quiet room', room: { ack: false }, runtimes_allowed: ['claude-code'], meeting: { agenda_follow: false },
    participants: [
      { id: 'human', kind: 'human', name: 'Nic' },
      { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
      { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code', voice: 'cedar' },
      { id: 'quill', kind: 'agent', mode: 'job', name: 'Quill', runtime: 'claude-code', voice: 'ash' },
    ] }));
  for (let i = 0; i < 10; i++) {
    PORT = 4640 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
  S.ctx.clipWaitMs = 4000; S.ctx.paintMs = 0; S.ctx.holdingMs = 60_000;
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

const held = async (ask) => {
  S.ctx.tasks.seen(); // the director is here (watching): its task is its own, no stand-in job takes it
  const { task } = await S.ctx.tasks.create({ to: 'director', ask }, 'human');
  if (S.ctx.tasks.get(task.id).status === 'queued') await S.ctx.tasks.accept(task.id, 'director');
  S.ctx.memory.setDirector({ state: 'thinking', note: ask.slice(0, 20) }, 'director');
  return task.id;
};
const director = () => S.ctx.memory.info().director;
const settle = async (url) => { if (url) await fate(url, 'played'); await sleep(30); S.ctx.floor = null; S.ctx.floorRequests = []; };

// 08:01:41 to 08:06:05: t1 (a test list page) and t2 (walk us through it) stayed accepted after both were done; the orb
// said "could y... 2:33" until Nic asked "Are you still thinking?"
test('room: B133 a director task closes itself on its walkthrough, its artifact or its spoken answer, and the status goes idle', async () => {
  // the page that answers it
  const t1 = await held('Could you make a page of the lantern checks?');
  await doit('artifact.write', { name: 'lantern-checks.md', content: '# Lantern checks\n\n- the barn\n- the orchard\n' }, { by: 'director' });
  assert.equal(S.ctx.tasks.get(t1).status, 'delivered');
  assert.match(S.ctx.tasks.get(t1).closed_by_room, /posted lantern-checks\.md/);
  assert.equal(director().state, 'delivered', 'never left thinking (writing an artifact marks it delivered)');
  assert.ok(!S.ctx.chatList().some((m) => m.task === t1), 'no chat card and nothing for the host: the act was the answer');
  // its walkthrough
  const t2 = await held('Could you walk us through the lantern checks?');
  await doit('walkthrough.start', { steps: [{ say: 'The barn first.' }] }, { by: 'director' });
  assert.equal(S.ctx.tasks.get(t2).status, 'delivered');
  assert.equal(director().state, 'idle');
  S.ctx.walk.stop('test'); await sleep(50); await settle();
  // a line that only promises keeps it open; the answer closes it
  const t3 = await held('How many lanterns are left?');
  let r = await doit('room.say', { text: 'On it.' }, { by: 'director' }); await settle(r.url);
  assert.equal(S.ctx.tasks.get(t3).status, 'accepted', 'a promise is not the answer');
  assert.equal(director().state, 'thinking');
  r = await doit('room.say', { text: 'Four of the six lanterns are hung; the orchard pair is left.' }, { by: 'director' }); await settle(r.url);
  assert.equal(S.ctx.tasks.get(t3).status, 'delivered');
  assert.equal(director().state, 'idle');
  assert.ok(events('TASK', (e) => e.data?.task?.id === t3 && /closed: Claude said its answer \(B133\)/.test(e.text))[0]);
  // the director's own task.deliver afterwards is taken once, never "already delivered"; a second is refused as before
  await doit('task.deliver', { id: t3, summary: 'Four of six hung.' }, { by: 'director' });
  assert.equal(S.ctx.tasks.get(t3).result, 'Four of six hung.');
  assert.equal((await req('POST', '/api/do/task.deliver', { body: { args: { id: t3, summary: 'again' }, by: 'director' } })).status, 409);
});

// B132 review (P1): with two tasks held, the answer to t1 closed t2 and left t1 open
test('room: B133 review: only the task an act answers closes: the one it names, else the only one held; never a guess', async () => {
  const a = await held('Draft the long menu notes.');
  const b = await held('Which lantern is broken?');
  // two held and the line names none: nothing closes
  let r = await doit('room.say', { text: 'The blue one by the gate.' }, { by: 'director' }); await settle(r.url);
  assert.deepEqual([S.ctx.tasks.get(a).status, S.ctx.tasks.get(b).status], ['accepted', 'accepted']);
  // it names the older one: that one closes, the newer stays
  r = await doit('room.say', { text: 'The menu notes are three dishes and a cake.', task: a }, { by: 'director' }); await settle(r.url);
  assert.deepEqual([S.ctx.tasks.get(a).status, S.ctx.tasks.get(b).status], ['delivered', 'accepted']);
  assert.equal(director().state, 'thinking', 'still holding one');
  // one held now: its answer closes it
  r = await doit('room.say', { text: 'The blue one by the gate.' }, { by: 'director' }); await settle(r.url);
  assert.equal(S.ctx.tasks.get(b).status, 'delivered');
  // a task taken while a line renders is never closed by that line (the act's task is fixed before it runs)
  const c = await held('Is the cake ordered?');
  const pending = doAction(S.ctx, 'room.say', { text: 'Yes, the cake is ordered for Saturday.' }, { channel: 'cli', by: 'director' });
  const late = await held('And the candles?'); // accepted while the line is still being made
  r = await pending; await settle(r.url);
  assert.equal(S.ctx.tasks.get(late).status, 'accepted', 'the newer task is not the one that was answered');
  assert.equal(S.ctx.tasks.get(c).status, 'delivered');
  await doit('task.deliver', { id: late, summary: 'Candles are in the box.' }, { by: 'director' });
});

// B132 review (P1): walkthrough.insert with no tour returns { ok: false } without throwing; it closed the task anyway
test('room: B133 review: an insert closes its task only when it lands, and only an answer ("now")', async () => {
  const t = await held('What colour are the lanterns?');
  const insert = S.ctx.walk.insert;
  try {
    S.ctx.walk.insert = () => null; // no tour of its own: the action says { ok: false } and throws nothing
    const no = await doit('walkthrough.insert', { steps: [{ say: 'Pale yellow.' }], at: 'now' }, { by: 'director' });
    assert.equal(no.ok, false, 'no tour running');
    assert.equal(S.ctx.tasks.get(t).status, 'accepted', 'a refused insert answered nothing');
    S.ctx.walk.insert = () => ({ id: 'w9', status: 'playing' });
    await doit('walkthrough.insert', { steps: [{ say: 'More slides.' }], at: 'end' }, { by: 'director' });
    assert.equal(S.ctx.tasks.get(t).status, 'accepted', 'more slides answer nothing');
    await doit('walkthrough.insert', { steps: [{ say: 'Pale yellow, with a white wick.' }], at: 'now' }, { by: 'director' });
    assert.equal(S.ctx.tasks.get(t).status, 'delivered', 'its answer, landed: closed');
  } finally { S.ctx.walk.insert = insert; }
});

// B132 review (P2): a refused delivery (no such artifact) used up the one delivery a room-closed task takes
test('room: B133 review: a rejected delivery of a room-closed task leaves it deliverable', async () => {
  const t = await held('Write the seating notes.');
  await doit('artifact.write', { name: 'seating.md', content: '# Seating\n\nTwo long tables.\n' }, { by: 'director' });
  assert.equal(S.ctx.tasks.get(t).status, 'delivered');
  assert.equal((await req('POST', '/api/do/task.deliver', { body: { args: { id: t, artifact: 'nope.md' }, by: 'director' } })).status, 404);
  await doit('task.deliver', { id: t, artifact: 'seating.md', summary: 'Two long tables.' }, { by: 'director' });
  assert.equal(S.ctx.tasks.get(t).artifact.id, 'seating.md');
});

// ---------- B159 (15 Dec, the Alpha room) ----------
test('B159: an ask that is only a preface, and a line that only invites him on', async () => {
  const { prefaceOnly, invitationOnly } = await import('../server/actions.mjs');
  for (const t of ['I have a quick question for you.', 'Claude, I have a question for you. Can you hear me out?', 'Hey, quick question.', 'Can I ask you something?', 'Are you there?']) assert.ok(prefaceOnly(t, ['Claude']), t);
  for (const t of ['I have a question: is the cake ordered?', 'Can I change the model now?', 'I made a mistake with the model, can I change it?']) assert.ok(!prefaceOnly(t, ['Claude']), t);
  // review: the default human is named "You": a name goes only as a vocative, never the pronoun; contractions, "follow-up"
  for (const t of ['I have a quick question for you.', 'Can you hear me out?', "I've got a quick question.", "I'd like to ask you something.", 'I have a follow-up question.', 'Claude - quick question.']) assert.ok(prefaceOnly(t, ['You', 'Claude', 'Conn']), t);
  for (const t of ['Go ahead.', 'Yes?', 'Sure, go on.', "I'm listening.", 'Go ahead, Nic.', 'Of course, shoot.']) assert.ok(invitationOnly(t, ['Nic']), t);
  for (const t of ['Yes, that is safe: type slash model.', 'The blue one.', '']) assert.ok(!invitationOnly(t, ['Nic']), t);
});

// 15:08:48-51: "Claude, I have a quick question for you." (t13) closed on the director's "Go ahead."
test('room: B159 an invitation to go on never closes an ask that was only a preface; the answer to what he asks next does', async () => {
  const t = await held('I have a quick question for you.');
  let r = await doit('room.say', { text: 'Go ahead.' }, { by: 'director' }); await settle(r.url);
  assert.equal(S.ctx.tasks.get(t).status, 'accepted', 'still waiting for the question');
  r = await doit('room.say', { text: 'Yes, that is safe: type slash model in its terminal.' }, { by: 'director' }); await settle(r.url);
  assert.equal(S.ctx.tasks.get(t).status, 'delivered');
  // a real question is answered by a yes
  const q = await held('Can I switch the lanterns off now?');
  r = await doit('room.say', { text: 'Go ahead.' }, { by: 'director' }); await settle(r.url);
  assert.equal(S.ctx.tasks.get(q).status, 'delivered', '"Go ahead." answers a question that asked for leave');
});

// 16:05:15-16:24:30: t28 and its twin t29, then t34 and t38 stayed accepted; every answer was said with no task id.
// Review: no guessing from words. A line with no task id closes the director's task only when it is its one open task
// and it came from his turns; with two open, or a task from another agent, nothing closes.
test('room: B159 a line with no task id closes only the director\'s one open task from his turns; never a guess', async () => {
  const a = await held('We need gentle scrolling in the presentation rules.');
  const b = await held('We need gentle scrolling in the presentation rules, as we go.');
  let r = await doit('room.say', { text: 'Got it, gentle scrolling goes in the presentation rules.' }, { by: 'director' }); await settle(r.url);
  assert.deepEqual([a, b].map((id) => S.ctx.tasks.get(id).status), ['accepted', 'accepted'], 'two open: nothing closes');
  await doit('task.deliver', { id: b, summary: 'Same as the other.' }, { by: 'director' });
  r = await doit('room.say', { text: 'Got it, gentle scrolling goes in the presentation rules.' }, { by: 'director' }); await settle(r.url);
  assert.equal(S.ctx.tasks.get(a).status, 'delivered', 'its one open task, from his turn');
  // one held, another still queued: two open, nothing closes
  const c = await held('Could you check if Loom records this tab?');
  const { task: q } = await S.ctx.tasks.create({ to: 'director', ask: 'And the phone frames?', context: {} }, 'human');
  if (S.ctx.tasks.get(q.id).status === 'accepted') { // a watching director takes it on arrival: give it back to the queue
    Object.assign(S.ctx.tasks.get(q.id), { status: 'queued', owner: null });
  }
  r = await doit('room.say', { text: 'Yes, Loom can record this tab.' }, { by: 'director' }); await settle(r.url);
  assert.equal(S.ctx.tasks.get(c).status, 'accepted');
  for (const id of [c, q.id]) await S.ctx.tasks.stop(id, {}, 'human').catch(() => {});
  // a task another agent gave the director is not his ask
  const { task: fromQuill } = await S.ctx.tasks.create({ to: 'director', ask: 'Which barn door sticks?' }, 'quill');
  if (S.ctx.tasks.get(fromQuill.id).status === 'queued') await S.ctx.tasks.accept(fromQuill.id, 'director');
  r = await doit('room.say', { text: 'The north barn door sticks.' }, { by: 'director' }); await settle(r.url);
  assert.equal(S.ctx.tasks.get(fromQuill.id).status, 'accepted');
  await doit('task.deliver', { id: fromQuill.id, summary: 'The north one.' }, { by: 'director' });
});

test('room: B159 review: another agent\'s line never closes its held task (the director only)', async () => {
  const quill = S.ctx.config.participants.find((p) => p.id === 'quill');
  quill.attached = true;
  try {
    await doit('director.ping', { watch: true }, { by: 'quill' }); // its live session is here
    const { task } = await S.ctx.tasks.create({ to: 'quill', ask: 'Which barn door sticks?' }, 'human');
    await doit('task.accept', { id: task.id }, { by: 'quill' });
    const r = await doit('room.say', { text: 'Checking the barn doors, one moment.' }, { by: 'quill' }); await settle(r.url);
    assert.equal(S.ctx.tasks.get(task.id).status, 'accepted', 'its acknowledgement is not its answer');
    await doit('task.deliver', { id: task.id, summary: 'The north one.' }, { by: 'quill' });
  } finally { quill.attached = false; }
});

// review: a busy status restored from state.json lapses after a restart; an ended room looks again once reopened; a
// closed server arms nothing
test('B159 review: a restored busy status lapses after a restart and a reopen; stop() ends every lapse', async () => {
  const { createMemory } = await import('../server/memory.mjs');
  const stub = (live) => {
    const ev = [];
    const ctx = { live: () => live.on, now: () => Date.now(), directorId: 'director', statusStaleMs: 60, config: { participants: [], tasks: {} }, saveState: () => {}, nameOf: (id) => id,
      state: { director_status: { state: 'thinking', note: 'the cake', at: new Date(Date.now() - 600_000).toISOString(), by: 'director' }, agent_status: { quill: { state: 'writing', note: 'menu', at: new Date().toISOString(), by: 'quill' } } },
      bus: { emit: (src, tag, text, o) => ev.push({ tag, data: o?.data }), push: () => {} }, tasks: { list: () => [] } };
    return { ctx, ev };
  };
  const live = { on: true };
  const a = stub(live); const m = createMemory(a.ctx);
  await until(() => m.info().director.state === 'idle' && m.info().statuses.quill.state === 'idle', 2000);
  assert.equal(m.info().director.via, 'room');
  m.stop();
  const ended = { on: false };
  const b = stub(ended); const m2 = createMemory(b.ctx);
  await sleep(200);
  assert.equal(m2.info().director.state, 'thinking', 'the room is ended: left as it was');
  ended.on = true; // reopened
  await until(() => m2.info().director.state === 'idle', 2000);
  m2.stop();
  const c = stub(live); const m3 = createMemory(c.ctx); m3.stop();
  await sleep(200);
  assert.equal(m3.info().director.state, 'thinking', 'a closed server lapses nothing');
});

// 16:23:41: "clean up your states, I can see Alpha and Claude thinking"
test('room: B159 a busy status lapses to idle with no action and no open task; an open task or an action keeps it', async () => {
  S.ctx.statusStaleMs = 150;
  try {
    S.ctx.memory.setDirector({ state: 'thinking', note: 'the cake' }, 'director');
    await until(() => director().state === 'idle', 2000);
    assert.ok(events('STATUS', (e) => e.data?.lapsed && e.data.id === 'director')[0], 'said in the log');
    // an open task keeps it
    const t = await held('How tall is the cake?');
    await sleep(400);
    assert.equal(director().state, 'thinking', 'it holds a task: still at work');
    await doit('task.deliver', { id: t, summary: 'Three tiers.' }, { by: 'director' });
    // an action keeps it a while longer
    S.ctx.memory.setDirector({ state: 'writing', note: 'menu' }, 'director');
    await sleep(100);
    await doit('room.chat', { text: 'Menu notes coming.' }, { by: 'director' });
    await sleep(100);
    assert.equal(director().state, 'writing', 'it acted 100 ms ago');
    await until(() => director().state === 'idle', 2000);
  } finally { delete S.ctx.statusStaleMs; }
});

// 08:15:56 to 08:16:20: Codex's headlines were dropped as "Nic has moved on since", then said anyway 20 s later
test('room: B132 a line dropped because he moved on is never rendered and said again; it is in the chat', async () => {
  oweAnswer(S.ctx, 'quill', 'three names for the barn party');
  const chats = S.ctx.chatList().length;
  const { url } = await doit('room.say', { text: 'Lantern Night, Orchard Supper, or The Long Table.' }, { by: 'quill' });
  await fate(url, 'dropped', { reason: 'overtaken' });
  await sleep(300);
  assert.equal(owes(S.ctx, 'quill'), false, 'not owed any more');
  assert.ok(!(S.ctx.floorRequests || []).some((r) => r.who === 'quill'), 'not back in line');
  assert.equal(events('VOICE', (e) => e.src === 'quill' && /Lantern Night/.test(e.text)).length, 1, 'never rendered again');
  const card = S.ctx.chatList().slice(chats).find((m) => /Lantern Night/.test(m.text || ''));
  assert.match(card.text, /not said aloud: the conversation moved on/);
});
