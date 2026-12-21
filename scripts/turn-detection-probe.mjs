#!/usr/bin/env node
// Turn detection probe (backlog B46). Does a mid-session session.update that carries only audio.input.transcription
// (the B11 vocabulary refresh) keep the host's semantic_vad, or does the server reset audio.input.turn_detection to
// its default? The echo in session.updated is read, and the effect is checked too (lesson 10 Dec: echoed settings are
// not applied settings): one clip with two thinking pauses mid-sentence is sent before and after the update, and the
// number of turns the server cuts it into is counted.
//
//   node scripts/turn-detection-probe.mjs [realtime-model]     about $0.05 a run. Never prints the key.
//
// Pass (the fix): after a vocabulary update that resends turn_detection, the echo still says semantic_vad and the
// clip is still one turn. Fail (the bug): the bare update echoes server_vad and the clip splits at each pause.
import { openaiKey } from '../server/config.mjs';

const MODEL = process.argv[2] || 'gpt-realtime-2.1';
const key = openaiKey();
if (!key) { console.log('no OpenAI key'); process.exit(1); }
const PARTS = ['Okay, so I think the goal here is', 'to clarify what the current product looks like, and then', 'we decide what to build first.'];
const PAUSE_MS = 900;
const TD = { type: 'semantic_vad', eagerness: 'medium', create_response: false, interrupt_response: true };
const TR = { model: 'gpt-transcribe', prompt: 'Vocabulary: Conn, Nic' };

async function pcm(text) {
  const r = await fetch('https://api.openai.com/v1/audio/speech', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'cedar', input: text, response_format: 'pcm' }) });
  if (!r.ok) throw new Error(`tts ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
const silence = (ms) => Buffer.alloc(Math.round((ms / 1000) * 24000) * 2);

function open(url, protocols) {
  const ws = new WebSocket(url, protocols);
  const waiters = []; const seen = [];
  ws.addEventListener('message', (m) => {
    const ev = JSON.parse(m.data);
    seen.push(ev);
    if (ev.type === 'error') console.log('  API error:', ev.error?.code || '', ev.error?.message);
    for (const w of [...waiters]) if (w.type === ev.type) { waiters.splice(waiters.indexOf(w), 1); w.res(ev); }
  });
  ws.addEventListener('error', (e) => { console.log('ws error', e.message || e.type); process.exit(1); });
  const wait = (type, ms = 30000) => new Promise((res, rej) => {
    const w = { type, res }; waiters.push(w);
    setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); rej(new Error(`timed out waiting for ${type}`)); } }, ms).unref();
  });
  const send = (ev) => ws.send(JSON.stringify(ev));
  return { ws, wait, send, seen, ready: new Promise((r) => ws.addEventListener('open', r)) };
}

// the clip in real time (20 ms frames), then 3 s of silence; count the turns the server cut
async function turnsFor(s, audio) {
  const from = s.seen.length;
  const FRAME = 960; // 20 ms of pcm16 at 24 kHz
  for (let i = 0; i < audio.length; i += FRAME) {
    s.send({ type: 'input_audio_buffer.append', audio: audio.subarray(i, i + FRAME).toString('base64') });
    await new Promise((r) => setTimeout(r, 20));
  }
  const tail = silence(3000);
  for (let i = 0; i < tail.length; i += FRAME) { s.send({ type: 'input_audio_buffer.append', audio: tail.subarray(i, i + FRAME).toString('base64') }); await new Promise((r) => setTimeout(r, 20)); }
  await new Promise((r) => setTimeout(r, 2500));
  const evs = s.seen.slice(from);
  for (const ev of evs) if (ev.type === 'response.created') s.send({ type: 'response.cancel', response_id: ev.response?.id });
  if (process.env.DEBUG) console.log('   events:', evs.filter((e) => /speech|committed|response\.created/.test(e.type)).map((e) => e.type.replace('input_audio_buffer.', '')).join(' '));
  return { stops: evs.filter((e) => e.type === 'input_audio_buffer.speech_stopped').length, replies: evs.filter((e) => e.type === 'response.created').length };
}
const tdOf = (ev) => ev.session?.audio?.input?.turn_detection;
const show = (td) => (td ? `${td.type}${td.eagerness ? ` (${td.eagerness})` : ''}${td.silence_duration_ms != null ? ` silence ${td.silence_duration_ms} ms` : ''}, create_response ${td.create_response}` : String(td));

const pieces = [];
for (const [i, p] of PARTS.entries()) { pieces.push(await pcm(p)); if (i < PARTS.length - 1) pieces.push(silence(PAUSE_MS)); }
const clip = Buffer.concat(pieces);
console.log(`clip: ${PARTS.length} phrases with ${PAUSE_MS} ms thinking pauses (${(clip.length / 48000).toFixed(1)} s)`);

const s = open(`wss://api.openai.com/v1/realtime?model=${MODEL}`, ['realtime', `openai-insecure-api-key.${key}`]);
await s.ready; await s.wait('session.created');
s.send({ type: 'session.update', session: { type: 'realtime', instructions: 'Reply with one word.', audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, turn_detection: TD, transcription: TR, noise_reduction: { type: 'near_field' } } } } });
const up0 = await s.wait('session.updated');
console.log(`\n1. as minted:            ${show(tdOf(up0))}, noise_reduction ${JSON.stringify(up0.session?.audio?.input?.noise_reduction)}`);
const t0 = await turnsFor(s, clip);
console.log(`   clip -> ${t0.stops} turn(s), ${t0.replies} auto repl(ies)`);

// what the app's B11 vocabulary refresh sends today (logic.ts transcriptionUpdate)
s.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: { ...TR, prompt: 'Vocabulary: Conn, Nic, Alpha' } } } } });
const up1 = await s.wait('session.updated');
console.log(`\n2. after a bare transcription update: ${show(tdOf(up1))}, noise_reduction ${JSON.stringify(up1.session?.audio?.input?.noise_reduction)}`);
const t1 = await turnsFor(s, clip);
console.log(`   clip -> ${t1.stops} turn(s), ${t1.replies} auto repl(ies)`);

// the fix: the update carries the session's turn detection and noise reduction with it
s.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: { ...TR, prompt: 'Vocabulary: Conn, Nic, Neon' }, turn_detection: TD, noise_reduction: { type: 'near_field' } } } } });
const up2 = await s.wait('session.updated');
console.log(`\n3. after an update that resends turn_detection: ${show(tdOf(up2))}, noise_reduction ${JSON.stringify(up2.session?.audio?.input?.noise_reduction)}`);
const t2 = await turnsFor(s, clip);
console.log(`   clip -> ${t2.stops} turn(s), ${t2.replies} auto repl(ies)`);

const reset = tdOf(up1)?.type !== 'semantic_vad' || t1.stops > t0.stops;
console.log(`\n${reset ? 'RESET: a bare audio.input.transcription update drops the turn detection the session was minted with' : 'KEPT: a bare transcription update leaves turn detection alone'}`);
s.ws.close();
process.exit(0);
