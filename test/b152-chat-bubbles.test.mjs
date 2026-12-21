// B152, chat A (design chat-reactions/a-fading-bubble, Nic 15 Dec): a written line hangs under its speaker's orb and
// fades; agenda moves are muted rows naming who did it, never "system". The rules: app/src/lib/chat-bubbles.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const B = await import('../app/src/lib/chat-bubbles.ts');

const msg = (o) => ({ id: 'c1', who: 'director', text: 'Looks good.', ...o });

test('B152: what gets a bubble: someone\'s written line; not speech copies, job progress, withdrawn cards or room events', () => {
  assert.equal(B.bubbleWorthy(msg()), true);
  assert.equal(B.bubbleWorthy(msg({ who: 'human' })), true, 'Nic\'s own line too');
  assert.equal(B.bubbleWorthy(msg({ spoken: true })), false, 'the caption already has it');
  assert.equal(B.bubbleWorthy(msg({ who: 'human', via: 'voice' }), 'human'), false, 'his words from the call');
  assert.equal(B.bubbleWorthy(msg({ who: 'voice', via: 'voice', text: '1. Kasbah Beldi\n2. Riad' }), 'human'), true, 'Conn\'s written post_to_chat still bubbles');
  assert.equal(B.bubbleWorthy(msg({ job: 'j1' })), false);
  assert.equal(B.bubbleWorthy(msg({ status: 'running' })), false);
  assert.equal(B.bubbleWorthy(msg({ gone: true })), false);
  assert.equal(B.bubbleWorthy(msg({ who: 'system', text: 'Agenda: closed 5. Feedback' })), false);
  assert.equal(B.bubbleWorthy(msg({ text: '**  **' })), false, 'nothing to read');
});

test('B152: a bubble\'s words: a task answer is its answer, links are titles and a chip, no markdown marks', () => {
  const b = B.makeBubble(msg({ text: '**t18** headline?\n\nDone. The headline is one line now: **Lina & Omar**. See [the wedding site](http://localhost:4809/#/b/site).' }), 0);
  assert.equal(b.text, 'Done. The headline is one line now: Lina & Omar. See the wedding site.');
  assert.deepEqual(b.link, { title: 'the wedding site', url: 'http://localhost:4809/#/b/site', host: 'localhost:4809' });
  assert.deepEqual(B.firstLink('look at https://example.com/a.'), { title: 'example.com', url: 'https://example.com/a', host: 'example.com' });
  assert.equal(B.firstLink('no link here'), null);
  // B7: a stand-in's answer stays one
  assert.equal(B.makeBubble(msg({ standin: true }), 0).standin, true);
  assert.equal(B.makeBubble(msg(), 0).standin, undefined);
  // literal punctuation in code and paths stays: only real markdown marks go
  assert.equal(B.plainOf('Saved to `~/my_project/a*b.md`, see **the notes** and *this*.'), 'Saved to ~/my_project/a*b.md, see the notes and this.');
  assert.equal(B.plainOf('- one_two\n- three ~ four'), 'one_two three ~ four');
  // a private answer opens its own thread
  assert.equal(B.makeBubble(msg({ private: true }), 0).thread, 'director');
  assert.equal(B.makeBubble(msg({ thread: 'alpha,director' }), 0).thread, 'alpha,director');
  assert.equal(B.makeBubble(msg(), 0).thread, undefined);
});

test('B152: lifetime: six seconds, longer for more words, a long one twelve and "N more lines"', () => {
  const short = B.makeBubble(msg({ text: 'Looks good.' }), 1000);
  assert.equal(short.ms, B.BUBBLE_MS); assert.equal(short.until, 1000 + B.BUBBLE_MS); assert.equal(short.long, false); assert.equal(short.more, 0);
  const mid = B.makeBubble(msg({ text: 'One two three four five six seven eight nine ten eleven twelve.' }), 0);
  assert.ok(mid.ms > B.BUBBLE_MS && mid.ms < B.LONG_MS, String(mid.ms));
  const long = B.makeBubble(msg({ text: 'I tried three headlines on the hero. The one-line version reads best at phone width, and the photo keeps its full height. Here it is, with the other two below for comparison.' }), 0);
  assert.equal(long.long, true); assert.equal(long.ms, B.LONG_MS); assert.ok(long.more >= 1, String(long.more));
});

test('B152: several people at once: one bubble per speaker (the newer replaces), the room keeps the newest three', () => {
  const at = (id, who) => B.makeBubble(msg({ id, who }), 0);
  let list = [];
  list = B.pushBubble(list, at('a1', 'alpha'));
  list = B.pushBubble(list, at('d1', 'director'));
  list = B.pushBubble(list, at('a2', 'alpha'));
  assert.deepEqual(list.map((b) => b.id), ['d1', 'a2'], 'Alpha\'s second line replaces its first');
  list = B.pushBubble(list, at('n1', 'neon'));
  list = B.pushBubble(list, at('h1', 'human'));
  assert.deepEqual(list.map((b) => b.id), ['a2', 'n1', 'h1'], 'never a wall: the oldest goes');
  // an upsert while it is up: new words, the same time left
  const up = B.retext(list, msg({ id: 'n1', who: 'neon', text: 'Six photos in one row now.' }));
  assert.equal(up.find((b) => b.id === 'n1').text, 'Six photos in one row now.');
  assert.equal(up.find((b) => b.id === 'n1').until, list.find((b) => b.id === 'n1').until);
  assert.equal(B.retext(list, msg({ id: 'zz' })), list, 'no bubble, nothing to change');
  // a speaker the cap pushes out keeps a dot; one replaced by its own newer line does not
  const four = B.admit(list, at('c1', 'director'));
  assert.deepEqual(four.list.map((b) => b.id), ['n1', 'h1', 'c1']); assert.deepEqual(four.evicted, ['alpha']);
  assert.deepEqual(B.admit(list, at('n2', 'neon')).evicted, [], 'Neon\'s newer line replaces its own');
});

test('B152: the clock: past its time a bubble fades, then leaves with a dot on its orb; the pointer holds it', () => {
  const b = B.makeBubble(msg(), 0);
  let r = B.tick([b], 100);
  assert.equal(r.list[0], b, 'nothing changes before its time'); assert.deepEqual(r.gone, []);
  r = B.tick([b], b.until);
  assert.equal(r.list[0].leaving, true); assert.deepEqual(r.gone, []);
  const fading = r.list;
  r = B.tick(fading, b.until + B.FADE_MS);
  assert.deepEqual(r.list, []); assert.deepEqual(r.gone, ['director'], 'a dot on Claude\'s orb');
  // held: it stays past its time, and comes back if it had started to fade
  r = B.tick([b], b.until + 5000, b.id);
  assert.equal(r.list[0].leaving, undefined);
  r = B.tick(fading, b.until + 50, b.id);
  assert.equal(r.list[0].leaving, false);
  // let go: a moment more to read the end
  const back = B.release(r.list[0], b.until + 100);
  assert.equal(back.until, b.until + 100 + B.AFTER_HOLD_MS);
  assert.equal(B.left(b, 0), 1); assert.equal(B.left(b, b.ms / 2), 0.5); assert.equal(B.left(r.list[0], b.until + 1e6), 0);
});

test('B152: room events read as what their actor did, one row per change; never "system", never "Agenda:"', () => {
  const nameOf = (id) => ({ voice: 'Conn', human: 'Nic' })[id] || id;
  const ev = (text, o) => B.eventLines({ id: 'c9', who: 'system', text, ...o }, nameOf, 'Conn');
  assert.deepEqual(ev('Agenda: closed 5. Feedback: the hero photo stays.'), [{ kind: 'agenda', actor: 'Conn', text: 'closed 5. Feedback: the hero photo stays.' }]);
  assert.equal(ev('Agenda: back on 5. Feedback')[0].text, 'moved back to 5. Feedback');
  assert.equal(ev('Agenda: on 3. Rooms now.')[0].text, 'moved on to 3. Rooms');
  assert.equal(ev('Agenda: on 3. Is it ready?')[0].text, 'moved on to 3. Is it ready?');
  assert.equal(ev('Agenda: parked 4. Budget.')[0].text, 'parked 4. Budget');
  assert.equal(ev('Agenda: added 6. Travel (now).')[0].text, 'added 6. Travel (now)');
  assert.equal(ev('Agenda 2 now reads "Hero" (was "Old").')[0].text, 'reworded 2: "Hero" (was "Old")');
  assert.equal(ev('Agenda 2, outcome corrected: keep it')[0].text, 'corrected the outcome of 2: keep it');
  // one decision, two changes: two rows; the server says who moved it
  const two = ev('Agenda: closed 4. Rooms done\n\nAgenda: on 5. Feedback now.', { event: 'agenda', by: 'human' });
  assert.deepEqual(two.map((l) => `${l.actor} ${l.text}`), ['Nic closed 4. Rooms done', 'Nic moved on to 5. Feedback']);
  // another room event: as written, with its own icon, no actor
  assert.deepEqual(B.eventLines({ id: 'settings-3', who: 'system', text: 'Nic changed the voice.' }, nameOf, 'Conn'), [{ kind: 'settings', actor: null, text: 'Nic changed the voice.' }]);
  assert.equal(B.eventLines({ id: 'c3', who: 'system', text: 'Alpha could not join.' }, nameOf, 'Conn')[0].kind, 'room');
  assert.equal(B.isAgendaEvent({ id: 'x', who: 'system', text: 'Alpha could not join.' }), false);
  assert.equal(B.isEvent({ id: 'x', who: 'director', text: 'hi' }), false);
});

test('B152: places: each bubble under its orb, inside the window, side by side when orbs sit close', () => {
  // three orbs 30 px apart in the top bar: none on another, around their orbs (B164: the outer two hug their orbs, the
  // middle one a row lower; test/s13-ui.test.mjs)
  const row = [{ cx: 700, top: 60, w: 200, h: 50 }, { cx: 730, top: 60, w: 200, h: 50 }, { cx: 760, top: 60, w: 200, h: 50 }];
  const r = B.spread(row, 1400);
  for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++)
    assert.ok(!B.covers({ ...r[i], w: 200, h: 50 }, { l: r[j].left, t: r[j].top, r: r[j].left + 200, b: r[j].top + 50 }), JSON.stringify(r));
  assert.ok(r.every((p, i) => p.left < row[i].cx && p.left + 200 > row[i].cx), 'each over its own orb');
  // at the window's right edge: pushed back inside, still apart
  // (B175: side by side or a lane apart, whichever keeps each pointer under its own orb)
  const edgeAt = B.spread([{ cx: 1380, top: 60, w: 200, h: 50 }, { cx: 1350, top: 60, w: 200, h: 50 }], 1400);
  const edge = edgeAt.map((p) => p.left);
  assert.ok(Math.max(...edge) + 200 <= 1400 - 8, JSON.stringify(edge));
  assert.ok(!B.covers({ ...edgeAt[0], w: 200, h: 50 }, { l: edgeAt[1].left, t: edgeAt[1].top, r: edgeAt[1].left + 200, b: edgeAt[1].top + 50 }), JSON.stringify(edgeAt));
  // at different heights (an orbit): each keeps its own place
  assert.deepEqual(B.spread([{ cx: 300, top: 100, w: 200, h: 50 }, { cx: 320, top: 400, w: 200, h: 50 }], 1400), [{ left: 200, top: 100 }, { left: 220, top: 400 }]);
  // a window too narrow for the row (three long ones at 768 px): every bubble inside it, the extra one a row lower, none on another
  const narrow = [{ cx: 380, top: 60, w: 340, h: 90 }, { cx: 410, top: 60, w: 340, h: 90 }, { cx: 440, top: 60, w: 340, h: 90 }];
  const p = B.spread(narrow, 768);
  for (const q of p) assert.ok(q.left >= 8 && q.left + 340 <= 760, JSON.stringify(p));
  assert.equal(new Set(p.map((q) => q.top)).size, 2, JSON.stringify(p));
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++)
    assert.ok(!B.covers({ ...p[i], w: 340, h: 90 }, { l: p[j].left, t: p[j].top, r: p[j].left + 340, b: p[j].top + 90 }), JSON.stringify(p));
});
