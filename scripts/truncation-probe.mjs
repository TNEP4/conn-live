// Usage: node scripts/truncation-probe.mjs [model] [text|audio|prune]. About $0.05 a run.
// Does the realtime API's retention_ratio truncation count audio tokens against token_limits.post_instructions?
// Phase A: text-only turns. Phase B: audio turns (TTS pcm16 24k as input_audio). Cap 2000; watch input_tokens per reply.
import { openaiKey } from '../server/config.mjs';

const MODEL = process.argv[2] || 'gpt-realtime-2.1';
const MODE = process.argv[3] || 'text'; // text | audio
const CAP = 2000;
const key = openaiKey();
if (!key) { console.log('no key'); process.exit(1); }

async function pcm(text) {
  const r = await fetch('https://api.openai.com/v1/audio/speech', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'cedar', input: text, response_format: 'pcm' }) });
  if (!r.ok) throw new Error('tts ' + r.status);
  return Buffer.from(await r.arrayBuffer()).toString('base64');
}

const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${MODEL}`, ['realtime', 'openai-insecure-api-key.' + key]);
const wait = (type) => new Promise((res) => { const f = (m) => { const ev = JSON.parse(m.data); if (ev.type === 'error') console.log('ERR', ev.error?.message); if (ev.type === type) { ws.removeEventListener('message', f); res(ev); } }; ws.addEventListener('message', f); });
let deleted = 0;
const ids = [];
ws.addEventListener('message', (m) => { const ev = JSON.parse(m.data); if (ev.type === 'conversation.item.done' && ev.item?.id && !ids.includes(ev.item.id)) ids.push(ev.item.id); });
ws.addEventListener('message', (m) => { const ev = JSON.parse(m.data); if (ev.type === 'conversation.item.deleted' || ev.type === 'conversation.item.truncated') deleted++; });
ws.addEventListener('error', (e) => { console.log('ws error', e.message || e.type); process.exit(1); });
ws.addEventListener('close', (e) => console.log('closed', e.code, e.reason));
await new Promise((r) => ws.addEventListener('open', r));
const created = await wait('session.created');
ws.send(JSON.stringify({ type: 'session.update', session: { type: 'realtime', output_modalities: ['text'], instructions: 'Reply with one word: ok.',
  truncation: { type: 'retention_ratio', retention_ratio: 0.5, token_limits: { post_instructions: CAP } }, max_output_tokens: 16 } }));
const upd = await wait('session.updated');
console.log('model', MODEL, 'mode', MODE, 'truncation stored', JSON.stringify(upd.session.truncation));
const filler = 'The quarterly review covered hiring, pricing, the new onboarding flow and three customer escalations in detail. ';
const audio = MODE === 'audio' ? await pcm(filler.repeat(3)) : null;
for (let i = 0; i < (MODE === 'prune' ? 13 : 30); i++) {
  const content = MODE === 'audio' ? [{ type: 'input_audio', audio }] : [{ type: 'input_text', text: `Note ${i}: ` + filler.repeat(6) }];
  ws.send(JSON.stringify({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content } }));
  await wait('conversation.item.done');
  ws.send(JSON.stringify({ type: 'response.create' }));
  const done = await wait('response.done');
  const u = done.response.usage || {};
  const d = u.input_token_details || {};
  if (MODE === 'prune' && i === 9) { const cut = ids.splice(0, Math.floor(ids.length * 2 / 3)); for (const id of cut) ws.send(JSON.stringify({ type: 'conversation.item.delete', item_id: id })); await new Promise((r) => setTimeout(r, 800)); console.log('pruned', cut.length, 'items'); }
  console.log(`turn ${i}: input ${u.input_tokens} text ${d.text_tokens} audio ${d.audio_tokens} cached ${d.cached_tokens} | deleted/truncated events so far ${deleted}`);
}
ws.close();
