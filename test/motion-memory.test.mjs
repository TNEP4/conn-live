// B101: what has left the screen leaves the memory too. lib/motion.ts on a page small enough for node: an element is its
// place, its style and its words. Every caption line is a body of its own, so a long call has thousands.
import test from 'node:test';
import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';

v8.setFlagsFromString('--expose_gc');
const gc = vm.runInNewContext('gc');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
globalThis.document = { hidden: false };
globalThis.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 1);
const { FRESH_MS, addGlide, gapOf, isMoving } = await import('../app/src/lib/motion.ts');

const element = (top, left = 100) => ({ isConnected: true, offsetLeft: left, offsetTop: top, offsetWidth: 300, offsetHeight: 33, clientLeft: 0, clientTop: 0, offsetParent: null, style: {}, words: new Array(200).fill('word'), animate() {}, contains: () => false });

test('a caption line that left the screen is forgotten, its element with it', async () => {
  const say = async (i) => {
    const el = element(500), opts = { body: `caption:t${i}`, feel: 'word', arrive: 'rise' }, glide = addGlide(el, opts);
    glide.set(opts, true);
    await sleep(2);
    glide.remove();
    return new WeakRef(el);
  };
  const gone = [];
  for (let i = 0; i < 40; i++) gone.push(await say(i));
  await sleep(FRESH_MS + 150);
  gc();
  await sleep(0);
  gc();
  assert.equal(gone.filter((r) => r.deref()).length, 0, 'elements still held');
});

test('and not a moment too soon: the place that comes next takes it over from where it was', async () => {
  const opts = { body: 'orb:alpha' };
  const first = addGlide(element(500), opts);
  await sleep(5);
  first.remove();
  await sleep(60);
  const second = addGlide(element(100), opts);
  await sleep(0);
  assert.ok(gapOf('orb:alpha').y > 300, `it starts near where the first one was: ${gapOf('orb:alpha').y}`);
  await sleep(FRESH_MS + 100); // the first one's time is up: the second one is still at home
  second.set(opts, true);
  assert.deepEqual(gapOf('orb:alpha').x, 0);
  const third = addGlide(element(700), opts);
  await sleep(0);
  assert.ok(gapOf('orb:alpha').y < -300, 'and can still hand it on');
  second.remove();
  await sleep(FRESH_MS + 100);
  third.set(opts, true);
  third.remove();
  await sleep(FRESH_MS + 150);
  const late = addGlide(element(300), opts);
  await sleep(0);
  assert.equal(gapOf('orb:alpha').y, 0, 'long gone: the next one starts in its own place');
  late.remove();
  for (let i = 0; i < 100 && isMoving(); i++) await sleep(10);
  assert.equal(isMoving(), false);
});
