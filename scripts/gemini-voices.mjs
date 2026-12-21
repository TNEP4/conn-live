#!/usr/bin/env node
// B232 (S17, Test 5): the Gemini voice library, cached for Conn's voice picker on gemini-live-1. The Live API takes any
// prebuilt voice of this list (GET v1beta/voices?type=prebuilt, paginated: 2,000+ voices); the committed file keeps the
// English ones (en-*), with the fields the picker, the avatars and the matcher read. Re-run when Google adds voices.
//
//   node scripts/gemini-voices.mjs [--all] [--from <saved.json> ...]
//   node scripts/gemini-voices.mjs --probe <voice> [--model gemini-live-1]
//
// --probe opens one real Live session with that voice, asks for a short spoken line and reports whether the setup was
// accepted and audio came back (about $0.001). It is how Conn's default on gemini-live-1 was checked.
//
// The key: GEMINI_API_KEY, else the macOS keychain (security find-generic-password -s GEMINI_API_KEY -w), read in this
// process only and never printed. --from reads saved pages instead of calling the API. --all keeps every language.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'app/src/lib/gemini-voices.json');
const args = process.argv.slice(2);
const all = args.includes('--all');
const from = args.flatMap((a, i) => (args[i - 1] === '--from' ? [a] : []));

function key() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY;
  try { return execFileSync('security', ['find-generic-password', '-s', 'GEMINI_API_KEY', '-w'], { encoding: 'utf8' }).trim(); } catch { return ''; }
}

async function fetchAll() {
  const k = key();
  if (!k) throw new Error('no GEMINI_API_KEY (environment or keychain)');
  const voices = []; let token = '';
  for (let page = 0; page < 20; page++) {
    const url = new URL('https://generativelanguage.googleapis.com/v1beta/voices');
    url.searchParams.set('type', 'prebuilt'); url.searchParams.set('pageSize', '1000');
    if (token) url.searchParams.set('pageToken', token);
    const r = await fetch(url, { headers: { 'x-goog-api-key': k } });
    if (!r.ok) throw new Error(`voices: HTTP ${r.status}`);
    const d = await r.json();
    voices.push(...(d.voices || []));
    token = d.nextPageToken || d.next_page_token || '';
    if (!token) break;
  }
  return voices;
}

const probe = args[args.indexOf('--probe') + 1];
if (args.includes('--probe')) {
  const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'gemini-live-1';
  const k = key();
  if (!k || !probe) { console.error('usage: --probe <voice> (and a GEMINI_API_KEY)'); process.exit(2); }
  const ws = new WebSocket(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(k)}`);
  const result = await new Promise((resolve) => {
    let setup = false; let audio = 0; let said = '';
    const done = (why) => { try { ws.close(); } catch { /* closed */ } resolve({ voice: probe, model, setup, audio_bytes: audio, transcript: said.trim(), end: why }); };
    const timer = setTimeout(() => done('timeout'), 20000);
    ws.onopen = () => ws.send(JSON.stringify({ setup: { model: `models/${model}`, generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: probe } } } }, outputAudioTranscription: {} } }));
    ws.onmessage = async (e) => {
      const d = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(await e.data.arrayBuffer()).toString('utf8'));
      if (d.setupComplete) { setup = true; ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: 'Say, in one short sentence: hello, I am Conn.' }] }], turnComplete: true } })); }
      for (const p of d.serverContent?.modelTurn?.parts || []) if (p.inlineData?.data) audio += Buffer.from(p.inlineData.data, 'base64').length;
      if (d.serverContent?.outputTranscription?.text) said += d.serverContent.outputTranscription.text;
      if (d.serverContent?.turnComplete) { clearTimeout(timer); done('turn complete'); }
    };
    ws.onclose = (e) => { clearTimeout(timer); done(`closed ${e.code}${e.reason ? `: ${e.reason.slice(0, 160)}` : ''}`); };
    ws.onerror = () => {};
  });
  console.log(JSON.stringify(result));
  process.exit(result.setup && result.audio_bytes > 0 ? 0 : 1);
}

const raw = from.length ? from.flatMap((f) => JSON.parse(fs.readFileSync(f, 'utf8')).voices || []) : await fetchAll();
const seen = new Set();
const voices = raw
  .filter((v) => v.id && !seen.has(v.id) && seen.add(v.id))
  .filter((v) => all || /^en(-|$)/i.test(v.language_code || ''))
  .map((v) => ({ id: v.id, name: v.display_name || v.id, language: v.language_code || '', accent: v.accent || '', persona: v.persona || '', context: v.context || '', gender: v.gender || '', pitch: v.pitch || '', description: v.description || '' }))
  .sort((a, b) => a.language.localeCompare(b.language) || a.persona.localeCompare(b.persona) || a.name.localeCompare(b.name, 'en', { numeric: true }));
const out = { _about: `Gemini prebuilt voices (GET v1beta/voices?type=prebuilt), read ${new Date().toISOString().slice(0, 10)} by scripts/gemini-voices.mjs: ${all ? 'every language' : 'English only'}, ${voices.length} of ${raw.length}. Conn's voice picker on gemini-live-1 lists these (app/src/lib/voice-catalog.ts loads it on demand; the server reads it for the matcher next).`, voices };
fs.writeFileSync(OUT, `${JSON.stringify(out, null, 0).replace(/\},\{/g, '},\n{')}\n`);
console.log(`${path.relative(ROOT, OUT)}: ${voices.length} voices (of ${raw.length})`);
