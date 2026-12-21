// B157, the app's half (the server's is test/b157-conn-quieter.test.mjs): after a muted filler, a tool whose result
// says `no_reply` is the whole answer (15 Dec 15:00:21, "All set, the agenda is closed again. Back to Alpha."), and a
// reply opening "I can't change your Mac's audio device from here" (16:25:04) is muted and asked again to hand it to
// the director silently. Mock timers (the scheduler fixture).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { room as schedRoom } from './fixtures/scheduler-room.mjs';

const L = await import('../app/src/lib/voice/logic.ts');

async function turn(x, id, words, ms = 900) { x.start(id); await x.pass(300); x.words(words); x.stop(id); await x.pass(ms); }

test('B157: after a muted filler, a tool whose result says no_reply is the whole answer; another tool still gets its line', async () => {
  let x = schedRoom();
  x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { ok: true, applied: true, open: false, no_reply: true, note: 'that is the answer' } }; };
  await turn(x, 't1', 'Okay, sweet, you can close it off, Conn, and now back to Fennel.');
  const id = x.reply('Got it, one moment while I adjust the view.');
  assert.equal(x.r.voiceEl.muted, true, 'the filler is muted');
  x.ev('response.output_item.added', { item: { type: 'function_call' } });
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'show_agenda', call_id: 'a1', arguments: '{"open":false}' }] } });
  x.ev('output_audio_buffer.cleared'); await x.pass(500);
  assert.deepEqual(x.r.tools, ['show_agenda']);
  assert.equal(x.creates(), 1, 'no "All set, the agenda is closed again. Back to Fennel."');
  assert.ok(x.reports.some((e) => e.type === 'conn.quiet' && e.why === 'view'));
  // a refused result (applied: false) still gets its continuation
  x = schedRoom();
  x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { applied: false, no_reply: true } }; };
  await turn(x, 't1', 'Conn, close the agenda.');
  const id2 = x.reply();
  x.ev('response.done', { response: { id: id2, status: 'completed', output: [{ type: 'function_call', name: 'show_agenda', call_id: 'a2', arguments: '{}' }] } }); await x.pass(300);
  assert.equal(x.creates(), 2);
});

test('B157: "I can\'t change your Mac\'s audio" is muted and asked again to hand it over; a redo saying it again is not asked a third time', async () => {
  for (const t of ['I can’t change your Mac’s audio device from here.', 'Unfortunately, I can’t directly add a voice for Claude.', 'I don’t have access to your sound settings.', 'Sorry, I’m not able to fix that from here.', 'I can’t open that exact board from here.'])
    assert.ok(L.cantOpener(t), t);
  for (const t of ['I can’t wait to see the orchard page.', 'I can’t tell yet, it depends on the soil.', 'You can’t change the date after Friday.', 'Claude can’t hear you yet.', 'It cannot be done before May.'])
    assert.ok(!L.cantOpener(t), t);
  const x = schedRoom();
  await turn(x, 't1', 'Conn, my AirPods, could you fix that up?');
  let id = x.reply('I can’t change your Mac’s audio'); // (streamed: its first words decide)
  x.ev('response.output_audio_transcript.delta', { response_id: id, item_id: `i_${id}`, delta: ' device from here. What I can do is suggest a quick checklist.' });
  assert.equal(x.r.voiceEl.muted, true, 'not a syllable heard');
  assert.ok(x.reports.some((e) => e.type === 'conn.preempt' && e.why === 'cant'));
  x.s.cancelResponse(); x.ev('response.done', { response: { id, status: 'cancelled', output: [] } }); await x.pass(300);
  assert.equal(x.creates(), 2, 'asked again');
  assert.match(x.sent.filter((e) => e.type === 'inject').at(-1).text, /call handoff now/);
  id = x.reply('I can’t change that from here either.');
  assert.equal(x.r.voiceEl.muted, true, 'the redo opens the same way: muted');
  x.s.cancelResponse(); x.ev('response.done', { response: { id, status: 'cancelled', output: [] } }); await x.pass(3000);
  assert.equal(x.creates(), 2, 'not asked a third time');
});


// ---------- the review (Codex GPT-6.3 Astra, 15 Dec) ----------
test('B157 review (P1): "I can\'t" streamed in short deltas keeps its reason: the hand-over is asked for', async () => {
  const x = schedRoom();
  await turn(x, 't1', 'Conn, my AirPods, could you fix that up?');
  const id = x.reply('I can’t');
  for (const d of [' change', ' your Mac’s', ' audio device.']) x.ev('response.output_audio_transcript.delta', { response_id: id, item_id: `i_${id}`, delta: d });
  assert.equal(x.r.voiceEl.muted, true);
  assert.deepEqual(x.reports.filter((e) => e.type === 'conn.preempt').map((e) => e.why), ['cant'], 'one mute, still "cant"');
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); await x.pass(300);
  assert.equal(x.creates(), 2, 'asked again');
  assert.match(x.sent.filter((e) => e.type === 'inject').at(-1).text, /call handoff now/);
});

test('B157 review: an affirmative "that\'s something I can" is no refusal; a room with no director keeps the line', () => {
  for (const t of ['That’s something I can answer.', 'That’s something I could check right now.', 'I can change the view for you.']) assert.ok(!L.cantOpener(t), t);
  for (const t of ['That’s not something I can change.', 'That’s outside what I can do from here.']) assert.ok(L.cantOpener(t), t);
  const resp = { id: 'r', at: 0, audio: false, tool: false, cancelled: false };
  const g = (director) => L.hostGuard({ transcript: 'I can’t change your Mac’s audio', resp, now: 10, used: false, host: true, playing: false, names: [], director });
  assert.equal(g(true), 'cant'); assert.equal(g(undefined), 'cant'); assert.equal(g(false), null, 'nobody to hand it to');
});

test('B157 review: a muted filler answered by a no_reply tool settles the turn: nothing owed after it', async () => {
  const x = schedRoom();
  x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { ok: true, applied: true, no_reply: true } }; };
  await turn(x, 't1', 'Okay, sweet, you can close it off, Conn.');
  const id = x.reply('Got it, one moment while I adjust the view.');
  x.ev('response.output_item.added', { item: { type: 'function_call' } });
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'show_agenda', call_id: 'a_settle', arguments: '{"open":false}' }] } });
  x.ev('output_audio_buffer.cleared'); await x.pass(10_000);
  assert.equal(x.creates(), 1, 'no line, no stall reply');
  assert.equal(x.sched.owedTurn(), null, 'nothing carried into a renewed session');
});
