// S14, the 16 Dec test 2 (docs/backlog.md B174, B175):
// - B174: an agent's caption follows its voice (words appear at the pace they are said, never ahead of the audio), and a
//   caption line once shown never re-wraps: new words go on the end, a full line moves up whole.
// - B175: chat bubbles pack into lanes: each takes the lane nearest its orb where it fits, its pointer still under its
//   own orb (B164), and a bubble a lane lower points up through a gap the lane above leaves for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const B = await import('../app/src/lib/chat-bubbles.ts');
const P = await import('../app/src/lib/caption-pace.ts');
const L = await import('../app/src/lib/caption-lines.ts');

/* ------------------------------------------------------------------ B175: lanes */

const box = (p, it) => ({ l: p.left, t: p.top, r: p.left + it.w, b: p.top + it.h });
const apart = (out, items) => {
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++)
    assert.ok(!B.covers({ ...out[i], w: items[i].w, h: items[i].h }, box(out[j], items[j])), `bubbles ${i} and ${j} overlap: ${JSON.stringify(out)}`);
};
const under = (p, it) => Math.abs(p.left + p.tailX - it.cx) <= 1;
/** a bubble below its natural place points up through clear air: no other bubble covers its pointer's column on the way */
const clearPointers = (out, items) => {
  for (const [i, p] of out.entries()) {
    if (p.tail !== 'up' || p.top <= items[i].top) continue;
    const x = items[i].cx;
    for (const [j, q] of out.entries()) {
      if (j === i) continue;
      const crosses = q.left - 2 < x + 5 && x - 5 < q.left + items[j].w + 2 && q.top < p.top && q.top + items[j].h > items[i].top;
      assert.ok(!crosses, `${i}'s pointer runs through ${j}: ${JSON.stringify(out)}`);
    }
  }
};

test('B175: Claude far to the left, two orbs close together on the right: all three share the lane (it used to drop one far below)', () => {
  const items = [{ cx: 300, top: 49, w: 280, h: 74 }, { cx: 1000, top: 49, w: 259, h: 56 }, { cx: 1028, top: 49, w: 240, h: 56 }];
  const out = B.placeBubbles(items, 1440);
  apart(out, items);
  assert.deepEqual(out.map((p) => p.top), [49, 49, 49], JSON.stringify(out));
  for (const i of [0, 1, 2]) assert.ok(under(out[i], items[i]), `${i} points at its own orb: ${JSON.stringify(out)}`);
  assert.equal(out[0].left, 160, 'Claude\'s stays centred under its orb: nothing near it pushes it');
  assert.deepEqual([out[1].corner, out[2].corner], ['right', 'left'], 'the close two hug their orbs from either side');
});

test('B175: orbs at different heights (text by Claude\'s orb puts its bubble lower): each keeps the lane nearest its orb', () => {
  const items = [{ cx: 300, top: 380, w: 280, h: 74 }, { cx: 1000, top: 332, w: 259, h: 56 }, { cx: 1028, top: 332, w: 240, h: 56 }];
  const out = B.placeBubbles(items, 1440);
  apart(out, items);
  assert.deepEqual(out.map((p) => p.top), [380, 332, 332], JSON.stringify(out));
  for (const i of [0, 1, 2]) assert.ok(under(out[i], items[i]), `${i} points at its own orb`);
});

test('B175: a bubble that has no room in its lane takes the next one down, its pointer through a gap in the lane above', () => {
  // the live pill (orbs 28 px apart): only two fit side by side under them
  const items = [{ cx: 711, top: 49, w: 280, h: 74 }, { cx: 739, top: 49, w: 259, h: 56 }, { cx: 767, top: 49, w: 280, h: 74 }];
  const out = B.placeBubbles(items, 1440);
  apart(out, items);
  clearPointers(out, items);
  for (const i of [0, 1, 2]) assert.ok(under(out[i], items[i]), `${i} points at its own orb: ${JSON.stringify(out)}`);
  assert.equal(out.filter((p) => p.top === 49).length, 2, 'two in the lane nearest the orbs');
  assert.equal(Math.max(...out.map((p) => p.top)), 49 + 74 + 8, 'the third one lane lower, not further');
});

test('B175: a lower bubble fills the lane of a higher one when there is room beside it', () => {
  // Codex sits lower in the orbit, but its bubble would hide nothing and nothing covers it: it stays under its own orb;
  // a fourth bubble from an orb near Alpha's height but far to the left shares Alpha's lane
  const items = [
    { cx: 925, top: 332, w: 259, h: 56 },
    { cx: 921, top: 546, w: 280, h: 74 },
    { cx: 300, top: 340, w: 240, h: 56 },
  ];
  const out = B.placeBubbles(items, 1440);
  apart(out, items);
  assert.deepEqual(out.map((p) => p.top), [332, 546, 340], JSON.stringify(out));
  for (const i of [0, 1, 2]) assert.ok(under(out[i], items[i]), `${i} points at its own orb`);
});

test('B175: many orders, one answer: the result does not depend on the order the bubbles came in', () => {
  const items = [{ cx: 711, top: 49, w: 280, h: 74 }, { cx: 739, top: 49, w: 259, h: 56 }, { cx: 767, top: 49, w: 280, h: 74 }];
  const a = B.placeBubbles(items, 1440);
  const rev = B.placeBubbles([...items].reverse(), 1440).reverse();
  assert.deepEqual(rev.map((p) => [p.left, p.top]), a.map((p) => [p.left, p.top]));
});

test('B175: still inside a narrow window, every bubble apart', () => {
  const items = [{ cx: 380, top: 60, w: 340, h: 90 }, { cx: 410, top: 60, w: 340, h: 90 }, { cx: 440, top: 60, w: 340, h: 90 }, { cx: 200, top: 60, w: 200, h: 40 }];
  const out = B.placeBubbles(items, 768);
  for (const [i, q] of out.entries()) assert.ok(q.left >= 8 && q.left + items[i].w <= 760, JSON.stringify(out));
  apart(out, items);
});

/* ------------------------------------------------------------------ B174: the voice's pace */

const LINE = 'Yes, I have got it. Three fixes for the next round: multi-step asks, the cut-offs, and calmer captions.';

test('B174: nothing shows before the voice starts, then words come at its pace, whole words only, never all at once', () => {
  const born = 1000;
  assert.equal(P.revealed(LINE, { born }, born + 500), 0, 'the transcript is here, the voice is not: nothing yet');
  const at = born + 400;
  const pace = { born, at };
  assert.equal(P.revealed(LINE, pace, at + 100), 0, 'the ear hears it a moment after the audio starts');
  const seen = [];
  for (let t = at; t <= at + 12000; t += 100) seen.push(P.revealed(LINE, pace, t));
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1], 'never goes back');
  for (const n of seen) assert.ok(n === 0 || n === LINE.length || /\s/.test(LINE[n]) || n === LINE.trimEnd().length, `ends on a whole word: ${n}`);
  // about 160 words a minute: after 2 s some 5 to 7 words, not the whole line
  const two = LINE.slice(0, P.revealed(LINE, pace, at + 2000 + P.EAR_MS)).split(/\s+/).filter(Boolean).length;
  assert.ok(two >= 4 && two <= 8, `two seconds in: ${two} words`);
  assert.equal(P.revealed(LINE, pace, at + 20000), LINE.length, 'in the end, all of it');
  assert.equal(P.revealed(LINE, { ...pace, over: true }, at + 10), LINE.length, 'the voice ended: all of it at once');
  assert.equal(P.revealed(LINE, undefined, 0), LINE.length, 'a line with no voice clock (the human\'s) is not paced');
});

test('B174: a stop takes longer than a space: the words after a full stop wait for the pause', () => {
  const b = P.beatsOf('One. Two, three four');
  assert.deepEqual(b.words.map((w) => w.beat), [0, 4 + 1 + 6, 11 + 4 + 1 + 2, 18 + 5 + 1]);
});

test('B174: an aloud clip of known length spreads its words over it, and is done when its audio is', () => {
  const pace = { born: 0, at: 0, ms: 8000 };
  const half = P.revealed(LINE, pace, 4000 + P.EAR_MS);
  assert.ok(half > LINE.length * 0.35 && half < LINE.length * 0.65, `half way: ${half} of ${LINE.length}`);
  assert.equal(P.revealed(LINE, pace, 8000 + P.EAR_MS), LINE.length);
});

test('B174: no audio clock at all (a lost event): the words still come, from a moment after the first ones', () => {
  assert.equal(P.revealed(LINE, { born: 0 }, P.NO_AUDIO_MS), 0);
  assert.ok(P.revealed(LINE, { born: 0 }, P.NO_AUDIO_MS + 3000) > 0);
});

test('B174: the rate is learned from a line the voice finished, within what a voice can do', () => {
  const who = 'learner';
  assert.equal(P.rateOf(who), P.BEATS_PER_S);
  const { total } = P.beatsOf(LINE);
  // this voice took 10 s for it: slower than the guess
  const r = P.learnRate(who, LINE, { born: 0, at: 0 }, 10000 + P.EAR_MS);
  assert.ok(Math.abs(r - total / 10) < 0.01, `${r}`);
  assert.equal(P.rateOf(who), r);
  // a line that ended before it could have been said (cut, or a stale event) teaches nothing
  assert.equal(P.learnRate(who, LINE, { born: 0, at: 0 }, 1000), r);
  assert.equal(P.learnRate(who, LINE, { born: 0, at: 0 }, 2000), r, 'far faster than anyone speaks');
});

/* ------------------------------------------------------------------ B174: lines that stay */

const fits20 = (s) => s.length <= 20;
const texts = (l) => L.lineTexts(l).map((x) => x.text);
const words = (s) => L.tokensOf(s);

test('B174: a caption grows word by word and no shown line ever changes: new words go on the end, a new line under', () => {
  const all = words('the quick brown fox jumps over the lazy dog and keeps on running far away from here');
  let l = null;
  const shown = [];
  for (let n = 1; n <= all.length; n++) {
    l = L.layLines(l, all.slice(0, n), fits20);
    const t = texts(l);
    // every line before the last is exactly as it was shown before
    for (let i = 0; i < t.length - 1; i++) if (shown[i] !== undefined) assert.equal(t[i], shown[i], `line ${i} changed at word ${n}`);
    // the last line only grew
    if (shown.length === t.length) assert.ok(t[t.length - 1].startsWith(shown[shown.length - 1]), 'the open line grows at its end');
    for (const x of t) assert.ok(fits20(x) || !x.includes(' '), `fits: ${x}`);
    shown.splice(0, shown.length, ...t);
  }
  assert.ok(shown.length >= 4);
});

test('B174: a line that closed because a long word did not fit stays closed when that word turns into a short one', () => {
  let l = L.layLines(null, words('we will need an extraordinarily'), fits20);
  assert.deepEqual(texts(l), ['we will need an', 'extraordinarily']);
  // the transcript revises its newest word
  l = L.layLines(l, words('we will need an odd'), fits20);
  assert.deepEqual(texts(l), ['we will need an', 'odd'], 'the short word stays on the new line: the line above does not take it back');
  l = L.layLines(l, words('we will need an odd one'), fits20);
  assert.deepEqual(texts(l), ['we will need an', 'odd one']);
});

test('B174: a revision inside the open line re-lays only that line; a word too long for any line gets one to itself', () => {
  let l = L.layLines(null, words('alpha beta gamma delta epsilon zeta'), fits20);
  const before = texts(l);
  l = L.layLines(l, words('alpha beta gamma delta epsilon eta theta'), fits20);
  assert.equal(texts(l)[0], before[0]);
  l = L.layLines(null, words('a supercalifragilisticexpialidocious b'), fits20);
  assert.deepEqual(texts(l), ['a', 'supercalifragilisticexpialidocious', 'b']);
  // the lines' characters line up with the words joined by single spaces
  const j = l.words.join('');
  for (const x of L.lineTexts(l)) assert.equal(j.slice(x.from, x.from + x.text.length), x.text);
  assert.deepEqual(texts(L.layLines(l, [], fits20)), ['']);
});
