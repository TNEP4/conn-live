// B232, B233 (Test 5, 14:04:13 and 14:04:48): the models and voices the Settings pickers offer, with who makes each
// model and a small avatar for each voice.
// - B232: Conn's voice picker lists the voices of the model it runs on. gemini-live-1 speaks with Gemini Live's own
//   prebuilt voices, not OpenAI's (Test 5's Conn ran on gemini-live-1 with "marin" in its config, which Gemini does
//   not have: it fell back to its default). A model change fixes a voice that does not belong to the new model.
// - B233: every voice has a small abstract gradient circle made from its catalog tags (energy, warmth, register,
//   accent), deterministic: the same voice always looks the same, on every screen.
// Pure, no DOM: the unit tests import it (test/s17-ui.test.mjs), and check its tags against server/voices.json.

export type Level = "low" | "medium" | "high";
/** a voice's catalog tags (server/voices.json) and, for the Gemini library, its own fields (persona, gender, pitch,
 *  description: app/src/lib/gemini-voices.json) */
export type VoiceTags = { energy?: Level; warmth?: Level; register?: string[]; accent?: string; persona?: string; gender?: string; pitch?: string; description?: string };
/** one voice of the Gemini library, as scripts/gemini-voices.mjs caches it */
export type GeminiVoice = { id: string; name: string; language: string; accent: string; persona: string; context: string; gender: string; pitch: string; description: string };
export type VoiceEntry = { value: string; label: string; tags?: VoiceTags };
export type Provider = "openai" | "google" | "elevenlabs" | "anthropic";
export type TtsProvider = "google" | "elevenlabs" | "openai";
export type ModelEntry = { value: string; label: string; provider: Provider };

/* ------------------------------------------------------------------ models */

/** Conn's realtime models: OpenAI Realtime, or Gemini Live 1 (server/gemini-live.mjs GEMINI_LIVE_MODELS) */
export const HOST_MODELS: ModelEntry[] = [
  { value: "gpt-realtime-2.1", label: "gpt-realtime-2.1", provider: "openai" },
  { value: "gpt-realtime-2.1-mini", label: "gpt-realtime-2.1-mini", provider: "openai" },
  { value: "gpt-realtime", label: "gpt-realtime", provider: "openai" },
  { value: "gemini-live-1", label: "gemini-live-1", provider: "google" },
];
/** B226: an agent's speech model. Gemini 3.8 Flash-Lite TTS is the default (a blind listening test, 17 Dec); ElevenLabs v4
 *  Turbo the fast option; OpenAI's TTS shuts down 6 Jan 2027. */
export const TTS_MODELS: ModelEntry[] = [
  { value: "gemini-3.8-flash-lite-tts", label: "Gemini 3.8 Flash-Lite TTS", provider: "google" },
  { value: "gemini-3.8-flash-tts", label: "Gemini 3.8 Flash TTS", provider: "google" },
  { value: "eleven_v4_turbo", label: "ElevenLabs v4 Turbo (fastest)", provider: "elevenlabs" },
  { value: "eleven_v4", label: "ElevenLabs v4", provider: "elevenlabs" },
  { value: "gpt-4o-mini-tts", label: "OpenAI mini TTS (ends 6 Jan)", provider: "openai" },
];
export const STT_MODELS: ModelEntry[] = ["gpt-transcribe", "gpt-transcribe-mini", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"].map((m) => ({ value: m, label: m, provider: "openai" as const }));
export const BRAIN_MODELS: ModelEntry[] = ["opus", "sonnet", "haiku"].map((m) => ({ value: m, label: m, provider: "anthropic" as const }));

/** Who makes a model, from its name (a model typed into the config that no list has still gets its maker) */
export function providerOf(model: string): Provider {
  const m = model.toLowerCase();
  if (/^eleven/.test(m)) return "elevenlabs";
  if (/^gemini|^imagen|^veo/.test(m)) return "google";
  if (/^(opus|sonnet|haiku|claude)/.test(m)) return "anthropic";
  return "openai";
}
/** an agent's speech provider (the same rule as server/providers.mjs ttsProvider) */
export const ttsProvider = (m: string): TtsProvider => (/^eleven_/i.test(m) ? "elevenlabs" : /^gemini-.*-tts$/i.test(m) ? "google" : "openai");

/* ------------------------------------------------------------------ voices */

const t = (energy: Level, warmth: Level, register: string[], accent = "american"): VoiceTags => ({ energy, warmth, register, accent });
/** OpenAI's voices have no catalog entry: tags from OpenAI's own descriptions, read by ear (Realtime and TTS share them) */
const OPENAI_TAGS: Record<string, VoiceTags> = {
  marin: t("medium", "high", ["conversational"]), cedar: t("low", "high", ["narrator", "conversational"]), alloy: t("medium", "medium", ["conversational"]),
  ash: t("medium", "low", ["authoritative"]), ballad: t("low", "high", ["narrator"], "british"), coral: t("high", "high", ["playful"]),
  echo: t("medium", "medium", ["technical"]), fable: t("medium", "high", ["narrator"], "british"), nova: t("high", "high", ["playful", "conversational"]),
  onyx: t("low", "low", ["authoritative"]), sage: t("low", "medium", ["conversational"]), shimmer: t("medium", "high", ["conversational"]),
  verse: t("high", "medium", ["playful"]),
};
const openai = (names: string[]): VoiceEntry[] => names.map((v) => ({ value: v, label: v, tags: OPENAI_TAGS[v] }));
/** OpenAI Realtime's voices, as the picker listed them */
export const REALTIME_VOICES = openai(["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"]);
const OPENAI_TTS_VOICES = openai(["cedar", "marin", "alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse"]);

/** the agents' speech voices, by provider (server/providers.mjs ttsProvider) */
export const TTS_VOICES: Record<TtsProvider, VoiceEntry[]> = {
  google: [
    { value: "en-us-elio", label: "Elio: comforting (the default pick)", tags: { energy: "medium", warmth: "high", register: ["conversational", "authoritative"], accent: "american" } },
    { value: "achird", label: "Achird: friendly, warm", tags: { energy: "medium", warmth: "high", register: ["conversational"], accent: "american" } },
    { value: "en-us-podcaster-1", label: "Podcaster 1: deep, unhurried", tags: { energy: "low", warmth: "high", register: ["narrator", "conversational"], accent: "american" } },
    { value: "en-gb-storyteller-2", label: "Storyteller 2 (UK): resonant narrator", tags: { energy: "medium", warmth: "high", register: ["narrator", "playful"], accent: "british" } },
    { value: "en-gb-storyteller-4", label: "Storyteller 4 (UK): deep, velvety", tags: { energy: "low", warmth: "high", register: ["narrator"], accent: "british" } },
    { value: "en-us-sami", label: "Sami: cool, confident narrator", tags: { energy: "medium", warmth: "medium", register: ["narrator", "authoritative"], accent: "american" } },
    { value: "charon", label: "Charon: informative, steady", tags: { energy: "medium", warmth: "medium", register: ["technical", "narrator"], accent: "american" } },
    { value: "en-us-techagent-4", label: "Tech agent 4: cool, collaborative", tags: { energy: "medium", warmth: "medium", register: ["technical", "conversational"], accent: "american" } },
    { value: "sadaltager", label: "Sadaltager: knowledgeable", tags: { energy: "low", warmth: "medium", register: ["technical"], accent: "american" } },
    { value: "zephyr", label: "Zephyr: bright, positive", tags: { energy: "high", warmth: "high", register: ["playful"], accent: "american" } },
    { value: "autonoe", label: "Autonoe: bright, enthusiastic", tags: { energy: "high", warmth: "high", register: ["playful", "conversational"], accent: "american" } },
    { value: "en-us-podcaster-5", label: "Podcaster 5: enthusiastic, fun", tags: { energy: "high", warmth: "high", register: ["conversational", "playful"], accent: "american" } },
    { value: "erinome", label: "Erinome: clear, articulate", tags: { energy: "medium", warmth: "medium", register: ["technical", "conversational"], accent: "american" } },
    { value: "en-us-techagent-11", label: "Tech agent 11: objective, direct", tags: { energy: "medium", warmth: "medium", register: ["technical", "conversational"], accent: "american" } },
    { value: "callirrhoe", label: "Callirrhoe: easy-going", tags: { energy: "low", warmth: "high", register: ["conversational"], accent: "american" } },
  ],
  elevenlabs: [
    { value: "cjVigY5qzO86Huf0OWal", label: "Eric: smooth, trustworthy", tags: { energy: "medium", warmth: "high", register: ["conversational"], accent: "american" } },
    { value: "nPczCjzI2devNBz1zQrb", label: "Brian: deep, comforting", tags: { energy: "low", warmth: "high", register: ["narrator"], accent: "american" } },
    { value: "iP95p4xoKVk53GoZ742B", label: "Chris: down-to-earth", tags: { energy: "medium", warmth: "high", register: ["conversational"], accent: "american" } },
    { value: "pFZP5JQG7iQjIQuC4Bku", label: "Lily (UK): velvety narrator", tags: { energy: "medium", warmth: "high", register: ["narrator"], accent: "british" } },
    { value: "JBFqnCBsd6RMkjVDRZzb", label: "George (UK): warm storyteller", tags: { energy: "medium", warmth: "high", register: ["narrator"], accent: "british" } },
    { value: "Xb7hH8MSUJpSbSDYk0k2", label: "Alice (UK): clear educator", tags: { energy: "medium", warmth: "medium", register: ["narrator", "conversational"], accent: "british" } },
    { value: "onwK4e9ZLuTAKqWW03F9", label: "Daniel (UK): steady broadcaster", tags: { energy: "medium", warmth: "low", register: ["authoritative", "narrator"], accent: "british" } },
    { value: "SAz9YHcvj6GT2YYXdXww", label: "River: relaxed, neutral", tags: { energy: "low", warmth: "medium", register: ["conversational"], accent: "american" } },
    { value: "pqHfZKP75CvOlQylNhV4", label: "Bill: wise, balanced", tags: { energy: "low", warmth: "high", register: ["technical", "narrator", "authoritative"], accent: "american" } },
    { value: "cgSgspJ2msm6clMCkdW9", label: "Jessica: playful, bright", tags: { energy: "high", warmth: "high", register: ["playful", "conversational"], accent: "american" } },
    { value: "FGY2WhTYpPnrIDTdsKH5", label: "Laura: enthusiastic", tags: { energy: "high", warmth: "medium", register: ["playful"], accent: "american" } },
    { value: "TX3LPaxmHKxFdv7VOQHJ", label: "Liam: energetic", tags: { energy: "high", warmth: "high", register: ["playful", "conversational"], accent: "american" } },
    { value: "hpp4J3VqNfWAUOO0d1Us", label: "Bella: professional, bright", tags: { energy: "medium", warmth: "high", register: ["conversational", "narrator"], accent: "american" } },
    { value: "XrExE9yKIg1WjnnlVkGX", label: "Matilda: knowledgeable", tags: { energy: "medium", warmth: "medium", register: ["authoritative", "technical"], accent: "american" } },
  ],
  openai: OPENAI_TTS_VOICES,
};
/** The casting picks for the director (17 Dec); other agents are cast by the room (server/voice-match.mjs) */
export const TTS_DEFAULT_VOICE: Record<TtsProvider, string> = { google: "en-us-elio", elevenlabs: "iP95p4xoKVk53GoZ742B", openai: "cedar" };

/** B232: the voices Conn can use on a model, and the one it gets when its voice does not belong there. On gemini-live-1
 *  that is the whole Gemini library (2,000+ voices, the English ones cached: loadGeminiVoices); OpenAI's models have
 *  their ten. */
export const isGeminiLive = (model: string) => /^gemini-/i.test(model);
/** the voices of an OpenAI model (a Gemini model's come from loadGeminiVoices) */
export const hostVoices = (model: string): VoiceEntry[] => (isGeminiLive(model) ? [] : REALTIME_VOICES);
/** Zephyr: the Live API's own default, what Conn sounded like in Tests 4 and 5 (server/gemini-live.mjs
 *  GEMINI_DEFAULT_VOICE, checked with a live session); marin, OpenAI's newest, otherwise */
export const GEMINI_DEFAULT_VOICE = "zephyr";
export const hostDefaultVoice = (model: string) => (isGeminiLive(model) ? GEMINI_DEFAULT_VOICE : "marin");
const OPENAI_NAMES = new Set(["alloy", "ash", "ballad", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer", "verse", "marin", "cedar"]);
const ELEVEN_ID = /^[A-Za-z0-9]{20}$/;
/** The voice to keep when Conn's model changes: its own when the new model has it, else the new default. On Gemini any
 *  library name is kept (the server passes it as it is); an OpenAI name or an ElevenLabs ID is not one. */
export function hostVoiceFor(model: string, voice: string | undefined): string {
  const v = String(voice || "").trim();
  if (isGeminiLive(model)) return v && !OPENAI_NAMES.has(v.toLowerCase()) && !ELEVEN_ID.test(v) ? v : GEMINI_DEFAULT_VOICE;
  const hit = REALTIME_VOICES.find((x) => x.value.toLowerCase() === v.toLowerCase());
  return hit ? hit.value : "marin";
}

/** The patch a model change saves: the model, and a voice that belongs to it when the STORED voice does not (review
 *  S17: comparing against the voice shown, already fixed for the old model, missed a stale "Kore" on an OpenAI host) */
export function hostModelPatch(model: string, stored: string | undefined): { model: string; voice?: string } {
  const next = hostVoiceFor(model, stored);
  return next === String(stored || "").trim() ? { model } : { model, voice: next };
}

/* ------------------------------------------------------------------ the Gemini library */

let gemini: Promise<GeminiVoice[]> | null = null;
/** the cached library (its own chunk: loaded when a picker needs it) */
export const loadGeminiVoices = (): Promise<GeminiVoice[]> => (gemini ??= import("./gemini-voices.json").then((m) => (m.default as { voices: GeminiVoice[] }).voices));

const has = (s: string, re: RegExp) => re.test(s.toLowerCase());
/** a Gemini voice's tags from its own fields: warmth and energy read from its description, the register from its persona,
 *  the accent from its accent's name */
export function geminiTags(v: GeminiVoice): VoiceTags {
  const d = v.description;
  const warmth: Level = has(d, /\b(warm|comfort|friendly|gentle|kind|inviting|caring|empath|approachable|soothing)/) ? "high" : has(d, /\b(firm|serious|cool|objective|no-nonsense|commanding|stern|crisp|direct)/) ? "low" : "medium";
  const energy: Level = has(d, /\b(upbeat|energetic|enthusias|excit|bright|lively|vibrant|cheerful|animated|eager|fun)/) ? "high" : has(d, /\b(calm|soft|sooth|steady|relaxed|measured|mellow|laid-back|unhurried|gentle|breathy)/) ? "low" : "medium";
  const p = v.persona.toLowerCase();
  const register = /storytell|narrat/.test(p) ? ["narrator"] : /tech|tutor|educat|professor/.test(p) ? ["technical"] : /advertis|character|theatric|coach|commercial/.test(p) ? ["playful"] : /high-trust|news|authoritative/.test(p) ? ["authoritative"] : ["conversational"];
  const accent = /american/i.test(v.accent) || v.language === "en-US" ? "american" : v.language === "en-GB" ? "british" : v.language.toLowerCase();
  return { energy, warmth, register, accent, persona: v.persona, gender: v.gender, pitch: v.pitch, description: v.description };
}
export const geminiEntry = (v: GeminiVoice): VoiceEntry => ({ value: v.id, label: v.name, tags: geminiTags(v) });

const LANG_ORDER = ["en-US", "en-GB"];
/** "American English", "British English", "Indian English" */
export function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) || code;
  } catch {
    return code;
  }
}
/** the family a persona belongs to: "Companion & Peer / Digital Assistant (Parent)" -> "Companion & Peer" */
export const personaFamily = (persona: string) => (persona.split(" (")[0].split(" / ")[0] || "Other").trim();
const FAMILY_ORDER = ["Companion & Peer", "Podcaster", "News & Podcast Host", "Storyteller & Narrator", "Educational Tutor", "Tech Support Agent", "Concierge & EA"];
const rank = (list: string[], x: string) => { const i = list.indexOf(x); return i < 0 ? list.length : i; };

export type VoiceGroup = { language: string; persona: string; voices: GeminiVoice[] };
/** The library for a picker: matching `query` (every word in its name, id, persona, accent, gender, pitch or
 *  description), grouped by language (US and UK English first) then persona family (companions first). */
export function groupVoices(list: GeminiVoice[], query = ""): VoiceGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (v: GeminiVoice) => { const t = `${v.name} ${v.id} ${v.persona} ${v.accent} ${v.gender} ${v.pitch} ${v.description} ${languageName(v.language)}`.toLowerCase(); return words.every((w) => t.includes(w)); };
  const groups = new Map<string, VoiceGroup>();
  for (const v of list) {
    if (words.length && !hit(v)) continue;
    const persona = personaFamily(v.persona);
    const k = `${v.language}\n${persona}`;
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { language: v.language, persona, voices: [] }));
    g.voices.push(v);
  }
  return [...groups.values()].sort((a, b) => rank(LANG_ORDER, a.language) - rank(LANG_ORDER, b.language) || a.language.localeCompare(b.language) || rank(FAMILY_ORDER, a.persona) - rank(FAMILY_ORDER, b.persona) || a.persona.localeCompare(b.persona));
}

/** A voice's tags, wherever it is listed (an unknown voice ID has none: its avatar comes from its name alone) */
const ALL: VoiceEntry[] = [...TTS_VOICES.google, ...TTS_VOICES.elevenlabs, ...OPENAI_TTS_VOICES];
export const tagsOf = (voice: string): VoiceTags | undefined => ALL.find((x) => x.value.toLowerCase() === voice.toLowerCase() && x.tags)?.tags;

/* ------------------------------------------------------------------ B233: a voice's avatar */

/** FNV-1a: the same voice, the same small variations */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
/** a number in [0, 1) of its own for each use (k), from the voice's name */
const unitOf = (name: string) => (k: number) => hash(`${k}#${name}`) / 2 ** 32; // k first: two names whose hashes collide part at once
const LEVEL: Record<Level, number> = { low: 0, medium: 1, high: 2 };
const lvl = (l: string | undefined) => LEVEL[l as Level] ?? 1;

/** warmth is the hue (cool blue, violet, warm coral), energy the colour's strength and light, the accent turns the
 *  second colour (American one way, British the other, anything else further), the register the gradient's shape:
 *  a narrator glows from below, a conversation runs on the diagonal, a technical voice is a clean vertical blend, a
 *  playful one is two soft lights, an authoritative one is lit from above and deep at the edge. */
export type Avatar = { background: string; first: string; second: string; shape: "narrator" | "conversational" | "technical" | "playful" | "authoritative" };
const SHAPES = ["narrator", "conversational", "technical", "playful", "authoritative"] as const;

export function voiceAvatar(voice: string, tags: VoiceTags | undefined = tagsOf(voice)): Avatar {
  const h = hash(voice.toLowerCase());
  const u = unitOf(voice.toLowerCase());
  const warmth = tags?.warmth ? lvl(tags.warmth) : Math.floor(u(0) * 2.999);
  const energy = tags?.energy ? lvl(tags.energy) : Math.floor(u(1) * 2.999);
  const shape = (tags?.register?.find((r) => (SHAPES as readonly string[]).includes(r)) as Avatar["shape"]) ?? SHAPES[h % SHAPES.length];
  const accent = tags?.accent ?? "american";
  // the Gemini library's own fields: the pitch lifts or deepens the light, the gender leans the second colour
  const pitch = tags?.pitch === "high" ? 0.05 : tags?.pitch === "low" ? -0.05 : 0;
  const lean = tags?.gender === "female" ? 12 : tags?.gender === "male" ? -12 : 0;
  const hue = [238, 296, 32][warmth] + (u(2) - 0.5) * 28;
  const turn = (accent === "american" ? 46 : accent === "british" ? -58 : 112) + lean;
  const hue2 = hue + turn + (u(3) - 0.5) * 16;
  const c = [0.075, 0.125, 0.17][energy], l = [0.6, 0.68, 0.75][energy] + pitch;
  const ok = (L: number, C: number, H: number) => `oklch(${L.toFixed(3)} ${C.toFixed(3)} ${(((H % 360) + 360) % 360).toFixed(2)})`;
  const first = ok(l + 0.08, c, hue), second = ok(l - 0.2, c * 1.1, hue2), deep = ok(l - 0.34, c * 0.9, hue2);
  const at = Math.round(u(4) * 360);
  const shine = "radial-gradient(circle at 32% 26%, rgb(255 255 255 / 0.42), rgb(255 255 255 / 0) 46%)";
  const body = {
    narrator: `radial-gradient(circle at 50% 100%, ${first}, ${second} 62%, ${deep})`,
    conversational: `linear-gradient(${135 + Math.round((u(5) - 0.5) * 30)}deg, ${first}, ${second})`,
    technical: `linear-gradient(180deg, ${first} 18%, ${second} 82%)`,
    playful: `radial-gradient(circle at ${24 + Math.round(u(6) * 12)}% 30%, ${first}, transparent 58%), radial-gradient(circle at 74% ${66 + Math.round(u(7) * 10)}%, ${second}, transparent 62%), linear-gradient(${at}deg, ${first}, ${second})`,
    authoritative: `radial-gradient(circle at 50% 18%, ${first}, ${second} 58%, ${deep})`,
  }[shape];
  return { background: `${shine}, ${body}`, first, second, shape };
}
