// B136: Marver 0.47.1 in the room (its docs/agent-drive.md, "The messages"). A mocked canvas for each message: the app
// side (lib/canvas-messages.ts, pure), the server (server/canvas.mjs) and the walkthrough player on top of it, with an
// app that answers every command the way the real canvas did on a probe (a 0.47.1 canvas on a spare port, 15 Dec):
//   ready.events lists ready, refused, answer, hand, reloading, visibility, ui, held (feature-tested, never the version);
//   prepare alone answers warm true (a frame on a board) or false (an unknown one); play without device keeps "fill";
//   Escape in play sends hand {kind: "esc"} then ui {by: "person"}.
// Every 0.47.1 behaviour is checked against a 0.47.0 canvas (no events) too: it is driven as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, DRIVE_STEPS } from '../server/canvas.mjs';
import { createWalkthrough } from '../server/walkthrough.mjs';
import { onClipIssued, onClipFate } from '../server/floor.mjs';
import { findMarver } from '../server/canvas-allow.mjs';
import { reportOf, eventsOf, brief } from '../app/src/lib/canvas-messages.ts';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 4000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await sleep(5); } };
const EVENTS = ['ready', 'refused', 'answer', 'hand', 'reloading', 'visibility', 'ui', 'held']; // as the 0.47.1 canvas said
const TAB = 'site.url';
// B160: the room hides the canvas UI itself with the first page of a tour (`ui all:false` before it in that command): the
// command's own first step is the one after it
const lead = (x) => (x.steps[0]?.do === 'ui' && x.steps[0].all === false && x.steps.length > 1 ? x.steps[1] : x.steps[0]);
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'wedding', kind: 'agent', mode: 'job', name: 'Wedding', runtime: 'claude-code', voice: 'ash' },
];
const CANVAS = { id: TAB, kind: 'app', url: 'http://localhost:4896/?view=conn#/b/welcome' };

/** A room with a real canvas (server/canvas.mjs) and an app that answers each command: `answer(cmd)` -> the canvas's
 *  answer (null: never), after `ms`. `version` 0.47.1 says its events; 0.47.0 does not. */
function rig({ version = '0.47.1', answer = null, ms = 15, state = { mode: 'canvas', device: null, ui: { all: true } }, fresh = false, list = null } = {}) {
  const events = []; const pushes = []; const sent = []; const issued = [];
  // the canvas as the probe saw it: a play without device keeps the one in use (0.47.1) or takes the frame's own
  // (0.47.0, and from the canvas); ui steps show or hide; every answer carries where it is now
  const cur = { ...state, ui: { ...state.ui }, held: null };
  answer ??= (cmd) => {
    for (const s of cmd.steps) {
      if (s.do === 'play') { cur.device = s.device ?? (version !== '0.47.0' && cur.mode !== 'canvas' ? cur.device : 'laptop'); cur.mode = 'prototype'; }
      if (s.do === 'ui' && s.all !== undefined) cur.ui.all = s.all;
    }
    return { ok: true, done: cmd.steps.length, ms: 20, visible: true, ...(lead(cmd).do === 'prepare' ? { warm: true } : {}), state: { ...cur, ui: { ...cur.ui } } };
  };
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Nic' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data, at: Date.now() }), clients: new Set(['tab']), recent: [],
      push: (type, payload) => {
        pushes.push({ type, ...payload });
        if (type !== 'canvas' || !payload.drive) return;
        const cmd = payload.drive.cmd; sent.push({ steps: cmd.steps, at: Date.now() });
        const a = answer(cmd); if (!a) return;
        setTimeout(() => ctx.canvas.report({ tab: payload.drive.tab, client: payload.drive.client, answer: { id: cmd.id, ...a } }, 'human'), a.delay ?? ms);
      } },
    chatPost: (m) => m, artifacts: { list: () => list || [CANVAS], find: (n) => (list || [CANVAS]).find((a) => a.id === n) || null }, view: { get: () => ({ layout: { stage: 'full' }, stage: { tab: TAB } }) },
    tasks: { create: async () => ({ task: { id: 't1' } }), list: () => [] }, addressOf: () => null,
    inject() {}, sysItem: (x) => x, paintMs: 0, clipWaitMs: 3000, floorWaitMs: 300, heldMs: 3000, visibleWaitMs: 3000, heldPollMs: 50,
  };
  ctx.canvas = createCanvas(ctx);
  if (!fresh) ctx.canvas.report({ tab: TAB, client: 'c1', status: 'ready', version, hands: true, steps: DRIVE_STEPS, ...(version === '0.47.0' ? {} : { events: EVENTS }), state }, 'human'); // fresh: never loaded yet
  let n = 0;
  ctx.walk = createWalkthrough(ctx, {
    render: async () => `/audio/say-${++n}.mp3`, clone: async (url) => `${url}-again`,
    issue: (by, text, url) => { issued.push({ text, url, at: Date.now() }); onClipIssued(ctx, by, url); },
    show: async () => ({ ok: true }),
    drive: (by, steps, o) => ctx.canvas.drive(steps, { ...o, by }),
    canvasOf: () => ({ id: TAB, url: CANVAS.url }),
    frameKind: (url, frame) => (/^site\//.test(frame) ? 'desktop' : null),
    frameViewport: (url, frame) => (/phone-/.test(frame) ? 'mobile' : null),
    canvasInfo: (tab) => ctx.canvas.info(tab),
    canvasUntil: (tab, kind, ms2) => ctx.canvas.until(tab, kind, ms2),
  });
  return { ctx, c: ctx.canvas, walk: ctx.walk, events, pushes, sent, issued };
}
/** The canvas's ok answer, its state as the probe saw it */
const ok = (extra = {}) => ({ ok: true, done: 1, ms: 20, visible: true, state: { mode: 'prototype', device: 'fill', ui: { all: true }, held: null }, ...extra });
const moves = (sent) => sent.filter((x) => !['prepare', 'state'].includes(lead(x).do));
const plays = (sent) => moves(sent).map((x) => x.steps.find((s) => s.do === 'play')).filter(Boolean);
const walks = (r) => r.events.filter((e) => e.tag === 'WALK').map((e) => e.text);
const heard = async (r, k) => { await until(() => r.issued.length >= k); onClipFate(r.ctx, r.issued[k - 1].url, 'played'); };
const page = (frame, say, extra = []) => ({ drive: [...extra, { do: 'play', frame }], say });

// ---------- the app side: each message the canvas sends, as the room is told ----------
test('B136 the app passes each 0.47.1 message on: events, reloading, visibility, held, ui, hand esc, answers with warm', () => {
  assert.deepEqual(eventsOf({ marver: 'ready', events: [...EVENTS, 7] }), EVENTS);
  assert.deepEqual(eventsOf({ marver: 'ready' }), [], 'a 0.47.0 ready has no events');
  const st = { page: 'p1', mode: 'prototype', device: 'fill', ui: { all: true }, held: null, selected: [{ node: 'x' }], visible: [] };
  assert.deepEqual(brief(st), { page: 'p1', mode: 'prototype', device: 'fill', ui: { all: true }, held: null }, 'the device goes with the state; never the lists');
  assert.deepEqual(reportOf({ marver: 'reloading', v: 1 }), { event: 'reloading' });
  assert.deepEqual(reportOf({ marver: 'visibility', v: 1, visible: false, state: st }).visible, false);
  assert.deepEqual(reportOf({ marver: 'visibility', v: 1, visible: true, state: st }).event, 'visibility');
  assert.equal(reportOf({ marver: 'held', v: 1, held: 'words', state: st }).held, 'words');
  assert.equal(reportOf({ marver: 'held', v: 1, held: null, state: st }).held, 'none', 'free: said as none');
  assert.deepEqual(reportOf({ marver: 'ui', v: 1, by: 'person', state: st }), { event: 'ui', by: 'person', state: brief(st) });
  assert.deepEqual(reportOf({ marver: 'hand', v: 1, kind: 'esc', state: st }), { hand: 'esc', state: brief(st) });
  assert.deepEqual(reportOf({ marver: 'answer', v: 1, id: 'a1', ok: true, done: 1, ms: 30, visible: true, warm: true, state: st }).answer.warm, true);
  assert.equal(reportOf({ marver: 'answer', v: 1 }), null, 'an answer with no id is nobody\'s');
  assert.equal(reportOf({ marver: 'something-new', v: 1 }), null);
});

// ---------- the server ----------
test('B136 ready.events is kept per canvas and feature-tested; a 0.47.0 canvas has none', () => {
  const r = rig();
  assert.deepEqual(r.c.info(TAB).events, EVENTS);
  assert.deepEqual(r.c.status().canvases[0].events, EVENTS);
  const old = rig({ version: '0.47.0' });
  assert.deepEqual(old.c.info(TAB).events, []);
});

test('B136 reloading: the pending answer is dropped, the canvas is greeted again, and its state is read before the next move', async () => {
  const r = rig({ answer: (cmd) => (lead(cmd).do === 'next' && r.sent.length === 1 ? null : ok()) });
  const p = r.c.drive([{ do: 'next' }], { by: 'wedding' });
  await until(() => r.sent.length === 1);
  r.c.report({ tab: TAB, client: 'c1', event: 'reloading' }, 'human');
  const a = await p;
  assert.equal(a.ok, false); assert.equal(a.error.code, 'no-page');
  assert.ok(r.events.some((e) => e.tag === 'CANVAS' && /is loading again: its pending answers dropped/.test(e.text)));
  assert.equal(r.c.info(TAB).status, 'connecting');
  // the new document says ready again (the iframe's load greets it); the next move reads where it is first
  r.c.report({ tab: TAB, client: 'c1', status: 'ready', version: '0.47.1', steps: DRIVE_STEPS, events: EVENTS }, 'human');
  const b = await r.c.drive([{ do: 'play', frame: 'site/home' }], { by: 'wedding' });
  assert.equal(b.ok, true);
  assert.deepEqual(r.sent.slice(1).map((x) => lead(x).do), ['state', 'play']);
  assert.ok(r.events.some((e) => /loaded again: reading where it is before moving it/.test(e.text)));
  // once read, the move after goes straight
  await r.c.drive([{ do: 'next' }], { by: 'wedding' });
  assert.deepEqual(r.sent.slice(3).map((x) => lead(x).do), ['next']);
  r.c.close();
});

test('B136 visibility and held are waited on, not polled: until() resolves on the event, false after its time', async () => {
  const r = rig({ answer: (cmd) => (lead(cmd).do === 'play' ? ok({ visible: false }) : { ok: false, done: 0, ms: 5, error: { code: 'held', message: 'words not sent' }, state: { held: 'words' } }) });
  assert.equal((await r.c.drive([{ do: 'play', frame: 'site/home' }], { by: 'wedding' })).visible, false);
  const seen = r.c.until(TAB, 'visible', 2000);
  await sleep(30);
  r.c.report({ tab: TAB, client: 'c1', event: 'visibility', visible: true, state: { mode: 'prototype' } }, 'human');
  assert.equal(await seen, true);
  assert.ok(r.events.some((e) => /site\.url in sight again/.test(e.text)));
  assert.equal((await r.c.drive([{ do: 'next' }], { by: 'wedding' })).error.code, 'held');
  assert.equal(await r.c.until(TAB, 'free', 60), false, 'still held after its time');
  const free = r.c.until(TAB, 'free', 2000);
  r.c.report({ tab: TAB, client: 'c1', event: 'held', held: 'none', state: { held: null } }, 'human');
  assert.equal(await free, true);
  assert.equal(r.c.info(TAB).held, null);
  r.c.close();
});

// ---------- the walkthrough ----------
test('B136 the tour waits for his words to be sent (held) on the event; a 0.47.0 canvas is read about once a second', async () => {
  for (const version of ['0.47.1', '0.47.0']) {
    let held = true;
    const r = rig({ version, answer: (cmd) => (lead(cmd).do === 'play' && held ? { ok: false, done: 0, ms: 5, error: { code: 'held', message: 'words not sent' }, state: { held: 'words' } }
      : lead(cmd).do === 'state' ? { ok: true, done: 1, ms: 5, state: { held: held ? 'words' : null } } : ok()) });
    r.walk.start('wedding', [page('site/home', 'The home page.')], { pace: 'auto' });
    await until(() => walks(r).some((t) => /is typing on the canvas, the step waits/.test(t)));
    await sleep(150);
    held = false;
    if (version === '0.47.1') r.c.report({ tab: TAB, client: 'c1', event: 'held', held: 'none', state: { held: null } }, 'human');
    await heard(r, 1);
    const reads = r.sent.filter((x) => lead(x).do === 'state').length;
    if (version === '0.47.1') assert.equal(reads, 0, 'no state polling: the held event says when');
    else assert.ok(reads >= 1, `0.47.0 polls (${reads})`);
    assert.equal(plays(r.sent).length, 2, `${version}: sent once more when free`);
    r.walk.stop(); r.c.close();
  }
});

test('B136 a page on the canvas but out of sight: the line waits for visibility {visible: true}; a 0.47.0 canvas speaks at once', async () => {
  const r = rig({ answer: (cmd) => (lead(cmd).do === 'play' ? ok({ visible: false }) : ok()) });
  r.walk.start('wedding', [page('site/home', 'The home page.')], { pace: 'auto' });
  await until(() => walks(r).some((t) => /not in sight: the line waits until it is/.test(t)));
  await sleep(100);
  assert.equal(r.issued.length, 0, 'no line over a page he cannot see');
  r.c.report({ tab: TAB, client: 'c1', event: 'visibility', visible: true, state: { mode: 'prototype' } }, 'human');
  await until(() => r.issued.length === 1);
  assert.ok(walks(r).some((t) => /step 1: in sight again/.test(t)));
  r.walk.stop(); r.c.close();
  const old = rig({ version: '0.47.0', answer: (cmd) => (lead(cmd).do === 'play' ? ok({ visible: false }) : ok()) });
  old.walk.start('wedding', [page('site/home', 'The home page.')], { pace: 'auto' });
  await until(() => old.issued.length === 1);
  assert.ok(walks(old).some((t) => /not in sight \(the room's page is behind another window/.test(t)));
  old.walk.stop(); old.c.close();
});

test('B136 Escape on the canvas (hand esc) stops the tour; any other hand pauses it (a press: B131, a wheel only reads)', async () => {
  const r = rig();
  r.walk.start('wedding', [page('site/home', 'One.'), page('site/about', 'Two.')], { pace: 'auto' });
  await until(() => r.issued.length === 1);
  r.c.report({ tab: TAB, hand: 'esc', state: { mode: 'canvas', device: null, ui: { all: true } } }, 'human');
  await until(() => r.walk.last()?.status === 'stopped');
  assert.ok(walks(r).some((t) => /stopped \(Nic pressed Escape on the canvas\)/.test(t)));
  assert.equal(plays(r.sent).length, 1, 'nothing moves after he wanted out');
  r.c.close();
  const p = rig();
  p.walk.start('wedding', [page('site/home', 'One.'), page('site/about', 'Two.')], { pace: 'auto' });
  await until(() => p.issued.length === 1);
  p.c.report({ tab: TAB, hand: 'press', state: { mode: 'prototype' } }, 'human');
  await until(() => p.walk.state()?.status === 'paused');
  p.walk.stop(); p.c.close();
});

test('B136 ui {by: "person"}: the tour never hides the UI again nor changes his device; a 0.47.1 answer alone infers nothing', async () => {
  const r = rig();
  const hide = [{ do: 'ui', all: false }];
  r.walk.start('wedding', [page('site/home', 'One.', hide), page('site/about', 'Two.', hide), page('site/home', 'Three.', hide)], { pace: 'auto' });
  await heard(r, 1);
  assert.deepEqual(plays(r.sent)[0], { do: 'play', frame: 'site/home', device: 'fill' }, 'a desktop page plays at Fill Window');
  await until(() => plays(r.sent).length === 2);
  // he picks laptop in the device menu: Marver says ui {by: person} (never a command's doing)
  r.c.report({ tab: TAB, client: 'c1', event: 'ui', by: 'person', state: { mode: 'prototype', device: 'laptop', ui: { all: true } } }, 'human');
  assert.ok(r.events.some((e) => e.tag === 'CANVAS' && /Nic brought the canvas UI back in site\.url \(device laptop\)/.test(e.text)));
  assert.ok(walks(r).some((t) => /brought the UI back or chose a device \(laptop\): the tour keeps both/.test(t)));
  await heard(r, 2);
  await until(() => plays(r.sent).length === 3);
  const last = moves(r.sent).at(-1).steps;
  assert.deepEqual(last, [{ do: 'play', frame: 'site/home' }], 'no ui hide, no device: his laptop stays');
  await heard(r, 3);
  r.walk.stop(); r.c.close();
  // a 0.47.1 canvas: an answer whose state shows the UI is not him bringing it back (only the ui event says that)
  const q = rig({ answer: (cmd) => ok({ state: { mode: 'prototype', device: 'fill', ui: { all: true } } }) });
  q.walk.start('wedding', [page('site/home', 'One.', hide), page('site/about', 'Two.', hide)], { pace: 'auto' });
  await heard(q, 1); await heard(q, 2);
  assert.ok(moves(q.sent).every((x) => x.steps.some((s) => s.do === 'ui' && s.all === false)), 'still hidden on each page');
  q.walk.stop(); q.c.close();
});

test('B136 the first page is warmed with prepare alone and the tour waits for its warm answer', async () => {
  let warmAt = 0;
  const r = rig({ answer: (cmd) => (lead(cmd).do === 'prepare' ? { ok: true, done: 1, ms: 180, visible: true, warm: true, delay: 180, state: { mode: 'canvas' } } : ok()) });
  r.walk.start('wedding', [page('site/home', 'One.')], { pace: 'auto' });
  await until(() => walks(r).some((t) => /first page warm \(site\/home/.test(t)));
  warmAt = Date.now();
  await heard(r, 1);
  const first = r.sent.find((x) => lead(x).do === 'play');
  assert.deepEqual(r.sent[0].steps, [{ do: 'prepare', frame: 'site/home' }], 'prepare alone, first');
  assert.ok(first.at >= warmAt - 20, 'the first play went after the warm answer');
  r.walk.stop(); r.c.close();
  const cold = rig({ answer: (cmd) => (lead(cmd).do === 'prepare' ? { ok: true, done: 1, ms: 1, visible: true, warm: false, state: { mode: 'canvas' } } : ok()) });
  cold.walk.start('wedding', [page('site/nope', 'One.')], { pace: 'auto' });
  await until(() => walks(cold).some((t) => /first page could not be warmed \(site\/nope\)/.test(t)));
  cold.walk.stop(); cold.c.close();
});

test('B136 play without device keeps the device in use: not sent again on a canvas that keeps it; a 0.47.0 canvas gets it each page', async () => {
  for (const version of ['0.47.1', '0.47.0']) {
    const r = rig({ version });
    r.walk.start('wedding', [page('site/home', 'One.'), page('site/about', 'Two.')], { pace: 'auto' });
    await heard(r, 1); await heard(r, 2);
    const ps = plays(r.sent);
    assert.equal(ps[0].device, 'fill', `${version}: the first page sets Fill Window`);
    assert.equal(ps[1].device, version === '0.47.1' ? undefined : 'fill', `${version}: the second page`);
    r.walk.stop(); r.c.close();
  }
});

test('B136 the grant at room start: --for 12h when the CLI\'s drive help has it (the 0.47.1 help line), else plain', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-0471-'));
  const pkg = path.join(home, 'repo', 'node_modules', '@marver-design', 'marver');
  fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: '0.47.0', bin: { marver: 'dist/cli.mjs' } }));
  fs.writeFileSync(path.join(pkg, 'dist', 'cli.mjs'), '');
  fs.mkdirSync(path.join(home, '.marver', 'running'), { recursive: true });
  fs.writeFileSync(path.join(home, '.marver', 'running', 'x.json'), JSON.stringify({ root: path.join(home, 'repo') }));
  const help = (out) => async () => ({ code: 0, out });
  const withFor = await findMarver({ home, appRoots: [], run: help('  allow <origin> [--hands] [--for 12h] | disallow <origin> | forget <origin> | allowed   the pages that may embed a canvas and drive it') });
  assert.equal(withFor.forFlag, true);
  const plain = await findMarver({ home, appRoots: [], run: help('  allow <origin> [--hands] | disallow <origin>   the pages that may embed a canvas') });
  assert.equal(plain.forFlag, false);
  fs.rmSync(home, { recursive: true, force: true });
});

// ---------- the review of B136 (Codex, 15 Dec): one test per P1, and the P2s ----------
test('review P1: CLI discovery never counts this repo\'s own installed Marver when told not to (a clean app install has 0.47.1)', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-0471-'));
  const install = (dir, version) => { const pkg = path.join(dir, 'node_modules', '@marver-design', 'marver'); fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true }); fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version, bin: { marver: 'dist/cli.mjs' } })); fs.writeFileSync(path.join(pkg, 'dist', 'cli.mjs'), ''); };
  install(path.join(home, 'canvas'), '0.47.0'); install(path.join(home, 'app'), '0.47.1');
  fs.mkdirSync(path.join(home, '.marver', 'running'), { recursive: true });
  fs.writeFileSync(path.join(home, '.marver', 'running', 'x.json'), JSON.stringify({ root: path.join(home, 'canvas') }));
  const run = async () => ({ code: 0, out: '$ marver drive [action]' });
  const withApp = await findMarver({ home, appRoots: [path.join(home, 'app')], run });
  assert.equal(withApp.version, '0.47.1', 'the newest wins when the app\'s own is looked at');
  const isolated = await findMarver({ home, appRoots: [], run });
  assert.equal(isolated.version, '0.47.0'); assert.equal(isolated.forFlag, false);
  fs.rmSync(home, { recursive: true, force: true });
});

test('review P1: moves after a reload wait behind one state read and go in their order; a failed read moves nothing', async () => {
  let readOk = true;
  const r = rig({ answer: (cmd) => (lead(cmd).do === 'state' ? (readOk ? { ok: true, done: 1, ms: 5, delay: 60, state: { mode: 'canvas' } } : { ok: false, done: 0, ms: 5, error: { code: 'failed', message: 'boom' } }) : ok()) });
  const reload = () => { r.c.report({ tab: TAB, client: 'c1', event: 'reloading' }, 'human'); r.c.report({ tab: TAB, client: 'c1', status: 'ready', version: '0.47.1', steps: DRIVE_STEPS, events: EVENTS }, 'human'); };
  reload();
  const a = r.c.drive([{ do: 'play', frame: 'site/home' }], { by: 'wedding' });
  const b = r.c.drive([{ do: 'play', frame: 'site/about' }], { by: 'wedding' });
  await Promise.all([a, b]);
  assert.deepEqual(r.sent.map((x) => lead(x).frame || lead(x).do), ['state', 'site/home', 'site/about'], 'one read, then the moves in order');
  readOk = false; reload();
  const c = await r.c.drive([{ do: 'play', frame: 'site/home' }], { by: 'wedding' });
  assert.equal(c.ok, false); assert.equal(c.error.code, 'not-read');
  assert.equal(lead(r.sent.at(-1)).do, 'state', 'the move was not sent');
  readOk = true;
  assert.equal((await r.c.drive([{ do: 'play', frame: 'site/home' }], { by: 'wedding' })).ok, true);
  assert.deepEqual(r.sent.slice(-2).map((x) => lead(x).do), ['state', 'play'], 'the next move reads again');
  r.c.close();
});

test('review P1: a canvas that reloads while a step waits for sight sends that step\'s page again before its line', async () => {
  let n = 0;
  const r = rig({ answer: (cmd) => (lead(cmd).do === 'play' ? ok({ visible: ++n > 1 }) : lead(cmd).do === 'state' ? { ok: true, done: 1, ms: 5, state: { mode: 'canvas' } } : ok()) });
  r.walk.start('wedding', [page('site/home', 'The home page.')], { pace: 'auto' });
  await until(() => walks(r).some((t) => /not in sight: the line waits/.test(t)));
  r.c.report({ tab: TAB, client: 'c1', event: 'reloading' }, 'human');
  await sleep(30);
  r.c.report({ tab: TAB, client: 'c1', status: 'ready', version: '0.47.1', steps: DRIVE_STEPS, events: EVENTS, state: { mode: 'canvas' } }, 'human');
  r.c.report({ tab: TAB, client: 'c1', event: 'visibility', visible: true, state: { mode: 'canvas' } }, 'human'); // the new document is in sight
  await until(() => r.issued.length === 1);
  const second = moves(r.sent)[1];
  assert.ok(second && second.at <= r.issued[0].at, 'the page went to the new document before the line');
  assert.ok(walks(r).some((t) => /the canvas loaded again, its page is sent again before the line/.test(t)));
  r.walk.stop(); r.c.close();
});

test('review P2: on a canvas that keeps the device, a phone frame names its own viewport and a slide starts from the canvas', async () => {
  const r = rig();
  r.walk.start('wedding', [page('site/home', 'One.'), page('app/phone-signup', 'Two.'), page('deck/02-slide', 'Three.')], { pace: 'auto' });
  await heard(r, 1); await heard(r, 2); await heard(r, 3);
  const ms = moves(r.sent).map((x) => x.steps);
  assert.deepEqual(ms[1], [{ do: 'play', frame: 'app/phone-signup', device: 'mobile' }]);
  assert.deepEqual(ms[2], [{ do: 'exit' }, { do: 'play', frame: 'deck/02-slide' }]);
  r.walk.stop(); r.c.close();
});

test('review P2: the device is followed through the command: a later play at the device the canvas started at keeps it', async () => {
  const r = rig({ state: { mode: 'prototype', device: 'fill', ui: { all: true } } });
  r.walk.start('wedding', [{ drive: [{ do: 'play', frame: 'site/home', device: 'laptop' }, { do: 'play', frame: 'site/about', device: 'fill' }], say: 'One.' }], { pace: 'auto' });
  await heard(r, 1);
  assert.deepEqual(moves(r.sent)[0].steps.filter((x) => x.do === 'play').map((x) => x.device), ['laptop', 'fill']);
  r.walk.stop(); r.c.close();
});

test('review P2: a device picked with a digit key (UI still hidden) leaves the UI to give back when the tour ends', async () => {
  const r = rig();
  r.walk.start('wedding', [page('site/home', 'One.', [{ do: 'ui', all: false }]), page('site/about', 'Two.')], { pace: 'auto' });
  await until(() => r.issued.length === 1);
  r.c.report({ tab: TAB, client: 'c1', event: 'ui', by: 'person', state: { mode: 'prototype', device: 'laptop', ui: { all: false } } }, 'human');
  r.walk.stop();
  await until(() => r.sent.some((x) => lead(x).do === 'ui' && lead(x).all === true));
  r.c.close();
});

test('review P2: a pause and continue while a step waits for sight still waits before its line', async () => {
  const r = rig({ answer: (cmd) => (lead(cmd).do === 'play' ? ok({ visible: false }) : ok()) });
  r.walk.start('wedding', [page('site/home', 'The home page.')], { pace: 'auto' });
  await until(() => walks(r).some((t) => /not in sight: the line waits/.test(t)));
  r.walk.control('pause', { by: 'human' }); r.walk.control('resume', { by: 'human' });
  await sleep(120);
  assert.equal(r.issued.length, 0, 'still not in sight: no line');
  r.c.report({ tab: TAB, client: 'c1', event: 'visibility', visible: true, state: { mode: 'prototype' } }, 'human');
  await until(() => r.issued.length === 1);
  r.walk.stop(); r.c.close();
});

test('review P2: a command\'s own answer frees a wait; another browser tab\'s events never do', async () => {
  const r = rig({ answer: (cmd) => (lead(cmd).do === 'play' ? ok({ visible: false }) : ok({ visible: true })) });
  await r.c.drive([{ do: 'play', frame: 'site/home' }], { by: 'wedding' });
  const seen = r.c.until(TAB, 'visible', 1500);
  r.c.report({ tab: TAB, client: 'c2', event: 'visibility', visible: true, state: {} }, 'human'); // a former controller's iframe
  await sleep(40);
  assert.equal(r.c.info(TAB).visible, false, 'not the executing tab: ignored');
  await r.c.drive([{ do: 'reset' }], { by: 'wedding' }); // its answer says visible
  assert.equal(await seen, true);
  r.c.close();
});

// ---------- B134: the stage lets go of a canvas off the stage for a minute (app/src/lib/keep.ts) ----------
test('B134 a canvas the stage unloaded and shows again: the move waits for its ready, reads where it is, then plays', async () => {
  const r = rig();
  r.c.report({ tab: TAB, client: 'c1', status: 'gone' }, 'human'); // the frame was removed (off the stage a minute)
  assert.equal(r.c.info(TAB).status, 'gone');
  const p = r.c.drive([{ do: 'play', frame: 'site/home' }], { by: 'wedding' });
  await sleep(60);
  assert.equal(r.sent.length, 0, 'nothing is sent to a frame that is still loading');
  // shown again: the app greets the new document once it is in (connecting), then it says ready
  r.c.report({ tab: TAB, client: 'c1', status: 'connecting' }, 'human');
  await sleep(30);
  assert.equal(r.sent.length, 0);
  r.c.report({ tab: TAB, client: 'c1', status: 'ready', version: '0.47.1', hands: true, steps: DRIVE_STEPS, events: EVENTS, state: { mode: 'canvas' } }, 'human');
  const a = await p;
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.deepEqual(r.sent.map((x) => lead(x).do), ['state', 'play'], 'its state is read first: the new document starts from its own first view');
  assert.ok(r.events.some((e) => /loaded again: reading where it is before moving it/.test(e.text)));
  r.c.close();
  // a canvas that never comes back: the move gives up after its wait, as not ready (the tour then shows it by address)
  const q = rig();
  q.ctx.returnWaitMs = 80;
  q.c.report({ tab: TAB, client: 'c1', status: 'gone' }, 'human');
  const keep = setInterval(() => {}, 20); // the server's wait does not hold the process open (unref): this test does
  const b = await q.c.drive([{ do: 'play', frame: 'site/home' }], { by: 'wedding' });
  clearInterval(keep);
  assert.equal(b.ok, false); assert.equal(b.error.code, 'not-ready');
  assert.equal(q.sent.length, 0);
  q.c.close();
});

test('B134 a walkthrough onto a canvas the stage had unloaded: greeted again, its state read, then the page played and the line said', async () => {
  const r = rig();
  r.c.report({ tab: TAB, client: 'c1', status: 'gone' }, 'human');
  r.walk.start('wedding', [page('site/home', 'The home page.'), page('site/about', 'About us.')], { pace: 'auto' });
  await sleep(80);
  assert.equal(r.sent.length, 0, 'the tour waits for the canvas, it does not fall back to its address');
  r.c.report({ tab: TAB, client: 'c1', status: 'connecting' }, 'human');
  r.c.report({ tab: TAB, client: 'c1', status: 'ready', version: '0.47.1', hands: true, steps: DRIVE_STEPS, events: EVENTS, state: { mode: 'canvas' } }, 'human');
  await heard(r, 1);
  const kinds = r.sent.map((x) => lead(x).do);
  assert.ok(kinds.indexOf('state') >= 0 && kinds.indexOf('state') < kinds.indexOf('play'), `read before the first play: ${kinds.join(', ')}`);
  assert.equal(plays(r.sent)[0].frame, 'site/home');
  assert.equal(r.issued[0].text, 'The home page.');
  assert.ok(!walks(r).some((t) => /by its address|fallback/i.test(t)), walks(r).join(' | '));
  await heard(r, 2);
  assert.deepEqual(plays(r.sent).map((x) => x.frame), ['site/home', 'site/about']);
  r.walk.stop(); r.c.close();
});

// ---------- B134 review (Codex): the unload and the lazy first load ----------
const readyAgain = (r, client = 'c1') => r.c.report({ tab: TAB, client, status: 'ready', version: '0.47.1', hands: true, steps: DRIVE_STEPS, events: EVENTS, state: { mode: 'canvas' } }, 'human');

test('B134 review P1: a canvas loaded for the first time by a walkthrough is waited for, every step sent (no fallback to its address)', async () => {
  const r = rig({ fresh: true });
  assert.equal(r.c.info(TAB).status, 'gone', 'never shown: the stage has not loaded it');
  r.walk.start('wedding', [page('site/home', 'The home page.', [{ do: 'ui', all: false }])], { pace: 'auto' });
  await sleep(100);
  assert.equal(r.sent.length, 0, 'its frame is mounting: nothing sent, nothing shown by address');
  r.c.report({ tab: TAB, client: 'c1', status: 'connecting' }, 'human');
  await sleep(30);
  readyAgain(r);
  await heard(r, 1);
  const steps = moves(r.sent).flatMap((x) => x.steps.map((s) => s.do));
  assert.ok(steps.includes('ui') && steps.includes('play'), `the ui step and the play went to the canvas: ${steps.join(', ')}`);
  assert.ok(!walks(r).some((t) => /address|fallback/i.test(t)), walks(r).join(' | '));
  r.walk.stop(); r.c.close();
});

test('B134 review P1: a tour paused on a canvas that is then unloaded plays its page again on the new document before the line', async () => {
  const r = rig();
  r.walk.start('wedding', [page('site/home', 'The home page.'), page('site/about', 'About us.')], { pace: 'auto' });
  await until(() => r.issued.length >= 1);
  assert.equal(plays(r.sent).length, 1);
  r.walk.control('pause', { by: 'human' });
  r.c.report({ tab: TAB, client: 'c1', status: 'gone' }, 'human'); // the frame went (or the page reloaded)
  r.c.report({ tab: TAB, client: 'c1', status: 'connecting' }, 'human');
  readyAgain(r);
  const before = r.sent.length;
  r.walk.control('resume', { by: 'human' });
  await until(() => r.issued.length >= 2);
  const after = r.sent.slice(before).map((x) => x.steps.find((s) => s.do === 'play')?.frame || lead(x).do);
  assert.equal(after[0], 'state', `the new document is read first: ${after.join(', ')}`);
  assert.equal(after[1], 'site/home', `its page is played again before its line: ${after.join(', ')}`);
  r.walk.stop(); r.c.close();
});

test('B134 review P2: the cold-boot wait holds through the greeting; a read keeps its short budget', async () => {
  const r = rig();
  r.ctx.connectWaitMs = 100; r.ctx.returnWaitMs = 2000;
  const keep = setInterval(() => {}, 20); // the server's waits do not hold the process open (unref)
  r.c.report({ tab: TAB, client: 'c1', status: 'gone' }, 'human');
  r.c.report({ tab: TAB, client: 'c1', status: 'connecting' }, 'human'); // its document is in: greeted, still booting
  const p = r.c.drive([{ do: 'play', frame: 'site/home' }], { by: 'wedding' });
  await sleep(300); // past the greeting's own short wait
  readyAgain(r);
  const a = await p;
  assert.equal(a.ok, true, `ready after the short wait, within the cold boot's: ${JSON.stringify(a.error)}`);
  // a read on a canvas still booting answers within its own short budget, never the cold boot's
  r.c.report({ tab: TAB, client: 'c1', status: 'gone' }, 'human');
  const t0 = Date.now();
  const b = await r.c.drive([{ do: 'state' }], { by: 'wedding', timeout: 1000 });
  assert.equal(b.ok, false); assert.ok(Date.now() - t0 < 800, `a read waited ${Date.now() - t0} ms`);
  clearInterval(keep); r.c.close();
});

test('B134 review P2: only the browser tab that executes speaks for the canvas; another tab\'s frame going changes nothing', async () => {
  const r = rig();
  readyAgain(r, 'c2'); // a second browser tab, the last to report: it executes
  r.c.report({ tab: TAB, client: 'c2', event: 'held', held: 'words', state: { held: 'words' } }, 'human');
  r.c.report({ tab: TAB, client: 'c2', event: 'visibility', visible: false }, 'human');
  r.c.report({ tab: TAB, client: 'c1', status: 'gone' }, 'human');
  const i = r.c.info(TAB);
  assert.equal(i.status, 'ready'); assert.equal(i.held, 'words'); assert.equal(i.visible, false);
  await r.c.drive([{ do: 'state' }], { by: 'wedding' });
  assert.ok(!r.events.some((e) => /loaded again: reading where it is/.test(e.text)), 'not marked reloaded');
  r.c.close();
});

test('B134 review P2: a canvas the stage let go of is still the one the room knows, before another local app', () => {
  const deck = { id: 'deck.url', kind: 'app', url: 'http://localhost:4896/' }, other = { id: 'other.url', kind: 'app', url: 'http://localhost:5173/' }, doc = { id: 'plan.md', kind: 'markdown' };
  const list = [deck, other, doc];
  const ctx = { config: { participants: [] }, names: {}, now: () => Date.now(), live: () => true, nameOf: (x) => x, bus: { emit() {}, clients: new Set(['tab']), recent: [], push() {} },
    artifacts: { list: () => list, find: (n) => list.find((a) => a.id === n) || null }, view: { get: () => ({ layout: { stage: 'full' }, stage: { tab: 'plan.md' } }) }, tasks: { list: () => [] } };
  const c = createCanvas(ctx);
  c.report({ tab: 'deck.url', client: 'c1', status: 'ready', version: '0.47.1', hands: true, steps: DRIVE_STEPS, events: EVENTS }, 'human');
  assert.equal(c.candidate().id, 'deck.url');
  c.report({ tab: 'deck.url', client: 'c1', status: 'gone' }, 'human');
  assert.equal(c.candidate().id, 'deck.url', 'unloaded, it is still the canvas');
  c.close();
});
