// B213: Gemini Live 1 as the host voice. The translator (app/src/lib/voice/gemini.ts) against a mocked Gemini socket,
// then inside the real scheduler (test/fixtures/scheduler-room.mjs: the turn keeper, barge-in and ducking, the filler
// guard, the screen change that is the whole answer), then the room server's half (config, setup, mint, prices) with
// fake providers. Nothing here reaches a network: scripts/gemini-smoke.mjs is the live check.
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// before any server module reads them: a private home, fake providers, no keychain
const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-gemini-test-')));
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1',
  CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
const G = await import('../app/src/lib/voice/gemini.ts');
const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((res) => setImmediate(res)); };

/** A bridge with a recording Gemini socket, ears and player. `player.auto`: the player reports started at once and stopped
 *  `playMs` after the reply's end, as the browser's does. */
function rig({ emit, playMs = 300, now, turns = 'hybrid', gate = true, deferWrites = false, ...opts } = {}) {
  const wire = []; const ears = []; const out = [];
  const player = {
    pushed: [], playing: null, cleared: 0,
    push(resp, b64) { this.pushed.push({ resp, b64 }); if (this.playing !== resp) { this.playing = resp; b.audio('started', resp); } },
    end(resp) { setTimeout(() => { if (this.playing === resp) { this.playing = null; b.audio('stopped', resp); } }, playMs); },
    clear() { const was = this.playing; this.playing = null; this.cleared += 1; if (was) b.audio('cleared', was); },
  };
  const pending = []; // deferWrites: the socket is still setting up; flush() writes
  const b = new G.GeminiBridge({ send: (m, cb) => { if (deferWrites) pending.push([m, cb]); else { wire.push(m); cb?.(); } } }, { send: (e) => ears.push(e) }, player, emit || ((e) => out.push(e)), { instructions: '# Who you are\n\nConn.\n\n# Tools\n\nUse them.', eagerness: 'low', turns, ...(now ? { now } : {}), ...opts });
  const sent = (pred) => wire.filter(pred);
  const kinds = () => wire.map((m) => (m.realtimeInput?.activityStart ? 'start' : m.realtimeInput?.activityEnd ? 'end' : m.realtimeInput?.audio ? 'audio' : m.clientContent ? (m.clientContent.turnComplete ? 'trigger' : 'note') : m.toolResponse ? 'tool' : '?'));
  const server = {
    text: (t) => b.serverMessage({ serverContent: { outputTranscription: { text: t } } }),
    audio: (data = 'AAAA') => b.serverMessage({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data } }] } } }),
    done: (usage) => b.serverMessage({ serverContent: { turnComplete: true }, ...(usage ? { usageMetadata: usage } : {}) }),
    interrupted: () => b.serverMessage({ serverContent: { interrupted: true } }),
    call: (name, args, id) => b.serverMessage({ toolCall: { functionCalls: [{ id, name, args }] } }),
  };
  if (turns === 'gemini' && gate) b.clientEvent({ type: 'conn.gate', open: true }); // as index.ts on open: the host's floor
  const writeAll = () => { for (const [m, cb] of pending.splice(0)) { wire.push(m); cb?.(); } };
  return { b, wire, ears, out, player, sent, kinds, server, writeAll };
}
const USAGE = { promptTokenCount: 2000, cachedContentTokenCount: 1000, responseTokenCount: 120, thoughtsTokenCount: 40, promptTokensDetails: [{ modality: 'TEXT', tokenCount: 1900 }, { modality: 'AUDIO', tokenCount: 100 }], cacheTokensDetails: [{ modality: 'TEXT', tokenCount: 1000 }], responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 120 }] };

// ---------- the translator ----------

test('B213: a reply with no human audio is a plain turn; its words, audio, end and usage come back as OpenAI events', async () => {
  const x = rig();
  x.b.clientEvent({ type: 'conversation.item.create', event_id: 'e1', item: { id: 'now_1', type: 'message', role: 'system', content: [{ type: 'input_text', text: '[ROOM NOW] Agenda: 1. Pricing (now).' }] } });
  x.b.clientEvent({ type: 'response.create', event_id: 'rc_1' });
  assert.deepEqual(x.kinds(), ['note', 'trigger'], 'the note goes in silently, then the empty turn that asks for the reply');
  assert.deepEqual(x.wire[0].clientContent.turns, [{ role: 'user', parts: [{ text: '[ROOM NOW] Agenda: 1. Pricing (now).' }] }]);
  await flush();
  assert.equal(x.out[0].type, 'conversation.item.added', 'the note is acknowledged, so the dispatcher settles it');
  assert.equal(x.out[0].item.id, 'now_1');
  const created = x.out.find((e) => e.type === 'response.created');
  const id = created.response.id;
  x.server.text('Hello, Nic.'); x.server.audio();
  x.server.done(USAGE);
  const types = x.out.map((e) => e.type);
  assert.deepEqual(types.slice(types.indexOf('response.created')), ['response.created', 'response.output_audio_transcript.delta', 'output_audio_buffer.started', 'response.output_audio_transcript.done', 'response.done']);
  const done = x.out.at(-1).response;
  assert.equal(done.id, id); assert.equal(done.status, 'completed');
  assert.deepEqual(done.usage, { input_tokens: 2000, output_tokens: 160, total_tokens: 2160,
    input_token_details: { text_tokens: 1900, audio_tokens: 100, image_tokens: 0, cached_tokens: 1000, cached_tokens_details: { text_tokens: 1000, audio_tokens: 0 } },
    output_token_details: { text_tokens: 40, audio_tokens: 120 } }, 'thinking bills as text out');
  assert.equal(x.player.pushed.length, 1);
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(x.out.at(-1).type, 'output_audio_buffer.stopped', 'its audio played out: stopped, as OpenAI reports it');
  x.b.close();
});

test('B213: the human\'s turn reaches Gemini inside an activity, from just before the ears heard it; the app\'s reply closes it', async () => {
  let t = 1_000_000;
  const x = rig({ now: () => t });
  for (let i = 0; i < 50; i++) { x.b.micChunk(`m${i}`); t += 40; } // 2 s of room before he speaks
  assert.equal(x.wire.length, 0, 'no activity, no audio: Gemini ignores audio outside one, and none is sent');
  x.b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'item_1' });
  assert.deepEqual(x.kinds().slice(0, 1), ['start']);
  const pre = x.wire.filter((m) => m.realtimeInput?.audio).map((m) => m.realtimeInput.audio.data);
  assert.equal(pre.length, Math.floor(G.PREROLL_MS / 40), 'the pre-roll: the last 0.7 s');
  assert.equal(pre.at(-1), 'm49');
  x.b.micChunk('live'); assert.equal(x.wire.at(-1).realtimeInput.audio.data, 'live', 'then the mic streams');
  x.b.earsEvent({ type: 'input_audio_buffer.speech_stopped', item_id: 'item_1' });
  x.b.micChunk('pause'); assert.equal(x.wire.at(-1).realtimeInput.audio.data, 'pause', 'the activity stays open until the app answers');
  x.b.clientEvent({ type: 'input_audio_buffer.commit', event_id: 'take_1' });
  assert.equal(x.ears.at(-1).type, 'input_audio_buffer.commit', 'the app closing a turn goes to the ears, who hold it');
  x.b.clientEvent({ type: 'response.create' });
  assert.equal(x.kinds().at(-1), 'end', 'the reply is asked for by ending the activity, never by a second turn (that made two replies, probed)');
  assert.ok(!x.kinds().includes('trigger'));
  x.b.micChunk('after'); assert.notEqual(x.wire.at(-1).realtimeInput?.audio?.data, 'after', 'after it, the mic waits for the next sound');
  assert.equal(x.out.filter((e) => e.type === 'input_audio_buffer.speech_started').length, 1, 'the ears\' events are the host\'s');
  x.b.close();
});

test('B213: an activity Gemini hears nothing in makes no reply: asked once more as a plain turn, then given up as silence', async () => {
  const x = rig();
  x.b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'c1' }); // a cough
  x.b.clientEvent({ type: 'response.create' });
  await new Promise((r) => setTimeout(r, G.WATCHDOG_MS + 50));
  assert.deepEqual(x.kinds().filter((k) => k !== 'audio'), ['start', 'end', 'trigger']);
  await new Promise((r) => setTimeout(r, G.WATCHDOG_MS + 50));
  const done = x.out.filter((e) => e.type === 'response.done');
  assert.equal(done.length, 1); assert.equal(done[0].response.status, 'completed'); assert.deepEqual(done[0].response.output, []);
  x.b.close();
});

test('B213: cancel drops the reply here at once; the server\'s rest of it is swallowed and the next reply is its own', async () => {
  const x = rig();
  x.b.clientEvent({ type: 'response.create' }); await flush();
  const first = x.out.find((e) => e.type === 'response.created').response.id;
  x.server.text('Apollo eleven began'); x.server.audio('a1');
  x.b.clientEvent({ type: 'response.cancel' }); await flush();
  const cut = x.out.find((e) => e.type === 'response.done');
  assert.equal(cut.response.id, first); assert.equal(cut.response.status, 'cancelled');
  x.b.clientEvent({ type: 'output_audio_buffer.clear' }); await flush();
  assert.equal(x.out.at(-1).type, 'output_audio_buffer.cleared');
  const n = x.out.length; const pushed = x.player.pushed.length;
  x.server.text(' on July sixteenth'); x.server.audio('late'); x.server.call('set_view', { panel: 'chat' }, 'late_call');
  assert.equal(x.out.length, n, 'nothing of the cut line reaches the app');
  assert.equal(x.player.pushed.length, pushed);
  assert.equal(x.wire.at(-1).toolResponse.functionResponses[0].scheduling, 'SILENT', 'a call of a cut line is answered "not run", silently');
  x.b.clientEvent({ type: 'response.create' }); await flush();
  const second = x.out.filter((e) => e.type === 'response.created').at(-1).response.id;
  assert.notEqual(second, first);
  x.server.interrupted(); x.server.done(); // Gemini ends the cut line (the new turn interrupted it, probed)
  x.server.text('Canberra.'); x.server.done(USAGE);
  const deltas = x.out.filter((e) => e.type === 'response.output_audio_transcript.delta');
  assert.deepEqual(deltas.map((d) => [d.response_id, d.delta]), [[first, 'Apollo eleven began'], [second, 'Canberra.']]);
  assert.equal(x.out.filter((e) => e.type === 'response.done').at(-1).response.status, 'completed');
  x.b.close();
});

test('B213: tool calls are the reply\'s output items; their results go back SILENT, and a repeat within the turn is dropped', async () => {
  const x = rig();
  x.b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 't' });
  x.b.clientEvent({ type: 'response.create' }); await flush();
  x.server.call('show_agenda', { open: true }, 'c1');
  x.server.call('set_ui', { theme: 'light' }, 'c2');
  x.server.call('set_view', { reason: 'Opening chat', panel: 'chat' }, 'c3');
  x.server.call('show_agenda', { open: true }, 'c4'); // the batch again (Live 1 did this once in the bench)
  x.server.call('set_view', { panel: 'chat', reason: 'Opening chat' }, 'c5'); // same args, other key order
  const added = x.out.filter((e) => e.type === 'response.output_item.done').map((e) => [e.item.name, e.item.call_id, e.item.arguments]);
  assert.deepEqual(added, [['show_agenda', 'c1', '{"open":true}'], ['set_ui', 'c2', '{"theme":"light"}'], ['set_view', 'c3', '{"reason":"Opening chat","panel":"chat"}']]);
  assert.deepEqual(x.wire.filter((m) => m.toolResponse).map((m) => m.toolResponse.functionResponses[0].id), ['c4', 'c5'], 'the repeats are told they were skipped');
  x.server.done();
  const done = x.out.at(-1).response;
  assert.deepEqual(done.output.map((o) => o.name), ['show_agenda', 'set_ui', 'set_view']);
  x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'out_1', type: 'function_call_output', call_id: 'c3', output: '{"ok":true,"panel":"chat"}' } });
  assert.deepEqual(x.wire.at(-1), { toolResponse: { functionResponses: [{ id: 'c3', name: 'set_view', response: { output: { ok: true, panel: 'chat' } }, scheduling: 'SILENT' }] } });
  assert.notEqual(x.kinds().at(-1), 'trigger', 'no continuation unless the app asks for one (B143)');
  x.b.close();
});

test('B213: a note goes at once unless Gemini is speaking a live reply; then it waits, and is acknowledged only once sent', async () => {
  const x = rig();
  const acks = () => x.out.filter((e) => e.type === 'conversation.item.added').map((e) => e.item.id);
  x.b.clientEvent({ type: 'response.create' });
  x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'd0', type: 'message', role: 'system', content: [{ type: 'input_text', text: '[DIRECTOR] The deadline moved.' }] } });
  assert.deepEqual(x.kinds(), ['trigger', 'note'], 'a reply nobody hears yet takes the news (the app pre-empts it)');
  x.server.text('Sure.'); x.server.audio();
  x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'd1', type: 'message', role: 'system', content: [{ type: 'input_text', text: '[DIRECTOR] Mention the deadline.' }] } });
  await flush();
  assert.deepEqual(x.kinds(), ['trigger', 'note'], 'mid-line: it waits');
  assert.deepEqual(acks(), ['d0'], 'not acknowledged before it is sent (a hang-up now leaves it pending, so it is delivered again)');
  x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'd1', type: 'message', role: 'system', content: [{ type: 'input_text', text: '[DIRECTOR] Mention the deadline.' }] } });
  x.server.done(); await flush();
  assert.deepEqual(x.kinds(), ['trigger', 'note', 'note'], 'sent once, at the reply\'s end (a retry of it adds nothing)');
  assert.deepEqual(acks(), ['d0', 'd1']);
  x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'd1', type: 'message', role: 'system', content: [{ type: 'input_text', text: '[DIRECTOR] Mention the deadline.' }] } });
  await flush();
  assert.equal(x.kinds().length, 3, 'delivered already: acknowledged, never sent twice');
  assert.deepEqual(acks(), ['d0', 'd1', 'd1']);
  x.b.close();
});

test('B213: instructions cannot change mid-session on Gemini: the changed sections go in whole as a note; turn detection goes to the ears', async () => {
  const x = rig();
  x.b.clientEvent({ type: 'session.update', session: { type: 'realtime', instructions: '# Who you are\n\nConn, the host.\n\n# Tools\n\nUse them.\n\n# Cast the room\n\nAsk who plays what.' } });
  const note = x.wire.at(-1).clientContent.turns[0].parts[0].text;
  assert.match(note, /^\[INSTRUCTIONS UPDATE\]/);
  assert.match(note, /# Who you are\n\nConn, the host\./); assert.match(note, /# Cast the room/);
  assert.doesNotMatch(note, /Use them/, 'an unchanged section is not sent again');
  x.b.clientEvent({ type: 'session.update', session: { type: 'realtime', instructions: '# Who you are\n\nConn, the host.\n\n# Tools\n\nUse them.\n\n# Cast the room\n\nAsk who plays what.' } });
  assert.equal(x.wire.length, 1, 'the same instructions again: nothing');
  assert.match(G.instructionsUpdate('# A\n\na\n\n# B\n\nb', '# A\n\na'), /no longer apply: "B"/);
  x.b.clientEvent({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: { type: 'semantic_vad', eagerness: 'medium', create_response: false, interrupt_response: false }, noise_reduction: { type: 'far_field' } } } } });
  assert.deepEqual(x.ears.at(-1), { type: 'session.update', session: { type: 'transcription', audio: { input: { turn_detection: { type: 'semantic_vad', eagerness: 'medium' }, noise_reduction: { type: 'far_field' } } } } });
  await flush();
  const td = x.out.filter((e) => e.type === 'session.updated').at(-1).session.audio.input.turn_detection;
  assert.deepEqual(td, { type: 'semantic_vad', eagerness: 'medium', create_response: false, interrupt_response: false }, 'B173: the provider never cuts the host; the app does');
  x.b.earsEvent({ type: 'session.created', session: { audio: { input: { turn_detection: { type: 'semantic_vad' } } } } });
  assert.ok(!x.out.some((e) => e.type === 'session.created'), 'the ears\' own session never reaches the voice session');
  x.b.clientEvent({ type: 'conversation.item.delete', item_id: 'old' });
  assert.equal(x.wire.length, 1, 'no delete on Gemini (the server\'s sliding window bounds the talk)');
  x.b.close();
});

test('B213: a dropped connection ends the reply in flight; the new one hears the human who is still talking', async () => {
  const x = rig();
  x.b.clientEvent({ type: 'response.create' }); await flush();
  x.server.text('One'); x.server.audio();
  x.b.reconnecting();
  assert.equal(x.out.filter((e) => e.type === 'response.done').at(-1).response.status, 'cancelled');
  x.b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'r1' });
  x.player.clear();
  const before = x.wire.length;
  x.b.reconnected();
  assert.ok(x.wire.slice(before).some((m) => m.realtimeInput?.activityStart) || x.kinds().includes('start'));
  x.b.close();
});

test('B213 + B173: words said over the host\'s line that did not cut it reach Gemini with the reply to them; what the app took for its echo does not', async () => {
  for (const [said, echo] of [['Yes, let\'s start there.', false], ['We should not renew the annual plan today.', false], ['should we start with positioning', true]]) {
    let t = 5_000_000;
    const x = rig({ now: () => t });
    const mic = (n, tag) => { for (let i = 0; i < n; i++) { x.b.micChunk(`${tag}${i}`); t += 40; } };
    x.b.clientEvent({ type: 'response.create' }); await flush();
    x.server.text('We should renew the annual plan today. Should we start with positioning?'); x.server.audio();
    mic(10, 'line');
    x.b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'o1' });
    mic(20, 'over');
    x.b.earsEvent({ type: 'input_audio_buffer.speech_stopped', item_id: 'o1' });
    assert.ok(!x.kinds().includes('start'), 'held while the line plays');
    x.b.earsEvent({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'o1', transcript: said });
    if (echo) x.b.clientEvent({ type: 'conn.heard', item_id: 'o1', verdict: 'echo' }); // the scheduler's own verdict (hearFinal)
    x.server.done(); x.player.clear(); // the line ends
    mic(200, 'after'); // 8 s: the mic ring (6 s) no longer has his words
    t -= 7000;
    x.b.clientEvent({ type: 'response.create' });
    const k = x.kinds();
    if (!echo) {
      assert.deepEqual([k.at(-1), k.includes('start')], ['end', true], `"${said}": answered with his audio (a correction is not an echo)`);
      const audio = x.wire.filter((m) => m.realtimeInput?.audio).map((m) => m.realtimeInput.audio.data);
      assert.ok(audio.includes('over0') && audio.includes('over19') && !audio.includes('after9'), 'the held sound itself, kept past the ring');
    } else assert.equal(k.at(-1), 'trigger', 'the host\'s own words coming back are never sent as his');
    x.b.close();
  }
});

// ---------- review round (Codex, 17 Dec) and native turns ----------

const pcm = (amp) => { const b = Buffer.alloc(1280); for (let i = 0; i < 640; i++) b.writeInt16LE(Math.round(amp * Math.sin(i / 3)), i * 2); return b.toString('base64'); };
const LOUD = pcm(8000); const QUIET = pcm(20); const MUTED = Buffer.alloc(1280).toString('base64');
const said = (x) => x.wire.filter((m) => m.realtimeInput?.audio).length;

test('review P1: transcription off: no word of his leaves the bridge, and no empty transcript stands for "nobody spoke"; the ears are still billed', async () => {
  const x = rig({ transcribe: false });
  x.b.earsEvent({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'a', delta: 'secret' });
  x.b.earsEvent({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript: 'secret plan', usage: { type: 'duration', seconds: 2 } });
  assert.ok(!x.out.some((e) => /input_audio_transcription/.test(e.type)), 'no transcript event at all, as an OpenAI host with transcription off');
  assert.deepEqual(x.out.find((e) => e.type === 'conn.stt').usage, { type: 'duration', seconds: 2 }, 'still billed');
  x.b.clientEvent({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: { model: 'gpt-transcribe' } } } } });
  x.b.earsEvent({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'b', transcript: 'now on' });
  assert.equal(x.out.at(-1).transcript, 'now on', 'Settings turned it back on');
  x.b.clientEvent({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: null } } } });
  assert.ok(!x.ears.some((e) => e.session?.audio?.input?.transcription === null), 'the ears keep hearing (turns)');
  x.b.close();
  // native: words heard while it was off are never kept, even if it is on again before the turn ends
  const n = rig({ turns: 'gemini' });
  for (let i = 0; i < 5; i++) n.b.micChunk(LOUD);
  n.b.clientEvent({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: null } } } });
  n.b.serverMessage({ serverContent: { inputTranscription: { text: 'my secret plan' } } });
  n.b.clientEvent({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: { model: 'x' } } } } });
  n.b.serverMessage({ serverContent: { inputTranscription: { text: ' and now this' } } });
  n.server.text('Okay.'); n.server.done();
  const words = n.out.filter((e) => /input_audio_transcription/.test(e.type)).map((e) => e.delta || e.transcript).join(' ');
  assert.doesNotMatch(words, /secret/); assert.match(words, /and now this/);
  n.b.close();
  // native, minted without Gemini's transcript: turning it on renews the session (its setup cannot add one)
  const why = [];
  const r = rig({ turns: 'gemini', transcribe: false, onRenew: (w) => why.push(w) });
  r.b.clientEvent({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: { model: 'x' } } } } });
  assert.deepEqual(why, ['transcription was turned on']);
  r.b.close();
});

test('review P1: hybrid: the mic stops going to Gemini a moment after his speech ends; a turn the app does not answer is retired, and the next reply is told', async () => {
  let t = 1_000_000;
  const x = rig({ now: () => t });
  const mic = (n) => { for (let i = 0; i < n; i++) { x.b.micChunk('m'); t += 40; } };
  x.b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'q1' });
  mic(25);
  x.b.earsEvent({ type: 'input_audio_buffer.speech_stopped', item_id: 'q1' });
  const a = said(x);
  mic(10);
  assert.equal(said(x), a + Math.ceil(G.TAIL_MS / 40), 'the tail, then nothing');
  mic(500); // 20 s of the room
  assert.equal(said(x), a + Math.ceil(G.TAIL_MS / 40), 'never the room after his turn (it was going on forever)');
  x.b.clientEvent({ type: 'conn.quiet', item_id: 'q1', why: 'others' }); // "Claude, move on.": not the host's
  x.b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'q2' });
  mic(5);
  x.b.earsEvent({ type: 'input_audio_buffer.speech_stopped', item_id: 'q2' });
  x.b.clientEvent({ type: 'response.create' });
  const k = x.kinds().filter((z) => z !== 'audio');
  assert.deepEqual(k, ['start', 'note', 'end'], 'one activity; before its end, the note that what came first was not for it');
  assert.equal(x.wire.find((m) => m.clientContent).clientContent.turns[0].parts[0].text, G.RETIRED_NOTE);
  x.b.close();
});

test('review P1: ids are unique per session (the room deduplicates events by id across rejoins and renewals)', async () => {
  const ids = [];
  for (let i = 0; i < 2; i++) { const x = rig(); x.b.clientEvent({ type: 'response.create' }); await flush(); ids.push(x.out.find((e) => e.type === 'response.created').response.id); x.b.close(); }
  assert.notEqual(ids[0], ids[1]);
  const y = rig({ prefix: 'gS1' }); y.b.clientEvent({ type: 'response.create' }); await flush();
  assert.match(y.out.find((e) => e.type === 'response.created').response.id, /^gS1_/);
  y.server.call('set_view', { panel: 'chat' }, undefined);
  assert.match(y.out.find((e) => e.type === 'response.output_item.done').item.call_id, /^gS1_/, 'a call Gemini named not');
  y.b.close();
});

test('review P1: a reply cut before Gemini said a word keeps its place: its late interrupted and turnComplete do not end the next one', async () => {
  const x = rig();
  x.b.clientEvent({ type: 'response.create' }); await flush();
  const first = x.out.find((e) => e.type === 'response.created').response.id;
  x.b.clientEvent({ type: 'response.cancel', response_id: first }); // a steer pre-empts it, nothing heard yet
  x.b.clientEvent({ type: 'response.create' }); await flush();
  const second = x.out.filter((e) => e.type === 'response.created').at(-1).response.id;
  x.server.interrupted(); x.server.done(); // the first one's boundary
  x.server.text('Here is the new answer.'); x.server.audio(); x.server.done(USAGE);
  const done = x.out.filter((e) => e.type === 'response.done');
  assert.deepEqual(done.map((d) => [d.response.id, d.response.status]), [[first, 'cancelled'], [second, 'completed']]);
  assert.equal(x.player.pushed.at(-1).resp, second, 'its audio plays');
  x.b.close();
});

test('review P1: nothing reaches Gemini before the socket\'s setup is complete, in order, on connection and resumption', () => {
  const g = new G.SetupGate(); const out = [];
  g.send('activityStart'); g.send('audio1');
  assert.equal(g.waiting, 2);
  g.ready((s) => out.push(s)); g.send('audio2');
  g.hold(); g.send('audio3'); // a resumption: the new socket is not set up yet
  g.ready((s) => out.push(`new:${s}`)); g.send('audio4');
  assert.deepEqual(out, ['activityStart', 'audio1', 'audio2', 'new:audio3', 'new:audio4']);
});

test('review P2: a reply Gemini had not begun when the connection dropped is asked again on the new one', async () => {
  const x = rig();
  x.b.clientEvent({ type: 'response.create' }); await flush();
  const id = x.out.find((e) => e.type === 'response.created').response.id;
  x.b.reconnecting();
  assert.ok(!x.out.some((e) => e.type === 'response.done'), 'not given up');
  const n = x.wire.length;
  x.b.reconnected();
  assert.deepEqual(x.wire.slice(n).map((m) => !!m.clientContent?.turnComplete), [true], 'asked again');
  x.server.text('There it is.'); x.server.done();
  assert.equal(x.out.filter((e) => e.type === 'response.done').at(-1).response.id, id);
  x.b.close();
});

test('review P2: a call repeated in a new turn (typed, or a new spoken one) is a new call; within a turn and its continuation, a repeat', async () => {
  const x = rig();
  const ran = () => x.out.filter((e) => e.type === 'response.output_item.done').length;
  x.b.clientEvent({ type: 'response.create' }); x.server.call('set_view', { panel: 'chat' }, 'a1'); x.server.done();
  x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'o1', type: 'function_call_output', call_id: 'a1', output: '{}' } });
  x.b.clientEvent({ type: 'response.create' }); x.server.call('set_view', { panel: 'chat' }, 'a2'); x.server.done(); // the continuation repeats it
  assert.equal(ran(), 1);
  x.b.clientEvent({ type: 'response.create' }); x.server.call('set_view', { panel: 'chat' }, 'a3'); x.server.done(); // he typed "open the chat" again
  assert.equal(ran(), 2);
  x.b.close();
});

test('review P2: a new reply cap (router mode) is not reported applied: the session is renewed at a quiet moment', async () => {
  const why = [];
  const x = rig({ maxOutput: 'inf', onRenew: (w) => why.push(w) });
  x.b.clientEvent({ type: 'response.create' }); x.server.text('Long answer'); x.server.audio();
  x.b.clientEvent({ type: 'session.update', session: { type: 'realtime', instructions: '# Who you are\n\nConn.\n\n# Tools\n\nUse them.', max_output_tokens: 120 } });
  assert.deepEqual(why, [], 'not mid-line');
  x.server.done(); await new Promise((r) => setTimeout(r, 350));
  assert.equal(why.length, 1); assert.match(why[0], /cap/);
  x.b.close();
});

test('review P2: a cut reply\'s cost is reported on its own id when Gemini sends it, not added to the next reply', async () => {
  const x = rig();
  x.b.clientEvent({ type: 'response.create' }); await flush();
  const id = x.out.find((e) => e.type === 'response.created').response.id;
  x.server.audio(); x.b.clientEvent({ type: 'response.cancel', response_id: id });
  x.server.interrupted(); x.server.done(USAGE);
  const u = x.out.find((e) => e.type === 'conn.usage');
  assert.equal(u.response_id, id); assert.equal(u.usage.input_tokens, 2000); assert.equal(u.model, 'gemini-live-1');
  x.b.clientEvent({ type: 'response.create' }); x.server.text('Next.'); x.server.done();
  assert.equal(x.out.filter((e) => e.type === 'response.done').at(-1).response.usage, undefined, 'the next reply carries only its own');
  x.b.close();
});

test('native turns: Gemini hears every turn (the room routes them by its transcript), muted nothing; a light detector gives the app its speech start and stop, and a muted mic never teaches it the floor', () => {
  const x = rig({ turns: 'gemini' });
  for (let i = 0; i < 10; i++) x.b.micChunk(QUIET);
  assert.equal(said(x), 10, 'the room too: Gemini\'s own detector decides');
  for (let i = 0; i < 5; i++) x.b.micChunk(LOUD);
  assert.equal(x.out.filter((e) => e.type === 'input_audio_buffer.speech_started').length, 1);
  for (let i = 0; i < 20; i++) x.b.micChunk(QUIET);
  assert.equal(x.out.filter((e) => e.type === 'input_audio_buffer.speech_stopped').length, 1);
  x.b.clientEvent({ type: 'conn.gate', open: false }); // the director has the floor
  const n = said(x);
  for (let i = 0; i < 10; i++) x.b.micChunk(LOUD);
  assert.equal(said(x), n + 10, 'heard over another\'s floor (its answer is what is dropped)');
  for (let i = 0; i < 20; i++) x.b.micChunk(QUIET);
  const m = said(x); const starts = x.out.filter((e) => e.type === 'input_audio_buffer.speech_started').length;
  for (let i = 0; i < 1000; i++) x.b.micChunk(MUTED); // 40 s muted
  assert.equal(said(x), m, 'muted: nothing');
  for (let i = 0; i < 100; i++) x.b.micChunk(QUIET); // unmuted, the same quiet room
  assert.equal(x.out.filter((e) => e.type === 'input_audio_buffer.speech_started').length, starts, 'the floor it learned survives the mute: no false turn');
  assert.ok(!x.kinds().some((k) => k === 'start' || k === 'end'), 'no manual activities');
  x.b.close();
});

test('native turns: Gemini answers by itself; its transcript of him is the record; the app\'s request just after his turn is that answer, not a second one', async () => {
  let t = 1_000_000;
  const x = rig({ turns: 'gemini', now: () => t });
  for (let i = 0; i < 10; i++) { x.b.micChunk(LOUD); t += 40; }
  for (let i = 0; i < 20; i++) { x.b.micChunk(QUIET); t += 40; }
  const item = x.out.find((e) => e.type === 'input_audio_buffer.speech_stopped').item_id;
  x.b.clientEvent({ type: 'response.create' }); // the app judged his turn first (a clear ask)
  assert.ok(!x.kinds().includes('trigger'), 'it waits for Gemini\'s own answer');
  x.b.serverMessage({ serverContent: { inputTranscription: { text: 'How long should an interview be?' } } });
  x.server.text('About twenty minutes.'); x.server.audio(); x.server.call('set_agenda_item', { item: 1, status: 'now' }, 'c1'); x.server.done(USAGE);
  await flush();
  const created = x.out.filter((e) => e.type === 'response.created');
  assert.equal(created.length, 1, 'one reply');
  assert.equal(x.out.find((e) => e.type.endsWith('transcription.completed')).transcript, 'How long should an interview be?');
  assert.equal(x.out.find((e) => e.type.endsWith('transcription.completed')).item_id, item, 'on his turn');
  x.b.clientEvent({ type: 'response.create' }); await flush(); // a request that comes after it: already answered
  assert.ok(!x.kinds().includes('trigger'));
  const last = x.out.filter((e) => e.type === 'response.done').at(-1).response;
  assert.deepEqual([last.status, last.output], ['completed', []], 'an empty reply closes it');
  x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'o1', type: 'function_call_output', call_id: 'c1', output: '{}' } });
  x.b.clientEvent({ type: 'response.create' });
  assert.equal(x.kinds().at(-1), 'trigger', 'a tool\'s continuation is asked for as a plain turn');
  x.b.close();
});

test('native turns: his speech over a line he hears: Gemini\'s interrupted cuts it here too; a request with no answer from Gemini becomes a plain turn', async () => {
  let t = 1_000_000;
  const x = rig({ turns: 'gemini', now: () => t });
  for (let i = 0; i < 10; i++) { x.b.micChunk(LOUD); t += 40; }
  x.b.clientEvent({ type: 'response.create' }); // the app wants it: bound
  x.server.text('A long story'); x.server.audio();
  assert.equal(x.out.filter((e) => e.type === 'response.created').length, 1);
  x.server.interrupted(); x.server.done();
  const d = x.out.filter((e) => e.type === 'response.done').at(-1).response;
  assert.equal(d.status, 'cancelled'); assert.ok(x.player.cleared >= 1, 'flushed');
  for (let i = 0; i < 10; i++) { x.b.micChunk(LOUD); t += 40; }
  for (let i = 0; i < 20; i++) { x.b.micChunk(QUIET); t += 40; }
  x.b.clientEvent({ type: 'response.create' });
  await new Promise((r) => setTimeout(r, G.BIND_MS + 100));
  assert.equal(x.kinds().at(-1), 'trigger', 'Gemini kept silent: the app\'s reply is asked for');
  x.b.close();
});

test('review 2 P1: native: Gemini\'s answer waits for the app\'s verdict on his turn: played on its request, dropped (calls never run) on a quiet one, or when the floor is another\'s', async () => {
  // (a) held until the app asks: nothing announced, nothing played, no call run
  const x = rig({ turns: 'gemini' });
  for (let i = 0; i < 5; i++) x.b.micChunk(LOUD);
  x.b.serverMessage({ serverContent: { inputTranscription: { text: 'Open the chat.' } } });
  x.server.call('set_view', { panel: 'chat' }, 'v1'); x.server.text('Done.'); x.server.audio(); x.server.done();
  assert.ok(!x.out.some((e) => e.type === 'response.created' || e.type === 'response.output_item.done'), 'held');
  assert.equal(x.player.pushed.length, 0);
  assert.equal(x.out.find((e) => e.type === 'input_audio_buffer.speech_stopped')?.by, 'gemini', 'Gemini ended his turn: the app hears it at once');
  assert.equal(x.out.find((e) => e.type.endsWith('transcription.completed')).transcript, 'Open the chat.', 'his words reach the app before the verdict');
  x.b.clientEvent({ type: 'response.create' }); await flush();
  assert.deepEqual(x.out.filter((e) => /^response\.(created|output_item\.done|done)$/.test(e.type)).map((e) => e.type), ['response.created', 'response.output_item.done', 'response.done'], 'released whole, in order');
  assert.equal(x.player.pushed.length, 1);
  assert.ok(!x.kinds().includes('trigger'));
  x.b.close();
  // (b) a quiet verdict (B143: "Claude, move on."), after Gemini answered: dropped; the next reply is told
  const q = rig({ turns: 'gemini' });
  for (let i = 0; i < 5; i++) q.b.micChunk(LOUD);
  const item = q.out.find((e) => e.type === 'input_audio_buffer.speech_started').item_id;
  q.server.call('post_to_chat', { markdown: 'x' }, 'p1'); q.server.text('Sure, Claude.'); q.server.done();
  q.b.clientEvent({ type: 'conn.quiet', item_id: item, why: 'others' });
  assert.ok(!q.out.some((e) => /^response\./.test(e.type)), 'never announced, its call never run');
  assert.deepEqual(q.wire.filter((m) => m.toolResponse).map((m) => m.toolResponse.functionResponses[0].id), ['p1'], 'Gemini is told the call did not run');
  q.b.clientEvent({ type: 'response.create' }); // later, a steer asks for a reply
  assert.equal(q.wire.filter((m) => m.clientContent).at(-2).clientContent.turns[0].parts[0].text, G.UNHEARD_NOTE);
  q.b.close();
  // (c) a quiet verdict before Gemini answers, and the floor another's: dropped at once
  const r = rig({ turns: 'gemini' });
  for (let i = 0; i < 5; i++) r.b.micChunk(LOUD);
  r.b.clientEvent({ type: 'conn.turn', item_id: r.out.find((e) => e.type === 'input_audio_buffer.speech_started').item_id, verdict: 'stop' });
  r.server.text('Okay.'); r.server.audio(); r.server.done();
  r.b.clientEvent({ type: 'conn.gate', open: false });
  for (let i = 0; i < 30; i++) r.b.micChunk(QUIET); for (let i = 0; i < 5; i++) r.b.micChunk(LOUD);
  r.server.text('I can help.'); r.server.audio(); r.server.done();
  assert.ok(!r.out.some((e) => /^response\./.test(e.type))); assert.equal(r.player.pushed.length, 0);
  r.b.close();
  // (d) the gate starts closed: nothing Gemini says before the app knows whose floor it is is heard
  const s = rig({ turns: 'gemini', gate: false });
  for (let i = 0; i < 5; i++) s.b.micChunk(LOUD);
  s.server.text('Hello!'); s.server.audio(); s.server.done();
  assert.ok(!s.out.some((e) => /^response\./.test(e.type)));
  s.b.close();
});

test('review 2 P1: native: room facts that land after Gemini made its answer get a fresh one; facts alone never ask for speech', async () => {
  const x = rig({ turns: 'gemini' });
  for (let i = 0; i < 5; i++) x.b.micChunk(LOUD);
  x.server.text('None of them is done.'); x.server.audio(); x.server.done(); // made on the old facts
  x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'now_2', type: 'message', role: 'system', content: [{ type: 'input_text', text: '[ROOM NOW] Item 2 is done.' }] } });
  x.b.clientEvent({ type: 'response.create' }); await flush();
  assert.deepEqual(x.kinds().filter((k) => k !== 'audio'), ['note', 'trigger'], 'the new facts, then a fresh answer');
  assert.ok(!x.out.some((e) => e.type === 'response.created' && x.player.pushed.length), 'the stale one is never heard');
  x.server.text('Item 2 is done.'); x.server.audio(); x.server.done(); await flush();
  for (let i = 0; i < 30; i++) x.b.micChunk(QUIET); for (let i = 0; i < 5; i++) x.b.micChunk(LOUD); // his next turn
  x.server.text('Sure.'); x.server.audio(); x.server.done();
  x.b.clientEvent({ type: 'response.create' }); await flush(); // released: answered
  x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'now_3', type: 'message', role: 'system', content: [{ type: 'input_text', text: '[ROOM NOW] the same room' }] } });
  const n = x.wire.length;
  x.b.clientEvent({ type: 'response.create' }); await flush(); // the app's request for that same turn
  assert.ok(!x.wire.slice(n).some((m) => m.clientContent?.turnComplete), 'facts are not a new request for speech: answered already');
  x.b.close();
});

test('review 2 P1: hybrid: a turn the app closed itself and then ruled out stops the mic at once; his next speech opens it again', () => {
  let t = 1_000_000;
  const x = rig({ now: () => t });
  const mic = (n) => { for (let i = 0; i < n; i++) { x.b.micChunk('m'); t += 40; } };
  x.b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'q1' });
  mic(10);
  x.b.clientEvent({ type: 'input_audio_buffer.commit', event_id: 'take_1' }); // the app closed it before the ears did
  x.b.clientEvent({ type: 'conn.quiet', item_id: 'q1', why: 'others' });
  const n = said(x);
  mic(100);
  assert.equal(said(x), n, 'nothing after the verdict (the ears still think he speaks)');
  x.b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'q2' });
  mic(3);
  assert.ok(said(x) > n, 'a new turn of his goes in');
});

test('review 2 P2: a call is a repeat only within its own continuation: the next human turn may ask for it again', () => {
  for (const turns of ['gemini', 'hybrid']) {
    const x = rig({ turns });
    const ran = () => x.out.filter((e) => e.type === 'response.output_item.done').length;
    x.b.clientEvent({ type: 'response.create' }); x.server.call('set_view', { panel: 'chat' }, 'a1'); x.server.done();
    x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'o1', type: 'function_call_output', call_id: 'a1', output: '{"ok":true}' } }); // quiet: no continuation (B143)
    if (turns === 'gemini') { for (let i = 0; i < 5; i++) x.b.micChunk(LOUD); for (let i = 0; i < 20; i++) x.b.micChunk(QUIET); } else x.b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'h2' });
    x.b.clientEvent({ type: 'response.create' }); x.server.call('set_view', { panel: 'chat' }, 'a2'); x.server.done();
    assert.equal(ran(), 2, `${turns}: "open the chat" again, later: it runs`);
    x.b.close();
  }
});

test('review 2 P2: notes are acknowledged only once the socket wrote them; a cut reply keeps the cost it had; a native host speaking is not idle', async () => {
  const x = rig({ deferWrites: true });
  x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'n1', type: 'message', role: 'system', content: [{ type: 'input_text', text: '[DIRECTOR] x' }] } });
  await flush();
  assert.ok(!x.out.some((e) => e.type === 'conversation.item.added'), 'still behind the setup: not delivered');
  x.writeAll(); await flush();
  assert.equal(x.out.find((e) => e.type === 'conversation.item.added').item.id, 'n1');
  x.b.close();
  const y = rig();
  y.b.clientEvent({ type: 'response.create' }); await flush();
  y.server.audio();
  y.b.serverMessage({ serverContent: { interrupted: true }, usageMetadata: USAGE }); // its usage in the same message
  y.server.done();
  const cut = y.out.find((e) => e.type === 'response.done').response;
  assert.equal(cut.status, 'cancelled'); assert.equal(cut.usage?.input_tokens, 2000, 'billed on the cut reply, once');
  assert.ok(!y.out.some((e) => e.type === 'conn.usage'));
  y.b.close();
  const z = rig({ turns: 'gemini' });
  assert.equal(z.b.idle(), true);
  for (let i = 0; i < 5; i++) z.b.micChunk(LOUD);
  assert.equal(z.b.idle(), false, 'he is talking: a GoAway waits');
  z.b.close();
});

test('review 2 P2: each voice reply is priced by its own model, cached audio at its own rate', () => {
  const g = { input_tokens: 1_000_000, input_token_details: { audio_tokens: 1_000_000, text_tokens: 0, cached_tokens: 1_000_000, cached_tokens_details: { audio_tokens: 1_000_000, text_tokens: 0 } }, output_token_details: {} };
  assert.equal(Math.round(G.replyUsd(g, 'gemini-live-1') * 1000) / 1000, 0.15);
  const a = { input_tokens: 1_000_000, input_token_details: { audio_tokens: 1_000_000, text_tokens: 0, cached_tokens: 0 }, output_token_details: {} };
  assert.equal(G.replyUsd(a, 'gemini-live-1') + G.replyUsd(a, 'gpt-realtime-2.1'), 35, 'one each: $3 + $32, never one model\'s rate for both');
});

test('review 2 (smoke): "<no speech>" is not output; Gemini answering the same turn again repeats no call', async () => {
  const x = rig({ turns: 'gemini' });
  for (let i = 0; i < 5; i++) x.b.micChunk(LOUD);
  x.b.serverMessage({ serverContent: { outputTranscription: { text: '<no speech>' } } }); x.server.done(); // "Quick question." and a pause
  assert.ok(!x.out.some((e) => /^response\./.test(e.type)), 'no reply at all');
  x.server.call('set_view', { panel: 'chat' }, 'c1'); x.server.done();
  x.b.clientEvent({ type: 'response.create' });
  x.server.call('set_view', { panel: 'chat' }, 'c2'); x.server.done(); // its own repeat, a turn later
  x.b.clientEvent({ type: 'response.create' }); await flush();
  assert.deepEqual(x.out.filter((e) => e.type === 'response.output_item.done').map((e) => e.item.call_id), ['c1']);
  x.b.close();
});

test('smoke 17 Dec: a turn Gemini chose not to voice ("Quick question." before a pause) closes none of his words: one final transcript, the whole sentence', () => {
  const x = rig({ turns: 'gemini' });
  for (let i = 0; i < 5; i++) x.b.micChunk(LOUD);
  x.b.serverMessage({ serverContent: { inputTranscription: { text: 'Quick question.' } } });
  x.b.serverMessage({ serverContent: { outputTranscription: { text: '<no speech>' }, turnComplete: true } });
  x.b.serverMessage({ serverContent: { inputTranscription: { text: ' How long should it be?' } } });
  x.server.text('Twenty minutes.'); x.server.done();
  const finals = x.out.filter((e) => e.type.endsWith('transcription.completed'));
  assert.deepEqual(finals.map((e) => e.transcript), ['Quick question. How long should it be?']);
  x.b.close();
});

test('smoke 17 Dec: a tool continuation that repeats a call with other words (its reason) is a repeat', async () => {
  const x = rig({ turns: 'gemini' });
  for (let i = 0; i < 5; i++) x.b.micChunk(LOUD);
  x.b.clientEvent({ type: 'response.create' });
  x.server.call('show_agenda', { open: true }, 'a'); x.server.call('set_view', { panel: 'chat', reason: 'Opening chat panel as requested' }, 'b'); x.server.done(); await flush();
  x.b.clientEvent({ type: 'conversation.item.create', item: { id: 'o1', type: 'function_call_output', call_id: 'a', output: '{"ok":true}' } });
  x.b.clientEvent({ type: 'response.create' }); // show_agenda's continuation
  x.server.call('set_view', { panel: 'chat', reason: 'Opening the chat panel' }, 'c'); x.server.done(); await flush();
  assert.deepEqual(x.out.filter((e) => e.type === 'response.output_item.done').map((e) => e.item.call_id), ['a', 'b']);
  x.b.close();
});

// ---------- the room server ----------

const C = await import('../server/config.mjs');
const GL = await import('../server/gemini-live.mjs');
const RT = await import('../server/realtime.mjs');
const P = await import('../server/prices.mjs');

test('B213 config: a host voice picks Gemini Live 1 by its model; Duplex and a Gemini voice that is not the host are refused', () => {
  const cfg = (over) => { const c = C.defaults('/tmp/x'); Object.assign(c.participants[1], over); return c; };
  assert.deepEqual(C.validate(cfg({ model: 'gemini-live-1', voice: 'Kore', language: 'fr-FR' })), []);
  assert.match(C.validate(cfg({ model: 'gemini-live-duplex-1' })).join('\n'), /no text turns mid-session/);
  const two = cfg({}); two.participants.push({ id: 'second', kind: 'voice', name: 'Echo', model: 'gemini-live-1' });
  assert.match(C.validate(two).join('\n'), /host voice only/);
  assert.match(C.validate(cfg({ model: 'gemini-live-1', language: 7 })).join('\n'), /language must be a string/);
  assert.equal(GL.isGeminiVoice({ model: 'gpt-realtime-2.1' }), false);
});

test('B213 setup: native turns when asked (Gemini\'s detector, a short silence, its transcript); hybrid (the default since B215) on manual activity; NON_BLOCKING tools, compression, resumption', () => {
  const tool = [{ type: 'function', name: 'set_view', description: 'Change the screen', parameters: { type: 'object', properties: { panel: { type: 'string' } } } }];
  const n = GL.geminiSetup({ model: 'gemini-live-1', instructions: 'Be Conn.', tools: tool, voice: 'marin', v: { turns: 'gemini' } });
  assert.deepEqual(n.realtimeInputConfig, { automaticActivityDetection: { disabled: false, silenceDurationMs: 350, prefixPaddingMs: 200 }, activityHandling: 'START_OF_ACTIVITY_INTERRUPTS' });
  assert.deepEqual(n.inputAudioTranscription, {}, 'his words are the record');
  assert.equal(GL.geminiSetup({ model: 'gemini-live-1', instructions: 'x', transcribe: false, v: { turns: 'gemini' } }).inputAudioTranscription, undefined, 'transcription off: Gemini transcribes nothing of his');
  assert.equal(GL.geminiSetup({ model: 'gemini-live-1', instructions: 'x', v: { turns: 'gemini', silence_ms: 500 } }).realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 500);
  const s = GL.geminiSetup({ model: 'gemini-live-1', instructions: 'Be Conn.', tools: tool, voice: 'marin' });
  assert.equal(s.model, 'models/gemini-live-1');
  assert.deepEqual(s.realtimeInputConfig, { automaticActivityDetection: { disabled: true }, activityHandling: 'START_OF_ACTIVITY_INTERRUPTS' });
  assert.ok(!('inputAudioTranscription' in s), 'hybrid: the human\'s words come from the ears');
  assert.equal(s.tools[0].functionDeclarations[0].behavior, 'NON_BLOCKING');
  assert.deepEqual(s.tools[0].functionDeclarations[0].parametersJsonSchema, { type: 'object', properties: { panel: { type: 'string' } } });
  assert.deepEqual(s.contextWindowCompression, { triggerTokens: 32000, slidingWindow: { targetTokens: 16000 } });
  assert.deepEqual(s.sessionResumption, {});
  assert.deepEqual(s.generationConfig.speechConfig, { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'zephyr' } } }, 'marin is an OpenAI voice: Gemini\'s default, Zephyr, named (B232)');
  const k = GL.geminiSetup({ model: 'gemini-live-1', instructions: 'x', voice: 'Kore', language: 'fr-FR', v: { context_tokens: 12000 } });
  assert.deepEqual(k.generationConfig.speechConfig, { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } }, languageCode: 'fr-FR' });
  assert.deepEqual(k.contextWindowCompression, { triggerTokens: 40000, slidingWindow: { targetTokens: 20000 } });
});

test('B213 prices: the ledger prices a Gemini host at Live 1 rates (audio $3 in, $12 out; text $0.75 in, $4.50 out)', () => {
  const u = { input_tokens: 2_000_000, output_tokens: 2_000_000, input_token_details: { text_tokens: 1_000_000, audio_tokens: 1_000_000, cached_tokens: 0 }, output_token_details: { text_tokens: 1_000_000, audio_tokens: 1_000_000 } };
  assert.equal(Math.round(RT.costOf(u, 'gemini-live-1').cost * 100) / 100, 0.75 + 3 + 4.5 + 12);
  assert.equal(Math.round(RT.costOf(u, 'gpt-realtime-2.1').cost), 4 + 32 + 24 + 64, 'OpenAI unchanged');
  assert.equal(P.priceOf('gemini-live-1').model, 'gemini-live');
  assert.equal(P.costOfTokens('gemini-live-1', { input_uncached: 1_000_000, audio_in: 1_000_000, output: 1_000_000, audio_out: 1_000_000 }), 15);
  assert.equal(G.GEMINI_LIVE_PRICES.audio_out, P.GEMINI_LIVE_PRICES.audio_out, 'one number per price, app and server');
});

test('review P2/P3: prices and keys: cached audio at its own discount; the ledger keeps the model each reply was made with; env keys before the keychain', async () => {
  const u = { input_tokens: 1_000_000, output_tokens: 0, input_token_details: { text_tokens: 0, audio_tokens: 1_000_000, cached_tokens: 1_000_000, cached_tokens_details: { text_tokens: 0, audio_tokens: 1_000_000 } }, output_token_details: {} };
  assert.equal(Math.round(RT.costOf(u, 'gemini-live-1').cost * 1000) / 1000, 0.15, '5% of $3, not the text cache rate');
  const U = await import('../server/usage.mjs');
  const cfg = C.defaults('/tmp/x'); cfg.participants[1].model = 'gemini-live-1'; // the room is on Gemini now
  const ev = { seq: 1, ts: new Date().toISOString(), tag: 'RT', src: 'voice', data: { response_id: 'r1', model: 'gpt-realtime-2.1', usage: { input_tokens: 10, output_tokens: 10, input_token_details: {}, output_token_details: {} } } };
  const recs = U.recordsFromEvents ? U.recordsFromEvents([ev], cfg) : null;
  if (recs) { const r = recs.find((x) => x.id === 'rt:r1'); assert.equal(r.provider, 'openai'); assert.equal(r.model, 'gpt-realtime-2.1'); }
  const env = { ...process.env };
  try {
    delete process.env.GEMINI_API_KEY; process.env.GOOGLE_API_KEY = 'from-env';
    assert.equal(C.geminiKey(), 'from-env');
  } finally { process.env = env; }
});

// a real room with fake providers: what /api/session hands the browser for a Gemini host
let S;
before(async () => {
  const dir = path.join(TMP, 'room'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/samples/gemini-host.config.json'), 'utf8'))));
  const { startServer } = await import('../server/index.mjs');
  for (let i = 0; i < 10 && !S; i++) {
    try { S = await startServer({ dir, port: 4790 + Math.floor(Math.random() * 10), quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
});
after(async () => { mock.timers.reset(); await S?.close(); });

test('B213 mint: a native room (turns "gemini") gets a Gemini token with the whole setup locked and no OpenAI key; the sample room (hybrid, the default) adds the ears', async () => {
  const { fakeMints } = await import('../server/providers.mjs');
  fakeMints.length = 0;
  const v = S.ctx.config.participants.find((p) => p.id === 'voice');
  v.turns = 'gemini';
  const m = await RT.mintSession(S.ctx, { mic: 'far_field' }).finally(() => { delete v.turns; });
  assert.equal(m.provider, 'gemini'); assert.equal(m.model, 'gemini-live-1');
  assert.equal(m.gemini.token, 'auth_tokens/fake'); assert.equal(m.gemini.url, GL.GEMINI_WS_URL);
  assert.equal(m.gemini.uses, GL.GEMINI_TOKEN_USES); assert.equal(m.gemini.turns, 'gemini'); assert.equal(m.gemini.transcribe, true);
  assert.equal(m.client_secret, null, 'native turns: nothing of OpenAI is minted');
  assert.ok(!fakeMints.some((x) => x.type), 'no OpenAI session at all');
  assert.match(m.live, /^\[ROOM NOW\]/, 'the room\'s state goes with the first reply, as for OpenAI');
  const setup = fakeMints.find((x) => x.gemini).gemini;
  assert.equal(setup.model, 'models/gemini-live-1');
  assert.equal(setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 350);
  assert.equal(setup.systemInstruction.parts[0].text, m.gemini.instructions, 'the browser diffs later updates against what was minted');
  const names = setup.tools[0].functionDeclarations.map((f) => f.name);
  for (const n of ['set_view', 'show_agenda', 'set_ui', 'post_to_chat']) assert.ok(names.includes(n), n);
  assert.deepEqual(await RT.vocabFor(S.ctx, S.ctx.config.participants.find((p) => p.id === 'voice')).then((x) => x.transcription), undefined, 'no ears to refresh');
  // hybrid (the sample sets no turns): the ears, with a model that takes turn detection, kept for refreshes
  const tr = S.ctx.config.transcription;
  tr.model = 'gpt-live-transcribe';
  try {
    fakeMints.length = 0;
    const h = await RT.mintSession(S.ctx, { mic: 'far_field' });
    assert.equal(h.client_secret, 'ek_fake'); assert.equal(h.gemini.turns, 'hybrid');
    const ears = fakeMints.find((x) => x.type === 'transcription');
    assert.deepEqual(ears.audio.input.turn_detection, GL.GEMINI_EARS_VAD, 'B216: silence ends the ears\' turns in a Gemini room');
    assert.equal(ears.audio.input.transcription.model, 'gpt-transcribe', 'gpt-live-transcribe refuses turn detection');
    assert.equal((await RT.vocabFor(S.ctx, v)).transcription.model, 'gpt-transcribe', 'a vocabulary refresh keeps the ears\' model');
  } finally { tr.model = 'gpt-transcribe'; }
});

// ---------- inside the real scheduler ----------

/** the scheduler room, its fake voice session replaced by the bridge: what the scheduler sends goes through it, and
 *  what Gemini says comes back as the events a VoiceSession would hand on */
let room = null; // the fixture mocks the clock for the rest of the file: loaded last, after the real-time tests
async function gRoom({ turns = 'hybrid', transcribe = true } = {}) {
  room ??= (await import('./fixtures/scheduler-room.mjs')).room;
  const x = room();
  x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { ok: true } }; };
  x.r.voiceEl.volume = 1;
  const g = rig({ emit: (ev) => { const { type, ...o } = ev; x.ev(type, o); }, playMs: 400, turns, transcribe });
  // as index.ts: the app's verdicts on turns reach a Gemini host
  x.sched.setReporter((_s, ev) => { x.reports.push(ev); if (/^conn\.(turn|quiet)$/.test(ev.type)) g.b.clientEvent(ev); });
  let n = 0;
  Object.assign(x.s, {
    send: (ev) => { x.sent.push(ev); g.b.clientEvent(ev); },
    createResponse() { this.resp.requested(`rc${++n}`); x.sent.push({ type: 'response.create' }); g.b.clientEvent({ type: 'response.create' }); },
    cancelResponse() { const ev = this.resp.cancel(); if (ev) { x.sent.push(ev); g.b.clientEvent(ev); } return !!ev; },
    inject: async (key, item) => { x.sent.push({ type: 'inject', key, text: item.content?.[0]?.text ?? '' }); g.b.clientEvent({ type: 'conversation.item.create', item: { id: key, ...item } }); return 'ok'; },
    turnDetection: g.b.sessionEvent().session.audio.input.turn_detection,
    setAutoResponse(on) { if (this.autoResponse === on) return; this.autoResponse = on; g.b.clientEvent({ type: 'conn.gate', open: on }); }, // as session.ts
  });
  const level = { loud: false };
  const mic = setInterval(() => g.b.micChunk(turns === 'gemini' ? (level.loud ? LOUD : QUIET) : 'mic'), 40);
  return { x, g, level, start: (id) => { x.r.heard = { text: '', lastWordAt: 0, finished: false }; g.b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: id }); },
    stop: (id) => g.b.earsEvent({ type: 'input_audio_buffer.speech_stopped', item_id: id }), done: () => { clearInterval(mic); g.b.close(); } };
}
async function turn(R, id, words, ms = 1200) { R.start(id); await R.x.pass(300); R.x.words(words); R.stop(id); await R.x.pass(ms); }
async function speaks(R, words) {
  await R.x.pass(50);
  R.g.server.text(words); R.g.server.audio();
  await R.x.pass(50);
}

test('B213 in the scheduler: a question is answered by ending the activity; the reply plays and the floor comes back', async () => {
  const R = await gRoom();
  try {
    await turn(R, 't1', 'How long should a first customer interview be?');
    assert.equal(R.x.creates(), 1);
    assert.deepEqual(R.g.kinds().filter((k) => k !== 'audio'), ['start', 'end'], 'one activity, closed by the reply');
    await speaks(R, 'About twenty minutes.');
    assert.equal(R.x.s.playing, true);
    R.g.server.done(USAGE);
    await R.x.pass(600);
    assert.equal(R.x.s.playing, false); assert.equal(R.x.s.responding, false);
    assert.equal(R.x.s.resp.active, null);
  } finally { R.done(); }
});

test('B213 + B173 in the scheduler: a sound over Conn ducks it and never reaches Gemini; words cut it and reach Gemini from before the sound', async () => {
  const R = await gRoom();
  try {
    await turn(R, 't0', 'Can you close the whiteboard?');
    await speaks(R, 'Okay, I’ll make those changes in sequence so nothing steps on anything else, and then we can look at the chat together.');
    const acts = () => R.g.kinds().filter((k) => k === 'start').length;
    const a0 = acts();
    R.start('n1');
    await R.x.pass(50);
    assert.equal(R.x.r.voiceEl.volume, 0.25, 'ducked');
    assert.equal(acts(), a0, 'held here: speech in an activity would cut the line at the server');
    await R.x.pass(1200); R.stop('n1'); R.x.sched.hearFinal('n1', ''); await R.x.pass(500);
    assert.equal(acts(), a0, 'a noise: never sent');
    assert.equal(R.g.player.cleared, 0, 'and never cut');
    R.start('h1');
    await R.x.pass(850);
    R.x.words('Wait, what about the bubbles?', false);
    await R.x.pass(100);
    assert.equal(acts(), a0 + 1, 'his words cut Conn: they reach Gemini now');
    const cut = R.x.sent.find((e) => e.type === 'response.cancel');
    assert.ok(cut, 'the reply is cancelled'); assert.ok(R.g.player.cleared >= 1, 'and its audio cleared here');
    const i = R.g.wire.findLastIndex((m) => m.realtimeInput?.activityStart);
    assert.ok(R.g.wire.slice(i + 1).filter((m) => m.realtimeInput?.audio).length >= 20, 'from just before the sound: the pre-roll and the words so far');
    R.g.server.audio('late'); // the rest of the cut line
    assert.ok(!R.g.player.pushed.some((p) => p.b64 === 'late'), 'the cut line never plays again');
    R.stop('h1'); await R.x.pass(1500);
    assert.equal(R.g.kinds().filter((k) => k === 'end').length, 2, 'his question is answered by ending his activity');
  } finally { R.done(); }
});

test('B213 + B143 in the scheduler: a screen-only call is the whole answer: its result goes back silent and nothing more is asked', async () => {
  const R = await gRoom();
  try {
    await turn(R, 't1', 'Open the chat.');
    await R.x.pass(50);
    R.g.server.call('set_view', { panel: 'chat', reason: 'Opening the chat' }, 'call_1');
    R.g.server.done();
    await R.x.pass(1500);
    assert.deepEqual(R.x.r.tools, ['set_view']);
    const tr = R.g.wire.filter((m) => m.toolResponse);
    assert.equal(tr.length, 1); assert.equal(tr[0].toolResponse.functionResponses[0].scheduling, 'SILENT');
    assert.equal(R.g.kinds().filter((k) => k === 'trigger').length, 0, 'no continuation: the screen change answered him');
    assert.equal(R.x.creates(), 1);
  } finally { R.done(); }
});

test('B213 + B14 in the scheduler: a filler opener is muted, and the redo is a fresh Gemini turn with the steer before it', async () => {
  const R = await gRoom();
  try {
    await turn(R, 't1', 'What price should we put on the solo plan?');
    await speaks(R, 'Okay, let me think through how to approach the pricing for the solo plan.');
    assert.equal(R.x.r.voiceEl.muted, true, 'muted before the ear gets it');
    R.g.server.done();
    await R.x.pass(1500);
    assert.equal(R.x.creates(), 2, 'asked again');
    const k = R.g.kinds().filter((x) => x !== 'audio');
    assert.deepEqual(k.slice(-2), ['note', 'trigger'], 'the steer goes in silently, then the plain turn that asks for the redo');
    assert.match(R.g.wire.filter((m) => m.clientContent).at(-2).clientContent.turns[0].parts[0].text, /^\[DIRECTOR\]/);
  } finally { R.done(); }
});

test('B213 in the scheduler: the opening line: a greeting whose agenda call the room marks quiet is asked for its words once; the same result later stays quiet', async () => {
  const R = await gRoom();
  R.x.r.api.tool = async (name) => { R.x.r.tools.push(name); return { output: { ok: true, open: true, no_reply: true } }; }; // the drawer was open already
  try {
    R.x.sched.request('voice', 'greet', { unsolicited: false });
    await R.x.pass(50);
    assert.equal(R.g.kinds().at(-1), 'trigger', 'the greeting is a plain turn');
    R.g.server.call('show_agenda', { open: true }, 'open_1'); // Gemini's opening: the call first, its words after the result
    R.g.server.done();
    await R.x.pass(1200);
    assert.equal(R.x.creates(), 2, 'its words are asked for');
    await speaks(R, 'Hi Nic, I am Conn, with Claude. Today: positioning, hiring, the launch date. Is that the plan?');
    R.g.server.done(); await R.x.pass(1200);
    await turn(R, 't1', 'Show me the agenda.');
    R.g.server.call('show_agenda', { open: true }, 'open_2'); R.g.server.done();
    await R.x.pass(1500);
    assert.equal(R.x.creates(), 3, 'the same quiet result outside a greeting is the whole answer (B157)');
  } finally { R.done(); }
});


test('review P1 in the scheduler (hybrid): after a turn the app leaves unanswered, the mic stops reaching Gemini', async () => {
  const R = await gRoom();
  try {
    await turn(R, 'q1', 'Claude, move on.');
    assert.equal(R.x.creates(), 0, 'not the host\'s (B143)');
    const n = said(R.g);
    await R.x.pass(10_000);
    assert.ok(said(R.g) - n <= 1, 'ten seconds of the room after it: not sent');
  } finally { R.done(); }
});

test('native turns in the scheduler: he speaks, Gemini answers by itself, the app\'s own request is that answer: one reply, no second turn asked', async () => {
  const R = await gRoom({ turns: 'gemini' });
  try {
    R.level.loud = true; await R.x.pass(1500);
    assert.equal(R.x.r.state.humanTalking, true, 'the detector gives the app his speech');
    R.x.words('How long should a first customer interview be?');
    R.level.loud = false; await R.x.pass(800);
    assert.equal(R.x.r.state.humanTalking, false);
    R.g.b.serverMessage({ serverContent: { inputTranscription: { text: 'How long should a first customer interview be?' } } });
    await speaks(R, 'About twenty minutes.');
    R.g.server.done(USAGE);
    await R.x.pass(2500);
    assert.equal(R.g.kinds().filter((k) => k === 'trigger').length, 0, 'never a second reply asked of Gemini');
    assert.equal(R.x.s.playing, false); assert.equal(R.x.s.responding, false);
    assert.ok(R.g.player.pushed.length >= 1);
    // another holds the floor: Gemini hears him (its transcript routes the turn) but its answer is never heard
    R.x.sched.agentFloor('director');
    const pushed = R.g.player.pushed.length;
    R.level.loud = true; await R.x.pass(1000); R.level.loud = false; await R.x.pass(800);
    R.g.b.serverMessage({ serverContent: { inputTranscription: { text: 'Claude, go on.' } } });
    await speaks(R, 'Sure, I can help with that.'); R.g.server.done(); await R.x.pass(1500);
    assert.equal(R.g.player.pushed.length, pushed, 'dropped');
  } finally { R.done(); }
});

test('review 2 P1 in the scheduler: hybrid with transcription off: a spoken request is still answered', async () => {
  const R = await gRoom({ transcribe: false });
  try {
    R.start('t1'); await R.x.pass(300); R.x.words('Can you open the chat?'); R.stop('t1');
    R.g.b.earsEvent({ type: 'conversation.item.input_audio_transcription.completed', item_id: 't1', transcript: 'Can you open the chat?' });
    await R.x.pass(3000);
    assert.equal(R.x.creates(), 1, 'answered (an empty final made it a drop)');
  } finally { R.done(); }
});
