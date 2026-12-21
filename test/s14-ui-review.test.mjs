// The Codex review of fix/s14-ui (16 Dec): each finding as a test. The voice stack runs over fake providers
// (fixtures/voice-room.mjs, a mocked clock); the pure parts are imported directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, pass, flush } from './fixtures/voice-room.mjs';

const P = await import('../app/src/lib/caption-pace.ts');
const L = await import('../app/src/lib/caption-lines.ts');
const B = await import('../app/src/lib/chat-bubbles.ts');
const M = await import('../app/src/lib/mentions.ts');

const turn = (x, id) => x.r.state.turns.find((t) => t.id === id);
const delta = (x, resp, item, text) => x.ev('response.output_audio_transcript.delta', { response_id: resp, item_id: item, delta: text });
const shown = (t) => P.heardSoFar(t, Date.now()).text;
const LONG = 'There are three things to fix before the next round, and the first one is the floor dot staying on too long.';

test('review P2: a reply\'s caption has its own clock: the last reply\'s audio ending does not close or reveal the next one', async () => {
  const x = await join();
  delta(x, 'r1', 'a1', 'The first reply.');
  x.ev('output_audio_buffer.started', { response_id: 'r1' });
  await pass(300);
  delta(x, 'r2', 'a2', LONG); // the next reply's words, while r1 still drains
  assert.equal(turn(x, 'a2').pace.at, undefined, 'r1\'s audio is not r2\'s clock');
  x.ev('output_audio_buffer.stopped', { response_id: 'r1' });
  assert.equal(turn(x, 'a1').pace.over, true);
  assert.notEqual(turn(x, 'a2').pace.over, true, 'r1 ending leaves r2 open');
  assert.equal(turn(x, 'a2').text, LONG, 'and untouched');
  x.ev('output_audio_buffer.started', { response_id: 'r2' });
  assert.ok(turn(x, 'a2').pace.at !== undefined);
  // a clear for r2 cuts r2 only, at what it reached
  await pass(1500);
  x.ev('output_audio_buffer.cleared', { response_id: 'r2' });
  assert.ok(turn(x, 'a2').text.length > 0 && turn(x, 'a2').text.length < LONG.length, turn(x, 'a2').text);
  assert.equal(turn(x, 'a1').text, 'The first reply.');
});

test('review P2: a reply cancelled before its audio never shows; a hang-up retires the clocks and keeps only what was heard', async () => {
  const x = await join();
  delta(x, 'r3', 'a3', LONG);
  x.ev('response.done', { response: { id: 'r3', status: 'cancelled', output: [] } });
  await pass(6000);
  assert.equal(turn(x, 'a3').pace.over, true);
  assert.equal(shown(turn(x, 'a3')), '', 'nothing of a reply nobody heard');
  const y = await join();
  delta(y, 'r4', 'a4', LONG);
  y.ev('output_audio_buffer.started', { response_id: 'r4' });
  await pass(1500);
  const before = shown(turn(y, 'a4'));
  y.voice.disconnect(); await flush();
  const t = turn(y, 'a4');
  assert.equal(t.pace.over, true);
  assert.equal(t.text, before.trimEnd(), 'the words heard before the line went, no more');
  assert.ok(t.text.length < LONG.length);
});

test('review P2: a delta that comes late, after the line was cut, adds nothing to it', async () => {
  const x = await join();
  delta(x, 'r6', 'a6', 'There are three');
  x.ev('output_audio_buffer.started', { response_id: 'r6' });
  await pass(4000);
  x.ev('output_audio_buffer.cleared', { response_id: 'r6' });
  assert.equal(turn(x, 'a6').text, 'There are three');
  delta(x, 'r6', 'a6', ' Tomorrow.');
  x.ev('response.output_audio_transcript.done', { response_id: 'r6', item_id: 'a6', transcript: 'There are three Tomorrow.' });
  assert.equal(turn(x, 'a6').text, 'There are three');
});

test('review P2: every place a paced line is drawn shows only what was said (the line above the newest one too)', () => {
  const t = { who: 'voice', text: LONG, pace: { born: 0, at: 0 } };
  const now = 1000 + P.EAR_MS;
  const part = P.heardSoFar(t, now);
  assert.equal(part.pacing, true);
  assert.ok(part.text.length > 0 && part.text.length < LONG.length, part.text);
  assert.deepEqual(P.heardSoFar({ ...t, pace: { ...t.pace, over: true } }, now), { text: LONG, pacing: false });
});

test('review P2: an aloud clip\'s caption follows its audio\'s own position: nothing before it plays, nothing past a stall', async () => {
  const x = await join();
  x.voice.sayFromServer({ id: '/slow.mp3', url: '/slow.mp3', text: LONG, by: 'director' }); await flush();
  const line = () => x.r.state.turns.find((t) => t.id.startsWith('say-'));
  await pass(4000); // the audio takes 4 s to start
  assert.equal(shown(line()), '', 'not playing yet: no words');
  x.r.clipEl.currentTime = 0; x.r.clipEl.duration = 8; x.r.clipEl.onplaying?.(); await flush();
  assert.equal(shown(line()), '');
  x.r.clipEl.currentTime = 2; const at2 = shown(line());
  assert.ok(at2.length > 0 && at2.length < LONG.length, at2);
  await pass(3000); // a stall: the media does not move
  assert.equal(shown(line()), at2, 'the wall clock does not run the words on');
});

test('review P2: a clip stopped before any word was heard leaves no caption (never its whole line)', async () => {
  const x = await join();
  await x.clip('/stop.mp3', LONG); x.r.clipEl.duration = 8; x.r.clipEl.currentTime = 0;
  x.voice.stopSpeech(); await flush();
  const line = x.r.state.turns.find((t) => t.id.startsWith('say-'));
  assert.ok(!line || line.text === '', JSON.stringify(line));
});

test('review P2: a mention is sent under the name its tag shows', () => {
  const roster = [{ id: 'human', name: 'Nic', kind: 'human' }, { id: 'director', name: 'Fable', kind: 'agent' }];
  // a token pasted from another room, where the director was "Claude"
  assert.equal(M.serializeTokens(['Ask ', { type: 'mention', value: 'director', label: 'Claude' }, ' now'], roster), 'Ask @Fable now');
  assert.equal(M.mentionName('director', 'Claude', roster), 'Fable');
  assert.equal(M.mentionName('ghost', 'Ghost', roster), 'Ghost', 'not in this room: its own label, shown and sent');
  assert.equal(M.mentionName('human', 'Nic', roster), 'Nic');
});

test('review P2: a caption with no spaces (Chinese, Japanese) breaks into lines and comes piece by piece', () => {
  const ja = '今日はとても良い天気ですね。明日も晴れるでしょうか。週末は海に行きたいです。';
  const toks = L.tokensOf(ja);
  assert.ok(toks.length > 6, JSON.stringify(toks));
  assert.equal(toks.join(''), ja, 'nothing lost or added');
  const fits = (s) => [...s].length <= 10;
  const l = L.layLines(null, toks, fits);
  const lines = L.lineTexts(l);
  assert.ok(lines.length >= 4, JSON.stringify(lines));
  for (const x of lines) assert.ok(fits(x.text) || !/\s/.test(x.text) && toks.includes(x.text), x.text);
  assert.equal(lines.map((x) => x.text).join(''), ja);
  const n = P.revealed(ja, { born: 0, at: 0 }, 1500 + P.EAR_MS);
  assert.ok(n > 0 && n < ja.length / 2, `1.5 s in: ${n} of ${ja.length}`);
  // mixed text keeps its spaces
  assert.equal(L.tokensOf('Conn は OK です').join(''), 'Conn は OK です');
});

test('review P2: bubbles whose heights never meet are not pushed apart sideways through a third one', () => {
  const items = [{ cx: 300, top: 100, w: 280, h: 74 }, { cx: 1000, top: 180, w: 280, h: 74 }, { cx: 330, top: 260, w: 280, h: 74 }];
  const out = B.spread(items, 1440);
  assert.deepEqual(out.map((p) => p.left), [160, 860, 190], JSON.stringify(out));
  assert.deepEqual(out.map((p) => p.top), [100, 180, 260]);
});

test('review P3: "(cut off)" stays on the last line only when the line still fits with it', () => {
  const fits = (s) => s.length <= 20;
  assert.equal(L.tailFits('short', ' (cut off)', fits), true);
  assert.equal(L.tailFits('a nearly full line', ' (cut off)', fits), false);
});
