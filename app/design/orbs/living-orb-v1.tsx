"use client";

// Conn, the living orbs (round 3, Nic 11 Dec): back to the glass voice orb of the first version, for every agent.
// Two channels, never mixed:
//   who   = the colour of the glass and the real logo in it. It never changes.
//   doing = the rings and the light. One motion per verb. How bright an orb is says how much it matters now:
//           speaking is the brightest thing in the room, working orbs glow, resting ones are dim.
// Three looks share the same states: "glass" (brand-coloured glass), "lit" (dark glass, the logo is the light),
// "rings" (no body: the logo held by its rings). Design-only: plain 2D canvas, one shared loop, still for reduced motion.

import { useEffect, useRef, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import claudeLogo from "@/assets/claude.svg";

export type Look = "glass" | "lit" | "rings";
export type Doing = "rest" | "listening" | "thinking" | "reading" | "writing" | "speaking" | "needs" | "done" | "away";
export type OrbWho = "claude" | "alpha" | "neon" | "conn" | "human";

type Paint = { name: string; hi: string; hue: string; lo: string; alt: string; text: string; textLight: string };
export const ORB: Record<OrbWho, Paint> = {
  claude: { name: "Claude", hi: "#FFD2BC", hue: "#E07A55", lo: "#8E3A20", alt: "#FFB27A", text: "#F2A184", textLight: "#A94A28" },
  alpha: { name: "Alpha", hi: "#C3CEFF", hue: "#3F62FF", lo: "#0D18A0", alt: "#5CB8FF", text: "#94A8FF", textLight: "#2440D8" },
  neon: { name: "Neon", hi: "#E9E2FF", hue: "#9A7BFF", lo: "#4A2A9E", alt: "#FF8FCB", text: "#BFA9FF", textLight: "#6A45D6" },
  conn: { name: "Conn", hi: "#FFFFFF", hue: "#B4C4F6", lo: "#3D4A8F", alt: "#8DE8DD", text: "#DCE4FA", textLight: "#44527E" },
  human: { name: "You", hi: "#D4FBE3", hue: "#3FC27A", lo: "#0F6B3C", alt: "#A6F0B8", text: "#6FDC9E", textLight: "#15803D" },
};
export const DOING_TEXT: Record<Doing, string> = { rest: "", listening: "Listening", thinking: "Thinking", reading: "Reading", writing: "Writing", speaking: "Speaking", needs: "Needs you", done: "Done", away: "Away" };

const AMBER = "#F5B544";
const GREEN = "#3FC27A";
const TAU = Math.PI * 2;

/* ---------------------------------------------------------------- colour */
const rgb = (h: string) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const; };
const A = (h: string, a: number) => { const [r, g, b] = rgb(h); return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`; };
const mix = (a: string, b: string, k: number) => { const x = rgb(a), y = rgb(b); return "#" + [0, 1, 2].map((i) => Math.round(x[i] + (y[i] - x[i]) * k).toString(16).padStart(2, "0")).join(""); };
type P = { hi: string; hue: string; lo: string; alt: string };
const mixP = (a: P, b: P, k: number): P => ({ hi: mix(a.hi, b.hi, k), hue: mix(a.hue, b.hue, k), lo: mix(a.lo, b.lo, k), alt: mix(a.alt, b.alt, k) });

/* ---------------------------------------------------------------- marks: the real logo, once as a white mask */
const MS = 320;
const masks = new Map<OrbWho, HTMLCanvasElement>();
const loading = new Set<OrbWho>();
function mask(who: OrbWho): HTMLCanvasElement | null {
  const have = masks.get(who);
  if (have) return have;
  if (loading.has(who)) return null;
  loading.add(who);
  const c = document.createElement("canvas");
  c.width = c.height = MS;
  const g = c.getContext("2d")!;
  g.fillStyle = g.strokeStyle = "#fff";
  if (who === "claude") {
    const img = new Image();
    img.onload = () => {
      const w = img.width || 24, h = img.height || 24, k = (MS * 0.8) / Math.max(w, h);
      g.drawImage(img, (MS - w * k) / 2, (MS - h * k) / 2, w * k, h * k);
      g.globalCompositeOperation = "source-in"; g.fillRect(0, 0, MS, MS);
      masks.set(who, c);
    };
    img.src = claudeLogo;
    return null;
  }
  if (who === "neon") { g.translate(MS * 0.06, MS * 0.06); g.scale((MS * 0.88) / 24, (MS * 0.88) / 24); g.fill(new Path2D("M12 2C12 7.5 16.5 12 22 12C16.5 12 12 16.5 12 22C12 16.5 7.5 12 2 12C7.5 12 12 7.5 12 2Z")); }
  else if (who === "conn") { g.lineWidth = MS * 0.085; g.lineCap = "round"; g.beginPath(); g.arc(MS / 2, MS / 2, MS * 0.34, Math.PI * 0.25, Math.PI * 1.75); g.stroke(); }
  else { g.font = `600 ${MS * 0.62}px Geist, system-ui`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(ORB[who].name[0], MS / 2, MS * 0.53); }
  masks.set(who, c);
  return c;
}
const tints = new Map<string, HTMLCanvasElement>();
function tinted(who: OrbWho, a: string, b: string) {
  const m = mask(who);
  if (!m) return null;
  const key = `${who}${a}${b}`;
  let c = tints.get(key);
  if (!c) {
    if (tints.size > 240) tints.clear();
    c = document.createElement("canvas"); c.width = c.height = MS;
    const g = c.getContext("2d")!;
    g.drawImage(m, 0, 0); g.globalCompositeOperation = "source-in";
    const l = g.createLinearGradient(MS * 0.2, MS * 0.1, MS * 0.8, MS * 0.9); l.addColorStop(0, a); l.addColorStop(1, b);
    g.fillStyle = l; g.fillRect(0, 0, MS, MS);
    tints.set(key, c);
  }
  return c;
}

/* ---------------------------------------------------------------- what each verb does to the light */
type Mix = Record<Doing, number>;
const DOINGS: Doing[] = ["rest", "listening", "thinking", "reading", "writing", "speaking", "needs", "done", "away"];
/** how bright the orb is: speaking 1, working about a half, resting low */
const ENERGY: Mix = { rest: 0.16, listening: 0.4, thinking: 0.5, reading: 0.5, writing: 0.5, speaking: 1, needs: 0.34, done: 0.6, away: 0 };
const sum = (m: Mix, t: Mix) => DOINGS.reduce((s, d) => s + m[d] * t[d], 0);

/** a voice-like level, for frames without a microphone */
export const voiceLevel = (t: number) => 0.46 + 0.3 * Math.sin(t * 4.7) * Math.sin(t * 1.9) + 0.18 * Math.sin(t * 10.3) * Math.sin(t * 0.7);

type Scene = { who: OrbWho; look: Look; m: Mix; p: P; level: number; t: number; R: number; light: boolean; mark: number; small: boolean };

function wobble(g: CanvasRenderingContext2D, c: number, r0: number, amp: number, i: number, t: number, open = 0) {
  g.beginPath();
  for (let a = open; a <= TAU + 0.02 - open; a += Math.PI / 90) {
    const k = 1 + amp * (Math.sin(a * (3 + i) + t * (1.45 + i * 0.22)) * 0.6 + Math.sin(a * (5 + i) - t * (2.3 - i * 0.3)) * 0.4);
    const x = c + Math.cos(a) * r0 * k, y = c + Math.sin(a) * r0 * k;
    a === open ? g.moveTo(x, y) : g.lineTo(x, y);
  }
}

/** thinking: two tilted orbits with a bead on each. Half is drawn behind the glass, half in front. */
function orbits(g: CanvasRenderingContext2D, s: Scene, c: number, front: boolean) {
  const k = s.m.thinking;
  if (k < 0.02) return;
  const lw = s.small ? 1 : Math.max(1.2, s.R * 0.016);
  for (let i = 0; i < 2; i++) {
    const rx = s.R * (1.3 + i * 0.13), ry = rx * (0.34 + 0.07 * Math.sin(s.t * 0.5 + i));
    const rot = (i ? -0.62 : 0.42) + Math.sin(s.t * 0.22 + i) * 0.14;
    g.save(); g.translate(c, c); g.rotate(rot);
    g.beginPath(); g.ellipse(0, 0, rx, ry, 0, front ? 0 : Math.PI, front ? Math.PI : TAU);
    g.strokeStyle = A(s.light ? s.p.hue : s.p.hi, (front ? 0.5 : 0.2) * k); g.lineWidth = lw; g.stroke();
    const a = (s.t * (i ? -1.5 : 1.9) + i * 2) % TAU;
    const y = Math.sin(a);
    if (y >= 0 === front) {
      for (let q = 7; q >= 0; q--) { // the bead and its tail
        const b = a - q * 0.07 * (i ? -1 : 1);
        g.beginPath(); g.arc(Math.cos(b) * rx, Math.sin(b) * ry, s.R * (0.05 - q * 0.005) * (front ? 1 : 0.75), 0, TAU);
        g.fillStyle = A(q ? s.p.hue : s.light ? s.p.lo : "#ffffff", (q ? 0.35 - q * 0.04 : 1) * k * (front ? 1 : 0.5)); g.fill();
      }
    }
    g.restore();
  }
}

/** the rings: the signature of the first orb. Same contours, now each verb moves them its own way. */
function rings(g: CanvasRenderingContext2D, s: Scene, c: number) {
  const { R, t, m, p, level } = s;
  const bare = s.look === "rings", c3 = bare && s.who === "conn", open = c3 ? 0.62 : 0;
  const lw = (c3 ? 2.1 : 1) * (s.small ? 1.1 : Math.max(1.25, R * (bare ? 0.022 : 0.014)));
  const ink = s.light ? p.hue : mix(p.hue, p.hi, 0.35);
  g.lineCap = "round";
  // at rest: one still circle (in the rings look: three lines lying almost on each other)
  const calm = m.rest + m.thinking * 0.4 + m.reading * 0.8 + m.writing * 0.35 + m.needs * 0.3;
  if (calm > 0.02) {
    const n = bare ? 3 : 1;
    for (let i = 0; i < n; i++) {
      wobble(g, c, R * (c3 ? 0.92 - i * 0.13 : bare ? 1 + i * 0.035 : 1.1), bare ? 0.008 + i * 0.004 : 0, i, t * 0.35, open);
      g.strokeStyle = A(ink, (c3 ? 0.8 - i * 0.27 : bare ? 0.5 - i * 0.13 : 0.2) * calm); g.lineWidth = lw; g.stroke();
    }
  }
  // listening and speaking: the three living contours. Listening leans in, speaking opens with the voice.
  const voice = m.listening + m.speaking;
  if (voice > 0.02) {
    const lv = level * (m.speaking * 1.15 + m.listening * 0.3) / voice;
    const hears = m.listening > m.speaking, vp = hears ? ORB.human : p, vink = s.light ? vp.hue : mix(vp.hue, vp.hi, 0.3); // the rings take the colour of the voice: yours while it listens, its own when it speaks
    for (let i = 0; i < 3; i++) {
      const amp = (0.012 + lv * 0.055) * (1 + i * 0.6);
      wobble(g, c, R * ((bare ? 0.98 : 1.06) + i * 0.075 + lv * (0.07 + i * 0.05)), amp, i, t, open);
      g.strokeStyle = A(vink, (hears ? 0.62 - i * 0.2 : 0.85 - i * 0.2) * Math.min(1, voice)); g.lineWidth = lw * (1.15 - i * 0.12); g.stroke();
    }
    for (let i = 0; i < 3; i++) { // sound: out of the one who speaks, into the one who listens
      const q = (t * 0.42 + i / 3) % 1;
      const r = m.speaking > m.listening ? R * (1.2 + q * 0.46) : R * (1.5 - q * 0.38);
      const a = m.speaking > m.listening ? (1 - q) * 0.34 : Math.sin(q * Math.PI) * 0.22;
      g.beginPath(); g.arc(c, c, r, 0, TAU); g.strokeStyle = A(vp.hue, a * Math.min(1, voice) * (hears ? 1.6 : 1)); g.lineWidth = lw * 0.9; g.stroke();
    }
  }
  // writing: a line is drawn round the orb, hand-set, with a bright pen tip. Then the next one starts.
  if (m.writing > 0.02) {
    const q = (t / 3.4) % 1, len = Math.min(1, q / 0.86), fade = q > 0.86 ? 1 - (q - 0.86) / 0.14 : 1;
    const r0 = R * (bare ? 1.06 : 1.17), a0 = -Math.PI / 2;
    const at = (a: number) => { const r = r0 + Math.sin(a * 17) * R * 0.016 + Math.sin(a * 29) * R * 0.01; return [c + Math.cos(a0 + a) * r, c + Math.sin(a0 + a) * r] as const; };
    g.beginPath();
    for (let a = 0; a <= TAU * len; a += 0.02) { const [x, y] = at(a); a === 0 ? g.moveTo(x, y) : g.lineTo(x, y); }
    g.strokeStyle = A(ink, 0.9 * m.writing * fade); g.lineWidth = lw * 1.7; g.stroke();
    const [x, y] = at(TAU * len);
    const pen = g.createRadialGradient(x, y, 0, x, y, R * 0.2); pen.addColorStop(0, A(s.light ? p.hue : "#ffffff", 0.95 * m.writing * fade)); pen.addColorStop(0.28, A(p.hue, 0.6 * m.writing * fade)); pen.addColorStop(1, A(p.hue, 0));
    g.fillStyle = pen; g.beginPath(); g.arc(x, y, R * 0.2, 0, TAU); g.fill();
  }
  // needs you: an open amber ring that breathes. It is the only amber in the room.
  if (m.needs > 0.02) {
    const b = 0.5 + 0.5 * Math.sin(t * (TAU / 2.4));
    g.save(); g.shadowColor = A(AMBER, 0.8 * b); g.shadowBlur = R * 0.22;
    g.beginPath(); g.arc(c, c, R * (1.17 + b * 0.02), -Math.PI * 0.32, Math.PI * 1.32);
    g.strokeStyle = A(AMBER, (0.72 + b * 0.28) * m.needs); g.lineWidth = lw * 2.6; g.stroke(); g.restore();
  }
  // done: the ring closes; the green is only in the check
  if (m.done > 0.02) {
    g.beginPath(); g.arc(c, c, R * 1.13, -Math.PI / 2, -Math.PI / 2 + TAU * m.done);
    g.strokeStyle = A(ink, 0.95 * m.done); g.lineWidth = lw * 2.2; g.stroke();
  }
  // away: the light is out. A dashed outline keeps the place.
  if (m.away > 0.02) {
    g.save(); g.setLineDash([R * 0.05, R * 0.09]); g.beginPath(); g.arc(c, c, R * 1.0, 0, TAU);
    g.strokeStyle = A(s.light ? "#5b6275" : "#aab2c6", 0.5 * m.away); g.lineWidth = lw; g.stroke(); g.restore();
  }
}

/** how far the lit glass has filled with its colour: nothing at rest, a third while working, all of it when speaking */
const full = (e: number) => Math.pow(Math.max(0, (e - 0.2) / 0.8), 0.95);

function body(g: CanvasRenderingContext2D, s: Scene, c: number, e: number) {
  const { R: R0, t, p, m, light } = s;
  const R = R0 * (1 + s.level * 0.035 * m.speaking);
  const there = 1 - m.away;
  const disc = () => { g.beginPath(); g.arc(c, c, R, 0, TAU); };
  if (s.look === "rings") {
    const f = g.createRadialGradient(c, c, 0, c, c, R); f.addColorStop(0, A(p.hue, (0.06 + e * 0.26) * there)); f.addColorStop(1, A(p.hue, 0.02 * there));
    g.fillStyle = f; disc(); g.fill();
    return;
  }
  const lit = s.look === "lit";
  g.save();
  g.globalAlpha = there + m.away * 0.16;
  // the glass
  const f = g.createRadialGradient(c - R * 0.32, c - R * 0.4, R * 0.04, c, c, R * 1.02);
  if (lit) {
    const q = light ? Math.pow(full(e), 0.22) : full(e), S = (dark: string, pale: string, glass: string) => mix(light ? pale : dark, glass, q); // fills with its colour as it gets busier
    f.addColorStop(0, S(mix("#1d2029", p.hue, 0.1), "#ffffff", mix(p.hue, p.hi, s.who === "conn" ? 0.5 : 0.75)));
    f.addColorStop(0.4, S(mix("#0f1117", p.lo, 0.14), mix("#ffffff", p.hi, 0.25), mix(p.hue, p.hi, 0.12)));
    f.addColorStop(0.76, S(mix("#0b0c11", p.lo, 0.26), mix("#f1f3f9", p.hi, 0.45), mix(p.hue, p.lo, 0.5)));
    f.addColorStop(1, S(mix("#0c0d13", p.lo, 0.5), mix("#d6dae6", p.hue, 0.3), p.lo));
  } else {
    const dim = light ? 0 : (1 - Math.min(1, e * 1.5)) * (s.who === "conn" ? 0.36 : 0.46); // a resting orb keeps its colour but gives off less light
    const D = (h: string) => mix(h, "#0b0d13", dim), lo = light && s.who === "conn" ? mix(p.lo, p.hue, 0.5) : p.lo;
    f.addColorStop(0, D(mix(p.hue, p.hi, s.who === "conn" ? 0.5 : 0.75))); f.addColorStop(0.36, D(mix(p.hue, p.hi, 0.12))); f.addColorStop(0.74, D(mix(p.hue, lo, 0.5))); f.addColorStop(1, D(lo));
  }
  g.fillStyle = f; disc(); g.fill(); g.clip();
  // the light inside: three slow clouds, as in the first orb. Thinking stirs them, a voice lifts them.
  const pace = 0.35 + m.thinking * 1.5 + m.speaking * 0.8 + m.listening * 0.4;
  if (!light || !lit) g.globalCompositeOperation = "lighter";
  const cloud = s.who === "conn" && p.hue === ORB.conn.hue ? ["#A9C4FF", "#7FE7DA", "#B58CFF"] : lit ? [p.hue, p.alt, p.hue] : [p.hi, p.alt, p.hue];
  for (let i = 0; i < 3; i++) {
    const sw = 0.36 + m.thinking * 0.12;
    const x = c + Math.cos(t * pace * (0.62 - i * 0.11) + i * 2.1) * R * sw, y = c + Math.sin(t * pace * (0.5 - i * 0.07) + i * 1.3) * R * sw;
    const r = R * (0.62 + e * 0.22 + s.level * 0.12 * m.speaking);
    const b = g.createRadialGradient(x, y, 0, x, y, r);
    const a = (lit ? (0.04 + e * 0.34) * (light ? 0.75 : 1) : 0.07 + e * 0.24) * (s.who === "conn" && p.hue === ORB.conn.hue ? 0.85 - e * 0.5 : 1);
    b.addColorStop(0, A(cloud[i], a)); b.addColorStop(1, A(cloud[i], 0));
    g.fillStyle = b; g.fillRect(c - R, c - R, R * 2, R * 2);
  }
  g.globalCompositeOperation = "source-over";
  // the far edge catches the light back: this is what makes it read as glass
  const back = g.createRadialGradient(c + R * 0.3, c + R * 0.82, 0, c + R * 0.3, c + R * 0.82, R * 0.75);
  back.addColorStop(0, A(p.alt, (lit ? 0.2 : 0.34) + e * 0.22)); back.addColorStop(1, A(p.alt, 0)); g.fillStyle = back; g.fillRect(c - R, c - R, R * 2, R * 2);
  const rim = g.createRadialGradient(c, c, R * 0.8, c, c, R); rim.addColorStop(0, A(p.hi, 0)); rim.addColorStop(1, A(light && lit ? p.hue : p.hi, (lit ? 0.16 : 0.2) + e * 0.24)); g.fillStyle = rim; g.fillRect(c - R, c - R, R * 2, R * 2);
  g.restore();
}

/** reading: a bright line passes down the glass, like a page going by */
function scan(g: CanvasRenderingContext2D, s: Scene, c: number) {
  const k = s.m.reading, R = s.R;
  if (k < 0.02) return;
  const y = c + Math.sin(s.t * 1.7) * R * 0.74, h = R * 0.42, col = s.light && s.look !== "glass" ? s.p.hue : "#ffffff";
  g.save(); g.beginPath(); g.arc(c, c, R, 0, TAU); g.clip();
  const b = g.createLinearGradient(0, y - h, 0, y + h);
  b.addColorStop(0, A(col, 0)); b.addColorStop(0.46, A(col, 0.26 * k)); b.addColorStop(0.5, A(col, 0.95 * k)); b.addColorStop(0.54, A(col, 0.26 * k)); b.addColorStop(1, A(col, 0));
  g.fillStyle = b; g.fillRect(c - R, y - h, R * 2, h * 2); g.restore();
}

function gloss(g: CanvasRenderingContext2D, s: Scene, c: number, e: number) {
  if (s.look === "rings") return;
  const { R, light } = s, there = 1 - s.m.away * 0.8, lit = s.look === "lit";
  g.save(); g.beginPath(); g.arc(c, c, R, 0, TAU); g.clip();
  const x = c - R * 0.36, y = c - R * 0.5;
  const sp = g.createRadialGradient(x, y, 0, x, y, R * 0.56); sp.addColorStop(0, `rgba(255,255,255,${(lit ? 0.2 : 0.5) * there * (light ? 1.2 : 0.65 + e * 0.35)})`); sp.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = sp; g.fillRect(c - R, c - R, R * 2, R * 2); g.restore();
  // a hairline of light round the edge, strongest top left
  const l = g.createLinearGradient(c - R * 0.7, c - R * 0.7, c + R * 0.7, c + R * 0.7);
  const edge = light && lit ? s.p.hue : "#ffffff";
  l.addColorStop(0, A(edge, 0.6 * there)); l.addColorStop(0.45, A(edge, 0.07 * there)); l.addColorStop(0.7, A(edge, 0.05 * there)); l.addColorStop(1, A(s.p.alt, 0.55 * there));
  g.beginPath(); g.arc(c, c, R - 0.5, 0, TAU); g.strokeStyle = l; g.lineWidth = s.small ? 0.8 : Math.max(1, R * 0.012); g.stroke();
}

function logo(g: CanvasRenderingContext2D, s: Scene, c: number, e: number) {
  if (s.mark < 0.01 || (s.look === "rings" && s.who === "conn")) return; // in the rings look, Conn is the open ring
  const { p, light, look, R, m } = s;
  const k = (look === "rings" ? 1.2 : s.small ? 1.16 : 1.02) * R * (s.who === "conn" ? 1.16 : 1);
  let a = "#ffffff", b = "#ffffff", glow = 0, alpha = 1;
  if (look === "glass") { alpha = 0.72 + Math.min(1, e * 1.4) * 0.28; if (s.who === "conn" ) { a = light ? p.lo : "#ffffff"; b = light ? p.lo : mix(p.hi, p.hue, 0.1); } }
  else { const q = Math.round(Math.min(1, e * 1.25) * 10) / 10; const w = look === "lit" ? Math.round(Math.pow(full(e), light ? 0.22 : 1) * 10) / 10 : 0;
    a = light ? mix(mix(p.hue, p.lo, 0.2), "#ffffff", w) : mix(mix(p.hue, p.hi, 0.72), "#ffffff", Math.min(1, q * 1.1)); b = light ? mix(p.lo, "#ffffff", w) : mix(mix(p.hue, p.hi, 0.3 + q * 0.6), "#ffffff", q * q); glow = e; alpha = 0.78 + Math.min(1, e * 1.4) * 0.22; }
  if (m.away > 0.5) { a = b = light ? "#8a91a3" : "#9aa2b5"; alpha = 0.45; glow = 0; }
  const img = tinted(s.who, a, b);
  if (!img) return;
  g.save(); g.globalAlpha = alpha * s.mark;
  if (look === "glass") { g.shadowColor = A(p.lo, 0.55); g.shadowBlur = R * 0.12; g.shadowOffsetY = R * 0.03; }
  else if (!light) { g.shadowColor = A(p.hue, 0.5 + glow * 0.5); g.shadowBlur = R * (0.12 + glow * 0.45); }
  const z = k * (1 + s.level * 0.05 * m.speaking);
  g.drawImage(img, c - z / 2, c - z / 2, z, z);
  if (glow > 0.6 && !light) g.drawImage(img, c - z / 2, c - z / 2, z, z);
  g.restore();
}

function paint(g: CanvasRenderingContext2D, W: number, s: Scene) {
  const c = W / 2, e = Math.min(1, sum(s.m, ENERGY));
  g.clearRect(0, 0, W, W);
  // the halo: how far its light reaches into the room
  const reach = s.R * (1.3 + e * 0.62 + s.level * 0.1 * s.m.speaking);
  const h = g.createRadialGradient(c, c, s.R * 0.72, c, c, reach);
  const a = (s.light ? 0.5 : 0.62) * e * (1 - s.m.away) * (s.look === "lit" ? 0.8 : 1);
  h.addColorStop(0, A(s.p.hue, a)); h.addColorStop(0.4, A(s.p.hue, a * 0.36)); h.addColorStop(1, A(s.p.hue, 0));
  g.fillStyle = h; g.fillRect(0, 0, W, W);
  orbits(g, s, c, false);
  body(g, s, c, e);
  logo(g, s, c, e);
  scan(g, s, c);
  gloss(g, s, c, e);
  rings(g, s, c);
  orbits(g, s, c, true);
  if (s.m.done > 0.6) { // the check, outside the logo so who it is stays readable
    const r = s.R * 0.26, x = c + s.R * 0.8, y = c + s.R * 0.8;
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.fillStyle = GREEN; g.fill();
    g.beginPath(); g.moveTo(x - r * 0.42, y + r * 0.02); g.lineTo(x - r * 0.1, y + r * 0.34); g.lineTo(x + r * 0.46, y - r * 0.3); g.strokeStyle = "#06240f"; g.lineWidth = r * 0.24; g.lineCap = g.lineJoin = "round"; g.stroke();
  }
}

/* ---------------------------------------------------------------- one loop for every orb on the page */
const live = new Set<(t: number) => void>();
let raf = 0;
const t0 = typeof performance !== "undefined" ? performance.now() : 0;
const tick = () => { const t = (performance.now() - t0) / 1000 + 5; live.forEach((f) => f(t)); raf = live.size ? requestAnimationFrame(tick) : 0; };
function join(f: (t: number) => void) { live.add(f); if (!raf) raf = requestAnimationFrame(tick); return () => { live.delete(f); }; }

export type LivingOrbProps = {
  who: OrbWho; look?: Look; doing?: Doing; size?: number; light?: boolean;
  /** whose colour the light takes: Conn turns green while it listens to you */
  tint?: OrbWho;
  /** show the logo in the glass (Conn can go without: it is the room's voice) */
  mark?: boolean; seed?: number;
  /** a second verb at the same time: an agent can speak while it writes */
  also?: Doing; className?: string; style?: CSSProperties;
};
export function LivingOrb({ who, look = "glass", doing = "rest", size = 140, light = false, tint, mark: showMark = true, seed = 0, also, className, style }: LivingOrbProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const want = useRef({ who, look, doing, also, light, tint, showMark });
  want.current = { who, look, doing, also, light, tint, showMark };
  const W = Math.round(size * 2.1);
  useEffect(() => {
    const cv = ref.current!;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = cv.height = W * dpr;
    const g = cv.getContext("2d")!;
    g.scale(dpr, dpr);
    const m = Object.fromEntries(DOINGS.map((d) => [d, d === want.current.doing || d === want.current.also ? 1 : 0])) as Mix;
    let p: P = ORB[want.current.tint ?? want.current.who], mk = want.current.showMark ? 1 : 0, last = -1;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    return join((t) => {
      const w = want.current, dt = last < 0 ? 0 : Math.min(0.1, t - last); last = t;
      const k = 1 - Math.exp(-dt * 5); // states melt into each other in about half a second
      for (const d of DOINGS) m[d] += ((d === w.doing || d === w.also ? 1 : 0) - m[d]) * k;
      const goal = ORB[w.tint ?? w.who]; p = k ? mixP(p, goal, p.hue === goal.hue ? 1 : Math.max(k, 0.02)) : p;
      mk += ((w.showMark ? 1 : 0) - mk) * k;
      const T = (still ? 6 : t) + seed * 1.37;
      paint(g, W, { who: w.who, look: w.look, m, p, level: Math.max(0, voiceLevel(T)), t: T, R: size / 2, light: w.light, mark: mk, small: size < 44 });
    });
  }, [W, size, seed]);
  return (
    <span className={cn("relative block shrink-0", className)} style={{ width: size, height: size, ...style }}>
      <canvas ref={ref} aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ width: W, height: W }} />
    </span>
  );
}

/** the orb with its words: who, what it is doing, and on what */
export function LabelledOrb({ note, elapsed, label, textScale = 1, ...o }: LivingOrbProps & { note?: string; elapsed?: string; label?: string; textScale?: number }) {
  const p = ORB[o.who], d = o.doing ?? "rest", tint = ORB[o.tint ?? o.who];
  const col = d === "needs" ? (o.light ? "#9A6200" : AMBER) : d === "speaking" || d === "listening" ? (o.light ? tint.textLight : tint.text) : undefined;
  const size = o.size ?? 140;
  return (
    <div className="flex flex-col items-center">
      <LivingOrb {...o} />
      <div className="flex flex-col items-center text-center leading-snug" style={{ marginTop: size * 0.27 + 8 }}>
        <span className={cn("font-semibold", d === "rest" || d === "away" ? "text-foreground/70" : "text-foreground")} style={{ fontSize: 17 * textScale }}>{p.name}</span>
        <span className={cn("whitespace-nowrap", !col && "text-foreground/65")} style={{ fontSize: 15 * textScale, color: col, minHeight: 22 * textScale }}>
          {label ?? DOING_TEXT[d]}{d === "needs" && note ? ":" : ""}{note && <span className={col ? "opacity-90" : undefined}> {note}</span>}{elapsed && <span className="tabular-nums text-foreground/45"> · {elapsed}</span>}
        </span>
      </div>
    </div>
  );
}
