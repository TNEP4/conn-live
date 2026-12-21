// B132 (15 Dec, the wedding room: "Conn is repeating itself too much"): the host's meta lines ("I'm holding while Claude
// leads the walkthrough", "I should stay quiet while Wedding is presenting...") are muted like a filler and never asked
// again. The rules (logic.ts) and the real scheduler in a stubbed browser (fixtures/scheduler-room.mjs, mocked timers).
// Synthetic lines with made-up names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { room as schedRoom } from './fixtures/scheduler-room.mjs';

const { metaOpener, hostGuard } = await import('../app/src/lib/voice/logic.ts');

// ---------- B132: the host's meta lines ----------
const NAMES = ['Quill', 'Fennel', 'Claude', 'Conn'];
test('B132: a line about the host\'s own silence or role, or a room voice\'s silence, is a meta line; answers are not', () => {
  for (const t of [
    "I'm holding while Quill leads the walkthrough.", 'Okay, I’ll hold here while Quill takes that forward. When it lands, we can look at it.', "Okay. I'll hold here while Fennel works.",
    "I should stay quiet while Fennel is presenting. If you want me to jump in, just say my name.", 'Great. I’ll stay quiet and let the tour finish.',
    "I'm here and I'll hold steady while Quill handles that.", 'Quill isn’t responding right now. You can ask Fennel instead.', 'If you want me to jump in, say my name.',
    "I'll let Fennel take it from here.", 'Standing by.', "I'm holding.", "I'm just the host here.", 'Fennel hasn’t answered yet.',
  ]) assert.ok(metaOpener(t, NAMES), t);
  for (const t of [
    'Yes, I can hear you clearly.', "I'll keep the plum list open for you.", 'I would wait until Friday to book the barn.', "I'd stay with the second menu: it is cheaper.",
    "I'll hold that thought and come back to it.", "I'll let you know when the quince page lands.", 'Three things are on the agenda: the barn, the menu and the lanterns.',
    // B132 review: someone or something that is not in the room is an answer, not a line about the room's silence
    "Gmail isn't responding. Try reloading.", "She hasn't answered yet.",
  ]) assert.ok(!metaOpener(t, NAMES), t);
  assert.ok(!metaOpener('Quill isn’t responding right now.'), 'no names known: never a guess');
  // B132 review: the end of the words so far is not the end of the line ("I'll hold" may go on "that thought")
  for (const t of ["I'll hold", "I'm holding", 'Standing by']) assert.ok(!metaOpener(t, NAMES), t);
  // muted every time, even when the turn's one guarded redo is used up (Nic heard "I should stay quiet..." as a redo)
  const r = { at: 0, audio: false, tool: false, cancelled: false };
  const o = { resp: r, now: 100, used: true, host: true, playing: false, names: NAMES };
  assert.equal(hostGuard({ ...o, transcript: 'I should stay quiet while Fennel' }), 'meta');
  assert.equal(hostGuard({ ...o, transcript: 'Let me check the current state' }), null, 'a filler once the redo is used: not muted again');
  assert.equal(hostGuard({ ...o, used: false, transcript: 'Let me check the current state' }), 'filler');
  assert.equal(hostGuard({ ...o, resp: { ...r, tool: true }, transcript: "I'm holding while Quill" }), null, 'a tool call runs as before');
});

test('B132: the scheduler mutes a meta line and never asks again; a filler\'s redo that turns meta is muted too', async () => {
  // a meta line on its own: muted, words only, so the reply ends and nothing is asked again
  let x = schedRoom();
  let id = x.reply("I'm holding while Alpha leads the tour.");
  assert.equal(x.r.voiceEl.muted, true, 'muted before the ear gets it');
  assert.deepEqual(x.reports.filter((e) => e.type === 'conn.preempt').map((e) => e.why), ['meta']);
  const before = x.creates();
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); await x.pass(5000);
  assert.equal(x.creates(), before, 'no redo: saying nothing is what it meant');
  assert.ok(!x.sent.some((e) => e.type === 'inject' && /DIRECTOR/.test(e.text || '')), 'no steer to try again');
  assert.equal(x.reports.find((e) => e.type === 'conn.filler')?.outcome, 'meta');
  assert.equal(x.r.voiceEl.muted, false, 'the voice is heard again for the next turn');
  // 08:16:15 to 08:16:19: "Let me check..." was muted as a filler, and its redo said "I should stay quiet..."
  x = schedRoom();
  x.start('t1'); await x.pass(300); x.words('What is going on with the lanterns?'); x.stop('t1'); await x.pass(900);
  id = x.reply('Let me check the current state and give you a quick readout.');
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); await x.pass(300);
  const asked = x.creates();
  id = x.reply('I should stay quiet while Alpha'); // the words come in pieces: the opener is judged on the first ones
  x.ev('response.output_audio_transcript.delta', { response_id: id, item_id: `i_${id}`, delta: ' is presenting. If you want me to jump in, just say my name.' });
  assert.deepEqual(x.reports.filter((e) => e.type === 'conn.preempt').map((e) => e.why), ['filler', 'meta']);
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); await x.pass(5000);
  assert.equal(x.creates(), asked, 'the meta redo is not asked again');
});

// B132 review (P1): the reply was done while its audio still played; unmuting then let the rest of it be heard
test('B132 review: a meta reply stays muted until its audio has drained, and never shows as speaking', async () => {
  const x = schedRoom();
  const id = x.reply("I'm holding while Alpha leads the tour.");
  x.ev('output_audio_buffer.started');
  x.ev('response.done', { response: { id, status: 'completed', output: [] } });
  await x.pass(100);
  assert.ok(x.sent.some((e) => e.type === 'output_audio_buffer.clear'), 'its audio is cleared');
  assert.equal(x.r.voiceEl.muted, true, 'still muted while it drains');
  assert.equal(x.r.state.voiceTalking, false, 'nobody is shown speaking');
  // the clear is slow: it is asked for again, and the voice stays muted
  await x.pass(1600);
  assert.equal(x.r.voiceEl.muted, true);
  assert.ok(x.sent.filter((e) => e.type === 'output_audio_buffer.clear').length >= 2, 'asked again');
  // a new reply made meanwhile does not lift the mute over the old audio
  x.reply('The barn seats forty.');
  assert.equal(x.r.voiceEl.muted, true);
  x.ev('output_audio_buffer.cleared'); await x.pass(50);
  assert.equal(x.r.voiceEl.muted, true, 'B143 review: what was sent before the clear still plays out here, muted');
  await x.pass(600);
  assert.equal(x.r.voiceEl.muted, false, 'drained: heard again (B163: MUTED_TAIL_MS)');
  assert.equal(x.creates(), 0, 'no redo was asked for');
});
