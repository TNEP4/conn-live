// B193: Marver 0.48 in the room (its docs/agent-drive.md, "The messages" and "The steps", at v0.48.0). A mocked canvas
// for each new message, modelled on test/marver-0471.test.mjs, with an app that answers the way a real 0.48.0 canvas did
// on a probe (a 0.48.0 canvas on a spare port, 16 Dec):
//   ready.settle and ready.sleeps (feature-tested); a command sent with `settle: true` with play, next, back or go among
//   its steps answers once all its steps are done and the slide is still, `settled: true` (false: its settle wait ran
//   out); any other command carries no `settled` (Marver 0.48.1's src/client/shell/drive/run.ts:
//   `c.steps.some((s) => PAINTED.has(s.do))`). A 0.48.0 canvas (`version: '0.48.0'`) settles only a command whose LAST
//   step is the move, and says the same ready: the room tells them apart by version (B194);
//   state.view; elements with `seen` and `box`; `scroll by` refused past 3 screens.
// Every 0.48 behaviour is checked against a 0.47.1 canvas (no settle, no sleeps) too: it is driven as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, DRIVE_STEPS, checkSteps, SETTLES, settlesMixed, settleParts } from '../server/canvas.mjs';
import { createWalkthrough } from '../server/walkthrough.mjs';
import { onClipIssued, onClipFate } from '../server/floor.mjs';
import { ACTIONS } from '../server/actions.mjs';
import { reportOf, brief, featuresOf, mayUnload } from '../app/src/lib/canvas-messages.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 4000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await sleep(5); } };
const EVENTS = ['ready', 'refused', 'answer', 'hand', 'reloading', 'visibility', 'ui', 'held']; // 0.48.0 says the same eight
const TAB = 'site.url';
const OTHER = 'notes.md';
const lead = (x) => (x.steps[0]?.do === 'ui' && x.steps[0].all === false && x.steps.length > 1 ? x.steps[1] : x.steps[0]);
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'wedding', kind: 'agent', mode: 'job', name: 'Wedding', runtime: 'claude-code', voice: 'ash' },
];
const CANVAS = { id: TAB, kind: 'app', url: 'http://localhost:4897/?view=conn#/b/welcome' };

/** A room with a real canvas (server/canvas.mjs) and an app that answers each command. `v048`: the ready says settle and
 *  sleeps (`version`, default 0.48.1; '0.48.0' settles only a last-step move); else it is a 0.47.1 canvas. A move sent
 *  with settle answers `settled` (`settled(cmd)`, default true) after `settleMs`. `stage`: the tab the stage shows. */
function rig({ v048 = true, version = '0.48.1', answer = null, ms = 15, settleMs = 0, settled = () => true, stage = TAB, owner = null } = {}) {
  const events = []; const sent = []; const issued = []; const answered = [];
  const view = { layout: { stage: 'full' }, stage: { tab: stage } };
  answer ??= (cmd) => {
    // Marver 0.48.1: a command with a move anywhere in it settles; 0.48.0: only one whose last step is the move
    const moves = version === '0.48.0' ? SETTLES.has(cmd.steps.at(-1)?.do) : cmd.steps.some((s) => SETTLES.has(s.do));
    return { ok: true, done: cmd.steps.length, ms: 20, visible: true, ...(cmd.settle && moves ? { settled: settled(cmd), delay: ms + settleMs } : {}),
      state: { mode: 'prototype', device: 'fill', ui: { all: true }, held: null, view: { w: 1280, h: 800, top: 0, height: 2400 } } };
  };
  const list = [CANVAS, { id: OTHER, kind: 'doc' }];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Nic' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data, at: Date.now() }), clients: new Set(['tab']), recent: [],
      push: (type, payload) => {
        if (type !== 'canvas' || !payload.drive) return;
        const cmd = payload.drive.cmd; sent.push({ cmd, steps: cmd.steps, at: Date.now() });
        const a = answer(cmd); if (!a) return;
        setTimeout(() => { answered.push({ id: cmd.id, at: Date.now(), settled: a.settled }); ctx.canvas.report({ tab: payload.drive.tab, client: payload.drive.client, answer: { id: cmd.id, ...a } }, 'human'); }, a.delay ?? ms);
      } },
    chatPost: (m) => m, artifacts: { list: () => list, find: (n) => list.find((a) => a.id === n) || null }, view: { get: () => view },
    tasks: { create: async () => ({ task: { id: 't1' } }), list: () => [] }, addressOf: () => null,
    control: { owner: () => owner?.() ?? null },
    inject() {}, sysItem: (x) => x, paintMs: 0, clipWaitMs: 3000, floorWaitMs: 300, heldMs: 3000, visibleWaitMs: 3000, heldPollMs: 50,
  };
  ctx.canvas = createCanvas(ctx);
  ctx.canvas.report({ tab: TAB, client: 'c1', status: 'ready', version: v048 ? version : '0.47.1', hands: true, steps: DRIVE_STEPS, events: EVENTS,
    ...(v048 ? { settle: true, sleeps: true } : {}), state: { mode: 'canvas', device: null, ui: { all: true } } }, 'human');
  let n = 0;
  ctx.walk = createWalkthrough(ctx, {
    render: async () => `/audio/say-${++n}.mp3`, clone: async (url) => `${url}-again`,
    issue: (by, text, url) => { issued.push({ text, url, at: Date.now() }); onClipIssued(ctx, by, url); },
    show: async () => ({ ok: true }),
    drive: (by, steps, o) => ctx.canvas.drive(steps, { ...o, by }),
    canvasOf: () => ({ id: TAB, url: CANVAS.url }),
    frameKind: (url, frame) => (/^site\//.test(frame) ? 'desktop' : null),
    frameViewport: () => null,
    canvasInfo: (tab) => ctx.canvas.info(tab),
    canvasUntil: (tab, kind, ms2) => ctx.canvas.until(tab, kind, ms2),
  });
  return { ctx, c: ctx.canvas, walk: ctx.walk, events, sent, issued, answered, view };
}
const plays = (sent) => sent.filter((x) => x.steps.some((s) => s.do === 'play'));
const walks = (r) => r.events.filter((e) => e.tag === 'WALK').map((e) => e.text);
const canvasLines = (r) => r.events.filter((e) => e.tag === 'CANVAS').map((e) => e.text);
const heard = async (r, k) => { await until(() => r.issued.length >= k); onClipFate(r.ctx, r.issued[k - 1].url, 'played'); };
const page = (frame, say) => ({ drive: [{ do: 'play', frame }], say });

// ---------- the app side ----------
test('B193 the app passes 0.48 on: ready.settle and ready.sleeps, state.view, an answer\'s settled and elements seen/box', () => {
  assert.deepEqual(featuresOf({ marver: 'ready', settle: true, sleeps: true }), { settle: true, sleeps: true });
  assert.deepEqual(featuresOf({ marver: 'ready', events: EVENTS }), { settle: false, sleeps: false }, 'a 0.47.1 ready has neither');
  assert.deepEqual(featuresOf({ marver: 'ready', settle: 'yes' }), { settle: false, sleeps: false }, 'only true counts');
  const view = { w: 1280, h: 800, top: 120, height: 3400 };
  assert.deepEqual(brief({ mode: 'prototype', view, selected: [1] }), { mode: 'prototype', view }, 'the view goes with the state; never the lists');
  const els = [{ name: 'rsvp', by: 'part', role: 'region', text: 'RSVP', onScreen: true, seen: 'part', box: { x: 0, y: 700, w: 1280, h: 400 } }, { name: 'figure 1', by: 'figure', role: 'img', text: '', onScreen: false, seen: 'out', box: { x: 0, y: 1900, w: 600, h: 400 } }];
  const a = reportOf({ marver: 'answer', v: 1, id: 'a1', ok: true, done: 1, ms: 900, visible: true, settled: true, elements: els, state: { mode: 'prototype', view } }).answer;
  assert.equal(a.settled, true);
  assert.deepEqual(a.elements.map((e) => [e.name, e.seen]), [['rsvp', 'part'], ['figure 1', 'out']]);
  assert.deepEqual(a.state.view, view);
  // sleeping frees no memory (the Marver team, 15 Dec): a canvas that sleeps is let go by the same rule as any (B134)
  assert.equal(mayUnload({ status: 'ready', events: EVENTS, held: null }), true);
  assert.equal(mayUnload({ status: 'ready', events: EVENTS, held: 'words' }), false);
});

// ---------- the server ----------
test('B193 ready.settle: every move goes with settle: true; reads, a prepare and the UI alone never; a 0.47.1 canvas never', async () => {
  for (const v048 of [true, false]) {
    const r = rig({ v048 });
    assert.equal(r.c.info(TAB).settle, v048); assert.equal(r.c.info(TAB).sleeps, v048);
    for (const steps of [[{ do: 'play', frame: 'site/home' }], [{ do: 'next' }], [{ do: 'back' }], [{ do: 'go', label: '6' }], [{ do: 'play', frame: 'deck/06' }, { do: 'spotlight', on: 'price' }]]) await r.c.drive(steps, { by: 'wedding' });
    for (const steps of [[{ do: 'state' }], [{ do: 'elements' }], [{ do: 'prepare', frame: 'site/about' }], [{ do: 'ui', all: true }], [{ do: 'scroll', to: 'rsvp', align: 'nearest' }]]) await r.c.drive(steps, { by: 'wedding' });
    const flags = r.sent.map((x) => [x.steps.map((y) => y.do).join('+'), x.cmd.settle === true]);
    const reads = [['state', false], ['elements', false], ['prepare', false], ['ui', false], ['scroll', false]];
    assert.deepEqual(flags, v048
      ? [['play', true], ['next', true], ['back', true], ['go', true], ['play+spotlight', true], ...reads] // B194: the slide and its spotlight, one command
      : [['play', false], ['next', false], ['back', false], ['go', false], ['play+spotlight', false], ...reads], `${v048 ? '0.48' : '0.47.1'}: settle on the moves only`);
    assert.ok(r.sent.every((x) => !('settle' in x.cmd) || x.cmd.settle === true), 'never settle: false on the wire');
    r.c.close();
  }
});

test('B193 the settled answer: passed through, said in the feed; settle: false sends none; a still-moving slide is said so', async () => {
  const r = rig({ settled: (cmd) => !cmd.steps.some((s) => s.frame === 'deck/02-spin') });
  const a = await r.c.drive([{ do: 'play', frame: 'deck/01-cover' }], { by: 'wedding' });
  assert.equal(a.settled, true);
  assert.ok(canvasLines(r).some((t) => /deck\/01-cover -> on screen, settled, \d+ ms/.test(t)));
  const b = await r.c.drive([{ do: 'play', frame: 'deck/02-spin' }], { by: 'wedding' });
  assert.equal(b.settled, false);
  assert.ok(canvasLines(r).some((t) => /deck\/02-spin -> on screen, not settled \(its settle wait ran out\)/.test(t)));
  const c = await r.c.drive([{ do: 'next' }], { by: 'wedding', settle: false });
  assert.equal(r.sent.at(-1).cmd.settle, undefined, 'opted out');
  assert.equal(c.settled, undefined);
  r.c.close();
});

test('B193 canvas.drive (the agents\' action): settles by default, settle: false opts out, the note says a slide still moving', async () => {
  const act = ACTIONS.find((x) => x.name === 'canvas.drive');
  const r = rig({ settled: (cmd) => !cmd.steps.some((s) => s.frame === 'deck/02-spin') });
  r.ctx.walk.noteDevice ??= () => {};
  const call = { by: 'wedding', kind: 'agent' };
  const one = await act.handler(r.ctx, { steps: [{ do: 'play', frame: 'deck/01-cover' }] }, call);
  assert.equal(r.sent.at(-1).cmd.settle, true); assert.equal(one.answer.settled, true); assert.equal(one.note, 'On screen: speak now.');
  const two = await act.handler(r.ctx, { steps: [{ do: 'play', frame: 'deck/02-spin' }] }, call);
  assert.match(two.note, /stopped waiting for it to be still \(its settle wait: at most 4 s, and never past the timeout less 250 ms\)/);
  assert.doesNotMatch(two.note, /endless|long animation/, 'no guess at why');
  await act.handler(r.ctx, { steps: [{ do: 'next' }], settle: false }, call);
  assert.equal(r.sent.at(-1).cmd.settle, undefined);
  assert.ok(act.schema.properties.settle, 'settle is in the schema');
  r.c.close();
});

test('B193 ready.sleeps: a canvas kept behind another tab says it sleeps, and the room says asleep (not "out of sight"); a 0.47.1 canvas never', () => {
  for (const v048 of [true, false]) {
    const r = rig({ v048, stage: OTHER }); // the canvas is kept loaded behind the notes (B134)
    r.c.report({ tab: TAB, client: 'c1', event: 'visibility', visible: false, state: { mode: 'canvas' } }, 'human');
    const row = r.c.status().canvases.find((x) => x.tab === TAB);
    assert.equal(row.visible, false);
    if (v048) {
      assert.ok(canvasLines(r).some((t) => /site\.url asleep \(kept off the stage\)/.test(t)));
      assert.equal(row.asleep, true); assert.equal(row.sleeps, true); assert.equal(row.settle, true);
    } else {
      assert.ok(canvasLines(r).some((t) => /site\.url out of sight/.test(t)));
      assert.equal(row.asleep, undefined); assert.equal(row.sleeps, undefined);
    }
    // shown again: it wakes as it was and says so
    r.view.stage.tab = TAB;
    r.c.report({ tab: TAB, client: 'c1', event: 'visibility', visible: true, state: { mode: 'canvas' } }, 'human');
    assert.ok(canvasLines(r).some((t) => /site\.url in sight again/.test(t)));
    assert.equal(r.c.status().canvases.find((x) => x.tab === TAB).asleep, undefined);
    r.c.close();
  }
  // on the stage but out of sight (the room's page behind another window) is not asleep, whatever it can do
  const s = rig();
  s.c.report({ tab: TAB, client: 'c1', event: 'visibility', visible: false, state: { mode: 'canvas' } }, 'human');
  assert.ok(canvasLines(s).some((t) => /site\.url out of sight$/.test(t)));
  const row = s.c.status().canvases.find((x) => x.tab === TAB);
  assert.equal(row.visible, false); assert.equal(row.asleep, undefined, 'review P2: covered on the stage is not asleep');
  s.c.close();
});

test('B193 a new ready replaces what the last one said (a canvas downgraded to 0.47.1 is not settled any more)', async () => {
  const r = rig();
  r.c.report({ tab: TAB, client: 'c1', status: 'ready', version: '0.47.1', hands: true, steps: DRIVE_STEPS, events: EVENTS }, 'human');
  assert.equal(r.c.info(TAB).settle, false); assert.equal(r.c.info(TAB).sleeps, false);
  await r.c.drive([{ do: 'next' }], { by: 'wedding' });
  assert.equal(r.sent.at(-1).cmd.settle, undefined);
  r.c.close();
});

test('B193 scroll by is in screens, -3 to 3: a percent is refused before it reaches the canvas; scroll to with align passes', () => {
  for (const by of [0.25, -0.5, 1, 3, -3]) assert.deepEqual(checkSteps([{ do: 'scroll', by }]), [], `${by}`);
  for (const by of [25, 40, -4, 3.5, '0.25']) assert.match(checkSteps([{ do: 'scroll', by }]).join(' '), /in screens, -3 to 3 .*never a percent/, `${by}`);
  assert.deepEqual(checkSteps([{ do: 'scroll', to: 'rsvp', align: 'nearest' }]), []);
  const r = rig();
  assert.throws(() => r.c.drive([{ do: 'scroll', by: 25 }], { by: 'wedding' }), /in screens/);
  assert.equal(r.sent.length, 0, 'nothing sent');
  r.c.close();
});

// ---------- the walkthrough ----------
test('B193 a tour on a canvas that settles: each move goes with settle, and its line plays only after the settled answer', async () => {
  const r = rig({ settleMs: 250 });
  r.walk.start('wedding', [page('site/home', 'The home page.'), page('site/about', 'The story.')], { pace: 'auto' });
  await heard(r, 1); await heard(r, 2);
  const ps = plays(r.sent);
  assert.equal(ps.length, 2);
  assert.ok(ps.every((x) => x.cmd.settle === true), 'every page settles');
  for (let k = 0; k < 2; k++) {
    const ans = r.answered.find((x) => x.id === ps[k].cmd.id);
    assert.equal(ans.settled, true);
    assert.ok(r.issued[k].at >= ans.at, `line ${k + 1} after its settled answer`);
    assert.ok(r.issued[k].at - ps[k].at >= 240, `line ${k + 1} waited out the entrance`);
  }
  r.walk.stop(); r.c.close();
});

test('B193 still moving at the cap (settled: false): the tour says so and the line plays; a 0.47.1 canvas plays as before', async () => {
  const r = rig({ settled: () => false });
  r.walk.start('wedding', [page('site/home', 'The home page.')], { pace: 'auto' });
  await heard(r, 1);
  assert.ok(walks(r).some((t) => /step 1: not still when the canvas's settle wait ran out: the line plays/.test(t)));
  r.walk.stop(); r.c.close();
  const old = rig({ v048: false });
  old.walk.start('wedding', [page('site/home', 'The home page.')], { pace: 'auto' });
  await heard(old, 1);
  assert.ok(plays(old.sent).every((x) => x.cmd.settle === undefined), 'no settle on a canvas that does not read it');
  assert.ok(!walks(old).some((t) => /still moving/.test(t)));
  old.walk.stop(); old.c.close();
});

// ---------- the install and the guides ----------
test('B193/B194 app/ is on Marver ^0.48.1, and its installed agent-drive docs say settle, sleeps, view, seen, the scroll range and edge', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/package.json'), 'utf8'));
  assert.equal(pkg.devDependencies['@marver-design/marver'], '^0.48.1');
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/package-lock.json'), 'utf8'));
  assert.match(lock.packages['node_modules/@marver-design/marver'].version, /^0\.48\.([1-9]|\d{2,})$/);
  const installed = path.join(ROOT, 'app/node_modules/@marver-design/marver');
  if (!fs.existsSync(installed)) return; // a checkout with no app install: the pins above are what count
  const doc = fs.readFileSync(path.join(installed, 'docs/agent-drive.md'), 'utf8');
  for (const word of ['settle?: true', 'sleeps: true', "seen: 'full' | 'part' | 'out'", 'State.view', '"nearest"', '-3 to 3', 'edge: true', '[play, spotlight]']) assert.ok(doc.includes(word), `agent-drive.md has ${word}`);
});

test('B193 the guides: settle before speaking, see a part whole before talking about it, check before done, board comments', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const marver = read('skill/agent/marver.md');
  for (const re of [/settle: true/, /never over a moving slide/, /`seen`/, /"align":"nearest"/, /npx marver check --changed/, /Only exit 0 is done/, /2: it could not check/, /that is not a pass/, /never say done/, /comments new --board <board> --point x,y/, /-3 to 3/, /asleep/, /`edge: true`/, /Known limits/, /column-reverse/]) assert.match(marver, re);
  assert.doesNotMatch(marver, /-100\.\.100/, 'the old scroll range is gone');
  assert.doesNotMatch(marver, /Until Marver 0\.48\.1|second command/, 'B194: the 0.48.0 workarounds are gone');
  const voice = read('skill/director/voiceover.md');
  for (const re of [/settle: true/, /"align": "nearest"/, /npx marver check --changed/]) assert.match(voice, re);
  const teach = read('skill/agent/teaching.md');
  for (const re of [/settle/, /npx marver check --changed/, /no pass/]) assert.match(teach, re);
  for (const [f, t] of [['marver.md', marver], ['voiceover.md', voice], ['teaching.md', teach]]) assert.ok(!t.includes('—'), `${f}: no em dash`);
});

// ---------- the review (Codex GPT-6.3 Astra, 16 Dec): one test per finding ----------
test('B194 settlesMixed and settleParts: 0.48.1 batches what shows the move, 0.48.0 splits after it, a click waits on both', () => {
  for (const [v, want] of [['0.48.1', true], ['0.48.2', true], ['0.49.0', true], ['1.0.0', true], ['0.48.1-beta.1', true], ['0.48.0', false], ['0.47.1', false], ['', false], [undefined, false], ['dev', false]]) assert.equal(settlesMixed(v), want, String(v));
  const dos = (parts) => parts.map((p) => p.map((s) => s.do).join('+'));
  const S = (...d) => d.map((x) => ({ do: x }));
  assert.deepEqual(dos(settleParts(S('ui', 'play', 'spotlight'), true)), ['ui+play+spotlight']);
  assert.deepEqual(dos(settleParts(S('ui', 'play', 'spotlight'), false)), ['ui+play', 'spotlight']);
  assert.deepEqual(dos(settleParts(S('play', 'click'), true)), ['play', 'click']);
  assert.deepEqual(dos(settleParts(S('play', 'spotlight', 'type', 'click'), true)), ['play+spotlight', 'type+click']);
  assert.deepEqual(dos(settleParts(S('click', 'play', 'spotlight'), true)), ['click+play+spotlight'], 'a click before any move goes with it');
  assert.deepEqual(dos(settleParts(S('play', 'click', 'next', 'spotlight'), true)), ['play', 'click+next+spotlight']);
  assert.deepEqual(dos(settleParts(S('play', 'click', 'next', 'spotlight'), false)), ['play', 'click+next', 'spotlight']);
  assert.deepEqual(dos(settleParts(S('play', 'next'), false)), ['play+next'], '0.48.0: a last-step move settles whole');
});

test('B194 (Marver 0.48.1): a move with steps after it goes whole with settle: one command, one answer, settled', async () => {
  const r = rig({ settleMs: 120 });
  const a = await r.c.drive([{ do: 'ui', all: false }, { do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }], { by: 'wedding' });
  assert.deepEqual(r.sent.map((x) => [x.steps.map((y) => y.do), x.cmd.settle === true]), [[['ui', 'play', 'spotlight'], true]], 'no split: the move and its trailing steps in one command');
  assert.equal(a.ok, true); assert.equal(a.settled, true); assert.equal(a.done, 3);
  assert.ok(canvasLines(r).some((t) => /on screen, settled, \d+ ms/.test(t)), 'the feed says settled');
  // the mock is Marver 0.48.1's rule: [play, spotlight] in one command with settle says `settled`; a scroll alone does not
  const one = rig();
  for (const [id, steps] of [['raw-1', [{ do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }]], ['raw-2', [{ do: 'scroll', by: 0.25 }]]]) one.ctx.bus.push('canvas', { drive: { tab: TAB, client: 'c1', cmd: { marver: 'drive', v: 1, id, steps, settle: true } } });
  await until(() => one.answered.length === 2);
  assert.equal(one.answered.find((x) => x.id === 'raw-1').settled, true, 'a trailing spotlight: settled (0.48.1)');
  assert.equal(one.answered.find((x) => x.id === 'raw-2').settled, undefined);
  one.c.close();
  // a trailing step that fails: Marver's own step index and count come back as they are
  const f = rig({ answer: () => ({ ok: false, done: 1, ms: 5, error: { code: 'missing', message: 'no price', step: 1 }, state: {} }) });
  const b = await f.c.drive([{ do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }], { by: 'wedding' });
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].cmd.settle, true);
  assert.equal(b.ok, false); assert.equal(b.error.code, 'missing'); assert.equal(b.error.step, 1); assert.equal(b.done, 1);
  // settle: false (the caller's word) still sends none, a move with trailing steps too
  const g = rig();
  await g.c.drive([{ do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }], { by: 'wedding', settle: false });
  assert.ok(!('settle' in g.sent[0].cmd));
  r.c.close(); f.c.close(); g.c.close();
});

test('B194 (Marver 0.48.0): ready.settle but no mixed settling: the slide with settle, the rest once it is still, one answer', async () => {
  const r = rig({ version: '0.48.0', settleMs: 120 });
  const a = await r.c.drive([{ do: 'ui', all: false }, { do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }], { by: 'wedding' });
  assert.deepEqual(r.sent.map((x) => [x.steps.map((y) => y.do), x.cmd.settle === true]), [[['ui', 'play'], true], [['spotlight'], false]]);
  const first = r.answered.find((x) => x.id === r.sent[0].cmd.id);
  assert.ok(r.sent[1].at >= first.at, 'the spotlight goes once the slide is still');
  assert.equal(a.ok, true); assert.equal(a.settled, true); assert.equal(a.done, 3);
  // the mock is 0.48.0's rule: [play, spotlight] in one command with settle says no `settled`
  const one = rig({ version: '0.48.0' });
  for (const [id, steps] of [['raw-1', [{ do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }]], ['raw-2', [{ do: 'play', frame: 'deck/06-price' }]]]) one.ctx.bus.push('canvas', { drive: { tab: TAB, client: 'c1', cmd: { marver: 'drive', v: 1, id, steps, settle: true } } });
  await until(() => one.answered.length === 2);
  assert.equal(one.answered.find((x) => x.id === 'raw-1').settled, undefined, '0.48.0: a trailing spotlight is never settled');
  assert.equal(one.answered.find((x) => x.id === 'raw-2').settled, true);
  one.c.close();
  // a tail that fails says which step of the whole command, and what was done
  const f = rig({ version: '0.48.0', answer: (cmd2) => (cmd2.steps[0].do === 'spotlight' ? { ok: false, done: 0, ms: 5, error: { code: 'missing', message: 'no price', step: 0 }, state: {} }
    : { ok: true, done: cmd2.steps.length, ms: 10, visible: true, ...(cmd2.settle ? { settled: true } : {}), state: { mode: 'prototype' } }) });
  const b = await f.c.drive([{ do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }], { by: 'wedding' });
  assert.equal(b.ok, false); assert.equal(b.error.code, 'missing'); assert.equal(b.error.step, 1); assert.equal(b.done, 1); assert.equal(b.settled, true);
  r.c.close(); f.c.close();
});

test('B194 review P1: a click or type after a move waits for its answer and goes only if its caller is still alive (0.48.0 and 0.48.1)', async () => {
  for (const version of ['0.48.1', '0.48.0']) {
    // called off while the slide loaded: no click
    let on = true;
    const g = rig({ version, settleMs: 100 });
    const p = g.c.drive([{ do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }, { do: 'click', on: 'buy' }], { by: 'wedding', alive: () => on });
    await until(() => g.sent.length === 1); on = false;
    const a = await p;
    assert.equal(a.error.code, 'cancelled', version); assert.equal(a.settled, true, `${version}: the slide's settled is kept`);
    assert.equal(g.sent.length, 1, `${version}: nothing after it was called off (0.48.0: not even the spotlight, as before)`);
    assert.ok(!g.sent.some((x) => x.steps.some((y) => y.do === 'click')), `${version}: the click never went`);
    assert.equal(a.done, version === '0.48.1' ? 2 : 1);
    g.c.close();
    // alive throughout: the click goes once the slide answered, without settle, and one answer counts all steps
    const r = rig({ version, settleMs: 80 });
    const b = await r.c.drive([{ do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }, { do: 'type', on: 'email', text: 'a@b.co' }, { do: 'click', on: 'buy' }], { by: 'wedding', alive: () => true });
    const click = r.sent.find((x) => x.steps.some((y) => y.do === 'click'));
    const play = r.sent.find((x) => x.steps.some((y) => y.do === 'play'));
    assert.ok(click.at >= r.answered.find((x) => x.id === play.cmd.id).at, `${version}: the hands wait for the move's answer`);
    assert.deepEqual(click.steps.map((y) => y.do), ['type', 'click']); assert.ok(!('settle' in click.cmd));
    assert.equal(b.ok, true); assert.equal(b.done, 4); assert.equal(b.settled, true);
    r.c.close();
  }
});

test('B194 review P1: a tour paused while its slide loads clicks nothing (Codex: [play, click] clicked while paused)', async () => {
  const r = rig({ settleMs: 200 });
  r.walk.start('wedding', [{ drive: [{ do: 'play', frame: 'site/home' }, { do: 'click', on: 'rsvp' }], say: 'This is the RSVP.' }], { pace: 'auto' });
  await until(() => r.sent.some((x) => x.steps.some((y) => y.do === 'play')));
  r.walk.control('pause', { by: 'human' });
  await sleep(400);
  assert.ok(!r.sent.some((x) => x.steps.some((y) => y.do === 'click')), 'no click while paused');
  assert.equal(r.issued.length, 0, 'no line either');
  r.walk.stop(); r.c.close();
});

test('B194: a scroll at its end answers edge: true, passed through to the caller', async () => {
  const r = rig({ answer: (cmd) => ({ ok: true, done: cmd.steps.length, ms: 8, visible: true, edge: true, state: { mode: 'prototype', view: { w: 1280, h: 800, top: 1600, height: 2400 } } }) });
  const a = await r.c.drive([{ do: 'scroll', by: 1 }], { by: 'wedding' });
  assert.equal(a.ok, true); assert.equal(a.edge, true); assert.equal(a.settled, undefined);
  assert.ok(!('settle' in r.sent[0].cmd), 'a scroll alone never settles');
  r.c.close();
});

test('B193 review P1: a tour page with a spotlight: one command with settle, its line plays once that answer came', async () => {
  const r = rig({ settleMs: 200 });
  r.walk.start('wedding', [{ drive: [{ do: 'play', frame: 'site/home' }, { do: 'spotlight', on: 'price' }], say: 'This is the price.' }], { pace: 'auto' });
  await heard(r, 1);
  const play = r.sent.find((x) => x.steps.some((y) => y.do === 'play'));
  assert.equal(play.cmd.settle, true); assert.ok(play.steps.some((y) => y.do === 'spotlight'), 'B194: the spotlight goes with the slide');
  assert.ok(!r.sent.some((x) => x !== play && x.steps.some((y) => y.do === 'spotlight')), 'no second command for the spotlight');
  const ans = r.answered.find((x) => x.id === play.cmd.id);
  assert.ok(ans.at - play.at >= 190, 'the answer waited for the slide to be still');
  assert.ok(r.issued[0].at >= ans.at, 'the line after it');
  r.walk.stop(); r.c.close();
});

test('B193 review P2: visibility is the executing browser tab\'s own word: a new controller\'s canvas is not reported hidden', async () => {
  let who = 'c1';
  const r = rig({ owner: () => who });
  r.c.report({ tab: TAB, client: 'c1', event: 'visibility', visible: false, state: { mode: 'canvas' } }, 'human');
  assert.equal(r.c.status().canvases[0].visible, false);
  // another tab takes control and says what its own canvas is (ready): its sight is not known yet, never c1's
  who = 'c2';
  r.c.report({ tab: TAB, client: 'c2', status: 'ready', version: '0.48.0', hands: true, steps: DRIVE_STEPS, events: EVENTS, settle: true, sleeps: true }, 'human');
  assert.equal(r.c.status().canvases[0].visible, undefined);
  assert.equal(r.c.info(TAB).visible, null);
  assert.equal(await r.c.until(TAB, 'visible', 50), true, 'nothing to wait for');
  // its own answer says it
  await r.c.drive([{ do: 'next' }], { by: 'wedding' });
  assert.equal(r.c.info(TAB).visible, true);
  r.c.close();
});
