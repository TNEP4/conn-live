// S21 B298 (19 Dec, the family showcase, 16:44:39: Codex's clip played 1.6 s over Nic, cut on his words "Is that
// enough"): the real scheduler with a mocked clock (test/fixtures/scheduler-room.mjs). A clip that is no presentation
// step is cut about 0.3 s into his voice, on a laptop mic too; a presentation step keeps its tolerance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { room } from './fixtures/scheduler-room.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s21a-')));
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;
const T = await import('../app/src/lib/voice/turn.ts');

const CODEX = "I'm Codex, OpenAI's coding agent, and I run on GPT-6, a large language model. I can take an idea you describe in everyday language and turn it into working software.";
async function clipPlaying(x, who, opts = {}) {
  x.r.db = -70; await x.pass(2000); // the room's quiet first, so the level knows its floor
  await x.clip('/audio/say-codex.mp3', CODEX, who, opts);
  await x.clipStarts();
  x.r.clipEl.currentTime = 6;
}
const cutFate = (x) => x.fates.find((f) => f.status === 'cut');

test('B298 (16:44:39): Codex\'s answer (no walkthrough) on a laptop mic: ducked at once, held silent about 0.3 s into his voice, cut by his words', async () => {
  const x = room();
  await clipPlaying(x, 'codex');
  x.r.db = -25; x.start('n1'); const t0 = Date.now();
  await x.pass(150);
  assert.equal(x.r.clipEl.pausedAt, null, 'not on his first sound');
  assert.ok(x.r.ducks.some((d) => d.at >= t0 && d.at - t0 <= 50 && d.g < 1), 'ducked at once (B223)');
  await x.pass(200);
  assert.ok(x.r.clipEl.pausedAt !== null && x.r.clipEl.pausedAt - t0 <= 350, `silent ${x.r.clipEl.pausedAt - t0} ms after his sound (was 1582 ms)`);
  assert.equal(cutFate(x), undefined, 'held, not cut: no words yet');
  const hold = x.reports.find((e) => e.type === 'conn.duck' && e.state === 'hold');
  assert.ok(hold && hold.who === 'codex' && hold.after_ms <= 350 && hold.run_ms >= T.CLIP_HOLD_RUN_MS, JSON.stringify(hold));
  x.words('Thanks, that\'s enough.'); await x.pass(100);
  assert.ok(cutFate(x), 'his words cut it');
});

test('B298: a sound with no words lets the held clip go on from where it stood, once per clip', async () => {
  const x = room();
  await clipPlaying(x, 'codex');
  let plays = 0; const play = x.r.clipEl.play; x.r.clipEl.play = async () => { plays += 1; };
  try {
    x.r.db = -25; x.start('c1'); await x.pass(400);
    assert.notEqual(x.r.clipEl.pausedAt, null, 'held');
    x.r.db = -70; x.stop('c1'); await x.pass(50);
    assert.equal(plays, 1, 'his sound ended with no words: it goes on (B173)');
    x.sched.hearFinal('c1', ''); await x.pass(3000);
    assert.equal(cutFate(x), undefined, 'never cut');
    // a second sound over the same line: ducked, not held again (no stutter on an echo)
    x.r.clipEl.pausedAt = null;
    x.r.db = -25; x.start('c2'); await x.pass(400);
    assert.equal(x.r.clipEl.pausedAt, null, 'once per clip');
    assert.equal(x.reports.filter((e) => e.type === 'conn.duck' && e.state === 'hold').length, 1);
  } finally { x.r.clipEl.play = play; }
});

test('B298: a presentation step (a walkthrough\'s own line, `step`) keeps its tolerance on a laptop mic: no hold, no cut before the captions\' lag', async () => {
  const x = room();
  await clipPlaying(x, 'fable', { step: true });
  x.r.db = -25; x.start('n2');
  await x.pass(T.HOST_SILENT_MS - 100);
  assert.equal(cutFate(x), undefined);
  assert.equal(x.r.clipEl.pausedAt, null, 'not held');
  await x.pass(150);
  assert.ok(cutFate(x), 'cut on Conn\'s timer (B223), as before');
});

// ---------- review of fix/s21-showcase (Codex, 19 Dec) ----------
test('review P1: the time a clip stood held is not time heard (its cut reports what played)', async () => {
  const x = room();
  await clipPlaying(x, 'codex');
  const t0 = Date.now();
  await x.pass(500); // 0.5 s of the line heard since it started
  x.r.db = -25; x.start('h1');
  await x.pass(1000); // held at about 0.25 s of his voice, then 0.75 s held
  x.words('Okay, stop that one please.'); await x.pass(50);
  const cut = x.fates.find((f) => f.status === 'cut');
  assert.ok(cut, 'cut by his words');
  const played = (x.r.clipEl.pausedAt - t0);
  assert.ok(cut.heard_ms <= played + 100 && cut.heard_ms < 1500, `heard ${cut.heard_ms} ms, played about ${played} ms (B178 answerFate: 1.5 s counts as delivered)`);
});

test('review P2: a line its presenter says beside a paused tour (no `step`) is held like any agent line', async () => {
  const x = room();
  x.r.state.walkthrough = { id: 'w2', by: 'fable', status: 'paused' };
  await clipPlaying(x, 'fable'); // a room.say, not one of the tour's lines
  x.r.db = -25; x.start('p1'); await x.pass(350);
  assert.notEqual(x.r.clipEl.pausedAt, null, 'held');
});

test('review P2: the voice renewed while a clip is held: the line goes on', async () => {
  const x = room();
  await clipPlaying(x, 'codex');
  let plays = 0; const play = x.r.clipEl.play; x.r.clipEl.play = async () => { plays += 1; };
  try {
    x.r.db = -25; x.start('r1'); await x.pass(400);
    assert.notEqual(x.r.clipEl.pausedAt, null, 'held');
    x.sched.reset({ keepClips: true });
    assert.equal(plays, 1, 'resumed with the renewal');
  } finally { x.r.clipEl.play = play; }
});

test('review P3: a browser that refuses to play the held line on: the line ends as a failed play, nothing hangs', async () => {
  const x = room();
  await clipPlaying(x, 'codex');
  const play = x.r.clipEl.play; x.r.clipEl.play = () => Promise.reject(new Error('NotAllowedError'));
  try {
    x.r.db = -25; x.start('f1'); await x.pass(400);
    x.r.db = -70; x.stop('f1'); await x.pass(100);
    assert.ok(x.fates.some((f) => f.status === 'cut' || f.status === 'dropped'), JSON.stringify(x.fates));
  } finally { x.r.clipEl.play = play; }
});

test('review P2: the floor watchdog leaves a clip held on purpose alone', async () => {
  const x = room();
  await clipPlaying(x, 'codex');
  x.r.clipEl.currentTime = 40;
  await x.pass(44_500); // the 45 s watchdog is near
  x.r.db = -25; x.start('w1'); await x.pass(350);
  assert.notEqual(x.r.clipEl.pausedAt, null, 'held');
  x.r.clipEl.paused = true;
  try {
    await x.pass(400); // the watchdog looks now
    assert.equal(x.fates.some((f) => f.status === 'cut'), false, 'not cut as stuck');
  } finally { x.r.clipEl.paused = false; }
});
