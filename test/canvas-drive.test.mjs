// B107: the stage drives an open Marver canvas by postMessage (Marver 0.47 agent drive) instead of reloading it per
// step. The iframe side is mocked here (no browser): the app's canvas.report brings the canvas's status, answers and
// the human's hand. Covered: the round trip, the room's own timer, the walkthrough speaking on ok+visible with no flat
// wait, its fallback to the address (timeout, refusal, no ready), a show-url step unchanged, held, the human's hand,
// the UI it hid coming back, the first slide warmed up, the room block, the action over HTTP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, checkSteps, fallbackUrl, frameOfDrive, describeSteps } from '../server/canvas.mjs';
import { createWalkthrough, frameOfStep } from '../server/walkthrough.mjs';
import { validateDirectives } from '../server/directives.mjs';
import { onClipIssued, onClipFate } from '../server/floor.mjs';
import { findMarver, allowOrigin, allowCanvases } from '../server/canvas-allow.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await sleep(5); } };
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
];
const CANVAS = { id: 'deck.url', kind: 'app', url: 'http://localhost:4870/?view=room#/b/whats-new' };
function room(extra = {}) {
  const events = []; const pushes = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Nic' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, payload) => pushes.push({ type, ...payload }), clients: new Set(['tab']), recent: [] },
    chatPost: (m) => m, artifacts: { list: () => [CANVAS], find: (n) => (n === CANVAS.id ? CANVAS : null) }, view: { get: () => ({ stage: { tab: 'deck.url' } }) },
    inject() {}, sysItem: (x) => x, paintMs: 0, clipWaitMs: 3000, floorWaitMs: 300,
    returnWaitMs: 50, // B134: a canvas on the stage that has not said a word yet is waited for (10 s in a room); briefly here
    ...extra,
  };
  return { ctx, events, pushes };
}
const drives = (pushes) => pushes.filter((p) => p.type === 'canvas' && p.drive);

// ---------- the pieces ----------
test('drive steps: checked whole; a slide is read from its frame; the address of a frame for the fallback', () => {
  assert.deepEqual(checkSteps([{ do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }]), []);
  assert.match(checkSteps([])[0], /1 to 12/);
  assert.match(checkSteps([{ do: 'fly' }])[0], /must be one of/);
  assert.match(checkSteps([{ do: 'state' }, { do: 'next' }])[0], /alone/);
  assert.deepEqual(frameOfDrive([{ do: 'ui', all: false }, { do: 'play', frame: 'deck/06-price' }]), { deck: 'deck', slide: 6, frame: 'deck/06-price' });
  assert.deepEqual(frameOfStep({ drive: [{ do: 'go', frame: 'deck/06b-why' }] }), { deck: 'deck', slide: 6, frame: 'deck/06b-why' });
  assert.equal(fallbackUrl([{ do: 'play', frame: 'deck/06-price' }], CANVAS.url), 'http://localhost:4870/?view=room#/f/deck/06-price');
  assert.equal(fallbackUrl([{ do: 'go', label: '6' }], CANVAS.url), null, 'a label has no address');
  assert.equal(describeSteps([{ do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }, { do: 'ui', all: false }]), 'play deck/06-price, spotlight price, ui hidden');
  // the room block takes a drive in a step, strictly
  const d = validateDirectives({ steps: [{ drive: [{ do: 'play', frame: 'deck/01-cover' }], say: 'Hi.' }] }, []);
  assert.deepEqual(d.plan[0].drive, [{ do: 'play', frame: 'deck/01-cover' }]);
  const problems = [];
  assert.equal(validateDirectives({ steps: [{ drive: [{ do: 'bogus' }], say: 'x' }] }, problems), null);
  assert.match(problems.join(), /steps\[0\]\.drive\[0\]\.do/);
});

test('the round trip: a command goes to the app, its answer comes back; nothing is sent before the canvas is ready', async () => {
  const r = room(); const c = createCanvas(r.ctx);
  const early = await c.drive([{ do: 'next' }]);
  assert.equal(early.ok, false); assert.equal(early.error.code, 'not-ready'); assert.equal(drives(r.pushes).length, 0);
  c.report({ tab: 'deck.url', status: 'none' }, 'human');
  assert.equal((await c.drive([{ do: 'next' }])).error.code, 'no-drive', 'an older Marver never answered hello');
  c.report({ tab: 'deck.url', status: 'refused', origin: 'http://localhost:4477' }, 'human');
  assert.equal((await c.drive([{ do: 'next' }])).error.code, 'refused');
  c.report({ tab: 'deck.url', status: 'ready', version: '0.47.0', hands: true, state: { board: 'whats-new', mode: 'canvas' } }, 'human');
  assert.ok(r.events.some((e) => e.tag === 'CANVAS' && /ready to be driven \(Marver 0\.47\.0, hands\)/.test(e.text)));
  const p = c.drive([{ do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }], { by: 'fable', timeout: 3000 });
  const sent = drives(r.pushes)[0].drive;
  assert.equal(sent.tab, 'deck.url');
  assert.deepEqual(sent.cmd.steps, [{ do: 'play', frame: 'deck/06-price' }, { do: 'spotlight', on: 'price' }]);
  assert.equal(sent.cmd.marver, 'drive'); assert.equal(sent.cmd.v, 1); assert.equal(sent.cmd.timeout, 3000);
  assert.deepEqual(c.report({ tab: 'deck.url', answer: { id: sent.cmd.id, ok: true, done: 2, ms: 140, visible: true, state: { mode: 'slides', slide: { n: 6, of: 15, label: '6' } } } }).known, true);
  const a = await p;
  assert.equal(a.ok, true); assert.equal(a.visible, true); assert.equal(a.ms, 140); assert.equal(a.tab, 'deck.url');
  assert.deepEqual(c.status().canvases[0].state.slide, { n: 6, of: 15, label: '6' });
  assert.equal(c.report({ tab: 'deck.url', answer: { id: sent.cmd.id, ok: true } }).known, false, 'an answer comes once');
  assert.ok(r.events.some((e) => e.tag === 'CANVAS' && /Alpha drove deck\.url: play deck\/06-price, spotlight price -> on screen, 140 ms/.test(e.text)));
  // the `if` of a read state goes with the command
  c.drive([{ do: 'next' }], { unless: { page: 'p1', place: 3 } });
  assert.deepEqual(drives(r.pushes)[1].drive.cmd.if, { page: 'p1', place: 3 });
  c.report({ tab: 'deck.url', status: 'gone' });
  assert.equal((await c.drive([{ do: 'next' }])).error.code, 'not-ready', 'off the stage');
  c.close();
});

test('a canvas being greeted gets a few seconds to say ready; one that reloads itself ends what it had pending', async () => {
  const r = room(); const c = createCanvas(r.ctx);
  c.report({ tab: 'deck.url', status: 'connecting' });
  const p = c.drive([{ do: 'next' }]);
  await sleep(30); assert.equal(drives(r.pushes).length, 0, 'not sent while it is greeted');
  c.report({ tab: 'deck.url', status: 'ready', version: '0.47.0' });
  await until(() => drives(r.pushes).length === 1);
  const pending = c.drive([{ do: 'back' }]);
  c.report({ tab: 'deck.url', answer: { id: drives(r.pushes)[0].drive.cmd.id, ok: true, visible: true } });
  assert.equal((await p).ok, true);
  c.report({ tab: 'deck.url', status: 'connecting' }); // a cold Vite boot reloads the page
  assert.equal((await pending).error.code, 'no-page');
  assert.ok(r.events.some((e) => /reloaded: greeting it again/.test(e.text)));
  c.close();
});

test('a canvas that never answers: the room\'s own timer ends it about a second past the command\'s timeout', async () => {
  const r = room(); const c = createCanvas(r.ctx);
  c.report({ tab: 'deck.url', status: 'ready', version: '0.47.0' });
  const t0 = Date.now();
  const a = await c.drive([{ do: 'next' }], { timeout: 100 });
  assert.equal(a.ok, false); assert.equal(a.error.code, 'no-answer');
  assert.ok(Date.now() - t0 >= 1000 && Date.now() - t0 < 2500, `${Date.now() - t0} ms`);
  // the tab leaving the stage ends what it had pending
  const p = c.drive([{ do: 'next' }], { timeout: 5000 });
  c.report({ tab: 'deck.url', status: 'gone' });
  assert.equal((await p).error.code, 'no-page');
});

test('the human wins: after his move an agent\'s drive is refused for 20 s, unless he spoke since; reads always pass', async () => {
  const r = room(); const c = createCanvas(r.ctx);
  c.report({ tab: 'deck.url', status: 'ready', version: '0.47.0' });
  c.report({ tab: 'deck.url', hand: 'press', state: { mode: 'slides' } }); // (B131: a wheel holds for a moment only, test/b131-tour-claim.test.mjs)
  assert.ok(r.events.some((e) => /Nic moved the canvas in deck\.url \(press\)/.test(e.text)));
  assert.equal((await c.drive([{ do: 'next' }], { humanWins: true })).error.code, 'hand');
  const read = c.drive([{ do: 'state' }], { humanWins: true });
  assert.equal(drives(r.pushes).length, 1, 'a read goes through');
  c.report({ tab: 'deck.url', answer: { id: drives(r.pushes)[0].drive.cmd.id, ok: true, state: {} } }); await read;
  r.ctx.lastHuman = { at: Date.now() + 5, text: 'show me the price' };
  c.drive([{ do: 'next' }], { humanWins: true });
  assert.equal(drives(r.pushes).length, 2, 'he asked after his move');
  c.close();
});

test('a refused hello: the room allows its own loopback origin once, then asks for another hello', async () => {
  const asked = [];
  const r = room(); const c = createCanvas(r.ctx, { allow: async (o) => { asked.push(o); return { ok: true }; } });
  c.report({ tab: 'deck.url', status: 'refused', origin: 'http://localhost:4477' });
  c.report({ tab: 'deck.url', status: 'refused', origin: 'http://localhost:4477' });
  c.report({ tab: 'deck.url', status: 'refused', origin: 'https://evil.example' });
  await until(() => r.pushes.some((p) => p.type === 'canvas' && p.hello === 'deck.url'));
  assert.deepEqual(asked, ['http://localhost:4477'], 'once per origin, loopback only');
  const no = room(); const c2 = createCanvas(no.ctx, { allow: async () => ({ ok: false, final: true, why: 'disallowed' }) });
  c2.report({ tab: 'deck.url', status: 'refused', origin: 'http://127.0.0.1:4477' });
  await until(() => no.events.some((e) => /the human said no to it in Marver before/.test(e.text)));
  assert.equal(no.pushes.some((p) => p.hello), false, 'a no stays a no');
});

test('allow: exit 0 allowed, exit 1 final (Nic said no before), no CLI found is said; --for 12h only when the CLI has it', async () => {
  const marver = { cli: '/x/cli.mjs', version: '0.47.0', root: '/x', forFlag: false }; const calls = [];
  const run = (code) => async (cmd, args) => { calls.push(args); return { code, out: code === 1 ? 'disallowed before: allow --again' : '' }; };
  assert.deepEqual(await allowOrigin('http://localhost:4600', { marver, run: run(0) }), { ok: true, version: '0.47.0' });
  assert.deepEqual(calls[0], ['/x/cli.mjs', 'drive', 'allow', 'http://localhost:4600', '--hands']);
  await allowOrigin('http://localhost:4600', { marver: { ...marver, version: '0.47.1', forFlag: true }, run: run(0) });
  assert.deepEqual(calls[1], ['/x/cli.mjs', 'drive', 'allow', 'http://localhost:4600', '--hands', '--for', '12h']);
  const no = await allowOrigin('http://localhost:4600', { marver, run: run(1) });
  assert.equal(no.ok, false); assert.equal(no.final, true);
  assert.match((await allowOrigin('http://localhost:4600', { marver: null })).why, /no Marver with drive/);
  // which CLI has drive: its version, else what its own `drive --help` says (a release candidate calls itself 0.46.1)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-marver-'));
  const pkg = path.join(home, 'canvas', 'node_modules', '@marver-design', 'marver');
  fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true }); fs.writeFileSync(path.join(pkg, 'dist', 'cli.mjs'), '');
  fs.mkdirSync(path.join(home, '.marver', 'running'), { recursive: true });
  fs.writeFileSync(path.join(home, '.marver', 'running', 'slot-1.json'), JSON.stringify({ root: path.join(home, 'canvas') }));
  const help = (out) => async (cmd, args) => (args.includes('--help') ? { code: 0, out } : { code: 0, out: '' });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: '0.46.1', bin: { marver: 'dist/cli.mjs' } }));
  assert.equal(await findMarver({ home, appRoots: [], run: help('marver/0.46.1\n\nUsage:\n  $ marver <command> [options]') }), null, 'a 0.46 without drive');
  const rc = await findMarver({ home, appRoots: [], run: help('marver/0.46.1\n\nUsage:\n  $ marver drive [action] [...args]\n  --page <page>') });
  assert.equal(rc.cli, path.join(pkg, 'dist', 'cli.mjs')); assert.equal(rc.forFlag, false);
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: '0.47.0', bin: { marver: 'dist/cli.mjs' } }));
  const rel = await findMarver({ home, appRoots: [], run: help('$ marver drive [action]\n  --for <time>  how long the allow lasts') });
  assert.equal(rel.version, '0.47.0'); assert.equal(rel.forFlag, true);
  fs.rmSync(home, { recursive: true, force: true });
});

test('conn-live start allows both of its own origins with --hands (without it, click and type answer no-hands)', async () => {
  const r = room(); const c = createCanvas(r.ctx); r.ctx.canvas = c; r.ctx.port = 4612;
  const calls = [];
  const out = await allowCanvases(r.ctx, { find: async () => ({ cli: '/m/cli.mjs', version: '0.47.0', root: '/m', forFlag: false }), run: async (cmd, args) => { calls.push(args); return { code: 0, out: '' }; } });
  assert.deepEqual(out.map((x) => x.ok), [true, true]);
  assert.deepEqual(calls.map((a) => a.slice(1)), [['drive', 'allow', 'http://localhost:4612', '--hands'], ['drive', 'allow', 'http://127.0.0.1:4612', '--hands']]);
  assert.deepEqual(c.status().allowed, { 'http://localhost:4612': 'allowed', 'http://127.0.0.1:4612': 'allowed' });
  assert.ok(r.events.some((e) => /may drive local canvases \(Marver 0\.47\.0, hands\)/.test(e.text)));
  assert.equal(typeof r.ctx.canvasAllow, 'function', 'a canvas that refuses later can still be allowed');
  // none found: said, and the refusals that follow still try
  const r2 = room(); r2.ctx.canvas = createCanvas(r2.ctx); r2.ctx.port = 4613;
  assert.deepEqual(await allowCanvases(r2.ctx, { find: async () => null }), []);
  assert.ok(r2.events.some((e) => /no Marver with drive found/.test(e.text)));
});

// ---------- the walkthrough ----------
function player(r, answer) {
  const issued = []; const shown = []; const sent = []; let n = 0;
  const deps = {
    render: async () => { await sleep(2); return `/audio/say-${++n}.mp3`; },
    clone: async (url) => `${url}-again-${++n}`,
    issue: (by, text, url) => { issued.push({ text, url, at: Date.now() }); onClipIssued(r.ctx, by, url); },
    show: async (by, s) => { shown.push(s); return { ok: true }; },
    drive: async (by, steps, o) => { const rec = { steps, o, at: Date.now() }; sent.push(rec); return answer(steps, o, rec); },
    canvasOf: () => ({ id: 'deck.url', url: CANVAS.url }),
  };
  r.ctx.walk = createWalkthrough(r.ctx, deps);
  return { issued, shown, sent, walk: r.ctx.walk };
}
const played = async (r, issued, k) => { await until(() => issued.length >= k); onClipFate(r.ctx, issued[k - 1].url, 'played'); };
const OK = { ok: true, visible: true, tab: 'deck.url', state: { ui: { all: false } } };
const DECK = [
  { drive: [{ do: 'ui', all: false }, { do: 'play', frame: 'deck/01-cover' }], say: 'Here is what is new.' },
  { drive: [{ do: 'play', frame: 'deck/02-price' }, { do: 'spotlight', on: 'price' }], say: 'The price.' },
  { drive: [{ do: 'exit' }, { do: 'ui', all: true }], say: 'Back on the board.' },
];

test('a driven step speaks as soon as the canvas says it is on screen: no flat wait, the slide numbers come from the frames', async () => {
  const r = room({ paintMs: 5000 }); // a flat wait would show
  const { issued, shown, sent, walk } = player(r, (steps) => (steps[0].do === 'prepare' ? { ok: true, visible: true, tab: 'deck.url' } : OK));
  const t0 = Date.now();
  const w = walk.start('fable', DECK, { slides: 15 });
  await until(() => issued.length === 1);
  assert.ok(Date.now() - t0 < 1000, 'no 5 s paint wait for a driven step');
  const moves = sent.filter((x) => x.steps[0].do !== 'prepare');
  assert.deepEqual(moves[0].steps, DECK[0].drive);
  assert.ok(moves[0].at <= issued[0].at, 'the slide is asked for before its line');
  assert.equal(moves[0].o.timeout, 8000, 'a tour step has its own bound');
  // warm-up: the first slide is prepared at the start, the next while a line plays
  assert.deepEqual(sent[0].steps, [{ do: 'prepare', frame: 'deck/01-cover' }]);
  assert.ok(sent.some((x) => x.steps[0].do === 'prepare' && x.steps[0].frame === 'deck/02-price'));
  assert.equal(walk.state().slide, 1); assert.equal(walk.state().slides, 15); assert.match(walk.state().step.drive, /play deck\/01-cover/);
  await played(r, issued, 1); await played(r, issued, 2); await played(r, issued, 3);
  await w.done;
  assert.equal(shown.length, 0, 'nothing shown by address');
  assert.equal(sent.filter((x) => x.steps.some((s) => s.do === 'ui' && s.all === true)).length, 1, 'the tour gave the UI back itself: no second ui');
});

test('a driven step that does not land falls back to the address, and the tour goes on', async () => {
  for (const code of ['no-answer', 'refused', 'no-drive', 'not-ready', 'missing']) {
    const r = room({ paintMs: 0 });
    const { issued, shown, walk } = player(r, (steps) => (steps[0].do === 'prepare' ? { ok: false, error: { code } } : { ok: false, error: { code, message: 'x' }, tab: 'deck.url' }));
    const w = walk.start('fable', DECK.slice(0, 2));
    await played(r, issued, 1);
    assert.deepEqual(shown[0], { url: 'http://localhost:4870/?view=room#/f/deck/01-cover', tab: 'deck.url' }, code);
    await played(r, issued, 2);
    await w.done;
    assert.equal(walk.last().status, 'done', code);
    assert.ok(r.events.some((e) => e.tag === 'WALK' && e.text.includes(`did not land it (${code}`) && /shown by its address/.test(e.text)), code);
  }
  // an explicit show is the fallback as written
  const r = room(); const { issued, shown, walk } = player(r, () => ({ ok: false, error: { code: 'no-answer' } }));
  const own = { url: 'http://localhost:4870/#/f/deck/01-cover', tab: 'deck.url' };
  const w = walk.start('fable', [{ drive: [{ do: 'go', label: '1' }], show: own, say: 'One.' }]);
  await played(r, issued, 1); await w.done;
  assert.deepEqual(shown, [own]);
});

test('a show-url step still works, with its paint wait', async () => {
  const r = room({ paintMs: 150 }); const { issued, shown, sent, walk } = player(r, () => OK);
  const t0 = Date.now();
  const w = walk.start('fable', [{ show: { url: 'http://localhost:4870/#/f/deck/01-cover', tab: 'deck.url' }, say: 'One.' }]);
  await until(() => issued.length === 1);
  assert.ok(Date.now() - t0 >= 140, 'painted first');
  assert.equal(shown.length, 1); assert.equal(sent.length, 0, 'no drive for an address step');
  assert.equal(walk.state().slide, 1);
  onClipFate(r.ctx, issued[0].url, 'played'); await w.done;
});

test('held: no move while he types, the state is read about once a second, then the step goes once', async () => {
  const r = room({ heldPollMs: 30 }); let reads = 0;
  const { issued, sent, walk } = player(r, (steps) => {
    if (steps[0].do === 'prepare') return { ok: true };
    if (steps[0].do === 'state') { reads += 1; return { ok: true, state: { held: reads < 3 ? 'words' : null } }; }
    return sent.filter((x) => x.steps[0].do === 'play').length === 1 ? { ok: false, error: { code: 'held' }, tab: 'deck.url' } : OK;
  });
  const w = walk.start('fable', [{ drive: [{ do: 'play', frame: 'deck/01-cover' }], say: 'One.' }]);
  await played(r, issued, 1); await w.done;
  assert.equal(reads, 3);
  assert.equal(sent.filter((x) => x.steps[0].do === 'play').length, 2, 'sent again once, after it cleared');
  // still held past the bound: the tour pauses on the step
  const r2 = room({ heldPollMs: 10, heldMs: 60 });
  const p2 = player(r2, (steps) => (steps[0].do === 'state' ? { ok: true, state: { held: 'words' } } : { ok: false, error: { code: 'held' } }));
  p2.walk.start('fable', [{ drive: [{ do: 'play', frame: 'deck/01-cover' }], say: 'One.' }]);
  await until(() => p2.walk.state()?.status === 'paused');
  assert.match(p2.walk.state().why, /typing on the canvas/);
  p2.walk.stop();
});

test('the human wins: his hand on the canvas pauses the tour at once; interrupted pauses it; brought-back UI is never hidden again', async () => {
  const r = room(); let ui = false;
  const { issued, sent, walk } = player(r, (steps) => ({ ok: true, visible: true, tab: 'deck.url', state: { ui: { all: ui } } }));
  walk.start('fable', [...DECK.slice(0, 2), { drive: [{ do: 'ui', all: false }, { do: 'play', frame: 'deck/03-team' }], say: 'Three.' }]);
  await until(() => issued.length === 1);
  ui = true; // his Esc brought the UI back
  walk.onCanvasHand('deck.url', 'key', { ui: { all: true } });
  assert.equal(walk.state().status, 'paused'); assert.match(walk.state().why, /moved the canvas \(key\)/);
  assert.ok(r.pushes.some((p) => p.type === 'walkthrough' && p.cancel === issued[0].url), 'the line playing stops');
  walk.control('resume', { by: 'human' });
  await played(r, issued, 2); await played(r, issued, 3); // its line again (he never heard it whole), then slide 2
  await until(() => issued.length === 4);
  const third = sent.filter((x) => x.steps.some((s) => s.frame === 'deck/03-team') && x.steps[0].do !== 'prepare').pop();
  assert.deepEqual(third.steps, [{ do: 'play', frame: 'deck/03-team' }], 'ui all:false dropped once he brought it back');
  await played(r, issued, 4);
  // a hand on a canvas the tour never drove changes nothing
  const r2 = room(); const p2 = player(r2, () => OK);
  p2.walk.start('fable', [{ say: 'Just words.' }]);
  await until(() => p2.issued.length === 1);
  p2.walk.onCanvasHand('deck.url', 'press', {});
  assert.equal(p2.walk.state().status, 'playing');
  onClipFate(r2.ctx, p2.issued[0].url, 'played');
  // interrupted (his move came while the command ran): paused on that step
  const r3 = room(); const p3 = player(r3, (steps) => (steps[0].do === 'prepare' ? { ok: true } : { ok: false, error: { code: 'interrupted', input: 'press' }, tab: 'deck.url' }));
  p3.walk.start('fable', DECK.slice(0, 2));
  await until(() => p3.walk.state()?.status === 'paused');
  assert.equal(p3.issued.length, 0, 'nothing said over his move'); p3.walk.stop();
});

test('a tour stopped with the UI hidden gives it back', async () => {
  const r = room(); const { issued, sent, walk } = player(r, () => OK);
  const w = walk.start('fable', DECK.slice(0, 2));
  await until(() => issued.length === 1);
  walk.control('stop', { by: 'human' });
  await w.done;
  await until(() => sent.some((x) => x.steps.length === 1 && x.steps[0].do === 'ui' && x.steps[0].all === true));
});

// ---------- review r1 (Codex): one test per P1, and the P2s the server owns ----------
const DOC = { id: 'notes.md', kind: 'markdown', url: '/artifacts/notes.md' };
const OTHER = { id: 'other.url', kind: 'app', url: 'http://localhost:4900/' };
function stageRoom(view, list = [CANVAS, OTHER, DOC]) {
  const r = room({ artifacts: { list: () => list, find: (n) => list.find((a) => a.id === n) || null }, view: { get: () => view } });
  return r;
}

test('P1 a hidden canvas is never moved: only the one he sees, else no-canvas; a named one off stage is off-stage', async () => {
  // a doc on stage, two canvases kept mounted behind it (StageCard keeps app iframes), both ready
  const r = stageRoom({ layout: { stage: 'open' }, stage: { tab: 'notes.md' } }); const c = createCanvas(r.ctx);
  for (const tab of ['deck.url', 'other.url']) c.report({ tab, status: 'ready', version: '0.47.0', steps: ['play', 'next', 'prepare', 'state', 'ui'] });
  const none = await c.drive([{ do: 'next' }]);
  assert.equal(none.error.code, 'no-canvas'); assert.equal(drives(r.pushes).length, 0);
  assert.equal((await c.drive([{ do: 'next' }], { tab: 'deck.url' })).error.code, 'off-stage');
  assert.equal(drives(r.pushes).length, 0, 'nothing sent to a canvas he does not see');
  // a prepare (it moves nothing) may warm a hidden canvas
  c.drive([{ do: 'prepare', frame: 'deck/01-cover' }], { tab: 'deck.url' });
  assert.equal(drives(r.pushes).length, 1);
  // the one beside the doc is the one he sees
  const r2 = stageRoom({ layout: { stage: 'open' }, stage: { tab: 'notes.md', beside: 'other.url' } }); const c2 = createCanvas(r2.ctx);
  for (const tab of ['deck.url', 'other.url']) c2.report({ tab, status: 'ready', version: '0.47.0' });
  c2.drive([{ do: 'next' }]);
  assert.equal(drives(r2.pushes)[0].drive.tab, 'other.url');
  // the stage hidden: nothing is seen
  const r3 = stageRoom({ layout: { stage: 'hidden' }, stage: { tab: 'deck.url' } }); const c3 = createCanvas(r3.ctx);
  c3.report({ tab: 'deck.url', status: 'ready' });
  assert.equal((await c3.drive([{ do: 'next' }])).error.code, 'no-canvas');
  // a tour on a hidden ready canvas brings it on stage first (a show, same rules), then drives it
  const view = { layout: { stage: 'open' }, stage: { tab: 'notes.md' } };
  const r4 = stageRoom(view); const c4 = createCanvas(r4.ctx); c4.report({ tab: 'deck.url', status: 'ready' });
  const shown = []; const issued = [];
  r4.ctx.walk = createWalkthrough(r4.ctx, {
    render: async () => '/a.mp3', clone: async (u) => u, issue: (by, text, url) => { issued.push(url); onClipIssued(r4.ctx, by, url); },
    show: async (by, s) => { shown.push(s); view.stage = { tab: typeof s === 'string' ? s : s.tab }; return { ok: true, applied: true }; },
    drive: (by, steps, o) => { const p = c4.drive(steps, { ...o, by }); setTimeout(() => { const d = drives(r4.pushes).pop(); if (d) c4.report({ tab: d.drive.tab, answer: { id: d.drive.cmd.id, ok: true, visible: true } }); }, 5); return p; },
    canvasOf: (t) => c4.candidate(t),
  });
  r4.ctx.walk.start('fable', [{ drive: [{ do: 'play', frame: 'deck/01-cover' }], say: 'One.' }]);
  await until(() => issued.length === 1);
  assert.deepEqual(shown, ['deck.url'], 'focused, never moved by address');
  assert.ok(drives(r4.pushes).some((d) => d.drive.tab === 'deck.url' && d.drive.cmd.steps[0].do === 'play'));
  r4.ctx.walk.stop();
});

test('P1 a background answer nobody asked to see never moves his canvas: its step is offered by address', async () => {
  const r = room(); const { issued, shown, sent, walk } = player(r, () => OK);
  const w = walk.start('fable', [{ drive: [{ do: 'next' }], say: 'Next.' }], { asked: false });
  await played(r, issued, 1); await w.done;
  assert.equal(sent.filter((x) => x.steps[0].do !== 'prepare').length, 0, 'no move sent');
  assert.equal(shown.length, 0, 'next has no address to offer');
  const r2 = room(); const asked = []; // a step with a frame: offered, as a show not asked for
  r2.ctx.walk = createWalkthrough(r2.ctx, { render: async () => '/b.mp3', clone: async (u) => u, issue: (by, t, url) => onClipIssued(r2.ctx, by, url), show: async (by, s, o) => { asked.push(o.asked); return { ok: false }; }, drive: async () => { throw new Error('must not drive'); }, canvasOf: () => ({ id: 'deck.url', url: CANVAS.url }) });
  r2.ctx.walk.start('fable', [{ drive: [{ do: 'play', frame: 'deck/01-cover' }] }], { asked: false });
  await until(() => asked.length === 1);
  assert.deepEqual(asked, [false], 'a show not asked for: a suggestion or a link, by the show rules');
  r2.ctx.walk.stop();
});

test('P1 a voiceless agent\'s drive refused for his input (hand, held, interrupted) shows nothing over his work', async () => {
  const { playDirectives } = await import('../server/directives.mjs');
  for (const code of ['hand', 'held', 'interrupted']) {
    const moved = [];
    const r = room({ canvas: { candidate: () => ({ id: 'deck.url', url: CANVAS.url }), drive: async () => ({ ok: false, error: { code, message: 'his' }, tab: 'deck.url' }) } });
    r.ctx.config.participants.push({ id: 'neon', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity' });
    r.ctx.artifacts.moveUrl = async (...a) => { moved.push(a); return { artifact: CANVAS }; };
    r.ctx.view.change = async (...a) => { moved.push(a); return { applied: true }; };
    const out = await playDirectives(r.ctx, 'neon', { plan: [{ drive: [{ do: 'play', frame: 'deck/02-price' }] }] }, { asked: true, answers: null });
    assert.equal(out.shown, 0, code); assert.deepEqual(moved, [], `${code}: no address shown over his move`);
    assert.ok(r.events.some((e) => /drive held back/.test(e.text)), code);
  }
  // an unavailable driver still falls back to the address
  const moved = [];
  const r = room({ canvas: { candidate: () => ({ id: 'deck.url', url: CANVAS.url }), drive: async () => ({ ok: false, error: { code: 'no-drive' }, tab: 'deck.url' }) } });
  r.ctx.config.participants.push({ id: 'neon', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity' });
  r.ctx.artifacts = { list: () => [{ ...CANVAS, kind: 'app' }], find: () => CANVAS, moveUrl: async (...a) => { moved.push(a[1]); return { artifact: CANVAS }; } };
  r.ctx.view.change = async () => ({ applied: true });
  await playDirectives(r.ctx, 'neon', { plan: [{ drive: [{ do: 'play', frame: 'deck/02-price' }] }] }, { asked: true, answers: null });
  assert.deepEqual(moved, ['http://localhost:4870/?view=room#/f/deck/02-price']);
});

test('P1 a resumed line never sends its step again (two nexts, a second click); after his own move it does', async () => {
  const r = room(); const { issued, sent, walk } = player(r, () => OK);
  const w = walk.start('fable', [{ drive: [{ do: 'next' }], say: 'The next one.' }, { say: 'Done.' }]);
  await until(() => issued.length === 1);
  walk.control('pause', { by: 'human' }); // his question
  walk.control('resume', { by: 'human' });
  await until(() => issued.length === 2); // the line again
  assert.equal(sent.filter((x) => x.steps[0].do === 'next').length, 1, 'next sent once');
  walk.onCanvasHand('deck.url', 'press', {}); // now he moved the canvas himself
  walk.control('resume', { by: 'human' });
  await until(() => issued.length === 3);
  assert.equal(sent.filter((x) => x.steps[0].do === 'next').length, 2, 'his move: the step shows its slide again');
  walk.stop(); await w.done;
});

test('P1 a stopped tour never moves the canvas later: a command waiting for the canvas to be ready is called off', async () => {
  const r = room(); const c = createCanvas(r.ctx);
  c.report({ tab: 'deck.url', status: 'connecting' });
  const issued = [];
  r.ctx.walk = createWalkthrough(r.ctx, { render: async () => '/c.mp3', clone: async (u) => u, issue: (by, t, url) => { issued.push(url); onClipIssued(r.ctx, by, url); }, show: async () => ({ ok: true }),
    drive: (by, steps, o) => c.drive(steps, { ...o, by }), canvasOf: (t) => c.candidate(t) });
  const w = r.ctx.walk.start('fable', [{ drive: [{ do: 'next' }], say: 'Next.' }]);
  await sleep(30);
  r.ctx.walk.stop(); await w.done;
  c.report({ tab: 'deck.url', status: 'ready', version: '0.47.0' });
  await sleep(30);
  assert.equal(drives(r.pushes).filter((d) => d.drive.cmd.steps[0].do === 'next').length, 0, 'the stopped tour\'s next never went');
  assert.equal(issued.length, 0);
  c.close();
});

test('P2 the fallback stays on the canvas the step started on; one browser tab executes; unsupported steps; greetings refused during an allow', async () => {
  // pinned: the human switched to another canvas while the command ran
  const view = { layout: { stage: 'open' }, stage: { tab: 'deck.url' } };
  const r = stageRoom(view); const shown = [];
  const { walk, issued } = (() => {
    const iss = [];
    r.ctx.walk = createWalkthrough(r.ctx, { render: async () => '/d.mp3', clone: async (u) => u, issue: (by, t, url) => { iss.push(url); onClipIssued(r.ctx, by, url); }, show: async (by, s) => { shown.push(s); return { ok: true }; },
      drive: async (by, steps) => { if (steps[0].do === 'prepare') return { ok: true }; view.stage = { tab: 'other.url' }; return { ok: false, error: { code: 'no-answer' }, tab: 'deck.url', url: CANVAS.url }; },
      canvasOf: (t) => (t ? { id: t, url: t === 'deck.url' ? CANVAS.url : OTHER.url } : view.stage.tab === 'deck.url' ? { id: 'deck.url', url: CANVAS.url } : { id: 'other.url', url: OTHER.url }) });
    return { walk: r.ctx.walk, issued: iss };
  })();
  walk.start('fable', [{ drive: [{ do: 'play', frame: 'deck/02-price' }], say: 'Price.' }]);
  await until(() => issued.length === 1);
  assert.deepEqual(shown[0], { url: 'http://localhost:4870/?view=room#/f/deck/02-price', tab: 'deck.url' });
  walk.stop();
  // one executor: the controlling browser tab, else the last that reported
  const r2 = room({ control: { owner: () => 'tab-b' } }); const c2 = createCanvas(r2.ctx);
  c2.report({ tab: 'deck.url', status: 'ready', client: 'tab-a' });
  c2.report({ tab: 'deck.url', status: 'ready', client: 'tab-b' });
  c2.report({ tab: 'deck.url', status: 'none', client: 'tab-a' }); // another tab's word never changes the controller's
  c2.drive([{ do: 'next' }]);
  assert.equal(drives(r2.pushes)[0].drive.client, 'tab-b');
  // a step the canvas does not list in ready.steps, and a ready with no play at all
  c2.report({ tab: 'deck.url', status: 'ready', client: 'tab-b', steps: ['play', 'next'] });
  assert.equal((await c2.drive([{ do: 'click', on: 'buy' }])).error.code, 'unsupported');
  c2.report({ tab: 'deck.url', status: 'ready', client: 'tab-b', steps: ['state'] });
  assert.equal(c2.status().canvases[0].status, 'none');
  c2.close();
  // two canvases refuse while the allow runs: both are greeted once it lands
  let land; const r3 = room(); const c3 = createCanvas(r3.ctx, { allow: () => new Promise((res) => { land = res; }) });
  c3.report({ tab: 'deck.url', status: 'refused', origin: 'http://localhost:4477' });
  c3.report({ tab: 'other.url', status: 'refused', origin: 'http://localhost:4477' });
  await until(() => !!land); land({ ok: true });
  await until(() => r3.pushes.filter((p) => p.hello).length === 2);
  assert.deepEqual(r3.pushes.filter((p) => p.hello).map((p) => p.hello).sort(), ['deck.url', 'other.url']);
  // the start's own allow, still running when a canvas refused: greeted when it lands
  const r4 = room(); const c4 = createCanvas(r4.ctx);
  c4.noteAllowed('http://localhost:4478', 'trying');
  c4.report({ tab: 'deck.url', status: 'refused', origin: 'http://localhost:4478' });
  assert.equal(r4.pushes.filter((p) => p.hello).length, 0);
  c4.noteAllowed('http://localhost:4478', 'allowed');
  assert.deepEqual(r4.pushes.filter((p) => p.hello).map((p) => p.hello), ['deck.url']);
});

test('P2 a hide that landed before a later step failed is still given back; so is one whose answer came after the stop', async () => {
  const r = room();
  const { issued, sent, walk } = player(r, (steps) => (steps[0].do === 'prepare' ? { ok: true }
    : steps.some((s) => s.do === 'ui' && s.all === false) ? { ok: false, done: 1, error: { code: 'missing' }, tab: 'deck.url', state: { ui: { all: false } } } : OK));
  const w = walk.start('fable', [{ drive: [{ do: 'ui', all: false }, { do: 'play', frame: 'deck/01-nope' }], say: 'One.' }]);
  await played(r, issued, 1); await w.done;
  await until(() => sent.some((x) => x.steps.length === 1 && x.steps[0].do === 'ui' && x.steps[0].all === true));
  // late: the tour stops while its hide is on the way; the answer comes after
  const r2 = room(); let resolveLate;
  const p2 = player(r2, (steps) => (steps[0].do === 'prepare' ? { ok: true } : new Promise((res) => { resolveLate = res; })));
  const w2 = p2.walk.start('fable', [{ drive: [{ do: 'ui', all: false }, { do: 'play', frame: 'deck/01-cover' }], say: 'One.' }]);
  await until(() => !!resolveLate);
  p2.walk.stop(); await w2.done;
  assert.equal(p2.sent.some((x) => x.steps[0].do === 'ui' && x.steps[0].all === true), false);
  resolveLate({ ok: true, visible: true, tab: 'deck.url', state: { ui: { all: false } } });
  await until(() => p2.sent.some((x) => x.steps.length === 1 && x.steps[0].do === 'ui' && x.steps[0].all === true));
});

// ---------- the action, over HTTP: the app's side mocked ----------
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-canvas-'));
const DIR = path.join(TMP, 'session');
let S; let BASE;
before(async () => {
  Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1' });
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Canvas room', participants: { human: { name: 'Ana' }, voice: { name: 'Vox' }, director: { name: 'Dir' } }, room: { ack: false } }));
  const { startServer } = await import('../server/index.mjs');
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4620 + Math.floor(Math.random() * 20), quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  BASE = `http://127.0.0.1:${S.ctx.port}`;
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
const call = async (name, args, by) => {
  const r = await fetch(`${BASE}/api/do/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(by === 'human' ? { Origin: BASE } : {}) }, body: JSON.stringify({ args, ...(by ? { by } : {}) }) });
  return { status: r.status, body: await r.json() };
};

test('canvas.drive round-trips through the app (canvas.report), and canvas.state says what each canvas is', async () => {
  S.ctx.bus.clients.add({ write() {}, fermiAgent: false }); // a tab has the room open
  S.ctx.returnWaitMs = 50; // B134: the wait for a canvas still mounting, briefly here
  await S.ctx.artifacts.openUrl('http://localhost:4870/?view=room', 'deck', 'human');
  const tab = S.ctx.artifacts.list().find((a) => /\.url$/.test(a.id)).id;
  await S.ctx.view.change({ focus: tab }, 'human', { human: true });
  // before the canvas said ready: the room's own refusal, at once
  const early = await call('canvas.drive', { steps: [{ do: 'next' }] }, 'director');
  assert.equal(early.status, 200); assert.equal(early.body.answer.error.code, 'not-ready');
  // the app greets the canvas: ready
  assert.equal((await call('canvas.report', { tab, status: 'ready', version: '0.47.0', hands: true, state: { mode: 'canvas', board: 'whats-new' } }, 'human')).status, 200);
  const st = (await call('canvas.state', {}, 'director')).body;
  assert.equal(st.canvases[0].status, 'ready'); assert.equal(st.stage, tab);
  // the mock iframe: every command pushed to the app is answered as Marver would
  const push = S.ctx.bus.push; const seen = [];
  S.ctx.bus.push = (type, payload) => {
    push(type, payload);
    if (type === 'canvas' && payload.drive) { seen.push(payload.drive.cmd); setTimeout(() => call('canvas.report', { tab: payload.drive.tab, answer: { id: payload.drive.cmd.id, ok: true, done: payload.drive.cmd.steps.length, ms: 90, visible: true, state: { mode: 'slides', slide: { n: 6, of: 15, label: '6' } } } }, 'human'), 20); }
  };
  try {
    const r = await call('canvas.drive', { steps: [{ do: 'go', label: '6' }, { do: 'spotlight', on: 'price' }], motion: 'none' }, 'director');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.answer.ok, true); assert.equal(r.body.answer.visible, true); assert.match(r.body.note, /speak now/);
    assert.equal(seen[0].motion, 'none'); assert.deepEqual(seen[0].steps, [{ do: 'go', label: '6' }, { do: 'spotlight', on: 'price' }]);
    assert.deepEqual((await call('canvas.state', {}, 'director')).body.canvases[0].state.slide, { n: 6, of: 15, label: '6' });
    const bad = await call('canvas.drive', { steps: [{ do: 'teleport' }] }, 'director');
    assert.equal(bad.status, 400);
  } finally { S.ctx.bus.push = push; }
});
