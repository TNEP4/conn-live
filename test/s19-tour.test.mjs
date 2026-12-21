// S19 (17 Dec, Test 7: Alpha presents the non-Alpha-parent deck): docs/backlog.md B268 to B272 and B279.
// - B268: the presenting guides say meaning first, never over-describe, one beat per slide, back means back, never silent.
// - B269: walkthrough.remove and walkthrough.undo_insert; a back or restart inside a longer turn is the room's goto.
// - B270: "Sorry, can you go back to the slide, please?" and the other tour moves are the room's, in about a second,
//   never a task; a goto that fails lists the valid numbers and names.
// - B271: after a scroll, the line waits for the view to stop moving.
// - B272: a paused tour nobody speaks over says "Shall I continue?" once.
// - B279: no status pill above the orbs (only when they are hidden), tour controls shown on hover, a cue in the top bar.
// Words and timings are Test 7's own (feed.log and events.jsonl of 2026-12-17-test-7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as F from '../server/floor.mjs';
import { parseControl, createWalkthrough, navIn, REJECTS, saysYes, NUDGE_LINE } from '../server/walkthrough.mjs';
import { ACTIONS } from '../server/actions.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TC = await import('../app/src/lib/tour-cue.ts');
const SB = await import('../app/src/lib/stage-bar.ts');
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(5); } }

// Nic's exact words (STT lines of Test 7)
const BACK_TO_SLIDE = 'Sorry, can you go back to the slide, please?'; // 18:05:48
const BACK_TO_EIGHT = "Go back to slide eight when you're ready."; // 17:54:55
const CONTINUE_WHERE = 'Please continue from where you stopped.'; // 17:57:16
const CONTINUE_NOW = "Alpha, you can continue from where you are now whenever you're ready."; // 17:56:25
const PAUSE_HERE = 'Pause here, please, Alpha.'; // 18:06:09
const RESTART = "Okay, Alpha, just on this slide, to showcase bits the tour. And also, like, we just went too quickly to the slide before. I think here you're just overapplying and over-indexing in my previous comment of, like, explaining what's on the screen. I think here you could have done a better job at, like, very cleanly, like, explaining what the actual, like, slide was about. Just understanding the point and correctly explaining it, because, like, I didn't understand slide nine that well. And I think sometimes it's okay not to talk too much about what's on the slide, but talk more about the meaning and letting the slide illustrate it. So I'd love you to, like, go back to slide eight, start from slide eight again, and then, like, make sure you make the right decisions: what to show, what to say, and how, so we can do a better job."; // 17:54:20
const REJECT = 'Stop. This is not my request.'; // 17:54:53

// ---------- 1. B270: the words ----------
test('B270: Test 7\'s tour moves are controls: back to the slide, slide eight when ready, continue from where you stopped, pause here', () => {
  const names = { names: ['Alpha'] };
  assert.deepEqual(parseControl(BACK_TO_SLIDE, names), { op: 'back', to: 'slide' }, '18:05:48: a task to Alpha, 17 s, two failed gotos');
  assert.deepEqual(parseControl(BACK_TO_EIGHT, names), { op: 'goto', n: 8 });
  assert.deepEqual(parseControl(CONTINUE_WHERE, names), { op: 'resume' });
  assert.deepEqual(parseControl(CONTINUE_NOW, names), { op: 'resume' });
  assert.deepEqual(parseControl(PAUSE_HERE, names), { op: 'pause' });
  for (const t of ['Back.', 'Previous.', 'Go back.', 'The slide before.', 'Go back to the previous slide, please.', 'Can you go back to the slide before?']) assert.equal(parseControl(t, names)?.op, 'back', t);
  for (const t of ['Next.', 'Next slide, please.', 'Go to the next slide.']) assert.equal(parseControl(t, names)?.op, 'next', t);
  for (const [t, n] of [['Go to slide 9.', 9], ['Go to slide nine.', 9], ['Slide twelve, please.', 12]]) assert.deepEqual(parseControl(t, names), { op: 'goto', n }, t);
  assert.deepEqual(parseControl('Start from slide eight again.', names), { op: 'goto', n: 8, present: true }, 'a restart presents the slide again');
  assert.deepEqual(parseControl('Restart from slide 8.', names), { op: 'goto', n: 8, present: true });
  // not a move
  for (const t of ['Can you explain the slide?', 'Why did you go back to the slide?', 'I like the slide before.', 'Wait, who decides in this room?']) assert.notEqual(parseControl(t, names)?.op, 'back', t);
});

test('B269: a back or restart inside a long comment, and "This is not my request."', () => {
  assert.equal(navIn(RESTART), 8);
  assert.equal(navIn('Why did you go back to slide 3?'), null);
  assert.equal(navIn("Don't go back to slide 3, it's fine."), null);
  assert.ok(REJECTS.test(REJECT));
  assert.ok(REJECTS.test("That's not what I asked."));
  assert.ok(!REJECTS.test('This is good. I love the question stop.'), '17:55:58 is praise');
  assert.ok(saysYes('Yes.')); assert.ok(saysYes('Yeah, go ahead, Alpha.', ['Alpha'])); assert.ok(!saysYes('No.')); assert.ok(!saysYes('Yes, but make the price bigger.'));
});

// ---------- 2. a stub room and player (test/b155-tour-present.test.mjs) ----------
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'coral' },
];
const TAB = 'alpha-canvas.url'; const URL0 = 'http://localhost:4805/';
function stubRoom(extra = {}) {
  const events = []; const created = []; const pushes = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Nic' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src0, tag, text, o) => events.push({ src: src0, tag, text, data: o?.data, at: Date.now() }), push: (type, payload) => pushes.push({ type, ...payload }), clients: new Set(['tab']), recent: [] },
    chatPost: (m) => m, artifacts: { list: () => [], find: () => null }, view: { get: () => ({ stage: { tab: TAB } }) },
    tasks: { create: async (spec, by) => { created.push({ ...spec, by, at: Date.now() }); return { task: { id: `t${created.length}` } }; }, list: () => [] }, addressOf: () => null,
    handFloor: async () => {}, inject() {}, sysItem: (x) => x, paintMs: 0, clipWaitMs: 5000, floorWaitMs: 300, wheelMs: 120, nudgeMs: 0,
    ...extra,
  };
  return { ctx, events, created, pushes };
}
const OK = { ok: true, visible: true, done: 1, ms: 20, state: {} };
function stubPlayer(r, { auto = true, answer = () => OK, delay = 10, render = null } = {}) {
  const issued = []; const sent = []; let n = 0;
  r.ctx.walk = createWalkthrough(r.ctx, {
    render: render || (async () => { await sleep(2); return `/audio/say-${++n}.mp3`; }), clone: async (u) => `${u}-again-${++n}`,
    issue: (by, text, url, o) => { issued.push({ text, url, at: Date.now(), o }); F.onClipIssued(r.ctx, by, url); if (auto) setTimeout(() => F.onClipFate(r.ctx, url, 'played'), 15); },
    show: async () => ({ ok: true }),
    drive: async (by, steps, o) => {
      if (o?.alive && !o.alive()) return { ok: false, error: { code: 'cancelled' } };
      sent.push({ steps, at: Date.now() }); if (steps[0].do !== 'prepare') await sleep(typeof delay === 'function' ? delay(steps) : delay);
      return { ...answer(steps, sent.length), tab: o?.tab || TAB };
    },
    canvasOf: () => ({ id: TAB, url: URL0 }),
  });
  return { issued, sent, walk: r.ctx.walk };
}
const moves = (sent) => sent.filter((x) => !['prepare', 'state'].includes(x.steps[0].do));
const lastFrame = (sent) => moves(sent).at(-1)?.steps.find((x) => x.do === 'play')?.frame;
const said = (issued) => issued.map((x) => x.text);
const walks = (r) => r.events.filter((e) => e.tag === 'WALK').map((e) => e.text);
const play = (frame, say) => ({ drive: [{ do: 'play', frame }], say });
const scroll = (say) => ({ drive: [{ do: 'scroll', by: 0.45 }], say });
// Test 7's w2 from slide 17 (the deck, then each concept walked by scrolls): na-deck/17, 08-host-kit, 2 scrolls, na-deck/18, 03-snapshot, 2 scrolls, na-deck/19
const W2 = [
  play('na-deck/17-swing-fair', 'Swing six: the kids\' business fair, as a kit.'),
  play('na-concepts/08-host-kit', 'Sarah is hosting a fair.'),
  scroll('Alfie drafted the invitation.'),
  scroll('The stalls, first names only.'),
  play('na-deck/18-swing-seen', 'Swing seven: your child, seen.'),
  play('na-concepts/03-snapshot', 'Max\'s first map, after fifteen minutes with Alfie.'),
  scroll('What Alpha would focus on first.'),
  scroll('And Marcus, a parent whose daughter started where Max is.'),
  play('na-deck/19-swing-alfie', 'Swing eight: Alfie for everyone.'),
];

// ---------- 3. B270: the room moves the tour itself ----------
test('B270 (18:05:48): "Sorry, can you go back to the slide, please?" on a screen after slide 18 goes back to slide 18 at once, no task', async () => {
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', W2, { pace: 'wait', slides: 23 });
  for (let k = 1; k <= 7; k++) { await until(() => walk.state()?.status === 'waiting' && issued.length === k); if (k < 7) walk.onHuman('Next.'); }
  assert.equal(walk.state().at, 6, 'on the first scroll of 03-snapshot');
  assert.equal(walk.state().slide, 18, 'the bar reads slide 18');
  const t0 = Date.now();
  assert.equal(walk.onHuman(BACK_TO_SLIDE), 'control');
  await until(() => lastFrame(sent) === 'na-deck/18-swing-seen' && walk.state()?.status === 'waiting');
  assert.ok(Date.now() - t0 < 1000, `about a second, not 17 (${Date.now() - t0} ms)`);
  assert.equal(walk.state().at, 4, 'the slide itself');
  assert.equal(r.created.length, 0, 'never a task to the presenter');
  await sleep(40);
  assert.equal(issued.length, 7, 'a page he heard: landed in silence (B156)');
  assert.ok(walks(r).some((x) => /back to the slide \(slide 18 of 23\) \(Nic\)/.test(x)), walks(r).join('\n'));
  // on the slide itself, "back to the slide" is the screen before
  walk.onHuman('Go back to the slide.');
  await until(() => lastFrame(sent) === 'na-concepts/08-host-kit' || walk.state()?.at === 3);
  walk.stop();
});

test('B270: "Go back to slide eight when you\'re ready.", "the slide before", "previous", "go to slide N" and "Pause here" never become tasks', async () => {
  const deck = Array.from({ length: 10 }, (_, i) => play(`na-deck/${String(i + 8).padStart(2, '0')}-slide`, `Slide ${i + 8}.`));
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', deck, { pace: 'wait', slides: 23 });
  for (let k = 1; k <= 4; k++) { await until(() => walk.state()?.status === 'waiting' && issued.length === k); if (k < 4) walk.onHuman('Next.'); }
  assert.equal(walk.state().slide, 11);
  for (const [t, frame] of [[BACK_TO_EIGHT, 'na-deck/08-slide'], ['Go to slide 10.', 'na-deck/10-slide'], ['The slide before.', 'na-deck/09-slide'], ['Previous.', 'na-deck/08-slide']]) {
    assert.equal(walk.onHuman(t), 'control', t);
    await until(() => lastFrame(sent) === frame && walk.state()?.status === 'waiting');
  }
  walk.onHuman('Next.'); await until(() => lastFrame(sent) === 'na-deck/09-slide');
  assert.equal(walk.onHuman(PAUSE_HERE), 'control');
  assert.equal(walk.onHuman(CONTINUE_WHERE), 'control');
  assert.equal(r.created.length, 0);
  walk.stop();
});

test('B270 (18:05:55, 18:06:00): a goto that misses lists the slides and the pages; the frame\'s own name is a page name', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r);
  walk.start('alpha', W2, { pace: 'wait', slides: 23 });
  await until(() => issued.length === 1);
  assert.throws(() => walk.control('goto', { n: 29, by: 'alpha' }), (e) => /slide 29 is not in this walkthrough \(slides 17 to 19\)\. n is the deck's own slide number\. Its pages by name: na-deck\/17-swing-fair, na-concepts\/08-host-kit, na-deck\/18-swing-seen/.test(e.message) && e.status === 400);
  assert.throws(() => walk.control('goto', { name: 'pricing', by: 'alpha' }), /no page called "pricing" in this walkthrough \(slides 17 to 19\)\. n is the deck's own slide number\. Its pages by name: /);
  walk.control('goto', { name: 'na-deck/18-swing-seen', by: 'alpha' });
  await until(() => walk.state()?.at === 4);
  walk.control('goto', { name: 'snapshot', by: 'alpha' });
  await until(() => walk.state()?.at === 5);
  walk.stop();
});

// ---------- 4. B269: back means back; take back what was added ----------
test('B269 (17:54:20): "go back to slide eight, start from slide eight again" inside his feedback: the room goes back, holds it, and the task says never insert', async () => {
  const deck = Array.from({ length: 6 }, (_, i) => play(`na-deck/${String(i + 7).padStart(2, '0')}-slide`, `Slide ${i + 7}.`));
  const r = stubRoom({ addressOf: () => null }); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', deck, { pace: 'auto', slides: 23 });
  await until(() => walk.state()?.slide === 10 && issued.length === 4);
  assert.equal(walk.onHuman(RESTART), 'task');
  await until(() => lastFrame(sent) === 'na-deck/08-slide' && walk.state()?.status === 'waiting');
  await until(() => r.created.length === 1);
  assert.match(r.created[0].ask, /The room already went back to slide 8, as he asked, and holds it/);
  assert.match(r.created[0].ask, /A back or a restart never inserts/);
  assert.match(r.created[0].ask, /never walkthrough\.insert pages to restart/);
  // the presenter's spoken answer plays on slide 8 and the tour stays there (17:54:41: it played on to slide 11)
  walk.insert('alpha', [{ say: 'Got it: the meaning first. I am on slide eight.' }], { at: 'now' });
  await until(() => issued.at(-1)?.text === 'Got it: the meaning first. I am on slide eight.');
  await until(() => walk.state()?.status === 'waiting');
  await sleep(80);
  assert.equal(lastFrame(sent), 'na-deck/08-slide', 'it stays on slide 8 until he says continue');
  assert.equal(walk.state().slide, 8);
  walk.stop();
});

test('B269 (17:54:53): "Stop. This is not my request." pauses and asks the presenter to withdraw it; walkthrough.undo_insert and walkthrough.remove take steps back', async () => {
  const deck = Array.from({ length: 4 }, (_, i) => play(`na-deck/${String(i + 8).padStart(2, '0')}-slide`, `Slide ${i + 8}.`));
  const r = stubRoom(); const { issued, walk } = stubPlayer(r);
  walk.start('alpha', deck, { pace: 'wait', slides: 23 });
  await until(() => walk.state()?.status === 'waiting' && issued.length === 1);
  // Alpha's re-plan queued pages nobody asked for (17:54:55)
  const extra = ['na-concepts/06-ask-alfie', 'na-concepts/07-guest-afternoon'].map((f) => play(f, f));
  walk.insert('alpha', extra, { at: 'end' });
  assert.equal(walk.state().n, 6);
  assert.equal(walk.onHuman(REJECT), 'control');
  await until(() => r.created.length === 1);
  assert.match(r.created[0].ask, /He rejected what you just did: withdraw it now \(walkthrough\.undo_insert/);
  // undo: its last insert goes
  walk.undoInsert('alpha');
  assert.equal(walk.state().n, 4);
  assert.ok(walks(r).some((x) => /2 steps removed \(its last insert\): 4 left/.test(x)));
  assert.throws(() => walk.undoInsert('alpha'), /nothing was inserted/);
  // remove from a step on, and listed steps; never a step already played
  walk.remove('alpha', { from: 4 });
  assert.equal(walk.state().n, 3);
  assert.throws(() => walk.remove('alpha', { steps: [1] }), /already played/);
  walk.remove('alpha', { steps: [3] });
  assert.equal(walk.state().n, 2);
  assert.equal(walk.remove('director', { from: 2 }), null, 'only its own tour');
  walk.stop();
});

test('B269: an inserted answer on screen taken back: the tour waits on the page it belonged to', async () => {
  const deck = Array.from({ length: 3 }, (_, i) => play(`na-deck/0${i + 1}-slide`, `Slide ${i + 1}.`));
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r, { auto: false });
  walk.start('alpha', deck, { pace: 'auto' });
  await until(() => issued.length === 1); F.onClipFate(r.ctx, issued[0].url, 'played');
  await until(() => issued.length === 2);
  walk.insert('alpha', [{ say: 'One minute, and I restart from slide eight.' }], { at: 'now' });
  await until(() => issued.length === 3);
  walk.undoInsert('alpha');
  await until(() => walk.state()?.status === 'waiting');
  assert.equal(walk.state().at, 1); assert.equal(walk.state().n, 3);
  assert.equal(lastFrame(sent), 'na-deck/02-slide');
  walk.stop();
});

test('B269: walkthrough.remove and walkthrough.undo_insert are agent actions; walkthrough.control says the room handles his moves', () => {
  const rm = ACTIONS.find((a) => a.name === 'walkthrough.remove');
  const undo = ACTIONS.find((a) => a.name === 'walkthrough.undo_insert');
  assert.deepEqual(rm.who, ['agent']); assert.deepEqual(undo.who, ['agent']);
  assert.deepEqual(Object.keys(rm.schema.properties).sort(), ['from_step', 'inserted', 'steps']);
  assert.match(rm.description, /This is not my request/);
  const ctl = ACTIONS.find((a) => a.name === 'walkthrough.control');
  assert.match(ctl.description, /"go back to the slide"/);
  assert.match(ctl.description, /A back or a restart never inserts steps/);
  assert.match(src('docs/actions.md'), /### walkthrough\.remove/);
});

// ---------- 5. B271: a scroll lands before its line ----------
test('B271 (18:04:04, "you were like one scroll late"): the line after a scroll waits until two state reads agree', async () => {
  const tops = [250, 400, 400]; const reads = [];
  const answer = (steps) => {
    if (steps[0].do === 'scroll') return { ok: true, visible: true, done: 1, ms: 400, state: { mode: 'prototype', view: { w: 390, h: 800, top: 100, height: 2400 } } };
    if (steps[0].do === 'state') { reads.push(Date.now()); return { ok: true, done: 1, ms: 5, state: { mode: 'prototype', view: { w: 390, h: 800, top: tops[Math.min(reads.length - 1, tops.length - 1)], height: 2400 } } }; }
    return OK;
  };
  const r = stubRoom({ scrollPollMs: 20 }); const { issued, walk } = stubPlayer(r, { answer });
  walk.start('alpha', [play('na-concepts/05-founding', 'Denver has no campus yet.'), scroll('Hannah\'s founding number is a keepsake.')], { pace: 'auto' });
  await until(() => issued.length === 2);
  assert.equal(reads.length, 3, 'read until the view stood still (250, 400, 400)');
  assert.ok(issued[1].at >= reads[2], 'the line starts once the scroll landed');
  assert.ok(walks(r).some((x) => /step 2: the scroll landed after \d+ ms more: now its line/.test(x)));
  await until(() => !walk.running());
});

test('B271: a scroll whose view is already still costs one read; one with no view (an older canvas) plays at once; a play never reads', async () => {
  let reads = 0;
  const still = (steps) => (steps[0].do === 'state' ? (reads++, { ok: true, state: { view: { top: 300, height: 2400 } } }) : steps[0].do === 'scroll' ? { ok: true, visible: true, state: { view: { top: 300, height: 2400 } } } : OK);
  const r = stubRoom({ scrollPollMs: 10 }); const { issued, walk } = stubPlayer(r, { answer: still });
  walk.start('alpha', [play('na-concepts/05-founding', 'One.'), scroll('Two.')], { pace: 'auto' });
  await until(() => issued.length === 2);
  assert.equal(reads, 1);
  assert.ok(!walks(r).some((x) => /scroll landed/.test(x)), 'nothing to say when it had landed');
  await until(() => !walk.running());
  const r2 = stubRoom({ scrollPollMs: 10 }); const p2 = stubPlayer(r2);
  p2.walk.start('alpha', [play('na-concepts/05-founding', 'One.'), scroll('Two.')], { pace: 'auto' });
  await until(() => p2.issued.length === 2);
  assert.equal(p2.sent.filter((x) => x.steps[0].do === 'state').length, 0);
  await until(() => !p2.walk.running());
});

test('B271: a scroll that never stops moving plays its line at the cap, and says so', async () => {
  let top = 0;
  const moving = (steps) => (steps[0].do === 'state' ? { ok: true, state: { view: { top: (top += 50), height: 2400 } } } : steps[0].do === 'scroll' ? { ok: true, visible: true, state: { view: { top: 0, height: 2400 } } } : OK);
  const r = stubRoom({ scrollPollMs: 10, scrollSettleMs: 150 }); const { issued, walk } = stubPlayer(r, { answer: moving });
  const t0 = Date.now();
  walk.start('alpha', [scroll('Still moving.')], { pace: 'auto' });
  await until(() => issued.length === 1);
  assert.ok(Date.now() - t0 >= 150 && Date.now() - t0 < 1500);
  assert.ok(walks(r).some((x) => /the scroll was still moving after 150 ms: the line plays/.test(x)));
  await until(() => !walk.running());
});

// ---------- 6. B272: a paused tour is never silent ----------
test('B272 (18:09:36 to 18:10:06, "that was a weird stop"): a waiting tour says "Shall I continue?" after the quiet, once; his "yes" goes on', async () => {
  const deck = [play('na-deck/19-swing-alfie', 'Swing eight: Alfie for everyone.'), play('na-deck/20-city', 'This all becomes a movement.')];
  const r = stubRoom({ nudgeMs: 120 }); const { issued, walk } = stubPlayer(r);
  walk.start('alpha', deck, { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting' && issued.length === 1);
  await until(() => issued.length === 2, 2000);
  assert.equal(issued[1].text, NUDGE_LINE);
  assert.deepEqual(issued[1].o, { nudge: true });
  await sleep(400);
  assert.equal(issued.length, 2, 'once per pause');
  assert.ok(walks(r).some((x) => /after \d+ s of quiet: "Shall I continue\?" \(once per pause\)/.test(x)));
  assert.equal(walk.onHuman('Yes.'), 'control');
  await until(() => issued.length === 3);
  assert.equal(issued[2].text, 'This all becomes a movement.');
  await until(() => !walk.running() || walk.state()?.status === 'waiting');
  walk.stop();
});

test('B272: never over him, never while someone else holds the floor or his ask is open; a comment nobody answered is acknowledged', async () => {
  const deck = [play('na-deck/08-clubs', 'Members invite members.'), play('na-deck/09-schools', 'The best schools.')];
  const r = stubRoom({ nudgeMs: 120 }); const { issued, walk } = stubPlayer(r);
  walk.start('alpha', deck, { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting' && issued.length === 1);
  r.ctx.humanTalkingAt = Date.now();
  await sleep(300);
  assert.equal(issued.length, 1, 'he is talking');
  r.ctx.humanTalkingAt = 0;
  r.ctx.floor = { to: 'director' };
  await sleep(300);
  assert.equal(issued.length, 1, 'Claude has the floor');
  r.ctx.floor = null;
  r.ctx.tasks.list = () => [{ to: 'alpha', from: 'human', status: 'working', created: new Date().toISOString() }];
  await sleep(300);
  assert.equal(issued.length, 1, 'his ask to Alpha is open: its answer is the acknowledgement');
  r.ctx.tasks.list = () => [];
  r.ctx.lastHuman = { text: 'This is good. I love the question stop.', at: Date.now() }; // 17:55:58
  await until(() => issued.length === 2, 2000);
  assert.equal(issued[1].text, `Noted. ${NUDGE_LINE}`);
  walk.stop();
  // quiet mode, or nudges off: nothing
  const q = stubRoom({ nudgeMs: 80, quiet: { since: 0, by: null } }); const pq = stubPlayer(q);
  pq.walk.start('alpha', deck, { pace: 'wait' });
  await until(() => pq.walk.state()?.status === 'waiting');
  await sleep(300);
  assert.equal(pq.issued.length, 1);
  pq.walk.stop();
});

// ---------- 7. B268: the guides ----------
test('B268: the presenting guides carry Nic\'s rules and Test 7\'s good and bad lines; no em dashes', () => {
  const teaching = src('skill/agent/teaching.md'); const marver = src('skill/agent/marver.md'); const making = src('skill/agent/making.md');
  for (const g of [teaching, marver, making]) {
    assert.match(g, /[Mm]eaning first/);
    assert.match(g, /[Nn]ever over-describe/);
    assert.match(g, /dotted grey/);
    assert.match(g, /what each slide is about/);
    assert.match(g, /pace: "wait"/);
    assert.match(g, /Shall I continue\?/);
    assert.match(g, /walkthrough\.undo_insert/);
    assert.doesNotMatch(g, /—/);
  }
  assert.match(teaching, /\| Good, slide 7 again \(17:51:08\) \|/);
  assert.match(teaching, /\| Bad, slide 9 \(17:52:51\) \|/);
  assert.match(teaching, /## Back means back/);
  assert.match(teaching, /never add steps he did not ask for/);
  assert.match(teaching, /acknowledge what he said in one line, then say that you wait/i);
  assert.match(marver, /Sorry, can you go back to the slide, please\?/);
});

// ---------- 8. B279: the UI ----------
test('B279: the top bar cue reads "Alpha presents · 7/23 · waiting"; the task pill only with the orbs hidden; the tour bar shows on hover', () => {
  assert.equal(TC.tourCue({ status: 'waiting', at: 21, n: 41, slide: 7, slides: 23 }, 'Alpha'), 'Alpha presents · 7/23 · waiting');
  assert.equal(TC.tourCue({ status: 'playing', at: 3, n: 9 }, 'Wedding'), 'Wedding presents · 4/9');
  assert.equal(TC.tourCue({ status: 'paused', at: 3, n: 9, slide: 2 }, 'Alpha'), 'Alpha presents · 2/2 · paused');
  assert.equal(TC.tourCue({ status: 'playing', at: 4, n: 9, slide: 3, slides: 9, inserted: true }, 'Alpha'), 'Alpha presents · 3/9 · an answer');
  assert.equal(TC.tourCue({ status: 'done', at: 8, n: 9 }, 'Alpha'), null);
  assert.equal(TC.tourCue(null, 'Alpha'), null);
  assert.equal(TC.taskPillShown('side'), false, 'the side orbit: the orbs show their own status');
  assert.equal(TC.taskPillShown('full'), false);
  assert.equal(TC.taskPillShown('mini'), true, 'the orbs hidden: the pill says what is in flight');
  assert.equal(SB.revealOnHover(['tour']), true);
  assert.equal(SB.revealOnHover(['tour', 'more']), true);
  assert.equal(SB.revealOnHover(['tour', 'proposal', 'more']), false, 'a proposal waits for an answer: always in sight');
  assert.equal(SB.revealOnHover(['address', 'more']), false);
  assert.equal(SB.revealOnHover(null), false);
  // wiring
  const call = src('app/src/components/call.tsx'); const top = src('app/src/components/topbar.tsx');
  const bar = src('app/src/components/stage-bar.tsx'); const art = src('app/src/components/artifacts.tsx');
  assert.doesNotMatch(call, /<TaskStrip/, 'no pill above the orbs');
  assert.match(top, /taskPillShown\(layout\.orb\) && <span[^>]*><TaskStrip compact \/><\/span>/);
  assert.match(top, /<AgendaRow compact=\{mini\} \/><\/span>\s*\{\/\*[^]*?\*\/\}\s*\{!mini && <span className="flex min-w-0"><TourCue \/><\/span>\}/);
  assert.match(top, /<LivePill \/>\s*\{\/\*[^]*?\*\/\}\s*\{mini && <span[^>]*><TourCue compact \/><\/span>\}/, 'the orb minimised: the cue rides beside the live pill');
  assert.match(bar, /<div data-reveal=\{hover \? "hover" : undefined\} className=\{cn\("flex min-w-0 max-w-full justify-center", hover && "opacity-0 transition-opacity duration-300 ease-out \[&:has\(:focus-visible\)\]:opacity-100 group-hover\/stage:opacity-100 pointer-coarse:opacity-100/);
  assert.doesNotMatch(bar, /focus-within:opacity-100/, 'review P3: a mouse click\'s focus does not hold the bar on the slide');
  assert.match(bar, /const hover = revealOnHover\(parts\) && !editing;/);
  assert.match(art, /className="group\/stage relative flex min-h-0 flex-1"/);
});

// ---------- 9. the review round (Codex, 17 items, 4 P1) ----------
const deckOf = (k, from = 1) => Array.from({ length: k }, (_, i) => play(`na-deck/${String(i + from).padStart(2, '0')}-slide`, `Slide ${i + from}.`));

test('review P1: a restart from a slide says its line again with a fresh clip URL (the browser dedupes clips by URL)', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r);
  walk.start('alpha', deckOf(3), { pace: 'wait', slides: 3 });
  for (let k = 1; k <= 2; k++) { await until(() => walk.state()?.status === 'waiting' && issued.length === k); if (k < 2) walk.onHuman('Next.'); }
  assert.equal(walk.onHuman('Start from slide one again.'), 'control');
  await until(() => issued.length === 3);
  assert.equal(issued[2].text, 'Slide 1.');
  assert.notEqual(issued[2].url, issued[0].url, 'a replay never reuses the first clip\'s URL');
  assert.match(issued[2].url, /-again-/);
  walk.stop();
});

test('review P1: a move during the nudge\'s render goes at once; the late render says nothing', async () => {
  let hang; const r = stubRoom({ nudgeMs: 80 }); let n = 0;
  const render = (by, text) => (text === NUDGE_LINE ? new Promise((res) => { hang = res; }) : sleep(2).then(() => `/audio/say-${++n}.mp3`));
  const { issued, walk } = stubPlayer(r, { render });
  walk.start('alpha', deckOf(2), { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting' && issued.length === 1);
  await until(() => !!hang, 2000);
  const t0 = Date.now();
  walk.onHuman('Next.');
  await until(() => issued.length === 2, 1000);
  assert.equal(issued[1].text, 'Slide 2.'); assert.ok(Date.now() - t0 < 500);
  hang('/audio/late-nudge.mp3'); await sleep(60);
  assert.ok(!issued.some((x) => x.text === NUDGE_LINE));
  walk.stop();
});

test('review P1: "That\'s not what I asked. Go back to slide 1." goes back AND asks for the withdrawal; the move is not paused away', async () => {
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', deckOf(3), { pace: 'wait', slides: 3 });
  for (let k = 1; k <= 2; k++) { await until(() => walk.state()?.status === 'waiting' && issued.length === k); if (k < 2) walk.onHuman('Next.'); }
  assert.equal(walk.onHuman("That's not what I asked. Go back to slide 1."), 'control');
  await until(() => lastFrame(sent) === 'na-deck/01-slide' && walk.state()?.status === 'waiting');
  assert.equal(walk.state().slide, 1);
  await until(() => r.created.length === 1);
  assert.match(r.created[0].ask, /He rejected what you just did: withdraw it now/);
  walk.stop();
});

test('review P1: no nudge once quiet mode, a recording room, the host speaking or another floor holder comes during the wait; it waits, and goes once they clear', async () => {
  for (const [set, clear] of [
    [(c) => { c.quiet = { since: 0, by: null }; }, (c) => { c.quiet = null; }],
    [(c) => { c.state.mode = 'recording'; }, (c) => { c.state.mode = 'working'; }],
    [(c) => { c.rtState.speaking = true; }, (c) => { c.rtState.speaking = false; }],
    [(c) => { c.floor = { to: 'voice' }; }, (c) => { c.floor = null; }],
  ]) {
    const r = stubRoom({ nudgeMs: 120 }); const { issued, walk } = stubPlayer(r);
    walk.start('alpha', deckOf(2), { pace: 'wait' });
    await until(() => walk.state()?.status === 'waiting' && issued.length === 1);
    set(r.ctx);
    await sleep(450);
    assert.equal(issued.length, 1, 'held back while it lasts');
    clear(r.ctx);
    await until(() => issued.length === 2, 2500);
    assert.equal(issued[1].text, NUDGE_LINE);
    walk.stop();
  }
  // a recording room from its config, from the start
  const q = stubRoom({ nudgeMs: 80 }); q.ctx.config.mode = 'recording'; const pq = stubPlayer(q);
  pq.walk.start('alpha', deckOf(2), { pace: 'wait' });
  await until(() => pq.walk.state()?.status === 'waiting');
  await sleep(300); assert.equal(pq.issued.length, 1); pq.walk.stop();
});

test('review P2: undoing an inserted answer that showed its own page puts the page before back, in silence', async () => {
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', deckOf(3), { pace: 'wait', slides: 3 });
  await until(() => walk.state()?.status === 'waiting' && issued.length === 1);
  walk.insert('alpha', [play('na-deck/01b-answer', 'Here is the answer slide.')], { at: 'now' });
  await until(() => lastFrame(sent) === 'na-deck/01b-answer' && walk.state()?.status === 'waiting');
  walk.undoInsert('alpha');
  await until(() => lastFrame(sent) === 'na-deck/01-slide' && walk.state()?.status === 'waiting');
  await sleep(40);
  assert.deepEqual(said(issued), ['Slide 1.', 'Here is the answer slide.'], 'no line said again');
  assert.equal(walk.state().at, 0); assert.equal(walk.state().n, 3);
  walk.stop();
});

test('review P2: removing every step left during an auto beat ends the tour cleanly', async () => {
  const r = stubRoom(); const errors = []; const { issued, walk } = stubPlayer(r);
  const origEmit = r.ctx.bus.emit; r.ctx.bus.emit = (src0, tag, text, o) => { if (tag === 'ERROR') errors.push(text); return origEmit(src0, tag, text, o); };
  walk.start('alpha', deckOf(3), { pace: 'auto', gap: 0.3 });
  await until(() => issued.length === 1); await sleep(60);
  walk.remove('alpha', { from: 2 });
  await until(() => !walk.running(), 2000);
  assert.equal(walk.last().status, 'done'); assert.deepEqual(errors, []);
});

test('review P2: a step shown before stays after he went back past it; a continuation is an insert undo_insert takes back', async () => {
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', deckOf(3), { pace: 'wait', slides: 3 });
  await until(() => walk.state()?.status === 'waiting' && issued.length === 1);
  walk.onHuman('Next.'); await until(() => walk.state()?.status === 'waiting' && issued.length === 2);
  walk.onHuman('Back.'); await until(() => lastFrame(sent) === 'na-deck/01-slide' && walk.state()?.status === 'waiting');
  assert.throws(() => walk.remove('alpha', { steps: [2] }), /already played/);
  walk.remove('alpha', { steps: [3] }); assert.equal(walk.state().n, 2);
  walk.stop();
  // a tour over, then the rest of the slides inserted: a continuation, and undo takes it back
  const r2 = stubRoom(); const p2 = stubPlayer(r2);
  p2.walk.start('alpha', deckOf(1), { pace: 'auto' });
  await until(() => !p2.walk.running());
  p2.walk.insert('alpha', deckOf(2, 2).map((x) => ({ ...x, drive: x.drive })), { at: 'end' });
  assert.ok(p2.walk.running());
  assert.doesNotThrow(() => p2.walk.undoInsert('alpha'));
  await until(() => !p2.walk.running(), 2000);
});

test('review P2: a "yes" answers only the nudge of its own pause, as his very next turn', async () => {
  const r = stubRoom({ nudgeMs: 80 }); const { issued, walk } = stubPlayer(r);
  walk.start('alpha', deckOf(3), { pace: 'wait' });
  await until(() => issued.length === 2 && issued[1].text === NUDGE_LINE, 2500);
  walk.onHuman('Next.');
  await until(() => issued.length === 3 && walk.state()?.status === 'waiting');
  r.ctx.nudgeMs = 60_000; // (no new nudge on slide 2)
  assert.notEqual(walk.onHuman('Yes.'), 'control', 'no prompt on slide 2: his yes is something else');
  await sleep(60); assert.equal(walk.state().at, 1);
  walk.stop();
});

test('review P2: a stop while the nudge is queued or playing cancels its clip', async () => {
  const r = stubRoom({ nudgeMs: 80 }); const { issued, walk } = stubPlayer(r, { auto: false });
  walk.start('alpha', deckOf(2), { pace: 'wait' });
  await until(() => issued.length === 1); F.onClipFate(r.ctx, issued[0].url, 'played');
  await until(() => issued.length === 2 && issued[1].text === NUDGE_LINE, 2500);
  walk.control('stop', { by: 'human' });
  assert.ok(r.pushes.some((x) => x.type === 'walkthrough' && x.cancel === issued[1].url), 'its clip is cancelled');
});

test('review P2: a mention of a slide is no move; a named restart or rejection is one task, with the tour\'s context', async () => {
  for (const t of ['What happens if I go back to slide 2?', 'Can you explain why you are going back to slide three?', 'I wonder if we should go back to slide 2 later.']) assert.equal(navIn(t), null, t);
  assert.equal(navIn('Can you go back to slide 3?'), 3);
  // production addressOf names Alpha in "Okay, Alpha, ..." (requestOf): the room makes the task itself, once, and consumes the turn
  const deck = deckOf(10, 7);
  const r = stubRoom({ addressOf: (t) => (/\balpha\b/i.test(t) ? { to: 'alpha', ask: t } : null) }); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', deck, { pace: 'auto', slides: 23 });
  await until(() => walk.state()?.slide === 10 && issued.length === 4);
  assert.equal(walk.onHuman(RESTART), 'control', 'consumed: the named-turn path makes no second task');
  await until(() => r.created.length === 1);
  assert.match(r.created[0].ask, /The room already went back to slide 8/);
  assert.equal(lastFrame(sent), 'na-deck/08-slide');
  assert.equal(walk.onHuman('Stop. Alpha, this is not my request.'), 'control');
  await until(() => r.created.length === 2);
  assert.match(r.created[1].ask, /withdraw it now/);
  await sleep(50); assert.equal(r.created.length, 2, 'exactly once each');
  walk.stop();
});

test('review P2: a goto that does not land is told as such in the presenter\'s task', async () => {
  const deck = deckOf(4, 7);
  let armed = false; // (the canvas refuses slide 8 only on the way back)
  const answer = (steps) => (armed && steps.some((x) => x.frame === 'na-deck/08-slide') ? { ok: false, error: { code: 'interrupted', input: 'press', message: 'Nic pressed on the canvas' } } : OK);
  const r = stubRoom(); const { issued, walk } = stubPlayer(r, { answer });
  walk.start('alpha', deck, { pace: 'auto', slides: 23 });
  await until(() => issued.length === 3);
  armed = true;
  walk.onHuman('Please go back to slide eight and tell me why that slide matters, because I did not get it.');
  await until(() => r.created.length === 1, 4000);
  assert.match(r.created[0].ask, /tried to go back to slide 8, as he asked, and the canvas did not move/);
  assert.doesNotMatch(r.created[0].ask, /already went back/);
  walk.stop();
});

test('review P2: a scroll that lands while the tour is paused still settles before its line on resume; each read keeps the cap', async () => {
  const tops = [200, 300, 300]; let reads = 0;
  const answer = (steps) => (steps[0].do === 'scroll' ? { ok: true, visible: true, state: { view: { top: 100, height: 2400 } } } : steps[0].do === 'state' ? { ok: true, state: { view: { top: tops[Math.min(reads++, 2)], height: 2400 } } } : OK);
  const delay = (steps) => (steps[0].do === 'scroll' ? 150 : 5);
  const r = stubRoom({ scrollPollMs: 15 }); const { issued, walk } = stubPlayer(r, { answer, delay });
  walk.start('alpha', [play('na-concepts/05-founding', 'One.'), scroll('Two.')], { pace: 'auto' });
  await until(() => issued.length === 1);
  await until(() => walk.state()?.at === 1);
  walk.control('pause', { by: 'human' });
  await sleep(250); // the scroll's answer lands meanwhile
  assert.equal(reads, 0);
  walk.control('resume', { by: 'human' });
  await until(() => issued.length === 2);
  assert.ok(reads >= 2, `the view was read before the line (${reads})`);
  walk.stop();
  // a canvas that never answers its reads: the line plays at the cap, not a second per read later
  const slow = (steps) => (steps[0].do === 'state' ? 5000 : 5);
  const r2 = stubRoom({ scrollPollMs: 10, scrollSettleMs: 200 });
  const p2 = stubPlayer(r2, { answer: (steps) => (steps[0].do === 'scroll' ? { ok: true, visible: true, state: { view: { top: 0, height: 2400 } } } : { ok: true, state: { view: { top: 9, height: 2400 } } }), delay: slow });
  const t0 = Date.now();
  p2.walk.start('alpha', [scroll('Slow.')], { pace: 'auto' });
  await until(() => p2.issued.length === 1, 3000);
  assert.ok(Date.now() - t0 < 600, `${Date.now() - t0} ms`);
  p2.walk.stop();
});

test('review P2: the task list and its Cancel stay one hover away in every layout', () => {
  const top = src('app/src/components/topbar.tsx'); const tasks = src('app/src/components/tasks.tsx');
  assert.match(top, /<span className=\{cn\("flex", mini && "min-\[1180px\]:hidden"\)\}><TaskStrip icon \/><\/span>/, 'a quiet count while the orbs show, and below 1180 px with them hidden');
  assert.match(top, /taskPillShown\(layout\.orb\) && <span className="flex shrink-0 max-\[1180px\]:hidden"><TaskStrip compact \/><\/span>/);
  assert.match(tasks, /export function TaskStrip\(\{ compact, icon \}/);
  assert.match(tasks, /doAction\("task\.cancel"/, 'the same list, Cancel included');
});
