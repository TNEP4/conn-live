// Conn, the living orbs: Glass (chosen 11 Dec, the clear favourite of the options).
// Two channels, never mixed:
//   who   = the colour of the glass and the real logo in it. It never changes.
//   doing = the lines outside and the light inside, always the same gesture.
//
// How it moves from one state to the next (11 Dec: very smooth, very organic, very natural):
//   1. Nothing is ever faded out and replaced. An orb owns four lines, three lights and one pane of glass, for life.
//      A state is only a pose of those: the calm lines of rest ARE the rings of speaking, the orbit of thinking IS the
//      circle of writing, the bead on the orbit IS the pen.
//   2. Each number of a pose carries on from where it is, at the speed it has ("inertialisation": on a change we keep
//      the gap to the new pose, and its speed, and let a spring close it). So a change can come at any moment, also in
//      the middle of another one, and nothing jumps or stops.
//   3. Not everything at once: the light leads, the lines follow one after another, the glow comes last. Waking is
//      quick, settling is slow.
//   4. What was sent finishes its way: a ring of sound that left the orb keeps going after the voice stops.
// Plain 2D canvas, one shared loop for every orb on the page, a still frame for reduced motion.

import { useEffect, useRef, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import claudeLogo from "@/assets/claude.svg";
import hermesLogo from "@/assets/hermes.svg";
import codexLogo from "@/assets/codex.svg";
import antigravityLogo from "@/assets/antigravity.svg";
import { FRESH_MS, isHome, onFrame as join, reduced, zoomOf } from "@/lib/motion";
import { ACTIVE_FPS, AMBIENT_FPS, pacer } from "@/lib/pace";
import { glassBody } from "@/lib/conn-mark";
import { FIT, MARK_MAX } from "@/lib/mark-weight";
import { fitOfCanvas } from "@/lib/mark-measure";
import { LOOK, ORB, type Glass as P, type Look, type Mark, type OrbWho } from "@/lib/orb-look";

import { STATUS, type Doing } from "@/lib/status-label";
import { StatusIcon } from "./status-icon";
export type { Doing };
/** other ways to rest and to be away (design board 04); the room uses the first of each */
export type RestStyle = "lines" | "ripple" | "eclipse";
export type AwayStyle = "seat" | "frost" | "empty";

export const DOING_TEXT: Record<Doing, string> = { rest: "", listening: "Listening", thinking: "Thinking", reading: "Reading", writing: "Writing", speaking: "Speaking", needs: "Needs you", done: "Done", away: "Away" };

const AMBER = "#F5B544", GREEN = "#3FC27A", TAU = Math.PI * 2;

/* ---------------------------------------------------------------- colour */
const rgb = (h: string) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const; };
const A = (h: string, a: number) => { const [r, g, b] = rgb(h); return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`; };
const mix = (a: string, b: string, k: number) => { const x = rgb(a), y = rgb(b); return "#" + [0, 1, 2].map((i) => Math.round(x[i] + (y[i] - x[i]) * k).toString(16).padStart(2, "0")).join(""); };
const mixP = (a: P, b: P, k: number): P => ({ hi: mix(a.hi, b.hi, k), hue: mix(a.hue, b.hue, k), lo: mix(a.lo, b.lo, k), alt: mix(a.alt, b.alt, k) });
const GREY: P = { hi: "#D5D9E4", hue: "#7C8396", lo: "#2E323E", alt: "#9AA2B5" };

/* ---------------------------------------------------------------- marks: the real logo, once as a white mask */
const MS = 320;
const masks = new Map<Mark, HTMLCanvasElement>();
const loading = new Set<Mark>();
const FILE: Partial<Record<Mark, string>> = { claude: claudeLogo, "logo:hermes": hermesLogo, "logo:codex": codexLogo, "logo:antigravity": antigravityLogo };
/** B231: a logo is drawn first at FIT of the square, then weighed against Claude's mark and drawn again at the scale that
 *  matches its visual weight, its ink box centred (lib/mark-weight.ts). Claude's own mark stays as it was. */
function weighed(raw: HTMLCanvasElement, who?: Mark): HTMLCanvasElement {
  const { scale, dx, dy } = fitOfCanvas(raw, who && MARK_MAX[who]); // B265: a mark's cap (Codex's >_ at x1.6)
  if (Math.abs(scale - 1) < 0.01 && Math.abs(dx) < 0.004 && Math.abs(dy) < 0.004) return raw;
  const c = document.createElement("canvas");
  c.width = c.height = MS;
  const g = c.getContext("2d")!;
  g.translate(MS / 2 + dx * MS, MS / 2 + dy * MS);
  g.scale(scale, scale);
  g.drawImage(raw, -MS / 2, -MS / 2);
  return c;
}
function mask(who: Mark): HTMLCanvasElement | null {
  const have = masks.get(who);
  if (have) return have;
  if (loading.has(who)) return null;
  loading.add(who);
  const c = document.createElement("canvas");
  c.width = c.height = MS;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = g.strokeStyle = "#fff";
  const file = FILE[who] ?? (who.startsWith("img:") ? `/avatars/${who.slice(4)}` : undefined);
  if (file) {
    const img = new Image();
    img.onload = () => {
      const w = img.width || 24, h = img.height || 24, k = (MS * FIT) / Math.max(w, h);
      g.drawImage(img, (MS - w * k) / 2, (MS - h * k) / 2, w * k, h * k);
      g.globalCompositeOperation = "source-in"; g.fillRect(0, 0, MS, MS);
      masks.set(who, weighed(c, who));
    };
    img.src = file;
    return null;
  }
  // the spark (Neon) is weighed like a logo; Conn's arc and a letter keep their own drawn size
  if (who === "spark") { g.translate(MS * 0.06, MS * 0.06); g.scale((MS * 0.88) / 24, (MS * 0.88) / 24); g.fill(new Path2D("M12 2C12 7.5 16.5 12 22 12C16.5 12 12 16.5 12 22C12 16.5 7.5 12 2 12C7.5 12 12 7.5 12 2Z")); masks.set(who, weighed(c)); return masks.get(who)!; }
  if (who === "conn") { g.lineWidth = MS * 0.085; g.lineCap = "round"; g.beginPath(); g.arc(MS / 2, MS / 2, MS * 0.34, Math.PI * 0.25, Math.PI * 1.75); g.stroke(); }
  else { g.font = `600 ${MS * 0.62}px Geist, system-ui`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(who.slice(7) || "?", MS / 2, MS * 0.53); }
  masks.set(who, c);
  return c;
}

/* ---------------------------------------------------------------- a pose: every number that draws an orb */
const L = 4, N = 3; // lines, lights
type Pose = Record<string, number>;
type Opts = { who: Look; doing: Doing; also?: Doing; light: boolean; tint?: Look; mark: boolean; rest: RestStyle; away: AwayStyle };
/** what a state may lean on: the time since it began, the voice, and where the two beads were when it began */
type At = { tau: number; t: number; level: number; a0: number; b0: number };

/** a voice-like level, for frames without a microphone */
export const voiceLevel = (t: number) => Math.max(0, 0.46 + 0.3 * Math.sin(t * 4.7) * Math.sin(t * 1.9) + 0.18 * Math.sin(t * 10.3) * Math.sin(t * 0.7));
const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth = (a: number, b: number, x: number) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };
const wave = (t: number, period: number, shift = 0) => 0.5 + 0.5 * Math.sin((t * TAU) / period - shift);
/** a bead gathers speed, it does not start at full pace */
const run = (tau: number) => tau - (1 - Math.exp(-3.2 * tau)) / 3.2;

const line = (p: Pose, i: number, v: Partial<Record<"r" | "sq" | "rot" | "amp" | "ink" | "a" | "w" | "trail" | "gap" | "foc" | "fa" | "bead" | "ba" | "green" | "amber" | "grey", number>>) => { for (const k in v) p[`l${i}.${k}`] = (v as Pose)[k]; };
const lamp = (p: Pose, i: number, v: Partial<Record<"x" | "y" | "rad" | "a" | "sq" | "alt" | "amber", number>>) => { for (const k in v) p[`n${i}.${k}`] = (v as Pose)[k]; };
const beadXY = (p: Pose, i: number) => { const q = (k: string) => p[`l${i}.${k}`]; const x = Math.cos(q("ba")) * q("r"), y = Math.sin(q("ba")) * q("r") * q("sq"), c = Math.cos(q("rot")), s = Math.sin(q("rot")); return [x * c - y * s, x * s + y * c] as const; };

function pose(o: Opts, doing: Doing, at: At): Pose {
  const { tau, t, level, a0, b0 } = at;
  const p: Pose = { e: 0.08, size: 1, spk: 0, dark: 0, ecl: 0, seat: 0, frost: 0, empty: 0, grey: 0, bar: 0, barY: 0, check: 0, pace: 0.4, out: 0, in: 0, drift: 0, mark: o.mark ? 1 : 0, pearl: o.who.id === "conn" && !o.tint ? 1 : 0 };
  const c = (o.tint ?? o.who).paint;
  (["hi", "hue", "lo", "alt"] as const).forEach((k) => rgb(c[k]).forEach((v, j) => { p[`c.${k}${j}`] = v; }));
  // the neutral pose: four lines lying on one circle, unseen; three lights at rest in the middle, out
  for (let i = 0; i < L; i++) line(p, i, { r: 1.1, sq: 1, rot: 0, amp: 0.004, ink: 0, a: 0, w: 1, trail: 0, gap: 0, foc: 0, fa: 0, bead: 0, ba: i === 1 ? b0 : a0, green: 0, amber: 0, grey: 0 });
  for (let i = 0; i < N; i++) lamp(p, i, { x: 0, y: 0, rad: 0.5, a: 0, sq: 1, alt: i === 1 ? 1 : 0, amber: 0 });

  if (doing === "rest") {
    p.dark = 1;
    if (o.rest === "eclipse") { p.ecl = 1; line(p, 0, { r: 1.085 + wave(t, 6) * 0.012, a: 0.34 }); }
    else if (o.rest === "ripple") { p.drift = 1; }
    else for (let i = 0; i < L; i++) { const b = wave(t, 6, i * 0.55); line(p, i, { r: 1.075 + i * 0.048 + b * 0.0096 * (i + 1), amp: 0.007 + i * 0.0035, a: (0.46 - i * 0.095) * (0.6 + b * 0.4), w: 1 - i * 0.1 }); }
  }
  if (doing === "listening") {
    Object.assign(p, { e: 0.46, pace: 1, in: 1 });
    for (let i = 0; i < L; i++) line(p, i, { r: 1.07 + i * 0.068 + level * 0.02, amp: 0.01 + level * 0.016 * (1 + i * 0.5), a: [0.62, 0.43, 0.24, 0.09][i], w: 1.1 - i * 0.12, green: 1 });
    lamp(p, 0, { rad: 0.5, a: 0.2 + level * 0.22 });
  }
  if (doing === "speaking") {
    const lv = level * 1.15;
    Object.assign(p, { e: 1, spk: 1, pace: 1, out: 1 });
    for (let i = 0; i < L; i++) line(p, i, { r: 1.06 + i * 0.075 + lv * (0.07 + i * 0.05), amp: (0.012 + lv * 0.055) * (1 + i * 0.6), a: [0.85, 0.65, 0.45, 0.16][i], w: 1.15 - i * 0.12 });
    lamp(p, 0, { x: Math.sin(t * 0.9) * 0.1, y: Math.cos(t * 0.7) * 0.1, rad: 0.5 + level * 0.62, a: 0.3 + level * 0.5 });
    for (let i = 1; i < N; i++) { const a = t * 1.15 + i * Math.PI; lamp(p, i, { x: Math.cos(a) * (0.46 + level * 0.16), y: Math.sin(a) * (0.46 + level * 0.16), rad: 0.5, a: 0.4 }); }
  }
  if (doing === "thinking") {
    Object.assign(p, { e: 0.52, pace: 0.5 });
    for (let i = 0; i < 2; i++) {
      line(p, i, { r: 1.3 + i * 0.13, sq: 0.34 + 0.07 * Math.sin(t * 0.5 + i), rot: (i ? -0.62 : 0.42) + Math.sin(t * 0.22 + i) * 0.14, amp: 0, a: 0.5, w: 1.05, bead: 1, ba: i ? b0 - 1.5 * run(tau) : a0 + 1.9 * run(tau) });
      const [x, y] = beadXY(p, i), near = 0.5 + 0.5 * Math.sin(p[`l${i}.ba`]);
      lamp(p, i, { x: x * 0.5, y: y * 0.5, rad: 0.5 + near * 0.16, a: 0.22 + near * 0.5 });
    }
    lamp(p, 2, { x: p["n0.x"], y: p["n0.y"] });
  }
  if (doing === "writing") {
    Object.assign(p, { e: 0.54, pace: 0.5 });
    line(p, 0, { r: 1.17, amp: 0, ink: 1, a: 1, w: 1.9, trail: 1, bead: 1, ba: a0 + 1.5 * run(tau) });
    for (let i = 1; i < L; i++) line(p, i, { r: 1.17, ba: p["l0.ba"] });
    for (let i = 0; i < N; i++) { const b = p["l0.ba"] - i * 0.42; lamp(p, i, { x: Math.cos(b) * 0.66, y: Math.sin(b) * 0.66, rad: 0.66 - i * 0.08, a: 0.54 - i * 0.16 }); }
  }
  if (doing === "reading") {
    const y = -Math.cos(tau * 1.25) * 0.78; // the pane comes in from the top
    Object.assign(p, { e: 0.5, bar: 1, barY: y });
    line(p, 0, { r: 1.1, a: 0.22 }); line(p, 1, { r: 1.1, a: 0.85, w: 1.8, foc: 1, fa: Math.asin(clamp(y, -0.95, 0.95)) });
    lamp(p, 0, { y, rad: 1.15, sq: 0.5, a: 0.42 }); lamp(p, 1, { x: Math.sin(t * 0.8) * 0.3, y, rad: 0.5, a: 0.3 }); lamp(p, 2, { y });
  }
  if (doing === "needs") {
    const b = wave(t, 2.6);
    p.e = 0.36;
    for (let i = 0; i < L; i++) line(p, i, { r: 1.17 + b * 0.02, amber: 1, gap: 0.56, a: i ? 0 : 0.74 + b * 0.26, w: i ? 1 : 2.5 });
    lamp(p, 0, { y: -0.86, rad: 0.85 + b * 0.2, a: 0.48 + b * 0.36, amber: 1 }); lamp(p, 1, { y: -0.7, amber: 1 }); lamp(p, 2, { y: -0.7, amber: 1 });
  }
  if (doing === "done") {
    const x = tau - 0.34; // the ring closes first, then the check lands
    Object.assign(p, { e: 0.56, check: x <= 0 ? 0 : 1 - Math.exp(-9 * x) * (Math.cos(10 * x) + 0.5 * Math.sin(10 * x)) });
    for (let i = 0; i < L; i++) line(p, i, { r: 1.13, a: i ? 0 : 0.95, w: i ? 1 : 2.1 });
    lamp(p, 0, { rad: 0.8, a: 0.26 });
  }
  if (doing === "away") {
    Object.assign(p, { e: 0, pace: 0.2, grey: o.away === "seat" ? 0.72 : 0.9, [o.away]: 1, size: o.away === "seat" ? 0.58 : 1 });
    for (let i = 0; i < L; i++) line(p, i, { r: 1.02, amp: 0, a: i || o.away !== "seat" ? 0 : 0.34, grey: 1 });
  }
  return p;
}
/** two verbs at once: the second one takes the first line and the third light (it speaks while the pen goes round) */
function poseOf(o: Opts, at: At): Pose {
  const p = pose(o, o.doing, at), add = SWELL[o.doing];
  if (add && at.tau < 3) for (const k in add) p[k] += add[k] * swell(at.tau);
  if (!o.also) return p;
  const q = pose(o, o.also, at);
  for (const k in q) if (k.startsWith("l0.")) p[k] = q[k]; else if (k.startsWith("n0.")) p[`n2.${k.slice(3)}`] = q[k];
  p.e = Math.max(p.e, q.e); p.bar = Math.max(p.bar, q.bar); if (q.bar) p.barY = q.barY;
  return p;
}

/** how fast each part follows, and how much it may overshoot: light first, lines one by one, glow last */
function feel(k: string, o: Opts): [number, number] {
  const calm = o.doing === "rest" ? 0.6 : o.doing === "away" ? 0.66 : 1; // it wakes fast and settles slowly
  const part = k.slice(3), i = +k[1];
  let w = 7, z = 1;
  if (k[0] === "n") { w = part === "x" || part === "y" ? 8.5 : 9.5; }
  else if (k[0] === "l") {
    w = part === "r" ? 9 - i * 0.9 : part === "sq" || part === "rot" ? 6.6 - i * 0.5 : part === "trail" || part === "gap" || part === "foc" ? 6.8 : part === "ba" ? 6 : 9.5 - i * 0.7;
    if (part === "r") z = 0.8; else if (part === "sq" || part === "rot") z = 0.88;
  } else if (k === "e") w = 5.2;
  else if (k === "size") { w = 8; z = 0.72; }
  else if (k === "check") w = 16;
  else if (k.startsWith("c.") || k === "pearl") w = 6;
  else if (k === "grey" || k === "dark" || k === "ecl") w = 4.6;
  return [w * calm, z];
}
/** a small swell as a state begins, so it feels meant: it takes a breath to speak, it lights up when it is done.
 *  It grows from nothing and leaves nothing behind, so it is never felt as a kick. */
const SWELL: Partial<Record<Doing, Pose>> = { speaking: { size: 0.04 }, listening: { size: -0.025 }, needs: { size: 0.04 }, done: { "n0.a": 0.5, "n0.rad": 0.3, size: 0.03 } };
const swell = (tau: number) => { const x = tau / 0.2; return x <= 0 ? 0 : x * x * Math.exp(2 - 2 * x); };

/* ---------------------------------------------------------------- one orb through time */
type Sound = { age: number; way: "out" | "in" | "drift" };
const LIFE = { out: 2.4, in: 2.9, drift: 18 }, EVERY = { out: 0.8, in: 0.97, drift: 3.6 };
export class OrbSim {
  o: Opts; t: number; tau = 99; a0 = -0.9; b0 = 2.2;
  now: Pose; off: Pose = {}; vel: Pose = {}; speed: Pose = {};
  /** the real voice, 0 to 1, read every frame; without it the orb moves to a voice-like level */
  hear?: () => number;
  sounds: Sound[] = []; since = { out: 9, in: 9, drift: 9 }; wob = 0; level = 0;
  constructor(o: Opts, t = 5) { this.o = { ...o }; this.t = t; this.wob = t; this.level = voiceLevel(t); this.now = poseOf(this.o, this.at()); for (let i = 0; i < (o.rest === "ripple" ? 360 : 70); i++) this.step(0.05); }
  at(dt = 0): At { return { tau: this.tau + dt, t: this.t + dt, level: this.level, a0: this.a0, b0: this.b0 }; }
  /** change state. Whatever it is doing now, at whatever speed, is where the new state starts from */
  set(o: Opts) {
    const was = this.o, same = was.doing === o.doing && was.also === o.also && was.tint?.id === o.tint?.id && was.mark === o.mark && was.rest === o.rest && was.away === o.away && was.who.id === o.who.id;
    const verb = was.doing !== o.doing || was.also !== o.also;
    this.o = { ...o };
    if (same) return;
    if (verb) {
      this.tau = 0;
      // a bead that is out there goes on from where it is; a new one starts at the top, where the eye expects the pen
      this.a0 = this.now["l0.bead"] > 0.08 ? this.now["l0.ba"] : -Math.PI / 2 - 0.1;
      this.b0 = this.now["l1.bead"] > 0.08 ? this.now["l1.ba"] : this.a0 + 2.6;
    }
    const h = 1 / 240, p = poseOf(this.o, this.at()), q = poseOf(this.o, this.at(h));
    for (const k in p) {
      let d = this.now[k] - p[k];
      if (k.endsWith(".ba") || k.endsWith(".rot")) d -= TAU * Math.round(d / TAU); // the short way round
      this.off[k] = d; this.vel[k] = (this.speed[k] ?? 0) - (q[k] - p[k]) / h;
    }
  }
  step(dt: number) {
    if (dt <= 0) return;
    this.t += dt; this.tau += dt;
    // a voice rises fast and falls slower; raw levels jump from frame to frame, the rings should not
    if (this.hear) { const to = clamp(this.hear()); this.level += (to - this.level) * (1 - Math.exp(-dt * (to > this.level ? 20 : 7))); } else this.level = voiceLevel(this.t);
    const p = poseOf(this.o, this.at());
    for (const k in p) {
      let x = this.off[k] ?? 0, v = this.vel[k] ?? 0;
      if (x || v) {
        const [w, z] = feel(k, this.o), n = Math.max(1, Math.ceil(dt * 120)), h = dt / n;
        for (let i = 0; i < n; i++) { v += (-2 * z * w * v - w * w * x) * h; x += v * h; }
        if (Math.abs(x) < 1e-5 && Math.abs(v) < 1e-4) x = v = 0;
        this.off[k] = x; this.vel[k] = v;
      }
      const next = p[k] + x; this.speed[k] = (next - this.now[k]) / dt; this.now[k] = next;
    }
    this.wob += dt * this.now.pace;
    for (const way of ["out", "in", "drift"] as const) { this.since[way] += dt; if (p[way] > 0.5 && this.since[way] >= EVERY[way]) { this.since[way] = 0; this.sounds.push({ age: 0, way }); } }
    for (const s of this.sounds) s.age += dt * (s.way === "drift" && !p.drift ? 5 : 1);
    this.sounds = this.sounds.filter((s) => s.age < LIFE[s.way]);
  }

  /** nothing on its way (B134): every spring has landed and no ring of sound is out, so only its slow breathing moves */
  settled() {
    if (this.sounds.length) return false;
    for (const k in this.off) if (this.off[k] || this.vel[k]) return false;
    return true;
  }

  /* -------------------------------------------------------------- drawing */
  draw(g: G, W: number, R0: number, dpr: number) {
    const n = this.now, c = W / 2, light = this.o.light, small = R0 < 22, sm = 1 - smooth(15, 29, R0), who = this.o.who.mark;
    const C = (k: string) => "#" + [0, 1, 2].map((j) => Math.round(clamp(n[`c.${k}${j}`], 0, 255)).toString(16).padStart(2, "0")).join("");
    const P0: P = { hi: C("hi"), hue: C("hue"), lo: C("lo"), alt: C("alt") }, p = mixP(P0, GREY, clamp(n.grey));
    const e = clamp(n.e), there = 1 - Math.max(clamp(n.frost), clamp(n.empty)), R = R0 * Math.max(0.2, n.size) * (1 + this.level * 0.035 * n.spk), conn = this.o.who.id === "conn", pearl = clamp(n.pearl);
    const s: View = { g, c, R, R0, n, p, e, light, small, sm, conn, pearl, dpr, who, wob: this.wob, level: this.level, t: this.t, sounds: this.sounds };
    g.clearRect(0, 0, W, W);
    const reach = R0 * (1.3 + e * 0.62 + this.level * 0.1 * n.spk), h = g.createRadialGradient(c, c, R0 * 0.6, c, c, reach), a = (light ? 0.5 : 0.62) * e * e * (1.9 - 0.9 * e);
    h.addColorStop(0, A(p.hue, a)); h.addColorStop(0.4, A(p.hue, a * 0.36)); h.addColorStop(1, A(p.hue, 0)); g.fillStyle = h; g.fillRect(0, 0, W, W);
    for (let i = 0; i < L; i++) drawLine(s, i, "back");
    if (there > 0.01) { g.globalAlpha = there * (1 - clamp(n.seat) * 0.35); sphere(s); g.globalAlpha = 1; }
    for (const [k, f] of [["frost", [0.3, 0.17, 0.26]], ["empty", [0.07, 0.015, 0.12]]] as const) if (n[k] > 0.01) {
      const w = light ? "#6d7590" : "#c9d0e2", q = g.createRadialGradient(c - R * 0.3, c - R * 0.4, 0, c, c, R);
      q.addColorStop(0, A(w, f[0] * n[k])); q.addColorStop(0.75, A(w, f[1] * n[k])); q.addColorStop(1, A(w, f[2] * n[k])); g.beginPath(); g.arc(c, c, R, 0, TAU); g.fillStyle = q; g.fill();
    }
    drawLogo(s); drawBar(s); drawGloss(s);
    for (const q of this.sounds) drawSound(s, q);
    for (let i = L - 1; i >= 0; i--) drawLine(s, i, "front");
    if (n.check > 0.02) {
      const r = R0 * 0.26 * Math.max(0, n.check), x = c + R0 * 0.8, y = c + R0 * 0.8;
      g.beginPath(); g.arc(x, y, r, 0, TAU); g.fillStyle = GREEN; g.fill();
      g.beginPath(); g.moveTo(x - r * 0.42, y + r * 0.02); g.lineTo(x - r * 0.1, y + r * 0.34); g.lineTo(x + r * 0.46, y - r * 0.3); g.strokeStyle = "#06240f"; g.lineWidth = r * 0.24; g.lineCap = g.lineJoin = "round"; g.stroke();
    }
  }
}

type G = CanvasRenderingContext2D;
type View = { g: G; c: number; R: number; R0: number; n: Pose; p: P; e: number; light: boolean; small: boolean; /** 1 small, 0 large, and between the two on its way (an orb flying to the top bar) */ sm: number; conn: boolean; pearl: number; dpr: number; who: Mark; wob: number; level: number; t: number; sounds: Sound[] };

function glow(g: G, x: number, y: number, r: number, col: string, a: number, squash = 1) {
  if (a < 0.004 || r <= 0) return;
  g.save(); g.translate(x, y); g.scale(1, squash);
  const b = g.createRadialGradient(0, 0, 0, 0, 0, r);
  b.addColorStop(0, A(col, a)); b.addColorStop(0.35, A(col, a * 0.58)); b.addColorStop(1, A(col, 0));
  g.fillStyle = b; g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill(); g.restore();
}

const lineW = (s: View) => 1.1 * s.sm + Math.max(1.25, s.R0 * 0.015) * (1 - s.sm);

/** one line, in whatever shape it is between two states: a calm circle, a voice contour, a tilted orbit, a pen stroke */
function drawLine(s: View, i: number, side: "back" | "front") {
  const { g, c, n, p, light, small, R0, wob } = s, q = (k: string) => n[`l${i}.${k}`];
  const a = clamp(q("a")), bead = clamp(q("bead")), sq = q("sq"), tilted = clamp((0.985 - sq) / 0.1);
  if (a < 0.008 && bead < 0.02) return;
  if (side === "back" && tilted <= 0) return;
  const rot = q("rot"), cr = Math.cos(rot), sr = Math.sin(rot), amp = q("amp"), ink = q("ink"), trail = clamp(q("trail")), gap = Math.max(0, q("gap")), foc = clamp(q("foc")), fa = q("fa"), ba = q("ba");
  const f = i % 3, at = (th: number) => {
    const w = Math.sin(th * (3 + f) + wob * (1.45 + f * 0.22)) * 0.6 + Math.sin(th * (5 + f) - wob * (2.3 - f * 0.3)) * 0.4;
    const r = R0 * q("r") * (1 + amp * w + ink * (Math.sin(th * 17) * 0.0145 + Math.sin(th * 29) * 0.0085)), x = Math.cos(th) * r, y = Math.sin(th) * r * sq;
    return [c + x * cr - y * sr, c + x * sr + y * cr] as const;
  };
  let col = light ? p.hue : mix(p.hue, p.hi, 0.35);
  const green = clamp(q("green")), amber = clamp(q("amber")), grey = clamp(q("grey"));
  if (green) col = mix(col, light ? ORB.human.hue : mix(ORB.human.hue, ORB.human.hi, 0.3), green);
  if (amber) col = mix(col, light ? "#D98E12" : AMBER, amber);
  if (grey) col = mix(col, light ? "#6d7590" : "#8f97aa", grey * 0.7);
  const lw = lineW(s) * Math.max(0.3, q("w"));
  const start = side === "back" ? Math.PI : tilted > 0 ? 0 : ba, span = tilted > 0 ? Math.PI : TAU;
  if (a >= 0.008) {
    const alpha = (th: number) => {
      let k = 1;
      if (trail) { const fr = (((th - ba) % TAU) + TAU) % TAU / TAU; k *= 1 - trail + trail * Math.pow(fr === 0 && th > ba ? 1 : fr, 1.5); }
      if (gap > 0.004) { let d = Math.abs((((th + rot + Math.PI / 2) % TAU) + TAU) % TAU); if (d > Math.PI) d = TAU - d; k *= smooth(gap - 0.07, gap + 0.01, d); }
      if (foc) { const d = Math.min(...[fa, Math.PI - fa].map((x) => { const v = Math.abs((((th - x) % TAU) + TAU) % TAU); return v > Math.PI ? TAU - v : v; })); k *= 1 - foc + foc * (1 - smooth(0.14, 0.34, d)); }
      if (tilted) k *= 1 - tilted * (0.3 - 0.3 * Math.sin(th)) * 0.95;
      return k;
    };
    const M = small ? 72 : 132;
    g.beginPath(); for (let j = 0; j <= M; j++) { const [x, y] = at(start + (j / M) * span); j ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.lineJoin = "round"; g.lineCap = "butt"; g.lineWidth = lw;
    if (trail < 0.004 && gap < 0.004 && foc < 0.004 && !tilted) g.strokeStyle = A(col, a);
    else { // brightness along the line: a conic gradient, so one clean stroke whatever the shape
      const [sx, sy] = at(start), a1 = Math.atan2(sy - c, sx - c), cg = g.createConicGradient(a1, c, c), K = small ? 30 : 64, hot = light ? p.hue : mix(p.hi, "#ffffff", 0.6);
      let last = 0;
      for (let j = 0; j <= K; j++) {
        const th = start + (j / K) * span, [x, y] = at(th);
        let v = ((Math.atan2(y - c, x - c) - a1) / TAU + 2) % 1; if (j === K && span === TAU) v = 1; if (v < last - 0.5) v = 1; v = clamp(Math.max(last, v)); last = v;
        const fr = j === K && start === ba ? 1 : ((((th - ba) % TAU) + TAU) % TAU) / TAU;
        cg.addColorStop(v, A(trail > 0.01 ? mix(col, hot, trail * smooth(0.82, 1, fr)) : col, a * (j === K && start === ba ? 1 * (gap > 0.004 ? alpha(th - 0.001) : 1) : alpha(th))));
      }
      g.strokeStyle = cg;
    }
    if (amber > 0.02 && !small) { g.save(); g.shadowColor = A(AMBER, 0.7 * amber * a); g.shadowBlur = R0 * 0.16 * s.dpr; g.stroke(); g.restore(); } else g.stroke();
  }
  if (bead > 0.02) { // the bead: the light on the orbit, and the tip of the pen
    const behind = Math.sin(ba) < 0 && tilted > 0.5;
    if (behind !== (side === "back")) return;
    const near = 1 - tilted * (0.25 - 0.25 * Math.sin(ba)), dir = i ? -1 : 1;
    if (trail < 0.98) for (let j = 18; j > 0; j--) { const [x, y] = at(ba - j * 0.026 * dir); g.beginPath(); g.arc(x, y, R0 * (0.055 - j * 0.002) * near, 0, TAU); g.fillStyle = A(p.hue, (0.2 - j * 0.0105) * bead * (1 - trail) * near); g.fill(); }
    const [x, y] = at(ba);
    glow(g, x, y, R0 * 0.24, p.hue, 0.75 * bead * (0.35 + trail * 0.65)); glow(g, x, y, R0 * 0.1, light ? p.lo : "#ffffff", bead * near);
    g.beginPath(); g.arc(x, y, R0 * 0.048 * near * bead, 0, TAU); g.fillStyle = A(light ? p.lo : "#ffffff", bead * (near * 1.6 - 0.6) * (1 - trail * 0.6)); g.fill();
  }
}

/** a ring of sound: out of the one who speaks, or in to the one who listens, through the glass and down to the middle */
function drawSound(s: View, q: Sound) {
  const { g, c, R, R0, p, light } = s, k = q.age / LIFE[q.way], keep = 1 - Math.max(clamp(s.n.seat), clamp(s.n.frost), clamp(s.n.empty)), lw = lineW(s);
  if (q.way === "in") {
    if (k < 0.45) { const u = k / 0.45; g.beginPath(); g.arc(c, c, R0 * (1.56 - u * 0.56), 0, TAU); g.strokeStyle = A(ORB.human.hue, smooth(0, 0.6, u) * 0.46 * keep); g.lineWidth = lw; g.stroke(); }
    return; // the second half of its way is drawn in the glass
  }
  const a = q.way === "out" ? Math.min(1, k * 7) * (1 - k) * 0.36 : Math.sin(Math.PI * Math.min(1, k * 1.15)) ** 1.4 * 0.3;
  g.beginPath(); g.arc(c, c, R0 * (q.way === "out" ? 1.14 + k * 0.52 : 1.04 + k * 0.5), 0, TAU); g.strokeStyle = A(q.way === "out" ? p.hue : light ? p.hue : mix(p.hue, p.hi, 0.35), a * keep); g.lineWidth = lw * 0.9; g.stroke(); void R;
}

function sphere(s: View) {
  const { g, c, R, p, n, e, light, conn, pearl } = s, dark = clamp(n.dark);
  const dim = light ? dark * 0.12 : Math.max(pearl * 0.26 * (1 - dark), (1 - Math.min(1, e * 1.6)) * 0.52), D = (h: string) => mix(h, light ? "#5c6480" : "#090b11", dim), lo = light && conn ? mix(p.lo, p.hue, 0.5) : p.lo;
  glassBody(g, c, R, [D(mix(p.hue, p.hi, conn ? 0.45 : 0.6)), D(mix(p.hue, p.hi, 0.1)), D(mix(p.hue, lo, 0.5)), D(lo)]);
  g.save(); g.clip();
  // the light inside
  const W = mix(mix(p.hi, "#ffffff", 0.55), "#B9D2FF", pearl), soft = 1 - pearl * 0.3 * (0.6 + e * 0.9), t = s.t;
  g.globalCompositeOperation = "lighter";
  for (let i = 0; i < 2; i++) glow(g, c + Math.cos(t * 0.23 + i * 2.6) * R * 0.4, c + Math.sin(t * 0.19 + i * 1.7) * R * 0.4, R * 0.85, i ? p.hue : p.alt, (0.03 + e * 0.2) * soft); // two slow clouds of its own colours, so the glass is never flat
  for (let i = 0; i < N; i++) { const q = (k: string) => n[`n${i}.${k}`], am = clamp(q("amber")); glow(g, c + q("x") * R, c + q("y") * R, R * Math.max(0.05, q("rad")), mix(mix(W, p.alt, clamp(q("alt"))), AMBER, am), clamp(q("a")) * (soft + (1 - soft) * am), clamp(q("sq"), 0.2, 1)); }
  for (const q of s.sounds) if (q.way === "in") {
    const k = (q.age / LIFE.in - 0.45) / 0.55; if (k <= 0) continue;
    const r = R * (1 - k * 0.85), w = R * 0.3, a = Math.sin(Math.PI * Math.min(1, k)) * 0.42, b = g.createRadialGradient(c, c, Math.max(0, r - w), c, c, r + w * 0.4);
    b.addColorStop(0, A(ORB.human.hi, 0)); b.addColorStop(0.72, A(ORB.human.hi, a)); b.addColorStop(1, A(ORB.human.hi, 0)); g.fillStyle = b; g.fillRect(c - R, c - R, R * 2, R * 2);
  }
  g.globalCompositeOperation = "source-over";
  if (dark > 0.01) { // at rest: two dark shadows turn very slowly in the glass
    const k = dark * (light ? 0.42 : 1), sh = mix(p.lo, "#05060a", 0.72), ecl = clamp(n.ecl), br = wave(t, 7);
    if (ecl > 0.01) { const a = t * 0.14 + 3.9, x = c + Math.cos(a) * R * 0.17, y = c + Math.sin(a) * R * 0.17, d = g.createRadialGradient(x, y, 0, x, y, R * 1.06); d.addColorStop(0, A(sh, 0.9 * k * ecl)); d.addColorStop(0.8, A(sh, 0.86 * k * ecl)); d.addColorStop(1, A(sh, 0)); g.fillStyle = d; g.fillRect(c - R, c - R, R * 2, R * 2); }
    for (let i = 0; i < 2; i++) { const a = t * (i ? -0.17 : 0.21) + i * 2.5; glow(g, c + Math.cos(a) * R * 0.46, c + Math.sin(a) * R * 0.42, R * (0.98 + br * 0.08), sh, (i ? 0.62 : 0.8) * k * (1 - ecl)); }
  }
  glow(g, c + R * 0.3, c + R * 0.82, R * 0.75, p.alt, (0.16 + e * 0.36) * (1 - dark * 0.4)); // the far edge catches the light back: this is what makes it read as glass
  const rim = g.createRadialGradient(c, c, R * 0.8, c, c, R); rim.addColorStop(0, A(p.hi, 0)); rim.addColorStop(1, A(p.hi, 0.14 + e * 0.28)); g.fillStyle = rim; g.fillRect(c - R, c - R, R * 2, R * 2);
  g.restore();
}

function drawLogo(s: View) {
  const mk = clamp(s.n.mark), img = mk > 0.01 ? mask(s.who) : null;
  if (!img) return;
  const { g, c, R, p, n, e } = s, z = (1.02 + 0.14 * s.sm) * R * (s.conn ? 1.16 : 1) * (1 + s.level * 0.05 * n.spk), aw = Math.max(clamp(n.seat) * 0.5, clamp(n.frost) * 0.64, clamp(n.empty) * 0.64);
  g.save(); g.globalAlpha = (0.62 + Math.min(1, e * 1.5) * 0.38) * mk * (1 - aw);
  g.shadowColor = A(mix(p.lo, "#000000", 0.25), 0.75); g.shadowBlur = R * 0.16 * s.dpr; g.shadowOffsetY = R * 0.025 * s.dpr;
  g.drawImage(img, c - z / 2, c - z / 2, z, z); g.restore();
}

/** reading: a bar of clear glass slides over the orb. It magnifies what is under it, and only its edges shine. */
function drawBar(s: View) {
  const k = clamp(s.n.bar);
  if (k < 0.01) return;
  const { g, c, R, dpr, small } = s, v = clamp(s.n.barY, -0.99, 0.99), y = c + v * R, h = R * (0.23 - 0.03 * s.sm) * (0.35 + k * 0.65), half = Math.sqrt(1 - v * v) * R; // it opens as it arrives and closes as it leaves
  g.save(); g.beginPath(); g.arc(c, c, R, 0, TAU); g.clip(); g.beginPath(); g.rect(c - R, y - h, R * 2, h * 2); g.clip();
  if (!small) { const zoom = 1 + 0.16 * k, sw = (R * 2) / zoom, sh = (h * 2) / zoom; g.drawImage(g.canvas, (c - sw / 2) * dpr, (y - sh / 2) * dpr, sw * dpr, sh * dpr, c - R, y - h, R * 2, h * 2); }
  const b = g.createLinearGradient(0, y - h, 0, y + h);
  b.addColorStop(0, A("#ffffff", 0.3 * k)); b.addColorStop(0.16, A("#ffffff", 0.07 * k)); b.addColorStop(0.6, A("#ffffff", 0.04 * k)); b.addColorStop(1, A("#ffffff", 0.2 * k));
  g.fillStyle = b; g.fillRect(c - R, y - h, R * 2, h * 2);
  for (const [yy, a] of [[y - h + 0.6, 0.6], [y + h - 0.6, 0.32]] as const) { const l = g.createLinearGradient(c - half, 0, c + half, 0); l.addColorStop(0, A("#ffffff", 0)); l.addColorStop(0.42, A("#ffffff", a * k)); l.addColorStop(1, A("#ffffff", 0)); g.fillStyle = l; g.fillRect(c - R, yy - 0.6, R * 2, small ? 0.9 : 1.2); }
  g.restore();
}

function drawGloss(s: View) {
  const { g, c, R, e, light, p, n } = s, aw = Math.max(clamp(n.seat) * 0.5, clamp(n.frost) * 0.35, clamp(n.empty) * 0.35);
  g.save(); g.globalAlpha = 1 - aw; g.save(); g.beginPath(); g.arc(c, c, R, 0, TAU); g.clip(); glow(g, c - R * 0.36, c - R * 0.5, R * 0.56, "#ffffff", (0.12 + e * 0.36) * (light ? 1.25 : 1)); g.restore();
  const l = g.createLinearGradient(c - R * 0.7, c - R * 0.7, c + R * 0.7, c + R * 0.7);
  l.addColorStop(0, A("#ffffff", 0.34 + e * 0.3)); l.addColorStop(0.45, A("#ffffff", 0.07)); l.addColorStop(0.7, A("#ffffff", 0.05)); l.addColorStop(1, A(p.alt, 0.4 + e * 0.2));
  g.beginPath(); g.arc(c, c, R - 0.5, 0, TAU); g.strokeStyle = l; g.lineWidth = s.small ? 0.8 : Math.max(1, R * 0.012); g.stroke(); g.restore();
}

/* ---------------------------------------------------------------- a body outlives the place it is drawn in */
/** An orb that can go to another place (the orbit, the pill) is one simulation, whichever canvas draws it (B101). */
const bodies = new Map<string, { sim: OrbSim; t: number; homes: number; pace: ReturnType<typeof pacer> }>();

export type LivingOrbProps = {
  /** one of the room's known looks, or a look of its own (lib/orb-look.ts) */
  who: OrbWho | Look; doing?: Doing; size?: number; light?: boolean;
  /** a second verb at the same time: an agent can speak while it writes */
  also?: Doing;
  /** whose colour the light takes: Conn turns green while it listens to you */
  tint?: OrbWho | Look;
  /** read every frame: the real voice level, and for Conn what it is doing this instant (state in React would lag it) */
  live?: () => { level: number; doing?: Doing; tint?: OrbWho | Look };
  /** show the logo in the glass. Conn goes without: it is the room's voice */
  mark?: boolean; seed?: number; rest?: RestStyle; away?: AwayStyle; className?: string; style?: CSSProperties;
  /** a still of a change: `ms` after going from `from` to `doing` (for the film strips) */
  film?: { from: Doing; ms: number };
  /** the same orb in another place keeps its body: the name lib/motion.ts knows it by ("orb:scout") */
  body?: string;
};
/** work comes in bursts (read, write, read...): between two working verbs an orb waits this long, so it never flickers */
const DWELL = 0.35, WORK: Doing[] = ["thinking", "reading", "writing"];
/** B134: what an orb does when only its slow breathing moves (drawn at AMBIENT_FPS once it has settled) */
const CALM: Doing[] = ["rest", "away", "done", "needs"];
const lookFor = (w: OrbWho | Look): Look => (typeof w === "string" ? LOOK[w] : w);
export function LivingOrb({ who, doing = "rest", size = 140, light = false, also, tint, live, mark, seed = 0, rest = "lines", away = "seat", film, body, className, style }: LivingOrbProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const want = useRef<Opts>(null!);
  const look = lookFor(who), shown = mark ?? look.id !== "conn";
  want.current = { who: look, doing, also, light, tint: tint && lookFor(tint), mark: shown, rest, away };
  const liveRef = useRef(live);
  liveRef.current = live;
  const W = Math.round(size * 2.1), from = film?.from, ms = film?.ms;
  const box = useRef({ W, size });
  box.current = { W, size };
  useEffect(() => {
    const cv = ref.current!, dpr = Math.min(2, window.devicePixelRatio || 1), g = cv.getContext("2d")!;
    // on its way to a larger or smaller place it is drawn at the size it is seen at: never a blown-up small picture, never
    // hairlines from a large one. The canvas itself changes size at most twice per move
    let px = 0;
    const draw = (sim: OrbSim) => {
      const { W, size } = box.current, k = zoomOf(body), want = Math.ceil(W * dpr * Math.max(1, k));
      if (px < want || (k === 1 && px !== want)) cv.width = cv.height = px = want;
      const unit = px / (W * k);
      g.setTransform(unit, 0, 0, unit, 0, 0);
      sim.draw(g, W * k, (size / 2) * k, unit);
    };
    if (from !== undefined && ms !== undefined) {
      const sim = new OrbSim({ ...want.current, doing: from }, 5 + seed * 1.37);
      sim.set(want.current); for (let k = 0; k < ms; k += 8) sim.step(Math.min(8, ms - k) / 1000);
      let tries = 0; const stop = join(() => { draw(sim); if (++tries >= 90) stop(); }); // drawn again until the logo file is in
      return stop;
    }
    const known = body ? bodies.get(body) : undefined, still = reduced();
    const me = known ?? { sim: new OrbSim(want.current, 5 + seed * 1.37), t: -1, homes: 0, pace: pacer() }, sim = me.sim;
    if (body) bodies.set(body, me);
    me.homes++;
    // B134: an orb nobody can see (scrolled away, in a closed pane) is not drawn; it is drawn at once when it shows again
    let seen = true;
    const eye = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; if (seen) me.pace.now(); });
    eye?.observe(cv);
    let prev = -1, held = 0, level = known ? sim.level : 0, drawn = "";
    const hear = liveRef.current ? () => level : undefined;
    if (hear && !known) sim.level = 0;
    const leave = join((t) => {
      if (me.t === t || !isHome(body, cv)) return; // it is drawn somewhere else now
      const ft = prev < 0 ? 0 : t - prev; prev = t;
      const now = liveRef.current?.();
      if (now) level = now.level;
      const w = now ? { ...want.current, doing: now.doing ?? want.current.doing, tint: now.tint ? lookFor(now.tint) : want.current.tint } : want.current, swap = w.doing !== sim.o.doing && WORK.includes(w.doing) && WORK.includes(sim.o.doing);
      held = swap ? held + ft : 0;
      if (!swap || held >= DWELL) sim.set(w);
      if (!seen) return;
      // B134: as smooth as it needs and no more: 60 pictures a second while anything is on its way (a voice, a spring, a
      // bead), 30 at rest. Reduced motion: the still picture once, then again only when it changed (or the logo came in)
      // what the picture is made of: its place and size, its logo (and whether the file is in), its glass and the theme
      // (review P3: under reduced motion a new theme or logo is drawn too, not only a new state)
      const o = sim.o, look = `${o.who.id} ${o.who.mark} ${o.who.paint.hue} ${o.who.paint.hi} ${o.tint?.id ?? ""} ${o.tint?.paint.hue ?? ""} ${o.light} ${o.mark} ${o.rest} ${o.away}`;
      const key = `${box.current.W} ${box.current.size} ${zoomOf(body)} ${!!mask(o.who.mark)} ${look}`;
      const calm = still ? sim.tau >= 1.2 : sim.settled() && CALM.includes(sim.o.doing) && (!sim.o.also || CALM.includes(sim.o.also));
      if (still && calm && key === drawn) return;
      if (!me.pace.due(t, calm ? AMBIENT_FPS : ACTIVE_FPS) && key === drawn) return;
      const dt = me.t < 0 ? 0 : Math.min(0.05, t - me.t);
      me.t = t; sim.hear = hear;
      if (!still) sim.step(dt); else if (sim.tau < 1.2 || key !== drawn) sim.step(Math.max(dt, 0.016)); // a new look: its colours are taken up
      draw(sim); drawn = key;
    });
    return () => {
      leave(); eye?.disconnect();
      // nobody takes it over: the agent left the room, and its orb (which holds this canvas) is forgotten
      if (--me.homes === 0 && body) setTimeout(() => { if (!me.homes && bodies.get(body) === me) bodies.delete(body); }, FRESH_MS);
    };
  }, [seed, from, ms, body]);
  return (
    <span className={cn("relative block shrink-0", className)} style={{ width: size, height: size, ...style }}>
      <canvas ref={ref} aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ width: W, height: W, maxWidth: "none" }} />
    </span>
  );
}

/** the orb with its words: who, what it is doing, and on what */
export function LabelledOrb({ note, elapsed, label, name, textScale = 1, ...o }: Omit<LivingOrbProps, "who" | "tint"> & { who: OrbWho | Look; tint?: OrbWho | Look; name?: string; note?: string; elapsed?: string; label?: string; textScale?: number }) {
  const paintOf = (w: OrbWho | Look) => (typeof w === "string" ? ORB[w] : { name: "", ...w.paint }); // a look of its own: name it
  const p = paintOf(o.who), d = o.doing ?? "rest", tint = paintOf(o.tint ?? o.who), size = o.size ?? 140;
  // B121: every state's line wears its mark in the orb's colour; only Speaking and Needs you (and Conn hearing you, in
  // green) colour their words too
  const s = STATUS[d], own = o.light ? tint.textLight : tint.text, amber = o.light ? "#9A6200" : AMBER;
  const col = s.words === "amber" ? amber : s.words === "self" || (d === "listening" && o.tint) ? own : undefined;
  const markCol = s.mark === "amber" ? amber : s.mark === "self" ? own : undefined;
  return (
    <div className="flex flex-col items-center">
      <LivingOrb {...o} />
      <div className="flex flex-col items-center text-center leading-snug" style={{ marginTop: size * 0.27 + 8 }}>
        <span className={cn("font-semibold", d === "rest" || d === "away" ? "text-foreground/70" : "text-foreground")} style={{ fontSize: 17 * textScale }}>{name ?? p.name}</span>
        <span className={cn("flex items-center whitespace-nowrap", col ? "font-medium" : "text-foreground/65")} style={{ fontSize: 15 * textScale, color: col, minHeight: 22 * textScale, gap: 6 * textScale }}>
          <StatusIcon doing={d} color={markCol} size={Math.round(12 * textScale)} />
          <span>{label ?? DOING_TEXT[d]}{d === "needs" && note ? ":" : ""}{note && <span className={col ? "opacity-90" : undefined}> {note}</span>}{elapsed && <span className="font-normal tabular-nums text-foreground/45"> · {elapsed}</span>}</span>
        </span>
      </div>
    </div>
  );
}
