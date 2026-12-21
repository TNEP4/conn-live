// Audio for the handover bench (scripts/handover-bench.mjs): macOS `say` phrases with exact thinking pauses, mixed with
// a laptop fan made by ffmpeg (brown and pink noise plus a blade hum) at a chosen signal-to-noise ratio. The random
// seeds are fixed, so the same scene always gives the same samples. Files stay in a cache folder outside the repo.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const RATE = 24000; // pcm16 mono, what the realtime API takes
const CACHE = process.env.HANDOVER_CACHE || path.join(os.tmpdir(), 'fermi-handover-audio');
const key = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const cached = (name, make) => {
  fs.mkdirSync(CACHE, { recursive: true });
  const f = path.join(CACHE, `${name}.pcm`);
  if (!fs.existsSync(f)) { const tmp = `${f}.${process.pid}.tmp`; make(tmp); fs.renameSync(tmp, f); }
  const b = fs.readFileSync(f); return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length - (b.length % 2)));
};
const ff = (args, out) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args, '-ar', String(RATE), '-ac', '1', '-f', 's16le', out]);

/** One spoken phrase, with the silence `say` adds at both ends cut off (so a pause is exactly as long as asked). */
export function phrase(text, voice = 'Samantha', wpm = 175) {
  const pcm = cached(`say-${key(`${voice}|${wpm}|${text}`)}`, (out) => {
    const aiff = `${out}.aiff`;
    execFileSync('say', ['-v', voice, '-r', String(wpm), '-o', aiff, text]);
    ff(['-i', aiff], out); fs.rmSync(aiff);
  });
  let a = 0; let b = pcm.length - 1;
  while (a < b && Math.abs(pcm[a]) < 200) a += 1;
  while (b > a && Math.abs(pcm[b]) < 200) b -= 1;
  return pcm.slice(a, b + 1);
}

/** The voice band as the app's level meter hears it (Web Audio's biquads: audio.ts micLevel): a fan's energy is lower. */
export function voiceBand(x) {
  const pass = (src, type, f) => {
    const w = (2 * Math.PI * f) / RATE; const al = Math.sin(w) / Math.SQRT2; const c = Math.cos(w); const a0 = 1 + al;
    const b1 = type === 'high' ? -(1 + c) : 1 - c; const b0 = type === 'high' ? (1 + c) / 2 : (1 - c) / 2;
    const out = new Float64Array(src.length); let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
    for (let i = 0; i < src.length; i += 1) { const y = (b0 * src[i] + b1 * x1 + b0 * x2 + 2 * c * y1 - (1 - al) * y2) / a0; x2 = x1; x1 = src[i]; y2 = y1; y1 = y; out[i] = y; }
    return out;
  };
  return pass(pass(x, 'high', 400), 'low', 3500);
}

/** A laptop fan at full speed: broadband brown and pink noise, the blade tone with one harmonic, a slow swell. */
export function fan(seconds) {
  const s = Math.ceil(seconds);
  return cached(`fan-v1-${s}`, (out) => ff(['-filter_complex',
    `anoisesrc=color=brown:duration=${s}:sample_rate=${RATE}:seed=7:amplitude=0.6[b];anoisesrc=color=pink:duration=${s}:sample_rate=${RATE}:seed=11:amplitude=0.35[p];`
    + `sine=frequency=187:duration=${s}:sample_rate=${RATE}[h1];sine=frequency=374:duration=${s}:sample_rate=${RATE}[h2];`
    + '[h1]volume=0.10[h1q];[h2]volume=0.05[h2q];[b][p][h1q][h2q]amix=inputs=4:normalize=0,tremolo=f=0.4:d=0.25[o]', '-map', '[o]'], out));
}
/** Sounds that are not steady: gusts over the mic, a fan spinning up, keys, breaths and a chair. 11 Dec: these open the
 *  detector's turn, the steady fan does not (docs/specs/b96-handover.md). */
const BURSTS = {
  gusts: (s) => [`anoisesrc=color=brown:duration=${s}:sample_rate=${RATE}:seed=21:amplitude=0.9,volume='0.04+0.96*pow(max(0,sin(2*PI*t/5.3)),3)':eval=frame`],
  spinup: (s) => [`anoisesrc=color=pink:duration=${s}:sample_rate=${RATE}:seed=23:amplitude=0.6,volume='if(lt(t,5),0.03,min(1,0.03+(t-5)*0.6))':eval=frame`],
  keys: (s) => [`anoisesrc=color=white:duration=${s}:sample_rate=${RATE}:seed=25:amplitude=0.8,highpass=f=900,volume='if(lt(mod(t,0.19+0.05*sin(t*3)),0.018),1,0.002)*gt(mod(t,6),2)':eval=frame`],
  breaths: (s) => [`anoisesrc=color=pink:duration=${s}:sample_rate=${RATE}:seed=27:amplitude=0.7,bandpass=f=1100:w=1400,volume='0.01+0.99*pow(max(0,sin(2*PI*t/3.7)),6)':eval=frame`],
};
export const burst = (kind, seconds) => { const s = Math.ceil(seconds); return cached(`burst-${kind}-v1-${s}`, (out) => ff(['-f', 'lavfi', '-i', BURSTS[kind](s)[0]], out)); };
export const rms = (x) => { let s = 0; for (const v of x) s += v * v; return Math.sqrt(s / Math.max(1, x.length)); };

/** Voice-like sound that is not the human: an agent's own line leaking from the speakers back into the mic (what echo
 *  cancellation leaves of it: quiet, muffled, a little late), or wordless hums and throat sounds. */
export const CLIP_TEXT = "Let's plan the garden first. Put the tomatoes near the wall where it is warm, and water them twice a week. The basil can stay in the kitchen, the light is good there, and the roses need cutting back before spring.";
const VOICED = {
  echo: (out) => { const a = `${out}.aiff`; execFileSync('say', ['-v', 'Daniel', '-r', '180', '-o', a, CLIP_TEXT]); ff(['-i', a, '-af', 'highpass=f=250,lowpass=f=2600,aecho=0.8:0.7:35|61:0.4|0.25,adelay=1500'], out); fs.rmSync(a); },
  hums: (out) => { const a = `${out}.aiff`; execFileSync('say', ['-v', 'Daniel', '-r', '120', '-o', a, 'Mmmm. [[slnc 1800]] Hmmmm. [[slnc 2500]] Ahem. [[slnc 2000]] Mmmm mmm.']); ff(['-i', a, '-af', 'adelay=1500'], out); fs.rmSync(a); },
};
/** how long that line plays (the leak starts 1.5 s into a scene) */
export const CLIP_MS = 12500;
export const voiced = (kind) => cached(`voiced-${kind}-v1`, VOICED[kind]);

/**
 * A scene: `parts` are phrases (string) and pauses (number, ms); `lead` and `tail` ms of no speech around them.
 * -> { pcm, spans: [{ text, from, to }] (ms), end (ms: the last word's end), speechRms }
 */
export function scene({ parts = [], lead = 1500, tail = 12000, snr = null, voice, wpm, level = 2600, bursts = null, burstDb = 0, leak = null, leakDb = -12 }) {
  const ms = (n) => Math.round((n / 1000) * RATE);
  const spoken = parts.map((p) => (typeof p === 'string' ? { text: p, pcm: phrase(p, voice, wpm) } : { pause: p }));
  const total = ms(lead) + spoken.reduce((n, p) => n + (p.pcm ? p.pcm.length : ms(p.pause)), 0) + ms(tail);
  const out = new Float64Array(total); const spans = []; let at = ms(lead);
  const words = spoken.filter((p) => p.pcm);
  const loud = words.length ? rms(Float64Array.from(words.flatMap((p) => Array.from(p.pcm)))) : 1;
  const gain = level / loud; // the voice at one loudness in every scene; the fan is set against it
  for (const p of spoken) {
    if (!p.pcm) { at += ms(p.pause); continue; }
    for (let i = 0; i < p.pcm.length; i += 1) out[at + i] = p.pcm[i] * gain;
    spans.push({ text: p.text, from: (at / RATE) * 1000, to: ((at + p.pcm.length) / RATE) * 1000 });
    at += p.pcm.length;
  }
  if (snr !== null) {
    const n = fan(total / RATE + 1); const g = (level / 10 ** (snr / 20)) / rms(n);
    for (let i = 0; i < total; i += 1) out[i] += n[i % n.length] * g;
  }
  if (bursts) { // its loudest half second sits at burstDb from the voice
    const n = burst(bursts, total / RATE + 1); const w = RATE / 2; let top = 1;
    for (let i = 0; i + w < n.length; i += w) top = Math.max(top, rms(n.subarray(i, i + w)));
    const g = (level * 10 ** (burstDb / 20)) / top;
    for (let i = 0; i < total; i += 1) out[i] += n[i % n.length] * g;
  }
  if (leak) {
    const n = voiced(leak); const g = (level * 10 ** (leakDb / 20)) / rms(n);
    for (let i = 0; i < Math.min(total, n.length); i += 1) out[i] += n[i] * g;
  }
  const pcm = new Int16Array(total);
  for (let i = 0; i < total; i += 1) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(out[i])));
  return { pcm, spans, end: spans.length ? spans.at(-1).to : 0, seconds: total / RATE };
}

/** The bench's scenes (docs/specs/b96-handover.md). `kind`: ask | thought | point | long | noise */
export const SCENES = {
  request: { kind: 'ask', parts: ['I want you to show me the garden plan so we can check the beds.'] },
  question: { kind: 'ask', parts: ["What's on the agenda?"] },
  short: { kind: 'ask', parts: ['Do it.'] },
  split_ask: { kind: 'ask', parts: ['Could you please', 1500, 'make a four slide deck on how this room works?'] },
  thought: { kind: 'thought', parts: ['So I was thinking that maybe the goal here is', 2500, 'to make the room feel like, you know,', 3500, 'a place where people actually think.', 2000, 'And then we decide what to build first.'] },
  thought2: { kind: 'thought', parts: ['I like the second layout, because', 3000, 'it keeps the document in the middle, and', 4000, 'the agents stay at the side.'] },
  point: { kind: 'point', parts: ['The pricing page is the part I like the most.'] },
  monologue: { kind: 'long', parts: ['Okay, so here is what I think about the last session.', 700, 'The voices were good, and the answers came quickly.', 900, 'What I did not like is that the agenda never moved,', 600, 'even though we finished two of the topics.', 1200, 'And the deck looked nice, but it was too long for a first pass.', 800, 'So for the next version I would keep it to four slides,', 1000, 'with one idea on each of them.'] },
  interrupt: { kind: 'interrupt', lead: 5000, tail: 6000, parts: ['Wait, what about the second one?'] },
  interrupt2: { kind: 'interrupt', lead: 5000, tail: 6000, parts: ['Can you make that a bit shorter?'] },
  interrupt3: { kind: 'interrupt', lead: 5000, tail: 6000, parts: ['Actually, I prefer the other layout.'] },
  noise: { kind: 'noise', parts: [], lead: 20000, tail: 0 },
};
