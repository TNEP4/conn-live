// B213: Gemini Live 1 as the host voice. What the room server owns: which voices run on it, the session setup the
// ephemeral token locks (model, instructions, tools, voice, activity detection, context compression, resumption), and
// the price row. The browser speaks Bidi with that token (app/src/lib/voice/gemini.ts, gemini-link.ts); the long-lived
// key stays here (server/providers.mjs mintGeminiToken). No imports from the room: pure builders, tested offline.

/** The Live models a host may run on: turn-based, text turns mid-session, manual activity detection (probed 17 Dec).
 *  gemini-live-duplex-1 is not one: no text turns mid-session, no instruction update, no activity control. */
export const GEMINI_LIVE_MODELS = ['gemini-live-1'];
export const isGeminiVoice = (v) => /^gemini-/i.test(String(v?.model || ''));
export const GEMINI_WS_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained';
/** sessions one token may start: the first, and resumptions after a GoAway or a dropped connection. B277: a session
 *  is renewed whole (a new token) before its maximum duration, about every 8 minutes, so 4 is plenty */
export const GEMINI_TOKEN_USES = 4;
/** B232 (S17): Conn's voice on gemini-live-1 when its config names none Gemini has (Test 5's "marin"): Zephyr, the Live
 *  API's own default (its docs), so Conn sounds as it did in Tests 4 and 5. Checked with one live session (scripts/
 *  gemini-voices.mjs --probe zephyr: setup accepted, audio back; "marin" is refused with 1007). Any voice of the Gemini
 *  library works on Live 1, the en-* personas too (app/src/lib/gemini-voices.json, the picker's list). */
export const GEMINI_DEFAULT_VOICE = 'zephyr';
/** OpenAI's voice names (the participant default is marin): Gemini has its own, so these take GEMINI_DEFAULT_VOICE */
const OPENAI_VOICES = new Set(['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer', 'verse', 'marin', 'cedar']);

/** Who ends the human's turns: "hybrid" (the default since B215: an OpenAI transcription session finds the turns and
 *  the app asks for every reply, as for an OpenAI host) or "gemini" (native, opt-in: Gemini's own activity detection
 *  hears, answers and is cut by speech; no OpenAI key needed). Test 4 (17 Dec): native dropped the opening and three
 *  replies on false speech starts, and the room was "much better after we went to hybrid". A room with no OpenAI key
 *  and no `turns` runs native, the only mode it can. The voice's `turns`. */
export const GEMINI_TURNS = ['gemini', 'hybrid'];
export const geminiTurns = (v, { openai = true } = {}) => (v?.turns === 'gemini' || (v?.turns === undefined && !openai) ? 'gemini' : 'hybrid');
/** B216: the ears' own end of turn in a Gemini room (hybrid): plain silence, 600 ms (as host.thin_vad "server_vad").
 *  Test 4: low-eagerness semantic_vad closed short clear asks 1.7 to 2.7 s after he stopped (4 to 6.5 s turns); on the
 *  smoke's recorded speech it held "Quick question: how long should a first customer interview be?" 3.4 s, and high
 *  eagerness was no steadier (1.4 s there, 2.5 s on "Which agenda item is done?"). The detector only proposes an end
 *  here: the app's turn keeper judges the words (B96), an open thought still waits, and the activity Gemini hears stays
 *  open until the app asks for the reply, so a pause never splits what Gemini hears. Settings > Turn taking still
 *  switches the ears to semantic_vad at the eagerness chosen. */
export const GEMINI_EARS_VAD = { type: 'server_vad', silence_duration_ms: 600, prefix_padding_ms: 300 };
/** The ears' transcription session for a Gemini host, with its end of turn (B216) */
export const geminiEars = (session) => ({ ...session, audio: { ...session.audio, input: { ...session.audio.input, turn_detection: { ...GEMINI_EARS_VAD } } } });
/** native turns: the silence that ends one (Gemini's default is about 800 ms; under 200 splits sentences) */
export const SILENCE_MS = 350;
export const silenceOf = (v) => (Number.isInteger(v?.silence_ms) ? Math.max(200, Math.min(2000, v.silence_ms)) : SILENCE_MS);

/** Why this voice cannot run on Gemini Live (config validation), or null. */
export function geminiVoiceError(v, isHost) {
  if (v?.turns !== undefined && !GEMINI_TURNS.includes(v.turns)) return `voice "${v.id}" turns must be ${GEMINI_TURNS.join(' or ')}`;
  if (v?.silence_ms !== undefined && (!Number.isInteger(v.silence_ms) || v.silence_ms < 200 || v.silence_ms > 2000)) return `voice "${v.id}" silence_ms must be an integer from 200 to 2000`;
  if (!isGeminiVoice(v)) return null;
  if (!GEMINI_LIVE_MODELS.includes(v.model)) return `voice "${v.id}" model "${v.model}": Gemini voices run on ${GEMINI_LIVE_MODELS.join(', ')} (gemini-live-duplex-1 takes no text turns mid-session, so the director cannot steer it)`;
  if (!isHost) return `voice "${v.id}": Gemini Live runs as the host voice only (B213); other voices stay on gpt-realtime`;
  return null;
}

/** The room's voice tools (OpenAI function shape) as Gemini declarations: NON_BLOCKING, so the host can speak while one
 *  runs, and their results go back SILENT (the app decides whether a reply follows, B143). */
export function geminiTools(tools = []) {
  if (!tools.length) return [];
  return [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description || '', parametersJsonSchema: t.parameters || { type: 'object', properties: {} }, behavior: 'NON_BLOCKING' })) }];
}

/** The context the server keeps: it compresses the oldest turns (sliding window) once the context passes `trigger`,
 *  down to `target`. Gemini has no item delete, so this replaces the app's prune (B187); the system instruction and
 *  tools are never compressed. `context_tokens` on the voice sets the talk budget, as it does for OpenAI. */
export const GEMINI_CONTEXT = { trigger: 32_000, target: 16_000 };
export function compressionOf(v) {
  const talk = Number.isInteger(v?.context_tokens) ? Math.max(4000, v.context_tokens) : null;
  const trigger = talk ? 16_000 + 2 * talk : GEMINI_CONTEXT.trigger;
  return { triggerTokens: trigger, slidingWindow: { targetTokens: Math.round(trigger / 2) } };
}

/** The BidiGenerateContent setup the token locks. */
export function geminiSetup({ model, instructions, tools = [], voice, language, maxOutput, v, turns = geminiTurns(v), transcribe = true } = {}) {
  const speech = {};
  const named = voice && !OPENAI_VOICES.has(String(voice).toLowerCase()) ? voice : GEMINI_DEFAULT_VOICE;
  speech.voiceConfig = { prebuiltVoiceConfig: { voiceName: named } };
  if (language) speech.languageCode = language;
  return {
    model: `models/${model}`,
    generationConfig: {
      responseModalities: ['AUDIO'],
      ...(Object.keys(speech).length ? { speechConfig: speech } : {}),
      ...(Number.isInteger(maxOutput) ? { maxOutputTokens: maxOutput } : {}),
    },
    systemInstruction: { parts: [{ text: instructions }] },
    ...(tools.length ? { tools: geminiTools(tools) } : {}),
    // native turns: Gemini's own detector ends the human's turn after a short silence and answers it; his speech cuts
    // its line (interrupted). Hybrid: the app owns every turn (B96): the mic reaches Gemini only inside an activity the
    // app opens, and its end asks for the reply. Either way a new turn interrupts a line still streaming
    realtimeInputConfig: turns === 'hybrid'
      ? { automaticActivityDetection: { disabled: true }, activityHandling: 'START_OF_ACTIVITY_INTERRUPTS' }
      : { automaticActivityDetection: { disabled: false, silenceDurationMs: silenceOf(v), prefixPaddingMs: 200 }, activityHandling: 'START_OF_ACTIVITY_INTERRUPTS' },
    // native turns: Gemini's transcript of the human is the record (and the captions with no OpenAI key), unless the room
    // transcribes nothing; hybrid: his words come from the ears
    ...(turns !== 'hybrid' && transcribe ? { inputAudioTranscription: {} } : {}),
    outputAudioTranscription: {},
    contextWindowCompression: compressionOf(v),
    sessionResumption: {},
  };
}
