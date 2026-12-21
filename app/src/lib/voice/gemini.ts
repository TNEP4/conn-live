// B213: Gemini Live 1 (`gemini-live-1`) as the host voice, over the BidiGenerateContent WebSocket. No DOM here: this is
// the translator. It speaks the OpenAI Realtime protocol to the voice session (session.ts), so the scheduler, the turn
// keeper and their tests see the events they always saw, and speaks Bidi to Gemini. gemini-link.ts gives it its socket,
// the microphone, the player and (in hybrid turns) the ears. Design and probes: docs/specs/agent-listening-and-portability.md 3e.
//
// Two turn modes (the host voice's `turns`):
// - "gemini" (native, opt-in since B215: false speech starts in Test 4 dropped its first replies): Gemini's own activity detection ends the human's turns and answers them; its
//   `interrupted` cuts the host's line; its input transcript is the record of what the human said. The app keeps
//   control by gating: while another holds the floor (or the human is muted) no mic audio reaches Gemini. A light
//   energy detector here gives the scheduler its speech start and stop (the duck, the orb, the turn keeper); the app's
//   own reply requests are bound to Gemini's answer, or made as a plain turn when there is none (a steer, a tool's
//   continuation, the greeting). No OpenAI key is needed.
// - "hybrid" (the default): the ears, an OpenAI transcription session on the mic (semantic_vad, gpt-transcribe), decide the turns as
//   for an OpenAI host. Gemini runs with manual activity detection: the mic reaches it only inside an activity, opened
//   when the ears hear speech, and closed by activityEnd when the app asks for the reply.
// Both: a reply with no human audio is clientContent turnComplete:true; notes are silent client turns; Bidi has no
// cancel, so a cut reply is closed here and its late messages swallowed until its boundary (interrupted, turnComplete);
// tool results go back SILENT, so only the app continues after a tool (B143); identical calls repeated within one
// turn chain are dropped; no item delete on Gemini: every [ROOM NOW] restates the room, and the server's sliding-window
// compression bounds the talk.
import type { RtEvent } from "./session";

/** Gemini's socket, as the bridge sees it */
export type Wire = { send: (msg: Record<string, unknown>, onSent?: () => void) => void };
/** The OpenAI transcription session that hears the human in hybrid turns (input_audio_buffer.*, session.update only) */
export type Ears = { send: (ev: RtEvent) => void };
/** 24 kHz PCM16 playback. It reports back through bridge.audio(): started, stopped, cleared. */
export type Player = {
  push: (resp: string, b64: string) => void;
  /** no more audio comes for this reply: report stopped once it has played out */
  end: (resp: string) => void;
  clear: () => void;
};
export type Turns = "gemini" | "hybrid";
export type BridgeOpts = {
  /** the instructions the session was minted with (session.update diffs against them) */
  instructions?: string;
  eagerness?: string;
  turns?: Turns;
  /** the room transcribes the human (transcription.enabled): off, no transcript text leaves the bridge */
  transcribe?: boolean;
  model?: string;
  /** the reply cap the token locked (router mode), "inf" or undefined for none */
  maxOutput?: number | "inf";
  /** hybrid: the ears' turn detection as minted (B216: server_vad), reported to the app until Settings changes it */
  earsTurnDetection?: Record<string, unknown> | null;
  /** what the session's ids start with: unique per session (the room deduplicates events by id) */
  prefix?: string;
  /** the locked setup no longer fits (the reply cap changed): the link renews the session at a quiet moment */
  onRenew?: (why: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
};

/** USD per 1M tokens, Gemini Live 1 list prices (aistudio.google.com/docs/models/gemini-live-1, read 17 Dec 2026);
 *  the cache reads 95% off each modality's rate */
export const GEMINI_LIVE_PRICES = { text_in: 0.75, audio_in: 3, text_out: 4.5, audio_out: 12, cached: 0.0375, cached_audio: 0.15 };

/** gpt-realtime list prices, USD per 1M tokens (as app/src/lib/metrics.ts had them) */
const OPENAI_REALTIME = { textIn: 4, audioIn: 32, cachedIn: 0.4, textOut: 24, audioOut: 64 };
type ReplyUsage = { input_tokens?: number; output_tokens?: number; input_token_details?: any; output_token_details?: any };
/** B213: one voice reply's cost, by the model that made it (as server/realtime.mjs costOf: a cache read at its own
 *  modality's rate where the provider prices them apart) */
export function replyUsd(u: ReplyUsage | undefined, model?: string): number {
  if (!u) return 0;
  const gem = /^gemini-live/i.test(model || "");
  const P = gem ? { textIn: GEMINI_LIVE_PRICES.text_in, audioIn: GEMINI_LIVE_PRICES.audio_in, cachedIn: GEMINI_LIVE_PRICES.cached, textOut: GEMINI_LIVE_PRICES.text_out, audioOut: GEMINI_LIVE_PRICES.audio_out } : OPENAI_REALTIME;
  const i = u.input_token_details || {}, o = u.output_token_details || {};
  const audioIn = i.audio_tokens || 0, textIn = i.text_tokens ?? Math.max(0, (u.input_tokens || 0) - audioIn);
  const audioOut = o.audio_tokens || 0, textOut = o.text_tokens ?? Math.max(0, (u.output_tokens || 0) - audioOut);
  const cached = i.cached_tokens || 0;
  const cachedAudio = i.cached_tokens_details?.audio_tokens ?? Math.min(cached, audioIn);
  const cachedText = Math.max(0, cached - cachedAudio);
  const cachedAudioRate = gem ? GEMINI_LIVE_PRICES.cached_audio : P.cachedIn;
  return Math.max(0, ((textIn - cachedText) * P.textIn + (audioIn - cachedAudio) * P.audioIn + cachedText * P.cachedIn + cachedAudio * cachedAudioRate + textOut * P.textOut + audioOut * P.audioOut) / 1e6);
}

/** mic sent before the sound the ears heard began (their start arrives after it) */
export const PREROLL_MS = 700;
/** the mic kept here: enough for a sound held over the host's line until the app decides it was a cut */
export const RING_MS = 6000;
/** B277: the most of one turn's audio kept to replay into a new connection (40 ms chunks: 90 s) */
export const TURN_AUDIO_MAX = 2250;
/** after the ears hear speech stop, the mic still goes to the open activity this long (the last syllable) */
export const TAIL_MS = 400;
/** a reply asked for with no message from Gemini this long after: asked once more, then given up as silence; a cut
 *  reply that never said a word is forgotten after it too */
export const WATCHDOG_MS = 3000;
/** a call repeated this soon within one turn chain is the model repeating itself, not a new request */
export const REPEAT_MS = 15_000;
/** words held over the host's line are sent with a reply made this soon after they ended */
export const OVER_MS = 8000;
/** native turns: a reply the app asks for just after the human stopped waits this long for Gemini's own answer */
export const BIND_MS = 1500;
/** native turns: Gemini's own answer is held until the app's verdict on his turn; past this, it was not wanted */
export const HOLD_MAX_MS = 10_000;
/** native: words within this long of the last turn's record trail it (not a new turn of their own) */
export const TRAIL_MS = 1500;
/** a reply that was made but never heard (dropped by the app's verdict): the next reply is told */
export const UNHEARD_NOTE = "[ROOM] A reply you began was never heard: the turn was not yours, or another had the floor. Do not refer to it.";

const rand = () => Math.random().toString(36).slice(2, 7);
const zero = (b64: string) => /^A*=*$/.test(b64);

type Call = { call_id: string; name: string; arguments: string };
type Head = {
  id: string;
  item: string;
  via: "activity" | "content" | "auto";
  at: number;
  cancelled: boolean;
  /** a message from Gemini arrived for it */
  heard: boolean;
  audio: boolean;
  transcript: string;
  calls: Call[];
  usage: Usage | null;
  retried: boolean;
  /** the connection dropped before Gemini said anything: asked again on the new one */
  retry?: boolean;
  /** B277: the human audio of the turn it answers (the activity it closed), kept until Gemini answers: a connection lost
   *  before that is not sure to have heard it, so the new one hears it again */
  replay?: { at: number; b64: string }[];
  replayed?: boolean;
  /** the replayed activity held speech the app had ruled out: RETIRED_NOTE goes before its end again */
  replayRetired?: boolean;
  /** native: Gemini's own answer, held (not announced, not played, its calls not run) until the app's verdict */
  held?: boolean;
  buf?: ({ t: string } | { a: string } | { c: Record<string, unknown> })[];
  /** the human turn it answers */
  forItem?: string;
  /** room facts changed after it was made: asked again when released */
  stale?: boolean;
  /** dropped by the app's verdict: never announced, its usage billed on its own */
  silent?: boolean;
  usageReported?: boolean;
};
type Usage = {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  input_token_details: { text_tokens: number; audio_tokens: number; image_tokens: number; cached_tokens: number; cached_tokens_details: { text_tokens: number; audio_tokens: number } };
  output_token_details: { text_tokens: number; audio_tokens: number };
};

const tally = (details: unknown) => {
  const out: Record<string, number> = {};
  for (const d of Array.isArray(details) ? (details as { modality?: string; tokenCount?: number }[]) : []) out[String(d.modality)] = (out[String(d.modality)] || 0) + (Number(d.tokenCount) || 0);
  return out;
};
/** Gemini's usageMetadata in the OpenAI response.done shape, so the room's ledger reads it unchanged. Thinking tokens
 *  bill as text output; images and video count as text input. */
export function usageOf(u: Record<string, unknown> | null | undefined): Usage | null {
  if (!u) return null;
  const p = tally(u.promptTokensDetails), r = tally(u.responseTokensDetails), c = tally(u.cacheTokensDetails);
  const thoughts = Number(u.thoughtsTokenCount) || 0;
  const audioIn = p.AUDIO || 0;
  const input = Number(u.promptTokenCount) || Object.values(p).reduce((a, b) => a + b, 0);
  const audioOut = r.AUDIO || 0;
  const textOut = (r.TEXT || 0) + thoughts;
  const cached = Number(u.cachedContentTokenCount) || 0;
  return {
    input_tokens: input,
    output_tokens: audioOut + textOut,
    total_tokens: input + audioOut + textOut,
    input_token_details: { text_tokens: Math.max(0, input - audioIn), audio_tokens: audioIn, image_tokens: (p.IMAGE || 0) + (p.VIDEO || 0), cached_tokens: cached, cached_tokens_details: { text_tokens: Math.max(0, cached - (c.AUDIO || 0)), audio_tokens: c.AUDIO || 0 } },
    output_token_details: { text_tokens: textOut, audio_tokens: audioOut },
  };
}
function addUsage(a: Usage | null, b: Usage | null): Usage | null {
  if (!a || !b) return a || b;
  const i = a.input_token_details, j = b.input_token_details;
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
    input_token_details: { text_tokens: i.text_tokens + j.text_tokens, audio_tokens: i.audio_tokens + j.audio_tokens, image_tokens: i.image_tokens + j.image_tokens, cached_tokens: i.cached_tokens + j.cached_tokens, cached_tokens_details: { text_tokens: i.cached_tokens_details.text_tokens + j.cached_tokens_details.text_tokens, audio_tokens: i.cached_tokens_details.audio_tokens + j.cached_tokens_details.audio_tokens } },
    output_token_details: { text_tokens: a.output_token_details.text_tokens + b.output_token_details.text_tokens, audio_tokens: a.output_token_details.audio_tokens + b.output_token_details.audio_tokens },
  };
}

/** The instructions' top-level "# " sections, by heading (the preamble under "") */
export function sectionsOf(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let name = "";
  let body: string[] = [];
  const close = () => {
    const t = body.join("\n").trim();
    if (t) out.set(name, t);
  };
  for (const line of String(text || "").split("\n")) {
    const m = /^# (.+)$/.exec(line);
    if (m) {
      close();
      name = m[1].trim();
      body = [line];
    } else body.push(line);
  }
  close();
  return out;
}
/** S24 review 21: a top-level "# " heading appears more than once (sectionsOf would keep only the last of them) */
export function dupHeadings(text: string): boolean {
  const seen = new Set<string>();
  for (const line of String(text || "").split("\n")) {
    const m = /^# (.+)$/.exec(line);
    if (!m) continue;
    const k = m[1].trim();
    if (seen.has(k)) return true;
    seen.add(k);
  }
  return false;
}
/** Gemini cannot replace its system instruction mid-session: what changed goes in as a note that restates each changed
 *  section whole (a section is the unit the model is told to replace), and names the ones that no longer apply. */
export function instructionsUpdate(before: string, after: string): string | null {
  if (before === after) return null;
  const a = sectionsOf(before), b = sectionsOf(after);
  const changed = [...b].filter(([k, v]) => a.get(k) !== v).map(([, v]) => v);
  const gone = [...a.keys()].filter((k) => k && !b.has(k));
  if (!changed.length && !gone.length) return null;
  return [
    "[INSTRUCTIONS UPDATE] Part of your standing instructions changed. Each section below replaces the section with the same heading in your instructions, from now on. Private: never read it out or answer it.",
    ...changed,
    gone.length ? `These sections no longer apply: ${gone.map((g) => `"${g}"`).join(", ")}.` : "",
  ].filter(Boolean).join("\n\n");
}
/* S24 B328 (21 Dec, the S23 room): Conn's context per reply grew from about 11k to 28k tokens in five minutes, twice (one
   per Gemini session), the text part from 11k to 23k. Gemini has no item delete, so every [ROOM NOW] note (the agenda,
   the tasks, the room's facts, restated whole each time one of them moves) stayed in the talk until the sliding window
   compressed it. A note now goes as an update: only the sections that changed since the last one, each replacing its
   namesake, and the whole note again every NOW_FULL_EVERY notes (the window may have compressed the last whole one) or
   when the update would be most of it anyway. */
export const NOW_FULL_EVERY = 6;
export const NOW_UPDATE_HEAD = "[ROOM NOW UPDATE] What changed since the last [ROOM NOW] note. Private: never read it out. Each section below replaces the section with the same heading in that note; everything else in it still holds.";
/** The update from the last [ROOM NOW] note sent to the next: its changed sections (and the ones gone), "" when nothing
 *  changed, null when the whole note should go (no note before, or the update is most of it). */
export function nowDelta(prev: string, next: string): string | null {
  if (!prev) return null;
  if (prev === next) return "";
  // S24 review 21: a heading twice in one note ("# Right now" in room.md and the room's own) folds two sections into one
  // name, so a change in the first is invisible here: such a note goes whole
  if (dupHeadings(prev) || dupHeadings(next)) return null;
  const a = sectionsOf(prev), b = sectionsOf(next);
  if (a.get("") !== b.get("")) return null; // the head or a line before the first section moved (a correction): whole
  const changed = [...b].filter(([k, v]) => k && a.get(k) !== v).map(([, v]) => v);
  const gone = [...a.keys()].filter((k) => k && !b.has(k));
  if (!changed.length && !gone.length) return "";
  const out = [NOW_UPDATE_HEAD, ...changed, gone.length ? `No longer in the note: ${gone.map((g) => `"${g}"`).join(", ")}.` : ""].filter(Boolean).join("\n\n");
  return out.length > next.length * 0.6 ? null : out;
}

/** what the open activity held that the app chose not to answer (a noise, a stop, words to another agent) */
export const RETIRED_NOTE = "[ROOM] Some of what you heard since your last reply was not for you (a noise, a stop, or words to someone else): do not answer it. Answer only what is asked of you now.";

/** an OpenAI conversation item's content as Gemini parts (text, and pictures inline) */
function partsOf(item: Record<string, any>): Record<string, unknown>[] {
  const parts: Record<string, unknown>[] = [];
  for (const c of Array.isArray(item.content) ? item.content : []) {
    if ((c.type === "input_text" || c.type === "text" || c.type === "output_text") && c.text) parts.push({ text: String(c.text) });
    else if (c.type === "input_image" && typeof c.image_url === "string") {
      const m = /^data:([^;,]+);base64,(.*)$/.exec(c.image_url);
      if (m) parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
    }
  }
  return parts;
}
/** what a call does: its arguments, keys sorted, without its `reason` (free words that differ between repeats) */
const callKey = (name: string, args: unknown) => {
  const sort = (v: unknown): unknown => (Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).filter((k) => k !== "reason").sort().map((k) => [k, sort((v as Record<string, unknown>)[k])])) : v);
  return `${name}\u0000${JSON.stringify(sort(args ?? {}))}`;
};

/** The level of 16 kHz PCM16, dBFS */
export function dbOf(b64: string): number {
  const bin = atob(b64);
  let s = 0;
  const n = bin.length >> 1;
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (v > 32767) v -= 65536;
    s += v * v;
  }
  return n ? 10 * Math.log10(s / n / (32768 * 32768) + 1e-12) : -120;
}
/** B215: the native detector's settings. Test 4 (17 Dec, AirPods): the old detector tracked the room's minimum, so
 *  behind Chrome's noise suppression (which gates the room to near digital silence) its floor sank to its -90 dBFS
 *  clamp: a start at -78 dBFS (a breath, a click, the suppressor letting go), and a stop only under -82 dBFS for 600 ms,
 *  so it stuck "speaking" and missed his real starts. Now: a floor from the quiet end of the last 4 s (as the app's own
 *  VoiceLevel), never under FLOOR_MIN; speech only over an absolute level too (no voice at the mouth is under MIN_DB);
 *  and while the host's own line plays, a margin over that (its output in the signal path is never his start). */
export const VAD = {
  /** no speech start under this level, however quiet the room (dBFS over 40 ms) */
  minDb: -50,
  /** a start: this far over the floor */
  overDb: 12,
  /** the end: under this far over the floor (and under minDb - 6) */
  stopOverDb: 8,
  /** a floor is never learned under this: a suppressor's near-silence is not the room */
  floorMin: -75,
  /** while the host's line plays: the start needs this much more */
  echoDb: 6,
  startMs: 120,
  stopMs: 600,
  /** the levels the floor is learned from */
  keepMs: 4000,
  /** before this much is heard, the floor is at most -60 dBFS */
  learnMs: 1000,
};
/** Native turns: a light speech detector on the mic, for the UI, the duck and the turn keeper only (Gemini hears for
 *  itself). Speech is over max(floor + 12, -50 dBFS) for 120 ms (+6 dB while the host speaks); it ends after 600 ms
 *  under max(floor + 8, -56 dBFS). `last`: what it judged on, logged with each start and stop. */
export class EnergyVad {
  floor = -60;
  speaking = false;
  last = { db: -120, floor: -60, threshold: VAD.minDb };
  private above = 0;
  private below = 0;
  private hist: number[] = [];
  push(db: number, ms = 40, playing = false): "start" | "stop" | null {
    this.hist.push(db);
    while (this.hist.length * ms > VAD.keepMs) this.hist.shift();
    const s = [...this.hist].sort((a, b) => a - b);
    const quiet = s[Math.floor(s.length * 0.15)];
    // (the first second: too little heard to learn from, so a voice at once is still a start)
    this.floor = Math.max(VAD.floorMin, Math.min(this.hist.length * ms < VAD.learnMs ? Math.min(quiet, -60) : quiet, -25));
    const start = Math.max(this.floor + VAD.overDb, VAD.minDb) + (playing ? VAD.echoDb : 0);
    const stop = Math.max(this.floor + VAD.stopOverDb, VAD.minDb - 6);
    const r = (n: number) => Math.round(n * 10) / 10;
    this.last = { db: r(db), floor: r(this.floor), threshold: r(this.speaking ? stop : start) };
    if (!this.speaking) {
      this.above = db > start ? this.above + ms : 0;
      if (this.above >= VAD.startMs) {
        this.speaking = true;
        this.below = 0;
        return "start";
      }
    } else {
      this.below = db < stop ? this.below + ms : 0;
      if (this.below >= VAD.stopMs) {
        this.speaking = false;
        this.above = 0;
        return "stop";
      }
    }
    return null;
  }
}

/** B221: Gemini Conn's loudness against the OpenAI voice's. Measured 17 Dec on the same lines (seven readings of five
 *  lines, gpt-realtime-2.1 marin and gemini-live-1 with its default voice, as the room runs them): both -23.1 LUFS on
 *  average (speech -22.1 dBFS OpenAI, -22.4 Gemini), but a line differs from the other voice's by up to 2.1 LU, and
 *  the page's loopback costs 0.2 dB. So no fixed boost: each reply plays at the gain that brings the replies heard so
 *  far to the OpenAI voice's speech level, within -3 to +6 dB (a limiter after it keeps a boost from clipping). */
export const LOUDNESS = { targetDb: -22.1, minDb: -3, maxDb: 6, speechDb: -50, weight: 0.3 };
export class LevelMatch {
  /** the speech level of Gemini's replies so far (dBFS), null before the first */
  level: number | null = null;
  private e = 0;
  private n = 0;
  /** one chunk of a reply's 24 kHz PCM16 (its silences are left out) */
  add(b64: string) {
    const db = dbOf(b64);
    if (db <= LOUDNESS.speechDb) return;
    this.e += 10 ** (db / 10);
    this.n++;
  }
  /** a reply ended: its level joins the running one */
  done() {
    const { e, n } = this;
    this.reset();
    if (n < 5) return; // too little speech to judge (a word or two): forgotten, never added to the next
    const db = 10 * Math.log10(e / n);
    this.level = this.level === null ? db : this.level + (db - this.level) * LOUDNESS.weight;
  }
  /** a reply cut or cleared: what it had so far teaches nothing (the running level stays) */
  reset() {
    this.e = this.n = 0;
  }
  /** the gain for the next reply, in dB */
  gainDb(): number {
    if (this.level === null) return 0;
    return Math.max(LOUDNESS.minDb, Math.min(LOUDNESS.maxDb, LOUDNESS.targetDb - this.level));
  }
}

/** Application messages go out only once the socket's own setup is complete, in order (P1: a socket is OPEN before
 *  Gemini answers the setup; audio sent then would pass an activityStart still waiting). */
export class SetupGate {
  private q: { s: string; done?: () => void }[] = [];
  private out: ((s: string) => void) | null = null;
  /** `done`: called once the message is written to a set-up socket (never, if that socket fails first) */
  send(s: string, done?: () => void) {
    if (this.out) { this.out(s); done?.(); }
    else this.q.push({ s, done });
  }
  /** a socket answered its setup: the queue first, then straight through */
  ready(out: (s: string) => void) {
    for (const m of this.q.splice(0)) { out(m.s); m.done?.(); }
    this.out = out;
  }
  /** the socket is gone or not set up yet: everything waits */
  hold() {
    this.out = null;
  }
  get waiting() {
    return this.q.length;
  }
}

export class GeminiBridge {
  /** replies asked of Gemini or made by it, oldest first: its messages belong to the first one (Bidi names no turn) */
  private heads: Head[] = [];
  private n = 0;
  private p: string;
  private native: boolean;
  private activity = false;
  /** the ears hear speech now (hybrid) */
  private speechOn = false;
  /** the mic goes to the open activity until this time (the tail after speech stops) */
  private tailUntil = 0;
  private lastSentAt = 0;
  /** the open activity holds speech the app chose not to answer */
  private retired = false;
  /** speech began while the host's line played: held, from this time, until it is cut or the line ends */
  private held: number | null = null;
  /** a sound held over the host's line that ended without cutting it: sent with the next reply if it had words that
   *  the app did not take for the line's own echo (a "yes" over the end of a question is still his answer) */
  private over: { item: string; from: number; to: number; text: string | null; chunks: { at: number; b64: string }[] } | null = null;
  private ring: { at: number; b64: string }[] = [];
  /** B277: every chunk sent in the open activity (the ring keeps 6 s; a turn is often longer), up to TURN_AUDIO_MAX */
  private turnAudio: { at: number; b64: string }[] = [];
  /** notes waiting for Gemini to stop speaking, with their item ids (acknowledged once sent) */
  private notes: { id: string; parts: Record<string, unknown>[] }[] = [];
  /** S24 B328: the last [ROOM NOW] note sent whole or as an update (its full text), and updates since the last whole one */
  private nowLast = "";
  private nowUpdates = 0;
  private sent = new Set<string>();
  private names = new Map<string, string>(); // call_id -> name
  private seenCalls = new Map<string, number>();
  /** a tool result went back since the last reply was asked for: the next is that turn's continuation */
  private afterTool = false;
  private lastDone = ""; // the last reply closed here, for usage that arrives after it
  private playing: string | null = null;
  private watchdog: unknown = null;
  private instructions: string;
  private turnDetection: Record<string, unknown>;
  private transcribe: boolean;
  private model: string;
  private cap: number | "inf";
  private capWanted: number | "inf" | null = null;
  // native turns
  private gate = true;
  private vad = new EnergyVad();
  private human: { item: string; text: string; stoppedAt: number } | null = null;
  /** native: when the last turn's words went on the record (words just after it trail that turn) */
  private heardDoneAt = 0;
  /** Gemini answered the human's latest turn by itself, and nothing has been added since: a reply the app asks for it is that answer */
  private answered = false;
  private bound: { timer: unknown } | null = null;
  /** native: human turns the app ruled out (quiet, dropped, a stop): Gemini's answer to them is dropped */
  private quietItems = new Set<string>();
  /** the human turn Gemini answered last (dropped or not): a request for it waits for nothing more */
  private autoFor: string | undefined;
  /** native: Gemini's held answer whose turn is complete, waiting for the app's verdict */
  private parked: Head | null = null;
  private holdTimer: unknown = null;
  /** a reply was dropped unheard: the next reply asked for is told */
  private unheard = false;
  private mintedTranscribe: boolean;
  private now: () => number;
  private setTimer: (fn: () => void, ms: number) => unknown;
  private clearTimer: (t: unknown) => void;
  private onRenew: (why: string) => void;
  private wire: Wire;
  private ears: Ears;
  private player: Player;
  private emit: (ev: RtEvent) => void;
  closed = false;

  // (no parameter properties: Node runs this file with type stripping only, test/gemini-host.test.mjs)
  constructor(wire: Wire, ears: Ears, player: Player, emit: (ev: RtEvent) => void, opts: BridgeOpts = {}) {
    this.wire = wire;
    this.ears = ears;
    this.player = player;
    this.emit = emit;
    this.p = opts.prefix ?? `g${rand()}`;
    this.native = opts.turns === "gemini"; // B215: hybrid unless native is asked for
    this.instructions = opts.instructions ?? "";
    this.transcribe = opts.transcribe !== false;
    this.mintedTranscribe = this.transcribe;
    this.gate = !this.native; // native: replies are dropped until the app says the floor is the host's (index.ts on open)
    this.model = opts.model ?? "gemini-live-1";
    this.cap = opts.maxOutput ?? "inf";
    // B173: the app ducks on a sound and cuts on words; Gemini cuts on speech itself in native turns (its interrupted)
    this.turnDetection = this.native
      ? { type: "gemini_vad", create_response: false, interrupt_response: false }
      : opts.earsTurnDetection?.type // review P3: what the ears really run (B216: server_vad), not what an OpenAI host would
        ? { ...opts.earsTurnDetection, create_response: false, interrupt_response: false }
        : { type: "semantic_vad", eagerness: opts.eagerness || "low", create_response: false, interrupt_response: false };
    this.now = opts.now ?? (() => Date.now());
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    this.onRenew = opts.onRenew ?? (() => {});
  }
  private id(kind: string) {
    return `${this.p}_${kind}${++this.n}`;
  }

  /** what session.ts reads on open: the turn detection in force (create_response and interrupt_response off) */
  sessionEvent(type: "session.created" | "session.updated" = "session.created"): RtEvent {
    return { type, session: { type: "realtime", provider: "gemini", model: this.model, audio: { input: { turn_detection: { ...this.turnDetection } } } } };
  }

  private get live(): Head | undefined {
    return this.heads.find((h) => !h.cancelled);
  }
  /** Gemini is making a reply nobody cut, or its audio plays */
  private busy() {
    return !!this.live || this.playing !== null;
  }

  /* ---------------------------------------------------------------- the voice session's events (OpenAI client) */

  clientEvent(ev: RtEvent) {
    if (this.closed) return;
    this.inClient++;
    try {
      this.client(ev);
    } finally {
      this.inClient--;
    }
  }
  private inClient = 0;
  private client(ev: RtEvent) {
    switch (ev.type) {
      case "conversation.item.create":
        return this.item(ev);
      case "response.create":
        return this.request();
      case "response.cancel":
        return this.cancel(ev.response_id);
      case "output_audio_buffer.clear":
        return this.player.clear();
      case "input_audio_buffer.commit":
      case "input_audio_buffer.clear":
        if (!this.native) this.ears.send(ev); // the app closes a turn the ears still hold (B96)
        return;
      case "session.update":
        return this.update(ev);
      // what the app decided about a turn (index.ts hands these to a Gemini host only)
      case "conn.turn":
        // B215 review: only a wordless drop is a false start whose later words open a new turn; any other ruling (a
        // stop, a turn for another agent) holds for the words of that same turn that Gemini transcribes late
        if (ev.verdict === "drop" && ev.why === "no words") this.wordless(ev.item_id);
        if (ev.verdict === "drop" || ev.verdict === "stop") this.notForHost(ev.item_id);
        // B215: a turn the app took that this detector never started (the captions heard it): Gemini's last answer is
        // not its answer, so the reply asked for next is made, not an empty one
        else if (this.native && ev.verdict === "reply" && typeof ev.item_id === "string" && !ev.item_id.startsWith(`${this.p}_`) && ev.item_id !== this.autoFor) this.answered = false;
        return;
      case "conn.quiet":
        // review P1: a screen change that was the whole answer (B143) rules on a turn whose activity already ended: it
        // never retires the activity open now, which is his next turn
        if (ev.why === "view") return;
        return this.notForHost(ev.item_id);
      case "conn.heard": // the app took the turn's words for an agent's own line coming back (B93): never his
        if ((ev.verdict === "echo" || ev.verdict === "unsure") && this.over?.item === ev.item_id) this.over = null;
        return;
      case "conn.gate": // native turns: the floor is the host's again, or another's (or a hold)
        this.gate = !!ev.open;
        return;
      case "conversation.item.delete": // no delete on Gemini: the server's sliding window bounds the talk (B187)
      default:
        return;
    }
  }

  private item(ev: RtEvent) {
    const item = (ev.item || {}) as Record<string, any>;
    const id = String(item.id || ev.event_id || this.id("item"));
    if (item.type === "function_call_output") {
      let output: unknown = item.output;
      try { output = JSON.parse(String(item.output)); } catch { /* text */ }
      // SILENT: Gemini never answers a result by itself; the app's response.create continues, or nothing does (B143)
      this.wire.send({ toolResponse: { functionResponses: [{ id: item.call_id, name: this.names.get(item.call_id) || "tool", response: { output }, scheduling: "SILENT" }] } });
      this.afterTool = true;
      this.answered = false;
      return this.ack(id, item);
    }
    const parts = partsOf(item);
    if (!parts.length || this.sent.has(id)) return this.ack(id, item); // nothing to send, or sent already (a retry)
    if (this.notes.some((x) => x.id === id)) return; // queued: acknowledged when it goes
    if (id.startsWith("now_")) // the newest facts replace any still waiting (each restates the whole room)
      for (const old of this.notes.filter((x) => x.id.startsWith("now_"))) { this.notes = this.notes.filter((x) => x !== old); this.ack(old.id, item); }
    this.notes.push({ id, parts });
    // the room's facts ([ROOM NOW]) ask for no new speech; a steer or a typed line does (a typed line is a new turn)
    if (!id.startsWith("now_")) this.answered = false;
    if (item.role === "user") this.afterTool = false;
    this.flushNotes();
  }
  private ack(id: string, item: Record<string, any>) {
    this.later({ type: "conversation.item.added", event_id: `${this.p}_ack_${id}`.slice(0, 64), item: { id, type: item.type || "message", role: item.role } });
  }

  /** notes go in at once, unless Gemini is speaking a live reply (a note there could cut it); a reply nobody hears
   *  yet may take it (the app pre-empts it with the note's news). Each is acknowledged once it is sent. */
  private flushNotes(force = false) {
    if (!this.notes.length) return;
    const l = this.live;
    if (!force && l?.audio) return;
    const notes = this.notes;
    this.notes = [];
    // native: an answer Gemini made before these facts reached it is asked again when the app wants it
    const held = this.heldHead();
    if (held && notes.some((x) => x.id.startsWith("now_"))) held.stale = true;
    // S24 B328: a [ROOM NOW] note goes as an update of the last one (nothing at all when nothing changed)
    const turns = notes.map((x) => ({ role: "user", parts: x.id.startsWith("now_") ? this.nowParts(x.parts) : x.parts })).filter((t) => t.parts.length);
    const ackAll = () => {
      for (const x of notes) {
        this.sent.add(x.id);
        if (this.sent.size > 500) this.sent.delete(this.sent.values().next().value!);
        this.ack(x.id, { type: "message", role: "system" });
      }
    };
    // acknowledged once the socket has written it (a resumption holds it until its setup is done; a failed one never)
    if (!turns.length) return ackAll(); // (each ack goes out a moment later, as a written note's does)
    this.wire.send({ clientContent: { turns, turnComplete: false } }, ackAll);
  }
  /** S24 B328: a [ROOM NOW] note's parts as they go: whole, as an update of the last one, or none (nothing changed) */
  private nowParts(parts: Record<string, unknown>[]): Record<string, unknown>[] {
    const text = parts.length === 1 && typeof parts[0].text === "string" ? (parts[0].text as string) : null;
    if (text === null) { this.nowLast = ""; this.nowUpdates = 0; return parts; } // a picture in it: whole, and the next whole too
    const d = this.nowUpdates < NOW_FULL_EVERY ? nowDelta(this.nowLast, text) : null;
    this.nowLast = text;
    if (d === null) { this.nowUpdates = 0; return parts; }
    if (!d) return [];
    this.nowUpdates++;
    return [{ text: d }];
  }

  /** the app asks for a reply (response.create) */
  private request() {
    if (this.native) {
      // Gemini's own answer to his turn, held for this verdict: it plays now
      const held = this.heldHead();
      if (held) return this.release(held);
    }
    if (this.native && !this.afterTool && !this.notes.length) {
      // Gemini answered his turn by itself: that answer is the one asked for
      if (this.answered) return this.empty();
      // he is ending his turn, or just did: Gemini's own answer is coming; the request takes it (a steer or a tool result
      // in between makes it a plain turn; none within BIND_MS, and it is asked for)
      const h = this.human;
      if (h && h.item !== this.autoFor && h.stoppedAt !== -1 && (h.stoppedAt === 0 || this.now() - h.stoppedAt < BIND_MS) && !this.live) {
        if (this.bound) return;
        this.bound = { timer: this.setTimer(() => { if (this.bound) { this.bound = null; this.trigger(); } }, BIND_MS) };
        return;
      }
    }
    this.trigger();
  }
  /** a request with nothing to add: an empty reply, as OpenAI would close one that chose silence */
  private empty() {
    const id = this.id("resp");
    this.later({ type: "response.created", event_id: `${id}_c`, response: { id, status: "in_progress", output: [] } });
    this.later({ type: "response.done", event_id: `${id}_d`, response: { id, object: "realtime.response", status: "completed", model: this.model, output: [] } });
  }
  private newHead(via: Head["via"]): Head {
    const n = ++this.n;
    const head: Head = { id: `${this.p}_resp${n}`, item: `${this.p}_msg${n}`, via, at: this.now(), cancelled: false, heard: false, audio: false, transcript: "", calls: [], usage: null, retried: false };
    this.heads.push(head);
    return head;
  }

  private trigger() {
    if (this.bound) {
      this.clearTimer(this.bound.timer);
      this.bound = null;
    }
    this.prune();
    if (!this.afterTool) this.seenCalls.clear(); // a new turn (spoken, typed, the greeting): a call it asks for again is new
    this.afterTool = false;
    this.answered = false;
    // hybrid: words he said over the host's line that cut nothing (B173), and are now being answered: Gemini hears them
    const o = this.over;
    this.over = null;
    if (!this.native && !this.activity && o?.text && this.now() - o.to < OVER_MS) this.open(o.from, o.chunks);
    const head = this.newHead(this.activity ? "activity" : "content");
    if (this.unheard) {
      this.unheard = false;
      this.notes.push({ id: this.id("unheard"), parts: [{ text: UNHEARD_NOTE }] });
    }
    this.flushNotes(true);
    // B277 review: the watchdog starts once the ask is on the socket (behind a reconnection's setup it can wait seconds)
    const sent = () => this.armWatchdog(head);
    if (this.activity) {
      if (this.retired) this.wire.send({ clientContent: { turns: [{ role: "user", parts: [{ text: RETIRED_NOTE }] }], turnComplete: false } });
      head.replayRetired = this.retired; // B277 review: a replay says it again, before its end
      this.retired = false;
      this.activity = false;
      head.replay = this.turnAudio;
      this.turnAudio = [];
      this.wire.send({ realtimeInput: { activityEnd: {} } }, sent);
    } else this.wire.send({ clientContent: { turnComplete: true } }, sent);
    this.held = null;
    this.later({ type: "response.created", event_id: `${head.id}_c`, response: { id: head.id, status: "in_progress", output: [] } });
  }

  private armWatchdog(head: Head) {
    if (this.watchdog) this.clearTimer(this.watchdog);
    this.watchdog = this.setTimer(() => {
      this.watchdog = null;
      if (this.closed || head.heard || head.cancelled || !this.heads.includes(head)) return;
      if (!head.retried) {
        // an activity with no speech Gemini could hear produces nothing at all (probed): ask with a plain turn
        head.retried = true;
        head.via = "content";
        this.wire.send({ clientContent: { turnComplete: true } });
        this.armWatchdog(head);
      } else this.finish(head, "completed"); // it chose silence
    }, WATCHDOG_MS);
  }

  /** cut replies that never said a word and are long past their trigger: Gemini will send nothing for them */
  private prune() {
    const t = this.now();
    this.heads = this.heads.filter((h) => !(h.cancelled && !h.heard && t - h.at > WATCHDOG_MS));
  }

  private cancel(responseId?: string) {
    const head = (responseId && this.heads.find((h) => h.id === responseId && !h.cancelled)) || this.live;
    if (!head) return;
    head.cancelled = true;
    if (this.watchdog && !this.live) {
      this.clearTimer(this.watchdog);
      this.watchdog = null;
    }
    this.done(head, "cancelled");
    if (head.audio) this.player.end(head.id); // what is queued plays out (or the app clears it): its stop still comes
    // (kept until Gemini's boundary for it: its late interrupted and turnComplete must not end the next reply)
    // hybrid: the human cut it: their words reach Gemini, which stops its line at the server
    if (!this.native && (this.held !== null || this.speechOn)) this.open(this.held ?? this.now() - PREROLL_MS);
    this.flushNotes();
  }

  /** the app answers none of what the open activity holds: it stops taking the mic, and the next reply is told */
  private retire() {
    if (this.native || !this.activity) return;
    this.retired = true;
    this.tailUntil = 0;
    this.speechOn = false; // the app closed the turn itself (its commit came before the ears' stop): nothing more goes; a new speech start reopens it
  }
  /** the app ruled his turn out (not the host's, a noise, a stop) */
  private notForHost(item?: string) {
    if (!this.native) return this.retire();
    if (!item) return;
    this.quietItems.add(item);
    if (this.quietItems.size > 50) this.quietItems.delete(this.quietItems.values().next().value!);
    const h = this.heldHead();
    if (h && h.forItem === item) this.dropHead(h);
  }
  /** B215: a turn the app dropped as a sound with no words (a false start) is over: words that come later are a new
   *  turn's, not 17 s of speech filed under a noise (12:12:59, Test 4) */
  private wordless(item?: string) {
    if (this.native && item && this.human?.item === item && !this.human.text) this.human.stoppedAt = -1;
  }
  /** native: Gemini's answer still held for the app's verdict */
  private heldHead(): Head | undefined {
    return this.parked ?? this.heads.find((h) => h.held && !h.cancelled);
  }
  /** native: the app wants Gemini's held answer: announced and played from its start, or made again if facts changed */
  private release(head: Head) {
    if (this.holdTimer) this.clearTimer(this.holdTimer);
    this.holdTimer = null;
    if (this.bound) { this.clearTimer(this.bound.timer); this.bound = null; }
    if (head.stale) {
      this.dropHead(head, false);
      return this.trigger(); // a plain turn: it interrupts the old answer at Gemini, and reads the new facts
    }
    head.held = false;
    this.answered = true;
    this.out({ type: "response.created", event_id: `${head.id}_c`, response: { id: head.id, status: "in_progress", output: [] } });
    for (const b of head.buf ?? []) {
      if ("a" in b) { head.audio = true; this.player.push(head.id, b.a); }
      else if ("t" in b) this.out({ type: "response.output_audio_transcript.delta", event_id: `${head.id}_t${this.n++}`, response_id: head.id, item_id: head.item, output_index: 0, content_index: 0, delta: b.t });
      else this.emitCall(head, b.c);
    }
    head.buf = [];
    if (head === this.parked) {
      this.parked = null;
      this.finish(head, "completed");
    }
  }
  /** native: Gemini's answer is not wanted: nobody hears it, its calls never run, the next reply is told */
  private dropHead(head: Head, tell = true) {
    if (head === this.parked) this.parked = null;
    head.held = false;
    head.cancelled = true;
    head.silent = true;
    head.buf = [];
    for (const c of head.calls) this.wire.send({ toolResponse: { functionResponses: [{ id: c.call_id, name: c.name, response: { output: { ok: false, skipped: "the reply was not wanted: never heard" } }, scheduling: "SILENT" }] } });
    head.calls = [];
    if (head.usage && !head.usageReported) { head.usageReported = true; this.usage(head.id, head.usage); }
    if (tell) this.unheard = true;
  }

  private update(ev: RtEvent) {
    const s = (ev.session || {}) as Record<string, any>;
    if (typeof s.instructions === "string" && s.instructions !== this.instructions) {
      const note = instructionsUpdate(this.instructions, s.instructions);
      this.instructions = s.instructions;
      if (note) {
        this.notes.push({ id: this.id("instr"), parts: [{ text: note }] });
        this.flushNotes();
      }
    }
    if ("max_output_tokens" in s && s.max_output_tokens !== undefined && s.max_output_tokens !== this.cap) {
      // the token locked the cap: a new one needs a new session, made at a quiet moment (not reported as applied)
      this.capWanted = s.max_output_tokens;
      this.maybeRenew();
    }
    const input = s.audio?.input as Record<string, any> | undefined;
    if (input) {
      const out: Record<string, unknown> = {};
      if (!this.native && input.turn_detection) {
        const { type, eagerness, silence_duration_ms, prefix_padding_ms } = input.turn_detection;
        const next = type ?? this.turnDetection.type;
        // a change of kind starts from the new kind's own fields (server_vad's silence never rides on semantic_vad)
        const base = next === this.turnDetection.type ? this.turnDetection : { create_response: false, interrupt_response: false };
        const silence = next === "semantic_vad" ? {} : { ...(silence_duration_ms ? { silence_duration_ms } : {}), ...(prefix_padding_ms ? { prefix_padding_ms } : {}) };
        this.turnDetection = { ...base, type: next, ...(eagerness ? { eagerness } : {}), ...silence };
        if (next === "semantic_vad" && !this.turnDetection.eagerness) this.turnDetection.eagerness = "low";
        const { create_response: _c, interrupt_response: _i, ...wire } = this.turnDetection;
        out.turn_detection = next === "semantic_vad" ? { type: next, eagerness: this.turnDetection.eagerness } : wire;
      }
      if (!this.native && "noise_reduction" in input) out.noise_reduction = input.noise_reduction;
      // transcription off: the ears still find the turns, but no word of his leaves the bridge (the privacy switch)
      if ("transcription" in input) {
        this.transcribe = !!input.transcription;
        if (!this.transcribe && this.human) this.human.text = ""; // words heard while it was on stay with that time; nothing after
        if (input.transcription && !this.native) out.transcription = input.transcription;
        // native: a session minted without Gemini's transcript cannot start one: renewed at a quiet moment
        if (this.native && this.transcribe && !this.mintedTranscribe) { this.mintedTranscribe = true; this.capWanted ??= this.cap; this.maybeRenew(); }
      }
      if (Object.keys(out).length) this.ears.send({ type: "session.update", session: { type: "transcription", audio: { input: out } } });
    }
    const echo = this.sessionEvent("session.updated");
    if (this.capWanted === null && this.cap !== "inf") (echo.session as Record<string, unknown>).max_output_tokens = this.cap;
    this.later(echo);
  }
  private maybeRenew() {
    if (this.capWanted !== null && this.idle()) {
      const why = this.capWanted === this.cap ? "transcription was turned on" : "the reply cap changed (router mode)";
      this.capWanted = null;
      this.onRenew(why);
    }
  }

  /* ---------------------------------------------------------------- the ears (hybrid turns) */

  earsEvent(ev: RtEvent) {
    if (this.closed) return;
    // the ears' own session is a transcription one: the host's turn detection is ours (B173)
    if (ev.type === "session.created" || ev.type === "session.updated") return;
    if (ev.type === "input_audio_buffer.speech_started") {
      this.speechOn = true;
      this.afterTool = false; // a new turn of his: a call it asks for again is a new call
      const from = this.now() - PREROLL_MS;
      if (this.activity) this.resend(from); // the activity stayed open across a pause: this speech goes in too
      else if (!this.busy()) this.open(from);
      else if (this.held === null) this.held = from;
    } else if (ev.type === "input_audio_buffer.speech_stopped") {
      this.speechOn = false;
      this.tailUntil = this.now() + TAIL_MS; // the mic stops going to Gemini after the last syllable (P1)
      // a sound over the host's line that ended and cut nothing: a noise, its echo, or words that did not mean to stop
      // it. Not sent now; its audio is kept until its words are known
      if (!this.activity && this.busy() && this.held !== null) {
        const from = this.held;
        this.over = { item: String(ev.item_id || ""), from, to: this.now(), text: null, chunks: this.ring.filter((c) => c.at >= from) };
      }
      if (!this.activity && this.busy()) this.held = null;
    } else if (ev.type === "conversation.item.input_audio_transcription.completed" && this.over && ev.item_id === this.over.item) {
      this.over.text = String(ev.transcript || "").trim();
    }
    if (!this.transcribe && /^conversation\.item\.input_audio_transcription\./.test(ev.type)) {
      // transcription off: as an OpenAI host with none, no transcript event at all (an empty one would read as "nobody
      // spoke"); what the ears cost is still billed
      if (ev.type.endsWith(".completed") && ev.usage) this.emit({ type: "conn.stt", event_id: `${this.p}_stt_${ev.item_id}`, item_id: ev.item_id, usage: ev.usage });
      return;
    }
    this.emit(ev);
  }

  /* ---------------------------------------------------------------- the microphone */

  micChunk(b64: string, at = this.now()) {
    if (this.closed) return;
    this.ring.push({ at, b64 });
    while (this.ring.length && this.ring[0].at < at - RING_MS) this.ring.shift();
    if (this.native) return this.nativeMic(b64, at);
    if (this.activity && (this.speechOn || at < this.tailUntil)) this.send(b64, at);
  }
  private send(b64: string, at: number) {
    this.lastSentAt = at;
    if (this.activity && !this.native && this.turnAudio.length < TURN_AUDIO_MAX) this.turnAudio.push({ at, b64 });
    this.wire.send({ realtimeInput: { audio: { data: b64, mimeType: "audio/pcm;rate=16000" } } });
  }
  private resend(from: number) {
    for (const c of this.ring) if (c.at >= from && c.at > this.lastSentAt) this.send(c.b64, c.at);
  }
  private open(from: number, chunks?: { at: number; b64: string }[]) {
    this.held = null;
    this.over = null;
    if (this.activity) return;
    this.activity = true;
    this.retired = false;
    this.turnAudio = [];
    this.wire.send({ realtimeInput: { activityStart: {} } });
    for (const c of chunks ?? this.ring) if (c.at >= from) this.send(c.b64, c.at);
  }

  /** native turns: the mic streams to Gemini's own detector, unless another holds the floor or he is muted */
  private nativeMic(b64: string, at: number) {
    // a muted track sends digital zero: nothing to hear, and nothing to learn the room's floor from
    if (zero(b64)) return;
    const v = this.vad.push(dbOf(b64), 40, this.playing !== null);
    if (v === "start") {
      this.heardDone(); // the turn before, if its words are still open
      this.answered = false; // a new turn of his: Gemini has not answered it yet
      this.afterTool = false;
      this.human = { item: this.id("item"), text: "", stoppedAt: 0 };
      // B215: what the detector judged on rides with the event (the feed logs it), so a false start can be read back
      this.emit({ type: "input_audio_buffer.speech_started", event_id: `${this.human.item}_s`, item_id: this.human.item, audio_start_ms: at, vad: { ...this.vad.last, playing: this.playing !== null } });
    } else if (v === "stop" && this.human) {
      if (this.human.stoppedAt !== -1) this.human.stoppedAt = this.now(); // (-1: its words are on the record already)
      this.emit({ type: "input_audio_buffer.speech_stopped", event_id: `${this.human.item}_e`, item_id: this.human.item, audio_end_ms: at, vad: { ...this.vad.last } });
    }
    // Gemini hears every turn, the ones another agent owns too: its transcript is how the room routes them
    // ("Conn, you can talk again", a walkthrough control). Its answer to a turn that is not the host's is dropped (auto)
    this.send(b64, at);
  }
  /** native turns: what Gemini heard him say (it comes as his turn ends) */
  private heardText(text: string) {
    if (!this.transcribe) return; // never kept while transcription is off
    if (!this.human || this.human.stoppedAt === -1) {
      // words with no sound the detector caught (a quiet voice): their own turn, and Gemini has not answered it (B215:
      // 12:13:39, "turn the room in light mode" got an empty reply because the last answer still counted)
      this.human = { item: this.id("item"), text: "", stoppedAt: this.now() };
      this.answered = false;
      // review P2: a quiet voice under the detector's floor, heard only by Gemini: the app gets the turn's bounds (its
      // turn keeper judges it, and Gemini's held answer gets a verdict), unless Gemini is still answering or the words
      // trail the turn it just closed
      if (!this.busy() && !this.parked && this.now() - this.heardDoneAt > TRAIL_MS) {
        const at = this.now();
        this.emit({ type: "input_audio_buffer.speech_started", event_id: `${this.human.item}_s`, item_id: this.human.item, audio_start_ms: at, by: "gemini" });
        this.emit({ type: "input_audio_buffer.speech_stopped", event_id: `${this.human.item}_e`, item_id: this.human.item, audio_end_ms: at, by: "gemini" });
      }
    }
    this.human.text += text;
    if (this.transcribe) this.emit({ type: "conversation.item.input_audio_transcription.delta", event_id: `${this.human.item}_d${this.n++}`, item_id: this.human.item, delta: text });
  }
  private heardDone() {
    const h = this.human;
    if (!h || h.stoppedAt === -1 || !h.text || !this.transcribe) return;
    this.emit({ type: "conversation.item.input_audio_transcription.completed", event_id: `${h.item}_f`, item_id: h.item, transcript: h.text.trim() });
    h.stoppedAt = -1; // done: its words are on the record
    this.heardDoneAt = this.now();
  }

  /* ---------------------------------------------------------------- the player */

  audio(state: "started" | "stopped" | "cleared", resp: string | null) {
    if (this.closed) return;
    if (state === "started") {
      this.playing = resp;
      this.out({ type: "output_audio_buffer.started", event_id: `${resp}_as${this.n++}`, response_id: resp });
      return;
    }
    if (this.playing === null && state === "cleared") return;
    this.playing = null;
    this.out({ type: state === "stopped" ? "output_audio_buffer.stopped" : "output_audio_buffer.cleared", event_id: `${resp}_a${state[0]}${this.n++}`, response_id: resp });
    // hybrid: the line is over and the human still talks over its end: what they said over it reaches Gemini
    if (this.held !== null && this.speechOn && !this.busy()) this.open(this.held);
    else if (!this.busy()) this.held = null;
    this.maybeRenew();
  }

  /* ---------------------------------------------------------------- Gemini's messages */

  serverMessage(m: Record<string, any>) {
    if (this.closed || !m) return;
    this.prune();
    const sc = m.serverContent as Record<string, any> | undefined;
    // "<no speech>" is Gemini's transcript of a turn it chose not to voice (smoke test, 17 Dec): not words, not output
    if (sc?.outputTranscription?.text && /^\s*<no speech>\s*$/i.test(sc.outputTranscription.text)) delete sc.outputTranscription;
    if (this.native && sc?.inputTranscription?.text) this.heardText(String(sc.inputTranscription.text));
    // native: output with no reply waiting for it is Gemini answering his turn by itself
    const output = !!(m.toolCall?.functionCalls?.length || sc?.modelTurn?.parts?.length || sc?.outputTranscription?.text);
    if (this.native && output && !this.heads.length) this.auto();
    if (m.usageMetadata) {
      const u = usageOf(m.usageMetadata);
      const head = this.heads[0];
      if (head && !head.cancelled) head.usage = addUsage(head.usage, u);
      else this.usage(head?.id ?? this.lastDone, u); // a closed reply's late cost, on its own id
    }
    if (m.toolCall?.functionCalls) this.calls(m.toolCall.functionCalls);
    if (sc) {
      const head = this.heads[0];
      if (head && (output || sc.interrupted || sc.turnComplete)) { head.heard = true; head.replay = undefined; }
      for (const p of sc.modelTurn?.parts || []) {
        if (!p.inlineData?.data || !head || head.cancelled) continue;
        if (head.held) { head.buf!.push({ a: p.inlineData.data }); continue; }
        head.audio = true;
        this.player.push(head.id, p.inlineData.data);
      }
      const text = sc.outputTranscription?.text;
      if (text && head && !head.cancelled) {
        head.transcript += text;
        if (head.held) head.buf!.push({ t: text });
        else this.out({ type: "response.output_audio_transcript.delta", event_id: `${head.id}_t${head.transcript.length}`, response_id: head.id, item_id: head.item, output_index: 0, content_index: 0, delta: text });
      }
      if (sc.interrupted && head?.held) this.dropHead(head, false); // he went on: Gemini stopped an answer nobody heard
      else if (sc.interrupted && head && !head.cancelled) {
        // Gemini stopped the line: he spoke over it (native), or the next trigger came early. It is over, and so is its audio
        head.cancelled = true;
        this.player.clear();
        this.done(head, "cancelled");
      }
      if (sc.turnComplete) this.turnComplete();
    }
  }

  /** native: Gemini answers the human by itself. The app's request made meanwhile is this reply; otherwise it is an
   *  auto-response, as OpenAI's server once made them, and a request that follows it is answered by it */
  private auto() {
    // Gemini decided his turn ended: the app hears that now (the light detector waits longer), with his words
    const h = this.human;
    if (this.vad.speaking && h && h.stoppedAt === 0) {
      this.vad.speaking = false;
      h.stoppedAt = this.now();
      this.emit({ type: "input_audio_buffer.speech_stopped", event_id: `${h.item}_e`, item_id: h.item, by: "gemini" });
    }
    const forItem = h?.item;
    const sameTurn = forItem !== undefined && forItem === this.autoFor; // Gemini answering the same turn again
    this.autoFor = forItem;
    this.heardDone();
    const head = this.newHead("auto");
    head.forItem = forItem;
    head.held = true;
    head.buf = [];
    if (!this.afterTool && !sameTurn) this.seenCalls.clear(); // a repeat of its own calls for the same turn is dropped
    // the app's verdict decides: not the host's floor, or a turn it ruled out: never heard
    if (!this.gate || (forItem && this.quietItems.has(forItem))) return this.dropHead(head);
    if (this.bound) return this.release(head); // the app asked already
    if (this.holdTimer) this.clearTimer(this.holdTimer);
    this.holdTimer = this.setTimer(() => { this.holdTimer = null; if (head.held) this.dropHead(head); }, HOLD_MAX_MS);
  }

  private calls(list: { id?: string; name?: string; args?: unknown }[]) {
    const head = this.heads[0];
    if (head) head.heard = true;
    for (const f of list) {
      const call_id = String(f.id || this.id("call"));
      const name = String(f.name || "");
      this.names.set(call_id, name);
      if (this.names.size > 200) this.names.delete(this.names.keys().next().value!);
      const key = callKey(name, f.args);
      const seen = this.seenCalls.get(key);
      const repeat = seen !== undefined && this.now() - seen < REPEAT_MS;
      if (!head || head.cancelled || repeat) {
        // nobody will run it: Gemini is told so, silently
        this.wire.send({ toolResponse: { functionResponses: [{ id: call_id, name, response: { output: { ok: false, skipped: repeat ? "a repeat of a call already made" : "the reply was cut off" } }, scheduling: "SILENT" }] } });
        continue;
      }
      this.seenCalls.set(key, this.now());
      const call: Call = { call_id, name, arguments: JSON.stringify(f.args ?? {}) };
      head.calls.push(call);
      const item = { id: `${this.p}_fc_${call_id}`.slice(0, 32), type: "function_call", status: "completed", ...call };
      if (head.held) head.buf!.push({ c: item }); // runs only if the app wants this answer
      else this.emitCall(head, item);
    }
  }
  private emitCall(head: Head, item: Record<string, unknown>) {
    this.out({ type: "response.output_item.added", event_id: `${head.id}_oa_${item.call_id}`, response_id: head.id, item: { ...item, status: "in_progress" } });
    this.out({ type: "response.output_item.done", event_id: `${head.id}_od_${item.call_id}`, response_id: head.id, item });
  }

  private turnComplete() {
    const head = this.heads.shift();
    // (a turn Gemini chose not to voice, "Quick question." before a pause, closes none of his words: they go on)
    if (this.native && head) this.heardDone();
    if (!head) return;
    if (this.watchdog && !this.heads.some((h) => !h.cancelled)) {
      this.clearTimer(this.watchdog);
      this.watchdog = null;
    }
    if (head.held && !head.cancelled) {
      if (this.parked) this.dropHead(this.parked);
      this.parked = head; // complete, still waiting for the app's verdict
    } else if (!head.cancelled) this.finish(head, "completed");
    else this.lastDone = head.id;
    this.flushNotes();
    // hybrid: a sound held over the line, still going now Gemini is idle and nothing plays
    if (this.held !== null && this.speechOn && !this.busy()) this.open(this.held);
    this.maybeRenew();
  }

  private finish(head: Head, status: "completed" | "cancelled") {
    this.heads = this.heads.filter((h) => h !== head);
    if (head.transcript) this.out({ type: "response.output_audio_transcript.done", event_id: `${head.id}_tdone`, response_id: head.id, item_id: head.item, output_index: 0, content_index: 0, transcript: head.transcript });
    if (head.audio) this.player.end(head.id);
    this.done(head, status);
  }

  private done(head: Head, status: "completed" | "cancelled") {
    this.lastDone = head.id;
    const output: Record<string, unknown>[] = head.calls.map((c) => ({ id: `${this.p}_fc_${c.call_id}`.slice(0, 32), type: "function_call", status: "completed", ...c }));
    if (head.transcript) output.push({ id: head.item, type: "message", role: "assistant", status: status === "completed" ? "completed" : "incomplete", content: [{ type: "output_audio", transcript: head.transcript }] });
    const usage = head.usage && !head.usageReported ? head.usage : null; // a cut reply keeps what it cost so far
    if (usage) head.usageReported = true;
    this.out({ type: "response.done", event_id: `${head.id}_done`, response: { id: head.id, object: "realtime.response", status, model: this.model, ...(status === "cancelled" ? { status_details: { type: "cancelled", reason: "client_cancelled" } } : {}), output, ...(usage ? { usage } : {}) } });
  }
  /** usage that belongs to a reply already closed (a cut one, or metadata after its end): billed on its own id */
  private usage(responseId: string, u: Usage | null) {
    if (!u) return;
    this.out({ type: "conn.usage", event_id: `${responseId || this.p}_u${this.n++}`, response_id: responseId || `${this.p}_unknown`, model: this.model, usage: u });
  }

  /** what OpenAI acknowledges on the wire comes a moment later, never inside the call that caused it */
  private later(ev: RtEvent) {
    queueMicrotask(() => {
      if (!this.closed) this.emit(ev);
    });
  }
  /** an event out: a moment later while the voice session is still inside the send that caused it */
  private out(ev: RtEvent) {
    if (this.inClient) this.later(ev);
    else this.emit(ev);
  }

  /** nothing in flight: no reply being made or playing, no human audio being sent */
  idle() {
    return !this.heads.length && this.playing === null && !this.activity && !this.parked && !this.vad.speaking && !(this.native && this.human?.stoppedAt === 0);
  }
  /** the connection dropped: a reply Gemini had begun is over (its audio here plays out); one it had not begun is
   *  asked again on the new connection (reconnected) */
  reconnecting() {
    // S24 B328: the next [ROOM NOW] goes whole (a resumption that fails starts a context with none of the notes)
    this.nowLast = "";
    this.nowUpdates = 0;
    for (const h of this.heads) {
      if (h.cancelled) continue;
      if (!h.heard) { h.retry = true; continue; }
      h.cancelled = true;
      this.done(h, "cancelled");
      if (h.audio) this.player.end(h.id);
    }
    this.heads = this.heads.filter((h) => h.retry);
    if (this.watchdog) this.clearTimer(this.watchdog);
    this.watchdog = null;
    // B277 (Test 7, 18:07:35: "Conn, please focus us back on the canvas" landed as the connection ended). Everything
    // below waits behind the link's gate and reaches the new connection first, in this order: a turn already asked for
    // and not answered is heard again (its audio, then its end, which asks for the answer); a turn still being spoken
    // opens again from its first word, and the mic carries on into it
    for (const h of this.heads) {
      if (!h.replay?.length) continue;
      this.wire.send({ realtimeInput: { activityStart: {} } });
      for (const c of h.replay) this.wire.send({ realtimeInput: { audio: { data: c.b64, mimeType: "audio/pcm;rate=16000" } } });
      if (h.replayRetired) this.wire.send({ clientContent: { turns: [{ role: "user", parts: [{ text: RETIRED_NOTE }] }], turnComplete: false } });
      this.wire.send({ realtimeInput: { activityEnd: {} } });
      h.replayed = true;
    }
    const open = this.activity && !this.native ? this.turnAudio : null;
    const retired = this.retired;
    this.activity = false;
    if (open) {
      this.open(open[0]?.at ?? this.now(), open);
      this.retired = retired;
    }
  }
  /** B277: nothing in flight and nobody speaking (the human, or the host's line): a moment to change connections */
  quiet() {
    // B277 review: a retired activity (a noise, a stop, words to another agent) stays open on purpose but carries nothing
    // the host owes: quiet once he has stopped speaking
    const idle = !this.heads.length && this.playing === null && (!this.activity || this.retired) && !this.parked && !this.vad.speaking && !(this.native && this.human?.stoppedAt === 0);
    return idle && !this.speechOn && this.held === null && this.now() >= this.tailUntil;
  }
  /** a new connection carries the session on: an unanswered request is made again, and the human still talking is heard */
  reconnected() {
    this.flushNotes(true);
    for (const h of this.heads) if (h.retry) {
      h.retry = false;
      h.at = this.now();
      if (!h.replayed) this.wire.send({ clientContent: { turnComplete: true } }); // B277: a replayed turn's end asked already
      h.replayed = false;
      this.armWatchdog(h);
    }
    if (!this.native && this.speechOn && !this.busy()) this.open(this.now() - PREROLL_MS);
  }

  close() {
    this.closed = true;
    if (this.holdTimer) this.clearTimer(this.holdTimer);
    if (this.watchdog) this.clearTimer(this.watchdog);
    if (this.bound) this.clearTimer(this.bound.timer);
    this.watchdog = null;
    this.bound = null;
    this.heads = [];
    this.notes = [];
    this.ring = [];
  }
}
