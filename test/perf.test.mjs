// B134: the room's tab draws only what it must, and keeps a window of events. Pure, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVE_FPS, AMBIENT_FPS, LOGO_FPS, pacer, writer } from '../app/src/lib/pace.ts';
import { EVENT_BATCH_MS, MAX_EVENTS, appendEvents, batcher } from '../app/src/lib/event-window.ts';

/** how many of `frames` screen refreshes at `hz` a pacer draws, for `fps` pictures a second */
function drawn(hz, fps, seconds = 2, jitter = 0) {
  const p = pacer();
  let n = 0;
  for (let i = 0; i < hz * seconds; i++) { const t = i / hz + (jitter ? (Math.sin(i * 12.9898) * jitter) / 1000 : 0); if (p.due(t, fps)) n++; }
  return n / seconds;
}

test('B134: an orb draws 60 pictures a second on a 60 Hz screen and on a 120 Hz one, never 120', () => {
  assert.equal(drawn(60, ACTIVE_FPS), 60);
  assert.equal(drawn(120, ACTIVE_FPS), 60);
  assert.ok(Math.abs(drawn(60, ACTIVE_FPS, 2, 1.5) - 60) <= 1, 'a frame that comes a millisecond early still counts');
});

test('B134 review P2: the pace holds on any refresh rate (75, 90, 144 Hz), with a wobbly clock too', () => {
  for (const hz of [75, 90, 100, 120, 144, 165]) {
    for (const [fps, want] of [[ACTIVE_FPS, Math.min(60, hz)], [AMBIENT_FPS, 30], [LOGO_FPS, 15]]) {
      const got = drawn(hz, fps, 4), wobbly = drawn(hz, fps, 4, 1.5);
      assert.ok(Math.abs(got - want) <= 1, `${hz} Hz at ${fps}: ${got} pictures a second`);
      assert.ok(Math.abs(wobbly - want) <= 1.5, `${hz} Hz at ${fps}, clock off by 1.5 ms: ${wobbly}`);
    }
  }
});

test('B134: at rest it draws 30 a second, the logo 15, whatever the screen', () => {
  for (const hz of [60, 120]) {
    assert.equal(drawn(hz, AMBIENT_FPS), 30, `${hz} Hz at rest`);
    assert.equal(drawn(hz, LOGO_FPS), 15, `${hz} Hz, the logo`);
  }
  // a slow screen is never asked for more than it has
  assert.equal(drawn(30, ACTIVE_FPS), 30);
});

test('B134: a change is drawn at the next frame, whatever the pace', () => {
  const p = pacer();
  assert.equal(p.due(0, AMBIENT_FPS), true, 'the first frame is always drawn');
  assert.equal(p.due(1 / 60, AMBIENT_FPS), false);
  p.now();
  assert.equal(p.due(1 / 60 + 0.001, AMBIENT_FPS), true);
  assert.equal(p.due(2 / 60, AMBIENT_FPS), false);
});

test('B134: a style is written only when it changed', () => {
  const put = writer(), writes = [];
  const el = { style: { setProperty: (k, v) => writes.push([k, v]) } };
  put(el, 'height', '4px'); put(el, 'height', '4px'); put(el, 'height', '5px'); put(el, 'width', '5px');
  assert.deepEqual(writes, [['height', '4px'], ['height', '5px'], ['width', '5px']]);
});

const ev = (seq) => ({ seq, tag: 'X', text: String(seq) });

test('B134: new events are added in order, the ones already kept are left out, the newest MAX_EVENTS kept', () => {
  const a = [ev(1), ev(2), ev(3)];
  let r = appendEvents(a, [ev(4), ev(5)]);
  assert.deepEqual(r.events.map((e) => e.seq), [1, 2, 3, 4, 5]); assert.equal(r.added, 2);
  assert.notEqual(r.events, a, 'a new list: React sees the change');
  r = appendEvents(a, [ev(2), ev(3)]);
  assert.equal(r.events, a, 'nothing new: the same list, no change in the store'); assert.equal(r.added, 0);
  r = appendEvents(a, [ev(5), ev(2), ev(4), ev(4)]);
  assert.deepEqual(r.events.map((e) => e.seq), [1, 2, 3, 4, 5], 'out of order and twice: sorted, once'); assert.equal(r.added, 2);
  r = appendEvents(a, [{ tag: 'NOSEQ' }]);
  assert.equal(r.events.length, 4, 'an event without a seq is always kept');
  const many = Array.from({ length: 50 }, (_, i) => ev(i + 1));
  r = appendEvents(many, [ev(51), ev(52)], 10);
  assert.deepEqual(r.events.map((e) => e.seq), [43, 44, 45, 46, 47, 48, 49, 50, 51, 52]);
  assert.ok(MAX_EVENTS >= 5000, 'the usage and the telemetry still read a long call');
});

test('B134: events that arrive together change the store once', () => {
  const timers = [], batches = [];
  const b = batcher((x) => batches.push(x), EVENT_BATCH_MS, { set: (f, ms) => timers.push({ f, ms }) });
  for (let i = 1; i <= 25; i++) b.push(ev(i));
  assert.equal(timers.length, 1, 'one timer for the whole burst'); assert.equal(timers[0].ms, EVENT_BATCH_MS);
  assert.equal(batches.length, 0);
  timers[0].f();
  assert.equal(batches.length, 1); assert.equal(batches[0].length, 25);
  b.push(ev(26)); b.flush();
  assert.deepEqual(batches[1].map((e) => e.seq), [26], 'flush hands over what waits, now');
  timers.at(-1).f();
  assert.equal(batches.length, 2, 'an empty batch is never handed over');
  assert.ok(EVENT_BATCH_MS <= 150, 'the crew and the telemetry stay within a beat of the room');
});

test('B134: a local app is let go a whole minute after it left the stage, counted from when it left (review P2)', async () => {
  const { APP_LINGER_MS, RECHECK_MS, keepState, keptApps } = await import('../app/src/lib/keep.ts');
  const s = keepState(), apps = ['canvas.url', 'wedding.url'];
  let r = keptApps(s, ['canvas.url', 'page.html'], apps, 0);
  assert.deepEqual([...r.keep], [], 'on show: the stage draws it, nothing to keep'); assert.equal(r.next, null);
  // read for five minutes without a render, then he moves on: its minute starts when it left, not when it was last drawn
  r = keptApps(s, ['page.html'], apps, 300_000);
  assert.deepEqual([...r.keep], ['canvas.url'], 'just left: kept'); assert.equal(r.next, 300_000 + APP_LINGER_MS);
  assert.ok(!r.keep.has('wedding.url'), 'never shown: never loaded (the server waits for its first mount)');
  r = keptApps(s, ['page.html'], apps, 300_000 + APP_LINGER_MS - 1);
  assert.ok(r.keep.has('canvas.url'), 'a millisecond before its minute: still kept');
  r = keptApps(s, ['page.html'], apps, 300_000 + APP_LINGER_MS);
  assert.deepEqual([...r.keep], [], 'a whole minute after it left: let go'); assert.equal(r.next, null);
  // shown again: loaded again, and its minute starts again when it leaves again
  keptApps(s, ['canvas.url'], apps, 400_000);
  r = keptApps(s, ['page.html'], apps, 410_000);
  assert.equal(r.next, 410_000 + APP_LINGER_MS);
  keptApps(s, [], ['wedding.url'], 420_000);
  assert.ok(!s.loaded.has('canvas.url') && !s.left.has('canvas.url'), 'archived: forgotten');
  assert.ok(APP_LINGER_MS >= 30_000 && APP_LINGER_MS <= 120_000 && RECHECK_MS <= APP_LINGER_MS);
});

test('B134 review P1: a canvas with unsent words, a capture, a tour on, or an older canvas is never let go', async () => {
  const { APP_LINGER_MS, RECHECK_MS, keepState, keptApps } = await import('../app/src/lib/keep.ts');
  const { mayUnload, heldOf } = await import('../app/src/lib/canvas-messages.ts');
  const ready = { status: 'ready', events: ['ready', 'held', 'visibility'], held: null };
  assert.equal(mayUnload(ready), true, 'a 0.47.1 canvas that holds nothing may go');
  assert.equal(mayUnload({ ...ready, held: 'words' }), false, 'words not sent');
  assert.equal(mayUnload({ ...ready, held: 'capture' }), false, 'a capture going on');
  assert.equal(mayUnload({ ...ready, held: undefined }), false, 'it never said: kept');
  assert.equal(mayUnload({ status: 'ready', events: [], held: null }), false, 'a 0.47.0 canvas cannot say: kept');
  assert.equal(mayUnload({ ...ready, sleeps: true }), true, 'a canvas that sleeps when hidden (Marver 0.48) still goes: sleeping frees no memory');
  for (const status of ['connecting', 'none', 'refused']) assert.equal(mayUnload({ ...ready, status }), false, `${status}: kept`);
  assert.equal(mayUnload(null), false, 'an app that is no canvas: kept');
  // what each message says about it
  assert.equal(heldOf({ marver: 'held', held: 'words' }), 'words');
  assert.equal(heldOf({ marver: 'held', held: null }), null);
  assert.equal(heldOf({ marver: 'answer', id: 'x', state: { held: 'capture' } }), 'capture');
  assert.equal(heldOf({ marver: 'answer', id: 'x', state: { mode: 'canvas' } }), undefined, 'a state without held says nothing about it');
  // the stage: past its minute, kept while it may not go, asked again every RECHECK_MS, let go once it may
  let held = 'words', touring = false;
  const may = () => !touring && mayUnload({ ...ready, held });
  const s = keepState(), apps = ['canvas.url'];
  keptApps(s, ['canvas.url'], apps, 0);
  keptApps(s, ['page.html'], apps, 1000, { mayGo: may });
  let r = keptApps(s, ['page.html'], apps, 1000 + APP_LINGER_MS, { mayGo: may });
  assert.ok(r.keep.has('canvas.url'), 'his words are not sent: kept'); assert.equal(r.next, 1000 + APP_LINGER_MS + RECHECK_MS);
  held = null; touring = true;
  r = keptApps(s, ['page.html'], apps, 1000 + APP_LINGER_MS + RECHECK_MS, { mayGo: may });
  assert.ok(r.keep.has('canvas.url'), 'a walkthrough is on: kept');
  touring = false;
  r = keptApps(s, ['page.html'], apps, 1000 + APP_LINGER_MS + 2 * RECHECK_MS, { mayGo: may });
  assert.deepEqual([...r.keep], [], 'nothing held, no tour: let go');
});
