// The review of fix/s14-voice (Codex GPT-6.3 Astra, 16 Dec): one replay per finding, on the real scheduler with a
// mocked clock (test/fixtures/scheduler-room.mjs). The show_agenda result in a short room is in b168-quick-room.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { room } from './fixtures/scheduler-room.mjs';

const L = await import('../app/src/lib/voice/logic.ts');
const T = await import('../app/src/lib/voice/turn.ts');

function callRoom() { const x = room(); x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { ok: true } }; }; x.r.state.config.participants.find((p) => p.id === 'voice').aliases = ['Con', 'Khan', 'Kon']; return x; }
function duckRoom() { const x = callRoom(); x.s.turnDetection = { type: 'semantic_vad', create_response: false, interrupt_response: false }; x.r.voiceEl.volume = 1; return x; }
async function turn(x, id, words, ms = 900) { x.start(id); await x.pass(300); x.words(words); x.stop(id); await x.pass(ms); }
const steers = (x) => x.sent.filter((e) => e.type === 'inject' && /^\[DIRECTOR\] Done on screen/.test(e.text || ''));
let n = 0;
const call = (name, args) => ({ type: 'function_call', name, call_id: `rv${++n}`, arguments: JSON.stringify(args) });
/** a reply: its words heard in full (if any), then its calls */
async function reply(x, id, words, calls = []) {
  x.ev('response.created', { response: { id } });
  if (words) {
    x.ev('output_audio_buffer.started');
    x.ev('response.output_audio_transcript.delta', { response_id: id, item_id: `i_${id}`, delta: words });
    x.ev('response.output_audio_transcript.done', { response_id: id, item_id: `i_${id}`, transcript: words });
  }
  x.ev('response.done', { response: { id, status: 'completed', output: calls } });
  if (words) x.ev('output_audio_buffer.stopped');
  await x.pass(100);
}

test('P1: the words owed are asked until an answer is heard, through a tool-only continuation; an answer already heard is not asked again', async () => {
  const x = callRoom();
  await turn(x, 't1', 'Close the panel, open the whiteboard and explain the plan.');
  await reply(x, 'r1', '', [call('set_view', { close: 'panel', reason: 'x' })]);
  assert.equal(steers(x).length, 1);
  await reply(x, 'r2', '', [call('set_view', { artifact: 'board.excalidraw', reason: 'x' })]); // the second change, no words
  assert.equal(steers(x).length, 2, 'the explanation is still owed');
  assert.match(steers(x)[1].text, /answer the part of the human's ask he wanted to hear/);
  const y = callRoom();
  await turn(y, 't1', "Close the agenda and tell me what's next.");
  await reply(y, 'r1', 'Next is the bubbles item: everyone posts at once.', [call('set_view', { close: 'panel', reason: 'x' })]);
  assert.equal(steers(y).length, 0, 'answered aloud with the change: nothing more');
});

test('P1: calls started early run one after another, in the voice\'s order', async () => {
  const x = callRoom();
  const log = [];
  x.r.api.tool = async (name, args) => { const a = JSON.parse(args).tag; log.push(`start ${a}`); await new Promise((r) => setTimeout(r, a === 'close' ? 400 : 10)); log.push(`end ${a}`); return { output: { ok: true } }; };
  await turn(x, 't1', 'Close the panel and open the settings.');
  x.ev('response.created', { response: { id: 'r1' } });
  const a = call('set_view', { close: 'panel', tag: 'close' }); const b = call('set_view', { panel: 'settings', tag: 'settings' });
  x.ev('response.output_item.done', { response_id: 'r1', item: a });
  x.ev('response.output_item.done', { response_id: 'r1', item: b });
  await x.pass(600);
  assert.deepEqual(log, ['start close', 'end close', 'start settings', 'end settings']);
});

test('P1: a ducked host\'s line heard back whole after it ended is its echo, never his turn', async () => {
  const x = duckRoom();
  await turn(x, 't0', 'Can you close the whiteboard?');
  const line = 'Okay, the whiteboard is closed now and the chat panel is open on the right side for you.';
  x.ev('response.created', { response: { id: 'say1' } });
  x.ev('output_audio_buffer.started');
  x.ev('response.output_audio_transcript.delta', { response_id: 'say1', item_id: 'i_say1', delta: line });
  x.ev('response.done', { response: { id: 'say1', status: 'completed', output: [] } });
  await x.pass(1500);
  const creates = x.creates();
  x.start('e1'); await x.pass(800);
  x.ev('output_audio_buffer.stopped'); // the line ends while the echo is still heard
  await x.pass(200); x.stop('e1');
  x.sched.hearFinal('e1', 'the whiteboard is closed now and the chat panel is open on the right side for you');
  await x.pass(3000);
  assert.equal(x.creates(), creates, 'no reply to its own echo');
});

test('P2: a sound with no words does not drop the rest of the ask', async () => {
  const x = callRoom();
  await turn(x, 't1', 'Close the panel and open the whiteboard.');
  x.ev('response.created', { response: { id: 'r1' } });
  x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [call('set_view', { close: 'panel', reason: 'x' })] } });
  x.start('n1'); // a cough, before the rest is made
  await x.pass(600);
  x.stop('n1'); x.sched.hearFinal('n1', '');
  await x.pass(3500);
  assert.equal(steers(x).length, 1, 'the rest is still asked for');
  assert.equal(x.creates(), 2);
});

test('P2: the rest\'s mute belongs to its request: a stop drops both, and the goodbye after it is heard', async () => {
  const x = callRoom();
  await turn(x, 't1', 'Close the panel and open the whiteboard.');
  x.ev('response.created', { response: { id: 'r1' } });
  x.ev('output_audio_buffer.started');
  x.ev('response.output_audio_transcript.delta', { response_id: 'r1', item_id: 'i_r1', delta: 'Got it, I’ll switch' }); // a filler: muted, drains
  x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [call('set_view', { close: 'panel', reason: 'x' })] } });
  x.ev('output_audio_buffer.cleared');
  await x.pass(100); // the rest waits for the drain
  x.sched.interrupt('stop');
  await x.pass(800);
  x.sched.request('voice', 'goodbye');
  x.ev('response.created', { response: { id: 'bye' } });
  assert.ok(!x.reports.some((e) => e.type === 'conn.preempt' && e.why === 'rest'), 'the goodbye is not muted as the rest');
});

test('P2: an early call whose session ended during the flush never runs', async () => {
  const x = callRoom();
  await turn(x, 't1', 'Open the chat.');
  x.sched.setBeforeTool(() => new Promise((r) => setTimeout(r, 200)));
  try {
    x.ev('response.created', { response: { id: 'r1' } });
    x.ev('response.output_item.done', { response_id: 'r1', item: call('post_to_chat', { markdown: 'x' }) });
    x.sched.reset();
    await x.pass(400);
    assert.deepEqual(x.r.tools, []);
  } finally { x.sched.setBeforeTool(async () => {}); }
});

test('P2: screen operations, not argument keys; highlight counts', () => {
  assert.equal(L.callEffects('set_ui', '{"captions":true,"captions_mode":"me"}'), 1);
  assert.equal(L.callEffects('set_view', '{"panel":"telemetry","telemetry":{"view":"usage"},"reason":"x"}'), 1);
  assert.equal(L.callEffects('set_view', '{"artifact":"plan.md","highlight":"Pricing"}'), 2);
  assert.equal(L.callEffects('set_view', '{"preset":"work","focus":"board.excalidraw"}'), 2);
  assert.deepEqual(L.askLeft('Turn captions on just for me and open the chat', 1, false), { acts: 1, talk: false }, 'the chat is still to open');
});

test('P2: a question in the same sentence as an action is owed its answer', () => {
  assert.deepEqual(L.askParts("Open the chat and what's next?"), { acts: 1, talk: true });
  assert.deepEqual(L.askParts('Close the agenda, what should we do first?'), { acts: 1, talk: true });
  assert.deepEqual(L.askParts('Can you open the chat?'), { acts: 1, talk: false });
  assert.deepEqual(L.askParts('Did you pick up Claude, but she did one of the things.'), { acts: 0, talk: false }, 'no question mark: not a question');
});

test('P2: a loud echo (-25 dB) is shown by its captions before the captioned fallback could cut', async () => {
  const x = duckRoom();
  await turn(x, 't0', 'Can you close the whiteboard?');
  x.ev('response.created', { response: { id: 'say1' } });
  x.ev('output_audio_buffer.started');
  x.ev('response.output_audio_transcript.delta', { response_id: 'say1', item_id: 'i_say1', delta: 'Okay, I’ll make those changes in sequence so nothing steps on anything else, then the chat.' });
  await x.pass(1500);
  const c0 = x.sent.filter((e) => e.type === 'output_audio_buffer.clear').length;
  x.r.db = -25; x.start('e1');
  await x.pass(1000); // the captions' lag, the echo loud all along
  x.words('those changes in sequence so nothing steps', false);
  await x.pass(1500);
  assert.equal(x.sent.filter((e) => e.type === 'output_audio_buffer.clear').length, c0, 'not cut');
  assert.ok(T.HOST_SILENT_MS >= 1200);
});

test('P2: the host\'s name with no comma after it opens a clause', async () => {
  assert.deepEqual(L.askParts('Conn close the panel and open the whiteboard', ['Conn', 'Con']), { acts: 2, talk: false });
  const x = callRoom();
  await turn(x, 't1', 'Conn close the panel and open the whiteboard');
  await reply(x, 'r1', '', [call('set_view', { close: 'panel', reason: 'x' })]);
  assert.equal(steers(x).length, 1);
});

test('P3: a muted rest stays out of what the other voices hear', async () => {
  const x = callRoom();
  await turn(x, 't1', 'Close the panel and open the whiteboard.');
  await reply(x, 'r1', '', [call('set_view', { close: 'panel', reason: 'x' })]);
  x.ev('response.created', { response: { id: 'r2' } });
  assert.ok(x.reports.some((e) => e.type === 'conn.preempt' && e.why === 'rest'));
  assert.equal(x.s.interrupted, true, 'marked unheard after the response reset: never broadcast as said');
});
