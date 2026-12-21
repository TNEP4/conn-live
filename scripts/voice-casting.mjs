#!/usr/bin/env node
// B226 voice casting: three candidate voices per agent role per model, one role line each, rendered through the room's
// own path (renderLine -> providers.tts -> the clip; tags converted per model by speechFor), then a listening page where
// the human picks a voice per role. Keys as scripts/tts-smoke.mjs (the ElevenLabs one may come from ~/.claude/hooks/tts.env,
// read in this process only). About $0.10 a run (30 clips; ElevenLabs is most of it).
//
//   node scripts/voice-casting.mjs <out-dir>
//
// <out-dir>/index.html (works from file://), audio/ (loudness-matched to -18 LUFS with ffmpeg so level gives nothing
// away; the raw clips are in raw/), casting.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const OUT = path.resolve(process.argv[2] || 'voice-casting');
fs.mkdirSync(path.join(OUT, 'raw'), { recursive: true }); fs.mkdirSync(path.join(OUT, 'audio'), { recursive: true });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-casting-'));
process.env.CONN_LIVE_HOME = path.join(TMP, 'home');
delete process.env.CONN_LIVE_FAKE_PROVIDERS;
if (!process.env.ELEVENLABS_API_KEY) {
  try { const m = fs.readFileSync(path.join(os.homedir(), '.claude/hooks/tts.env'), 'utf8').match(/ELEVENLABS_API_KEY=["']?([^"'\s]+)/); if (m) process.env.ELEVENLABS_API_KEY = m[1]; } catch { /* the keychain, then */ }
}

// The roles, their line (in the agents' one format: inline tags, punctuation for rhythm) and their default tag
export const ROLES = [
  { id: 'director', name: 'Claude', brief: 'the director: warm, thoughtful', tag: 'warm, thoughtful',
    line: "[thoughtfully] Here's where I've landed, Siobhan. The pricing is fine... [warmly] it's the onboarding that loses people." },
  { id: 'alpha', name: 'Alpha', brief: 'documentary narrator', tag: 'unhurried documentary narration',
    line: '[unhurried documentary narration] In nineteen ninety-eight, two students set out to organise the web. Their first note read... [reading softly, slower] "Make it useful to everyone." [warmly] It still is.' },
  { id: 'codex', name: 'Codex', brief: 'a precise, calm engineer', tag: 'calm, precise',
    line: "[calm, precise] The test fails on line forty-two. The cache key ignores the user ID... so two users share one result. [dry] It's a one-line fix." },
  { id: 'neon', name: 'Neon', brief: 'bright, energetic', tag: 'bright, energetic',
    line: "[excited] Oh, this is GOOD. Sign-ups are up forty percent this week! [laughs] I did NOT expect that." },
  { id: 'host', name: 'Conn (thin host)', brief: 'the thin host: neutral, quick', tag: 'brisk, neutral',
    line: "[brisk, neutral] Sure. The agenda is on screen... over to Codex." },
];
// Gemini: from its voice library (GET v1beta/voices, 2150 voices; prebuilt and the extended en-* personas)
// ElevenLabs: its default library voices (GET v2/voices), rendered on eleven_v4_turbo, the fast option
export const CANDIDATES = {
  'gemini-3.8-flash-lite-tts': {
    director: [['achird', 'Achird', 'friendly, approachable, warm; lower-middle pitch'], ['en-us-podcaster-1', 'Podcaster 1', '60, radio host: deep, velvety, unhurried'], ['en-us-elio', 'Elio', '45: comforting, East Coast']],
    alpha: [['en-gb-storyteller-2', 'Storyteller 2 (UK)', '51, nature documentary narrator, Winchester: resonant, witty'], ['en-gb-storyteller-4', 'Storyteller 4 (UK)', '56, nature documentary narrator, Bristol: deep, velvety, unhurried'], ['en-us-sami', 'Sami', '64, documentary narrator: cool, confident']],
    codex: [['charon', 'Charon', 'informative, steady; low pitch'], ['en-us-techagent-4', 'Tech agent 4', '48, architect: cool, confident, collaborative'], ['sadaltager', 'Sadaltager', 'knowledgeable, steady; medium pitch']],
    neon: [['zephyr', 'Zephyr', 'bright, positive, forward-looking; higher pitch'], ['autonoe', 'Autonoe', 'bright, positive, enthusiastic'], ['en-us-podcaster-5', 'Podcaster 5', '44, radio host: enthusiastic, engaging, fun']],
    host: [['erinome', 'Erinome', 'clear, articulate, precise'], ['en-us-techagent-11', 'Tech agent 11', '38: objective, direct, helpful'], ['callirrhoe', 'Callirrhoe', 'easy-going, relaxed, casual']],
  },
  eleven_v4_turbo: {
    director: [['cjVigY5qzO86Huf0OWal', 'Eric', 'smooth, trustworthy tenor'], ['nPczCjzI2devNBz1zQrb', 'Brian', 'deep, resonant, comforting'], ['iP95p4xoKVk53GoZ742B', 'Chris', 'charming, down-to-earth']],
    alpha: [['pFZP5JQG7iQjIQuC4Bku', 'Lily (UK)', 'velvety narrator'], ['JBFqnCBsd6RMkjVDRZzb', 'George (UK)', 'warm, captivating storyteller'], ['Xb7hH8MSUJpSbSDYk0k2', 'Alice (UK)', 'clear, engaging educator']],
    codex: [['onwK4e9ZLuTAKqWW03F9', 'Daniel (UK)', 'steady broadcaster'], ['pqHfZKP75CvOlQylNhV4', 'Bill', 'wise, mature, balanced'], ['EXAVITQu4vr4xnSDxMaL', 'Sarah', 'mature, reassuring, confident']],
    neon: [['cgSgspJ2msm6clMCkdW9', 'Jessica', 'playful, bright, warm'], ['FGY2WhTYpPnrIDTdsKH5', 'Laura', 'enthusiast, quirky'], ['TX3LPaxmHKxFdv7VOQHJ', 'Liam', 'energetic creator']],
    host: [['SAz9YHcvj6GT2YYXdXww', 'River', 'relaxed, neutral, informative'], ['hpp4J3VqNfWAUOO0d1Us', 'Bella', 'professional, bright, warm'], ['bIHbv24MWmeRgasZH58o', 'Will', 'relaxed optimist']],
  },
};
const MODEL_LABEL = { 'gemini-3.8-flash-lite-tts': 'Gemini 3.8 Flash-Lite TTS (default)', eleven_v4_turbo: 'ElevenLabs v4 Turbo (fast option)' };

const { startServer } = await import('../server/index.mjs');
const { renderLine } = await import('../server/actions.mjs');
const { growing } = await import('../server/clips.mjs');
const { stripTags } = await import('../server/speech.mjs');

const roster = [{ id: 'human', kind: 'human', name: 'Siobhan' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code', voice: 'achird' }];
const takes = [];
for (const [model, byRole] of Object.entries(CANDIDATES)) for (const role of ROLES) for (const [voice, label, about] of byRole[role.id]) {
  const id = `c${takes.length}`;
  roster.push({ id, kind: 'agent', mode: 'job', name: `${role.name} ${label}`, runtime: 'claude-code', voice, tts_model: model, tts_tag: role.tag });
  takes.push({ id, model, role: role.id, voice, label, about });
}
const DIR = path.join(TMP, 'session'); fs.mkdirSync(DIR, { recursive: true });
// (no prepared acknowledgements: they would render three paid lines per candidate before the samples)
fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ schema: 1, title: 'Voice casting', tts_pronounce: ['Siobhan=Shivawn'], room: { ack: false }, participants: roster }));
// a comparison is only fair on the voices it names: no key, no casting (a missing key would fall back to another provider)
{ const { geminiKey, elevenlabsKey } = await import('../server/config.mjs');
  const need = [...new Set(Object.keys(CANDIDATES).map((m) => (m.startsWith('gemini') ? 'gemini' : 'elevenlabs')))].filter((k) => !(k === 'gemini' ? geminiKey() : elevenlabsKey()));
  if (need.length) { console.error(`voice-casting: no ${need.join(' or ')} key: nothing rendered (a fallback would mislabel every clip)`); process.exit(2); } }
const S = await startServer({ dir: DIR, port: 4900 + Math.floor(Math.random() * 90), quiet: true });
await S.ctx.markStarted();

try {
  for (const [n, t] of takes.entries()) {
    const role = ROLES.find((r) => r.id === t.role);
    const t0 = performance.now();
    try {
      const url = await renderLine(S.ctx, t.id, role.line, { early: true });
      t.first_ms = Math.round(performance.now() - t0);
      await growing(S.ctx, url)?.whole;
      t.whole_ms = Math.round(performance.now() - t0);
      const raw = path.join(OUT, 'raw', `${t.model}-${t.role}-${t.voice}.mp3`);
      fs.copyFileSync(path.join(DIR, 'audio', path.basename(url)), raw);
      t.file = `audio/${n.toString(36)}${Math.random().toString(36).slice(2, 8)}.mp3`; // the name gives nothing away
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw, '-af', 'loudnorm=I=-18:TP=-1.5:LRA=11', '-ar', '44100', '-b:a', '128k', path.join(OUT, t.file)]);
      const rt = S.ctx.bus.recent.filter((e) => e.tag === 'RT' && e.data?.tts && e.src === t.id).at(-1);
      t.cost_usd = rt?.data?.cost_usd ?? null;
      if (rt?.data?.model !== t.model || rt?.data?.voice !== t.voice) throw new Error(`rendered as ${rt?.data?.model} ${rt?.data?.voice}, not the ${t.model} ${t.voice} asked for`);
      console.log(`${t.model} ${t.role} ${t.label}: first ${t.first_ms} ms, whole ${t.whole_ms} ms, $${t.cost_usd}`);
    } catch (e) { t.error = e.message; console.log(`FAIL ${t.model} ${t.role} ${t.label}: ${e.message}`); }
  }
} finally { await S.close().catch(() => {}); fs.rmSync(TMP, { recursive: true, force: true }); }

const spend = Math.round(takes.reduce((n, t) => n + (t.cost_usd || 0), 0) * 1e4) / 1e4;
fs.writeFileSync(path.join(OUT, 'casting.json'), JSON.stringify({ made: new Date().toISOString(), roles: ROLES, takes, spend_usd: spend }, null, 1));

// ---------------------------------------------------------------- the page
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' }[c]));
const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const groups = ROLES.map((role) => Object.keys(CANDIDATES).map((model) => {
  const list = takes.filter((t) => t.role === role.id && t.model === model && t.file);
  const shuffled = list.map((t) => [Math.random(), t]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const key = `${role.id}|${model}`;
  return `<section class=grp data-key='${esc(key)}'><h3>${esc(role.name)} <small>· ${esc(role.brief)} · ${esc(MODEL_LABEL[model])}</small></h3>
<div class=samples>${shuffled.map((t, i) => `<label class=s><input type=radio name='${esc(key)}' value='${esc(t.voice)}' data-label='${esc(t.label)}'><span class=lt>${'ABC'[i]}</span><audio controls preload=none src='${esc(t.file)}'></audio><span class=who>${esc(t.label)} <small>${esc(t.about)} · first audio ${t.first_ms} ms</small><br><code>${esc(t.voice)}</code></span></label>`).join('')}</div>
<button type=button class=rev>Reveal names</button></section>`;
}).join('')).join('\n');
const tagged = ROLES.map((r) => `<tr><td>${esc(r.name)}</td><td><code>${esc(r.line)}</code></td><td>${esc(stripTags(r.line))}</td></tr>`).join('');
const firsts = Object.keys(CANDIDATES).map((m) => `${esc(MODEL_LABEL[m])}: median ${median(takes.filter((t) => t.model === m).map((t) => t.first_ms))} ms`).join(' · ');
const html = `<!DOCTYPE html><html lang=en><head><meta charset=utf-8><title>Conn Live voice casting (B226)</title>
<meta name=viewport content='width=device-width,initial-scale=1'>
<style>
:root{--bg:#fbfaf7;--fg:#1d1b18;--mut:#6b665e;--line:#e4e0d8;--acc:#2563eb}
*{box-sizing:border-box} body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:var(--bg);color:var(--fg)}
main{max-width:1100px;margin:0 auto;padding:32px 24px 80px} h1{font-size:26px;margin:0 0 4px} h2{margin:40px 0 12px;font-size:19px}
.sub{color:var(--mut);margin:0 0 20px} table{border-collapse:collapse;width:100%;font-size:13.5px;background:#fff}
th,td{border-bottom:1px solid var(--line);padding:7px 8px;text-align:left;vertical-align:top} th{font-weight:600;color:var(--mut);font-size:12px} code{font-size:12.5px}
.grp{background:#fff;border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:14px 0} .grp h3{margin:0 0 8px;font-size:16px} small{color:var(--mut);font-weight:400}
.samples{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:8px 18px} .s{display:flex;align-items:center;gap:8px;cursor:pointer}
.lt{font-weight:700;width:18px} audio{height:32px;width:220px} .who{display:none;font-size:12.5px;color:var(--acc)} .revealed .who{display:inline}
button{margin-top:10px;font:inherit;padding:4px 12px;border-radius:6px;border:1px solid var(--line);background:#f3f1ec;cursor:pointer}
pre{background:#f6f4ef;padding:8px 10px;border-radius:6px;white-space:pre-wrap;font-size:12.5px;margin:6px 0 0} .note{color:var(--mut);font-size:13px}
</style></head><body><main>
<h1>Conn Live voice casting</h1>
<p class=sub>B226 · ${new Date().toISOString().slice(0, 10)} · ${takes.filter((t) => t.file).length} clips, rendered through the room's own speech path · loudness-matched to -18 LUFS · spend $${spend}</p>
<h2>1. Pick a voice per role</h2>
<p class=note>Three candidates per role per model, letters shuffled. Pick one per row (kept in this tab), reveal the names when you like. Your picks become the config at the bottom. First audio: ${firsts}.</p>
${groups}
<h2>2. Your picks</h2>
<p class=note>Paste into the room config's participants (each agent's <code>voice</code>), or hand it to the director.</p>
<pre id=out>(pick a voice in each row)</pre><button type=button id=copy>Copy</button>
<h2>3. The lines</h2>
<p class=note>Each line is written once, in the agents' one format; the room turns the tags into Gemini styles and events, or ElevenLabs tags. Nobody ever sees a tag: the right column is what the chat and transcript show.</p>
<table><thead><tr><th>Role</th><th>Written (TTS input)</th><th>Shown</th></tr></thead><tbody>${tagged}</tbody></table>
</main><script>
const KEY='voice-casting-b226';const saved=JSON.parse(localStorage.getItem(KEY)||'{}');
for(const [k,v] of Object.entries(saved)){const i=document.querySelector('input[name="'+CSS.escape(k)+'"][value="'+CSS.escape(v)+'"]');if(i)i.checked=true}
const render=()=>{const picks={};for(const i of document.querySelectorAll('input[type=radio]:checked')){const [role,model]=i.name.split('|');(picks[model]??={})[role]={voice:i.value,name:i.dataset.label}}
document.getElementById('out').textContent=Object.keys(picks).length?JSON.stringify(picks,null,2):'(pick a voice in each row)'};
document.addEventListener('change',(e)=>{if(e.target.type==='radio'){saved[e.target.name]=e.target.value;localStorage.setItem(KEY,JSON.stringify(saved));render()}});
for(const b of document.querySelectorAll('.rev'))b.onclick=()=>b.closest('.grp').classList.toggle('revealed');
document.getElementById('copy').onclick=()=>navigator.clipboard.writeText(document.getElementById('out').textContent);
render();
</script></body></html>`;
fs.writeFileSync(path.join(OUT, 'index.html'), html);
console.log(`spend $${spend}; page ${path.join(OUT, 'index.html')}`);
process.exit(takes.some((t) => t.error) ? 1 : 0);
