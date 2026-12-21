// B60: each agent clip is measured once (fetched and decoded beside the <audio> element that plays it) and played at
// the gain that matches the realtime voice's level (lib/loudness.ts). B66: a clip is usually still being rendered when it
// starts, and can only be measured once it is whole: it starts at its speaker's last measured level (one voice keeps its
// level from line to line) and glides to its own, slowly, when the measure lands.
import { audioCtx, setClipGain, voiceLevel } from "./audio";
import { clipGain, DEFAULT_TARGET_DB, LATE_GLIDE_S, LIMITED_CEILING_DB, speechLevel, TYPICAL_CLIP, type Level } from "./loudness";

import { pausesIn } from "./voice/handover";

/** B93: where each clip is silent (s), so a line that was cut picks up at the start of a phrase */
const silences = new Map<string, number[]>();
export const clipPauses = (url: string) => silences.get(url) ?? [];
const STEP_S = 0.02;
function notePauses(url: string, x: Float32Array, rate: number) {
  const n = Math.round(rate * STEP_S);
  const rms: number[] = [];
  for (let i = 0; i + n <= x.length; i += n) {
    let sum = 0;
    for (let j = i; j < i + n; j++) sum += x[j] * x[j];
    rms.push(Math.sqrt(sum / n));
  }
  silences.set(url, pausesIn(rms, STEP_S));
  if (silences.size > MAX_KEPT) silences.delete(silences.keys().next().value as string);
}

const measured = new Map<string, Promise<Level | null>>();
const lastLevel = new Map<string, Level>();
const MAX_KEPT = 64;

/** The whole clip as a url that can be played from any point (the room's audio route has no byte ranges). */
export const wholeClip = async (url: string, signal?: AbortSignal) => {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`clip ${res.status}`);
  return URL.createObjectURL(await res.blob());
};

/** Start measuring a clip (at enqueue, so it is usually ready before it plays). */
export function measureClip(url: string): Promise<Level | null> {
  let p = measured.get(url);
  if (!p) {
    p = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const audio = await audioCtx().decodeAudioData(await res.arrayBuffer());
        const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
        notePauses(url, channels[0], audio.sampleRate);
        return speechLevel(channels, audio.sampleRate);
      } catch {
        return null; // plays at the level it started with
      }
    })();
    measured.set(url, p);
    if (measured.size > MAX_KEPT) measured.delete(measured.keys().next().value as string);
  }
  return p;
}

const target = () => voiceLevel.db(DEFAULT_TARGET_DB);

/** Set the gain for the clip about to play; `still()` says it is still the one playing when a late measure lands. */
export function applyClipGain(url: string, who: string | undefined, still: () => boolean) {
  const key = who || "director";
  const gain = (level: Level) => clipGain(level, target(), { ceilingDb: LIMITED_CEILING_DB });
  setClipGain(gain(lastLevel.get(key) ?? TYPICAL_CLIP));
  let settled = false;
  void measureClip(url).then((level) => {
    if (!level || !Number.isFinite(level.speechDb)) return; // not measured (it broke off, silence): no jump
    lastLevel.set(key, level);
    if (still()) setClipGain(gain(level), settled ? LATE_GLIDE_S : 0);
  });
  // a measure already in the cache resolves on the next microtask, before a syllable plays; a later one glides
  queueMicrotask(() => { settled = true; });
}
