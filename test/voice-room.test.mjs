// The whole voice stack over fake providers (fixtures/voice-room.mjs): Codex's review of round 5, 11 Dec. What must hold
// whatever else changes: nothing the human says is erased, no question of theirs goes unanswered, no thought is cut, no
// turn is taken twice, and a tab that no longer has the call makes no sound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, pass, flush, revoked } from './fixtures/voice-room.mjs';

const LINE = 'Here is where I land. We should renew the annual plan today, and tell the team about it on Monday.';
const over = async (x, words, final, { at = 3, id = 'h1' } = {}) => {
  await x.clip('/a.mp3', LINE); x.r.clipEl.duration = 8; x.r.clipEl.currentTime = at;
  x.start(id); await pass(900); if (words) x.words(` ${words}`); await pass(100);
  x.r.clipEl.currentTime = at + 2; x.stop(id); await pass(100); x.final(id, final); await pass(300);
};
const kept = (x, text) => { assert.ok(x.record().includes(text), `on the record: ${text}`); assert.ok(x.captions().includes(text), `on screen: ${text}`); assert.equal(x.sent('conversation.item.delete').filter((e) => !e.item_id.startsWith('now_')).length, 0, `in the conversation: ${text}`); };

test('the fixture: a clear ask is heard, taken and answered once', async () => {
  const x = await join(); const before = x.creates();
  x.start('h1'); await pass(1000); x.words(' Can you open the list?'); await pass(400);
  assert.equal(x.creates(), before + 1); x.final('h1', 'Can you open the list?'); x.reply('r1'); await pass(9000);
  assert.equal(x.creates(), before + 1); kept(x, 'Can you open the list?');
});

test('review 5: a correction said over an agent is never erased, and is answered', async () => {
  for (const said of ['We should not renew the annual plan today.', "We shouldn't renew the annual plan today.", 'We should never renew the annual plan today.']) {
    const x = await join(); const before = x.creates();
    await over(x, said, said); await pass(3000);
    kept(x, said);
    assert.equal(x.creates(), before + 1, `answered: ${said}`);
  }
  // one other word, a number, a name, a question: kept; the agent is not cut for it, and it is answered once its line is over
  for (const said of ['We should renew the monthly plan today.', 'We should renew the annual plan Friday.', 'We should renew the 2 annual plans today.', 'Should we renew the annual plan today?']) {
    const x = await join(); const before = x.creates();
    await over(x, '', said); kept(x, said);
    x.r.clipEl.onended?.(); await pass(2500);
    assert.equal(x.creates(), before + 1, `answered: ${said}`);
  }
});
test('review 5: only the agent\'s own words, all of them and in order, leave the record', async () => {
  const x = await join(); const before = x.creates();
  await over(x, '', 'We should renew the annual plan today, and tell the team'); x.r.clipEl.onended?.(); await pass(3000);
  assert.deepEqual(x.record(), []); assert.deepEqual(x.captions(), []);
  assert.equal(x.sent('conversation.item.delete').filter((e) => e.item_id === 'h1').length, 1);
  assert.equal(x.creates(), before);
  assert.ok(x.r.forwarded.some((e) => e.type === 'conn.turn' && e.verdict === 'echo' && /tell the team/.test(e.said)), 'and the log still says what was heard');
  // out of order, or misheard, it may be anyone's: kept, and not answered
  const y = await join(); const b = y.creates();
  await over(y, '', 'We should review the annual plan today.'); kept(y, 'We should review the annual plan today.');
  y.r.clipEl.onended?.(); await pass(3000); assert.equal(y.creates(), b);
  // a few words are never enough: a short answer is made of the question's words
  const z = await join(); await over(z, '', 'The annual plan.'); kept(z, 'The annual plan.');
});

test('review 5: an agent\'s whole line echoed and misheard is kept, but nobody answers it or is given it as a task', async () => {
  const heard = 'Here is where I land. We should renew the annual plan today and tell the theme about it on Monday.';
  const x = await join(); const before = x.creates();
  await x.clip('/whole.mp3', LINE); x.r.clipEl.duration = 8; x.r.clipEl.currentTime = 0.5; x.start('h1'); await pass(1000); x.words(` ${heard}`); await pass(2000);
  x.r.clipEl.currentTime = 8; x.r.clipEl.onended?.(); await pass(3500); // the line ends before the detector lets go
  x.final('h1', heard); await pass(8000);
  kept(x, heard); assert.equal(x.creates(), before);
  assert.equal(x.r.forwarded.find((e) => e.transcript === heard).unsure, true);
  // an answer made of the agent's words, as its line ends
  const y = await join(); const b = y.creates(); await y.clip('/ask.mp3', 'Do you want the big pictures, or the plain list with a drop of water?'); y.r.clipEl.duration = 6; y.r.clipEl.currentTime = 5.6;
  y.start('h1'); await pass(200); y.r.clipEl.currentTime = 6; y.r.clipEl.onended?.(); await pass(900); y.words(' The plain list with a drop of water.'); y.stop('h1'); await pass(400); y.final('h1', 'The plain list with a drop of water.'); await pass(1500);
  kept(y, 'The plain list with a drop of water.'); assert.equal(y.creates(), b + 1); assert.equal(y.r.forwarded.some((e) => e.unsure), false);
});
test('review 5: an empty final transcript does not erase what the live captions heard', async () => {
  const x = await join(); x.start('h1'); await pass(900); x.words(' The second one is better.'); x.stop('h1'); await pass(300); x.final('h1', ''); await pass(1500);
  kept(x, 'The second one is better.');
  const y = await join(); y.start('h1'); await pass(900); y.words(' Can you open the list?'); await pass(400); y.final('h1', ''); await pass(300); // answered already
  kept(y, 'Can you open the list?');
  const z = await join(); const b = z.creates(); z.start('h1'); await pass(900); z.words(' Okay ten'); z.stop('h1'); await pass(300); z.final('h1', ''); await pass(8000);
  assert.deepEqual(z.record(), []); assert.equal(z.creates(), b, 'two words are what a hum looks like');
});

test('review 6: a transcript that lands after the turn was given up on is still answered, once', async () => {
  const x = await join(); const before = x.creates();
  x.start('h1'); await pass(1000); x.stop('h1'); await pass(3000);
  assert.equal(x.creates(), before, 'no words so far');
  x.final('h1', 'What does the annual plan cost?'); await pass(1000);
  assert.equal(x.creates(), before + 1); x.reply('r1'); await pass(8000);
  assert.equal(x.creates(), before + 1); kept(x, 'What does the annual plan cost?');
  // a hum that lands late is still nothing
  x.start('h2'); await pass(500); x.stop('h2'); await pass(3000); x.final('h2', 'Mm.'); await pass(8000);
  assert.equal(x.creates(), before + 1);
  // the next turn's answer already had it in front of it: not answered twice
  x.start('h3'); await pass(500); x.stop('h3'); await pass(3000);
  x.start('h4'); await pass(900); x.words(' And who signs it?', 'c4'); x.stop('h4'); await pass(100);
  assert.equal(x.creates(), before + 2); x.final('h3', 'When does it end?'); x.final('h4', 'And who signs it?'); await pass(200); x.reply('r2'); await pass(8000);
  assert.equal(x.creates(), before + 2);
  // an open thought that lands late keeps its pause
  const y = await join(); const b = y.creates(); y.start('h1'); await pass(1000); y.stop('h1'); await pass(2700); y.final('h1', 'I like it because...'); await pass(900);
  assert.equal(y.creates(), b); await pass(900); assert.equal(y.creates(), b + 1);
});
test('review 6: it lands while the human makes another sound that turns out to be nothing', async () => {
  const x = await join(); const before = x.creates() - 2;
  // it lands while the human makes another sound that turns out to be nothing
  x.start('h5'); await pass(500); x.stop('h5'); await pass(3000); x.start('h6'); await pass(300); x.final('h5', 'Is that right?'); await pass(300); x.stop('h6'); x.final('h6', ''); await pass(500);
  assert.equal(x.creates(), before + 3);
});

test('review 6: "wait" said over an agent still stops it when a new sound took the place of its turn', async () => {
  const x = await join(); const before = x.creates();
  await x.clip('/late.mp3', LINE); x.r.clipEl.duration = 8; x.r.clipEl.currentTime = 3;
  x.start('h1'); await pass(1500); x.stop('h1'); await pass(100); x.start('h2'); await pass(200); assert.equal(x.r.state.directorTalking, true);
  x.final('h1', 'Wait, what about the second one?'); await pass(100); assert.equal(x.r.state.directorTalking, false);
  await pass(400); x.stop('h2'); await pass(200); x.final('h2', ''); await pass(500);
  assert.equal(x.creates(), before + 1); kept(x, 'Wait, what about the second one?');
});

test('review 7: the final transcript does not cut a thinking pause short', async () => {
  const x = await join(); const before = x.creates();
  x.start('h1'); await pass(1000); x.words(' I like it because'); await pass(100); x.stop('h1'); await pass(400); x.final('h1', 'I like it because...'); 
  await pass(3300); assert.equal(x.creates(), before, 'four seconds from the last word');
  await pass(700); assert.equal(x.creates(), before + 1);
  // no captions at all: four seconds from the stop
  const y = await join({ captions: false }); const b = y.creates();
  y.start('h1'); await pass(2000); y.stop('h1'); await pass(400); y.final('h1', 'I like it because...'); await pass(3400);
  assert.equal(y.creates(), b); await pass(700); assert.equal(y.creates(), b + 1);
});

test('review 8: a commit acknowledged after its turn was judged is that turn, not a new one', async () => {
  const x = await join(); const before = x.creates();
  x.start('h1'); await pass(1000); x.words(' Can you open the list?'); await pass(350); x.final('h1', 'Can you open the list?');
  assert.equal(x.creates(), before + 1);
  // they went on as the app closed the turn: the app opens the next one itself, and closes it on a clear ask
  await pass(1300); x.words(' Can you also make it bigger?', 'c2'); await pass(700);
  assert.equal(x.sent('input_audio_buffer.commit').filter((e) => String(e.event_id).startsWith('take_')).length, 2);
  const starts = () => x.r.forwarded.filter((e) => e.type === 'input_audio_buffer.speech_started').length;
  x.ev('response.done', { response: { id: 'x' } }); await pass(100);
  const n = x.creates(); x.ev('response.created', { response: { id: 'r2' } }); x.ev('output_audio_buffer.started', {});
  const s = starts();
  x.ev('input_audio_buffer.committed', { item_id: 'p9' }); x.final('p9', 'Can you also make it bigger?'); await pass(3000);
  assert.equal(starts(), s, 'nobody started to speak again');
  assert.equal(x.sent('output_audio_buffer.clear').length, 0, 'the answer plays on'); assert.equal(x.creates(), n);
  kept(x, 'Can you also make it bigger?');
  assert.equal(x.r.state.turns.filter((t) => /bigger/.test(t.text || t.interim || '')).length, 1, 'one caption');
});
test('review 8: words found in the tail of a taken turn join it without replaying the microphone', async () => {
  const x = await join(); const before = x.creates();
  x.start('h1'); await pass(1000); x.words(' Can you open the list?'); await pass(350); x.final('h1', 'Can you open the list?'); x.reply('r1', { done: false }); await pass(500);
  const starts = x.r.forwarded.filter((e) => e.type === 'input_audio_buffer.speech_started').length;
  x.stop('zz'); await pass(300); x.final('zz', 'The second one in the list, please.'); await pass(500);
  assert.equal(x.r.forwarded.filter((e) => e.type === 'input_audio_buffer.speech_started').length, starts);
  assert.equal(x.sent('output_audio_buffer.clear').length, 0); kept(x, 'The second one in the list, please.');
  x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [] } }); x.ev('output_audio_buffer.stopped', {}); await pass(500);
  assert.equal(x.creates(), before + 2, 'and it is answered after the reply that could not know it');
});

test('review 9: a captions model that writes only after a pause is no proof of silence', async () => {
  const x = await join({ commit: 'server' });
  const taken = () => x.sent('input_audio_buffer.commit').filter((e) => String(e.event_id).startsWith('take_')).length;
  const talk = async (ms) => { for (let t = 0; t < ms; t += 50) { x.r.db = t % 600 < 450 ? -25 : -38; await pass(50); } };
  x.r.db = -55; await pass(8000); x.start('h1'); await talk(12_000);
  assert.equal(taken(), 0, 'twelve seconds in one breath');
  x.words(' So this is the plan.', 'c1'); await talk(9000); assert.equal(taken(), 0, 'nine more since its last batch of words');
  x.r.db = -55; await pass(6000); assert.equal(taken(), 1, 'a silence that was measured does end it');
  // the level is not known: only the detector may say so
  const y = await join({ commit: 'server' }); y.r.db = null; y.start('h1'); await pass(3000); y.words(' So this is the plan.', 'c1'); await pass(15_000);
  assert.equal(y.sent('input_audio_buffer.commit').filter((e) => String(e.event_id).startsWith('take_')).length, 0);
});
test('review 9: with words as they are spoken, a clear voice without any is still not cut', async () => {
  const x = await join(); x.r.db = -55; await pass(8000); x.start('h1');
  for (let t = 0; t < 9000; t += 50) { x.r.db = t % 600 < 450 ? -25 : -38; await pass(50); }
  assert.equal(x.sent('input_audio_buffer.commit').filter((e) => String(e.event_id).startsWith('take_')).length, 0, 'the captions may have stalled');
});

test('review 10: a line waiting to pick up never starts in a tab that stopped, left or lost the call', async () => {
  for (const [name, end] of [['Stop', (x) => x.voice.stopSpeech()], ['disconnect', (x) => x.voice.disconnect()], ['takeover', (x) => x.r.takeover()], ['End', (x) => { x.r.state.room = 'ending'; x.r.subs.forEach((f) => f()); }]]) {
    const x = await join(); let land; x.r.wholeClip = (u) => new Promise((res) => { land = () => res(`blob:${u}`); });
    await x.clip(`/${name}.mp3`, LINE); x.r.clipEl.currentTime = 4;
    x.start('h1'); await pass(900); x.words(' maybe seven'); await pass(100); x.stop('h1'); await pass(100); x.final('h1', ''); await pass(300);
    assert.ok(land, `${name}: the copy is being fetched`);
    x.r.clipEl.src = 'old'; end(x); await flush(); land(); await pass(1500);
    assert.equal(x.r.clipEl.src, 'old', `${name}: nothing plays`); assert.deepEqual(revoked, [`blob:/${name}.mp3`], `${name}: its copy is let go`);
  }
  const x = await join(); await x.clip('/a.mp3', LINE); x.r.clipEl.currentTime = 4;
  x.start('h1'); await pass(900); x.words(' maybe seven'); await pass(100); x.stop('h1'); await pass(100); x.final('h1', ''); await pass(300);
  assert.equal(x.r.clipEl.src, 'blob:/a.mp3', 'left alone, it does pick up');
  x.voice.stopSpeech(); assert.deepEqual(revoked, ['blob:/a.mp3']);
});

test('review 13: a renewal waits for a turn that is being judged', async () => {
  const x = await join(); const creates0 = x.creates();
  await pass(54 * 60_000 - 350 - 1900); // the renewal comes due a second after the stop, while the turn is being judged
  x.start('h1'); await pass(900); x.words(' I like it because'); x.stop('h1'); const opened = x.peers.length;
  await pass(3000); assert.equal(x.peers.length, opened, 'not under an open thought');
  x.final('h1', 'I like it because...'); await pass(1500); assert.equal(x.creates(), creates0 + 1); x.reply('r1'); await pass(3000);
  assert.ok(x.peers.length > opened, 'then it renews');
});
test('review 13: at the cap there is no waiting: the new session gets the words and owes the answer', async () => {
  const y = await join(); y.start('h1'); await pass(900); y.words(' The second one is better.'); y.stop('h1'); await pass(100);
  const b = y.creates(); y.ev('error', { error: { message: 'Your session hit the maximum duration of 60 minutes.' } }); const old = y.host.dc; old.onclose(); old.onclose?.(); await flush(); await pass(1500);
  assert.ok(y.record().includes('The second one is better.'), 'its words reach the record the new session reads');
  assert.equal(y.creates(), b + 1, 'and the new session answers it');
  assert.equal(y.peers.filter((p) => !p.isCaptions).length, 2, 'one renewal');
});

test('review 14: a thin host\'s agent is cut by words, not by noise, and its echo is nobody\'s turn', async () => {
  const x = await join({ mode: 'thin' });
  await x.clip('/a.mp3', LINE); x.r.clipEl.duration = 8; x.r.clipEl.currentTime = 3;
  x.start('h1'); await pass(3000); assert.equal(x.r.state.directorTalking, true, 'three seconds of noise');
  x.r.clipEl.currentTime = 5; x.stop('h1'); await pass(100); x.final('h1', 'We should renew the annual plan today, and tell the team'); await pass(300);
  assert.deepEqual(x.record(), []); assert.equal(x.r.state.directorTalking, true);
  x.start('h2'); await pass(900); x.words(' Wait, what about', 'c2'); await pass(100); assert.equal(x.r.state.directorTalking, false, 'words cut it');
  x.words(' the price?', 'c2'); x.stop('h2'); await pass(100); x.final('h2', 'Wait, what about the price?'); await pass(9000);
  assert.deepEqual(x.record(), ['Wait, what about the price?']);
  assert.equal(x.creates(), 0, 'the reply is the server\'s'); assert.equal(x.sent('input_audio_buffer.commit').filter((e) => String(e.event_id).startsWith('take_')).length, 0, 'and so is the turn');
  // a cut that brought nothing: the line picks up here too
  await x.clip('/b.mp3', LINE); x.r.clipEl.currentTime = 4; x.start('h3'); await pass(900); x.words(' maybe seven', 'c3'); await pass(100); x.stop('h3'); await pass(100); x.final('h3', ''); await pass(300);
  assert.equal(x.r.clipEl.src, 'blob:/b.mp3');
});

test('review 20: an observer sees a line that picked up again as no longer cut off', async () => {
  const x = await join(); x.r.state.control = 'other'; x.r.state.turns = [];
  const clip = (seq, status, o = {}) => x.relay.captionEvent({ seq, ts: new Date().toISOString(), src: 'director', tag: 'CLIP', text: status, data: { url: '/obs.mp3', status, text: LINE, ...o } });
  const line = () => x.r.state.turns.at(-1);
  clip(1, 'started'); clip(2, 'cut'); assert.equal(line().cut, true);
  clip(3, 'started', { resumed: true }); assert.equal(line().cut, false); clip(4, 'played'); assert.equal(line().cut, false);
  assert.equal(x.r.state.turns.length, 1);
});

test('a question that stopped an agent is not answered with "Claude has the floor"', async () => {
  const x = await join(); let holder = 'director';
  x.r.onAction = (name) => (name === 'voice.instructions' ? { base: 'b', live: `[ROOM NOW] ${holder ? 'Claude holds the floor right now: stay silent' : 'the floor is free'}` } : {});
  const floor = (h, kind) => x.voice.floorFromServer({ kind, state: { holder: h, requests: [], quiet: false } });
  floor('director', 'granted'); await pass(300); await x.clip('/floor.mp3', LINE); x.r.clipEl.duration = 8; x.r.clipEl.currentTime = 3; await x.voice.refreshInstructions(); await pass(300);
  x.start('h1'); await pass(900); x.words(' Wait, what about'); await pass(100); holder = null; floor(null, 'released'); await pass(300);
  x.words(' the price?'); x.stop('h1'); await pass(200);
  const sent = x.host.sent.filter((e) => e.type === 'response.create' || String(e.item?.id).startsWith('now_'));
  assert.equal(sent.at(-1).type, 'response.create'); assert.match(sent.at(-2).item.content[0].text, /the floor is free/);
});

/* ------------------------------------------------------------------ Codex's second review, 11 Dec */

// the floor as the server pushes it, and the facts it gives for the note; `slow`: how long its answer takes
const roomFacts = (x, { slow = 0 } = {}) => {
  const f = { holder: 'director', slow, asked: 0 };
  x.r.onAction = async (name) => { if (name !== 'voice.instructions') return {}; f.asked += 1; const live = `[ROOM NOW] ${f.holder ? 'Claude holds the floor right now: stay silent' : 'the floor is free'}`; if (f.slow) await new Promise((res) => setTimeout(res, f.slow)); return { base: 'b', live }; };
  f.push = (kind, o = {}) => x.voice.floorFromServer({ kind, state: { holder: f.holder, requests: [], quiet: false }, ...o });
  return f;
};
const noteBefore = (x) => { const sent = x.host.sent; const at = sent.findLastIndex((e) => e.type === 'response.create'); return sent.slice(0, at).findLast((e) => String(e.item?.id).startsWith('now_'))?.item.content[0].text; };
test('review 2.2: a reply let in by the floor waits for the facts that go with it, never long, and no other reply waits', async () => {
  const x = await join(); const f = roomFacts(x, { slow: 80 });
  f.push('granted'); await pass(500); await x.voice.refreshInstructions(); await pass(500); const before = x.creates();
  x.start('h1'); await pass(900); x.words(' Conn, what about the price?'); x.stop('h1'); await pass(100);
  f.holder = null; f.push('released'); f.push('permit', { answer: true }); await flush();
  x.r.clipEl.src = ''; x.voice.sayFromServer({ id: '/ahead.mp3', url: '/ahead.mp3', text: 'The list is ready.', by: 'director' }); await flush();
  assert.equal(x.r.clipEl.src, '', 'no line slips in ahead of the answer');
  assert.equal(x.creates(), before, 'not with the old facts'); await pass(250);
  assert.equal(x.creates(), before + 1); assert.match(noteBefore(x), /the floor is free/);
  // the server never answers: the reply still goes
  x.reply('r1'); await pass(200); x.r.clipEl.onplaying?.(); x.r.clipEl.onended?.(); await pass(200); f.slow = 60_000; f.holder = 'director'; f.push('granted'); f.holder = null; x.start('h2'); await pass(900); x.words(' Conn, and the other one?', 'c2'); x.stop('h2'); await pass(100);
  f.push('released'); f.push('permit', { answer: true }); await pass(500); assert.equal(x.creates(), before + 2, 'within half a second');
  // an ordinary reply: no floor change, nothing to wait for, even while facts are on their way
  x.reply('r2'); await pass(3000); void x.voice.refreshInstructions(); await pass(200);
  x.start('h3'); await pass(900); x.words(' What does it cost?', 'c3'); x.stop('h3'); await flush(); assert.equal(x.creates(), before + 3, 'in the same breath');
});
test('review 2.7: a room note the provider refused, lost or dropped goes out again with the next reply', async () => {
  const notes = (x) => x.host.sent.filter((e) => e.type === 'conversation.item.create' && e.item.id.startsWith('now_'));
  const ask = async (x, id) => { x.start(id); await pass(900); x.words(' What does it cost?', `c${id}`); x.stop(id); await pass(100); x.final(id, 'What does it cost?'); x.reply(`r${id}`); await pass(200); };
  const ready = async () => { const x = await join(); const f = roomFacts(x); f.holder = null; await x.voice.refreshInstructions(); await pass(500); return x; };
  const x = await ready(); await ask(x, 'a'); assert.equal(notes(x).length, 1);
  x.ev('conversation.item.added', { item: { id: notes(x)[0].item.id } }); await ask(x, 'b'); assert.equal(notes(x).length, 1, 'confirmed and unchanged: not sent twice');
  x.ev('conversation.item.deleted', { item_id: notes(x)[0].item.id }); await ask(x, 'c'); assert.equal(notes(x).length, 2, 'dropped by the provider');
  const told = x.r.forwarded.length; x.ev('error', { error: { event_id: notes(x)[1].event_id, message: 'refused' } }); await ask(x, 'd'); assert.equal(notes(x).length, 3, 'refused');
  assert.equal(x.r.forwarded.slice(told).filter((e) => e.type === 'error').length, 0, 'ours to mend, not an error of the room');
  await pass(3000); await ask(x, 'e'); assert.equal(notes(x).length, 4, 'never confirmed');
  x.ev('conversation.item.added', { item: { id: notes(x)[2].item.id } }); assert.ok(x.sent('conversation.item.delete').some((e) => e.item_id === notes(x)[2].item.id), 'the lost one landed after all: one note, not two');
  x.ev('conversation.item.added', { item: { id: notes(x)[3].item.id } }); await ask(x, 'f'); assert.equal(notes(x).length, 4);
});
test('review 1.10: Stop between the cut and the verdict ends the line for good', async () => {
  const x = await join(); await x.clip('/stop2.mp3', LINE); x.r.clipEl.currentTime = 4; x.start('h1'); await pass(900); x.words(' maybe seven'); await pass(100);
  assert.equal(x.r.state.directorTalking, false); x.r.clipEl.src = 'old'; x.voice.stopSpeech(); x.stop('h1'); await pass(100); x.final('h1', ''); await pass(1500);
  assert.equal(x.r.clipEl.src, 'old'); assert.equal(x.creates(), 1);
});
test('review 1.13: what the old session heard is on the record before the new one is minted', async () => {
  const x = await join(); let record; const mint = x.r.api.session; x.r.api.session = async (b) => { record = x.record(); return mint(b); };
  try {
    x.start('h1'); await pass(900); x.words(' What does it cost?'); x.stop('h1'); await flush(); x.reply('r1'); await pass(100);
    x.final('h1', 'What does it cost?'); // answered already: nothing is owed, the transcript alone is still in the batch
    x.ev('error', { error: { message: 'Your session hit the maximum duration of 60 minutes.' } }); x.host.dc.onclose(); await flush(); await pass(300);
    assert.deepEqual(record, ['What does it cost?']);
  } finally { x.r.api.session = mint; }
});
test('review 1.14: with captions that write after a pause, a noise still does not cut an agent; words and the final do', async () => {
  for (const mode of ['thin', 'conversational']) {
    const x = await join({ commit: 'server', mode }); x.r.db = -20; await x.clip(`/post-${mode}.mp3`, LINE); x.r.clipEl.duration = 8; x.r.clipEl.currentTime = 3;
    x.start('h1'); await pass(3000); assert.equal(x.r.state.directorTalking, true, `${mode}: three seconds of noise`);
    x.words(' Make it much shorter', 'c1'); await pass(100); assert.equal(x.r.state.directorTalking, false, `${mode}: words`);
    const y = await join({ commit: 'server', mode }); await y.clip(`/post2-${mode}.mp3`, LINE); y.r.clipEl.duration = 8; y.r.clipEl.currentTime = 3;
    y.start('h1'); await pass(1500); y.stop('h1'); await pass(100); y.final('h1', 'Make it much shorter please.'); await pass(100); assert.equal(y.r.state.directorTalking, false, `${mode}: the final`);
  }
  const z = await join({ captions: false }); z.r.db = -20; await z.clip('/none.mp3', LINE); z.start('h1'); await pass(1200); assert.equal(z.r.state.directorTalking, false, 'no captions at all: a voice, as before');
});
test('review 1.5: a sign, a currency, a percent or a point that changes the number is never erased, and is answered', async () => {
  const line = 'For the offer we should change the yearly price by 5 percent and tell the team on Monday.';
  for (const said of ['We should change the yearly price by −5 percent and tell the team.', 'We should change the yearly price by -5% and tell the team.', 'We should change the yearly price by 5 dollars and tell the team.', 'We should change the yearly price by $5 and tell the team.', 'We should change the yearly price by .5 percent and tell the team.']) {
    const x = await join(); const b = x.creates(); await x.clip(`/n${said.length}${said.charCodeAt(36)}.mp3`, line); x.r.clipEl.duration = 8; x.r.clipEl.currentTime = 1;
    x.start('h1'); await pass(1500); x.r.clipEl.currentTime = 6; x.stop('h1'); await pass(100); x.final('h1', said); await pass(300); kept(x, said);
    x.r.clipEl.onended?.(); await pass(2500); assert.equal(x.creates(), b + 1, `answered: ${said}`);
  }
});
test('review 2.8: a line the app is unsure of does not push a waiting answer aside', async () => {
  const x = await join({ captions: false }); await x.clip('/first.mp3', 'Here is the plan. Could you ask Alpha to draw the beds, and then show the list to the whole team?'); x.r.clipEl.duration = 8; x.r.clipEl.currentTime = 1; x.r.db = -80;
  x.voice.sayFromServer({ id: '/second.mp3', url: '/second.mp3', text: 'The list is ready.', by: 'director' }); await pass(200);
  x.start('h1'); await pass(1500); x.r.clipEl.currentTime = 7; x.stop('h1'); await pass(100); x.final('h1', 'Could you ask Alpha to draw the beds and then show the lift to the whole team?'); await pass(300);
  assert.equal(x.r.forwarded.find((e) => e.transcript)?.unsure, true); x.r.clipEl.onended?.(); await pass(1500);
  assert.equal(x.r.clipEl.src, '/second.mp3'); assert.equal(x.r.forwarded.some((e) => e.reason === 'overtaken'), false);
});

/* ------------------------------------------------------------------ Codex's third review, 11 Dec */

test('review 3.2: facts fetched before the floor changed do not let the reply go, and at the limit the app says who has the floor itself', async () => {
  const x = await join(); const f = roomFacts(x); f.push('granted'); await pass(300);
  const turn = async (id) => { x.start(id); await pass(900); x.words(' Conn, what about the price?', id); x.stop(id); await pass(100); };
  const release = () => { f.holder = null; f.push('released'); f.push('permit', { answer: true }); };
  await turn('h1'); const before = x.creates();
  f.slow = 100; void x.voice.refreshInstructions(); await pass(150); // asked while Claude still had it
  release(); f.slow = 200; await pass(100); assert.equal(x.creates(), before, 'the old answer came back: not it');
  await pass(250); assert.equal(x.creates(), before + 1); assert.match(noteBefore(x), /the floor is free/); assert.doesNotMatch(noteBefore(x), /out of date/);
  // too slow: the reply goes at the limit, with the one thing the app knows for sure; the real note follows
  x.reply('r1'); await pass(300); f.slow = 0; f.holder = 'director'; f.push('granted'); await pass(300); await turn('h2'); f.slow = 600; release();
  await pass(350); assert.equal(x.creates(), before + 1); await pass(150); assert.equal(x.creates(), before + 2);
  assert.match(noteBefore(x), /^\[ROOM NOW\][\s\S]*Nobody holds the floor now[^\n]*$/);
  x.reply('r2'); await pass(500); f.slow = 0; await turn('h3'); assert.equal(x.creates(), before + 3); assert.doesNotMatch(noteBefore(x), /out of date/);
  // a fetch that fails is no answer either
  x.reply('r3'); f.holder = 'director'; f.push('granted'); await pass(300); await turn('h4'); x.r.onAction = async () => { throw new Error('down'); }; release(); await pass(450);
  assert.equal(x.creates(), before + 4); assert.match(noteBefore(x), /Nobody holds the floor now/);
});
test('review 3.1: a cut line that is said again is not picked up as well, however late its copy lands', async () => {
  for (const when of ['copy on its way', 'verdict not in yet']) {
    const x = await join(); let land; x.r.wholeClip = (u) => new Promise((res) => { land = () => res(`blob:${u}`); }); const url = `/${when.slice(0, 4)}.mp3`;
    await x.clip(url, LINE); x.r.clipEl.currentTime = 4; x.start('h1'); await pass(900); x.words(' maybe seven'); await pass(100); x.stop('h1');
    if (when.startsWith('copy')) { x.final('h1', ''); await pass(300); }
    x.voice.sayFromServer({ id: `${url}2`, url: `${url}2`, text: LINE, by: 'director' }); await pass(100); if (!when.startsWith('copy')) { x.final('h1', ''); await pass(300); }
    assert.equal(x.r.clipEl.src, `${url}2`, when); x.r.clipEl.onplaying?.(); x.r.clipEl.onended?.(); await pass(100);
    land?.(); await pass(1500); assert.equal(x.r.clipEl.src, `${url}2`, `${when}: said once`);
  }
  // another line of the same agent leaves the pick-up alone
  const y = await join(); let go; y.r.wholeClip = (u) => new Promise((res) => { go = () => res(`blob:${u}`); });
  await y.clip('/keep.mp3', LINE); y.r.clipEl.currentTime = 4; y.start('h1'); await pass(900); y.words(' maybe seven'); await pass(100); y.stop('h1'); y.final('h1', ''); await pass(300);
  y.voice.sayFromServer({ id: '/other.mp3', url: '/other.mp3', text: 'The list is ready.', by: 'director' }); await pass(100); y.r.clipEl.onplaying?.(); y.r.clipEl.onended?.(); go(); await pass(500);
  assert.equal(y.r.clipEl.src, 'blob:/keep.mp3');
});
test('review 3.13: a transcript too slow for the renewal reaches the new session as a note', async () => {
  const x = await join(); const { rt } = x.r.api; x.r.api.rt = async (evs) => { await new Promise((res) => setTimeout(res, 1400)); return rt(evs); };
  try {
    x.start('h1'); await pass(900); x.words(' What does it cost?'); x.stop('h1'); await flush(); x.reply('r1'); await pass(3000); x.final('h1', 'What does it cost?');
    const opened = x.peers.length; x.ev('error', { error: { message: 'Your session hit the maximum duration of 60 minutes.' } }); x.host.dc.onclose(); await pass(1600);
    assert.ok(x.peers.length > opened, 'it does not wait longer than a second');
    const told = x.host.sent.filter((e) => e.type === 'conversation.item.create' && /What does it cost\?/.test(e.item.content?.[0]?.text)); assert.equal(told.length, 1);
    await pass(6000); assert.deepEqual(x.record(), ['What does it cost?'], 'and the record has it');
  } finally { x.r.api.rt = rt; }
  const y = await join(); y.ev('error', { error: { message: 'maximum duration' } }); y.host.dc.onclose(); await pass(1000); assert.equal(y.host.sent.filter((e) => /before the connection/.test(JSON.stringify(e))).length, 0, 'nothing late, no note');
});
// B124 review (Codex, 12 Dec): a stop said over an agent, through the whole stack
test('B124 review: "Stop." over an agent, its final empty: the captions\' words reach the record, nobody answers, the orb stops thinking', async () => {
  const x = await join(); const before = x.creates();
  await x.clip('/stop.mp3', LINE); x.r.clipEl.duration = 8; x.r.clipEl.currentTime = 3;
  x.start('h1'); await pass(600); x.words(' Stop.'); await pass(100);
  assert.equal(x.r.state.directorTalking, false, 'cut');
  x.stop('h1'); await pass(100); x.final('h1', ''); await pass(300);
  assert.ok(x.record().includes('Stop.'), 'the server has his words');
  await pass(10_000);
  assert.equal(x.creates(), before, 'no reply, no stall asking for one');
  assert.equal(x.r.state.thinking, false);
});
test('B124 review 2, 3: a short stop ("Be quiet.", "Hang on.") whose final is empty is still his stop: on the record, the clip stopped, nothing answered', async () => {
  for (const said of ['Be quiet.', 'Hang on.']) {
    const x = await join(); const before = x.creates();
    await x.clip(`/quiet-${said.length}.mp3`, LINE); x.r.clipEl.duration = 8; x.r.clipEl.currentTime = 3;
    x.start('h1'); await pass(600); x.words(` ${said}`); await pass(100);
    x.stop('h1'); await pass(100); x.final('h1', ''); await pass(300);
    assert.ok(x.record().includes(said), said);
    await pass(8000);
    assert.equal(x.creates(), before, said); assert.equal(x.r.state.directorTalking, false, `${said}: stopped, not picked up again`);
  }
});
