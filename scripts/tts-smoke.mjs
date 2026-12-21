#!/usr/bin/env node
// B226 live smoke: real lines through the room's own speech path (room.say -> renderLine -> providers.tts -> the clip),
// one room, the director's voice switched between models. Network and keys: Gemini (GEMINI_API_KEY or the keychain),
// ElevenLabs (ELEVENLABS_API_KEY, the keychain, or the /say hook's ~/.claude/hooks/tts.env, read here and never
// printed or written anywhere), OpenAI for the pronunciation check (gpt-4o-transcribe). About $0.01 a run.
//
//   node scripts/tts-smoke.mjs [--out <dir>] [--runs 3]
//
// Per line: first audio (the call to room.say returning: it returns once the clip's first bytes are in, B66), the whole
// clip, what the VOICE event and the chat carried (never a tag), the ledger's cost, and for Gemini whether the
// human's name was said as respelled (tts_pronounce in the config).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const OUT = path.resolve(opt('--out', fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-tts-smoke-'))));
const RUNS = Number(opt('--runs', 3));
fs.mkdirSync(OUT, { recursive: true });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-tts-room-'));
process.env.CONN_LIVE_HOME = path.join(TMP, 'home');
delete process.env.CONN_LIVE_FAKE_PROVIDERS;
if (!process.env.ELEVENLABS_API_KEY) { // the /say hook's key has the text_to_speech permission; read in this process only
  try { const m = fs.readFileSync(path.join(os.homedir(), '.claude/hooks/tts.env'), 'utf8').match(/ELEVENLABS_API_KEY=["']?([^"'\s]+)/); if (m) process.env.ELEVENLABS_API_KEY = m[1]; } catch { /* the keychain, then */ }
}

const { startServer } = await import('../server/index.mjs');
const { doAction } = await import('../server/actions.mjs');
const { growing } = await import('../server/clips.mjs');
const { openaiKey } = await import('../server/config.mjs');
const { hasTag } = await import('../server/speech.mjs');

const DIR = path.join(TMP, 'session'); fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ schema: 1, title: 'TTS smoke', tts_pronounce: ['Siobhan=Shivawn'], room: { ack: false }, participants: [
  { id: 'human', kind: 'human', name: 'Siobhan' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code', voice: 'achird', tts_model: 'gemini-3.8-flash-lite-tts', tts_tag: 'warm, thoughtful' },
] }));
{ const { geminiKey, elevenlabsKey } = await import('../server/config.mjs'); // no fallback may pass as the provider it replaced
  if (!geminiKey() || !elevenlabsKey()) { console.error(`tts-smoke: needs a Gemini and an ElevenLabs key (missing: ${[!geminiKey() && 'Gemini', !elevenlabsKey() && 'ElevenLabs'].filter(Boolean).join(', ')})`); process.exit(2); } }
const S = await startServer({ dir: DIR, port: 4700 + Math.floor(Math.random() * 200), quiet: true });
await S.ctx.markStarted();

const LINE = "[warmly] Got it, Siobhan. Give me a moment... [excited] and I'll pull that up. [laughs]";
const PLAN = [
  ...Array.from({ length: RUNS }, () => ['gemini-3.8-flash-lite-tts', 'achird']),
  ['gemini-3.8-flash-tts', 'achird'],
  ['eleven_v4_turbo', 'cjVigY5qzO86Huf0OWal'],
];
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
async function heard(file) {
  const key = openaiKey(); if (!key) return null;
  const f = new FormData(); f.append('file', new Blob([fs.readFileSync(file)], { type: 'audio/mpeg' }), 'line.mp3'); f.append('model', 'gpt-4o-transcribe');
  const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: f });
  return r.ok ? (await r.json()).text : null;
}

const rows = [];
try {
  for (const [i, [model, voice]] of PLAN.entries()) {
    const d = S.ctx.config.participants.find((p) => p.id === 'director'); d.tts_model = model; d.voice = voice;
    S.ctx.floor = null; S.ctx.floorRequests = [];
    const t0 = performance.now();
    const r = await doAction(S.ctx, 'room.say', { text: LINE }, { by: 'director', channel: 'room' });
    const first = Math.round(performance.now() - t0);
    if (!r.spoken || !r.url) { rows.push({ model, error: JSON.stringify(r).slice(0, 300) }); continue; }
    await growing(S.ctx, r.url)?.whole;
    const total = Math.round(performance.now() - t0);
    const file = path.join(OUT, `${i}-${model}.mp3`);
    fs.copyFileSync(path.join(DIR, 'audio', path.basename(r.url)), file);
    const voiceEv = S.ctx.bus.recent.filter((e) => e.tag === 'VOICE' && e.data?.url === r.url).at(-1);
    const rt = S.ctx.bus.recent.filter((e) => e.tag === 'RT' && e.data?.tts && e.src === 'director').at(-1);
    if (rt?.data?.model !== model || rt?.data?.voice !== voice) { rows.push({ model, error: `rendered as ${rt?.data?.model} ${rt?.data?.voice}, not ${model} ${voice}` }); continue; }
    const words = !model.startsWith('gemini-3.8-flash-lite') || i === 0 ? await heard(file) : null; // one Flash-Lite run is enough for the name check
    rows.push({ model, voice, first_audio_ms: first, whole_ms: total, bytes: fs.statSync(file).size, voice_event: voiceEv?.text, tags_in_voice_event: hasTag(voiceEv?.text || ''),
      billed_chars: rt?.data?.chars, cost_usd: rt?.data?.cost_usd, heard: words, nic_ok: words == null ? undefined : /\bNi(c|ck)\b/i.test(words) && !/\bNate\b/i.test(words), file });
  }
} finally { await S.close().catch(() => {}); fs.rmSync(TMP, { recursive: true, force: true }); }

const lite = rows.filter((r) => r.model === 'gemini-3.8-flash-lite-tts' && r.first_audio_ms);
const out = { line: LINE, rows, gemini_lite_first_audio_ms: lite.length ? { median: median(lite.map((r) => r.first_audio_ms)), runs: lite.map((r) => r.first_audio_ms) } : null,
  spend_usd: Math.round(rows.reduce((n, r) => n + (r.cost_usd || 0), 0) * 1e5) / 1e5, ok: rows.every((r) => !r.error && !r.tags_in_voice_event && r.nic_ok !== false) };
fs.writeFileSync(path.join(OUT, 'smoke.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(out.ok ? 0 : 1);
