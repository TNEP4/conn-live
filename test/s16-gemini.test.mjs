// S16 (17 Dec, Test 4: Gemini Conn): B215 (native turns: false speech starts dropped the opening and three replies),
// B216 (hybrid: the ears closed short asks slowly), B217 (words owed judged before Gemini's final transcript), B218
// (set_view close for two surfaces), B220 (a mixed-address turn lost the host's part), B221 (loudness against OpenAI).
// The words, levels and timings are the call's own (sessions/2026-12-17-test-4, events.jsonl). The bridge and the room
// server run first on real timers; the scheduler fixture (it mocks the clock for the rest of the file) is loaded last.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-s16-')));
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1',
  CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
const G = await import('../app/src/lib/voice/gemini.ts');
const L = await import('../app/src/lib/voice/logic.ts');
const GL = await import('../server/gemini-live.mjs');
const RT = await import('../server/realtime.mjs');
const V = await import('../server/view.mjs');

/** 40 ms of 16 kHz PCM16 noise at a level (dBFS), as base64 */
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
function chunk(db, n = 640) {
  const a = 32768 * 10 ** (db / 20) * Math.sqrt(3); // uniform noise: rms = a / sqrt(3)
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(a * rnd()))), i * 2);
  return b.toString('base64');
}
/** Test 4 on AirPods behind Chrome's noise suppression, as a level trace (dBFS per 40 ms chunk): the suppressor's
 *  near-silence, a breath, the suppressor letting go of the room for a moment, his question, then quiet again */
function airpodsTrace() {
  const t = [];
  const add = (ms, db, jitter = 2) => { for (let i = 0; i < ms / 40; i++) t.push(db + jitter * rnd()); };
  add(2000, -88); // the opening: nothing but the suppressor's floor
  add(200, -66, 1); // a breath into the mic
  add(800, -88);
  add(400, -60, 2); // the suppressor lets the room through for a moment
  add(1100, -88);
  add(120, -58, 1); // a click (a cable, a tap on the AirPod)
  add(1200, -88);
  for (let i = 0; i < 6; i++) { add(240, -27, 3); add(80, -45, 3); } // "Hey Conn, you there?": words and their gaps
  add(1500, -88);
  return t;
}
/** The detector before B215 (B213 as merged): a floor that follows the room's minimum, thresholds relative to it only */
function oldVad() {
  let floor = -60; let speaking = false; let above = 0; let below = 0;
  return (db, ms = 40) => {
    if (!speaking) floor = db < floor ? db : floor + Math.min(db - floor, 0.5) * 0.05;
    floor = Math.max(-90, Math.min(floor, -25));
    if (!speaking) { above = db > floor + 12 ? above + ms : 0; if (above >= 120) { speaking = true; below = 0; return 'start'; } }
    else { below = db < floor + 8 ? below + ms : 0; if (below >= 600) { speaking = false; above = 0; return 'stop'; } }
    return null;
  };
}
const SPEECH_AT = 2000 + 200 + 800 + 400 + 1100 + 120 + 1200; // ms: where his question starts in the trace

// ---------- B215: the native detector ----------

test('B215 (replay): on the AirPods trace the old detector starts on a breath, the suppressor and a click; the new one only on his words', () => {
  const trace = airpodsTrace();
  const old = oldVad();
  const oldStarts = trace.map((db, i) => (old(db) === 'start' ? i * 40 : null)).filter((x) => x !== null);
  assert.ok(oldStarts.filter((t) => t < SPEECH_AT).length >= 3, `old: false starts before he spoke (${oldStarts.join(', ')} ms)`);
  const vad = new G.EnergyVad();
  const ev = trace.map((db, i) => ({ v: vad.push(db), t: i * 40, last: { ...vad.last } })).filter((x) => x.v);
  assert.deepEqual(ev.map((x) => x.v), ['start', 'stop'], 'one turn: his');
  assert.ok(ev[0].t >= SPEECH_AT && ev[0].t <= SPEECH_AT + 200, `his start, within 200 ms (${ev[0].t})`);
  assert.ok(ev[1].t > SPEECH_AT + 1920 && ev[1].t < SPEECH_AT + 1920 + 800, `his end, 600 ms after his last word (${ev[1].t})`);
  assert.equal(ev[0].last.threshold, G.VAD.minDb, 'the start needed his voice over -50 dBFS: the floor alone said -76');
  assert.ok(ev[0].last.floor >= G.VAD.floorMin, 'the floor never sank to the suppressor\'s -88');
});

test('B215: the host\'s own line in the signal path needs 6 dB more; a voice over it still starts; a loud room is learned within a second', () => {
  const vad = new G.EnergyVad();
  for (let i = 0; i < 50; i++) vad.push(-85 + rnd());
  for (let i = 0; i < 50; i++) assert.equal(vad.push(-47 + rnd(), 40, true), null, 'its line at -47 dBFS while it plays: not his turn');
  for (let i = 0; i < 25; i++) vad.push(-85);
  let started = false;
  for (let i = 0; i < 5; i++) started ||= vad.push(-25, 40, true) === 'start';
  assert.ok(started, 'his voice over the line: a start (the duck, the barge-in)');
  // a fan at -40 dBFS from the first chunk: at most one start, and it ends once the floor has learned the fan
  const fan = new G.EnergyVad();
  const out = [];
  for (let i = 0; i < 150; i++) { const v = fan.push(-40 + rnd()); if (v) out.push(v); }
  assert.ok(out.filter((v) => v === 'start').length <= 1 && out.at(-1) !== 'start', `the fan: ${out.join(', ')}`);
});

/** a native bridge on a mocked socket, clock in the test's hands */
function nativeRig(now) {
  const wire = []; const out = [];
  const player = { playing: null, push(resp) { if (this.playing !== resp) { this.playing = resp; b.audio('started', resp); } }, end(resp) { if (this.playing === resp) { this.playing = null; b.audio('stopped', resp); } }, clear() { const w = this.playing; this.playing = null; if (w) b.audio('cleared', w); } };
  const b = new G.GeminiBridge({ send: (m, cb) => { wire.push(m); cb?.(); } }, { send: () => {} }, player, (e) => out.push(e), { instructions: '# Who you are\n\nConn.', turns: 'gemini', now: () => now.t, prefix: 'gq' });
  b.clientEvent({ type: 'conn.gate', open: true });
  const mic = (db, n = 1) => { for (let i = 0; i < n; i++) { b.micChunk(chunk(db), now.t); now.t += 40; } };
  return { b, wire, out, player, mic, starts: () => out.filter((e) => e.type === 'input_audio_buffer.speech_started') };
}
const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((res) => setImmediate(res)); };

test('B215 (replay, the bridge): the opening is not dropped: no speech start before he speaks, and each start carries what the detector judged on', async () => {
  const now = { t: 1_000_000 };
  const x = nativeRig(now);
  for (const db of airpodsTrace().slice(0, SPEECH_AT / 40)) { x.b.micChunk(chunk(db), now.t); now.t += 40; }
  x.b.clientEvent({ type: 'response.create' }); // the greeting, as index.ts asks for it once the floor is the host's
  await flush();
  assert.equal(x.starts().length, 0, 'nothing cut the greeting');
  x.mic(-27, 8);
  const s = x.starts();
  assert.equal(s.length, 1);
  assert.deepEqual(Object.keys(s[0].vad).sort(), ['db', 'floor', 'playing', 'threshold'], 'B215: logged with the start');
  assert.ok(s[0].vad.db > s[0].vad.threshold && s[0].vad.threshold >= G.VAD.minDb);
  x.b.close();
});

test('B215 (12:13:39): a turn the app took that the detector never started is a new turn: the reply asked for is made, not an empty one', async () => {
  const now = { t: 1_000_000 };
  const x = nativeRig(now);
  x.mic(-85, 30);
  x.mic(-25, 10); x.mic(-85, 20); // "Hey, Con, tell me about you then."
  x.b.serverMessage({ serverContent: { inputTranscription: { text: 'Hey, Con, tell me about you then.' } } });
  x.b.serverMessage({ serverContent: { outputTranscription: { text: "I'm Conn." }, modelTurn: { parts: [{ inlineData: { data: 'AAAA' } }] } } });
  x.b.clientEvent({ type: 'response.create' }); // released: Gemini's own answer
  x.b.serverMessage({ serverContent: { turnComplete: true } });
  await flush();
  const made = () => x.out.filter((e) => e.type === 'response.created').length;
  assert.equal(made(), 1);
  // he asks for light mode; the captions heard it (app_ turn), this detector did not
  x.b.clientEvent({ type: 'conn.turn', item_id: 'app_318974', verdict: 'reply' });
  x.b.clientEvent({ type: 'response.create' });
  await new Promise((r) => setTimeout(r, G.BIND_MS + 50));
  await flush();
  const last = x.out.filter((e) => e.type === 'response.done').at(-1)?.response;
  assert.ok(!(last && last.status === 'completed' && !last.output.length && made() === 2 && x.wire.filter((m) => m.clientContent?.turnComplete).length === 0), 'not closed as an empty reply');
  assert.equal(x.wire.filter((m) => m.clientContent?.turnComplete).length, 1, 'asked of Gemini as a plain turn');
  // Gemini's own words for a turn its detector missed reset it too
  const y = nativeRig({ t: 1_000_000 });
  y.b.serverMessage({ serverContent: { inputTranscription: { text: 'First.' } } });
  y.b.serverMessage({ serverContent: { outputTranscription: { text: 'One.' } } });
  y.b.clientEvent({ type: 'response.create' }); y.b.serverMessage({ serverContent: { turnComplete: true } });
  y.b.serverMessage({ serverContent: { turnComplete: true } }); // its words are on the record
  y.b.serverMessage({ serverContent: { inputTranscription: { text: 'Can you please turn the room in light mode?' } } });
  y.b.clientEvent({ type: 'response.create' });
  await new Promise((r) => setTimeout(r, G.BIND_MS + 50));
  assert.ok(y.wire.some((m) => m.clientContent?.turnComplete), 'his new words were answered');
  x.b.close(); y.b.close();
});

test('B215 (12:12:59): a start the app dropped before any word is over: words that come later are their own turn, not filed under the noise', () => {
  const now = { t: 1_000_000 };
  const x = nativeRig(now);
  x.mic(-85, 30); x.mic(-30, 5); // a sound
  const noise = x.starts()[0].item_id;
  x.b.clientEvent({ type: 'conn.turn', item_id: noise, verdict: 'drop', why: 'no words' }); // "no words"
  x.b.serverMessage({ serverContent: { inputTranscription: { text: 'I just heard you for the very first time.' } } });
  const d = x.out.find((e) => e.type === 'conversation.item.input_audio_transcription.delta');
  assert.notEqual(d.item_id, noise);
  x.b.close();
});

test('B215: hybrid is the default for a Gemini room; native only when asked, or with no OpenAI key; the app agrees', () => {
  assert.equal(GL.geminiTurns({}), 'hybrid');
  assert.equal(GL.geminiTurns({ turns: 'gemini' }), 'gemini');
  assert.equal(GL.geminiTurns({ turns: 'hybrid' }, { openai: false }), 'hybrid', 'asked for: the mint says what is missing');
  assert.equal(GL.geminiTurns({}, { openai: false }), 'gemini', 'no OpenAI key: the one mode it can run');
  const b = new G.GeminiBridge({ send() {} }, { send() {} }, { push() {}, end() {}, clear() {} }, () => {}, {});
  assert.equal(b.sessionEvent().session.audio.input.turn_detection.type, 'semantic_vad', 'a bridge told nothing runs hybrid');
  const sample = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/samples/gemini-host.config.json'), 'utf8'));
  assert.equal(GL.geminiTurns(sample.participants.find((p) => p.id === 'voice')), 'hybrid', 'the sample room');
});

// ---------- B216: the ears' end of turn ----------

test('B216: a Gemini room\'s ears end a turn on 600 ms of silence (the app\'s turn keeper judges the words); an OpenAI host keeps semantic_vad', async () => {
  assert.deepEqual(GL.GEMINI_EARS_VAD, { type: 'server_vad', silence_duration_ms: 600, prefix_padding_ms: 300 });
  const ears = GL.geminiEars(RT.thinTurnSession({ transcription: { model: 'gpt-transcribe' } }, { eagerness: 'low' }, ['Conn'], 'near_field'));
  assert.deepEqual(ears.audio.input.turn_detection, GL.GEMINI_EARS_VAD);
  assert.equal(ears.audio.input.transcription.model, 'gpt-transcribe');
  assert.deepEqual(ears.audio.input.noise_reduction, { type: 'near_field' }, 'the rest of the session as the thin host\'s');
  assert.equal(RT.thinTurnSession({ transcription: {} }, { eagerness: 'low' }).audio.input.turn_detection.type, 'semantic_vad', 'the thin host unchanged');
  // Settings > Turn taking still reaches the ears (semantic_vad at the eagerness chosen)
  const sent = [];
  const b = new G.GeminiBridge({ send() {} }, { send: (e) => sent.push(e) }, { push() {}, end() {}, clear() {} }, () => {}, { turns: 'hybrid', eagerness: 'low' });
  b.clientEvent({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: { type: 'semantic_vad', eagerness: 'high' } } } } });
  assert.deepEqual(sent.at(-1).session.audio.input.turn_detection, { type: 'semantic_vad', eagerness: 'high' });
});

// ---------- B218: set_view close ----------

let S = null;
const SDIR = path.join(TMP, 'room');
before(async () => {
  fs.mkdirSync(path.join(SDIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(SDIR, 'artifacts', 'notes.md'), '# Notes\n\nA board stand-in.\n');
  fs.writeFileSync(path.join(SDIR, 'artifacts', 'plan.md'), '# Plan\n\nSecond doc.\n');
  fs.writeFileSync(path.join(SDIR, 'config.json'), fs.readFileSync(path.join(ROOT, 'docs/samples/gemini-host.config.json')));
  const { startServer } = await import('../server/index.mjs');
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: SDIR, port: 4990 + Math.floor(Math.random() * 9), quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
});
after(async () => { try { await S?.close(); } catch { /* closed */ } fs.rmSync(TMP, { recursive: true, force: true }); });

test('B218: close "all" closes the panel and the stage; a list or "panel, stage" too; anything else names the choices', async () => {
  const v = S.ctx.view;
  const open = async () => { await v.change({ focus: 'notes.md' }, 'human', { human: true }); await v.change({ panel: 'settings' }, 'human', { human: true }); };
  await open();
  assert.equal(v.get().layout.panel !== 'hidden' && v.get().layout.stage !== 'hidden', true);
  await v.change({ close: 'all' }, 'human', { human: true });
  assert.deepEqual([v.get().layout.panel, v.get().layout.stage], ['hidden', 'hidden']);
  for (const close of [['panel', 'stage'], 'panel, stage', 'panel and stage']) {
    await open();
    await v.change({ close }, 'human', { human: true });
    assert.deepEqual([v.get().layout.panel, v.get().layout.stage], ['hidden', 'hidden'], JSON.stringify(close));
  }
  assert.deepEqual(V.closeList('all'), ['panel', 'stage', 'beside']);
  assert.throws(() => V.closeList('everything'), /close must be one of panel, stage, beside, all/);
});

test('B218 (12:15:13): Gemini\'s "close both" (close "beside" with panel "settings", settings and the board open, no split) closes both; the same words from anyone else keep their meaning', async () => {
  const v = S.ctx.view;
  const { voiceAction } = await import('../server/actions.mjs');
  const setView = (args) => v.change(voiceAction('set_view').spec.map(args), 'voice', { asked: true }); // as /api/tool maps a voice's call
  const asGemini = async () => {
    await v.change({ patch: { stage: null } }, 'human', { human: true }); // nothing focused
    await v.change({ beside: 'notes.md', panel: 'settings' }, 'human', { human: true }); // as Gemini opened them: beside with nothing focused
    assert.equal(v.get().stage.tab, 'notes.md'); assert.equal(v.get().stage.beside ?? null, null);
  };
  await asGemini();
  await setView({ close: 'beside', panel: 'settings', reason: 'closing settings and board' });
  assert.deepEqual([v.get().layout.panel, v.get().layout.stage], ['hidden', 'hidden'], 'both closed, not "no change"');
  // review: the same spec from the app or an agent means what it says: the split (none) and the settings tab
  await asGemini();
  await v.change({ close: 'beside', panel: 'settings' }, 'human', { human: true });
  assert.notEqual(v.get().layout.panel, 'hidden'); assert.notEqual(v.get().layout.stage, 'hidden');
  // a real split: a voice's close beside, twice, closes the split only; close stage with chat opens chat
  await v.change({ focus: 'notes.md', beside: 'plan.md' }, 'human', { human: true });
  await setView({ close: 'beside', reason: 'x' }); await setView({ close: 'beside', reason: 'x' });
  assert.equal(v.get().stage.beside ?? null, null); assert.notEqual(v.get().layout.stage, 'hidden', 'the focused doc stays');
  await v.change({ panel: 'chat' }, 'human', { human: true });
  await setView({ close: 'stage', panel: 'chat', reason: 'x' });
  assert.equal(v.get().panel.tab, 'chat'); assert.notEqual(v.get().layout.panel, 'hidden', 'chat open, as asked'); assert.equal(v.get().layout.stage, 'hidden');
});

test('B218 review: several regions through the action API (a list or "panel, stage"), validated there; a misspelled argument is renamed and logged', async () => {
  const { doAction, voiceAction, repairArgs } = await import('../server/actions.mjs');
  const v = S.ctx.view;
  for (const close of [['panel', 'stage'], 'panel, stage', 'all']) {
    await v.change({ focus: 'notes.md' }, 'human', { human: true }); await v.change({ panel: 'settings' }, 'human', { human: true });
    await doAction(S.ctx, 'view.set', { close, expected_rev: v.get().rev }, { channel: 'app', by: 'human' });
    assert.deepEqual([v.get().layout.panel, v.get().layout.stage], ['hidden', 'hidden'], JSON.stringify(close));
  }
  await assert.rejects(doAction(S.ctx, 'view.set', { close: ['panel', 'everything'], expected_rev: v.get().rev }, { channel: 'app', by: 'human' }), /close must be one of|must be one of/);
  // S16 smoke: Gemini sent panic: "chat" for panel: renamed (one known key within two edits, missing from the call)
  const schema = voiceAction('set_view').spec.schema;
  assert.deepEqual(repairArgs(schema, { panic: 'chat', reason: 'x' }), { args: { reason: 'x', panel: 'chat' }, renamed: [['panic', 'panel']] });
  assert.deepEqual(repairArgs(voiceAction('set_ui').spec.schema, { thme: 'dark' }).args, { theme: 'dark' });
  assert.deepEqual(repairArgs(schema, { panel: 'chat', panic: 'x' }).renamed, [], 'never over a key it already has: still refused');
  assert.deepEqual(repairArgs(schema, { tab: 'chat' }).renamed, [], 'short keys are never guessed');
  assert.deepEqual(repairArgs(schema, { colour: 'red' }).renamed, [], 'nothing near: refused as before');
});

test('B216 review: the mint tells the app what the ears run, and the bridge reports it until Settings changes it', async () => {
  const m = await RT.mintSession(S.ctx, { mic: 'far_field' });
  assert.deepEqual(m.gemini.ears_turn_detection, GL.GEMINI_EARS_VAD);
  const sent = [];
  const b = new G.GeminiBridge({ send() {} }, { send: (e) => sent.push(e) }, { push() {}, end() {}, clear() {} }, () => {}, { turns: 'hybrid', eagerness: 'low', earsTurnDetection: m.gemini.ears_turn_detection });
  assert.equal(b.sessionEvent().session.audio.input.turn_detection.type, 'server_vad');
  assert.equal(b.sessionEvent().session.audio.input.turn_detection.silence_duration_ms, 600);
  b.clientEvent({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: { type: 'semantic_vad', eagerness: 'medium', silence_duration_ms: 600 } } } } });
  assert.deepEqual(sent.at(-1).session.audio.input.turn_detection, { type: 'semantic_vad', eagerness: 'medium' }, 'no silence riding on semantic_vad');
  const td = b.sessionEvent().session.audio.input.turn_detection;
  assert.equal(td.type, 'semantic_vad'); assert.equal(td.silence_duration_ms, undefined);
  // the app counts the minted detector as applied (index.ts), so startup sends nothing; a later change does
  const L2 = L;
  const want = L2.turnTakingOf({ eagerness: 'low' });
  assert.equal(L2.turnTakingDue(want, { turnDetection: { type: 'server_vad' }, patienceMs: 800 }, want.key), false);
  assert.equal(L2.turnTakingDue(L2.turnTakingOf({ eagerness: 'high' }), { turnDetection: { type: 'server_vad' }, patienceMs: 800 }, want.key), true);
  const idx = fs.readFileSync(path.join(ROOT, 'app/src/lib/voice/index.ts'), 'utf8');
  assert.match(idx, /sess\.gemini\.turns !== "gemini"\) turnTakingApplied\.set\(s, turnTakingOf/);
});

test('B218: the voice tool says it, for both hosts: close takes "all", and "close both" is the example', async () => {
  const { voiceTools } = await import('../server/actions.mjs');
  const sv = voiceTools(S.ctx, 'voice').find((t) => t.name === 'set_view');
  assert.deepEqual(sv.parameters.properties.close.enum, ['panel', 'stage', 'beside', 'all']);
  assert.match(sv.parameters.properties.close.description, /"Close both".*close "all"/);
  assert.match(sv.parameters.properties.close.description, /never pass panel to close a tab/);
  const decl = GL.geminiTools([sv])[0].functionDeclarations[0];
  assert.deepEqual(decl.parametersJsonSchema.properties.close.enum, ['panel', 'stage', 'beside', 'all'], 'Gemini reads the same schema');
  await S.close(); S = null; // the scheduler fixture below mocks the clock
});

// ---------- B220: the host's part of a mixed-address turn ----------

const NIC_1259 = "I just heard you for the very first time. Claude, did you get that? I was just kind of like stuck between thinking and listening and nothing happened and the voice is not as loud as I think. Let me check if it's just me, but can you speak again, Connor, and tell me something about yourself?";

test('B220: the host\'s part is found ("Connor" is Conn misheard); none when the turn is all another agent\'s, or the host is asked to pass it on', () => {
  const host = ['Conn', 'Con', 'Khan', 'Kon'];
  assert.equal(L.hostPart(NIC_1259, host, ['Claude']), 'can you speak again, Connor, and tell me something about yourself?');
  assert.equal(L.hostPart('Claude, check the numbers. Conn, open the chat please.', host, ['Claude']), 'Conn, open the chat please.');
  assert.equal(L.hostPart('Claude, what do you think?', host, ['Claude']), null);
  assert.equal(L.hostPart('Conn, ask Claude to check the numbers.', host, ['Claude']), null, 'the host coordinates it: its own turn');
  assert.ok(L.hostVariants(['Conn']).includes('Connor') && L.hostVariants(['Con']).includes('Conor'));
  assert.match(L.carriedSteer('Nic', 'tell me something about yourself?'), /^\[DIRECTOR\] .*Nic also asked you: "tell me something about yourself\?".*Never read this out\.$/);
});

// ---------- B221: loudness ----------

test('B221: each reply plays at the gain that brings Gemini to the OpenAI voice\'s speech level, within -3 and +6 dB; a word or two teaches nothing', () => {
  const m = new G.LevelMatch();
  assert.equal(m.gainDb(), 0, 'before any reply: as it comes');
  for (let i = 0; i < 3; i++) m.add(chunk(-24, 960)); m.done();
  assert.equal(m.gainDb(), 0, 'three chunks: too little to judge');
  for (let i = 0; i < 40; i++) { m.add(chunk(-28, 960)); m.add(chunk(-80, 960)); } m.done(); // a quiet reply, its pauses left out
  assert.ok(Math.abs(m.gainDb() - (G.LOUDNESS.targetDb + 28)) < 0.6, `+${m.gainDb().toFixed(1)} dB`);
  const loud = new G.LevelMatch();
  for (let i = 0; i < 40; i++) loud.add(chunk(-10, 960)); loud.done();
  assert.equal(loud.gainDb(), G.LOUDNESS.minDb, 'a loud one is brought down, at most 3 dB');
  const whisper = new G.LevelMatch();
  for (let i = 0; i < 40; i++) whisper.add(chunk(-40, 960)); whisper.done();
  assert.equal(whisper.gainDb(), G.LOUDNESS.maxDb, 'never more than +6 dB');
  const same = new G.LevelMatch();
  for (let i = 0; i < 40; i++) same.add(chunk(-22.4, 960)); same.done();
  assert.ok(Math.abs(same.gainDb()) < 0.6, 'the measured average (-22.4 dBFS) is already a match');
});

// ---------- review round (Codex, 17 Dec) ----------

test('review P1: a screen change that was the whole answer never retires the activity open now (his next question keeps reaching Gemini)', () => {
  let t = 1_000_000;
  const wire = [];
  const b = new G.GeminiBridge({ send: (m) => wire.push(m) }, { send() {} }, { push() {}, end() {}, clear() {} }, () => {}, { turns: 'hybrid', now: () => t });
  b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'q2' });
  const audio = () => wire.filter((m) => m.realtimeInput?.audio).length;
  b.micChunk('AAAA'); t += 40;
  b.clientEvent({ type: 'conn.quiet', why: 'view', item_id: 'q1', said: 'set_ui' }); // the last turn's screen change, late
  for (let i = 0; i < 5; i++) { b.micChunk('AAAA'); t += 40; }
  assert.equal(audio(), 6, 'every chunk of the new question went on');
  b.clientEvent({ type: 'conn.quiet', why: 'others', item_id: 'q2' }); // a ruling on this turn still retires it
  b.micChunk('AAAA');
  assert.equal(audio(), 6);
  b.close();
});

test('review P1: native: a turn ruled for another agent keeps its ruling when Gemini\'s transcript comes late; its answer never plays', async () => {
  const now = { t: 1_000_000 };
  const x = nativeRig(now);
  x.mic(-85, 30); x.mic(-25, 6); x.mic(-85, 20);
  const item = x.starts()[0].item_id;
  x.b.clientEvent({ type: 'conn.quiet', item_id: item, why: 'others', said: 'Claude, open the chat.' }); // the captions named Claude first
  x.b.serverMessage({ serverContent: { inputTranscription: { text: 'Claude, open the chat.' } } });
  assert.equal(x.out.find((e) => e.type === 'conversation.item.input_audio_transcription.delta').item_id, item, 'the same turn');
  x.b.serverMessage({ toolCall: { functionCalls: [{ id: 'v1', name: 'set_view', args: { panel: 'chat' } }] } });
  x.b.serverMessage({ serverContent: { turnComplete: true } });
  x.b.clientEvent({ type: 'response.create' }); await flush();
  assert.ok(!x.out.some((e) => e.type === 'response.output_item.done' && e.item?.call_id === 'v1'), 'its call never ran');
  // a wordless drop still frees later words (B215)
  x.mic(-25, 6); x.mic(-85, 20);
  const noise = x.starts().at(-1).item_id;
  x.b.clientEvent({ type: 'conn.turn', item_id: noise, verdict: 'drop', why: 'no words' });
  x.b.serverMessage({ serverContent: { inputTranscription: { text: 'Later words.' } } });
  assert.notEqual(x.out.filter((e) => e.type.endsWith('transcription.delta')).at(-1).item_id, noise);
  x.b.close();
});

test('review P2: native: a quiet voice only Gemini heard gets its own turn bounds (the keeper judges it); words that trail an answer do not', async () => {
  const now = { t: 1_000_000 };
  const x = nativeRig(now);
  x.mic(-72, 50); // a -72 dBFS room
  x.mic(-52, 20); // his quiet voice: under the -50 dBFS start
  assert.equal(x.starts().length, 0);
  x.b.serverMessage({ serverContent: { inputTranscription: { text: 'Can you hear me?' } } });
  const s = x.out.filter((e) => e.type === 'input_audio_buffer.speech_started');
  const e = x.out.filter((ev) => ev.type === 'input_audio_buffer.speech_stopped');
  assert.equal(s.length, 1); assert.equal(e.length, 1); assert.equal(s[0].by, 'gemini');
  assert.equal(x.out.find((ev) => ev.type.endsWith('transcription.delta')).item_id, s[0].item_id);
  // Gemini answers it, and its words for that turn trail in just after: no second turn
  x.b.serverMessage({ serverContent: { outputTranscription: { text: 'Yes.' } } });
  x.b.serverMessage({ serverContent: { inputTranscription: { text: ' Hello?' } } });
  assert.equal(x.out.filter((ev) => ev.type === 'input_audio_buffer.speech_started').length, 1);
  x.b.close();
});

test('review P2: the host\'s part needs its own clause to ask; "not you, Conn" and the other agent\'s sentences are never the host\'s', () => {
  const host = ['Conn', 'Con'];
  assert.equal(L.hostPart('Not you, Conn. Claude, can you open chat?', host, ['Claude']), null);
  assert.equal(L.hostPart('Conn, not you. Claude, open the chat.', host, ['Claude']), null);
  assert.equal(L.hostPart('Claude, check the numbers. Conn, open the chat please. Claude, then report back.', host, ['Claude']), 'Conn, open the chat please.');
  assert.equal(L.hostPart('Claude, did you get that? Conn is great, by the way.', host, ['Claude']), null, 'a mention that asks nothing');
});

test('review P2: close "all" counts as two of his changes, so "close the chat and hide the board" owes nothing more', () => {
  assert.equal(L.callEffects('set_view', '{"close":"all","reason":"x"}'), 2);
  assert.equal(L.callEffects('set_view', '{"close":["panel","stage"]}'), 2);
  assert.equal(L.callEffects('set_view', '{"close":"beside"}'), 1);
  assert.equal(L.askLeft('Close the chat and hide the board.', L.callEffects('set_view', '{"close":"all"}'), false), null);
  assert.equal(L.askLeft('Close the chat and hide the board.', L.callEffects('set_view', '{"close":"panel"}'), false).acts, 1);
});

test('review P2: doctor resolves a Gemini room\'s turns as the mint does (no OpenAI key, no turns: native, so the key is optional)', () => {
  const bin = fs.readFileSync(path.join(ROOT, 'bin/conn-live.mjs'), 'utf8');
  assert.match(bin, /G\.geminiTurns\(host\(cfg0\), \{ openai: !!openaiKey\(\) \}\) === 'gemini'/);
  assert.match(fs.readFileSync(path.join(ROOT, 'server/realtime.mjs'), 'utf8'), /geminiTurns\(v, \{ openai: !!openaiKey\(\)/);
});

test('review P3: loudness: a reply too short to judge, or cut, teaches nothing and adds nothing to the next', () => {
  const m = new G.LevelMatch();
  for (let r = 0; r < 2; r++) { for (let i = 0; i < 3; i++) m.add(chunk(-35, 960)); m.done(); }
  assert.equal(m.level, null, 'two 3-chunk replies: still nothing learned');
  for (let i = 0; i < 40; i++) m.add(chunk(-40, 960));
  m.reset(); // the reply was cut (PcmPlayer.clear)
  for (let i = 0; i < 40; i++) m.add(chunk(-22, 960)); m.done();
  assert.ok(Math.abs(m.level - -22) < 0.6, `only the whole reply counts (${m.level?.toFixed(1)})`);
});

test('review P3: conn.carried reaches the feed', () => {
  const events = [];
  const ctx = { bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }) }, config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' }] },
    humanId: 'human', names: { human: 'Nic', voice: 'Conn' }, nameOf: (id) => ({ voice: 'Conn', human: 'Nic' })[id] || id };
  RT.createRealtimeLogger(ctx).onEvent({ type: 'conn.carried', event_id: 'carried_t1', item_id: 't1', said: 'tell me something about yourself?' }, 'voice');
  const e = events.find((x) => x.data?.carried);
  assert.match(e.text, /floor is back: Conn answers its part of Nic's turn \("tell me something about yourself\?"\) \(B220\)/);
  assert.equal(e.data.item_id, 't1');
});

// ---------- the scheduler (mocked clock from here) ----------

let callN = 0;
const call = (name, args) => ({ type: 'function_call', name, call_id: `s16_${++callN}`, arguments: JSON.stringify(args) });
async function geminiRoom() {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  const x = room();
  x.s.gemini = true;
  x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { ok: true } }; };
  x.r.state.config.participants.find((p) => p.id === 'voice').aliases = ['Con', 'Khan', 'Kon'];
  return x;
}
async function replyWith(x, id, calls) {
  x.ev('response.created', { response: { id } });
  x.ev('response.done', { response: { id, status: 'completed', output: calls } });
  await x.pass(100);
}
const rests = (x) => x.reports.filter((e) => e.type === 'conn.rest');

test('B217 (12:14:58): on Gemini the screen change lands before the final transcript: "words owed" waits for it, and the full ask owes nothing', async () => {
  const x = await geminiRoom();
  x.start('t1'); await x.pass(300); x.words('Hey guys, can you please?'); x.stop('t1'); await x.pass(400); // the captions' half sentence
  assert.equal(x.creates(), 1, 'a clear ask: answered');
  const before = x.creates();
  await replyWith(x, 'r1', [call('set_ui', { theme: 'dark' })]); // Gemini acted on his audio
  await x.pass(600);
  assert.equal(rests(x).length, 0, 'not judged on the half sentence');
  x.sched.hearFinal('t1', 'Hey guys, can you please turn the room in dark mode?'); // 0.7 s after the call
  await x.pass(800);
  assert.equal(rests(x).length, 0, 'the whole ask was the screen change');
  assert.equal(x.creates(), before, 'Conn says nothing after it (B143)');
  assert.ok(x.reports.some((e) => e.type === 'conn.quiet' && e.why === 'view'));
});

test('B217: the cause, on an OpenAI host the same half sentence owes words (B172 judged on what it had); and a final that never comes is waited for 1.5 s at most', async () => {
  const x = await geminiRoom();
  x.s.gemini = false;
  x.start('t1'); await x.pass(300); x.words('Hey guys, can you please?'); x.stop('t1'); await x.pass(400);
  await replyWith(x, 'r1', [call('set_ui', { theme: 'dark' })]);
  await x.pass(300);
  assert.equal(rests(x).length, 1); assert.equal(rests(x)[0].talk, true, 'the misfire of Test 4');
  const y = await geminiRoom();
  y.start('t1'); await y.pass(300); y.words('Open the settings and then tell me what is next?'); y.stop('t1'); await y.pass(400);
  await replyWith(y, 'r1', [call('set_view', { panel: 'settings', reason: 'x' })]);
  await y.pass(1000);
  assert.equal(rests(y).length, 0, 'still waiting for the final');
  await y.pass(800);
  assert.equal(rests(y).length, 1, 'no final in 1.5 s: judged on the words it has (a real second part is still asked for)');
  assert.equal(rests(y)[0].talk, true);
});

test('B220 (12:12:59): the turn goes to Claude first; once the floor is back, Conn is asked for its part, once', async () => {
  const x = await geminiRoom();
  x.start('t1'); await x.pass(300); x.words(NIC_1259); x.stop('t1'); await x.pass(900);
  assert.equal(x.creates(), 0, 'Claude was named: the host says nothing yet (B143)');
  assert.ok(x.reports.some((e) => e.type === 'conn.quiet' && e.why === 'others'));
  x.sched.agentFloor('director'); await x.pass(200);
  x.sched.floorBack({ quiet: true }); await x.pass(2000);
  assert.equal(x.creates(), 1, 'its part is asked for');
  const note = x.sent.filter((e) => e.type === 'inject').map((e) => e.text).find((t) => /also asked you/.test(t || ''));
  assert.match(note, /can you speak again, Connor, and tell me something about yourself\?/);
  assert.ok(x.reports.some((e) => e.type === 'conn.carried' && e.item_id === 't1'));
  x.sched.agentFloor('director'); await x.pass(200); x.sched.floorBack({ quiet: true }); await x.pass(2000);
  assert.equal(x.creates(), 1, 'once');
  // he spoke again before the floor came back: his new turn decides, nothing is carried
  const y = await geminiRoom();
  y.start('t1'); await y.pass(300); y.words(NIC_1259); y.stop('t1'); await y.pass(900);
  y.sched.agentFloor('director'); await y.pass(200);
  y.start('t2'); await y.pass(300); y.words('Claude, never mind.'); y.stop('t2'); await y.pass(900);
  y.sched.floorBack({ quiet: true }); await y.pass(2000);
  assert.equal(y.creates(), 0);
  assert.ok(!y.reports.some((e) => e.type === 'conn.carried'));
});

test('review P1: a screen reply whose final transcript is awaited says nothing once he has begun his next turn', async () => {
  const x = await geminiRoom();
  x.start('t1'); await x.pass(300); x.words('Hey guys, can you please?'); x.stop('t1'); await x.pass(400);
  await replyWith(x, 'r1', [call('set_ui', { theme: 'dark' })]);
  await x.pass(200);
  x.start('t2'); // his next question, while the screen reply waits for t1's final words
  await x.pass(2000);
  assert.ok(!x.reports.some((e) => e.type === 'conn.quiet' && e.why === 'view'), 'no late ruling that could retire his new turn');
  assert.equal(rests(x).length, 0);
});

test('review P1: Stop, a spoken stop, a typed turn or a newer question cancels the host\'s carried part, kept or already queued', async () => {
  const carriedNotes = (x) => x.sent.filter((e) => e.type === 'inject' && /also asked you/.test(e.text || '')).length;
  const mixed = async () => { const x = await geminiRoom(); x.start('t1'); await x.pass(300); x.words(NIC_1259); x.stop('t1'); await x.pass(900); x.sched.agentFloor('director'); await x.pass(200); return x; };
  let x = await mixed();
  x.sched.interrupt('stop'); // the Stop button
  x.sched.floorBack({ quiet: true }); await x.pass(2000);
  assert.equal(x.creates(), 0, 'Stop'); assert.equal(carriedNotes(x), 0);
  x = await mixed();
  x.sched.humanTurn(); // a typed line
  x.sched.floorBack({ quiet: true }); await x.pass(2000);
  assert.equal(carriedNotes(x), 0, 'a typed turn');
  x = await mixed();
  x.sched.awaitFacts(); // the floor changed hands: the host waits for the room's facts
  x.sched.floorBack({ quiet: true });
  x.start('t2'); await x.pass(300); x.words('What time is it in Paris?'); x.stop('t2'); await x.pass(2500);
  assert.equal(carriedNotes(x), 0, 'a newer question drops the queued carry');
  assert.ok(x.creates() >= 1, 'the new question is answered');
});

test('review P2: the carry follows the final words: added when only they ask the host, dropped when they no longer do', async () => {
  let x = await geminiRoom();
  x.start('t1'); await x.pass(300); x.words('Claude, did you get that?'); x.stop('t1'); await x.pass(900);
  x.sched.hearFinal('t1', NIC_1259);
  x.sched.agentFloor('director'); await x.pass(200); x.sched.floorBack({ quiet: true }); await x.pass(2000);
  assert.equal(x.creates(), 1, 'the final words asked the host too');
  x = await geminiRoom();
  x.start('t1'); await x.pass(300); x.words(NIC_1259); x.stop('t1'); await x.pass(900);
  x.sched.hearFinal('t1', 'Claude, did you get that?');
  x.sched.agentFloor('director'); await x.pass(200); x.sched.floorBack({ quiet: true }); await x.pass(2000);
  assert.equal(x.creates(), 0, 'the final words did not');
});

test('review P2: a host part already answered is never carried by a late routing verdict', async () => {
  const x = await geminiRoom();
  x.start('t1'); await x.pass(300); x.words('Claude, did you get that? Conn, tell me about yourself.'); x.stop('t1'); await x.pass(900);
  assert.equal(x.creates(), 1, 'Conn was named: it answers');
  const id = x.reply('I am Conn.');
  x.ev('output_audio_buffer.started');
  x.ev('response.done', { response: { id, status: 'completed', output: [] } }); x.ev('output_audio_buffer.stopped'); await x.pass(200);
  x.sched.notYours('Nic was talking to Claude', 't1'); // the server's routing, late
  x.sched.agentFloor('director'); await x.pass(200); x.sched.floorBack({ quiet: true }); await x.pass(2000);
  assert.equal(x.creates(), 1, 'one answer to it');
});

test('review P2: the carried part is the ask being answered: a screen change in it is not the whole answer while words are owed', async () => {
  const x = await geminiRoom();
  x.start('t1'); await x.pass(300); x.words('Claude, did you get that? Connor, open settings and explain how to change the voice.'); x.stop('t1'); await x.pass(900);
  x.sched.agentFloor('director'); await x.pass(200); x.sched.floorBack({ quiet: true }); await x.pass(1500);
  assert.equal(x.creates(), 1);
  await replyWith(x, 'rc', [call('set_view', { panel: 'settings', reason: 'x' })]);
  await x.pass(800);
  assert.equal(rests(x).length, 1, 'the explanation is asked for');
  assert.equal(rests(x)[0].talk, true);
});
