// S14 (16 Dec, Test 2): B172 (Conn did only the first part of a multi-step ask), B173 (a sound with no words cut Conn
// mid-line) and B184 (a 22 s opening in a 5-minute room). The real scheduler with a mocked clock
// (test/fixtures/scheduler-room.mjs); the words and timings are the call's own (events.jsonl of 2026-12-16-test-2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { room } from './fixtures/scheduler-room.mjs';

const L = await import('../app/src/lib/voice/logic.ts');

/** a room whose host answers to "Con" as in the call's config */
function callRoom() { const x = room(); x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { ok: true } }; }; x.r.state.config.participants.find((p) => p.id === 'voice').aliases = ['Con', 'Khan', 'Kon']; return x; }
async function turn(x, id, words, ms = 900) { x.start(id); await x.pass(300); x.words(words); x.stop(id); await x.pass(ms); }
const steers = (x) => x.sent.filter((e) => e.type === 'inject' && /^\[DIRECTOR\] Done on screen/.test(e.text || ''));
let callN = 0; // call ids are unique across the file: the scheduler runs each call id once
const call = (name, args, id) => ({ type: 'function_call', name, call_id: `${id}_${++callN}`, arguments: JSON.stringify(args) });
/** the provider makes a reply: optional words, then its calls */
async function replyWith(x, words, calls = [], id = `r${Math.random()}`) {
  x.ev('response.created', { response: { id } });
  if (words) {
    x.ev('output_audio_buffer.started');
    x.ev('response.output_audio_transcript.delta', { response_id: id, item_id: `i_${id}`, delta: words });
  }
  x.ev('response.done', { response: { id, status: 'completed', output: calls } });
  if (words) x.ev('output_audio_buffer.stopped');
  await x.pass(50);
  return id;
}

// ---------- B172: the ask's parts ----------
test('B172: the parts of an ask, counted from its words', () => {
  const p = (t) => L.askParts(t);
  assert.deepEqual(p('Now close the side panel and open up the whiteboard, please.'), { acts: 2, talk: false });
  assert.deepEqual(p('Did you pick up Claude, but she did one of the things and not two things at once. Con, can you please close the whiteboard, turn the app dark mode, and then open up the chat.'), { acts: 3, talk: false });
  assert.equal(p("All right, could you guys take it away and walk me through it? You can close the agenda UI, but then help me introduce what I'm supposed to be doing and how it works.").talk, true);
  // one change each: no rest is owed after one call
  for (const t of ['Now open up the telemetry panel, please.', 'Okay, can you please close the agenda?', 'Perfect. Now open up the asset tab.', 'Go ahead and open the chat.', "Okay, we'll figure out if it's annoying or not. Con, can you please turn the UI light mode?"]) {
    assert.ok(p(t).acts <= 1 && !p(t).talk, t);
  }
  assert.deepEqual(p("What's on the agenda? Open it."), { acts: 1, talk: true });
  // what a call did: set_view's targets, never its reason
  assert.equal(L.callEffects('set_view', '{"close":"panel","reason":"closing the side panel"}'), 1);
  assert.equal(L.callEffects('set_view', '{"preset":"work","focus":"board.excalidraw","reason":"opening the whiteboard"}'), 2);
  assert.equal(L.callEffects('show_agenda', '{"open":false}'), 1);
  assert.equal(L.askLeft('Now close the side panel and open up the whiteboard, please.', 1, false).acts, 1);
  assert.equal(L.askLeft('Now close the side panel and open up the whiteboard, please.', 2, false), null);
});

// ---------- B172: the call, replayed ----------
test('B172 (22:13:01): "close the side panel and open up the whiteboard": after the muted filler and the first call, the rest is asked for, and its words are not heard', async () => {
  const x = callRoom();
  await turn(x, 't1', 'Now close the side panel and open up the whiteboard, please.');
  const before = x.creates();
  // the reply opened with filler (muted, B14) and called set_view close=panel only
  const id = 'r1';
  x.ev('response.created', { response: { id } });
  x.ev('output_audio_buffer.started');
  x.ev('response.output_audio_transcript.delta', { response_id: id, item_id: 'i_r1', delta: 'Got it, I’ll switch' });
  assert.equal(x.r.voiceEl.muted, true, 'the filler is muted (B14)');
  x.ev('response.done', { response: { id, status: 'completed', output: [call('set_view', { close: 'panel', reason: 'closing the side panel' }, 'c1')] } });
  x.ev('output_audio_buffer.cleared');
  await x.pass(800); // the muted line plays out here first (B163)
  assert.deepEqual(x.r.tools, ['set_view']);
  assert.equal(steers(x).length, 1, 'a private note says what is done and asks for the rest');
  assert.match(steers(x)[0].text, /set_view \{"close":"panel"\}.*do the rest now.*Say nothing about the screen/s);
  assert.equal(x.creates(), before + 1, 'the rest is asked for (B143 asked nothing more)');
  assert.ok(x.reports.some((e) => e.type === 'conn.rest' && e.acts === 1 && !e.talk));
  // the continuation: its words are not heard, its call runs
  x.ev('response.created', { response: { id: 'r2' } });
  assert.equal(x.r.voiceEl.muted, true, 'no words were owed: the rest is done in silence');
  x.ev('output_audio_buffer.started');
  x.ev('response.output_audio_transcript.delta', { response_id: 'r2', item_id: 'i_r2', delta: 'And now the whiteboard.' });
  x.ev('response.done', { response: { id: 'r2', status: 'completed', output: [call('set_view', { artifact: 'board.excalidraw', reason: 'opening the whiteboard' }, 'c2')] } });
  x.ev('output_audio_buffer.stopped');
  await x.pass(1200);
  assert.deepEqual(x.r.tools, ['set_view', 'set_view'], 'both parts done in one ask');
  assert.equal(x.creates(), before + 1, 'all of it done: nothing more asked (B143 holds)');
  assert.ok(x.reports.some((e) => e.type === 'conn.quiet' && e.why === 'view'));
  assert.equal(x.r.voiceEl.muted, false, 'heard again once the muted words have played out');
  assert.ok(!x.reports.some((e) => e.type === 'conn.filler' && e.outcome === 'again'), 'no redo of the muted words');
});

test('B172 (22:13:33): "close the whiteboard, turn the app dark mode, and then open up the chat": all three, one continuation each', async () => {
  const x = callRoom();
  await turn(x, 't1', 'Did you pick up Claude, but she did one of the things and not two things at once. Con, can you please close the whiteboard, turn the app dark mode, and then open up the chat.');
  await replyWith(x, '', [call('set_view', { close: 'stage', reason: 'closing the whiteboard' }, 'c1')], 'r1');
  await x.pass(100);
  await replyWith(x, '', [call('set_ui', { theme: 'dark' }, 'c2')], 'r2');
  await x.pass(100);
  await replyWith(x, '', [call('set_view', { panel: 'chat', reason: 'opening the chat' }, 'c3')], 'r3');
  await x.pass(300);
  assert.deepEqual(x.r.tools, ['set_view', 'set_ui', 'set_view']);
  assert.equal(steers(x).length, 2, 'asked for the rest twice, then quiet');
  assert.equal(x.creates(), 3);
});

test('B172 (22:11:03): "you can close the agenda UI, but then help me introduce what I\'m supposed to be doing": the walk-through is asked for, and heard', async () => {
  const x = callRoom();
  await turn(x, 't1', "All right, could you guys take it away and walk me through it? You can close the agenda UI, but then help me introduce what I'm supposed to be doing and how it works.");
  x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { ok: true, no_reply: true } }; }; // the agenda closed again once agreed (B157)
  await replyWith(x, 'Okay, I’ll keep this simple and just set up your next move.', [call('show_agenda', { open: false }, 'c1')], 'r1');
  assert.ok(x.reports.some((e) => e.type === 'conn.preempt' && e.why === 'filler'), 'B190: "I\'ll keep this simple..." is a filler now: muted');
  await x.pass(1000); // the muted line plays out here first (B163); the note goes in when the rest is made
  assert.equal(steers(x).length, 1);
  assert.match(steers(x)[0].text, /answer the part (?:of the human's ask )?he (?:asked|wanted) to hear/, 'the walk-through he asked for is owed');
  x.ev('response.created', { response: { id: 'r2' } });
  await x.pass(50);
  assert.equal(x.r.voiceEl.muted, false, 'words were owed: they are heard');
  x.ev('output_audio_buffer.started');
  x.ev('response.output_audio_transcript.delta', { response_id: 'r2', item_id: 'i_r2', delta: 'Two checks today: first, a few quick asks back to back, then the bubbles.' });
  assert.equal(x.r.voiceEl.muted, false);
});

test('B172: a one-part ask keeps B143: the screen change is the whole answer, nothing more is asked', async () => {
  const x = callRoom();
  await turn(x, 't1', 'Perfect. Now open up the asset tab.');
  await replyWith(x, '', [call('set_view', { panel: 'files', reason: 'opening the assets list' }, 'c1')], 'r1');
  await x.pass(300);
  assert.equal(steers(x).length, 0);
  assert.equal(x.creates(), 1);
  assert.ok(x.reports.some((e) => e.type === 'conn.quiet' && e.why === 'view'));
});

test('B172: a hand-off is never followed by the rest (the agent has it, B165), and he speaking first drops the rest', async () => {
  const x = callRoom();
  await turn(x, 't1', 'Close the chat and open the whiteboard.');
  x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { ok: true, no_reply: true } }; };
  await replyWith(x, '', [call('handoff', { ask: 'close the chat and open the whiteboard' }, 'c1')], 'r1');
  await x.pass(300);
  assert.equal(steers(x).length, 0, 'a hand-off: quiet as before');
  const y = callRoom();
  await turn(y, 't2', 'Close the chat and open the whiteboard.');
  y.ev('response.created', { response: { id: 'r1' } });
  y.ev('response.done', { response: { id: 'r1', status: 'completed', output: [call('set_view', { close: 'panel', reason: 'x' }, 'd1')] } });
  y.start('t3'); // he goes on before the rest is made
  await y.pass(300);
  y.words('Actually, leave the chat open.');
  y.stop('t3');
  await y.pass(900);
  assert.equal(steers(y).length, 0, 'his new turn decides: the rest of the old ask is not asked for');
  y.ev('response.created', { response: { id: 'r9' } });
  assert.equal(y.r.voiceEl.muted, false, 'and the answer to his new turn is heard');
});

// ---------- B173: a sound with no words never cuts the host ----------
const T = await import('../app/src/lib/voice/turn.ts');
/** a room as the call runs it now: the provider does not clear the host's audio on a sound (interrupt_response off) */
function duckRoom() { const x = callRoom(); x.s.turnDetection = { type: 'semantic_vad', create_response: false, interrupt_response: false }; x.r.voiceEl.volume = 1; return x; }
/** the host's line, already playing (Conn's SAY 1.5 s before the sound, as at 22:11:08 and 22:13:36) */
async function hostSpeaking(x, words = 'Okay, I’ll make those changes in sequence so nothing steps on anything else, and then we can look at the chat together.') {
  await turn(x, 't0', 'Can you close the whiteboard?');
  x.ev('response.created', { response: { id: 'say1' } });
  x.ev('output_audio_buffer.started');
  x.ev('response.output_audio_transcript.delta', { response_id: 'say1', item_id: 'i_say1', delta: words });
  await x.pass(1500);
}
const cleared = (x) => x.sent.filter((e) => e.type === 'output_audio_buffer.clear').length;
const cancels = (x) => x.sent.filter((e) => e.type === 'response.cancel').length;

test('B173 (22:11:08, 22:13:36): a sound with no words over Conn ducks it, and Conn finishes its line at full volume', async () => {
  for (const ms of [1270, 3050]) { // the two false barges: VAD speech 1.27 s and 3.05 s, transcribed as nothing
    const x = duckRoom();
    await hostSpeaking(x);
    const before = { c: cleared(x), x: cancels(x) };
    x.start('n1');
    await x.pass(50);
    assert.equal(x.r.voiceEl.volume, 0.25, 'ducked at once: out of his way');
    assert.equal(cleared(x), before.c, 'not cleared on the sound alone (was: 30-50 ms later)');
    await x.pass(ms - 50);
    x.stop('n1');
    assert.equal(x.r.voiceEl.volume, 1, 'his sound is over: full volume again');
    x.sched.hearFinal('n1', '');
    await x.pass(3000);
    assert.equal(cleared(x), before.c, `${ms} ms: Conn was never cut`);
    assert.equal(cancels(x), before.x, 'nor its reply cancelled');
    assert.ok(x.reports.some((e) => e.type === 'conn.duck' && e.state === 'on'));
    assert.ok(x.reports.some((e) => e.type === 'conn.duck' && e.state === 'off'));
    assert.ok(!x.sent.some((e) => e.type === 'inject' && /noise cut you off/.test(e.text || '')), 'nothing to pick up: it was never cut');
  }
});

test('B173: an echo of Conn\'s own line in the captions cuts nothing', async () => {
  const x = duckRoom();
  await hostSpeaking(x);
  const c0 = cleared(x);
  x.start('e1'); await x.pass(900);
  x.words('those changes in sequence so nothing steps'); await x.pass(600);
  assert.equal(cleared(x), c0, 'its own words came back: not a cut');
});

test('B173: a real interruption still stops Conn at once: within 100 ms of his first words (B124: under 0.5 s)', async () => {
  for (const words of ['Wait, what about the bubbles?', 'Stop.', 'No, open the chat first']) {
    const x = duckRoom();
    await hostSpeaking(x);
    const c0 = cleared(x);
    x.start('h1');
    await x.pass(850); // the captions' usual lag
    assert.equal(cleared(x), c0, 'no words yet: ducked only');
    x.words(words, false);
    await x.pass(100);
    assert.equal(cleared(x), c0 + 1, `"${words}": its audio cleared`);
    assert.equal(cancels(x), 1, 'and its reply cancelled');
    assert.ok(x.reports.some((e) => e.type === 'conn.duck' && e.state === 'cut' && e.why === 'words'));
    x.ev('output_audio_buffer.cleared');
    assert.equal(x.r.voiceEl.volume, 1, 'the next line plays at full volume');
  }
});

test('B173: with no live captions, a voice that goes on 700 ms cuts Conn; a short sound does not', async () => {
  const x = duckRoom();
  x.r.listening = false; x.r.connected = false;
  await hostSpeaking(x);
  const c0 = cleared(x);
  x.r.db = -25; x.start('b1');
  await x.pass(600);
  assert.equal(cleared(x), c0, 'not yet');
  await x.pass(150);
  assert.equal(cleared(x), c0 + 1, 'a voice past HOST_BLIND_MS: cut');
  assert.equal(T.HOST_BLIND_MS, 700);
  assert.ok(T.HOST_SILENT_MS >= 1200 && T.HOST_VOICED_MS <= T.HOST_SILENT_MS, 'review: the captioned fallback waits out the captions\' lag');
});

test('B173: the provider no longer clears the host on a sound; push-to-talk and the old setting keep their path', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../server/realtime.mjs', import.meta.url), 'utf8');
  assert.match(src, /create_response: false, interrupt_response: false/);
  // a session still on the old setting (the provider cuts): the app interrupts at once, as before
  const x = callRoom();
  await hostSpeaking(x);
  const c0 = cleared(x);
  x.start('o1');
  await x.pass(50);
  assert.equal(cleared(x), c0 + 1);
});

// ---------- B184: the opening fits the room ----------
test('B184 (22:08:11, 22 s in a 5-minute room): a room of 10 minutes or less opens in one or two short sentences', async () => {
  const O = await import('../server/opening.mjs');
  const parts = [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }, { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex' }];
  const ctx = (budget, state = {}) => ({ names: { human: 'Nic', director: 'Claude' }, config: { participants: parts, meeting: { budget_min: budget } }, state, historyBefore: { count: 3 },
    tasks: { sessionLive: () => true, directorLive: () => true } });
  const brief = '# Test 2 (10 min)\n\nNic tests the S13 round of Conn Live: a long spoken brief reaching Alpha whole with the floor coming back (B153/B154), Conn never cut off mid-line and silent around hand-offs (B163/B165), bubble pointers under their own orb (B164).';
  for (const b of [5, 10]) {
    const s = O.openingSection(ctx(b), { brief });
    assert.match(s, new RegExp(`This room is short \\(${b} minutes\\): the whole opening is one or two short sentences, under 10 seconds`));
    assert.match(s, /never the brief's list of goals, never the agenda items read out/);
    assert.match(s, /1\. Hello, and who is here, by name, in one short line: Claude \(the director\) and Codex\./, 'who is here: still the whole cast (B168)');
    assert.match(s, /the items are on screen: never read them/);
    assert.match(s, /start with <first item>\?/);
    assert.doesNotMatch(s, /One or two sentences of real context/, 'not the long step 2');
  }
  // a longer room keeps the full opening; no budget at all too
  for (const b of [11, 30, undefined]) {
    const s = O.openingSection(ctx(b), { brief });
    assert.doesNotMatch(s, /This room is short/, String(b));
    assert.match(s, /2\. What we are working on and why/);
  }
  // frozen at mint with the opening (realtime.mjs): a budget changed in the call never rewrites the cached instructions;
  // a preview before the mint follows the budget (review P3)
  const c = ctx(5);
  const preview = O.openingSection(c, { brief });
  c.state = { meeting: { budget_min: 30 } };
  assert.doesNotMatch(O.openingSection(c, { brief }), /This room is short/, 'a preview froze nothing');
  c.state = { meeting: { budget_min: 5 } };
  c.openingShort ??= O.openingShortOf(c); // the mint
  c.state = { meeting: { budget_min: 60 } };
  assert.equal(O.openingSection(c, { brief }), preview, 'minted: the budget changed in the call changes nothing');
  const src = (await import('node:fs')).readFileSync(new URL('../server/realtime.mjs', import.meta.url), 'utf8');
  assert.match(src, /ctx\.openingShort \?\?= openingShortOf\(ctx\);[^\n]*\n\s*ctx\.openingFrozen \?\?= openingSection/, 'frozen where the opening is');
  // a first call in a short room: no tour
  const f = O.openingSection({ ...ctx(5), historyBefore: { count: 0 } }, { brief });
  assert.match(f, /the room is short: no tour/);
  assert.doesNotMatch(f, /three-minute tour/);
});

// ---------- B190: filler guard gaps ----------
test('B190: the narration lines of Test 2 are fillers; answers that open the same way are not', () => {
  for (const t of ["I'll finish those remaining changes in the background.", 'Okay, I’ll make those changes in sequence so nothing steps on anything else.',
    'Okay, I’ll keep this simple and just set up your next move.', 'Got it, switching that over for you now.', 'Alright, pulling that up in the panel.',
    'Okay, let me bring that up for you now.', 'Opening the chat now.', 'Sure, switching to dark mode.']) assert.ok(L.fillerOpener(t), t);
  for (const t of ['Making the venue choice first makes sense.', 'Looking at the agenda, item two is next.', 'The chat is open.', 'Checking the numbers, revenue grew 12%.',
    'Keeping costs low matters most here.', "I'd make the case for option B.", 'Done.', 'Yes, it is open.']) assert.ok(!L.fillerOpener(t), t);
});

test('B190 (22:13:01, 0.8 to 1.5 s): a muted filler\'s screen change runs as soon as its call is complete, not when the muted reply ends', async () => {
  const x = callRoom();
  await turn(x, 't1', 'Now open up the telemetry panel, please.');
  x.ev('response.created', { response: { id: 'f1' } });
  x.ev('output_audio_buffer.started');
  x.ev('response.output_audio_transcript.delta', { response_id: 'f1', item_id: 'i_f1', delta: 'Okay, I’ll switch' });
  assert.equal(x.r.voiceEl.muted, true, 'a filler (B14)');
  const c = call('set_view', { panel: 'telemetry', reason: 'showing the telemetry panel' }, 'e1');
  x.ev('response.output_item.done', { response_id: 'f1', item: c });
  await x.pass(50);
  assert.deepEqual(x.r.tools, ['set_view'], 'the panel opens now');
  assert.ok(!x.sent.some((e) => e.type === 'inject' && e.key === `out:${c.call_id}`), 'its output waits for the reply\'s end, in order');
  await x.pass(800); // the muted reply goes on
  x.ev('response.done', { response: { id: 'f1', status: 'completed', output: [c] } });
  await x.pass(100);
  assert.deepEqual(x.r.tools, ['set_view'], 'run once');
  assert.ok(x.sent.some((e) => e.type === 'inject' && e.key === `out:${c.call_id}`), 'its output reaches the voice');
  assert.ok(x.reports.some((e) => e.type === 'conn.quiet' && e.why === 'view'), 'one change asked, one made: quiet as before');
});
