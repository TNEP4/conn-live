#!/usr/bin/env node
// Filler timing probe (backlog B14). The guard in app/src/lib/voice/scheduler.ts replaces a host reply whose first
// words are filler, but only while nobody has heard it. Does the transcript reach the filler match before the reply's
// first audio? Over WebSocket the first response.output_audio.delta is the earliest the audio could play (over WebRTC
// output_audio_buffer.started comes later still: network and jitter buffer), so lead = first audio - filler match.
//
//   node scripts/filler-timing-probe.mjs [model] [n]     about $0.02 for 6 replies. Never prints the key.
import { openaiKey } from '../server/config.mjs';
import { costOf } from '../server/realtime.mjs';
import { fillerOpener } from '../app/src/lib/voice/logic.ts';

const MODEL = process.argv[2] || 'gpt-realtime-2.1';
const N = Number(process.argv[3]) || 6;
const key = openaiKey();
if (!key) { console.log('no OpenAI key'); process.exit(1); }
const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${MODEL}`, ['realtime', `openai-insecure-api-key.${key}`]);
const handlers = new Set();
ws.addEventListener('message', (m) => { const ev = JSON.parse(m.data); if (ev.type === 'error') console.log('API error:', ev.error?.message); for (const h of [...handlers]) h(ev); });
ws.addEventListener('error', (e) => { console.log('ws error', e.message || e.type); process.exit(1); });
const wait = (type) => new Promise((res) => { const h = (ev) => { if (ev.type === type) { handlers.delete(h); res(ev); } }; handlers.add(h); });
await new Promise((r) => ws.addEventListener('open', r));
await wait('session.created');
// the persona's habit, on purpose: every reply opens with an announcement, then one short sentence
ws.send(JSON.stringify({ type: 'session.update', session: { type: 'realtime', output_modalities: ['audio'], max_output_tokens: 300,
  instructions: 'You are Conn, a meeting host. Start every reply with a short announcement such as "Okay, let me think through how to answer that." or "Got it, let me lock that in." Then answer in one short sentence.',
  audio: { input: { turn_detection: null }, output: { voice: 'marin' } } } }));
await wait('session.updated');
const asks = ['Who plays what in this room?', 'Can you put the test list on screen?', 'What is the thin host?', 'Ask Neon to present it.', 'What did we decide about pricing?', 'Is Alpha online?'];
let spend = 0; const leads = [];
for (let i = 0; i < N; i++) {
  ws.send(JSON.stringify({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: asks[i % asks.length] }] } }));
  await wait('conversation.item.done');
  const t = { created: 0, audio: 0, match: 0, text: '' };
  const h = (ev) => {
    const now = performance.now();
    if (ev.type === 'response.created') t.created = now;
    if (ev.type === 'response.output_audio.delta' && !t.audio) t.audio = now;
    if (ev.type === 'response.output_audio_transcript.delta') { t.text += ev.delta || ''; if (!t.match && t.text.length <= 90 && fillerOpener(t.text)) t.match = now; }
  };
  handlers.add(h);
  const done = wait('response.done');
  ws.send(JSON.stringify({ type: 'response.create' }));
  const r = (await done).response; handlers.delete(h);
  spend += costOf(r.usage || {}, MODEL).cost;
  const lead = t.match && t.audio ? Math.round(t.audio - t.match) : null;
  if (lead !== null) leads.push(lead);
  console.log(`reply ${i + 1}: first audio +${Math.round(t.audio - t.created)} ms, filler match ${t.match ? `+${Math.round(t.match - t.created)} ms` : 'none'}, lead ${lead ?? '-'} ms | "${t.text.slice(0, 70)}"`);
}
ws.close();
console.log(`\nmatched ${leads.length}/${N}; lead (first audio minus match), ms: ${leads.join(', ')}; spend ~$${spend.toFixed(4)}`);
process.exit(0);
