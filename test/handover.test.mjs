// The handover (round 5, 11 Dec: B81, B84, B86, B93, B96): when the human's turn is over, what cuts an agent, what a cut
// or held line becomes. The rules (handover.ts), the captions' bookkeeping (interim.ts), and the real scheduler in a
// stubbed browser (fixtures/scheduler-room.mjs). The same code runs over audio in scripts/handover-bench.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asksAnywhere, bargesIn, classifyTurn, HANDOVER, mostlyEcho, judgeTurn, lineBetween, micKind, overtaken, ownWords, pausesIn, pickUpAt, saysSomething, VoiceLevel, wantsFinish, wholeEcho } from '../app/src/lib/voice/handover.ts';
import { Interim } from '../app/src/lib/voice/interim.ts';
import { room } from './fixtures/scheduler-room.mjs';

const NAMES = ['Claude', 'Alpha', 'Neon', 'Conn'];

// ---------- the rules ----------
test('B96: a clear ask, a finished point and an open thought are told apart by their words', () => {
  const want = {
    ask: ['I want you to show me the garden plan so we can check the beds.', 'Do it.', "What's on the agenda?", 'Claude, what do you think we should do?', 'That was a good test, right?', "Let's go with the first option.",
      'I need you to make it shorter.', 'Conn, can you please stay quiet?', 'Alpha, when you are free, could you please draw the garden?', 'The layout is fine. Open the second one.', 'Stop.', 'Is it ready.', 'What do you think.', 'Have a look at the deck?', 'Tu peux ouvrir la liste ?'],
    point: ['The pricing page is the part I like the most.', 'a place where people actually think.', 'I would go for something like that.', 'Yes.', 'Maybe the second one.', 'What I did not like is that the agenda never moved.', 'Which one it is matters less.', 'Look, I think the first one is better.', 'So it is, you know?'],
    open: ['So I was thinking that maybe the goal here is', 'I like the second layout, because', 'I like the second layout because.', 'It keeps the document in the middle, and.', 'Can you please.', 'Could you please?', 'to make the room feel light, you know.', 'Wait, so...', 'What I mean is the'],
    none: ['', '  ', 'Mmm.', 'MM アン', '嗯', 'Uh, um', 'Ahem.'],
  };
  for (const [cls, list] of Object.entries(want)) for (const t of list) assert.equal(classifyTurn(t, NAMES), cls, t);
  assert.ok(asksAnywhere('Could you ask Neon? It may take a while.'));
});

const view = (o) => ({ startedAt: 0, closedAt: 0, text: '', lastWordAt: 0, finished: true, final: null, witness: true, voiceAt: null, names: NAMES, ...o });
test('B96: an ask is handed over at once, a point soon, an open thought gets room, and never more than a few seconds', () => {
  const at = (text, o = {}) => { for (let t = 1000; t < 20000; t += 50) { const v = judgeTurn(view({ text, lastWordAt: 1000, ...o }), t); if (v.act !== 'wait') return t - 1000; } return Infinity; };
  assert.equal(at('Open the list.'), HANDOVER.askMs);
  assert.equal(at('The second one is better.'), HANDOVER.pointMs);
  assert.equal(at('I like it because', { finished: true }), HANDOVER.openMs);
  // the mic still hears a voice: its words are on the way, until the hard ceiling says it is only a sound
  const loud = (t) => judgeTurn(view({ text: 'Open the list.', lastWordAt: 1000, voiceAt: t }), t).act;
  assert.equal(loud(1000 + HANDOVER.openMs), 'wait');
  assert.equal(loud(1000 + HANDOVER.hardMs), 'take');
  // no words at all: closed early, then dropped; a turn with no captions running waits for the transcript
  assert.equal(judgeTurn(view({}), HANDOVER.noWordsMs).act, 'take');
  assert.equal(judgeTurn(view({ closedAt: 3000, final: '' }), 3100).act, 'drop');
  assert.equal(judgeTurn(view({ closedAt: 3000, witness: false }), 3000 + HANDOVER.finalMs).act, 'reply', 'no transcript came: answer rather than lose it');
});
test('B96, B46: once the detector closes the turn, an ask waits for nothing, a point its patience, "and" its room', () => {
  const closed = (text, t, o = {}) => judgeTurn(view({ text, lastWordAt: 5000, closedAt: 5100, ...o }), t, 800).act;
  assert.equal(closed("What's on the agenda?", 5100), 'reply');
  assert.equal(closed('open up the garden plan so we can check the beds', 5100, { finished: false }), 'reply', 'its full stop is only late');
  assert.equal(closed('The second one is better.', 5800), 'wait');
  assert.equal(closed('The second one is better.', 5900), 'reply');
  assert.equal(closed('I like the second layout, because', 7000), 'wait');
  assert.equal(closed('I like the second layout, because', 9000), 'reply');
  assert.equal(closed('I like it because...', 9000, { lastWordAt: 0 }), 'wait', 'no word was timed: its room runs from the stop');
  // the app closed it early on a full stop the captions made up: the final transcript still says "and"
  assert.equal(closed('It keeps the document in the middle.', 6000, { mine: true, final: 'It keeps the document in the middle, and.' }), 'wait');
  assert.equal(closed('It keeps the document in the middle.', 6000, { mine: true }), 'wait', 'not landed yet');
  assert.equal(closed('It keeps the document in the middle.', 6000, { mine: true, final: 'It keeps the document in the middle.' }), 'reply');
  assert.equal(closed('It keeps the document in the middle.', 5100 + HANDOVER.finalWaitMs, { mine: true }), 'reply', 'never waited for longer');
});
test('B96: the captions are asked to finish their sentence at a silence, and their answer is kept', () => {
  const v = view({ text: 'I want you to open it', lastWordAt: 1000, finished: false });
  assert.equal(wantsFinish(v, 1400), false);
  assert.equal(wantsFinish(v, 1000 + HANDOVER.finishMs + 200), true);
  assert.equal(wantsFinish({ ...v, finished: true }, 3000), false, 'asked and answered');
  const i = new Interim();
  i.start('t1', 0);
  for (const [w, t] of [[' Open', 900], [' the', 1100], [' list', 1300]]) i.delta('c1', w, t);
  assert.deepEqual([i.text(), i.lastWordAt, i.finishedText()], ['Open the list', 1300, false]);
  i.completed('c1', 'Open the list.', 1900);
  assert.deepEqual([i.text(), i.lastWordAt, i.finishedText()], ['Open the list.', 1300, true], 'a full stop is not a new word');
  i.delta('c2', ' Now', 2500);
  assert.equal(i.finishedText(), false, 'they went on');
});

test('B93: a steady fan is never a voice, a voice over it is, and a fan that speeds up is learned', () => {
  const lv = new VoiceLevel(); let now = 0; let hits = 0;
  const run = (db, n) => { hits = 0; for (let i = 0; i < n; i += 1) hits += lv.push(db + Math.sin(i * 2.1) * 1.5, (now += 50)) ? 1 : 0; return hits; };
  assert.equal(run(-35, 200), 0);
  assert.ok(run(-24, 20) >= 15, 'a voice 11 dB over the fan');
  run(-28, 170); // the fan speeds up
  assert.equal(run(-28, 100), 0, 'learned within 8 s');
});

test('B93: only words of their own cut an agent: not a cough, an echo, a misheard echo or a "yeah"', () => {
  const line = "so nobody watered anything yet. I've just caught it up: the tools and the seeds are done, and the hose is next";
  for (const t of ['', 'Mm.', 'I just called.', 'nobody watered anything', 'Yeah, okay.', 'Right.', 'And that.']) assert.equal(bargesIn(t, line, NAMES), false, t);
  for (const t of ['Stop.', 'Wait', 'Claude', 'but what about the pricing', 'I just called. Actually I prefer slides']) assert.equal(bargesIn(t, line, NAMES), true, t);
  assert.equal(bargesIn('Claude', line, NAMES, true), false, 'the captions hear a name in a faint echo');
  assert.equal(bargesIn('Claude, shorter', line, NAMES, true), true);
  assert.deepEqual(ownWords('I just called', line), []);
  assert.match(lineBetween(line, 2000, 4000, 8000), /caught it up/);
  assert.match(lineBetween(line, 2000, 4000, Infinity), /caught it up/, 'a line still being rendered has no length yet');
  // sharing the line's words is not echoing it: the order is the line's only when it is the line
  const agenda = 'First on the agenda is the plant list, then what to build. What else should be on it?';
  assert.equal(saysSomething("What's on the agenda?", agenda, NAMES), true);
  // erased only when it is the line, whole and in order (review of round 5, finding 5)
  const renew = 'So here is my view. We should renew the annual plan today, and tell the team.';
  assert.equal(wholeEcho('We should renew the annual plan today and tell the team.', renew), true);
  for (const t of ['We should not renew the annual plan today.', "We shouldn't renew the annual plan today.", 'We should renew the annual plan.  Today?', 'We should renew the annual plan Friday.', 'We should review the annual plan today.', 'We renew the annual plan today and tell the team.', 'We should renew the annual plan today.', '']) assert.equal(wholeEcho(t, renew), false, t);
  for (const t of ['We should not renew', "We shouldn't renew the annual", 'We should never']) assert.equal(bargesIn(t, renew, NAMES), true, `cuts: ${t}`);
  for (const t of ['We should renew the monthly plan today.', 'We should renew the 2 annual plans today.', 'Should we renew the annual plan today?']) assert.equal(saysSomething(t, renew, NAMES), true, `answered: ${t}`);
  for (const t of ['We should renew the annual plan today.', 'Yeah, okay.', 'Mm.']) assert.equal(saysSomething(t, renew, NAMES), false, t);
  // what the comparison must not normalise away: signs, currencies, percent, points, ranges, a question, US and us
  const yearly = 'We should change the yearly price for the US by 5 percent and tell them.';
  assert.equal(wholeEcho('We should change the yearly price for the US by five % and tell them.', yearly), true, 'the same words, written otherwise');
  for (const t of ['by -5 percent', 'by − 5%', 'by –5 percent', 'by $5', 'by €5', 'by 5', 'by 0.5 percent', 'by .5 percent', 'by 1.5 percent', 'by +5 percent', 'by 5-6 percent', 'by 5/6 percent', 'by 5 percent?']) assert.equal(wholeEcho(`We should change the yearly price for the US ${t} and tell them`.replace('? and tell them', ' and tell them?'), yearly), false, t);
  assert.equal(wholeEcho('We should change the yearly price for us by 5 percent and tell them.', yearly), false);
  assert.equal(wholeEcho('They pay $1,500 a year for the plan today', 'They pay 1500 dollars a year for the plan today.'), true);
  assert.equal(wholeEcho('They pay €1,500 a year for the plan today', 'They pay 1500 dollars a year for the plan today.'), false);
  for (const [x, y] of [['<', '≤'], ['≤', '<'], ['>', '≥'], ['≥', '>'], ['<=', '<'], ['=', '≠'], ['<', '>']]) assert.equal(wholeEcho(`We keep the plan if the price is ${x} 5 a month`, `We keep the plan if the price is ${y} 5 a month.`), false, `${x} is not ${y}`);
  assert.equal(wholeEcho('We keep the plan if the price is <= 5 a month', 'We keep the plan if the price is ≤ 5 a month.'), true);
  assert.equal(wholeEcho('We should change the yearly price for the team?', 'We should change the yearly price for the team. Shall we?'), false, 'another question in the line does not make this one its');
  // an answer made of the question's words is an answer
  assert.equal(wholeEcho('With the beds or the deck.', 'Shall we start with the beds or the deck?'), false);
  // raw speaker echo in a real browser room, 11 Dec: where five of the line's words have come back, two or three misheard
  // ones are no interruption, and a long transcript that is the line but for a few words is nobody's request
  const two = 'And one more thing about the two layouts. The first one shows a big picture of each plant, which looks lovely but fills the screen after three. The second one is a plain list with a drop of water next to each name.';
  assert.equal(bargesIn('One thing onboard we', 'One thing on the order of the work. We should put the reminders first', NAMES), false);
  assert.equal(bargesIn('And one more thing about the two layout: the first one shows a big picture of each plant, which looks lovely but fills the screen every time. The', two, NAMES), false);
  for (const t of ['which looks lovely but fills the screen but I would like it much smaller', 'which looks lovely but fills the screen wait', 'looks lovely but fills the screen, not the second']) assert.equal(bargesIn(t, two, NAMES), true, t);
  const misheard = 'And one more thing about the screen layout. The first one shows a base picture of each plant, which looks lovely, but fills the screen happily. The second one is a flip.';
  assert.deepEqual([mostlyEcho(misheard, two, NAMES), saysSomething(misheard, two, NAMES), wholeEcho(misheard, two)], [true, false, false]);
  for (const t of ['The plain list with a drop of water.', `${misheard} We should not keep the pictures.`]) assert.equal(mostlyEcho(t, two, NAMES), false, t);
  // a misheard echo is not taken off the record, and not answered either
  assert.equal(wholeEcho('I just called.', line), false); assert.equal(saysSomething('I just called.', line, NAMES), false);
});

test('B93: a cut line picks up at the start of a phrase; the noise filter follows the microphone', () => {
  const rms = [...Array(50).fill(0.1), ...Array(15).fill(0.001), ...Array(100).fill(0.1)]; // 20 ms steps: silence at 1.0 to 1.3 s
  assert.deepEqual(pausesIn(rms, 0.02).map((x) => Math.round(x * 100) / 100), [1.15]);
  assert.equal(pickUpAt(3, [1.15]), 1.15);
  assert.equal(pickUpAt(9.6, [2, 5.4, 9.3]), 5.4, 'not the pause it was cut on');
  assert.equal(pickUpAt(12, []), 9.5);
  for (const l of ['MacBook Pro Microphone (Built-in)', 'Studio Display Microphone', 'C920 webcam', '', undefined]) assert.equal(micKind(l), 'far_field', l);
  for (const l of ["Nic's AirPods Pro", 'External Headset', 'Jabra Link 380']) assert.equal(micKind(l), 'near_field', l);
});

test('B86: a held line is overtaken by a new ask, another agent or a long talk, not by a few words', () => {
  assert.equal(overtaken('Alpha, when you are free, could you please draw the garden?', NAMES, ['Alpha', 'Neon']), true);
  assert.equal(overtaken('Alpha, I like the second one.', NAMES, ['Alpha']), true);
  assert.equal(overtaken('Speed, quality, smoothness, enjoyment.', NAMES, ['Alpha']), false);
  assert.equal(overtaken('', NAMES), false);
  assert.equal(overtaken('word '.repeat(80), NAMES), true);
});

// ---------- the scheduler ----------
// 11 Dec 13:31:34 to 13:31:46Z, with the log's own times after the turn's end: the reply "Sure, I'll bring that" was cut
// at 1.35 s; its audio was cleared, started once more (1.49 s) and was cleared again (1.75 s) after its floor had been
// given back, so that last event woke nobody. The only other look at the queue (1.51 s) came just before the cancelled
// reply was done (1.55 s) and the new one was asked for: it sat there until Nic spoke again.
test('B81: the request survives the filler guard, whatever order the audio events come in', async () => {
  const x = room();
  x.start('t1'); await x.pass(300); x.words('Focus and open up that artifact.'); x.stop('t1'); await x.pass(850);
  assert.equal(x.creates(), 1);
  const id = x.reply(); await x.pass(500);
  x.ev('output_audio_buffer.started');
  x.ev('response.output_audio_transcript.delta', { response_id: id, item_id: 'i1', delta: 'Sure, I’ll bring that' });
  assert.equal(x.r.voiceEl.muted, true, 'muted before the ear gets it'); await x.pass(150);
  x.ev('output_audio_buffer.cleared');
  x.ev('output_audio_buffer.started'); await x.pass(50);
  x.ev('response.done', { response: { id, status: 'cancelled', output: [] } }); await x.pass(200);
  x.ev('output_audio_buffer.cleared');
  await x.pass(5000);
  assert.equal(x.creates(), 2, 'asked again without waiting for the human to repeat it');
  x.reply('It is up.');
  assert.equal(x.r.voiceEl.muted, false);
});
test('B81: a reply that announces and then calls a tool is muted, never cancelled: the tool runs', async () => {
  const x = room();
  x.start('t1'); await x.pass(300); x.words('Open the list.'); x.stop('t1'); await x.pass(900);
  const id = x.reply('Sure, I’ll bring that up.');
  x.ev('output_audio_buffer.started');
  assert.ok(!x.sent.some((e) => e.type === 'response.cancel'));
  x.ev('response.output_item.added', { item: { type: 'function_call' } });
  // (B143: a tool that does more than change the screen; a screen change alone asks for no continuation)
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'record_note', call_id: 'c1', arguments: '{}' }] } });
  assert.ok(x.sent.some((e) => e.type === 'output_audio_buffer.clear'), 'the announcement is not heard');
  x.ev('output_audio_buffer.cleared'); await x.pass(650); // B163 review: the continuation waits for the muted line to play out here
  assert.deepEqual(x.r.tools, ['record_note']);
  assert.equal(x.creates(), 2, 'its continuation');
  assert.ok(!x.sent.some((e) => e.type === 'inject' && /DIRECTOR/.test(e.text)), 'nothing to correct: it acted');
});

// B118 (12 Dec 09:09:57.9) and Codex's review of it: on the real scheduler
test('B118: a muted filler never shows Conn speaking; thinking ends when audio is heard, or when nothing more can come', async () => {
  const heardAt = []; let x = room(); x.sched.onHeard(() => heardAt.push(Date.now()));
  const filler = async (y) => {
    y.start('t1'); await y.pass(300); y.words('Open the list.'); y.stop('t1'); await y.pass(900);
    y.r.state.thinking = true; // index.ts sets it when the turn ends
    const id = y.reply('Okay, let me think through how to open it.');
    assert.equal(y.r.voiceEl.muted, true);
    y.ev('output_audio_buffer.started');
    assert.equal(y.r.state.voiceTalking, false, 'muted audio is nobody speaking'); assert.equal(y.r.state.speakingId, null);
    assert.equal(y.r.state.thinking, true); assert.equal(y.r.state.agentBusy, true, 'the scheduler still waits for it to drain');
    return id;
  };
  // the mute lifts while its audio still plays: heard from now on, and that is the first audio of the answer
  await filler(x); await x.pass(4100);
  assert.equal(x.r.voiceEl.muted, false); assert.equal(x.r.state.voiceTalking, true); assert.equal(heardAt.length, 1);
  // go_quiet: the floor leaves, its continuation is gated; thinking ends with it
  x = room(); x.sched.onHeard(() => heardAt.push(Date.now()));
  let id = await filler(x);
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'go_quiet', call_id: 'q1', arguments: '{}' }] } });
  x.ev('output_audio_buffer.cleared');
  assert.equal(x.r.state.thinking, true, 'its tool runs: the continuation is coming');
  x.sched.agentFloor('director'); await x.pass(200);
  assert.equal(x.r.state.thinking, false);
  // its words alone, and the redo never comes: the 4 s cap ends thinking with nothing running
  x = room(); x.sched.onHeard(() => heardAt.push(Date.now()));
  id = await filler(x);
  x.s.cancelResponse(); x.ev('response.done', { response: { id, status: 'cancelled', output: [] } }); x.ev('output_audio_buffer.cleared');
  await x.pass(650); assert.equal(x.creates(), 2, 'the redo is asked for (B163 review: once the muted line has played out)');
  assert.ok(x.s.resp.failed(x.s.resp.pending)); x.ev('fermi.create_failed'); // and refused, as session.ts reports it
  assert.equal(x.r.state.thinking, true, 'within the cap, a retry may still come');
  await x.pass(4100);
  assert.equal(x.r.state.thinking, false, 'never thinking forever');
  // a tool result that never reaches the voice: no continuation is asked for
  x = room(); x.sched.onHeard(() => heardAt.push(Date.now()));
  id = await filler(x);
  x.s.inject = async () => 'rejected';
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'set_view', call_id: 'v1', arguments: '{}' }] } });
  x.ev('output_audio_buffer.cleared'); await x.pass(300);
  assert.equal(x.r.state.thinking, false);
  // the tool's continuation is created: thinking waits for its audio, which is heard
  x = room(); x.sched.onHeard(() => heardAt.push(Date.now()));
  id = await filler(x);
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'record_note', call_id: 'v2', arguments: '{}' }] } });
  x.ev('output_audio_buffer.cleared'); await x.pass(650); // (B143 review, B163: the mute outlasts the local drain, MUTED_TAIL_MS 600)
  x.reply('It is open.');
  assert.equal(x.r.voiceEl.muted, false); assert.equal(x.r.state.thinking, true);
  x.ev('output_audio_buffer.started');
  assert.equal(x.r.state.voiceTalking, true); assert.equal(x.r.state.speakingId, 'voice');
});
test('B96: a clear ask is taken while the detector still holds the turn, and its late end changes nothing', async () => {
  const x = room();
  x.start('t1'); await x.pass(1000); x.words('Can you open the test list?'); await x.pass(350);
  assert.ok(x.sent.some((e) => e.type === 'input_audio_buffer.commit'), 'the app closes the turn');
  assert.equal(x.r.state.humanTalking, false);
  assert.equal(x.creates(), 1, 'and asks for the answer in the same breath');
  assert.equal(x.sched.tookTurn('t1'), true);
  assert.deepEqual(x.reports.filter((e) => e.type === 'conn.turn').map((e) => [e.verdict, e.why, e.by]), [['reply', 'a clear ask', 'app']]);
});
// the live bench, 11 Dec: after a turn we closed, the detector says "stopped" once more seconds later under a new id, and
// says nothing at all when the human went on at that very moment
test('B96: what the detector still says, or never says, about a turn the app closed', async () => {
  const x = room();
  x.start('t1'); await x.pass(1000); x.words('Can you open the test list?'); await x.pass(350);
  assert.equal(x.sched.turnIdOf('input_audio_buffer.committed', 't1'), 't1');
  x.reply('It is open.'); x.ev('output_audio_buffer.started'); await x.pass(200);
  assert.equal(x.sched.turnIdOf('input_audio_buffer.speech_stopped', 'zz9'), null, "the silence after it is nobody's turn");
  // they go on while the app closes the turn
  const y = room();
  y.start('t1'); await y.pass(1000); y.words('Can you open the test list?'); await y.pass(350);
  assert.equal(y.creates(), 1);
  const id = y.reply();
  y.r.db = -25; await y.pass(1000);
  assert.equal(y.r.state.humanTalking, false, 'a sound alone stops nothing');
  y.r.said = ' and the'; await y.pass(100);
  assert.equal(y.r.state.humanTalking, true, 'their words do, the detector silent');
  assert.ok(y.sent.some((e) => e.type === 'response.cancel' && e.response_id === id), 'the reply nobody heard is stopped');
  const ours = y.sched.turnIdOf('input_audio_buffer.speech_stopped', 'real1');
  assert.match(ours, /^app_/, "the provider's id for it is translated");
  assert.equal(y.sched.turnIdOf('conversation.item.input_audio_transcription.completed', 'real1'), ours);
});
test('B96, B46: thinking aloud is left alone through its pauses, then handed over', async () => {
  const x = room();
  x.start('t1'); await x.pass(1000); x.words('So I was thinking that the goal here is', true); await x.pass(3500);
  assert.equal(x.creates(), 0);
  x.words('So I was thinking that the goal here is to make it light, and', true); await x.pass(3500);
  assert.equal(x.creates(), 0);
  await x.pass(700);
  assert.equal(x.creates(), 1, 'four seconds without a new word: taken, whatever the detector says');
});

test('B84: a noise is not answered, and the turn before it still is', async () => {
  const x = room();
  x.start('t1'); await x.pass(2600); // a sound with no words: the app closes it
  x.sched.hearFinal('t1', ''); await x.pass(8000);
  assert.equal(x.creates(), 0, 'no reply, and no stall asked about');
  // a real ask whose reply a noise killed before a word of it was heard
  x.start('t2'); await x.pass(300); x.words('Open the list.'); x.stop('t2'); await x.pass(100);
  const id = x.reply();
  x.start('t3'); x.ev('response.done', { response: { id, status: 'cancelled', output: [] } }); await x.pass(400);
  x.stop('t3'); x.sched.hearFinal('t3', ''); await x.pass(200);
  assert.equal(x.creates(), 2, 'the ask is still owed');
});

const LINE = "Good morning, here is where we are. So nobody watered anything yet. I've just caught it up: the tools and the seeds are done, and the hose is next.";
test('B93: a sound over an agent does not cut it; words do; a cut that brought nothing is picked up once', async () => {
  const x = room(); x.r.pauses = [1.9, 4.1];
  await x.clip('/a.mp3', LINE); await x.clipStarts();
  x.r.clipEl.currentTime = 8; x.start('t1'); await x.pass(3000);
  assert.ok(!x.fates.some((f) => f.status === 'cut'), 'three seconds of sound, no words');
  x.words('I just called.'); await x.pass(200);
  assert.ok(!x.fates.some((f) => f.status === 'cut'), 'his own line, misheard');
  x.stop('t1'); assert.equal(x.sched.hearFinal('t1', 'I just called.'), null, 'on the record, it may be anyone\'s'); await x.pass(1000);
  assert.equal(x.creates(), 0);
  // words that were not there after all
  x.start('t2'); x.words('maybe seven'); await x.pass(100);
  assert.equal(x.fates.at(-1).status, 'cut');
  x.stop('t2'); x.r.heard = { text: '', lastWordAt: 0, finished: false }; x.sched.hearFinal('t2', ''); await x.pass(300);
  x.r.clipEl.onloadedmetadata?.(); await x.clipStarts();
  assert.equal(x.r.clipEl.src, 'copy:/a.mp3', 'a copy that can be played from the middle');
  assert.equal(x.r.clipEl.currentTime, 4.1, 'from the start of the phrase');
  assert.deepEqual([x.fates.at(-1).status, x.fates.at(-1).resumed], ['started', true]);
  // a second cut of the same line is final
  x.start('t3'); x.words('maybe seven'); await x.pass(100); x.stop('t3'); x.r.heard = { text: '', lastWordAt: 0, finished: false }; x.sched.hearFinal('t3', ''); await x.pass(1000);
  assert.equal(x.fates.filter((f) => f.resumed).length, 1);
});
test('B93: a real interruption cuts at the first words and is answered, the line is gone', async () => {
  const x = room();
  await x.clip('/a.mp3', LINE); await x.clipStarts(); x.r.clipEl.currentTime = 6;
  x.start('t1'); await x.pass(1000); x.words('Wait, what about'); await x.pass(50);
  assert.equal(x.fates.at(-1).status, 'cut');
  x.words('Wait, what about the pricing?'); await x.pass(400);
  assert.equal(x.creates(), 1);
  assert.equal(x.fates.filter((f) => f.resumed).length, 0);
});
test('B93: a noise that cut the host itself: it finishes its thought, once, and only if much was left', async () => {
  const x = room();
  const talk = async (id, text, heardMs) => { x.reply(text, id); x.ev('output_audio_buffer.started'); x.ev('response.done', { response: { id, status: 'completed', output: [] } }); await x.pass(heardMs); };
  x.sched.request('voice', 'now'); await talk('r1', 'word '.repeat(40), 3000);
  x.start('t1'); x.ev('output_audio_buffer.cleared'); await x.pass(400); x.stop('t1'); x.sched.hearFinal('t1', ''); await x.pass(200);
  assert.equal(x.creates(), 2);
  assert.ok(x.sent.some((e) => e.type === 'inject' && /noise cut you off/.test(e.text)));
  await talk('r2', 'Only a few words.', 1000);
  x.start('t2'); x.ev('output_audio_buffer.cleared'); await x.pass(400); x.stop('t2'); x.sched.hearFinal('t2', ''); await x.pass(500);
  assert.equal(x.creates(), 2, 'it had finished anyway');
});

test('B86, 14:00:29: a held line does not age while the human talks; it plays if it still fits, else they are told', async () => {
  const x = room();
  x.start('t1'); await x.clip('/b.mp3', 'Yes, I will score this call on all four.'); await x.pass(1000);
  for (let i = 0; i < 40; i += 1) { x.words(`Speed, quality, word ${i}`); await x.pass(1000); }
  x.words('Speed, quality, smoothness, enjoyment.'); x.r.said = 'smoothness, enjoyment.'; x.s.autoResponse = false; x.stop('t1'); await x.pass(1500);
  await x.clipStarts();
  assert.equal(x.fates.at(-1)?.status, 'started', 'held 41 s behind the human, then said');
  const y = room();
  y.start('t1'); await y.clip('/c.mp3', 'Ask Alpha to draw the beds.'); await y.pass(1000);
  y.words('Alpha, could you draw the beds?'); y.r.said = 'Alpha, could you draw the beds?'; y.s.autoResponse = false; y.stop('t1'); await y.pass(1500);
  assert.deepEqual([y.fates.at(-1).status, y.fates.at(-1).reason], ['dropped', 'overtaken']);
  assert.match(y.r.toasts[0].text, /Claude had an answer.*in the chat/);
});

// Recorded provider events over synthetic speech and fan noise (scripts/handover-bench.mjs record, 11 Dec): change a wait
// in HANDOVER and this says what it does to every scene, offline. Limits a little over what was measured that day.
test('the bench: asks within 1.8 s at any noise, no scene past 6 s, an agent rarely cut by a sound', async () => {
  const { after, before, score } = await import('../scripts/handover-bench.mjs');
  const { SCENES } = await import('../scripts/handover-audio.mjs');
  const { readFileSync } = await import('node:fs');
  const traces = JSON.parse(readFileSync(new URL('./fixtures/handover-traces.json', import.meta.url), 'utf8'));
  const cut = { before: 0, after: 0 }; const scenes = traces.filter((t) => t.leak);
  for (const t of traces) {
    const a = score(t, after(t)); const at = `${t.scene} snr ${t.snr} ${t.leak || ''}`;
    if (!t.leak) {
      assert.ok(a.handover <= (SCENES[t.scene].kind === 'ask' ? 1800 : 6000), `${at}: ${a.handover} ms`);
      // a replay has no final transcript to veto a full stop the captions made up, so one scene in the set may start early
      if (t.scene !== 'thought2') assert.equal(a.heard, 0, `${at}: spoke over a thought`);
    } else { cut.before += score(t, before(t)).barge ? 1 : 0; cut.after += a.barge ? 1 : 0; if (SCENES[t.scene].kind === 'interrupt' && !a.barge) assert.ok(a.bargeMs <= 3500, `${at}: heard after ${a.bargeMs} ms`); }
  }
  assert.ok(cut.after * 4 <= cut.before, `cut by a sound: ${cut.before} of ${scenes.length} before, ${cut.after} now`);
});

// B82, B115 (review of 12 Dec): the read-back guard compares the reply with the turn it answers, also when that turn
// was answered from the live captions before its final transcript; and the outcome read-back close_item asks for plays.
const preempts = (x) => x.reports.filter((e) => e.type === 'conn.preempt').map((e) => e.why);
test('B82 review: the read-back guard judges the reply against the turn it answers, not the one before', async () => {
  const x = room();
  // an earlier turn, fully heard
  x.start('t0'); await x.pass(300); x.words('Charge twenty dollars per month for the solo plan.'); x.stop('t0'); await x.pass(900);
  x.sched.hearFinal('t0', 'Charge twenty dollars per month for the solo plan.'); await x.pass(100);
  const r0 = x.reply('Noted.'); x.ev('response.done', { response: { id: r0, status: 'completed', output: [] } }); await x.pass(500);
  // a new question, answered from the captions before its final transcript lands
  x.start('t1'); await x.pass(300); x.words('Which plan do we launch first?'); await x.pass(400);
  assert.equal(x.creates(), 2);
  x.reply('Charge twenty dollars per month for the solo plan first, then the team plan.');
  assert.equal(x.r.voiceEl.muted, false, 'his earlier words are not this turn: the answer plays');
  assert.deepEqual(preempts(x), []);
  x.ev('response.done', { response: { id: 'resp2', status: 'completed', output: [] } }); await x.pass(500);
  // a reply that says this very question again, before its final transcript: muted
  x.start('t2'); await x.pass(300); x.words('Can you open the pricing page now?'); await x.pass(400);
  x.reply('Can you open the pricing page now? Sure.');
  assert.equal(x.r.voiceEl.muted, true);
  assert.deepEqual(preempts(x), ['readback']);
});

test('B82 review: the outcome read-back close_item asks for is said, though it repeats his words', async () => {
  const x = room();
  const owed = 'Pricing: Charge twenty dollars per month for the solo plan. Right?';
  x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { ok: true, read_back: owed } }; };
  try {
    x.start('t1'); await x.pass(300); x.words('Charge twenty dollars per month for the solo plan.'); x.stop('t1'); await x.pass(900);
    x.sched.hearFinal('t1', 'Charge twenty dollars per month for the solo plan.');
    const id = x.reply();
    x.ev('response.output_item.added', { item: { type: 'function_call' } });
    x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'close_item', call_id: 'c-close-b82', arguments: '{"item":2}' }] } });
    await x.pass(300);
    assert.deepEqual(x.r.tools, ['close_item']);
    x.reply('Pricing: Charge twenty dollars per month for the solo plan. Right?');
    assert.equal(x.r.voiceEl.muted, false, 'the line the room asked for plays');
    assert.deepEqual(preempts(x), []);
  } finally { x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { ok: true } }; }; }
});

// ---------- B119: two lines in a row play in order; B120: the steer, and the addressed line behind the host ----------
test('B119: a short first line and the rest, sent as two says, play back to back in order, neither replacing the other', async () => {
  const x = room();
  await x.clip('/first.mp3', 'One sec, here is where we are.');
  await x.clip('/rest.mp3', 'The beds stay where they are, and watering is at dawn.');
  await x.clipStarts();
  assert.deepEqual([x.fates.at(-1).url, x.fates.at(-1).status], ['/first.mp3', 'started']);
  x.r.clipEl.onended?.(); await x.pass(50);
  await x.clipStarts();
  assert.deepEqual(x.fates.map((f) => [f.url, f.status]), [['/first.mp3', 'started'], ['/first.mp3', 'played'], ['/rest.mp3', 'started']]);
});
test('B120 (a): the room\'s steer lands while the host\'s reply is being made, nobody has heard it: the reply is redone with the steer', async () => {
  const x = room();
  x.start('t1'); await x.pass(300); x.words('What do you think?'); x.stop('t1'); await x.pass(900);
  const id = x.reply(); // made before the transcript (12 Dec: 0.4 s before)
  x.sched.steerLanded('voice', { respond: 'no', inject: 'inj_steer' });
  assert.ok(x.reports.some((e) => e.type === 'conn.preempt' && e.response_id === id && e.why === 'steer'), 'its unheard reply is replaced');
  x.ev('response.done', { response: { id, status: 'cancelled', output: [] } }); await x.pass(100);
  assert.equal(x.creates(), 2, 'and asked again, now with the steer in its context');
});
test('B120 (b): the addressed speaker\'s line waits behind the host\'s 19 s reply and plays; anyone else\'s is dropped as before', async () => {
  const play = async (addressed) => {
    const x = room();
    x.sched.request('voice', 'now'); x.reply('Half time, four items open. Your direction makes sense.', 'r1'); x.ev('output_audio_buffer.started');
    x.sched.enqueueClip('/claude.mp3', '/claude.mp3', 'Yes, I agree.', 'director', { addressed }); await x.pass(50);
    x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [] } });
    await x.pass(19_000);
    x.ev('output_audio_buffer.stopped'); await x.pass(200);
    await x.clipStarts();
    return x.fates.filter((f) => f.url === '/claude.mp3').map((f) => [f.status, f.reason]);
  };
  assert.deepEqual(await play(true), [['started', undefined]], 'waited for, said');
  assert.deepEqual(await play(false), [['dropped', 'stale']], 'unchanged for a line nobody is addressing');
});
test('review P2: the room\'s routing steer never ends the director\'s hold; the director\'s own steer does', async () => {
  const x = room();
  const holdOff = () => x.reports.filter((e) => e.type === 'conn.hold' && e.state === 'off');
  x.sched.holdNext(3000);
  x.sched.steerLanded('voice', { respond: 'no', inject: 'inj_route', route: true }); await x.pass(100);
  assert.equal(holdOff().length, 0, 'still waiting for the director');
  x.sched.steerLanded('voice', { respond: 'no', inject: 'inj_dir' }); await x.pass(50);
  assert.deepEqual(holdOff().map((e) => e.why), ['steer']);
});
test('review P2: the host\'s voice started twice without a stop counts from the first start: the addressed line is not stale', async () => {
  const x = room();
  x.sched.request('voice', 'now'); x.reply('First part.', 'r1'); x.ev('output_audio_buffer.started');
  x.sched.enqueueClip('/claude.mp3', '/claude.mp3', 'Yes, I agree.', 'director', { addressed: true }); await x.pass(50);
  await x.pass(16_000);
  x.ev('output_audio_buffer.started'); // a second start, no stop between
  await x.pass(6_000);
  x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [] } });
  x.ev('output_audio_buffer.stopped'); await x.pass(200);
  await x.clipStarts();
  assert.deepEqual(x.fates.filter((f) => f.url === '/claude.mp3').map((f) => [f.status, f.reason]), [['started', undefined]]);
});
