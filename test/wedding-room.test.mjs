// B124 (an agent's speech stops when the human speaks; "stop" stops everyone), in the app: the rules (handover.ts), the
// real scheduler in a stubbed browser (fixtures/scheduler-room.mjs, its clock the test's), and the voice session's
// dispatcher. The wedding room's event order and timing (12 Dec) come from test/fixtures/b124-replay.json, its words
// made up. The server's half is test/wedding-room-server.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { room } from './fixtures/scheduler-room.mjs';
import { bargesIn, lineBetween, stopCommand, stopIn } from '../app/src/lib/voice/handover.ts';
import { SILENT_CAPTIONS_MS } from '../app/src/lib/voice/turn.ts';
import { staleMuted } from '../app/src/lib/voice/logic.ts';
import * as F from '../server/floor.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPLAY = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/b124-replay.json'), 'utf8'));
// session.ts has parameter properties, which need more than type stripping (as fixtures/voice-room.mjs loads it)
registerHooks({ load: (url, c, next) => (url.endsWith('/voice/session.ts') ? { format: 'module', shortCircuit: true, source: stripTypeScriptTypes(fs.readFileSync(fileURLToPath(url), 'utf8'), { mode: 'transform' }) } : next(url, c)) });
const { VoiceSession } = await import(pathToFileURL(path.join(ROOT, 'app/src/lib/voice/session.ts')).href);
const NAMES = ['Conn', 'Claude', 'Mango', 'Orchard'];
const ctx = { config: { participants: [{ id: 'human', kind: 'human', name: 'Sam' }, { id: 'voice', kind: 'voice', name: 'Conn' }, ...['Claude', 'Mango', 'Orchard'].map((n) => ({ id: n.toLowerCase(), kind: 'agent', name: n }))] } };

// ---------- the rules ----------
test('B124: a turn that is only a stop (greetings and names around it) is a stop, the same on the app and the server; anything else beside it is an ordinary turn', () => {
  const pure = ['Stop, stop, stop!', 'Mango, stop, stop!', 'Stop.', 'stop', 'Stop it please.', 'Stop, please.', 'Please stop.', 'Mango, stop.', 'Mango stop', 'Stop it, Mango.', 'Quiet!', 'Be quiet please.', 'Enough.', 'Enough now.', 'Hold on.', 'Hang on.', 'Okay, stop talking.', 'No, no, stop.', 'Hey. Stop it please.'];
  const not = [REPLAY.talkover.rows.at(-1).text, 'That is a bother. Stop.', 'Stop. What about the price?', 'Stop. Mango should build a second page.', 'Stop the upload.', "Don't stop.", "Mango doesn't stop.", 'We should stop here and think about it.', "That's enough for now.", 'Hold on to the second one.', 'It is quiet in here.', 'Can you stop the timer?', ''];
  for (const t of pure) { assert.equal(stopCommand(t, NAMES), true, `app: ${t}`); assert.equal(F.stopCommand(ctx, t), true, `server: ${t}`); }
  for (const t of not) { assert.equal(stopCommand(t, NAMES), false, `app: ${t}`); assert.equal(F.stopCommand(ctx, t), false, `server: ${t}`); }
  assert.equal(stopIn('What about the price?', NAMES), null);
});

test('B124: over an agent, a clean sentence of three words of his own cuts it; a go-along word, a hum and an echo do not', () => {
  const R = REPLAY.talkover;
  const line = lineBetween(R.line, 8374 - 1500, 14116, R.clip_ms);
  assert.equal(bargesIn('That is a bother', line, NAMES, true), true, 'cut on 15:50 "This is a problem": three words of his, none the agent\'s');
  assert.equal(bargesIn('Mango keeps going.', line, NAMES, true), true);
  for (const t of ['That is a', 'Great.', 'Mm.', 'Yeah, okay.', 'the layout, the pictures', 'whether guests can read']) assert.equal(bargesIn(t, line, NAMES, true), false, t);
});

test('B124: a reply that tells him he is muted is caught only while he is not', () => {
  for (const t of ["While you're muted, type what you want from this session.", 'Since you are still muted, here is the plan.', "You're muted right now, so", "You're on mute."]) assert.equal(staleMuted(t), true, t);
  for (const t of ['Welcome back. What should we start with?', 'I can mute the timer if you like.', 'The mute button is at the bottom.', "If you're muted, press M to unmute."]) assert.equal(staleMuted(t), false, t);
});

// ---------- the scheduler, replaying the call ----------
const LEARN_MS = 2000; // the room's quiet, so the level knows its floor
async function replayTalkover({ captions = true } = {}) {
  const R = REPLAY.talkover;
  const x = room();
  x.r.state.config.participants.push({ id: 'mango', name: 'Mango' });
  x.r.listening = captions; x.r.connected = true; // connected either way; `captions`: they write words as he speaks
  x.r.db = -70; await x.pass(LEARN_MS);
  x.r.clipEl.duration = R.clip_ms / 1000;
  await x.clip('/mango.mp3', R.line, 'mango'); await x.clipStarts();
  const t0 = Date.now(); let cutAt = null; let creates = x.creates();
  let at = 0;
  const go = async (ms) => { while (at < ms) { x.r.clipEl.currentTime = at / 1000; await x.pass(50); at += 50; if (cutAt === null && x.fates.some((f) => f.status === 'cut')) cutAt = Date.now() - t0; } };
  for (const row of R.rows.slice(1)) {
    await go(row.ms);
    if (row.type === 'speech_started') { x.r.db = -25; x.start(row.item); }
    else if (row.type === 'speech_stopped') { x.r.db = -70; x.stop(row.item); }
    else if (row.type === 'captions') x.words(row.text, false);
    else if (row.type === 'final') { x.sched.hearFinal(row.item, row.text); creates = x.creates(); }
  }
  await go(R.rows.at(-1).ms + 1500);
  return { x, cutAt, createsAfterFinal: creates };
}

test('replay 12 Dec 15:49:49: his voice cuts Mango\'s clip within about 1.5 s although the captions wrote nothing for 5.7 s (was 5.7 s)', async () => {
  const { x, cutAt } = await replayTalkover();
  assert.ok(cutAt !== null, 'cut');
  assert.ok(cutAt >= 8374 && cutAt <= 8374 + SILENT_CAPTIONS_MS + 300, `cut ${cutAt - 8374} ms into his turn`);
  assert.ok(!x.fates.some((f) => f.status === 'cut' && f.heard_ms < 8000), 'the go-along word at 2.2 s cut nothing');
  // his last turn says other things beside the stop: an ordinary turn (the barge-in already cut the speech)
  assert.equal(x.reports.filter((e) => e.type === 'conn.turn' && e.verdict === 'stop').length, 0);
});

test('B124 review: bursts with silence between them are not 1 s of voice; a stop transcript after he began again stops nothing new', async () => {
  const x = room(); x.r.db = -70; await x.pass(LEARN_MS);
  await x.clip('/b.mp3', REPLAY.talkover.line, 'director'); await x.clipStarts();
  x.start('t1');
  for (let i = 0; i < 6; i += 1) { x.r.db = -25; await x.pass(150); x.r.db = -70; await x.pass(250); }
  assert.ok(!x.fates.some((f) => f.status === 'cut'), 'six 150 ms bursts in 2.4 s: no cut');
  // a stop whose final lands after his next turn began: that turn's answer is not stopped
  const y = room();
  y.start('a'); y.stop('a'); await y.pass(100); y.start('b'); await y.pass(100);
  const n = y.sent.length;
  y.sched.hearFinal('a', 'Stop.'); await y.pass(50);
  assert.equal(y.reports.filter((e) => e.type === 'conn.turn' && e.verdict === 'stop').length, 0, 'a newer turn is open');
  assert.ok(y.sent.length >= n);
  // review 2: A begun, then B begun and answered (its verdict given, nothing pending): A's late "Stop." cancels nothing
  const z = room();
  z.start('a'); z.stop('a'); await z.pass(50); z.start('b'); z.words('What is on the list today?'); z.stop('b'); await z.pass(400);
  const id = z.reply('Two things are on it.'); z.ev('output_audio_buffer.started'); await z.pass(50);
  const sent = z.sent.length;
  z.sched.hearFinal('a', 'Stop.'); await z.pass(50);
  assert.ok(!z.sent.slice(sent).some((e) => e.type === 'response.cancel' || e.type === 'output_audio_buffer.clear'), 'B\'s answer plays on');
  z.ev('response.done', { response: { id, status: 'completed', output: [] } });
});

test('B124: with captions that write after a pause (not as he speaks), silence in them still proves nothing: no cut until words', async () => {
  const { cutAt } = await replayTalkover({ captions: false });
  assert.ok(cutAt >= 14116, String(cutAt));
});

test('B124: "stop" over an agent stops it and every line queued behind it, and nothing is answered', async () => {
  const x = room();
  await x.clip('/one.mp3', 'Here is the first of three points about the beds and the seeds.'); await x.clipStarts();
  await x.clip('/two.mp3', 'And here is the second one, about the water.');
  await x.clip('/three.mp3', 'And the third, about the soil.');
  x.r.clipEl.currentTime = 2;
  x.start('t1'); await x.pass(300); x.words('Hey, stop it please.'); await x.pass(100);
  assert.deepEqual(x.fates.filter((f) => f.status !== 'started').map((f) => [f.url, f.status]), [['/one.mp3', 'cut']], 'cut at once; the rest waits for his turn to end');
  x.stop('t1'); x.sched.hearFinal('t1', 'Hey, stop it please.'); await x.pass(1500);
  assert.deepEqual(x.fates.filter((f) => f.status !== 'started').map((f) => [f.url, f.status]), [['/one.mp3', 'cut'], ['/two.mp3', 'dropped'], ['/three.mp3', 'dropped']]);
  assert.equal(x.creates(), 0);
  assert.equal(x.r.state.thinking ?? false, false);
  // "Stop" heard first, then "Stop the timer.": the line is cut, the queued ones still play
  const z = room();
  await z.clip('/five.mp3', 'Here is the first of three points about the beds and the seeds.'); await z.clipStarts();
  await z.clip('/six.mp3', 'And here is the second one, about the water.');
  z.r.clipEl.currentTime = 2;
  z.start('t3'); await z.pass(300); z.words('Stop'); await z.pass(100);
  z.words('Stop the timer.'); z.stop('t3'); z.sched.hearFinal('t3', 'Stop the timer.'); await z.pass(1500);
  assert.ok(!z.fates.some((f) => f.url === '/six.mp3' && f.status === 'dropped'), 'not a stop of everything');
  // a caption "Stop." when the turn closes is not yet a stop: the queued line waits for the final; "Stop the timer." is
  // then answered and the line plays after
  const q = room();
  await q.clip('/q1.mp3', 'Here is the first of three points about the beds and the seeds.'); await q.clipStarts(); q.r.clipEl.currentTime = 2;
  await q.clip('/q2.mp3', 'And here is the second one, about the water.');
  q.start('t4'); await q.pass(300); q.words('Stop.'); await q.pass(100); q.stop('t4'); await q.pass(1500);
  assert.ok(!q.fates.some((f) => f.url === '/q2.mp3'), 'the queued line waits for the final');
  q.sched.hearFinal('t4', 'Stop the timer.'); await q.pass(1500);
  assert.equal(q.creates(), 1, 'answered');
  // the same, and its transcription fails: the captions decide (a stop: the queued line is dropped, nothing answered)
  const f = room();
  await f.clip('/f1.mp3', 'Here is the first of three points about the beds and the seeds.'); await f.clipStarts(); f.r.clipEl.currentTime = 2;
  await f.clip('/f2.mp3', 'And here is the second one, about the water.');
  f.start('t5'); await f.pass(300); f.words('Stop.'); await f.pass(100); f.stop('t5'); await f.pass(500);
  f.sched.transcriptFailed('t5'); await f.pass(1500);
  assert.equal(f.fates.find((x) => x.url === '/f2.mp3')?.status, 'dropped'); assert.equal(f.creates(), 0);
  // an older turn's "Stop." after a newer, empty one: nothing is asked of the host for it
  const o = room();
  o.start('a'); o.stop('a'); await o.pass(50); o.start('b'); await o.pass(50);
  o.sched.hearFinal('a', 'Stop.'); o.stop('b'); o.sched.hearFinal('b', ''); await o.pass(3000);
  assert.equal(o.creates(), 0);
  // a stop and a question: the line stops, and the question is answered
  const y = room();
  await y.clip('/four.mp3', 'Here is the first of three points about the beds and the seeds.'); await y.clipStarts(); y.r.clipEl.currentTime = 2;
  y.start('t2'); await y.pass(300); y.words('Stop. What about the price?'); await y.pass(100);
  assert.equal(y.fates.find((f) => f.url === '/four.mp3' && f.status !== 'started')?.status, 'cut');
  y.stop('t2'); y.sched.hearFinal('t2', 'Stop. What about the price?'); await y.pass(1500);
  assert.equal(y.creates(), 1, 'answered');
});

test('B124 (15:34:17): a reply that tells him he is muted after he unmuted is muted and asked again; while he is muted it plays', async () => {
  const x = room(); x.r.state.muted = false;
  const id = x.reply("While you're muted, type what you want from this session into the chat.");
  assert.deepEqual(x.reports.filter((e) => e.type === 'conn.preempt').map((e) => e.why), ['muted']);
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); await x.pass(100);
  assert.ok(x.sent.some((e) => e.type === 'inject' && /not muted any more/.test(e.text)), 'the redo reads why');
  assert.equal(x.creates(), 1, 'asked again');
  const y = room(); y.r.state.muted = true;
  y.reply("While you're muted, type what you want from this session into the chat.");
  assert.deepEqual(y.reports.filter((e) => e.type === 'conn.preempt').map((e) => e.why), []);
});

test('B124 (15:37:58, 15:52:10, 15:50:13): "I\'m staying out of this one" and "That sounds really frustrating" are muted like a filler', async () => {
  for (const said of ["Got it, I'm staying out of this one so Mango can handle it.", 'That sounds really frustrating. You had to show the screen to prove it.']) {
    const x = room();
    x.reply(said);
    assert.equal(x.reports.filter((e) => e.type === 'conn.preempt').length, 1, said);
  }
});

test('B124 review 3: a tool batch that lands after a spoken stop asks for no new reply', async () => {
  const x = room();
  const id = x.reply(); x.ev('response.output_item.added', { response_id: id, item: { type: 'function_call' } });
  let release; x.r.api.tool = () => new Promise((res) => { release = res; });
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'post_to_chat', arguments: '{}', call_id: 'c_stop' }] } });
  await x.pass(50);
  const n = x.creates();
  x.start('t1'); x.stop('t1'); x.sched.hearFinal('t1', 'Stop.'); await x.pass(100);
  release({ output: { ok: true } }); await x.pass(500);
  assert.equal(x.creates(), n, 'no continuation after the stop');
});

// ---------- the voice session's dispatcher ----------
test('B124 (15:40:24): an inject sent again after a slow ack is delivered, never created twice', async () => {
  const settled = []; const sent = []; const added = [];
  const s = new VoiceSession('voice', true, (_s, ev) => { if (ev.type === 'fermi.settled') settled.push([ev.key, ev.outcome]); if (ev.type === 'conversation.item.added') added.push(ev.item.id); });
  s.open = true; s.dc = { readyState: 'open', send: (j) => sent.push(JSON.parse(j)) };
  const item = { id: 'fl_test_31', type: 'message', role: 'system', content: [{ type: 'input_text', text: 'A note.' }] };
  // the retry is in flight when the server says the item exists: it is there, so it is delivered
  const p = s.inject('inj:fl_test_31', item);
  const ev = sent.at(-1);
  s.receive({ type: 'error', error: { code: 'item_create_duplicate_item_id', event_id: ev.event_id, message: "Error adding item: an item with id 'fl_test_31' already exists." } });
  assert.equal(await p, 'ok');
  assert.deepEqual(added, ['fl_test_31'], 'the server hears it landed (its pending list lets it go)');
  // and once the conversation holds an id, sending it again creates nothing
  s.receive({ type: 'conversation.item.added', item: { id: 'fl_test_32' } });
  const before = sent.length;
  assert.equal(await s.inject('inj:fl_test_32', { ...item, id: 'fl_test_32' }), 'ok');
  assert.equal(sent.length, before, 'not sent again');
  assert.deepEqual(settled.map((x) => x[1]), ['ok', 'ok']);
});
