// Web Audio: one analyser per stream (the mic, each voice session's remote stream, the director's clips),
// read in one animation loop. The orb, the pill and the mic meter read `levels` and `signal()`.
import { LiveLevel } from "./loudness";
import { heardLevel } from "./voice/logic";
import { getIds } from "./roster";
import { getState } from "./store";
import { ACTIVE_FPS, pacer } from "./pace";

/** keyed by "mic", "director" or a voice participant id */
export const levels: Record<string, number> = { mic: 0, director: 0 };
/** a category for the default tints, or any participant id (tinted by its roster colour) */
export type Speaker = "human" | "voice" | "director" | "none" | (string & {});

let ctx: AudioContext | null = null;
const analysers = new Map<string, { an: AnalyserNode; buf: Uint8Array<ArrayBuffer>; fbuf: Float32Array<ArrayBuffer> }>();
/** B60: the realtime voices' speech level, heard while they talk: the loudness the agents' clips are matched to */
export const voiceLevel = new LiveLevel();
let clipGainNode: GainNode | null = null;
/** B223: the barge-in duck, after the loudness gain (so a level measured late never lifts a ducked clip) */
let clipDuckNode: GainNode | null = null;
/** without Web Audio the element's volume carries both: the loudness gain (at most 1) times the duck */
let clipBase = 1;
let clipDuck = 1;
/** the microphone in the voice band only: a fan's energy sits below it (micDb) */
let micBand: { an: AnalyserNode; buf: Float32Array<ArrayBuffer> } | null = null;
const seenStreams = new Set<string>();
let elementSource: MediaElementAudioSourceNode | null = null;
let loopStarted = false;

export function audioCtx(): AudioContext {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}
export const hasAudioCtx = () => !!ctx;

/** One <audio> per voice session, and one for the director's clips. */
const voiceEls = new Map<string, HTMLAudioElement>();
export function voiceAudio(id: string): HTMLAudioElement {
  let el = voiceEls.get(id);
  if (!el) {
    el = Object.assign(document.createElement("audio"), { autoplay: true });
    document.body.append(el);
    voiceEls.set(id, el);
    if (sinkId) void (el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId?.(sinkId).catch(() => {});
  }
  return el;
}
export const directorAudio: HTMLAudioElement = Object.assign(document.createElement("audio"), { preload: "auto" });
directorAudio.crossOrigin = "anonymous";
document.body.append(directorAudio);

let sinkId: string | undefined;
export async function setSink(id: string | undefined) {
  sinkId = id;
  for (const el of [directorAudio, ...voiceEls.values()] as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> })[]) {
    await el.setSinkId?.(id || "default").catch(() => {});
  }
}

function addAnalyser(key: string, node: AudioNode) {
  const an = audioCtx().createAnalyser();
  an.fftSize = 512;
  node.connect(an);
  analysers.set(key, { an, buf: new Uint8Array(new ArrayBuffer(an.fftSize)), fbuf: new Float32Array(new ArrayBuffer(an.fftSize * 4)) });
  levels[key] = 0;
  startLoop();
}

function addMicBand(node: AudioNode) {
  const high = audioCtx().createBiquadFilter();
  const low = audioCtx().createBiquadFilter();
  const an = audioCtx().createAnalyser();
  high.type = "highpass"; high.frequency.value = 400; high.Q.value = -3; // Q is in dB for these two: -3 is Butterworth, no bump
  low.type = "lowpass"; low.frequency.value = 3500; low.Q.value = -3;
  an.fftSize = 2048; // 43 ms at 48 kHz
  node.connect(high).connect(low).connect(an);
  micBand = { an, buf: new Float32Array(new ArrayBuffer(an.fftSize * 4)) };
}
/** The mic's level now, in dBFS over the last 43 ms of the voice band; null while it cannot be measured. */
export function micDb(): number | null {
  if (!micBand || ctx?.state !== "running") return null;
  micBand.an.getFloatTimeDomainData(micBand.buf);
  let sum = 0;
  for (const v of micBand.buf) sum += v * v;
  return 20 * Math.log10(Math.max(1e-5, Math.sqrt(sum / micBand.buf.length)));
}

/** Analyse a MediaStream once per stream id (the mic, or a voice session's remote audio). */
export function analyseStream(key: string, stream: MediaStream) {
  if (seenStreams.has(stream.id)) return;
  seenStreams.add(stream.id);
  try {
    const source = audioCtx().createMediaStreamSource(stream);
    addAnalyser(key, source);
    if (key === "mic") addMicBand(source);
  } catch (e) {
    console.warn("analyser", key, e);
  }
}

/** B60: the gain for the clip now playing. Through Web Audio it may boost (a GainNode); without it (no gesture yet)
 *  the element's volume can only cut. `rampS`: glide to it (a level measured after the clip started). */
export function setClipGain(gain: number, rampS = 0) {
  const g = Math.max(0, Math.min(8, Number.isFinite(gain) ? gain : 1));
  if (clipGainNode && ctx) {
    const p = clipGainNode.gain;
    p.cancelScheduledValues(ctx.currentTime);
    if (rampS > 0) { p.setValueAtTime(p.value, ctx.currentTime); p.linearRampToValueAtTime(g, ctx.currentTime + rampS); } else p.setValueAtTime(g, ctx.currentTime);
    directorAudio.volume = 1;
  } else {
    clipBase = Math.min(1, g);
    directorAudio.volume = clipBase * clipDuck;
  }
}

/** B223: the clip's barge-in duck, the way Conn's voice is ducked (B173): DUCK_GAIN on the human's first sound, 0 over a
 *  short fade when it is cut, 1 again when the sound was no speech. `rampS`: glide to it. */
export function duckClip(gain: number, rampS = 0) {
  const g = Math.max(0, Math.min(1, Number.isFinite(gain) ? gain : 1));
  if (clipDuckNode && ctx) {
    const p = clipDuckNode.gain;
    p.cancelScheduledValues(ctx.currentTime);
    if (rampS > 0) { p.setValueAtTime(p.value, ctx.currentTime); p.linearRampToValueAtTime(g, ctx.currentTime + rampS); } else p.setValueAtTime(g, ctx.currentTime);
  } else {
    clipDuck = g;
    directorAudio.volume = clipBase * clipDuck;
  }
}

/** Route the director clip element through Web Audio once, so it can be analysed. Needs a gesture first. */
export function routeDirectorAudio() {
  if (elementSource || !ctx) return;
  try {
    elementSource = ctx.createMediaElementSource(directorAudio);
    // B60: clip -> gain (loudness matching, set per clip) -> speakers; the orb reads the level after the gain
    clipGainNode = ctx.createGain();
    clipDuckNode = ctx.createGain(); // B223
    // a brick-wall-ish limiter after the gain: a boosted peak (at most LIMITED_CEILING_DB) never clips the output
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.08;
    elementSource.connect(clipGainNode);
    clipGainNode.connect(clipDuckNode);
    clipDuckNode.connect(limiter);
    limiter.connect(ctx.destination);
    addAnalyser("director", limiter);
  } catch (e) {
    console.warn("director audio routing", e);
  }
}

function startLoop() {
  if (loopStarted) return;
  loopStarted = true;
  // B134: the levels are read 60 times a second at most (a 120 Hz screen asks twice as often, for nothing)
  const pace = pacer();
  const tick = (now: number) => {
    requestAnimationFrame(tick);
    if (!pace.due(now / 1000, ACTIVE_FPS)) return;
    for (const [key, { an, buf, fbuf }] of analysers) {
      an.getByteTimeDomainData(buf);
      // B60: a realtime voice's own speech (never the mic, never the clips) teaches the meter its level
      if (key !== "mic" && key !== "director") { an.getFloatTimeDomainData(fbuf); voiceLevel.add(fbuf); }
      let p = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = Math.abs(buf[i] - 128);
        if (v > p) p = v;
      }
      levels[key] = p / 128;
    }
    if (getState().muted) levels.mic = 0;
  };
  requestAnimationFrame(tick);
}

// Who is producing sound, with a short hold so the tint doesn't flicker between syllables.
let held: { speaker: Speaker; id: string | null } = { speaker: "none", id: null };
let heldUntil = 0;
/** B118: a voice was muted: a hold its first syllable set goes with it */
export function forgetVoice(id: string) {
  if (held.speaker === "voice" && (held.id === id || held.id === null)) heldUntil = 0;
}
/** `id` is the participant producing sound (for the roster colour); `speaker` the tint category. */
export function signal(): { level: number; speaker: Speaker; id: string | null } {
  const s = getState();
  const now = performance.now();
  const d = s.directorTalking ? Math.max(levels.director || 0, 0.08) : 0;
  // B118: a muted voice (a filler being made unheard) is analysed still, and left out here
  const { level: v, id: voiceId } = heardLevel(levels, [...voiceEls.keys()], s.speakingId, (k) => !!voiceEls.get(k)?.muted);
  const m = s.muted ? 0 : levels.mic;
  let out: { level: number; speaker: Speaker; id: string | null } = { level: 0, speaker: "none", id: null };
  // an aloud clip takes its speaker's tint: the director's clay, or a roster agent's own colour (v1.4)
  const clipWho = s.directorTalking && s.speakingId && s.speakingId !== getIds().director ? s.speakingId : null;
  if (d > 0.02 && d >= v) out = clipWho ? { level: d, speaker: "voice", id: clipWho } : { level: d, speaker: "director", id: null };
  else if (v > 0.03 || s.voiceTalking) out = { level: v, speaker: "voice", id: voiceId };
  else if (m > 0.06 || s.humanTalking) out = { level: m, speaker: "human", id: null };
  if (out.speaker !== "none") {
    held = { speaker: out.speaker, id: out.id };
    heldUntil = now + 450;
  } else if (now < heldUntil) out = { level: Math.max(v, m, d), speaker: held.speaker, id: held.id };
  // v1.4: the floor's holder (hand_floor to the director or an agent) tints the quiet orb
  else if (s.floorHolder) out = s.floorHolder === getIds().director ? { ...out, speaker: "director" } : { ...out, speaker: "voice", id: s.floorHolder };
  else if (s.presence.director === "busy") out.speaker = "director";
  return { ...out, level: Math.min(1, out.level * 1.4) };
}
