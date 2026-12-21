#!/usr/bin/env node
// Vocabulary refresh probe (backlog B11, option B). Does a live realtime session accept a new transcription prompt
// mid-session through session.update, and does the change keep the cached prefix? An echo in session.updated proves
// nothing (lesson 10 Dec: echoed settings are not applied settings), so the probe checks the effect: the same audio is
// transcribed under three prompts, and the transcript must follow the prompt's spelling.
//
//   node scripts/vocab-refresh-probe.mjs [realtime-model]          about $0.03 a run. Never prints the key.
//   node scripts/vocab-refresh-probe.mjs [realtime-model] cache    the cache control only: does the update itself cost
//       the cached prefix? clip + reply with no update, then update + clip + reply, then clip + reply again
//
// Part 1, the host session (gpt-realtime-2.1, input transcription gpt-transcribe):
//   1. prompt without the made-up words; the clip is transcribed (T0); two replies warm the cache
//   2. session.update with ONLY audio.input.transcription (prompt spelling A); same clip (TA); a reply: cached tokens?
//   3. session.update again (spelling B); same clip (TB)
// Part 2, the live-captions session (gpt-live-transcribe, client commits, `keywords`): the same three steps, no replies.
// Pass: TA carries spelling A and TB spelling B where T0 had neither, and the reply after the update still reads cache.
import { openaiKey } from '../server/config.mjs';
import { mintRealtime } from '../server/providers.mjs';
import { costOf, transcribePrice } from '../server/realtime.mjs';

const MODEL = process.argv[2] || 'gpt-realtime-2.1';
const key = openaiKey();
if (!key) { console.log('no OpenAI key'); process.exit(1); }
let spend = 0;
const LINE = 'Ask Zylquor to put the Vexlund brief beside the Kaitheon canvas.';
const A = ['Zylquor', 'Vexlund', 'Kaitheon'];
const B = ['Xilkwor', 'Vecksland', 'Kaythion'];
const hits = (t, words) => words.filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(t)).length;

async function pcm(text) {
  const r = await fetch('https://api.openai.com/v1/audio/speech', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'cedar', input: text, response_format: 'pcm' }) });
  if (!r.ok) throw new Error(`tts ${r.status}`);
  spend += 0.0006;
  return Buffer.from(await r.arrayBuffer());
}

function open(url, protocols) {
  const ws = new WebSocket(url, protocols);
  const waiters = [];
  ws.addEventListener('message', (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === 'error') console.log('  API error:', ev.error?.code || '', ev.error?.message);
    for (const w of [...waiters]) if (w.type === ev.type || (ev.type === 'error' && w.orError)) { waiters.splice(waiters.indexOf(w), 1); w.res(ev); }
  });
  ws.addEventListener('error', (e) => { console.log('ws error', e.message || e.type); process.exit(1); });
  const wait = (type, { orError = false, ms = 30000 } = {}) => new Promise((res, rej) => {
    const w = { type, res, orError }; waiters.push(w);
    setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); rej(new Error(`timed out waiting for ${type}`)); } }, ms).unref();
  });
  const send = (ev) => ws.send(JSON.stringify(ev));
  return { ws, wait, send, ready: new Promise((r) => ws.addEventListener('open', r)) };
}

async function transcribe(s, audio, seconds, price) {
  for (let i = 0; i < audio.length; i += 48000) s.send({ type: 'input_audio_buffer.append', audio: audio.subarray(i, i + 48000).toString('base64') });
  const done = s.wait('conversation.item.input_audio_transcription.completed', { ms: 30000 });
  s.send({ type: 'input_audio_buffer.commit' });
  const ev = await done;
  spend += (seconds / 60) * price;
  return String(ev.transcript || '').trim();
}

const audio = await pcm(LINE);
const seconds = audio.length / 48000; // pcm16 mono 24 kHz
console.log(`clip: "${LINE}" (${seconds.toFixed(1)} s)`);

if (process.argv[3] === 'cache') {
  const s = open(`wss://api.openai.com/v1/realtime?model=${MODEL}`, ['realtime', `openai-insecure-api-key.${key}`]);
  await s.ready; await s.wait('session.created');
  const instructions = `You are a probe. Reply with one word: ok.\n\n${'The room keeps notes on pricing, hiring, onboarding and three escalations. '.repeat(90)}`;
  const tr = (prompt) => ({ model: 'gpt-transcribe', prompt });
  s.send({ type: 'session.update', session: { type: 'realtime', output_modalities: ['text'], instructions, max_output_tokens: 16,
    audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, turn_detection: null, transcription: tr('Vocabulary: Conn, Nic') } } } });
  await s.wait('session.updated');
  const price = transcribePrice('gpt-transcribe').per_min;
  const turn = async (label) => {
    await transcribe(s, audio, seconds, price);
    await new Promise((r) => setTimeout(r, 1500));
    const done = s.wait('response.done'); s.send({ type: 'response.create' });
    const u = (await done).response.usage || {}; spend += costOf(u, MODEL).cost;
    console.log(`  ${label}: input ${u.input_tokens}, cached ${u.input_token_details?.cached_tokens ?? 0}`);
  };
  console.log(`\ncache control: ${MODEL}`);
  await turn('turn 1 (cold)'); await turn('turn 2, no update'); await turn('turn 3, no update');
  s.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: tr(`Vocabulary: Conn, Nic, ${A.join(', ')}`) } } } });
  await s.wait('session.updated');
  await turn('turn 4, after a transcription-only update'); await turn('turn 5, no update');
  s.send({ type: 'session.update', session: { type: 'realtime', instructions } });
  await s.wait('session.updated');
  await turn('turn 6, after re-sending the same instructions');
  s.ws.close();
  console.log(`\nspend ~$${spend.toFixed(4)}`);
  process.exit(0);
}

// ---------- part 1: the host session ----------
{
  console.log(`\npart 1: ${MODEL}, input transcription gpt-transcribe`);
  const s = open(`wss://api.openai.com/v1/realtime?model=${MODEL}`, ['realtime', `openai-insecure-api-key.${key}`]);
  await s.ready; await s.wait('session.created');
  const instructions = `You are a probe. Reply with one word: ok.\n\n${'The room keeps notes on pricing, hiring, onboarding and three escalations. '.repeat(90)}`;
  const tr = (prompt) => ({ model: 'gpt-transcribe', prompt });
  s.send({ type: 'session.update', session: { type: 'realtime', output_modalities: ['text'], instructions, max_output_tokens: 16,
    audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, turn_detection: null, transcription: tr('Vocabulary: Conn, Nic') } } } });
  await s.wait('session.updated');
  const reply = async (label) => {
    const done = s.wait('response.done');
    s.send({ type: 'response.create' });
    const r = (await done).response; const u = r.usage || {};
    spend += costOf(u, MODEL).cost;
    console.log(`  reply ${label}: input ${u.input_tokens}, cached ${u.input_token_details?.cached_tokens ?? 0}`);
    return u;
  };
  const price = transcribePrice('gpt-transcribe').per_min;
  const t0 = await transcribe(s, audio, seconds, price);
  console.log(`  T0 (no made-up words in the prompt): "${t0}"`);
  await reply('1'); await reply('2 (cache warm)');
  s.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: tr(`Vocabulary: Conn, Nic, ${A.join(', ')}`) } } } });
  const upA = await s.wait('session.updated', { orError: true });
  console.log(`  update A: ${upA.type}, echoed prompt: ${JSON.stringify(upA.session?.audio?.input?.transcription?.prompt || null)}`);
  console.log(`  instructions kept: ${upA.session?.instructions === instructions}`);
  const ta = await transcribe(s, audio, seconds, price);
  console.log(`  TA: "${ta}"`);
  const uA = await reply('3 (after the transcription-only update)');
  s.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { transcription: tr(`Vocabulary: Conn, Nic, ${B.join(', ')}`) } } } });
  await s.wait('session.updated', { orError: true });
  const tb = await transcribe(s, audio, seconds, price);
  console.log(`  TB: "${tb}"`);
  console.log(`  RESULT part 1: spelling A ${hits(t0, A)}/3 -> ${hits(ta, A)}/3; spelling B ${hits(t0, B)}/3 -> ${hits(tb, B)}/3; cached after update ${uA.input_token_details?.cached_tokens ?? 0}`);
  s.ws.close();
}

// ---------- part 2: the live-captions session ----------
{
  console.log('\npart 2: live captions, gpt-live-transcribe with keywords (client commits)');
  const session = (words) => ({ type: 'transcription', audio: { input: { format: { type: 'audio/pcm', rate: 24000 },
    transcription: { model: 'gpt-live-transcribe', keywords: words, prompt: `Vocabulary: ${words.join(', ')}` }, turn_detection: null, noise_reduction: { type: 'near_field' } } } });
  let d;
  try { d = await mintRealtime(session(['Conn', 'Nic'])); } catch (e) { console.log(`  mint failed: ${e.message}`); console.log(`\nspend ~$${spend.toFixed(4)}`); process.exit(0); }
  const s = open('wss://api.openai.com/v1/realtime', ['realtime', `openai-insecure-api-key.${d.value}`]);
  await s.ready; await s.wait('session.created');
  const price = transcribePrice('gpt-live-transcribe').per_min;
  const t0 = await transcribe(s, audio, seconds, price);
  console.log(`  T0: "${t0}"`);
  const upd = (words) => { const x = session(words); delete x.audio.input.format; s.send({ type: 'session.update', session: x }); return s.wait('session.updated', { orError: true }); };
  const ua = await upd(['Conn', 'Nic', ...A]);
  console.log(`  update A: ${ua.type}${ua.type === 'error' ? '' : `, echoed keywords: ${JSON.stringify(ua.session?.audio?.input?.transcription?.keywords || null)}`}`);
  const ta = await transcribe(s, audio, seconds, price);
  console.log(`  TA: "${ta}"`);
  await upd(['Conn', 'Nic', ...B]);
  const tb = await transcribe(s, audio, seconds, price);
  console.log(`  TB: "${tb}"`);
  console.log(`  RESULT part 2: spelling A ${hits(t0, A)}/3 -> ${hits(ta, A)}/3; spelling B ${hits(t0, B)}/3 -> ${hits(tb, B)}/3`);
  s.ws.close();
}
console.log(`\nspend ~$${spend.toFixed(4)}`);
process.exit(0);
