// B163 and B165 (16 Dec, the quick test): Conn was heard for a scrap and then cut ("it starts talking then stops after
// half a second"), and it said a line before and after each hand-off. The real scheduler with a mocked clock
// (test/fixtures/scheduler-room.mjs); the timings are the call's own (events.jsonl of 2026-12-16-quick-test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { room } from './fixtures/scheduler-room.mjs';

const L = await import('../app/src/lib/voice/logic.ts');
const { quietRoute, QUIET_ROUTES } = await import('../server/actions.mjs');

async function turn(x, id, words, ms = 900) { x.start(id); await x.pass(300); x.words(words); x.stop(id); await x.pass(ms); }
const preempts = (x) => x.reports.filter((e) => e.type === 'conn.preempt').map((e) => e.why);
const redoSteers = (x) => x.sent.filter((e) => e.type === 'inject' && /^\[DIRECTOR\]/.test(e.text || ''));
/** a reply whose audio starts `after` ms before its opening words reach the app */
async function replyAfterAudio(x, words, after, id = `r${Math.random()}`) {
  x.ev('response.created', { response: { id } });
  x.ev('output_audio_buffer.started');
  if (after) await x.pass(after);
  x.ev('response.output_audio_transcript.delta', { response_id: id, item_id: `i_${id}`, delta: words });
  return id;
}

// ---------- the decision ----------
test('B163: a guard mutes a reply only while none of it can have been heard; past that it plays whole', () => {
  const resp = (audioAt) => ({ id: 'r', at: 0, audio: audioAt !== null, tool: false, cancelled: false, audioAt: audioAt ?? undefined });
  const guard = (t, audioAt, now, grace) => L.hostGuard({ transcript: t, resp: resp(audioAt), now, used: false, host: true, playing: audioAt !== null, grace });
  // the four lines of the call, judged 15 to 84 ms after their audio began (held)
  for (const [t, ms] of [['Got it, let me line', 15], ['Sure, I can switch', 14], ['Sure, I’ll open', 84]]) assert.equal(guard(t, 1000, 1000 + ms, L.unheardFor(true)), 'filler', t);
  assert.equal(L.hostGuard({ transcript: 'I’ll stay quiet for a moment', resp: resp(null), now: 1000, used: false, host: true, playing: false, names: ['Claude'] }), 'meta');
  // held: 120 ms of grace; free (the hold already let go, or never set): 30 ms
  assert.equal(guard('Got it, let me line', 1000, 1000 + L.UNHEARD_HELD_MS + 1, L.unheardFor(true)), null, 'held, judged too late: it plays');
  assert.equal(guard('Got it, let me line', 1000, 1084, L.unheardFor(false)), null, 'not held: 84 ms in is heard already');
  assert.equal(guard('Got it, let me line', 1000, 1020, L.unheardFor(false)), 'filler');
  assert.equal(guard('Got it, let me line', 1000, 1250), 'filler', 'with no grace given the old 300 ms holds (callers that predate B163)');
  // the tail: the hold's target plus slack, above the 436 ms measured (scripts/hold-probe.mjs, F)
  assert.ok(L.MUTED_TAIL_MS >= 436 + 100, `MUTED_TAIL_MS ${L.MUTED_TAIL_MS}`);
});

test('B165: a lead-in before a hand-off is a filler ("Okay, I\'ll send them each a quick prompt")', () => {
  for (const t of ['Okay, I’ll send them each a quick prompt', 'Sure, I’ll send that to Codex', 'Let me prompt Alpha', 'I’ll message Codex']) assert.ok(L.fillerOpener(t), t);
  for (const t of ['I can send you the list? It has three items.', 'Sent.', 'The prompt was too long.']) assert.ok(!L.fillerOpener(t), t);
});

// ---------- the call, replayed ----------
test('B163 (14:11:35): a muted filler that changed the screen stays muted until its held audio has played out here', async () => {
  const x = room();
  await turn(x, 't1', 'Can you please open the whiteboard and focus me in work mode, please?');
  const id = await replyAfterAudio(x, 'Sure, I can switch', 50);
  assert.equal(x.r.voiceEl.muted, true, 'muted 50 ms after its audio began: inside the hold');
  assert.deepEqual(preempts(x), ['filler']);
  x.ev('response.output_audio_transcript.delta', { response_id: id, item_id: `i_${id}`, delta: ' the view for that. Let me set it up.' });
  // the call's own arguments (14:11:36): one call made both changes he asked for (B172 counts them)
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'set_view', call_id: 'v1', arguments: '{"preset":"work","focus":"board.excalidraw","reason":"opening the whiteboard"}' }] } });
  await x.pass(100);
  assert.equal(x.creates(), 1, 'the screen change is the answer: no second line');
  x.ev('output_audio_buffer.cleared');
  await x.pass(500);
  assert.equal(x.r.voiceEl.muted, true, 'B163: 500 ms after the stop the held buffer still plays the muted line (436 ms measured): still muted');
  await x.pass(150);
  assert.equal(x.r.voiceEl.muted, false, 'played out: heard again');
});

test('B163: a reply judged after what the hold can cover plays whole, never cut a syllable in', async () => {
  const x = room();
  await turn(x, 't1', 'What did we land on for the venue?');
  await replyAfterAudio(x, 'Got it, let me line up the venue notes', 150);
  assert.equal(x.r.voiceEl.muted, false);
  assert.deepEqual(preempts(x), []);
});

test('B165 (14:11:09 to 14:11:18): the hand-off is silent: the lead-in of the tool continuation is muted, and nothing follows the ask', async () => {
  const x = room();
  x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: name === 'ask_agent' ? quietRoute({ kind: 'voice' }, { status: 'started', task_id: 't3', routed: 'live', note: 'Say nothing (the task shows on screen).' }) : { ok: true } }; };
  await turn(x, 't1', 'Could you guys please try to each send a message to the chat again?');
  // the first reply: a filler before set_agenda_item, muted; its tool runs and the continuation is asked for
  let id = await replyAfterAudio(x, 'Got it, let me line', 0);
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'set_agenda_item', call_id: 'a1', arguments: '{}' }] } });
  x.ev('output_audio_buffer.cleared');
  await x.pass(100);
  assert.equal(x.creates(), 1, 'B163 review: the continuation waits for the muted line to play out here');
  await x.pass(550);
  assert.equal(x.creates(), 2, 'the continuation, not a redo');
  assert.equal(redoSteers(x).length, 0, 'a muted reply that called a tool is never asked again');
  // the continuation opens with a lead-in before its two asks: muted too (it is no redo)
  await x.pass(200);
  id = await replyAfterAudio(x, 'Okay, I’ll send them each a quick prompt', 0);
  assert.deepEqual(preempts(x), ['filler', 'filler']);
  x.ev('response.done', { response: { id, status: 'completed', output: [
    { type: 'function_call', name: 'ask_agent', call_id: 'k1', arguments: '{"agent":"alpha"}' }, { type: 'function_call', name: 'ask_agent', call_id: 'k2', arguments: '{"agent":"codex"}' }] } });
  x.ev('output_audio_buffer.cleared');
  await x.pass(2000);
  assert.equal(x.creates(), 2, 'no line after the asks ("Watching for those bubbles now")');
  assert.equal(redoSteers(x).length, 0);
  assert.equal(x.r.voiceEl.muted, false, 'heard again once it has drained');
});

test('B165: the turn\'s one redo still plays whatever it says (the guard cannot loop)', async () => {
  const x = room();
  await turn(x, 't1', 'Where are we on the budget?');
  let id = await replyAfterAudio(x, 'Let me check the budget', 0);
  x.ev('response.done', { response: { id, status: 'completed', output: [] } });
  x.ev('output_audio_buffer.cleared');
  await x.pass(100);
  assert.equal(redoSteers(x).length, 1, 'words only: asked again once');
  await x.pass(700);
  assert.equal(x.creates(), 2, 'created once the muted line has played out');
  id = await replyAfterAudio(x, 'Let me check: forty dollars left.', 0);
  assert.deepEqual(preempts(x), ['filler'], 'the redo is not muted');
});

test('B165: a hand-off the room took tells the app to ask for no line after it; one waiting on an offline session does not', () => {
  for (const routed of QUIET_ROUTES) assert.equal(quietRoute({ kind: 'voice' }, { routed }).no_reply, true, routed);
  assert.equal(quietRoute({ kind: 'voice' }, { routed: 'offline', note: 'Alpha is offline' }).no_reply, undefined, 'the human is told it waits');
  assert.equal(quietRoute({ kind: 'voice' }, { routed: 'live', reply_required: true }).no_reply, undefined, 'review: a result that needs words (model limit) is never quiet');
  assert.equal(quietRoute({ kind: 'agent' }, { routed: 'live' }).no_reply, undefined, 'only the voice\'s own calls');
});

// ---------- the review round (Codex, 16 Dec) ----------
test('B163 review (P1): the redo waits for the muted line to play out instead of being muted itself', async () => {
  const x = room();
  await turn(x, 't1', 'Where are we on the budget?');
  const id = await replyAfterAudio(x, 'Let me check the budget', 0);
  x.ev('response.done', { response: { id, status: 'completed', output: [] } });
  x.ev('output_audio_buffer.cleared');
  await x.pass(50);
  assert.equal(redoSteers(x).length, 1, 'asked again');
  assert.equal(x.creates(), 1, 'not created yet: the muted line still plays out here');
  await x.pass(450);
  assert.equal(x.creates(), 1, 'still draining at 500 ms');
  await x.pass(150);
  assert.equal(x.creates(), 2, 'created once drained');
  const redo = await replyAfterAudio(x, 'Forty dollars left.', 0);
  assert.equal(x.r.voiceEl.muted, false, 'the redo is heard, whole');
  x.ev('response.done', { response: { id: redo, status: 'completed', output: [] } });
  x.ev('output_audio_buffer.stopped');
  await x.pass(100);
  assert.equal(x.sched.heard('voice'), true, 'heard: its audio ends thinking in the app (index.ts thinkingAfter)');
});

test('B163 review (P1): a reply the server made during the drain (400 ms in, over by 550) settles thinking once the drain ends', async () => {
  const x = room();
  await turn(x, 't1', 'Where are we on the budget?');
  const id = await replyAfterAudio(x, 'Let me check the budget', 0);
  x.ev('response.done', { response: { id, status: 'completed', output: [] } });
  x.ev('output_audio_buffer.cleared');
  await x.pass(400);
  const quick = await replyAfterAudio(x, 'Forty.', 0, 'quick');
  await x.pass(150);
  x.ev('response.done', { response: { id: quick, status: 'completed', output: [] } });
  x.ev('output_audio_buffer.stopped');
  await x.pass(300);
  assert.equal(x.r.voiceEl.muted, false);
  assert.equal(x.r.state.thinking, false, 'not stuck on thinking');
  await x.pass(2000);
  assert.equal(x.creates(), 1, 'the queued redo was answered by that reply: nothing more is asked');
});

test('B165 review (P2): one retry per turn, across tool continuations (redo, then a tool, then a filler again)', async () => {
  const x = room();
  await turn(x, 't1', 'Note that the budget is forty dollars.');
  let id = await replyAfterAudio(x, 'Let me check the budget', 0);
  x.ev('response.done', { response: { id, status: 'completed', output: [] } });
  x.ev('output_audio_buffer.cleared');
  await x.pass(700);
  assert.equal(redoSteers(x).length, 1);
  // the redo calls a tool: its words play (the turn's retry is spent)
  id = await replyAfterAudio(x, 'Let me note that', 0);
  assert.equal(x.r.voiceEl.muted, false, 'the redo plays');
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'record_note', call_id: 'n1', arguments: '{}' }] } });
  x.ev('output_audio_buffer.stopped');
  await x.pass(200);
  // the tool's continuation opens with a filler, words only: it plays, and no second redo is asked
  id = await replyAfterAudio(x, 'Let me check the list', 0);
  assert.equal(x.r.voiceEl.muted, false, 'not muted: the retry is spent');
  x.ev('response.done', { response: { id, status: 'completed', output: [] } });
  x.ev('output_audio_buffer.stopped');
  await x.pass(2000);
  assert.equal(redoSteers(x).length, 1, 'one steer for the turn');
  assert.deepEqual(preempts(x), ['filler']);
});

test('B163 review (P2): where the receiver cannot hold audio, the free grace applies (30 ms), not the held one', async () => {
  let x = room();
  x.r.holdWorks = false; x.sched.reset(); x = room(); x.r.holdWorks = false;
  x.s.hold(400); // the hold is asked for again, and refused
  await turn(x, 't1', 'Where are we on the budget?');
  await replyAfterAudio(x, 'Let me check the budget', 100);
  assert.equal(x.r.voiceEl.muted, false, '100 ms in with no hold: heard already, so it plays');
  assert.deepEqual(preempts(x), []);
  x = room(); // the hold takes
  await turn(x, 't1', 'Where are we on the budget?');
  await replyAfterAudio(x, 'Let me check the budget', 100);
  assert.equal(x.r.voiceEl.muted, true, '100 ms in, held: still unheard');
});
