// B127, B128 (the wedding room, 12 Dec, 15:39 to 15:50 UTC): canvas tours are instant and obedient, and what is on
// screen goes with any ask about it. The canvas side is mocked as in canvas-drive.test.mjs (no browser).
//   B127: navigation phrases are the tour's own controls (polite and long forms, both ways); back and goto re-send their
//   page and a move is only done once it is on screen; after a pause, back, goto or question the tour waits on that page;
//   a move the human asked an agent for lifts the hold after his own canvas input; desktop pages play at Fill Window.
//   B128: an ask about the screen carries the frame on screen and a screenshot path (or the room page's file).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '../server/canvas.mjs';
import { createWalkthrough, parseControl, guessKind } from '../server/walkthrough.mjs';
import { onClipIssued, onClipFate } from '../server/floor.mjs';
import { canvasRoot, frameInfo, frameKind, screenContext, aboutScreen, shotPath } from '../server/canvas-frames.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await sleep(5); } };
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'wedding', kind: 'agent', mode: 'job', name: 'Wedding', runtime: 'claude-code', voice: 'ash' },
];
const CANVAS = { id: 'wedding-canvas.url', kind: 'app', url: 'http://localhost:4809/#/b/site-artsy?s=artsy-weekend' };
function room(extra = {}) {
  const events = []; const pushes = []; const chat = []; const created = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Nic' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data, at: Date.now() }), push: (type, payload) => pushes.push({ type, ...payload }), clients: new Set(['tab']), recent: [] },
    chatPost: (m) => { chat.push(m); return m; }, artifacts: { list: () => [CANVAS], find: (n) => (n === CANVAS.id ? CANVAS : null) }, view: { get: () => ({ layout: { stage: 'full' }, stage: { tab: CANVAS.id } }) },
    tasks: { create: async (spec, by) => { created.push({ ...spec, by }); return { task: { id: `t${created.length}` } }; } }, addressOf: () => null,
    inject() {}, sysItem: (x) => x, paintMs: 0, clipWaitMs: 3000, floorWaitMs: 300,
    ...extra,
  };
  return { ctx, events, pushes, chat, created };
}
const walks = (r) => r.events.filter((e) => e.tag === 'WALK');
/** The room's walkthrough player on a mock canvas: `answer(steps, o)` is what the canvas says (after `ms`) */
function player(r, answer = () => OK, { ms = 40, kind = () => null } = {}) {
  const issued = []; const shown = []; const sent = []; let n = 0;
  const deps = {
    render: async () => { await sleep(2); return `/audio/say-${++n}.mp3`; },
    clone: async (url) => `${url}-again-${++n}`,
    issue: (by, text, url) => { issued.push({ text, url, at: Date.now() }); onClipIssued(r.ctx, by, url); },
    show: async (by, s) => { shown.push(s); return { ok: true }; },
    drive: async (by, steps, o) => { const rec = { steps, o, at: Date.now() }; sent.push(rec); if (steps[0].do !== 'prepare') await sleep(ms); return { ...answer(steps, o, rec), tab: CANVAS.id }; },
    canvasOf: () => ({ id: CANVAS.id, url: CANVAS.url }),
    frameKind: (url, frame) => kind(frame),
  };
  r.ctx.walk = createWalkthrough(r.ctx, deps);
  return { issued, shown, sent, walk: r.ctx.walk };
}
const OK = { ok: true, visible: true, done: 1, ms: 40, state: { ui: { all: false } } };
const played = async (r, issued, k) => { await until(() => issued.length >= k); onClipFate(r.ctx, issued[k - 1].url, 'played'); };
const heard = async (r, issued, text) => { await until(() => issued.at(-1)?.text === text); onClipFate(r.ctx, issued.at(-1).url, 'played'); };
const moves = (sent) => sent.filter((x) => x.steps[0].do !== 'prepare' && x.steps[0].do !== 'state');
const lastPlay = (sent) => moves(sent).at(-1)?.steps.find((s) => s.do === 'play');
// Wedding's second tour (w2, 15:41:28), with the answer it inserted at 15:41:59 (a line, no page of its own)
const play = (frame, extra = {}) => ({ drive: [{ do: 'play', frame, ...extra }] });
const ROOMS = [
  { ...play('artsy-rooms/room', { device: 'fill' }), say: 'Here a guest has opened Lodge 7: the watercolour first, then a row of real hotel photos.' },
  { ...play('artsy-rooms/room-photo'), say: 'Tap a photo and it replaces the drawing.' },
  { say: 'Take your time. Say next when you want the next page.', inserted: true },
  { ...play('artsy-rooms/wire'), say: 'Once held, this is the one calm page that asks for money: the transfer reference.' },
  { ...play('artsy-rooms/confirmed'), say: 'And the room is theirs.' },
];

// ---------- 1. the words ----------
test('B127 navigation phrases are the tour\'s own controls: polite and long forms, and never an ordinary sentence', () => {
  const yes = {
    back: ['Please go back to the previous screen.', 'go back one page', 'previous', 'Previous slide, please.', 'the page before', 'Can you go back to the previous slide?',
      'Could you go back one, Wedding?', 'go back to the last page', 'back to the previous one please', "All right, so let's go back to the previous page, please, Wedding.", 'one back'],
    next: ['next page', 'Next.', 'go to the next page', 'show me the next one', 'move on to the next screen', 'Wedding, next one', 'next page please'],
    pause: ['stay on this page', 'hold on', 'wait'],
    resume: ['continue', "okay, let's go", 'please continue'],
  };
  for (const [op, list] of Object.entries(yes)) for (const t of list) assert.equal(parseControl(t, { names: ['Wedding'] })?.op, op, t);
  assert.deepEqual(parseControl('show me step 3'), { op: 'goto', n: 3 });
  assert.deepEqual(parseControl('take me back to the first slide'), { op: 'goto', n: 1 });
  assert.deepEqual(parseControl('go to the lodge page'), { op: 'goto', name: 'lodge' });
  assert.deepEqual(parseControl('Show me the transfer screen.'), { op: 'goto', name: 'transfer' });
  assert.deepEqual(parseControl('fill window'), { op: 'device', device: 'fill' });
  assert.deepEqual(parseControl('show it in fill window please'), { op: 'device', device: 'fill' });
  assert.deepEqual(parseControl('switch to mobile view'), { op: 'device', device: 'mobile' });
  // 15:43:35: a control and a short remark: the control, with the remark kept aside
  assert.deepEqual(parseControl("All right, so let's go back to the previous page, please, Wedding. I'm still stuck in this L4U page.", { names: ['Wedding'] }),
    { op: 'back', rest: "I'm still stuck in this L4U page." });
  // the other way: ordinary sentences, requests, and a control with a request in the same breath are not controls
  for (const t of ['The next page should have a bigger price', 'go back to what you said about the price', 'I think the previous page was better',
    'Can you go back and change the colour', 'next time make it blue', 'show me the price', 'I like the mobile view',
    'Go to the transfer page and fix the typo.', 'go to this page', 'show me the whole page', 'What does the previous slide say?', 'next week we launch',
    "No, I'm not asking you to go to the next page. You have to stay on the page I asked you to stay on. Please close tech note. This is very annoying. Back to load seven page.",
    'Okay, so the feedback I\'ve got from my dad is that we need to, like, keep the main price per night.']) {
    assert.equal(parseControl(t, { names: ['Wedding'] }), null, t);
  }
  // review r1: a request said along with a control is kept for the presenter (the control is done, the rest is a task)
  assert.deepEqual(parseControl('Go back. And make the price bigger.'), { op: 'back', rest: 'And make the price bigger.', asks: true });
  assert.deepEqual(parseControl('Next. Ask Claude to review this.'), { op: 'next', rest: 'Ask Claude to review this.' });
  assert.deepEqual(parseControl('Go back. Show me the price.'), { op: 'back', rest: 'Show me the price.' });
});

// ---------- 2. back and goto: instant, and only done once on screen ----------
test('B127 replay 15:42:21: "Please go back to the previous screen." moves the canvas in well under a second, with no task', async () => {
  const r = room(); const { issued, sent, walk } = player(r, () => OK, { ms: 40 });
  walk.start('wedding', ROOMS, { pace: 'auto', title: 'The rooms page' });
  for (let k = 1; k <= 3; k++) await played(r, issued, k);
  await until(() => issued.length === 4); // the wire page (15:42:09)
  assert.equal(lastPlay(sent).frame, 'artsy-rooms/wire');
  walk.onCanvasHand(CANVAS.id, 'press', {}); // 15:42:15: he cut in
  await until(() => walk.state().status === 'paused');
  const t0 = Date.now();
  assert.equal(walk.onHuman('Please go back to the previous screen.'), 'control');
  await until(() => walks(r).some((e) => e.data?.op === 'back' && e.data?.landed === true));
  const ms = Date.now() - t0;
  assert.ok(ms < 1000, `back took ${ms} ms`);
  console.log(`# B127 measured: spoken "back" to the canvas answering on screen: ${ms} ms (canvas answers in 40 ms)`);
  assert.equal(r.created.length, 0, 'never a task');
  // the previous SCREEN: Wedding's inserted line (no page of its own) is skipped, room-photo is played again
  assert.equal(lastPlay(sent).frame, 'artsy-rooms/room-photo');
  assert.equal(walk.state().at, 1);
  const e = walks(r).find((x) => x.data?.op === 'back' && x.data?.landed);
  assert.match(e.text, /back on screen \(step 2 of 5\), \d+ ms \(Nic\)/);
  walk.stop();
});

test('B127 a move onto a step with no page of its own shows the page it belongs to; goto by name; the move is re-sent even if the tour put it there', async () => {
  const r = room(); const { issued, sent, walk } = player(r);
  walk.start('wedding', ROOMS, { pace: 'wait' });
  await played(r, issued, 1);
  await until(() => walk.state().status === 'waiting');
  // the 15:42:24 bug: Wedding's "back" landed on its own inserted line and nothing was sent; here step 3 is that line
  walk.control('goto', { n: 3, by: 'wedding' });
  const m = await walk.landing();
  assert.equal(m.landed, true);
  assert.equal(lastPlay(sent).frame, 'artsy-rooms/room-photo', 'the page it belongs to');
  // "go to the lodge page": the first page whose line names it
  assert.equal(walk.onHuman('go to the lodge page'), 'control');
  assert.equal((await walk.landing()).landed, true);
  assert.equal(lastPlay(sent).frame, 'artsy-rooms/room'); assert.equal(walk.state().at, 0);
  // a name the tour does not have is not a control: it goes to the presenter
  assert.equal(walk.onHuman('go to the gifts page'), 'task');
  // the same page again: sent again (the agent's own canvas.drive may have moved it meanwhile)
  const before = moves(sent).length;
  walk.control('goto', { n: 1, by: 'wedding' });
  assert.equal((await walk.landing()).landed, true);
  assert.equal(moves(sent).length, before + 1);
  walk.stop();
});

test('B127 a move that did not land is never reported done: the agent gets landed false, the human a chat line', async () => {
  // the canvas never answers, and the step has no address to fall back on (a slide by its label)
  const r = room(); let fail = false;
  const { issued, walk } = player(r, () => (fail ? { ok: false, error: { code: 'no-answer', message: 'the canvas did not answer' } } : OK), { ms: 5 });
  walk.start('wedding', [{ drive: [{ do: 'go', label: '1' }], say: 'One.' }, { drive: [{ do: 'go', label: '2' }], say: 'Two.' }], { pace: 'wait' });
  await played(r, issued, 1);
  await until(() => walk.state().status === 'waiting');
  fail = true;
  walk.control('next', { by: 'wedding' });
  const m = await walk.landing();
  assert.equal(m.landed, false); assert.match(m.why, /no-answer/);
  assert.ok(walks(r).some((e) => /next did not land \(no-answer/.test(e.text)));
  assert.equal(r.chat.length, 0, 'the agent\'s own move: told to the agent, not the chat');
  walk.onHuman('go back');
  assert.equal((await walk.landing()).landed, false);
  await until(() => r.chat.length === 1);
  assert.match(r.chat[0].text, /The canvas did not move/);
  walk.stop();
  // the room's own address is a landing: a frame shown by its address counts
  const r2 = room(); const p2 = player(r2, (steps) => (steps[0].do === 'play' && steps[0].frame === 'artsy-rooms/wire' ? { ok: false, error: { code: 'refused' } } : OK));
  p2.walk.start('wedding', [ROOMS[0], ROOMS[3]], { pace: 'wait' });
  await played(r2, p2.issued, 1); await until(() => p2.walk.state().status === 'waiting');
  p2.walk.control('next', { by: 'wedding' });
  const m2 = await p2.walk.landing();
  assert.equal(m2.landed, true); assert.equal(m2.how, 'address');
  assert.match(p2.shown[0].url, /#\/f\/artsy-rooms\/wire$/);
  p2.walk.stop();
});

test('B127 walkthrough.control answers once the page is on screen (the action), and says landed false when it is not', async () => {
  const { doAction } = await import('../server/actions.mjs');
  const r = room(); let fail = false;
  const { issued, walk } = player(r, () => (fail ? { ok: false, error: { code: 'no-answer' } } : OK), { ms: 60 });
  walk.start('wedding', [{ drive: [{ do: 'go', label: '1' }], say: 'One.' }, { drive: [{ do: 'go', label: '2' }], say: 'Two.' }], { pace: 'wait' });
  await played(r, issued, 1); await until(() => walk.state().status === 'waiting');
  const handler = (await import('../server/actions.mjs')).ACTIONS?.find?.((a) => a.name === 'walkthrough.control')?.handler;
  const run = handler ? (args) => handler(r.ctx, args, { by: 'wedding', kind: 'agent' }) : (args) => doAction(r.ctx, 'walkthrough.control', args, { by: 'wedding' });
  const t0 = Date.now();
  const ok = await run({ op: 'next' });
  assert.equal(ok.ok, true); assert.equal(ok.landed, true); assert.ok(Date.now() - t0 >= 50, 'it waited for the canvas');
  await played(r, issued, 2);
  fail = true;
  const no = await run({ op: 'back' });
  assert.equal(no.ok, false); assert.equal(no.landed, false); assert.match(no.note, /Do not tell Nic it is done/);
  walk.stop();
});

// ---------- 3. the page he asked for stays ----------
test('B127 replay 15:43:35 to 15:43:51: an answer to his question never moves on past the page; only his next or continue does', async () => {
  const r = room(); const { issued, sent, walk } = player(r);
  walk.start('wedding', ROOMS, { pace: 'auto' });
  for (let k = 1; k <= 3; k++) await played(r, issued, k);
  await until(() => issued.length === 4);
  onClipFate(r.ctx, issued[3].url, 'cut'); // 15:43:55: he cut in on the wire page
  await until(() => walk.state().status === 'paused');
  assert.equal(walk.state().pace, 'wait', 'his cut-in holds the page');
  // his question: a task; Wedding answers with the page he asked for, inserted at now (S19, B270: "go back to the page
  // before" is the room's own back now, and the question that comes with it is still Wedding's task)
  assert.equal(walk.onHuman("All right, so let's go back to the page before, please, Wedding? I'm still stuck in this L4U page and what is this button?"), 'control');
  walk.insert('wedding', [{ ...play('artsy-rooms/room-photo'), say: 'Back on Lodge 7, with a real photo chosen.' }], { at: 'now' });
  await until(() => issued.length === 5);
  assert.equal(lastPlay(sent).frame, 'artsy-rooms/room-photo');
  onClipFate(r.ctx, issued[4].url, 'played');
  await until(() => walk.state().status === 'waiting');
  await sleep(150);
  assert.equal(issued.length, 5, 'it stays on the page he asked for (15:43:51 it moved on 6 s later)');
  assert.equal(lastPlay(sent).frame, 'artsy-rooms/room-photo');
  // Wedding resumes on its own (15:42:05): never the next page
  walk.control('resume', { by: 'wedding' });
  await sleep(80);
  assert.equal(issued.length, 5); assert.equal(walk.state().status, 'waiting');
  assert.equal(walk.state().pace, 'wait', 'an agent\'s resume does not give the pace back');
  // his next: one step on, then it waits (S19, B270: the room went back to the photo page itself, so the answer sits
  // after it, and the step after the answer is the tour's own next one)
  assert.equal(walk.onHuman('next page'), 'control');
  await until(() => issued.length === 6);
  onClipFate(r.ctx, issued[5].url, 'played');
  await until(() => walk.state()?.status === 'waiting');
  await sleep(80);
  assert.equal(issued.length, 6, 'one step, then it waits for him');
  walk.stop();
});

test('B127 every pause, back and goto holds the page; "continue on your own" plays through again', async () => {
  for (const op of ['pause', 'back', 'goto']) {
    const r = room(); const { issued, walk } = player(r);
    walk.start('wedding', ROOMS.slice(0, 2), { pace: 'auto' });
    await until(() => issued.length === 1);
    walk.control(op, { by: 'human', n: 1 });
    assert.equal(walk.state().pace, 'wait', op);
    assert.ok(walks(r).some((e) => e.data?.op === 'pace' && e.data?.pace === 'wait'), op);
    walk.stop();
  }
  const r = room(); const { issued, walk } = player(r);
  walk.start('wedding', ROOMS.slice(0, 2), { pace: 'auto' });
  await until(() => issued.length === 1);
  walk.onHuman('wait');
  assert.equal(walk.state().pace, 'wait');
  walk.onHuman('continue on your own through the whole tour');
  assert.equal(walk.state().pace, 'auto');
  walk.stop();
});

// ---------- 4. the hold after his own canvas input ----------
function canvasRoom(tasks) {
  const r = room({ tasks: { list: () => tasks }, handWinsMs: 300 });
  const c = createCanvas(r.ctx);
  c.report({ tab: CANVAS.id, status: 'ready', version: '0.47.0', hands: true });
  // the mock iframe: every command answered at once
  const push = r.ctx.bus.push;
  r.ctx.bus.push = (type, p) => { push(type, p); if (type === 'canvas' && p.drive) setTimeout(() => c.report({ tab: p.drive.tab, answer: { id: p.drive.cmd.id, ok: true, done: 1, ms: 30, visible: true } }), 10); };
  return { r, c };
}
const ago = (ms) => new Date(Date.now() - ms).toISOString();
test('B127 replay 15:40:40 to 15:40:58: a move he asked the agent for goes through the hold after his own input', async () => {
  const asked = [{ id: 't7', from: 'human', to: 'wedding', status: 'accepted', created: ago(15_000), said: ["It's not true. I can tell you this is the laptop view, and I wanted the field window view, which is different."] }];
  const { r, c } = canvasRoom(asked);
  r.ctx.lastHuman = { at: Date.now() - 12_000, text: 'Which is different view.' }; // he spoke BEFORE his move (15:40:44 then 15:40:48)
  c.report({ tab: CANVAS.id, hand: 'key', state: {} }); // the device menu
  const a = await c.drive([{ do: 'play', frame: 'artsy-rooms/choose', device: 'fill' }], { by: 'wedding', humanWins: true });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.ok(r.events.some((e) => /Nic asked Wedding for this \(t7\): the hold after their own move is lifted/.test(e.text)));
  // another agent he did not ask: still held
  assert.equal((await c.drive([{ do: 'next' }], { by: 'director', humanWins: true })).error.code, 'hand');
  c.close();
});

test('B127 a held move of an agent he asked something else waits the hold out and then runs; with no ask it is refused', async () => {
  const { r, c } = canvasRoom([{ id: 't18', from: 'human', to: 'wedding', status: 'accepted', created: ago(5000), said: ['we need to keep the main price per night'] }]);
  c.report({ tab: CANVAS.id, hand: 'press', state: {} });
  const t0 = Date.now();
  const a = await c.drive([{ do: 'play', frame: 'artsy-rooms/room' }], { by: 'wedding', humanWins: true });
  assert.equal(a.ok, true); assert.ok(Date.now() - t0 >= 250, `ran when the hold ended (${Date.now() - t0} ms)`);
  assert.ok(r.events.some((e) => /the move waits/.test(e.text)));
  // an old ask, or none: refused as before
  const { c: c2 } = canvasRoom([{ id: 't1', from: 'human', to: 'wedding', status: 'accepted', created: ago(600_000), said: ['show me fill window'] }]);
  c2.report({ tab: CANVAS.id, hand: 'press', state: {} });
  assert.equal((await c2.drive([{ do: 'next' }], { by: 'wedding', humanWins: true })).error.code, 'hand');
  c.close(); c2.close();
});

// ---------- 5. the device ----------
test('B127 a desktop page plays at Fill Window; a phone frame and a slide keep their size; a device chosen in the tour sticks', async () => {
  const KIND = { 'artsy-rooms/choose': 'desktop', 'artsy-rooms/wire': 'desktop', 'artsy-rooms/wire-mobile': 'own', 'deck/02-price': 'slide' };
  const r = room(); const { issued, sent, walk } = player(r, () => OK, { kind: (f) => KIND[f] ?? null });
  walk.start('wedding', [{ ...play('artsy-rooms/choose'), say: 'A.' }, { ...play('artsy-rooms/wire-mobile'), say: 'B.' }, { ...play('deck/02-price'), say: 'C.' },
    { ...play('artsy-rooms/wire', { device: 'laptop' }), say: 'D.' }, { ...play('artsy-rooms/choose'), say: 'E.' }, { ...play('artsy-rooms/wire-mobile'), say: 'F.' }], { pace: 'auto' });
  for (let k = 1; k <= 6; k++) await played(r, issued, k);
  const plays = moves(sent).map((x) => x.steps.find((s) => s.do === 'play'));
  assert.deepEqual(plays.map((p) => p.device ?? null), ['fill', null, null, 'laptop', 'laptop', null]);
  // the frame's name when its files cannot be read
  assert.equal(guessKind('artsy-door/typing-mobile'), 'own'); assert.equal(guessKind('deck/06b-why'), 'slide'); assert.equal(guessKind('artsy-rooms/room'), null);
  // not known at all: Marver's own choice, unless the step plays it as a prototype
  const r2 = room(); const p2 = player(r2);
  p2.walk.start('wedding', [{ ...play('artsy-rooms/room'), say: 'A.' }, { ...play('artsy-rooms/room', { as: 'prototype' }), say: 'B.' }], { pace: 'auto' });
  await played(r2, p2.issued, 1); await played(r2, p2.issued, 2);
  assert.deepEqual(moves(p2.sent).map((x) => x.steps[0].device ?? null), [null, 'fill']);
});

test('B127 his "fill window" re-plays the page at Fill Window and sticks; the agent\'s own canvas.drive device sticks; a device the canvas lacks is dropped', async () => {
  const r = room(); let bad = false;
  const { issued, sent, walk } = player(r, (steps) => (bad && steps.some((s) => s.device === 'tv') ? { ok: false, error: { code: 'bad', message: 'no device "tv" - there is mobile, laptop, fill' } } : OK), { kind: () => 'desktop' });
  walk.start('wedding', [{ ...play('artsy-rooms/room', { device: 'laptop' }), say: 'A.' }, { ...play('artsy-rooms/wire'), say: 'B.' }, { ...play('artsy-rooms/confirmed'), say: 'C.' }, { ...play('artsy-rooms/choose'), say: 'D.' }], { pace: 'wait' });
  await played(r, issued, 1);
  await until(() => walk.state().status === 'waiting');
  assert.equal(walk.onHuman('Show it in fill window, please.'), 'control');
  assert.equal((await walk.landing()).landed, true);
  assert.deepEqual(moves(sent).at(-1).steps, [{ do: 'play', frame: 'artsy-rooms/room', device: 'fill' }], 'his choice wins on this page, over the one the step named');
  walk.onHuman('next');
  await until(() => lastPlay(sent)?.frame === 'artsy-rooms/wire');
  assert.equal(lastPlay(sent).device, 'fill', 'and sticks for the pages after');
  await heard(r, issued, 'B.'); await until(() => walk.state().status === 'waiting');
  walk.noteDevice(CANVAS.id, [{ do: 'play', frame: 'artsy-rooms/wire', device: 'laptop' }], 'wedding'); // Wedding's own canvas.drive
  assert.equal(walk.state().device, 'laptop');
  walk.onHuman('next');
  await until(() => lastPlay(sent)?.frame === 'artsy-rooms/confirmed');
  assert.equal(lastPlay(sent).device, 'laptop');
  await heard(r, issued, 'C.'); await until(() => walk.state().status === 'waiting');
  bad = true;
  walk.control('device', { device: 'tv', by: 'wedding' });
  assert.equal((await walk.landing()).landed, true, 'played at its own size instead');
  assert.equal(walk.state().device, undefined);
  assert.ok(walks(r).some((e) => /device tv dropped/.test(e.text)));
  walk.onHuman('next');
  await until(() => lastPlay(sent)?.frame === 'artsy-rooms/choose');
  assert.equal(lastPlay(sent).device, 'fill', 'back to the default for a desktop page');
  walk.stop();
});

// ---------- B128: what is on screen goes with the ask ----------
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-tour-'));
const HOME = path.join(TMP, 'marver-home'); const ROOT = path.join(TMP, 'wedding');
before(() => {
  fs.mkdirSync(path.join(HOME, 'running'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'running', 'slot-5.json'), JSON.stringify({ port: 4809, url: 'http://localhost:4809/', root: ROOT }));
  fs.mkdirSync(path.join(ROOT, 'design', 'scenes', 'artsy-rooms'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'design', 'config.ts'), 'export default {\n  viewports: {\n    mobile: { width: 390, height: 844 },\n    laptop: { width: 1280, height: 800 },\n    "macbook-16": { width: 1728, height: 1117 },\n  },\n  themes: ["light"],\n}\n');
  fs.writeFileSync(path.join(ROOT, 'design', 'scenes', 'artsy-rooms', 'wire.tsx'), "export const meta = {\n  title: 'Rooms - held, and the transfer',\n  viewport: 'laptop',\n}\nexport default function W() { return null }\n");
  fs.writeFileSync(path.join(ROOT, 'design', 'scenes', 'artsy-rooms', 'wire-mobile.tsx'), "export const meta = {\n  title: 'Rooms - the transfer (phone)',\n  viewport: 'mobile',\n}\n");
  fs.writeFileSync(path.join(ROOT, 'design', 'scenes', 'artsy-rooms', 'cover.tsx'), "export const meta = { title: 'Cover', slide: true }\n");
  const pkg = path.join(ROOT, 'node_modules', '@marver-design', 'marver');
  fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: '0.47.0', bin: { marver: 'dist/cli.mjs' } }));
  fs.writeFileSync(path.join(pkg, 'dist', 'cli.mjs'), '');
});
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('B127 a frame\'s size is read from the canvas\'s own folder (the running registry, its meta, its viewports)', () => {
  const ctx = { marverHome: HOME };
  assert.equal(canvasRoot(ctx, CANVAS.url), ROOT);
  assert.equal(canvasRoot(ctx, 'http://localhost:4810/'), null);
  assert.deepEqual(frameInfo(ROOT, 'artsy-rooms/wire'), { file: path.join(ROOT, 'design', 'scenes', 'artsy-rooms', 'wire.tsx'), viewport: 'laptop', width: 1280, slide: false, title: 'Rooms - held, and the transfer', kind: 'desktop', phone: false });
  assert.equal(frameKind(ctx, CANVAS.url, 'artsy-rooms/wire-mobile'), 'own');
  assert.equal(frameKind(ctx, CANVAS.url, 'artsy-rooms/cover'), 'slide');
  assert.equal(frameKind(ctx, CANVAS.url, 'artsy-rooms/nope'), null);
  assert.equal(frameInfo(ROOT, '../../etc/passwd'), null);
});

test('B128 replay 15:49:48: "Could Codex please analyze the entire slide?" carries the frame on screen and a screenshot of it', async () => {
  assert.ok(aboutScreen('Could Codex please analyze the entire slide?'));
  assert.ok(aboutScreen('what do you think of this page'));
  assert.ok(!aboutScreen('what time is it in Marrakech'));
  const shots = [];
  const SESSION = fs.mkdtempSync(path.join(TMP, 'session-'));
  const r = room({ dir: SESSION, marverHome: HOME, shotRun: async (cmd, args, o) => { fs.mkdirSync(path.join(ROOT, 'design', '.local', 'shots'), { recursive: true }); fs.writeFileSync(path.join(ROOT, 'design', '.local', 'shots', `${args[2].replace('/', '--')}--light.png`), 'png'); shots.push({ args, cwd: o.cwd }); await sleep(30); return { code: 0, out: JSON.stringify({ results: [{ frame: args[2], ok: true, path: `design/.local/shots/${args[2].replace('/', '--')}--light.png`, width: 1280, height: 800 }] }) }; } });
  const c = createCanvas(r.ctx); r.ctx.canvas = c;
  c.report({ tab: CANVAS.id, status: 'ready', version: '0.47.0', state: { mode: 'prototype', board: 'site-artsy', frame: 'artsy-rooms/wire', title: null } });
  const push = r.ctx.bus.push; // the canvas answers the fresh read of its state
  r.ctx.bus.push = (type, p) => { push(type, p); if (type === 'canvas' && p.drive) setTimeout(() => c.report({ tab: p.drive.tab, answer: { id: p.drive.cmd.id, ok: true, done: 1, ms: 0, visible: true, state: { mode: 'prototype', board: 'site-artsy', frame: 'artsy-rooms/wire', title: null, slide: null } } }), 5); };
  const sc = await screenContext(r.ctx);
  assert.match(sc.line, /On the screen now \(what Nic is looking at\): the Marver canvas wedding-canvas\.url/);
  assert.match(sc.line, /prototype at the frame artsy-rooms\/wire \("Rooms - held, and the transfer"\), a laptop frame/);
  // review r1: the shot is in the session folder (every engine's job reads it), never a path into the canvas's repo
  const inRoom = path.join(SESSION, 'shots', 'artsy-rooms--wire.png');
  assert.ok(sc.line.includes(inRoom), sc.line); assert.ok(fs.existsSync(inRoom)); assert.ok(!sc.line.includes(ROOT));
  assert.equal(sc.data.shot_url, '/shots/artsy-rooms--wire.png');
  // a remote agent (another machine) gets the room's address for it
  assert.match((await screenContext(r.ctx, { remote: true })).line, /the room serves it at \/shots\/artsy-rooms--wire\.png/);
  assert.match(sc.line, /never guess which page it is/);
  assert.deepEqual(shots[0].args.slice(1), ['shot', 'artsy-rooms/wire', '--json']); assert.equal(shots[0].cwd, ROOT);
  // the same frame again within a minute: the same shot
  assert.equal(shots.length, 1);
  // a shot slower than the wait: the path it lands at, said as on its way
  const r2 = room({ dir: SESSION, marverHome: HOME, shotRun: async () => { await sleep(400); return { code: 0, out: '{"results":[]}' }; } });
  r2.ctx.canvas = { drive: async () => ({ ok: true, state: { mode: 'prototype', frame: 'artsy-rooms/wire-mobile' } }), status: () => ({ canvases: [] }) };
  const sc2 = await screenContext(r2.ctx, { wait: 20 });
  assert.match(sc2.line, /being made and lands in a second or two: .*shots\/artsy-rooms--wire-mobile\.png/);
  assert.equal(sc2.data.shot, path.join(SESSION, 'shots', 'artsy-rooms--wire-mobile.png')); assert.equal(sc2.data.viewport, 'mobile');
  assert.ok(shotPath(ROOT, 'x/y').endsWith(path.join('design', '.local', 'shots', 'x--y--light.png')));
  // review r1: a document on the stage and the canvas beside it: the canvas is the one read (the one the driver moves)
  const doc = { id: 'notes.md', kind: 'markdown', url: '/artifacts/notes.md' };
  const r4 = room({ dir: SESSION, marverHome: HOME, shotRun: r.ctx.shotRun, artifacts: { list: () => [doc, CANVAS], find: (n) => [doc, CANVAS].find((a) => a.id === n) || null },
    view: { get: () => ({ layout: { stage: 'open' }, stage: { tab: 'notes.md', beside: CANVAS.id } }) } });
  r4.ctx.canvas = { drive: async () => ({ ok: true, state: { mode: 'prototype', frame: 'artsy-rooms/wire' } }), status: () => ({ canvases: [] }) };
  const sc4 = await screenContext(r4.ctx);
  assert.match(sc4.line, /the Marver canvas wedding-canvas\.url \(with notes\.md in the main pane\)/); assert.equal(sc4.data.frame, 'artsy-rooms/wire');
  // a room page: the file itself
  const page = { id: 'rooms-alt.html', kind: 'html', url: '/artifacts/rooms-alt.html' };
  const r3 = room({ dir: path.join(TMP, 'session'), artifacts: { list: () => [page], find: (n) => (n === page.id ? page : null) }, view: { get: () => ({ layout: { stage: 'full' }, stage: { tab: page.id, highlight: 'prices' } }) } });
  const sc3 = await screenContext(r3.ctx);
  assert.match(sc3.line, /rooms-alt\.html, pointing at prices\. It is a room page: read it at .*artifacts\/rooms-alt\.html/);
  c.close();
});

test('B128 the ask itself: the screen goes with it apart from the ask; tour questions never wait; the task is reserved first', async () => {
  const { createTasks } = await import('../server/tasks.mjs');
  const { askedToSee } = await import('../server/directives.mjs');
  const { deckAsked } = await import('../server/deck.mjs');
  const dir = fs.mkdtempSync(path.join(TMP, 'tasks-'));
  const { createFileStore } = await import('../server/store.mjs');
  const calls = []; let slow = 0;
  const LINE = 'On the screen now: the slide artsy-rooms/wire. A screenshot: /x/wire.png. Open it before you answer.';
  const r = room({ dir, store: createFileStore(dir), screenContext: async (o) => { calls.push(o); if (slow) await sleep(slow); return { line: LINE, data: { frame: 'artsy-rooms/wire' } }; } });
  r.ctx.config.participants.push({ id: 'codex', kind: 'agent', name: 'Codex', runtime: 'codex' });
  r.ctx.jobs = { start: () => 'j1', cancel() {}, list: () => [] };
  const tasks = await createTasks(r.ctx, { startJob: () => 'j1' });
  r.ctx.tasks = tasks;
  const a = (await tasks.create({ to: 'codex', ask: 'What do you think of this page?', expects: { kind: 'other' } }, 'human')).task;
  // review r1: the ask stays his words; what reads his intent (a show, a deck) never sees the room's line
  assert.equal(a.ask, 'What do you think of this page?');
  assert.equal(a.screen.line, LINE); assert.equal(a.screen.frame, 'artsy-rooms/wire');
  assert.match(tasks.promptOf(a), /What do you think of this page\?\n\nOn the screen now/);
  if (askedToSee) assert.equal(!!askedToSee(r.ctx, a.ask), false);
  assert.equal(!!deckAsked(a.ask), false);
  assert.equal(calls[0].wait, undefined, 'about the screen: it waits for the shot (up to its bound)');
  const b = (await tasks.create({ to: 'codex', ask: 'What time is it in Marrakech?', expects: { kind: 'other' } }, 'human')).task;
  assert.equal(b.screen, undefined);
  // the real tour question's prompt (it names a step and a slide): the human's words decide, and it never waits
  const ask = 'Nic said, during your walkthrough (step 2 of 5, slide 2 of 5, showing wedding-canvas.url): "who pays the transfer fee?"\nThe walkthrough is paused on this step';
  const q = (await tasks.create({ to: 'codex', ask, said: 'who pays the transfer fee?', context: { walkthrough: 'w1', step: 2 }, expects: { kind: 'other' } }, 'human')).task;
  assert.equal(q.screen.line, LINE); assert.equal(calls.at(-1).wait, 0, 'a tour question goes out at once, the shot on its way');
  // said to the presenter by name during its tour (no walkthrough context passed): still the tour's screen
  r.ctx.walk = { running: () => true, state: () => ({ id: 'w2', by: 'codex', at: 3 }) };
  const d = (await tasks.create({ to: 'codex', ask: 'who pays the transfer fee?', addressedTurn: 'stt:x', expects: { kind: 'other' } }, 'human')).task;
  assert.equal(d.screen.line, LINE); assert.equal(calls.at(-1).wait, 0); assert.deepEqual(d.context, { walkthrough: 'w2', step: 4 });
  r.ctx.walk = null;
  // review r1 P1: the same words twice at once (the floor hand-off and the direct address, 15:49:48): one task
  slow = 200;
  const [x, y] = await Promise.all([
    tasks.create({ to: 'codex', ask: 'Could Codex please analyze the entire slide?', said: 'Could Codex please analyze the entire slide?', expects: { kind: 'other' } }, 'human'),
    tasks.create({ to: 'codex', ask: 'Could Codex please analyze the entire slide?', said: 'Could Codex please analyze the entire slide?', expects: { kind: 'other' } }, 'human'),
  ]);
  assert.equal(x.task.id, y.task.id, `one task, not ${x.task.id} and ${y.task.id}`);
});

// ---------- review r1 (Codex, 12 Dec): one test per P1, and the P2s ----------
test('review r1 P1: a move that did not land is never narrated, and the tour stays where the canvas is', async () => {
  const r = room(); let fail = false;
  const { issued, walk } = player(r, () => (fail ? { ok: false, error: { code: 'no-answer' } } : OK), { ms: 5 });
  const LABELS = [1, 2, 3].map((k) => ({ drive: [{ do: 'go', label: String(k) }], say: `Slide ${k}.` }));
  walk.start('wedding', LABELS, { pace: 'wait' });
  await played(r, issued, 1); await until(() => walk.state().status === 'waiting');
  fail = true;
  walk.control('next', { by: 'human' });
  assert.equal((await walk.landing()).landed, false);
  await sleep(50);
  assert.equal(issued.length, 1, 'slide 2 is never said over slide 1');
  assert.equal(walk.state().at, 0, 'still on slide 1'); assert.equal(walk.state().status, 'paused');
  fail = false;
  walk.onHuman('next'); // the same words again: the same move
  assert.equal((await walk.landing()).landed, true);
  await until(() => issued.length === 2); assert.equal(issued[1].text, 'Slide 2.');
  walk.stop();
});

test('review r1 P1: landing waits for the move\'s own outcome; a slow canvas shown by its address is "on screen", never "did not move"', async () => {
  const r = room(); let slow = false;
  const { issued, walk } = player(r, () => (slow ? { ok: false, error: { code: 'no-answer' } } : OK), { ms: 5 });
  walk.start('wedding', [ROOMS[0], ROOMS[1]], { pace: 'wait' });
  await played(r, issued, 1); await until(() => walk.state().status === 'waiting');
  slow = true;
  walk.control('next', { by: 'wedding' });
  const quick = await walk.landing(1); // a caller that cannot wait: still on its way, not failed
  assert.equal(quick.landed, null); assert.equal(quick.pending, true);
  const m = await walk.landing();
  assert.equal(m.landed, true); assert.equal(m.how, 'address');
  assert.ok(m.ms < PAINT_MS_SEEN, 'done once shown, before the line\'s paint wait');
  walk.stop();
});
const PAINT_MS_SEEN = 1500;

test('review r1 P1: a device change replays the frame on screen, never a relative command', async () => {
  const r = room();
  const { issued, sent, walk } = player(r, (steps) => ({ ...OK, state: { frame: steps.some((x) => x.do === 'next') ? 'artsy-rooms/room-photo' : 'artsy-rooms/room', mode: 'prototype' } }), { kind: () => 'desktop' });
  walk.start('wedding', [ROOMS[0], { drive: [{ do: 'next' }], say: 'The photo.' }], { pace: 'auto' });
  await played(r, issued, 1); await until(() => issued.length === 2);
  const nexts = () => sent.filter((x) => x.steps.some((y) => y.do === 'next')).length;
  assert.equal(nexts(), 1);
  walk.control('device', { device: 'laptop', by: 'human' });
  assert.equal((await walk.landing()).landed, true);
  assert.equal(nexts(), 1, 'no second next');
  assert.deepEqual(moves(sent).at(-1).steps, [{ do: 'play', frame: 'artsy-rooms/room-photo', as: 'prototype', device: 'laptop' }]);
  // a relative page the canvas never named: said, not guessed
  const r2 = room(); const p2 = player(r2, () => ({ ...OK, state: {} }));
  p2.walk.start('wedding', [{ drive: [{ do: 'next' }], say: 'One.' }], { pace: 'wait' });
  await until(() => p2.issued.length === 1);
  p2.walk.control('device', { device: 'fill', by: 'human' });
  const m = await p2.walk.landing();
  assert.equal(m.landed, false); assert.match(m.why, /no frame the room knows/);
  p2.walk.stop(); walk.stop();
});

test('review r1 P2: back follows the pages the canvas showed, not the commands (play, next, next)', async () => {
  const r = room(); let n = 0;
  const FR = ['deck/01-a', 'deck/02-b', 'deck/03-c'];
  const { issued, sent, walk } = player(r, (steps) => { if (steps.some((x) => x.do === 'play')) n = FR.indexOf(steps.find((x) => x.do === 'play').frame); else if (steps.some((x) => x.do === 'next')) n += 1; return { ...OK, state: { frame: FR[n], mode: 'slides', slide: { n: n + 1, of: 3, label: String(n + 1) } } }; });
  walk.start('wedding', [{ drive: [{ do: 'play', frame: FR[0] }], say: 'A.' }, { drive: [{ do: 'next' }], say: 'B.' }, { drive: [{ do: 'next' }], say: 'C.' }], { pace: 'auto' });
  await played(r, issued, 1); await played(r, issued, 2); await until(() => issued.length === 3);
  walk.onHuman('back');
  assert.equal((await walk.landing()).landed, true);
  assert.equal(walk.state().at, 1, 'the second screen, not the first');
  assert.deepEqual(moves(sent).at(-1).steps, [{ do: 'play', frame: 'deck/02-b', as: 'slides' }], 'played by its frame, never a next');
  walk.stop();
});

test('review r1 P2: a pause settles a move on its way; a held tour started at wait stays held; continuing the deck keeps the hold', async () => {
  const r = room();
  const { issued, walk } = player(r, () => OK, { ms: 300 });
  walk.start('wedding', ROOMS.slice(0, 2), { pace: 'wait' });
  await played(r, issued, 1); await until(() => walk.state().status === 'waiting');
  walk.control('next', { by: 'wedding' });
  const t0 = Date.now(); const p = walk.landing();
  walk.control('pause', { by: 'human' });
  const m = await p;
  assert.equal(m.landed, false); assert.match(m.why, /paused before it landed/); assert.ok(Date.now() - t0 < 200);
  assert.equal(walk.state().held, true, 'held although it was already at wait');
  walk.stop();
  // a question on a wait tour, the answer, then the agent's resume: it stays
  const r2 = room(); const p2 = player(r2);
  p2.walk.start('wedding', ROOMS.slice(0, 2), { pace: 'wait' });
  await played(r2, p2.issued, 1); await until(() => p2.walk.state().status === 'waiting');
  assert.equal(p2.walk.onHuman('who pays the transfer fee for this?'), 'task');
  p2.walk.insert('wedding', [{ say: 'The guest does.' }], { at: 'now' });
  await played(r2, p2.issued, 2); await until(() => p2.walk.state().status === 'waiting');
  p2.walk.control('resume', { by: 'wedding' });
  await sleep(80); assert.equal(p2.issued.length, 2, 'never on past his page');
  // the same deck again (the agent restarts it): still held, at wait
  const DECKED = [{ drive: [{ do: 'play', frame: 'deck/01-a' }], say: 'A.' }, { drive: [{ do: 'play', frame: 'deck/02-b' }], say: 'B.' }];
  const r3 = room(); const p3 = player(r3);
  p3.walk.start('wedding', DECKED, { pace: 'auto' });
  await until(() => p3.issued.length === 1);
  p3.walk.control('pause', { by: 'human' });
  p3.walk.start('wedding', DECKED, {}); // its default pace is auto
  assert.equal(p3.walk.state().pace, 'wait'); assert.equal(p3.walk.state().held, true);
  p2.walk.stop(); p3.walk.stop();
});

test('review r1 P2: the device retry obeys his input; a numeric goto out of range changes nothing; what he says with a control goes to the presenter', async () => {
  const r = room(); let k = 0;
  const { issued, shown, walk } = player(r, (steps) => (steps[0].do === 'prepare' ? OK : steps.some((x) => x.device === 'tv') ? { ok: false, error: { code: 'bad', message: 'no device "tv"' } } : ++k > 1 ? { ok: false, error: { code: 'interrupted', input: 'press' } } : OK), { kind: () => 'desktop' });
  walk.start('wedding', ROOMS.slice(0, 2), { pace: 'wait' });
  await played(r, issued, 1); await until(() => walk.state().status === 'waiting');
  walk.control('device', { device: 'tv', by: 'wedding' });
  const m = await walk.landing();
  assert.equal(m.landed, false); assert.equal(shown.length, 0, 'nothing shown over his move');
  assert.equal(walk.state().status, 'paused');
  walk.stop();
  // goto 99 on an automatic tour: refused, the pace and the line untouched
  const r2 = room(); const p2 = player(r2);
  p2.walk.start('wedding', ROOMS.slice(0, 2), { pace: 'auto' });
  await until(() => p2.issued.length === 1);
  assert.throws(() => p2.walk.control('goto', { n: 99, by: 'human' }), /there are 2 steps/);
  assert.equal(p2.walk.state().pace, 'auto'); assert.equal(p2.walk.state().status, 'playing');
  assert.ok(!r2.pushes.some((x) => x.cancel), 'the line was not cut');
  // "Go back. I'm still stuck here." : the back; the remark is context, nobody's task (B131: "Stop. I'm eating.")
  p2.walk.onCanvasHand(CANVAS.id, 'press', {});
  assert.equal(p2.walk.onHuman("Go back. I'm still stuck here."), 'control');
  await sleep(30);
  assert.equal(r2.created.length, 0);
  assert.ok(walks(r2).some((e) => e.data?.context && /still stuck here/.test(e.text)));
  // a question with it is the presenter's, with the move already made
  assert.equal(p2.walk.onHuman('Go back. What is this button?'), 'control');
  await until(() => r2.created.length === 1);
  assert.equal(r2.created[0].to, 'wedding'); assert.equal(r2.created[0].said, 'What is this button?');
  assert.match(r2.created[0].ask, /with a "back" the room has already done/);
  p2.walk.stop();
});

test('review r1 P2: a move waiting out the hold is dropped when its ask is settled or the room closes', async () => {
  const tasks = [{ id: 't18', from: 'human', to: 'wedding', status: 'accepted', created: ago(2000), said: ['keep the main price per night'] }];
  const { r, c } = canvasRoom(tasks);
  c.report({ tab: CANVAS.id, hand: 'press', state: {} });
  const p = c.drive([{ do: 'play', frame: 'artsy-rooms/room' }], { by: 'wedding', humanWins: true });
  tasks[0].status = 'delivered'; tasks.splice(0, 1); // delivered meanwhile
  const a = await p;
  assert.equal(a.ok, false); assert.equal(a.error.code, 'cancelled');
  assert.equal(r.pushes.filter((x) => x.type === 'canvas' && x.drive).length, 0, 'nothing moved');
  // the room closing ends it at once
  const t2 = [{ id: 't19', from: 'human', to: 'wedding', status: 'accepted', created: ago(2000), said: ['what is the deposit'] }];
  const { c: c2 } = canvasRoom(t2);
  c2.report({ tab: CANVAS.id, hand: 'press', state: {} });
  const t0 = Date.now(); const p2 = c2.drive([{ do: 'next' }], { by: 'wedding', humanWins: true });
  c2.close();
  assert.equal((await p2).error.code, 'cancelled'); assert.ok(Date.now() - t0 < 200);
  // the coordinator: only an ask for a change of view lifts the hold
  const { asksForMove } = await import('../server/canvas.mjs');
  for (const t of ['I wanted the field window view, which is different', 'switch to fill window', 'go back to the lodge page', 'make it full screen']) assert.ok(asksForMove(t), t);
  for (const t of ['What do you think of this page?', 'analyze this page', 'I like this page', 'change the price on this page', 'make the page title bigger']) assert.ok(!asksForMove(t), t);
});
