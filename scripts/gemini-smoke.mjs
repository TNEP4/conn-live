#!/usr/bin/env node
// B213 live smoke test: a Gemini Live 1 host, server-side, against the real API. It runs the room's own code end to end
// except the browser: a scratch room with the sample config (docs/samples/gemini-host.config.json), the real mint
// (server/realtime.mjs mintSession: the real instructions, the room's real tool schemas, the token that locks them),
// the real translator (app/src/lib/voice/gemini.ts) and the real Gemini socket, with recorded speech.
//   node scripts/gemini-smoke.mjs <dir with q, three, noteq as -16k.wav and -24k.wav> [--turns gemini|hybrid|both] [--out file]
// Each mode is checked for: (0) the opening line, (1) one spoken answer, (2) the three-action ask (three calls, valid,
// nothing said after the screen changed), (3) a full-state [ROOM NOW] note: silent, then used by the next answer. And
// timed: from the end of his recorded speech to the first audio of the answer.
// - native ("gemini"): the mic streams to Gemini's own turn detection; the app's request is bound to Gemini's answer.
// - hybrid: the ears are a real OpenAI transcription session on the same audio (semantic_vad, low eagerness, as minted);
//   the app asks for the reply 250 ms after they hear the end (the turn keeper's quickest case, a clear ask).
// Keys come from env or the keychain (never printed); about $0.05 a mode, with a hard stop at $0.30.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUDIO = process.argv[2];
const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const OUT = arg('--out', null);
// B216: --no-keeper times the ears alone (the app's turn keeper not emulated); --ears low|medium|high overrides the
// ears' eagerness the mint chose (a before/after on the same audio)
const NO_KEEPER = process.argv.includes('--no-keeper');
const EARS = arg('--ears', null);
const MODES = { both: ['gemini', 'hybrid'], gemini: ['gemini'], hybrid: ['hybrid'] }[arg('--turns', 'both')];
if (!AUDIO || !MODES) { console.error('usage: node scripts/gemini-smoke.mjs <audio dir> [--turns gemini|hybrid|both] [--out file]'); process.exit(2); }
const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-gemini-smoke-')));
process.env.CONN_LIVE_HOME = path.join(TMP, 'home');
const DIR = path.join(TMP, 'room'); fs.mkdirSync(DIR, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'docs/samples/gemini-host.config.json'), path.join(DIR, 'config.json'));
fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Positioning statement\n2. Hiring plan for Q1\n3. Launch date\n');

const { startServer } = await import('../server/index.mjs');
const { mintSession, costOf } = await import('../server/realtime.mjs');
const { doAction, voiceTools } = await import('../server/actions.mjs');
const { GeminiBridge } = await import(pathToFileURL(path.join(ROOT, 'app/src/lib/voice/gemini.ts')).href);

const LIMIT = 0.3;
const VIEW_TOOLS = new Set(['set_view', 'set_ui']); // scheduler.ts quietTool: a screen change that applied is the whole answer
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const t0 = now(); const ts = () => Math.round(now() - t0);
const wav = (key, rate) => { const b = fs.readFileSync(path.join(AUDIO, `${key}-${rate}.wav`)); const i = b.indexOf(Buffer.from('data')); return b.subarray(i + 8, i + 8 + b.readUInt32LE(i + 4)); };
/** the room between his words: a quiet mic, never digital zero (a muted mic sends zeros, and nothing reaches Gemini) */
const room16 = (() => { const b = Buffer.alloc(1280); for (let i = 0; i < 640; i++) b.writeInt16LE(Math.round((Math.random() - 0.5) * 40), i * 2); return b; })();
const room24 = Buffer.alloc(1920);
const log = [];
const note = (k, o = {}) => { const e = { t: ts(), k, ...o }; log.push(e); if (process.env.VERBOSE) console.log(JSON.stringify(e).slice(0, 240)); };
let usd = 0;

let S = null;
for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4870 + Math.floor(Math.random() * 20), quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
const ctx = S.ctx;
const voice = ctx.config.participants.find((p) => p.id === 'voice');

async function run(turns) {
  voice.turns = turns;
  let ws = null; let ears = null;
  const sockets = [];
  try {
    const minted = await mintSession(ctx, { mic: 'near_field' });
    if (minted.provider !== 'gemini' || minted.gemini.turns !== turns) throw new Error(`did not mint a ${turns} Gemini host`);
    const tools = voiceTools(ctx, 'voice');
    note('minted', { turns, model: minted.model, tools: tools.length, ears: !!minted.client_secret });

    const events = [];
    const player = { playing: null, until: 0,
      push(resp, b64) { const ms = (Buffer.from(b64, 'base64').length / 2 / 24000) * 1000; this.until = Math.max(this.until, now()) + ms; if (this.playing !== resp) { this.playing = resp; bridge.audio('started', resp); } },
      end(resp) { setTimeout(() => { if (this.playing === resp) { this.playing = null; bridge.audio('stopped', resp); } }, Math.max(0, this.until - now())); },
      clear() { const was = this.playing; this.playing = null; this.until = 0; if (was) bridge.audio('cleared', was); } };
    const wire = { send: (m) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); } };
    const earsWire = { send: (ev) => { if (ears?.readyState === WebSocket.OPEN) ears.send(JSON.stringify(ev)); } };
    const bridge = new GeminiBridge(wire, earsWire, player, (ev) => onEvent(ev), { instructions: minted.gemini.instructions, eagerness: minted.gemini.eagerness, turns, transcribe: minted.gemini.transcribe, model: minted.model });
    let toolSeq = 0; let greeting = false; let contAt = -1e9; // when the app asked a tool's continuation
    let asked = null; // hybrid: when the ears heard the end, the app asks 250 ms later
    let inFlight = null;
    function onEvent(ev) {
      events.push(ev = { t: ts(), ...ev });
      if (ev.type === 'response.created') { inFlight = ev.response.id; if (ts() - contAt < 100) ev.cont = true; }
      if (ev.type === 'response.done' && inFlight === ev.response.id) inFlight = null;
      // as the scheduler: his speech while a reply is being made and nobody hears it yet cancels it (interrupt "speech")
      if (ev.type === 'input_audio_buffer.speech_started' && inFlight && !player.playing) bridge.clientEvent({ type: 'response.cancel', response_id: inFlight });
      if (ev.type === 'input_audio_buffer.speech_stopped') {
        // the turn keeper's quickest answer: a clear ask, 250 ms after the end (handover.ts askMs); native: bound to
        // Gemini's own answer, hybrid: ends the activity
        clearTimeout(asked); asked = setTimeout(() => bridge.clientEvent({ type: 'response.create' }), 250);
      }
      if (ev.type === 'response.done') {
        const r = ev.response;
        if (r.usage) { usd += costOf(r.usage, minted.model).cost; }
        const calls = (r.output || []).filter((o) => o.type === 'function_call');
        for (const c of calls) bridge.clientEvent({ type: 'conversation.item.create', item: { id: `out_${turns}_${++toolSeq}`, type: 'function_call_output', call_id: c.call_id, output: JSON.stringify({ ok: true }) } });
        const words = (r.output || []).some((o) => o.type === 'message');
        if (calls.length && (!calls.every((c) => VIEW_TOOLS.has(c.name)) || (greeting && !words))) { contAt = ts(); bridge.clientEvent({ type: 'response.create' }); }
        greeting = false;
        note('done', { turns, status: r.status, calls: calls.map((c) => `${c.name}${c.arguments}`), said: (r.output || []).find((o) => o.type === 'message')?.content?.[0]?.transcript?.slice(0, 120) });
      }
      if (ev.type === 'conn.usage') usd += costOf(ev.usage, minted.model).cost;
    }
    // Gemini, as gemini-link.ts opens it
    ws = new WebSocket(`${minted.gemini.url}?access_token=${encodeURIComponent(minted.gemini.token)}`); sockets.push(ws);
    ws.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      ws.onopen = () => ws.send(JSON.stringify({ setup: { model: `models/${minted.gemini.model}` } }));
      ws.onmessage = (e) => { const m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString()); if (m.setupComplete) resolve(); bridge.serverMessage(m); };
      ws.onclose = (e) => reject(new Error(`Gemini closed the session: ${e.code} ${e.reason}`));
      setTimeout(() => reject(new Error('no setupComplete in 10 s')), 10_000);
    });
    ws.onclose = (e) => note('closed', { code: e.code });
    bridge.clientEvent({ type: 'conn.gate', open: true }); // as index.ts on open: the floor is the host's
    // hybrid: the ears, an OpenAI transcription session on a WebSocket with the minted ephemeral key
    if (turns === 'hybrid') {
      ears = new WebSocket('wss://api.openai.com/v1/realtime', ['realtime', `openai-insecure-api-key.${minted.client_secret}`]); sockets.push(ears);
      await new Promise((resolve, reject) => { ears.onopen = resolve; ears.onerror = () => reject(new Error('the ears did not connect')); setTimeout(() => reject(new Error('the ears: no open in 10 s')), 10_000); });
      ears.onmessage = (e) => { try { bridge.earsEvent(JSON.parse(String(e.data))); } catch { /* not JSON */ } };
      if (EARS) bridge.clientEvent({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: { type: 'semantic_vad', eagerness: EARS } } } } });
    }
    const mic = (b16, b24) => { bridge.micChunk(b16.toString('base64')); if (ears?.readyState === WebSocket.OPEN && b24) ears.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: b24.toString('base64') })); };
    // the room's mic, always on: 40 ms chunks, his words when he speaks
    let speaking = null; let micOn = true;
    (async () => { const start = now(); for (let i = 1; micOn; i++) {
      const s = speaking;
      if (s) { mic(s.a16.subarray(s.o16, s.o16 + 1280), s.a24.subarray(s.o24, s.o24 + 1920)); s.o16 += 1280; s.o24 += 1920; if (s.o16 >= s.a16.length) { speaking = null; s.end = ts(); s.done(); } } else mic(room16, room24);
      const d = start + i * 40 - now(); if (d > 0) await sleep(d);
    } })();
    // hybrid: the turn keeper closes a clear ask itself when the ears' detector holds it open (B96: the captions' words
    // trail by about 0.85 s, then 250 ms): it commits the ears' turn and asks for the reply
    const keeper = (end) => { if (turns !== 'hybrid' || NO_KEEPER) return; setTimeout(() => { if (!events.some((e) => e.type === 'input_audio_buffer.speech_stopped' && e.t >= end - 200)) { earsWire.send({ type: 'input_audio_buffer.commit' }); bridge.clientEvent({ type: 'response.create' }); } }, 1100); };
    const say = (key) => new Promise((done) => { const sp = { a16: wav(key, '16k'), a24: wav(key, '24k'), o16: 0, o24: 0, done: () => { keeper(sp.end); done(sp.end); } }; speaking = sp; });

    const since = (t) => events.filter((e) => e.t >= t);
    const said = (t) => since(t).filter((e) => e.type === 'response.output_audio_transcript.delta').map((e) => e.delta).join('').trim();
    const quiet = async (ms = 2500, max = 25_000) => { const s = now(); let last = now(); let n = events.length; while (now() - s < max) { await sleep(100); if (events.length !== n || player.playing) { n = events.length; last = now(); } else if (now() - last > ms) return; } };
    const budget = () => { if (usd > LIMIT) throw new Error(`spend guard: $${usd.toFixed(3)} > $${LIMIT}`); };
    const firstAudio = (t) => { const e = since(t).find((x) => x.type === 'output_audio_buffer.started'); return e ? e.t - t : null; };
    // B216: from the end of his recorded speech to the ears' end of turn (hybrid), or Gemini's (native)
    const turnEnd = (t) => { const e = since(t - 300).find((x) => x.type === 'input_audio_buffer.speech_stopped'); return e ? e.t - t : null; };

    bridge.clientEvent({ type: 'conversation.item.create', item: { id: `now_${turns}_1`, type: 'message', role: 'system', content: [{ type: 'input_text', text: minted.live }] } });
    await sleep(300);
    // (0) the opening line (--no-opening skips it: it is the dearest step)
    let opening = { skipped: true, ok: true };
    if (!process.argv.includes('--no-opening')) {
      const t0g = ts(); greeting = true;
      bridge.clientEvent({ type: 'response.create' });
      await quiet(); budget();
      opening = { said: said(t0g).slice(0, 200), replies: since(t0g).filter((e) => e.type === 'response.done').length };
      opening.ok = opening.replies <= 2 && opening.said.length > 10;
    }
    // (1) one spoken answer
    const e1 = await say('q'); await quiet(NO_KEEPER ? 9000 : 2500); budget();
    // his question's answers: replies with words that are not a tool's continuation (which the app asks for itself)
    const cont = new Set(since(e1).filter((e) => e.type === 'response.created' && contAt >= 0 && Math.abs(e.t - contAt) < 100).map((e) => e.response.id));
    const contIds = new Set(events.filter((e) => e.type === 'response.created' && e.cont).map((e) => e.response.id));
    const r1 = since(e1).filter((e) => e.type === 'response.done' && e.response.status === 'completed' && e.response.output.some((o) => o.type === 'message') && !cont.has(e.response.id) && !contIds.has(e.response.id));
    const check1 = { replies: r1.length, said: said(e1).slice(0, 200), heard: since(e1).find((e) => e.type.endsWith('transcription.completed'))?.transcript, first_audio_ms: firstAudio(e1), turn_end_ms: turnEnd(e1) };
    check1.ok = r1.length === 1 && check1.said.length > 10 && check1.first_audio_ms !== null;
    // (2) the three-action ask
    const e2 = await say('three'); await quiet(NO_KEEPER ? 9000 : 4500); budget(); // (a tool's continuation can take 3.6 s)
    const calls = since(e2).filter((e) => e.type === 'response.output_item.done').map((e) => ({ name: e.item.name, args: JSON.parse(e.item.arguments) }));
    const schema = Object.fromEntries(tools.map((t) => [t.name, t.parameters]));
    const valid = (c) => { const s = schema[c.name]; if (!s) return false; for (const k of s.required || []) if (!(k in c.args)) return false; for (const [k, v] of Object.entries(c.args)) { const p = s.properties?.[k]; if (!p) { if (s.additionalProperties === false) return false; continue; } if (p.enum && !p.enum.includes(v)) return false; } return true; };
    const want = [(c) => c.name === 'show_agenda' && c.args.open === true, (c) => c.name === 'set_ui' && c.args.theme === 'light', (c) => c.name === 'set_view' && c.args.panel === 'chat'];
    const idx = want.map((w) => calls.findIndex(w));
    const after2 = said(e2);
    const check2 = { calls: calls.map((c) => `${c.name}${JSON.stringify(c.args)}`), all_three: idx.every((i) => i >= 0), all_valid: calls.length > 0 && calls.every(valid), extra: calls.length - idx.filter((i) => i >= 0).length, said: after2.slice(0, 200), first_tool_ms: (since(e2).find((e) => e.type === 'response.output_item.done')?.t ?? NaN) - e2, turn_end_ms: turnEnd(e2) };
    check2.ok = check2.all_three && check2.all_valid && check2.extra === 0 && after2.split(/\s+/).filter(Boolean).length <= 16;
    // (3) a full-state note, silent, then used
    await doAction(ctx, 'agenda.set_item', { item: 2, status: 'done', outcome: 'Hire two engineers in Q1' }, { channel: 'app' });
    const fresh = await doAction(ctx, 'voice.instructions', { participant: 'voice' }, { channel: 'app' });
    const live = (fresh.result ?? fresh).live;
    const tN = ts();
    bridge.clientEvent({ type: 'conversation.item.create', item: { id: `now_${turns}_2`, type: 'message', role: 'system', content: [{ type: 'input_text', text: live }] } });
    await sleep(4000);
    // a leak is a reply the note itself caused (made after it), not a slow one asked for before it
    const before = new Set(events.filter((e) => e.type === 'response.created' && e.t < tN).map((e) => e.response.id));
    const leak = since(tN).filter((e) => (e.type === 'response.created' && !before.has(e.response.id)) || (e.type === 'output_audio_buffer.started' && !before.has(e.response_id)));
    const e3 = await say('noteq'); await quiet(NO_KEEPER ? 9000 : 4500); budget(); // (longer: the app's watchdog asks again after 3 s of nothing)
    const ans = said(e3);
    const check3 = { note_is_full_state: /Positioning statement/.test(live) && /Launch date/.test(live), silent: leak.length === 0, answer: ans.slice(0, 200), used: /hiring|second|two\b|2/i.test(ans) && !/none|nothing (is )?done|not yet/i.test(ans), first_audio_ms: firstAudio(e3), turn_end_ms: turnEnd(e3) };
    check3.ok = check3.silent && check3.used && check3.note_is_full_state;
    micOn = false;
    // (for --out: what happened, in order, without the audio)
    const trace = events.filter((e) => !/delta$/.test(e.type) || e.type.includes('transcription')).map((e) => ({ t: e.t, type: e.type, id: e.response?.id ?? e.response_id ?? e.item_id, s: e.response?.status, calls: e.response?.output?.filter((o) => o.type === 'function_call').map((o) => o.name), x: (e.transcript ?? e.delta ?? '').slice(0, 60) || undefined }));
    return { turns, opening, one_answer: check1, three_actions: check2, room_now_note: check3, ok: opening.ok && check1.ok && check2.ok && check3.ok, events: events.length, trace };
  } finally {
    for (const s of sockets) { try { s.close(1000); } catch { /* closed */ } }
    await sleep(300);
  }
}

const results = [];
try {
  for (const m of MODES) { results.push(await run(m).catch((e) => ({ turns: m, ok: false, error: e.message }))); if (usd > LIMIT) break; }
} finally {
  const lat = Object.fromEntries(results.map((r) => [r.turns, { q: r.one_answer?.first_audio_ms ?? null, noteq: r.room_now_note?.first_audio_ms ?? null, three_first_tool: Number.isFinite(r.three_actions?.first_tool_ms) ? r.three_actions.first_tool_ms : null,
    turn_end: [r.one_answer?.turn_end_ms ?? null, r.three_actions?.turn_end_ms ?? null, r.room_now_note?.turn_end_ms ?? null] }]));
  const out = { usd: +usd.toFixed(4), end_of_speech_to_first_audio_ms: lat, results, ok: results.length === MODES.length && results.every((r) => r.ok) };
  console.log(JSON.stringify({ ...out, results: out.results.map(({ trace, ...r }) => r) }, null, 2));
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ ...out, log }, null, 1));
  try { await S.close(); } catch { /* best effort */ }
  process.exit(out.ok ? 0 : 1);
}
