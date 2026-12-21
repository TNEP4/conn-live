// B143 and B144 (15 Dec, the wedding room, room 3): Conn says nothing to a turn meant for another agent or to praise, its
// meta lines are muted before a syllable is heard (the opener hold), one screen change gets no second line, and "all of
// you take turns" goes round the room. The replay of that room's host lines is test/fixtures/b143-replay.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { room } from './fixtures/scheduler-room.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const L = await import('../app/src/lib/voice/logic.ts');
const REPLAY = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/b143-replay.json'), 'utf8'));
const NAMES = [...REPLAY.host, ...REPLAY.others.flat()];
const who = { host: REPLAY.host, others: REPLAY.others };

/** The reply streamed word by word: the word at which a guard mutes it, and the word at which the hold lets it go. */
function stream(reply) {
  const words = reply.split(' ');
  const resp = { id: 'r', at: 0, audio: false, tool: false, cancelled: false };
  let muted = -1; let settled = -1;
  for (let i = 1; i <= words.length; i++) {
    const t = words.slice(0, i).join(' ');
    if (muted < 0 && L.hostGuard({ transcript: t, resp, now: 10, used: false, host: true, playing: false, names: NAMES, done: i === words.length })) muted = i;
    if (settled < 0 && L.openerSettled(t)) settled = i;
  }
  return { muted, settled, heldUntilMuted: muted > 0 && (settled < 0 || muted < settled) };
}

// ---------- the replay ----------
test('B143 replay: every meta or coaching line of room 3 is either never asked for or muted before its opener is let go; real answers play', (t) => {
  let heardBefore = 0; let heardAfter = 0;
  for (const l of REPLAY.lines) {
    const quiet = l.turn ? L.quietTurn(l.turn, who) : null;
    const s = stream(l.reply);
    if (l.expect !== 'said') { heardBefore += 1; if (!quiet && !s.heldUntilMuted) heardAfter += 1; }
    if (l.expect === 'quiet-turn') assert.ok(quiet, `${l.at}: no reply is asked for "${l.turn}"`);
    else if (l.expect === 'muted') {
      assert.equal(quiet, null, `${l.at}: "${l.turn}" is the host's`);
      assert.ok(s.heldUntilMuted, `${l.at}: "${l.reply}" muted at word ${s.muted}, its audio let go at word ${s.settled}`);
    } else {
      if (l.turn) assert.equal(quiet, null, `${l.at}: "${l.turn}" is the host's`);
      assert.equal(s.muted, -1, `${l.at}: a real answer plays: "${l.reply}"`);
    }
  }
  for (const turn of REPLAY.turns_for_the_host) assert.equal(L.quietTurn(turn, who), null, turn);
  t.diagnostic(`room 3: ${heardBefore} meta, filler or coaching lines were heard; replayed with B143: ${heardAfter}`);
});

test('B143: a turn is not the host\'s when it names another agent and not the host, or only praises; never a call to the room', () => {
  const q = (text, asked = false) => L.quietTurn(text, { ...who, asked });
  for (const text of ['I was talking to Codex.', 'Claude, move on.', 'Please focus on the sections, Claude.', "I'll let Claude answer that, not you, live agent.", 'Not you, Conn. Claude, go on.', 'Could the wedding agent show the home page?', 'Hey Astra, what is going on?']) assert.equal(q(text), 'others', text);
  for (const text of ['Well done, buddy.', 'Sweet.', 'Thanks!', 'Yeah.', 'Perfect, thank you.', 'Nice one, Conn.']) assert.equal(q(text), 'ack', text);
  // a bare yes after the host asked something may be its answer
  for (const text of ['Yeah.', 'Okay.', 'Sure thing.', 'Yes, perfect.']) assert.equal(q(text, true), null, text);
  assert.equal(q('Well done, buddy.', true), 'ack');
  for (const text of ['Conn, ask Codex what it thinks.', 'Everyone, what do you think about Codex?', 'Guys, Claude and Codex, introduce yourselves.', 'What does the wedding page look like?', 'Show me the list.', 'Sweet, next.', 'Claude and Conn, compare notes.']) assert.equal(q(text), null, text);
});

test('B143: the meta and coaching openers of room 3 are caught, and recorded real answers are not', () => {
  const m = (text) => L.metaOpener(text, NAMES);
  for (const text of ["I'm here and listening. If you want me", 'If you want me specifically, just say Conn', 'No worries. If you want Codex to respond', 'just ask it directly', "I'll stay out of its way", "Got it. I'll stay quiet and leave this to Claude", "If you'd like, I can also help you phrase", "I can help you phrase the next check", 'Let me think about how to respond.', 'Happy to help. If you want me to']) assert.ok(m(text), text);
  for (const text of ['I hear you. That question is already with Codex.', 'If it’s out of date, we should fix it based on your words.', 'I’m Conn, your live voice companion.', 'Just say the word and the list opens.', 'Codex has the pricing numbers; ask me for the summary.', 'If you want a shorter list, I can cut it to five.']) assert.ok(!m(text), text);
  assert.ok(L.bareAck('Understood.') && L.bareAck('Got it, happy to help.') && !L.bareAck('Done.') && !L.bareAck('On it.') && !L.bareAck('Understood. The deadline is Friday.'));
  assert.ok(L.thinkingAloud('Let me think about how to explain what you’re seeing.') && !L.thinkingAloud('Let me be clear: it ships Friday.'));
  assert.ok(L.readBackOpener('Got it, you’re pointing to the agenda; let me think'));
});

// ---------- the app's scheduler ----------
async function turn(x, id, words, ms = 900) { x.start(id); await x.pass(300); x.words(words); x.stop(id); await x.pass(ms); }
const quietReports = (x) => x.reports.filter((e) => e.type === 'conn.quiet').map((e) => e.why);

test('B143: a turn naming another agent asks the host for nothing: no reply, no stall reply, nothing when the floor comes back', async () => {
  const x = room();
  await turn(x, 't1', 'Claude, show me the test list please.');
  assert.equal(x.creates(), 0, 'no reply asked for');
  assert.deepEqual(quietReports(x), ['others']);
  await x.pass(7000); // past the 6 s stall watch
  assert.equal(x.creates(), 0, 'the stall watch is excused');
  x.sched.agentFloor('director'); await x.pass(100); x.sched.floorBack({ quiet: true }); await x.pass(2000);
  assert.equal(x.creates(), 0, 'the floor coming back asks nothing for it');
  await turn(x, 't2', 'What time is it in Paris?');
  assert.equal(x.creates(), 1, 'his next turn to the room is answered');
});

test('B143: praise needs no reply; a bare "yeah" after the host asked something is answered', async () => {
  let x = room();
  await turn(x, 't1', 'Well done, buddy.');
  assert.equal(x.creates(), 0); assert.deepEqual(quietReports(x), ['ack']);
  x = room();
  const id = x.reply('Shall I open the list?');
  x.ev('output_audio_buffer.started');
  x.ev('response.output_audio_transcript.done', { response_id: id, item_id: 'i1', transcript: 'Shall I open the list?' });
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); x.ev('output_audio_buffer.stopped'); await x.pass(200);
  const before = x.creates();
  await turn(x, 't1', 'Yeah.');
  assert.equal(x.creates(), before + 1, 'the yes is its answer');
});

test('B143: the final words name another agent after the captions did not: the unheard reply stops and is never asked again', async () => {
  const x = room();
  await turn(x, 't1', 'Show me the test list please.');
  assert.equal(x.creates(), 1);
  const id = x.reply(); // made, nothing said yet
  x.sched.hearFinal('t1', 'Claude, show me the test list please.');
  assert.ok(x.sent.some((e) => e.type === 'response.cancel' && e.response_id === id), 'cancelled');
  assert.equal(x.r.voiceEl.muted, true, 'and muted while it drains');
  x.ev('response.done', { response: { id, status: 'cancelled', output: [] } }); await x.pass(5000);
  assert.equal(x.creates(), 1, 'never asked again');
  assert.equal(x.r.voiceEl.muted, false);
  assert.deepEqual(x.reports.filter((e) => e.type === 'conn.preempt').map((e) => e.why), ['others']);
});

test('B143: the server routed his turn (not_yours): an unheard reply stops, a route steer redoes nothing, a heard reply is never cut', async () => {
  let x = room();
  await turn(x, 't1', 'And one more thing about the beds.');
  let id = x.reply('Sure');
  x.sched.notYours('Nic was talking to Claude');
  assert.ok(x.sent.some((e) => e.type === 'response.cancel' && e.response_id === id));
  x.ev('response.done', { response: { id, status: 'cancelled', output: [] } }); await x.pass(200);
  x.sched.steerLanded('voice', { respond: 'no', inject: 's1', route: true }); await x.pass(3000);
  assert.equal(x.creates(), 1, 'no redo, no stall reply');
  // a reply he has been hearing for a second is left alone (cutting it is the half-second start B143 is about)
  x = room();
  await turn(x, 't1', 'And one more thing about the beds.');
  id = x.reply('The beds are booked for Friday and Saturday, both at the inn.');
  x.ev('output_audio_buffer.started'); await x.pass(1000);
  x.sched.notYours('Nic was talking to Claude');
  assert.ok(!x.sent.some((e) => e.type === 'response.cancel'));
  assert.equal(x.r.voiceEl.muted, false);
});

test('B143: the opener hold: held while idle, let go once the opener passed the guards, kept for a muted meta line, held again when quiet', async () => {
  const x = room();
  assert.deepEqual(x.holds, [400], 'held from the start');
  await turn(x, 't1', 'When is the deadline?');
  let id = x.reply('Sure, the deadline is May first, and the venue is booked.');
  assert.deepEqual(x.holds, [400, null], 'let go: past its opener with no guard fired');
  assert.ok(x.reports.some((e) => e.type === 'conn.opener' && e.why === 'settled' && e.after_audio_ms === null), 'before any audio');
  x.ev('output_audio_buffer.started'); x.ev('response.done', { response: { id, status: 'completed', output: [] } }); x.ev('output_audio_buffer.stopped');
  assert.deepEqual(x.holds, [400, null, 400], 'quiet again: held for the next opener');
  // a meta line: muted, and its audio is never let go
  await turn(x, 't2', 'So what about the flowers?');
  id = x.reply('I’ll stay quiet while Claude handles that.');
  assert.equal(x.r.voiceEl.muted, true);
  assert.deepEqual(x.holds, [400, null, 400], 'still held');
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); await x.pass(100);
  // a short whole reply: held until it is done, then let go
  await turn(x, 't3', 'Is the venue booked?');
  id = x.reply('Yes, it is.');
  assert.equal(x.holds.at(-1), 400, 'too short to judge yet');
  x.ev('response.output_audio_transcript.done', { response_id: id, item_id: 'i3', transcript: 'Yes, it is.' });
  assert.equal(x.holds.at(-1), null, 'done and checked: let go');
});

test('B143: a whole reply that only acknowledges is muted; a second "let me think about how to explain" is muted for good', async () => {
  let x = room();
  await turn(x, 't1', 'Sweet, next.');
  let id = x.reply('Understood.');
  assert.equal(x.r.voiceEl.muted, false, 'it may go on');
  x.ev('response.output_audio_transcript.done', { response_id: id, item_id: 'i1', transcript: 'Understood.' });
  assert.equal(x.r.voiceEl.muted, true);
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); await x.pass(3000);
  assert.equal(x.creates(), 1, 'never asked again');
  // the same opener, then the answer in a second item: that answer is not lost, the reply is asked again
  x = room();
  await turn(x, 't1', 'When is the deadline?');
  id = x.reply('Understood.');
  x.ev('response.output_audio_transcript.done', { response_id: id, item_id: 'i1', transcript: 'Understood.' });
  assert.equal(x.r.voiceEl.muted, true);
  x.ev('response.output_audio_transcript.delta', { response_id: id, item_id: 'i2', delta: ' The deadline is Friday.' });
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); await x.pass(300);
  assert.equal(x.creates(), 2, 'asked again');
  x = room();
  await turn(x, 't1', 'Why is it still loading?');
  id = x.reply('Let me think about how to explain what you are seeing.');
  assert.equal(x.r.voiceEl.muted, true);
  x.s.cancelResponse(); x.ev('response.done', { response: { id, status: 'cancelled', output: [] } }); await x.pass(200);
  assert.equal(x.creates(), 2, 'the filler is asked again once');
  id = x.reply('Let me think about how to explain this one.');
  assert.equal(x.r.voiceEl.muted, true, 'the redo opens the same way: muted');
  x.s.cancelResponse(); x.ev('response.done', { response: { id, status: 'cancelled', output: [] } }); await x.pass(3000);
  assert.equal(x.creates(), 2, 'and not asked a third time');
});

test('B143: a screen change is its own answer: no continuation after a layout tool; any other tool still gets one', async () => {
  let x = room();
  await turn(x, 't1', 'Conn, close the chat window.');
  let id = x.reply('Sure, I can handle that window for you.');
  assert.equal(x.r.voiceEl.muted, true, 'the announcement is muted');
  x.ev('response.output_item.added', { item: { type: 'function_call' } });
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'set_view', call_id: 'v1', arguments: '{}' }] } });
  x.ev('output_audio_buffer.cleared'); await x.pass(500);
  assert.deepEqual(x.r.tools, ['set_view']);
  assert.equal(x.creates(), 1, 'no "Done. The chat panel is closed."');
  assert.ok(quietReports(x).includes('view'));
  await x.pass(2000); assert.equal(x.r.voiceEl.muted, false, 'heard again once its audio is gone');
  x = room();
  await turn(x, 't1', 'Note that down.');
  id = x.reply();
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'record_note', call_id: 'n1', arguments: '{}' }] } }); await x.pass(300);
  assert.equal(x.creates(), 2, 'its continuation');
});
// the server's half (the round of turns, the silent hand-off): test/b144-turns.test.mjs

// ---------- the review (Codex, 15 Dec) ----------
test('B143 review: an acknowledgement that goes on with the answer is asked again once, then plays; a "Yes." to his question is the answer', async () => {
  let x = room();
  await turn(x, 't1', 'When is the deadline?');
  const ackThen = (id) => {
    x.ev('response.output_audio_transcript.done', { response_id: id, item_id: `a_${id}`, transcript: 'Understood.' });
    x.ev('response.output_audio_transcript.delta', { response_id: id, item_id: `b_${id}`, delta: ' The deadline is Friday.' });
  };
  let id = x.reply('Understood.'); ackThen(id);
  assert.equal(x.r.voiceEl.muted, true);
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); await x.pass(600);
  assert.equal(x.creates(), 2, 'asked again once');
  id = x.reply('Understood.'); ackThen(id);
  assert.equal(x.r.voiceEl.muted, false, 'the redo plays: he hears the answer');
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); await x.pass(3000);
  assert.equal(x.creates(), 2, 'and nothing loops');
  x = room();
  await turn(x, 't1', 'Is the venue booked?');
  id = x.reply('Yes.');
  x.ev('response.output_audio_transcript.done', { response_id: id, item_id: 'i1', transcript: 'Yes.' });
  assert.equal(x.r.voiceEl.muted, false, 'his yes-or-no question: "Yes." is the whole answer');
});

test('B143 review: not_yours applies to the turn it names: before its verdict nothing is asked, an older turn changes nothing', async () => {
  let x = room();
  x.start('t1'); await x.pass(300); x.words('Cloud, that price is wrong.'); x.stop('t1');
  x.sched.notYours('Sam asked Claude', 't1'); // lands inside the patience wait, before the verdict
  await x.pass(1500);
  assert.equal(x.creates(), 0, 'its verdict asks for no reply');
  assert.ok(x.reports.some((e) => e.type === 'conn.quiet' && e.why === 'server' && e.item_id === 't1'));
  await turn(x, 't2', 'And what about the flowers?');
  assert.equal(x.creates(), 1, 'the next turn is answered');
  const id = x.reply();
  x.sched.notYours('late', 't1'); // a delayed push for the older turn
  assert.ok(!x.sent.some((e) => e.type === 'response.cancel'), 'never cancels the newer reply');
  x.sched.notYours('Sam asked Codex', 't2');
  assert.ok(x.sent.some((e) => e.type === 'response.cancel' && e.response_id === id), 'its own turn: stopped');
});

test('B143 review: a quiet turn ends the orb\'s thinking; a typed turn after it is a new turn; a late final of praise asks nothing', async () => {
  let x = room();
  let stops = 0; x.sched.onSpokenStop(() => { stops += 1; });
  await turn(x, 't1', 'Well done, buddy.');
  assert.equal(stops, 1, 'index.ts is told nothing will answer it');
  // typed: its filler is asked again, not muted for good as if the spoken praise still held
  x.sched.humanTurn(); x.sched.request('voice', 'now', { reason: 'typed' }); await x.pass(100);
  let id = x.reply('Let me check the list.');
  assert.equal(x.r.voiceEl.muted, true);
  x.s.cancelResponse(); x.ev('response.done', { response: { id, status: 'cancelled', output: [] } }); await x.pass(800);
  assert.equal(x.creates(), 2, 'the redo is asked for');
  x.sched.onSpokenStop(() => {});
  // a turn given up on as no words, whose final lands late as praise: no reply
  x = room();
  x.start('t9'); await x.pass(300); x.stop('t9'); await x.pass(3500);
  assert.equal(x.creates(), 0);
  x.sched.hearFinal('t9', 'Well done, buddy.'); await x.pass(500);
  assert.equal(x.creates(), 0, 'praise, late: still nothing to answer');
});

test('B143 review: a final that takes the agent\'s name back while the host is gated is owed an answer when the gate opens', async () => {
  const x = room();
  x.sched.agentFloor('director'); // an agent holds the floor: the host's auto-response is off
  await turn(x, 't1', 'Claude, how long is the list?');
  assert.equal(x.creates(), 0);
  x.sched.hearFinal('t1', 'How long is the list?'); // the final names nobody: the host's after all
  x.sched.floorBack({ quiet: true }); await x.pass(1500);
  assert.equal(x.creates(), 1, 'answered once the floor came back');
});

test('B143 review: an agenda opening and a change only proposed still get their continuation; a muted opener stays muted while its last audio plays here', async () => {
  let x = room();
  x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: name === 'set_view' ? { applied: false, proposal: 'p1', note: 'proposed' } : { ok: true } }; };
  await turn(x, 't1', 'Conn, show the agenda.');
  let id = x.reply();
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'show_agenda', call_id: 'a_open', arguments: '{}' }] } }); await x.pass(300);
  assert.equal(x.creates(), 2, 'show_agenda: the opening goes on to name the items');
  id = x.reply();
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'set_view', call_id: 'v_proposed', arguments: '{}' }] } }); await x.pass(300);
  assert.equal(x.creates(), 3, 'a change only proposed (applied: false) is not an answer by itself');
  // a meta line drained at the server: still muted for the jitter buffer's own drain, then heard again
  x = room();
  await turn(x, 't1', 'So what about the flowers?');
  id = x.reply('I’ll stay quiet while Claude handles that.');
  x.ev('output_audio_buffer.started');
  x.ev('response.done', { response: { id, status: 'completed', output: [] } });
  x.ev('output_audio_buffer.cleared'); await x.pass(100);
  assert.equal(x.r.voiceEl.muted, true, 'packets sent before the clear may still play here');
  await x.pass(400);
  assert.equal(x.r.voiceEl.muted, true, 'B163: 500 ms on, the held buffer still plays it (436 ms measured)');
  await x.pass(150);
  assert.equal(x.r.voiceEl.muted, false);
});
