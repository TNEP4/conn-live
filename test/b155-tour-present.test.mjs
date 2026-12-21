// B155, B156, B160 (the Alpha room, 15 Dec, 14:53 to 16:09 UTC): tour controls still missed, "back" presenting again,
// and the room's own presenting defaults.
// - B155: "Back to you, Alpha", "your turn", "Stop here." and a long turn that asks to move on to the next slide are
//   controls; a spoken answer to his question lets an auto tour play on; a request during auto pace pauses it at once;
//   the tour's own move never starts into his sentence, and one already on its way is never sent twice.
// - B156: back and goto land on a page already presented in silence and wait; "say that again" says it.
// - B160: the room hides the canvas UI with a tour's first page; a replaced tour (or one its agent stopped to re-plan)
//   never gives the UI back; a phone screen plays at device mobile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as F from '../server/floor.mjs';
import { parseControl, asksAboutPage, createWalkthrough } from '../server/walkthrough.mjs';
import { frameInfo, framePhone, isPhoneViewport } from '../server/canvas-frames.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(5); } }

// the call's exact words (events.jsonl, STT)
const LONG = "Alpha, can you please move on to the next session and please close. Can you, like, understand what's going on? I think that Alpha got distracted with some other types of hooks and plugins that interrupted it. But my ask for Alpha is to continue to the next slide.";
const FROM_TOP = 'Maybe can you take it from the top of like what the homepage is from the very top, and then like walk us through like section by section, and make sure to not make too big of a scroll.';
const EXPLAIN = 'Can you explain me your last sentence?';
const ANSWER = 'Ben likes these ideas only if a school can really run them.';

// ---------- 1. the words ----------
test('B155 (14:53:42, 15:02:26, 16:08:29): "Back to you, Alpha", "your turn", "Stop here." and a long ask to move on to the next slide are controls', () => {
  const names = { names: ['Alpha'] };
  for (const t of ['Back to you, Alpha.', 'Go ahead.', 'Your turn.', 'Alpha, your turn.', 'Carry on.', 'Alpha continue.', "It's your turn, Alpha."]) assert.equal(parseControl(t, names)?.op, 'resume', t);
  assert.equal(parseControl('Stop here.', names)?.op, 'pause');
  assert.deepEqual(parseControl("Stop. Let's stop here.", names), { op: 'pause' }, 'no task: both halves are the stop');
  const c = parseControl(LONG, names);
  assert.equal(c?.op, 'next', 'one next, however many times he asked');
  assert.equal(c.asks, true); assert.match(c.rest, /understand what's going on\?/); assert.doesNotMatch(c.rest, /continue to the next slide/);
  assert.equal(parseControl('The title is wrong. Please move on to the next slide.', names)?.op, 'next');
  for (const t of ['Before you move on to the next slide, fix the title. Thanks.', "Don't move on to the next slide yet. I am reading.", 'Why did you go to the next slide? It was early.',
    'When you go to the next slide, show the price. Okay.', 'Should we move on to the next slide? I wonder.', 'I think we can move on to the next slide later. Maybe.', 'Can you go to the next slide and make the price bigger there?', 'Back to the drawing board.'])
    assert.notEqual(parseControl(t, names)?.op, 'next', t);
  assert.equal(parseControl('Back to the drawing board.', names), null);
});

test('B155 (16:06:04): "Maybe can you take it from the top ..." asks the presenter something; remarks led by "maybe" or "just" do not', () => {
  assert.ok(asksAboutPage(FROM_TOP));
  for (const t of ['Maybe I need to think about that.', 'Just looking.', 'Maybe later.', 'Like, I am eating.']) assert.ok(!asksAboutPage(t), t);
});

// ---------- 2. a stub room and player ----------
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'coral' },
];
const TAB = 'alpha-canvas.url'; const URL0 = 'http://localhost:4805/';
function stubRoom(extra = {}) {
  const events = []; const pushes = []; const created = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Nic' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, payload) => pushes.push({ type, ...payload }), clients: new Set(['tab']), recent: [] },
    chatPost: (m) => m, artifacts: { list: () => [], find: () => null }, view: { get: () => ({ stage: { tab: TAB } }) },
    tasks: { create: async (spec, by) => { created.push({ ...spec, by }); return { task: { id: `t${created.length}` } }; }, list: () => [] }, addressOf: () => null,
    handFloor: async () => {}, inject() {}, sysItem: (x) => x, paintMs: 0, clipWaitMs: 5000, floorWaitMs: 300, wheelMs: 120,
    ...extra,
  };
  return { ctx, events, pushes, created };
}
const OK = { ok: true, visible: true, done: 1, ms: 20, state: {} };
/** auto: every clip is played 15 ms after it is issued; else the test says its fate */
function stubPlayer(r, { auto = true, answer = () => OK, delay = 10, ...extra } = {}) {
  const issued = []; const sent = []; let n = 0;
  r.ctx.walk = createWalkthrough(r.ctx, {
    render: async () => { await sleep(2); return `/audio/say-${++n}.mp3`; }, clone: async (u) => `${u}-again-${++n}`,
    issue: (by, text, url) => { issued.push({ text, url, at: Date.now() }); F.onClipIssued(r.ctx, by, url); if (auto) setTimeout(() => F.onClipFate(r.ctx, url, 'played'), 15); },
    show: async () => ({ ok: true }),
    drive: async (by, steps, o) => {
      if (o?.alive && !o.alive()) return { ok: false, error: { code: 'cancelled' } };
      sent.push({ steps, at: Date.now() }); if (steps[0].do !== 'prepare') await sleep(typeof delay === 'function' ? delay(steps) : delay);
      return { ...answer(steps, sent.length), tab: o?.tab || TAB };
    },
    canvasOf: () => ({ id: TAB, url: URL0 }),
    ...extra,
  });
  return { issued, sent, walk: r.ctx.walk };
}
const BEDS = (n) => Array.from({ length: n }, (_, i) => ({ drive: [{ do: 'play', frame: `ben-feedback/0${i + 1}-slide` }], say: `Slide ${i + 1}.` }));
const moves = (sent) => sent.filter((x) => !['prepare', 'state'].includes(x.steps[0].do));
const lastFrame = (sent) => moves(sent).at(-1)?.steps.find((x) => x.do === 'play')?.frame;
const said = (issued) => issued.map((x) => x.text);

// ---------- 3. B156: back waits in silence ----------
test('B156 (14:55:22, "Hey, can you please go back?"): back lands on the page in silence and waits; "say that again" says it; goto too', async () => {
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', BEDS(4), { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting');
  assert.equal(walk.onHuman('Next.'), 'control');
  await until(() => issued.length === 2 && walk.state()?.status === 'waiting');
  assert.equal(walk.onHuman('Hey, can you please go back?'), 'control');
  await until(() => lastFrame(sent) === 'ben-feedback/01-slide' && walk.state()?.status === 'waiting');
  await sleep(80);
  assert.deepEqual(said(issued), ['Slide 1.', 'Slide 2.'], 'no line again: "I just asked to go back. I didn\'t ask to present again"');
  assert.equal(walk.state().at, 0);
  assert.ok(r.events.some((e) => e.tag === 'WALK' && /in silence: waits for Nic/.test(e.text)));
  assert.equal(r.created.length, 0, 'no task');
  assert.equal(walk.onHuman('Say that again.'), 'control');
  await until(() => issued.length === 3);
  assert.equal(issued[2].text, 'Slide 1.');
  await until(() => walk.state()?.status === 'waiting');
  // goto a page he heard: silent; a page he has not heard yet: presented
  walk.control('goto', { n: 2, by: 'human' });
  await until(() => lastFrame(sent) === 'ben-feedback/02-slide' && walk.state()?.status === 'waiting');
  await sleep(50);
  assert.equal(issued.length, 3);
  walk.control('goto', { n: 4, by: 'human' });
  await until(() => issued.length === 4);
  assert.equal(issued[3].text, 'Slide 4.');
  await until(() => walk.state()?.status === 'waiting' || walk.last()?.status === 'done');
  walk.stop();
});

test('B156: after a silent back, "continue" goes on from that page (its line is not said again)', async () => {
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', BEDS(3), { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting');
  walk.onHuman('Next.');
  await until(() => issued.length === 2 && walk.state()?.status === 'waiting');
  walk.onHuman('Whoa, whoa, whoa, just go back.');
  await until(() => lastFrame(sent) === 'ben-feedback/01-slide' && walk.state()?.status === 'waiting');
  walk.onHuman('Carry on.');
  await until(() => issued.length === 3);
  assert.deepEqual(said(issued), ['Slide 1.', 'Slide 2.', 'Slide 2.'], 'the next page, then its line');
  walk.stop();
});

// ---------- 4. B155: resume words, the long turn, the answer, the request, his sentence ----------
test('B155 (14:53:42): "Back to you, Alpha." resumes the paused tour; no task', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r, { auto: false });
  walk.start('alpha', BEDS(3), { pace: 'auto' });
  await until(() => issued.length === 1);
  walk.control('pause', { by: 'human' });
  assert.equal(walk.state().status, 'paused');
  assert.equal(walk.onHuman('Back to you, Alpha.'), 'control');
  assert.equal(r.created.length, 0);
  await until(() => issued.length === 2);
  assert.equal(issued[1].text, 'Slide 1.', 'the line he stopped, again');
  walk.stop();
});

test('B155 (15:02:26): the long turn moves the tour on one page, and what else he asked goes to the presenter', async () => {
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', BEDS(4), { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting');
  assert.equal(walk.onHuman(LONG), 'control');
  await until(() => issued.length === 2);
  assert.equal(lastFrame(sent), 'ben-feedback/02-slide');
  await until(() => walk.state()?.status === 'waiting');
  await sleep(50);
  assert.equal(walk.state().at, 1, 'one page, not two');
  assert.equal(r.created.length, 1); assert.match(r.created[0].ask, /with a "next" the room has already done/);
  walk.stop();
});

test('B155 (15:01:05 to 15:02:26): a spoken answer to his question at a tour that played on its own: it plays on after the answer', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r);
  walk.start('alpha', BEDS(4), { pace: 'auto', gap: 0.05 });
  await until(() => issued.length === 1);
  walk.control('pause', { by: 'human' }); // 14:55:21-ish: he held it
  walk.onHuman('Okay, sweet. Next.'); // 15:00:44: one page, still held
  await until(() => issued.length >= 2 && walk.state()?.status === 'waiting');
  assert.equal(walk.state().pace, 'wait');
  assert.equal(walk.onHuman(EXPLAIN), 'task');
  await until(() => r.created.length === 1);
  walk.insert('alpha', [{ say: ANSWER }], { at: 'now' });
  await until(() => issued.some((x) => x.text === ANSWER));
  await until(() => issued.some((x) => x.text === 'Slide 3.'), 2000);
  assert.equal(walk.state()?.pace ?? walk.last().pace, 'auto', 'its own pace again');
  assert.ok(r.events.some((e) => e.tag === 'WALK' && /pace auto again: the answer is said/.test(e.text)));
  walk.stop();
});

test('B155 (16:08:29): after his own "Stop here." the answer stays on the page; so does an answer that shows a page', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r);
  walk.start('alpha', BEDS(4), { pace: 'auto', gap: 0.2 });
  await until(() => issued.length === 1);
  assert.equal(walk.onHuman('Stop here.'), 'control');
  assert.equal(walk.onHuman(EXPLAIN), 'task');
  walk.insert('alpha', [{ say: ANSWER }], { at: 'now' });
  await until(() => issued.some((x) => x.text === ANSWER));
  await until(() => walk.state()?.status === 'waiting');
  await sleep(300);
  assert.equal(issued.at(-1).text, ANSWER, 'stays');
  walk.stop();
  // an answer with a page of its own (he asked to see something): it stays on it (B127)
  const r2 = stubRoom(); const p2 = stubPlayer(r2);
  p2.walk.start('alpha', BEDS(4), { pace: 'auto', gap: 0.2 });
  await until(() => p2.issued.length === 1);
  assert.equal(p2.walk.onHuman(EXPLAIN), 'task');
  p2.walk.insert('alpha', [{ drive: [{ do: 'play', frame: 'ben-feedback/01b-answer' }], say: ANSWER }], { at: 'now' });
  await until(() => p2.issued.some((x) => x.text === ANSWER));
  await until(() => p2.walk.state()?.status === 'waiting');
  await sleep(300);
  assert.equal(p2.issued.at(-1).text, ANSWER);
  p2.walk.stop();
});

test('B155 (16:06:04): a request to the presenter during auto pace pauses the tour at once: the line stops, no next page', async () => {
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r, { auto: false });
  walk.start('alpha', BEDS(4), { pace: 'auto' });
  await until(() => issued.length === 1);
  const before = moves(sent).length;
  assert.equal(walk.onHuman(FROM_TOP), 'task');
  assert.equal(walk.state().status, 'paused', 'at once');
  assert.ok(r.pushes.some((p) => p.cancel === issued[0].url), 'the line playing is stopped');
  F.onClipFate(r.ctx, issued[0].url, 'cut');
  await sleep(100);
  assert.equal(moves(sent).length, before, 'no next page'); assert.equal(issued.length, 1);
  assert.equal(r.created.length, 1);
  walk.stop();
});

test('B155 (16:08:27 to 16:08:29): the tour\'s next move waits while he speaks, and never lands after his "Stop here."', async () => {
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', BEDS(3), { pace: 'auto', gap: 0.1 });
  await until(() => issued.length === 1);
  r.ctx.humanTalkingAt = Date.now(); // 16:08:27.151: speech started, in the beat after the line
  await sleep(250);
  assert.equal(moves(sent).length, 1, 'no move into his sentence');
  assert.equal(walk.onHuman('Stop here.'), 'control');
  r.ctx.humanTalkingAt = 0;
  await sleep(200);
  assert.equal(moves(sent).length, 1, 'still the page he stopped on'); assert.equal(walk.state().status, 'paused');
  walk.stop();
  // a move already on its way when he stops: it lands, and "continue" says its line without sending it again
  const r2 = stubRoom(); const p2 = stubPlayer(r2, { delay: (steps) => (steps.some((x) => x.do === 'scroll') ? 150 : 5) });
  p2.walk.start('alpha', [BEDS(1)[0], { drive: [{ do: 'scroll', by: 0.3 }], say: 'Lower down.' }], { pace: 'auto' });
  await until(() => p2.sent.some((x) => x.steps[0].do === 'scroll'));
  p2.walk.control('pause', { by: 'human' });
  await until(() => r2.events.some((e) => e.tag === 'WALK' && /on its way when the tour paused landed/.test(e.text)));
  p2.walk.control('resume', { by: 'human' });
  await until(() => p2.issued.some((x) => x.text === 'Lower down.'));
  assert.equal(p2.sent.filter((x) => x.steps[0].do === 'scroll').length, 1, 'the scroll was sent once');
  p2.walk.stop();
});

// ---------- 5. B160: the room's presenting defaults ----------
const marverInfo = (steps = ['play', 'next', 'prepare', 'state', 'ui', 'scroll', 'exit']) => ({ canvasInfo: () => ({ status: 'ready', events: ['ui'], steps, state: { mode: 'canvas' } }) });
const uiSends = (sent, all) => sent.filter((x) => x.steps.some((s) => s.do === 'ui' && s.all === all));

test('B160: the room hides the canvas UI with the first page of every tour (one command, before the play); not on a canvas without the ui step', async () => {
  const r = stubRoom(); const { sent, walk } = stubPlayer(r, marverInfo());
  const w = walk.start('alpha', BEDS(2), { pace: 'auto' });
  await w.done;
  const first = moves(sent)[0].steps;
  assert.deepEqual(first, [{ do: 'ui', all: false }, { do: 'play', frame: 'ben-feedback/01-slide' }]);
  assert.equal(uiSends(sent, false).length, 1, 'once');
  await until(() => uiSends(sent, true).length === 1); // the end of the presentation gives it back
  // a step that sets the UI itself is left as it is; a canvas without `ui` gets nothing
  const r2 = stubRoom(); const p2 = stubPlayer(r2, marverInfo(['play', 'prepare', 'state']));
  await p2.walk.start('alpha', BEDS(1), { pace: 'auto' }).done;
  assert.equal(uiSends(p2.sent, false).length, 0);
});

test('B160: once he brought the UI back in this tour, its continuation never hides it again', async () => {
  const r = stubRoom(); const { sent, walk } = stubPlayer(r, marverInfo());
  walk.start('alpha', BEDS(3), { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting');
  walk.onCanvasUi(TAB, { ui: { all: true }, device: null });
  const n = uiSends(sent, false).length;
  walk.start('alpha', BEDS(5).slice(3), { pace: 'wait' }); // the same deck: its continuation
  await until(() => walk.state()?.status === 'waiting');
  assert.equal(uiSends(sent, false).length, n);
  walk.stop();
});

test('B160 (16:06:52, 16:07:07): a replaced tour, or one its agent stopped for a new one, never gives the UI back; the last one does', async () => {
  const r = stubRoom({ uiGraceMs: 150 }); const { sent, walk } = stubPlayer(r, { ...marverInfo(), answer: () => ({ ...OK, state: { ui: { all: false } } }) });
  walk.start('alpha', BEDS(3), { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting');
  assert.equal(uiSends(sent, false).length, 1);
  // a new tour (another deck) replaces it
  walk.start('alpha', [{ drive: [{ do: 'play', frame: 'app-story/04-home' }], say: 'Sorry about that.' }, { drive: [{ do: 'play', frame: 'app-story/05-every-family' }], say: 'Every family.' }], { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting');
  await sleep(50);
  assert.equal(uiSends(sent, true).length, 0, 'no closing ui all:true from the replaced tour');
  assert.equal(uiSends(sent, false).length, 1, 'still hidden: not hidden again');
  // its agent stops it, then starts again at once (a re-plan)
  walk.control('stop', { by: 'alpha' });
  await sleep(20);
  walk.start('alpha', [{ drive: [{ do: 'play', frame: 'app-story/07-alfie-first' }], say: 'Now, Alfie.' }, { drive: [{ do: 'play', frame: 'app-story/08-sarah' }], say: 'Sarah.' }], { pace: 'wait' });
  await sleep(250);
  assert.equal(uiSends(sent, true).length, 0, 'the re-plan keeps it hidden');
  // the last tour ends: the UI comes back, once
  walk.stop();
  await until(() => uiSends(sent, true).length === 1);
  // its agent stops it and nothing follows: back after the grace
  const r2 = stubRoom({ uiGraceMs: 100 }); const p2 = stubPlayer(r2, { ...marverInfo(), answer: () => ({ ...OK, state: { ui: { all: false } } }) });
  p2.walk.start('alpha', BEDS(2), { pace: 'wait' });
  await until(() => p2.walk.state()?.status === 'waiting');
  p2.walk.control('stop', { by: 'alpha' });
  await sleep(30);
  assert.equal(uiSends(p2.sent, true).length, 0);
  await until(() => uiSends(p2.sent, true).length === 1);
});

test('B160 (16:04:48, 16:06:41): a phone screen plays at device mobile when its step names none; a named device and a desktop page keep theirs', async () => {
  const phone = (f) => /^hf-/.test(f);
  const r = stubRoom(); const { sent, walk } = stubPlayer(r, {
    frameKind: (url, f) => (phone(f) ? 'own' : 'desktop'), framePhone: (url, f) => phone(f), frameViewport: () => 'phone-scroll-xl',
  });
  const w = walk.start('alpha', [
    { drive: [{ do: 'play', frame: 'hf-home/01-one-child', as: 'prototype' }], say: "Let's take Home from the top." },
    { drive: [{ do: 'play', frame: 'hf-school/01-plus', as: 'prototype', device: 'tablet' }], say: 'Sarah taps the plus.' },
    { drive: [{ do: 'play', frame: 'site/home' }], say: 'The website.' },
  ], { pace: 'auto' });
  await w.done;
  const plays = moves(sent).map((x) => x.steps.find((s) => s.do === 'play'));
  assert.deepEqual(plays.map((x) => x.device), ['mobile', 'tablet', 'tablet'], 'a phone in a phone; a named device sticks for the desktop page after it');
  // the canvas's own files: a viewport the config marks phone (icon mobile, a label naming a phone) is a phone's
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-b160-'));
  fs.mkdirSync(path.join(root, 'design', 'scenes', 'hf-home'), { recursive: true });
  fs.writeFileSync(path.join(root, 'design', 'config.ts'), 'export default {\n  viewports: {\n    mobile: { width: 390, height: 844 },\n    laptop: { width: 1280, height: 800 },\n    "tall": { width: 390, height: 3400, label: "Phone, extra long scroll", icon: "mobile" },\n    "kiosk": { width: 600, height: 1000, icon: "tablet" },\n  },\n}\n');
  for (const [name, vp] of [['01-one-child', 'tall'], ['02-plain', 'mobile'], ['03-wide', 'laptop'], ['04-kiosk', 'kiosk']]) fs.writeFileSync(path.join(root, 'design', 'scenes', 'hf-home', `${name}.tsx`), `export const meta = { title: '${name}', viewport: '${vp}' }\n`);
  assert.equal(frameInfo(root, 'hf-home/01-one-child').phone, true);
  assert.equal(frameInfo(root, 'hf-home/02-plain').phone, true);
  assert.equal(frameInfo(root, 'hf-home/03-wide').phone, false);
  assert.equal(frameInfo(root, 'hf-home/04-kiosk').phone, false, 'a small viewport not marked phone is not guessed one');
  assert.equal(frameInfo(root, 'hf-home/01-one-child').width, 390, 'its width is still read (one file, two readings)');
  assert.ok(isPhoneViewport(null, 'phone-scroll-xl')); assert.ok(!isPhoneViewport(null, 'tablet'));
  // through the running registry, as the room asks
  const home = path.join(root, 'home'); fs.mkdirSync(path.join(home, 'running'), { recursive: true });
  fs.writeFileSync(path.join(home, 'running', 'slot-1.json'), JSON.stringify({ port: 4805, url: URL0, root }));
  assert.equal(framePhone({ marverHome: home }, URL0, 'hf-home/01-one-child'), true);
  assert.equal(framePhone({ marverHome: home }, URL0, 'hf-home/03-wide'), false);
});

// ---------- 6. the review round (Codex GPT-6.3 Astra) ----------
test('review P1: while the tour waits for his sentence, the cursor stays on the page he sees: "next" is the next page, not the one after', async () => {
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r);
  walk.start('alpha', BEDS(4), { pace: 'auto', gap: 0.05 });
  await until(() => issued.length === 1);
  r.ctx.humanTalkingAt = Date.now();
  await sleep(200);
  assert.equal(walk.state().at, 0, 'still slide 1'); assert.equal(moves(sent).length, 1);
  r.ctx.humanTalkingAt = 0;
  assert.equal(walk.onHuman('Next.'), 'control');
  await until(() => issued.length === 2);
  assert.equal(issued[1].text, 'Slide 2.');
  walk.stop();
});

test('review P1: his explicit stop (or his hand) on a tour his voice already paused is his hold: the answer then stays on the page', async () => {
  for (const how of ['stop', 'hand']) {
    const r = stubRoom(); const { issued, walk } = stubPlayer(r, { auto: false });
    walk.start('alpha', BEDS(4), { pace: 'auto' });
    await until(() => issued.length === 1);
    F.onClipFate(r.ctx, issued[0].url, 'cut'); // his voice cut the line: paused
    await until(() => walk.state()?.status === 'paused');
    if (how === 'stop') assert.equal(F.onHumanTurn(r.ctx, 'Stop.').stop, true, 'the room\'s stop word');
    else walk.onCanvasHand(TAB, 'press', {});
    assert.equal(walk.onHuman(EXPLAIN), 'task');
    walk.insert('alpha', [{ say: ANSWER }], { at: 'now' });
    await until(() => issued.some((x) => x.text === ANSWER));
    F.onClipFate(r.ctx, issued.at(-1).url, 'played');
    await until(() => walk.state()?.status === 'waiting');
    await sleep(100);
    assert.equal(issued.at(-1).text, ANSWER, `${how}: stays`);
    walk.stop();
  }
});

test('review P1, P2: a correction after the move wins; a delayed or conditional move is no move', () => {
  const names = { names: ['Alpha'] };
  assert.equal(parseControl('Go to the next slide, no, go back.', names)?.op, 'back');
  assert.equal(parseControl('Move on to the next slide, wait.', names)?.op, 'pause');
  for (const t of ['Please move on to the next slide once I finish.', 'Move on to the next slide in a minute.']) assert.equal(parseControl(t, names), null, t);
  assert.equal(parseControl('Okay. Can you please move on to the next slide now? Thanks.', names)?.op, 'next');
});

test('review P2: a line that was dropped unheard is presented again on back, not skipped in silence', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r, { auto: false });
  walk.start('alpha', BEDS(3), { pace: 'wait' });
  await until(() => issued.length === 1);
  F.onClipFate(r.ctx, issued[0].url, 'dropped');
  await until(() => walk.state()?.status === 'paused');
  walk.onHuman('Next.');
  await until(() => issued.length === 2);
  F.onClipFate(r.ctx, issued[1].url, 'played');
  await until(() => walk.state()?.status === 'waiting');
  walk.onHuman('Go back.');
  await until(() => issued.length === 3);
  assert.equal(issued[2].text, 'Slide 1.', 'he never heard it');
  walk.stop();
});

test('review P2: a move still on its way when he pauses and resumes is awaited, never sent twice; a state read is no move', async () => {
  const r = stubRoom(); const { issued, sent, walk } = stubPlayer(r, { delay: (steps) => (steps.some((x) => x.do === 'scroll') ? 200 : 5) });
  walk.start('alpha', [BEDS(1)[0], { drive: [{ do: 'scroll', by: 0.3 }], say: 'Lower down.' }], { pace: 'auto' });
  await until(() => sent.some((x) => x.steps[0].do === 'scroll'));
  walk.control('pause', { by: 'human' });
  walk.control('resume', { by: 'human' }); // before the scroll answered
  await until(() => issued.some((x) => x.text === 'Lower down.'));
  assert.equal(sent.filter((x) => x.steps[0].do === 'scroll').length, 1);
  walk.stop();
  // an older canvas held by his typing: the room reads its state; a pause during the read marks nothing landed
  let held = true;
  const r2 = stubRoom({ heldMs: 2000, heldPollMs: 30 });
  const p2 = stubPlayer(r2, { delay: (steps) => (steps[0].do === 'state' ? 60 : 5), answer: (steps) => (steps[0].do === 'state' ? { ok: true, done: 1, state: { held: held ? 'words' : null } } : held ? { ok: false, done: 0, error: { code: 'held', message: 'words not sent' } } : OK) });
  p2.walk.start('alpha', BEDS(2), { pace: 'auto' });
  await until(() => p2.sent.some((x) => x.steps[0].do === 'state'));
  p2.walk.control('pause', { by: 'human' });
  await sleep(120);
  assert.ok(!r2.events.some((e) => e.data?.late), 'a read never lands a page');
  held = false;
  p2.walk.control('resume', { by: 'human' });
  await until(() => p2.issued.length === 1);
  assert.ok(p2.sent.filter((x) => x.steps[0].do === 'play' && x.steps[0].frame === 'ben-feedback/01-slide').length >= 2, 'the page was sent again once he was free');
  p2.walk.stop();
});

test('review P2: a re-planned tour keeps his hold and why; an answer of two lines plays both, then the tour plays on', async () => {
  const r = stubRoom(); const { issued, walk } = stubPlayer(r);
  walk.start('alpha', BEDS(3), { pace: 'auto', gap: 0.1 });
  await until(() => issued.length === 1);
  walk.control('pause', { by: 'human' });
  walk.start('alpha', BEDS(5).slice(2), { pace: 'auto' }); // the same deck, re-planned
  assert.equal(walk.state().pace, 'wait');
  await until(() => walk.state()?.status === 'waiting');
  walk.onHuman(EXPLAIN); walk.insert('alpha', [{ say: ANSWER }], { at: 'now' });
  await until(() => issued.some((x) => x.text === ANSWER));
  await until(() => walk.state()?.status === 'waiting'); await sleep(200);
  assert.equal(issued.at(-1).text, ANSWER, 'his pause still holds');
  walk.stop();
  const r2 = stubRoom(); const p2 = stubPlayer(r2);
  p2.walk.start('alpha', BEDS(3), { pace: 'auto', gap: 0.1 });
  await until(() => p2.issued.length === 1);
  assert.equal(p2.walk.onHuman(EXPLAIN), 'task');
  p2.walk.insert('alpha', [{ say: 'First part.' }, { say: 'Second part.' }], { at: 'now' });
  await until(() => p2.issued.some((x) => x.text === 'Slide 2.'), 3000);
  assert.deepEqual(said(p2.issued).slice(-3), ['First part.', 'Second part.', 'Slide 2.']);
  p2.walk.stop();
});

test('review P2: a hide still on its way when its agent re-plans is the new tour\'s; each canvas document is hidden; a hide that cannot share the command goes alone', async () => {
  // the hide answers late; Alpha stops and starts again before it does
  const r = stubRoom({ uiGraceMs: 100 }); const { sent, walk } = stubPlayer(r, { ...marverInfo(), delay: (steps) => (steps.some((x) => x.do === 'ui') ? 150 : 5), answer: () => ({ ...OK, state: { ui: { all: false } } }) });
  walk.start('alpha', BEDS(2), { pace: 'wait' });
  await until(() => uiSends(sent, false).length === 1);
  walk.control('stop', { by: 'alpha' });
  walk.start('alpha', [{ drive: [{ do: 'play', frame: 'app-story/04-home' }], say: 'One.' }, { drive: [{ do: 'play', frame: 'app-story/05-two' }], say: 'Two.' }], { pace: 'wait' });
  await until(() => walk.state()?.status === 'waiting');
  await sleep(250);
  assert.equal(uiSends(sent, true).length, 0, 'no ui all:true during the new tour');
  walk.stop(); await until(() => uiSends(sent, true).length === 1);
  // another canvas: hidden there too, and the canvas left behind gets its UI back; a reload hides it anew
  const r2 = stubRoom(); const p2 = stubPlayer(r2, { ...marverInfo(), canvasOf: (tab) => ({ id: tab || TAB, url: URL0 }), answer: () => ({ ...OK, state: { ui: { all: false } } }) });
  p2.walk.start('alpha', BEDS(2), { pace: 'wait' });
  await until(() => p2.walk.state()?.status === 'waiting');
  p2.walk.start('alpha', [{ show: 'other.url', drive: [{ do: 'play', frame: 'app-story/04-home' }], say: 'One.' }, { show: 'other.url', drive: [{ do: 'play', frame: 'app-story/05-two' }], say: 'Two.' }], { pace: 'wait' });
  await until(() => p2.walk.state()?.status === 'waiting');
  assert.equal(uiSends(p2.sent, false).length, 2, 'hidden on the second canvas too');
  assert.equal(uiSends(p2.sent, true).length, 1, 'the first canvas got its UI back');
  p2.walk.onCanvasReload('other.url');
  p2.walk.control('next', { by: 'human' });
  await until(() => uiSends(p2.sent, false).length === 3);
  p2.walk.stop();
  // a first page of 12 steps: the hide goes alone, just before it
  const r3 = stubRoom(); const p3 = stubPlayer(r3, marverInfo());
  const twelve = [{ do: 'play', frame: 'ben-feedback/01-slide' }, ...Array.from({ length: 11 }, () => ({ do: 'scroll', by: 0.25 }))];
  await p3.walk.start('alpha', [{ drive: twelve, say: 'All of it.' }], { pace: 'auto' }).done;
  const m3 = moves(p3.sent);
  assert.deepEqual(m3[0].steps, [{ do: 'ui', all: false }]); assert.equal(m3[1].steps.length, 12);
});

test('review P2, P3: a phone mark counts whatever the width order; a silent landing is no second move record', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-b160r-'));
  fs.mkdirSync(path.join(root, 'design', 'scenes', 's'), { recursive: true });
  fs.writeFileSync(path.join(root, 'design', 'config.ts'), 'export default {\n  viewports: {\n    tall: { icon: "mobile", width: 390, height: 3400 },\n  },\n}\n');
  fs.writeFileSync(path.join(root, 'design', 'scenes', 's', 'a.tsx'), "export const meta = { viewport: 'tall' }\n");
  const fi = frameInfo(root, 's/a');
  assert.equal(fi.phone, true); assert.equal(fi.width, 390); assert.equal(fi.kind, 'own');
  // the player: the phone mark alone (no kind known) still plays it at mobile
  const r = stubRoom(); const { sent, walk } = stubPlayer(r, { frameKind: () => null, framePhone: () => true });
  await walk.start('alpha', [{ drive: [{ do: 'play', frame: 's/01-a' }], say: 'A.' }], { pace: 'auto' }).done;
  assert.equal(moves(sent)[0].steps.find((x) => x.do === 'play').device, 'mobile');
  // P3: the silent landing event carries no op (scripts/scorecard.mjs counts each op as a move)
  const r2 = stubRoom(); const p2 = stubPlayer(r2);
  p2.walk.start('alpha', BEDS(3), { pace: 'wait' });
  await until(() => p2.walk.state()?.status === 'waiting');
  p2.walk.onHuman('Next.'); await until(() => p2.issued.length === 2 && p2.walk.state()?.status === 'waiting');
  p2.walk.onHuman('Go back.'); await until(() => r2.events.some((e) => e.data?.silent));
  const ev = r2.events.find((e) => e.data?.silent);
  assert.equal(ev.data.op, undefined); assert.equal(ev.data.silent, 'back');
  p2.walk.stop();
});
