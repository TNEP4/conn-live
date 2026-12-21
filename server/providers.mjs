// Every outbound network call lives here, one function per provider (the privacy table in the README maps
// these). CONN_LIVE_FAKE_PROVIDERS=1 swaps them all for deterministic offline fakes (tests, demos).
import './legacy-env.mjs';
import { spawn } from 'node:child_process';
import { elevenlabsKey, geminiKey, openaiKey, secret } from './config.mjs';
import { ttsProvider } from './prices.mjs';
import { speechFor } from './speech.mjs';
import { err } from './store.mjs';

let fetchImpl = (...a) => globalThis.fetch(...a);
export const _setFetch = (f) => { fetchImpl = f || ((...a) => globalThis.fetch(...a)); }; // unit-test hook
const fake = () => process.env.CONN_LIVE_FAKE_PROVIDERS === '1';
const UA = { 'User-Agent': 'conn-live/1.0 (+local voice room)' };
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function call(url, { key, headers = {}, body, method = body ? 'POST' : 'GET', timeout = 30000, raw = false, what, signal }) {
  let r;
  try {
    r = await fetchImpl(url, { method, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
      headers: { ...UA, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined });
  } catch (e) { throw err(502, `${what}: ${e.name === 'TimeoutError' ? 'timed out' : e.name === 'AbortError' ? 'cancelled' : e.message}`); }
  if (!r.ok) { const t = await r.text().catch(() => ''); let m = t; try { const j = JSON.parse(t); m = j.error?.message || j.detail?.message || (typeof j.detail === 'string' ? j.detail : '') || t; } catch { /* text */ } throw err(502, `${what} failed (${r.status}): ${String(m).slice(0, 300)}`); }
  return raw ? r : r.json();
}
const needKey = (k, name) => { if (!k) throw err(500, `No ${name} key (set the env var, or a macOS keychain item with that service name)`); return k; };

// ---------- OpenAI Realtime: an ephemeral client secret with the session baked in (a voice, or live captions) ----------
/** The sessions the fake provider minted, newest last (tests read what a mint asked for) */
export const fakeMints = [];
export async function mintRealtime(session) {
  if (fake()) { fakeMints.push(session); if (fakeMints.length > 20) fakeMints.shift(); return { value: 'ek_fake', expires_at: Math.floor(Date.now() / 1000) + 60 }; }
  return call('https://api.openai.com/v1/realtime/client_secrets', { key: needKey(openaiKey(), 'OPENAI_API_KEY'), body: { session }, what: 'realtime key mint' });
}

// ---------- Gemini Live (B213): an ephemeral token with the whole session setup locked in ----------
// The browser opens BidiGenerateContentConstrained with it; it never sees the key. It may start `uses` sessions (the
// first, and resumptions after a GoAway) until `ttlMs`; every field of `setup` is locked (no field mask), and the
// browser may add only a resumption handle. -> { value: 'auth_tokens/...', expires_at (unix s) }
export async function mintGeminiToken(setup, { uses = 4, ttlMs = 65 * 60_000 } = {}) {
  const expires = new Date(Date.now() + ttlMs);
  if (fake()) { fakeMints.push({ gemini: setup, uses }); if (fakeMints.length > 20) fakeMints.shift(); return { value: 'auth_tokens/fake', expires_at: Math.floor(expires.getTime() / 1000) }; }
  const d = await call('https://generativelanguage.googleapis.com/v1alpha/auth_tokens', { headers: { 'x-goog-api-key': needKey(geminiKey(), 'GEMINI_API_KEY') }, what: 'Gemini Live token mint',
    body: { uses, expireTime: expires.toISOString(), newSessionExpireTime: expires.toISOString(), bidiGenerateContentSetup: setup } });
  if (!/^auth_tokens\//.test(String(d?.name || ''))) throw err(502, 'Gemini Live token mint returned no token');
  return { value: d.name, expires_at: Math.floor(expires.getTime() / 1000) };
}

// ---------- TTS: every agent's own voice (the director, named agents, the thin host) ----------
// B226: OpenAI shuts gpt-4o-mini-tts, tts-1 and tts-1-hd down on 6 Jan 2027. The default agent voice is Gemini 3.8
// Flash-Lite TTS (a blind test, 17 Dec: 4.75 of 5, first of seven); ElevenLabs v4 Turbo is the fast option (about
// 0.15 s to first audio against Gemini's 1.6 s). tts() dispatches on the model: `gemini-*-tts` Gemini TTS (streamed
// PCM, encoded to mp3 128 kbps here as it arrives, so the clip path, its .mp3 names and its 128 kbps duration maths are
// the same for every provider), `eleven_*` ElevenLabs (streaming mp3 44.1 kHz 128 kbps), anything else OpenAI. Agents
// write one format (inline [tags], server/speech.mjs speechFor) and each provider gets its own syntax.
export { ttsProvider };
export const DEFAULT_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
/** What the fake voice does (tests set it, then put it back): `pieces` buffers sent `gap_ms` apart; `fail_at`: the
 *  stream breaks before that piece. */
export const fakeSpeech = { pieces: [Buffer.from('ID3fake-mp3')], gap_ms: 0, fail_at: null };
export const TTS_STALL_MS = 10_000; // once it talks: this long with no new audio and the line is given up
const OPENAI_TTS_VOICES = new Set(['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar']);
const ELEVEN_ID = /^[A-Za-z0-9]{20}$/;
/** B226: the maintainers' casting picks (17 Dec), used when tts() is called without a room's cast (server/voice-match.mjs
 *  casts every agent of a room from server/voices.json, and these are its favorites). Keys: participant ids or names. */
export const AGENT_VOICES = {
  google: { claude: 'en-us-elio', director: 'en-us-elio', codex: 'en-us-techagent-4', host: 'erinome', voice: 'erinome', conn: 'erinome' },
  elevenlabs: { claude: 'iP95p4xoKVk53GoZ742B', director: 'iP95p4xoKVk53GoZ742B', codex: 'pqHfZKP75CvOlQylNhV4', host: 'SAz9YHcvj6GT2YYXdXww', voice: 'SAz9YHcvj6GT2YYXdXww', conn: 'SAz9YHcvj6GT2YYXdXww' },
};
export const ELEVEN_VOICES = AGENT_VOICES.elevenlabs;
/** The voice a provider can take: its own kind of voice as given, else the agent's cast voice (by id, then name), else
 *  Claude's. `who`: [id, name] (or one of them). */
export function ttsVoice(model, voice, who = []) {
  const v = String(voice || '').trim(); const provider = ttsProvider(model);
  const cast = (map) => [].concat(who).map((w) => map[String(w || '').toLowerCase()]).find(Boolean) || map.claude;
  if (provider === 'elevenlabs') return ELEVEN_ID.test(v) ? v : cast(AGENT_VOICES.elevenlabs);
  if (provider === 'google') return v && !ELEVEN_ID.test(v) && !OPENAI_TTS_VOICES.has(v.toLowerCase()) ? v : cast(AGENT_VOICES.google);
  return OPENAI_TTS_VOICES.has(v.toLowerCase()) ? v : 'cedar';
}
/** The model a line is rendered with: the agent's, else the default (Gemini Flash-Lite). Without a Gemini key a Gemini
 *  model falls back to ElevenLabs v4 Turbo when that key exists, else to OpenAI (until it shuts down). */
export function ttsModelOf(model) {
  const m = model || DEFAULT_TTS_MODEL;
  if (ttsProvider(m) === 'google' && !geminiKey() && !fake()) return elevenlabsKey() ? 'eleven_v4_turbo' : 'gpt-4o-mini-tts';
  return m;
}
/** The speech providers a room will really use (for doctor): every agent with a voice that speaks, and a thin host,
 *  each through ttsModelOf (the default model, the key fallbacks), as renderLine resolves them. */
export function speechProviders(config) {
  const voices = config.participants.filter((p) => p.kind === 'voice'); const h = voices.find((p) => p.role === 'host') || voices[0];
  const speakers = config.participants.filter((p) => (p.kind === 'agent' && p.voice && p.speak_aloud !== false) || (p === h && config.host?.mode === 'thin'));
  return [...new Set(speakers.map((p) => ttsProvider(ttsModelOf(p.tts_model))))];
}
/** What a provider is sent for a line: { provider, text (what is billed and spoken), segments? (Gemini), instructions? } */
export function ttsInput({ text, model, tag, instructions, pronounce }) {
  const provider = ttsProvider(model);
  return { provider, ...speechFor(provider, text, { tag, instructions, pronounce }) };
}

/** `onChunk(bytes)`: each piece of the mp3 as it arrives (B66: it is played from the first one). -> the whole mp3.
 *  `tag`: the agent's default delivery (tts_tag); `who`: [id, name], for its cast voice; `pronounce`: respellings. */
export async function tts({ text, model, voice, instructions, tag, who, pronounce, signal, onChunk = () => {}, stall_ms = TTS_STALL_MS }) {
  const chunks = []; const take = (b) => { if (b.length) { chunks.push(b); onChunk(b); } };
  if (fake()) {
    const { pieces, gap_ms, fail_at } = fakeSpeech;
    for (const [i, b] of pieces.entries()) {
      if (i && gap_ms) await new Promise((r) => setTimeout(r, gap_ms));
      if (signal?.aborted) throw err(502, 'TTS: cancelled');
      if (i === fail_at) throw err(502, 'TTS: the stream broke (fake)');
      take(b);
    }
    return Buffer.concat(chunks);
  }
  const m = ttsModelOf(model);
  const input = ttsInput({ text, model: m, tag, instructions, pronounce });
  const v = ttsVoice(m, voice, who);
  // 30 s to the first audio, then only a silence ends it: a long line that is already being heard is not cut at 30 s
  const stall = new AbortController(); let timer;
  const wait = (ms) => { clearTimeout(timer); timer = setTimeout(() => stall.abort(new DOMException('no audio came', 'TimeoutError')), ms); };
  wait(30_000);
  const sig = signal ? AbortSignal.any([signal, stall.signal]) : stall.signal;
  const broke = (e) => err(502, `TTS: ${e.name === 'TimeoutError' ? 'timed out' : e.name === 'AbortError' ? 'cancelled' : e.message}`);
  try {
    if (input.provider === 'google') await geminiSpeech({ model: m, voice: v, input, signal: sig, take, tick: () => wait(stall_ms), broke });
    else {
      const r = input.provider === 'elevenlabs'
        ? await call(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(v)}/stream?output_format=mp3_44100_128`, { headers: { 'xi-api-key': needKey(elevenlabsKey(), 'ELEVENLABS_API_KEY') },
          raw: true, what: 'TTS (ElevenLabs)', timeout: 180_000, signal: sig, body: { text: input.text, model_id: m } })
        : await call('https://api.openai.com/v1/audio/speech', { key: needKey(openaiKey(), 'OPENAI_API_KEY'), raw: true, what: 'TTS', timeout: 180_000, signal: sig,
          body: { model: m, voice: v, input: input.text, response_format: 'mp3', ...(input.instructions ? { instructions: input.instructions } : {}) } });
      try { for await (const b of r.body) { wait(stall_ms); take(Buffer.from(b)); } } catch (e) { throw broke(e); }
    }
  } finally { clearTimeout(timer); }
  if (!chunks.length) throw err(502, 'TTS returned no audio');
  return Buffer.concat(chunks);
}

// Gemini TTS streams 24 kHz 16-bit mono PCM. The clip path serves mp3 (names, Content-Type, 128 kbps durations), so the
// PCM is encoded to mp3 here as it arrives (ffmpeg, libmp3lame 128 kbps): a WAV would need its length up front, or a
// second duration rule and Content-Type for every clip. Swappable for tests.
const GEMINI_RATE = 24000;
// An encoder: { ready (resolves once it runs, rejects when it cannot start), done (rejects when it fails), write(pcm),
// end() -> done, kill() }
let mp3Encoder = (onData) => {
  const bin = process.env.CONN_LIVE_FFMPEG || 'ffmpeg';
  const p = spawn(bin, ['-hide_banner', '-loglevel', 'error', '-f', 's16le', '-ar', String(GEMINI_RATE), '-ac', '1', '-i', 'pipe:0',
    '-codec:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100', '-f', 'mp3', '-flush_packets', '1', 'pipe:1'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = ''; p.stderr.on('data', (d) => { stderr = (stderr + d).slice(-400); });
  p.stdout.on('data', (b) => onData(Buffer.from(b)));
  const failed = (e) => (e.code === 'ENOENT' ? err(500, 'Gemini TTS needs ffmpeg on the PATH to encode its audio (brew install ffmpeg), or set CONN_LIVE_FFMPEG') : e);
  const ready = new Promise((resolve, reject) => { p.once('spawn', resolve); p.once('error', (e) => reject(failed(e))); });
  const done = new Promise((resolve, reject) => {
    p.on('error', (e) => reject(failed(e)));
    p.on('close', (code, sig) => (code === 0 ? resolve() : reject(err(502, `TTS (Gemini): the mp3 encoder failed (${code ?? sig}): ${stderr.trim()}`))));
  });
  ready.catch(() => {}); done.catch(() => {});
  p.stdin.on('error', () => {}); // a killed encoder: its close says why
  return { ready, done, write: (pcm) => p.stdin.write(pcm), end: () => { p.stdin.end(); return done; }, kill: () => p.kill('SIGKILL') };
};
export const _setMp3Encoder = (f) => { const was = mp3Encoder; mp3Encoder = f || was; return was; }; // unit-test hook
/** The Gemini request for a line: one text item per segment, each with its own `style` (its prompting guide: "if
 *  emotion shifts mid-dialogue, split into separate turns with their own style"), all in one streamed answer. */
export const geminiBody = (model, voice, input) => ({ model, stream: true, response_format: { type: 'audio' }, generation_config: { speech_config: [{ voice }] },
  input: [{ type: 'user_input', content: (input.segments?.length ? input.segments : [{ text: input.text }]).map((g) => ({ type: 'text', text: g.text, ...(g.style ? { annotations: [{ type: 'speech_metadata', style: g.style }] } : {}) })) }] });
/** Gemini's SSE events from a streamed body, whatever the network chunking (a CRLF split across two chunks included).
 *  `signal`: aborting it cancels the body, whatever the transport does with its own signal. */
export async function* sseEvents(body, signal) {
  const dec = new TextDecoder(); let buf = '';
  const parse = (block) => {
    const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
    if (!data || data === '[DONE]') return null;
    try { return JSON.parse(data); } catch { return null; }
  };
  const reader = body.getReader();
  const cancel = () => reader.cancel(signal.reason).catch(() => {});
  if (signal) { if (signal.aborted) cancel(); else signal.addEventListener('abort', cancel, { once: true }); }
  try {
  for (;;) {
    const { done, value: c } = await reader.read();
    if (done) break;
    if (signal?.aborted) throw signal.reason;
    buf = (buf + dec.decode(c, { stream: true })).replace(/\r\n?/g, (m, off, all) => (m === '\r' && off === all.length - 1 ? '\r' : '\n')); // a lone \r at the end may be half a CRLF
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) { const e = parse(buf.slice(0, i)); buf = buf.slice(i + 2); if (e) yield e; }
  }
  } finally { signal?.removeEventListener('abort', cancel); reader.releaseLock(); }
  if (signal?.aborted) throw signal.reason;
  buf = (buf + dec.decode()).replace(/\r\n?/g, '\n').trim();
  if (buf) { const e = parse(buf); if (e) yield e; }
}
async function geminiSpeech({ model, voice, input, signal, take, tick, broke }) {
  const key = needKey(geminiKey(), 'GEMINI_API_KEY');
  // B226 review: the encoder's output is held until real audio has gone in (an empty stream never publishes its
  // header as a clip); it starts before the request (off the first audio's path) and must be running before anything
  // billable is asked for; if it dies mid-line, the request is cancelled at once
  let audio = false; const held = [];
  const enc = mp3Encoder((b) => { if (!audio) { held.push(b); return; } tick(); take(b); });
  const ac = new AbortController(); const both = AbortSignal.any([signal, ac.signal]);
  const stop = () => enc.kill?.(); both.addEventListener('abort', stop, { once: true });
  let encFail = null;
  enc.done?.catch((e) => { if (signal.aborted) return; encFail = e; ac.abort(e); }); // (killed because the line was cancelled: not a failure)
  try {
    await enc.ready;
    const r = await call('https://generativelanguage.googleapis.com/v1beta/interactions', { headers: { 'x-goog-api-key': key }, raw: true, what: 'TTS (Gemini)', timeout: 180_000, signal: both, body: geminiBody(model, voice, input) });
    try {
      for await (const e of sseEvents(r.body, both)) {
        if (e.event_type === 'error' || e.error) throw err(502, `TTS (Gemini): ${String(e.error?.message || JSON.stringify(e)).slice(0, 300)}`);
        if (e.event_type === 'step.delta' && e.delta?.data) {
          const pcm = Buffer.from(e.delta.data, 'base64'); if (!pcm.length) continue;
          tick(); enc.write(pcm);
          if (!audio) { audio = true; for (const b of held.splice(0)) { tick(); take(b); } }
        }
      }
    } catch (e) { if (encFail) throw encFail; throw e.status ? e : broke(e); }
    if (!audio) throw err(502, 'TTS (Gemini): the stream had no audio');
    await enc.end();
  } catch (e) { stop(); throw encFail || e; } finally { both.removeEventListener('abort', stop); }
}

// ---------- quick search: { answer, sources: [{ title, url }] } ----------
export async function quickSearch({ provider = 'openai', model, query }) {
  if (fake()) return { answer: `Fake answer for: ${query}`, sources: [{ title: 'Example source', url: 'https://example.com/source' }], provider: 'fake' };
  if (provider === 'exa') {
    const d = await call('https://api.exa.ai/search', { headers: { 'x-api-key': needKey(secret('EXA_API_KEY'), 'EXA_API_KEY') }, timeout: 8000, what: 'Exa search',
      body: { query, type: 'fast', numResults: 5, contents: { highlights: { maxCharacters: 600 } } } });
    const res = d.results || [];
    return { answer: res.slice(0, 3).map((x) => (x.highlights || [])[0]).filter(Boolean).join(' ... ') || '(no answer)', sources: res.map((x) => ({ title: x.title || x.url, url: x.url })), provider };
  }
  const d = await call('https://api.openai.com/v1/responses', { key: needKey(openaiKey(), 'OPENAI_API_KEY'), timeout: 30000, what: 'OpenAI web search',
    body: { model: model || 'gpt-6-luna', tools: [{ type: 'web_search' }], tool_choice: 'auto', max_output_tokens: 600,
      instructions: 'Answer in at most three short plain sentences a voice agent can say aloud. Lead with the fact. Cite sources. Say plainly when unsure.',
      input: query } });
  const texts = []; const sources = [];
  for (const o of d.output || []) for (const c of o.content || []) if (c.type === 'output_text') {
    texts.push(c.text);
    for (const a of c.annotations || []) if (a.type === 'url_citation' && !sources.some((s) => s.url === a.url)) sources.push({ title: a.title || a.url, url: a.url });
  }
  return { answer: (texts.join('\n').trim() || d.output_text || '(no answer)').replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, ''), sources, provider: 'openai' };
}

// read a response body incrementally; null (and the download aborted) past max bytes, whatever Content-Length said
export const IMAGE_MAX = 8e6;
export async function readCapped(r, max) {
  const chunks = []; let n = 0;
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    n += value.length;
    if (n > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
}

// ---------- Openverse: CC-licensed images with attribution ----------
export async function openverse(query) {
  if (fake()) return { bytes: PNG_1PX, ext: 'png', meta: { title: `Fake image for ${query}`, creator: 'Test', license: 'cc0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/', source: 'https://example.com/image', attribution: '"Fake" by Test is marked with CC0 1.0.', provider: 'openverse' } };
  const d = await call(`https://api.openverse.org/v1/images/?${new URLSearchParams({ q: query, license_type: 'commercial', page_size: '5', mature: 'false' })}`, { timeout: 10000, what: 'Openverse search' });
  for (const x of d.results || []) {
    try {
      const r = await call(x.url, { raw: true, timeout: 12000, what: 'image download' });
      const type = r.headers.get('content-type') || '';
      if (!/^image\/(png|jpe?g|gif|webp)/.test(type) || Number(r.headers.get('content-length') || 0) > IMAGE_MAX) { r.body?.cancel().catch(() => {}); continue; }
      const bytes = await readCapped(r, IMAGE_MAX); if (!bytes) continue;
      return { bytes, ext: type.split('/')[1].replace('jpeg', 'jpg').split(';')[0],
        meta: { title: x.title, creator: x.creator, license: `${x.license} ${x.license_version || ''}`.trim(), license_url: x.license_url, source: x.foreign_landing_url, attribution: x.attribution, provider: 'openverse' } };
    } catch { /* next result */ }
  }
  throw err(404, `no openly licensed image found for "${query}"`);
}

// ---------- reading an image the human shared (dogfood #4, #18): its text and the questions it asks ----------
export const READING_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['kind', 'title', 'summary', 'text', 'questions'],
  properties: {
    kind: { type: 'string', enum: ['questions', 'text', 'other'], description: 'questions: a form, survey, review or interview asking the reader things; text: mostly other text; other: a photo, chart or drawing' },
    title: { type: 'string', description: 'A short title for what the image is, under 8 words' },
    summary: { type: 'string', description: 'One plain sentence on what it shows' },
    text: { type: 'string', description: 'All visible text, verbatim, in reading order; empty if none' },
    questions: { type: 'array', items: { type: 'string' }, description: 'Each question or prompt the reader is asked to answer, verbatim, in order (with its section name as a prefix only if the form groups them); empty if none' },
  },
};
const READ_PROMPT = 'You read one image a person shared during a live conversation, so the other participants know what is in it. Transcribe the visible text exactly (keep wording, do not summarise or fix it). If the image asks the reader questions (a form, survey, self-review, interview guide, exam), list every question or prompt verbatim, in order; a prompt with sub-questions is one item containing them. Ignore browser chrome, buttons and navigation. Never invent text you cannot see; mark unreadable parts with [unreadable].';
const fakeReading = (bytes) => {
  const m = bytes.toString('latin1').match(/FAKE-(QUESTIONS|TEXT):([^\0]*)$/);
  if (!m) return { kind: 'other', title: 'A picture', summary: 'A small test picture.', text: '', questions: [] };
  const parts = m[2].split('|').map((x) => x.trim()).filter(Boolean);
  return m[1] === 'QUESTIONS' ? { kind: 'questions', title: 'Review questions', summary: `A form with ${parts.length} questions.`, text: parts.join('\n'), questions: parts }
    : { kind: 'text', title: 'Some text', summary: 'A note.', text: parts.join('\n'), questions: [] };
};
export async function readImage({ bytes, mime, model, signal }) {
  if (fake()) {
    if (bytes.toString('latin1').includes('FAKE-FAIL')) throw err(502, 'image reading failed (fake)');
    return { ...fakeReading(bytes), usage: { input_tokens: 0, output_tokens: 0 }, model: 'fake' };
  }
  const d = await call('https://api.openai.com/v1/responses', { key: needKey(openaiKey(), 'OPENAI_API_KEY'), timeout: 60000, what: 'image reading', signal,
    body: { model: model || 'gpt-6-luna', max_output_tokens: 6000, instructions: READ_PROMPT,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'Read this image.' }, { type: 'input_image', image_url: `data:${mime};base64,${bytes.toString('base64')}`, detail: 'high' }] }],
      text: { format: { type: 'json_schema', name: 'image_reading', strict: true, schema: READING_SCHEMA } } } });
  const out = d.output_text || (d.output || []).flatMap((o) => o.content || []).filter((c) => c.type === 'output_text').map((c) => c.text).join('');
  let r;
  try { r = JSON.parse(out); } catch { throw err(502, `image reading returned no JSON${d.status && d.status !== 'completed' ? ` (${d.status}${d.incomplete_details?.reason ? `: ${d.incomplete_details.reason}` : ''})` : ''}`); }
  const strs = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);
  return { kind: ['questions', 'text', 'other'].includes(r.kind) ? r.kind : 'other', title: String(r.title || '').slice(0, 200), summary: String(r.summary || '').slice(0, 500),
    text: String(r.text || '').slice(0, 6000), questions: strs(r.questions).slice(0, 60).map((q) => q.slice(0, 1000)), usage: d.usage || null, model: d.model || model };
}

// ---------- Quiver Arrow: text to SVG ----------
export async function quiverSvg({ prompt, model, signal }) {
  if (fake()) return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
  const d = await call('https://api.quiver.ai/v1/svgs/generations', { key: needKey(secret('QUIVERAI_API_KEY'), 'QUIVERAI_API_KEY'), timeout: 120000, what: 'Quiver', signal,
    body: { model: model || 'arrow-2', prompt, n: 1 } });
  const svg = d.data?.[0]?.svg || findString(d, (s) => /<svg[\s>]/i.test(s)); // { data: [{ svg, mime_type }] }
  if (!svg) throw err(502, 'Quiver returned no SVG');
  return svg.slice(svg.search(/<svg[\s>]/i));
}
const findString = (o, test) => { if (typeof o === 'string') return test(o) ? o : null; if (o && typeof o === 'object') for (const v of Object.values(o)) { const f = findString(v, test); if (f) return f; } return null; };

// ---------- image generation: OpenAI gpt-image or Gemini ("Nano Banana") ----------
export { geminiKey };
export function imageProvider(cfg = {}) { return cfg.provider === 'auto' || !cfg.provider ? (geminiKey() ? 'gemini' : 'openai') : cfg.provider; }
const SIZES = { square: '1024x1024', landscape: '1536x1024', portrait: '1024x1536' };
const RATIOS = { square: '1:1', landscape: '16:9', portrait: '9:16' };
export async function generateImage({ prompt, aspect = 'square', style, cfg = {}, signal }) {
  const provider = imageProvider(cfg);
  const text = style ? `${prompt}. Style: ${style}.` : prompt;
  if (fake()) return { bytes: PNG_1PX, ext: 'png', provider: 'fake', model: 'fake' };
  if (provider === 'gemini') {
    const model = cfg.gemini_model || 'gemini-3.1-flash-image';
    const d = await call(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { headers: { 'x-goog-api-key': needKey(geminiKey(), 'GEMINI_API_KEY') }, timeout: 120000, what: 'Gemini image', signal,
      body: { contents: [{ parts: [{ text }] }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: RATIOS[aspect] || '1:1' } } } });
    const part = (d.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData?.data || p.inline_data?.data);
    const inline = part?.inlineData || part?.inline_data;
    if (!inline) throw err(502, `Gemini returned no image${d.promptFeedback?.blockReason ? ` (${d.promptFeedback.blockReason})` : ''}`);
    return { bytes: Buffer.from(inline.data, 'base64'), ext: /jpe?g/.test(inline.mimeType || inline.mime_type || '') ? 'jpg' : 'png', provider, model };
  }
  const model = cfg.openai_model || 'gpt-image-2';
  const d = await call('https://api.openai.com/v1/images/generations', { key: needKey(openaiKey(), 'OPENAI_API_KEY'), timeout: 180000, what: 'OpenAI image', signal,
    body: { model, prompt: text, size: SIZES[aspect] || SIZES.square, quality: cfg.quality || 'low', n: 1 } });
  const b64 = d.data?.[0]?.b64_json;
  if (!b64) throw err(502, 'OpenAI returned no image');
  return { bytes: Buffer.from(b64, 'base64'), ext: 'png', provider, model };
}
