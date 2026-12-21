// The usage ledger's price table (contract v1.11): USD per 1M tokens (per minute for audio billed by duration), one row
// per model, each with where the number came from and when it was read. List prices: a subscription (Claude Code on a
// Max plan, Codex on a ChatGPT plan, Antigravity on a Google plan) is shown at its API-equivalent cost.
// The room's live estimators read their rows from here too (server/realtime.mjs PRICES and TRANSCRIBE_PRICES,
// server/thin-host.mjs OPENAI_PRICES re-export these), so there is one number per model. No imports: no cycles.

const OPENAI = 'https://developers.openai.com/api/docs/pricing';
const ANTHROPIC = 'https://platform.claude.com/docs/en/about-claude/pricing';
const GOOGLE = 'https://ai.google.dev/gemini-api/docs/pricing';
const ELEVENLABS = 'https://elevenlabs.io/pricing/api';

// OpenAI realtime, USD per 1M tokens (list prices, read 2026-12-07); the mini tier is matched by name
export const REALTIME_PRICES = {
  full: { text_in: 4, cached: 0.4, audio_in: 32, text_out: 24, audio_out: 64 },
  mini: { text_in: 0.6, cached: 0.06, audio_in: 10, text_out: 2.4, audio_out: 20 },
};
const RT_PRICES = REALTIME_PRICES;
// B213: Gemini Live 1 as the host voice, USD per 1M tokens (aistudio.google.com/docs/models/gemini-live-1, read
// 2026-12-17): audio $3 in, $12 out; text $0.75 in, $4.50 out (thinking bills as text out); implicit cache 95% off
export const GEMINI_LIVE_PRICES = { text_in: 0.75, cached: 0.0375, cached_audio: 0.15, audio_in: 3, text_out: 4.5, audio_out: 12 };
/** the realtime price row for a host voice's model */
export const realtimePrices = (model = '') => (/^gemini-live/i.test(model) ? GEMINI_LIVE_PRICES : /mini/.test(model) ? RT_PRICES.mini : RT_PRICES.full);
// Speech-to-text list prices (read 2026-12-07): USD per minute of audio, and per 1M tokens for the models that report
// token usage. Matched by name prefix (dated snapshots included).
export const TRANSCRIBE_PRICES = {
  'gpt-live-transcribe': { per_min: 0.017 }, 'gpt-realtime-whisper': { per_min: 0.017 }, 'gpt-transcribe': { per_min: 0.0045 },
  'gpt-4o-mini-transcribe': { per_min: 0.003, in: 1.25, out: 5 }, 'gpt-4o-transcribe': { per_min: 0.006, in: 2.5, out: 10 }, 'whisper-1': { per_min: 0.006 },
};
// OpenAI text models, per 1M tokens: input, cached input, output (read 2026-12-10)
export const OPENAI_PRICES = {
  'gpt-6-luna': [0.10, 0.01, 0.50], 'gpt-5.4-nano': [0.20, 0.02, 1.25], 'gpt-5.6-luna': [0.20, 0.02, 1.20],
  'gpt-5-nano': [0.05, 0.005, 0.40], 'gpt-5.4-mini': [0.75, 0.075, 4.50], 'gpt-6.1-terra': [1.00, 0.05, 5.00], 'gpt-4.1-mini': [0.40, 0.10, 1.60],
};

// in: uncached input, cached: cache read, write5m / write1h: cache write, out: output (reasoning included)
// audio_in / audio_out: realtime audio tokens; per_min: transcription or speech billed by the minute
export const MODEL_PRICES = {
  // Anthropic (checked against Claude Code's own total_cost_usd on the 9-10 Dec jobs: equal to the cent)
  'claude-fable-5-2': { in: 8, cached: 0.2, write5m: 10, write1h: 16, out: 40, source: ANTHROPIC, read: '2026-12-10' },
  'claude-opus-5-5': { in: 4, cached: 0.2, write5m: 5, write1h: 8, out: 20, source: ANTHROPIC, read: '2026-12-10' },
  'claude-sonnet-5-5': { in: 2, cached: 0.1, write5m: 2.5, write1h: 4, out: 10, source: ANTHROPIC, read: '2026-12-10' },
  'claude-haiku-5-5': { in: 0.1, cached: 0.01, write5m: 0.125, write1h: 0.2, out: 0.5, source: ANTHROPIC, read: '2026-12-10' },
  // Google: the standard paid tier; thinking tokens bill as output. Read from third-party trackers that agree, Google's
  // own page not reached (verify there)
  'gemini-4-neon': { in: 3, cached: 0.15, out: 15, source: GOOGLE, read: '2026-12-10', note: 'third-party trackers; verify on Google\'s page' },
  // Gemini Live 1, the host voice (B213)
  'gemini-live': { in: GEMINI_LIVE_PRICES.text_in, cached: GEMINI_LIVE_PRICES.cached, audio_in: GEMINI_LIVE_PRICES.audio_in, out: GEMINI_LIVE_PRICES.text_out, audio_out: GEMINI_LIVE_PRICES.audio_out, source: 'https://aistudio.google.com/docs/models/gemini-live-1', read: '2026-12-17' },
  // OpenAI realtime host (the room's own table, server/realtime.mjs)
  'gpt-realtime': { in: RT_PRICES.full.text_in, cached: RT_PRICES.full.cached, audio_in: RT_PRICES.full.audio_in, out: RT_PRICES.full.text_out, audio_out: RT_PRICES.full.audio_out, source: OPENAI, read: '2026-12-07' },
  'gpt-realtime-mini': { in: RT_PRICES.mini.text_in, cached: RT_PRICES.mini.cached, audio_in: RT_PRICES.mini.audio_in, out: RT_PRICES.mini.text_out, audio_out: RT_PRICES.mini.audio_out, source: OPENAI, read: '2026-12-07' },
  // OpenAI speech: gpt-4o-mini-tts bills text in and audio out; about $0.015 a minute of speech. Shuts down 6 Jan 2027 (B226)
  'gpt-4o-mini-tts': { in: 0.6, out: 12, per_min: 0.015, source: OPENAI, read: '2026-12-10' },
  // B226: ElevenLabs bills every character sent, audio tags included (USD per 1k characters, list price, read 2026-12-17)
  eleven_v4_turbo: { per_1k_chars: 0.04, source: ELEVENLABS, read: '2026-12-17' },
  eleven_v4: { per_1k_chars: 0.08, source: ELEVENLABS, read: '2026-12-17' },
  eleven_flash_v2_5: { per_1k_chars: 0.04, source: ELEVENLABS, read: '2026-12-17' },
  eleven_: { per_1k_chars: 0.08, source: ELEVENLABS, read: '2026-12-17', note: 'an ElevenLabs model not in this table: priced as eleven_v4' },
  // B226: Gemini TTS bills text in and audio out (25 audio tokens a second), per 1M tokens; both double on 1 Jan 2027
  'gemini-3.8-flash-tts': { in: 0.5, audio_out: 9, audio_tokens_per_s: 25, from: { '2027-01-01': { in: 1, audio_out: 18 } }, source: GOOGLE, read: '2026-12-17' },
  'gemini-3.8-flash-lite-tts': { in: 0.5, audio_out: 6, audio_tokens_per_s: 25, from: { '2027-01-01': { in: 1, audio_out: 12 } }, source: GOOGLE, read: '2026-12-17' },
  // OpenAI text (the thin host, image reading, quick search): server/thin-host.mjs OPENAI_PRICES
  ...Object.fromEntries(Object.entries(OPENAI_PRICES).map(([m, [i, c, o]]) => [m, { in: i, cached: c, out: o, source: OPENAI, read: '2026-12-10' }])),
  // transcription (per minute; some also per token): server/realtime.mjs TRANSCRIBE_PRICES
  ...Object.fromEntries(Object.entries(TRANSCRIBE_PRICES).map(([m, p]) => [m, { ...p, source: OPENAI, read: '2026-12-07' }])),
};

/** The price row for a model name: exact, then the longest known prefix ("claude-opus-5-5[1m]", "gemini-4-neon-high",
 *  "gpt-realtime-2.1" -> gpt-realtime). null when unknown: the ledger then keeps the tokens and leaves cost null. */
export function priceOf(model) {
  const m = String(model || '').toLowerCase().replace(/\[.*\]$/, '');
  if (!m) return null;
  if (MODEL_PRICES[m]) return { model: m, ...MODEL_PRICES[m] };
  const k = Object.keys(MODEL_PRICES).sort((a, b) => b.length - a.length).find((x) => m.startsWith(x));
  if (k) return { model: k, ...MODEL_PRICES[k] };
  if (/^gpt-realtime/.test(m)) return { model: 'gpt-realtime', ...MODEL_PRICES[/mini/.test(m) ? 'gpt-realtime-mini' : 'gpt-realtime'] };
  return null;
}

/** USD for one record's tokens: { input_uncached, input_cached, cache_write, cache_write_1h?, output, audio_in, audio_out }.
 *  input_uncached and output include their audio parts; audio is priced at the audio rate. null when the model is unknown. */
export function costOfTokens(model, r) {
  const p = priceOf(model);
  if (!p) return null;
  const n = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
  const audioIn = n(r.audio_in); const audioOut = n(r.audio_out);
  const textIn = Math.max(0, n(r.input_uncached) - audioIn); const textOut = Math.max(0, n(r.output) - audioOut);
  const w1h = Math.min(n(r.cache_write_1h), n(r.cache_write)); const w5m = n(r.cache_write) - w1h;
  const usd = textIn * (p.in ?? 0) + audioIn * (p.audio_in ?? p.in ?? 0) + n(r.input_cached) * (p.cached ?? p.in ?? 0)
    + w5m * (p.write5m ?? p.in ?? 0) + w1h * (p.write1h ?? p.write5m ?? p.in ?? 0)
    + textOut * (p.out ?? 0) + audioOut * (p.audio_out ?? p.out ?? 0);
  return Math.round(usd) / 1e6; // to the micro-dollar
}

// ---------------------------------------------------------------- speech (B226)
/** Who renders a TTS model: `eleven_*` ElevenLabs, `gemini-*-tts` Google, anything else OpenAI. */
export const ttsProvider = (model = '') => (/^eleven_/i.test(String(model)) ? 'elevenlabs' : /^gemini-.*-tts$/i.test(String(model)) ? 'google' : 'openai');
/** USD for one rendered line: `chars` sent to the provider (ElevenLabs bills its audio tags as characters too), `seconds`
 *  of audio made, `at` the render time (a price row's `from` dates). OpenAI and Gemini: text tokens about chars / 4 at
 *  `in`, audio by the minute (OpenAI) or by audio token (Gemini). -> { usd, input_tokens, audio_tokens? } */
export function ttsCost(model, { chars = 0, seconds = 0, at = Date.now() } = {}) {
  const provider = ttsProvider(model);
  let p = priceOf(model) || (provider === 'elevenlabs' ? priceOf('eleven_') : priceOf('gpt-4o-mini-tts'));
  for (const [day, over] of Object.entries(p.from || {}).sort()) if (new Date(at).getTime() >= Date.parse(`${day}T00:00:00Z`)) p = { ...p, ...over };
  const input = Math.ceil(chars / 4);
  if (p.per_1k_chars != null) return { usd: round6((chars / 1000) * p.per_1k_chars), chars };
  if (p.audio_tokens_per_s) { const audio = Math.round(seconds * p.audio_tokens_per_s); return { usd: round6((input * (p.in || 0) + audio * (p.audio_out || 0)) / 1e6), input_tokens: input, audio_tokens: audio }; }
  return { usd: round6((input * (p.in || 0)) / 1e6 + (seconds / 60) * (p.per_min || 0)), input_tokens: input };
}
const round6 = (x) => Math.round(x * 1e6) / 1e6;
