// B60 (10 Dec, round 4): "the Neon voice is way less loud than the live agent? That is awkward". The agents' spoken
// lines are gpt-4o-mini-tts clips the app plays itself; Conn is the realtime stream. They came out at different levels.
// Pure loudness maths (no DOM), shared by the clip player and the live meter, so both measure the same way:
// - speechLevel(): the gated mean power of 50 ms frames (silence and breaths left out, as LUFS gating does), in dBFS,
//   and the true sample peak;
// - clipGain(): the gain that brings a clip to the target, clamped (at most +12 dB up, 12 dB down) and never past the
//   peak ceiling (-1 dBFS), so a boost cannot clip;
// - LiveLevel: the same gated level, kept as a running estimate of the realtime voice while it talks: the target.

export const FRAME_MS = 50;
/** a frame quieter than this is silence, never speech (absolute gate) */
export const ABS_GATE_DB = -55;
/** frames more than this far under the ungated mean are pauses and breaths (relative gate, as in ITU BS.1770) */
export const REL_GATE_DB = -20;
/** the target before the meter has heard enough of the realtime voice (it learns Conn's level within a second of
 *  speech): a guess a little above the gpt-4o-mini-tts clips measured on 10 Dec (-21.5 to -25.4 dBFS gated) */
export const DEFAULT_TARGET_DB = -18;
export const MAX_BOOST_DB = 12;
export const MAX_CUT_DB = 12;
export const CEILING_DB = -1;
/** the clip player has a limiter after its gain (lib/audio.ts): a boost may push the rare peak this far past the
 *  ceiling and the limiter takes it back, so a clip with one loud consonant still reaches the target */
export const LIMITED_CEILING_DB = 2;

export type Level = { speechDb: number; peakDb: number };

const db = (power: number) => (power > 0 ? 10 * Math.log10(power) : -Infinity);
export const dbToGain = (d: number) => 10 ** (d / 20);

/** Gate a list of frame powers: drop silence, then pauses under the ungated mean; the mean power of the rest, in dB. */
export function gatedDb(powers: number[]): number {
  const loud = powers.filter((p) => db(p) > ABS_GATE_DB);
  if (!loud.length) return -Infinity;
  const mean = loud.reduce((a, b) => a + b, 0) / loud.length;
  const kept = loud.filter((p) => db(p) > db(mean) + REL_GATE_DB);
  return db(kept.reduce((a, b) => a + b, 0) / Math.max(1, kept.length));
}

/** The speech level and peak of decoded audio (one Float32Array per channel, samples in -1..1). */
export function speechLevel(channels: Float32Array[], sampleRate: number, frameMs = FRAME_MS): Level {
  const n = channels[0]?.length || 0;
  const size = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const powers: number[] = [];
  let peak = 0;
  for (let start = 0; start < n; start += size) {
    const end = Math.min(n, start + size);
    let sum = 0;
    for (const ch of channels) {
      for (let i = start; i < end; i++) {
        const v = ch[i];
        sum += v * v;
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
      }
    }
    powers.push(sum / ((end - start) * channels.length));
  }
  return { speechDb: gatedDb(powers), peakDb: peak > 0 ? 20 * Math.log10(peak) : -Infinity };
}

/** The linear gain that brings a clip at `level` to `targetDb`: clamped, and never pushing the peak past the ceiling.
 *  An unmeasured clip (silence, a decode failure) plays as it is. */
export function clipGain(level: Level | null | undefined, targetDb = DEFAULT_TARGET_DB, o: { maxBoostDb?: number; maxCutDb?: number; ceilingDb?: number } = {}): number {
  if (!level || !Number.isFinite(level.speechDb) || !Number.isFinite(targetDb)) return 1;
  const { maxBoostDb = MAX_BOOST_DB, maxCutDb = MAX_CUT_DB, ceilingDb = CEILING_DB } = o;
  let d = Math.max(-maxCutDb, Math.min(maxBoostDb, targetDb - level.speechDb));
  if (Number.isFinite(level.peakDb)) d = Math.min(d, ceilingDb - level.peakDb);
  return dbToGain(d);
}

/** B66: a line plays while it is still being rendered, so its own level comes a few seconds into it. Until then it plays
 *  at the gain of its speaker's last measured line, and a voice not heard yet at the middle of what gpt-4o-mini-tts was
 *  measured at on 10 Dec (-21.5 to -25.4 dBFS, peaks -6 to -10): about 2 dB off at worst. */
export const TYPICAL_CLIP: Level = { speechDb: -23.5, peakDb: -8 };
/** ...and the gain then moves to the line's own level this slowly: 2 dB over 1.5 s of speech is not heard as a step */
export const LATE_GLIDE_S = 1.5;

/** The realtime voice's speech level, measured while it plays: analyser frames in, a running gated level out. It keeps
 *  the last `keep` speech frames (about 40 s of talk at one frame per animation tick) so it follows the voice slowly. */
export class LiveLevel {
  private powers: number[] = [];
  private readonly keep: number;
  private readonly minFrames: number;
  constructor(keep = 2400, minFrames = 60) {
    this.keep = keep;
    this.minFrames = minFrames;
  }
  /** one analyser frame (samples in -1..1) */
  add(frame: Float32Array) {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const p = sum / Math.max(1, frame.length);
    if (db(p) <= ABS_GATE_DB) return; // silence between turns says nothing about the voice
    this.powers.push(p);
    if (this.powers.length > this.keep) this.powers.splice(0, this.powers.length - this.keep);
  }
  get frames() { return this.powers.length; }
  /** the measured level once enough speech was heard, else the fallback */
  db(fallback = DEFAULT_TARGET_DB): number {
    if (this.powers.length < this.minFrames) return fallback;
    const d = gatedDb(this.powers);
    return Number.isFinite(d) ? d : fallback;
  }
}
