// Conn's mark at small sizes (B103, 11 Dec: that kind of orb is the right logo): the logo in the top bar and
// the icon of the browser tab. The glass and its colours are the orb's own (lib/orb-look.ts, components/living-orb.tsx
// paints its glass with glassBody too); what an orb says with four fine lines, 16 pixels say with one bold ring.
// Pure: a 2D context in, no DOM, no clock.
import { ORB, lookOf, type Glass } from "./orb-look.ts";
import { contrast } from "./contrast.ts";

type G = Pick<CanvasRenderingContext2D, "createRadialGradient" | "createLinearGradient" | "beginPath" | "arc" | "fill" | "stroke" | "clearRect" | "moveTo" | "lineTo" | "save" | "restore" | "fillRect" | "clip"> & { fillStyle: unknown; strokeStyle: unknown; lineWidth: number; lineCap: CanvasLineCap; lineJoin: CanvasLineJoin; globalAlpha: number; globalCompositeOperation: GlobalCompositeOperation };
const TAU = Math.PI * 2;
const rgb = (h: string) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const A = (h: string, a: number) => { const [r, g, b] = rgb(h); return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`; };
export const mix = (a: string, b: string, k: number) => { const x = rgb(a), y = rgb(b); return "#" + [0, 1, 2].map((i) => Math.round(x[i] + (y[i] - x[i]) * k).toString(16).padStart(2, "0")).join(""); };

/** The body of the glass, for every orb at every size: lit from the top left, shaded at the far edge. */
export function glassBody(g: G, c: number, R: number, stops: readonly [string, string, string, string]) {
  const f = g.createRadialGradient(c - R * 0.32, c - R * 0.4, R * 0.04, c, c, R * 1.02);
  stops.forEach((s, i) => f.addColorStop([0, 0.36, 0.74, 1][i], s));
  g.beginPath(); g.arc(c, c, R, 0, TAU); g.fillStyle = f; g.fill();
}
const stopsOf = (p: Glass): [string, string, string, string] => [mix(p.hue, p.hi, 0.75), mix(p.hue, p.hi, 0.2), mix(p.hue, p.lo, 0.42), p.lo];
/** the light the far edge gives back: this is what makes a small ball read as glass */
function backLight(g: G, c: number, R: number, col: string, a: number) {
  g.save(); g.beginPath(); g.arc(c, c, R, 0, TAU); g.clip();
  const x = c + R * 0.3, y = c + R * 0.82, b = g.createRadialGradient(x, y, 0, x, y, R * 0.8);
  b.addColorStop(0, A(col, a)); b.addColorStop(1, A(col, 0)); g.fillStyle = b; g.fillRect(c - R, c - R, R * 2, R * 2); g.restore();
}

/* ------------------------------------------------------------------ the logo in the top bar */

/** Conn without its colour (version 1, not used). */
export const GREY_GLASS: Glass = { hi: "#E6E9F2", hue: "#8E96AA", lo: "#3A3F4E", alt: "#B6BED2" };
/** 1: two calm lines that breathe (the room's). 2: two tilted orbits. 3: in its own colour, one line */
export type MarkStyle = 1 | 2 | 3;
export const MARK: MarkStyle = 3; // picked 11 Dec

/** The logo in a square of `W`; `t` in seconds. It hardly moves: a breath takes nine seconds. In the app: 3, Conn in its own
 *  colour with one line. */
export function drawMark(g: G, W: number, t: number, o: { style?: MarkStyle; light?: boolean } = {}) {
  const style = o.style ?? MARK, c = W / 2, p: Glass = style === 3 ? ORB.conn : GREY_GLASS, R = W * (style === 2 ? 0.27 : 0.3);
  const ink = style === 3 ? (o.light ? mix(p.hue, p.lo, 0.45) : p.hue) : o.light ? "#6C7386" : "#AEB5C6", lw = Math.max(1, W * 0.045);
  g.clearRect(0, 0, W, W);
  g.lineJoin = g.lineCap = "round";
  const line = (r: number, a: number, amp: number, turn: number, squash = 1, from = 0, to = TAU) => {
    const n = 64, cr = Math.cos(turn), sr = Math.sin(turn);
    g.beginPath();
    for (let i = 0; i <= n; i++) {
      const th = from + ((to - from) * i) / n, q = r * (1 + amp * Math.sin(th * 3 + t * 0.5)), x = Math.cos(th) * q, y = Math.sin(th) * q * squash;
      const px = c + x * cr - y * sr, py = c + x * sr + y * cr;
      i ? g.lineTo(px, py) : g.moveTo(px, py);
    }
    g.strokeStyle = A(ink, a); g.lineWidth = lw; g.stroke();
  };
  const breath = (shift: number) => 0.5 + 0.5 * Math.sin((t * TAU) / 9 - shift);
  const orbits = [0.5, -0.62].map((x, i) => x + Math.sin(t * 0.16 + i * 2) * 0.22);
  if (style === 2) orbits.forEach((turn) => line(W * 0.45, 0.4, 0, turn, 0.4, Math.PI, TAU)); // the far halves pass behind
  glassBody(g, c, R, stopsOf(p));
  backLight(g, c, R, p.alt, 0.5);
  if (style === 2) orbits.forEach((turn) => line(W * 0.45, 0.85, 0, turn, 0.4, 0, Math.PI));
  if (style === 1) { line(W * (0.375 + breath(0) * 0.012), 0.78, 0.018, t * 0.12); line(W * (0.455 + breath(0.9) * 0.016), 0.34, 0.026, -t * 0.09); }
  if (style === 3) line(W * (0.4 + breath(0) * 0.014), 0.72, 0.02, t * 0.12);
}

/* ------------------------------------------------------------------ the icon of the browser tab */

const PARTS = ["hi", "hue", "lo", "alt"] as const;

/** What the room is doing, as far as 16 pixels can tell. */
export type TabState = {
  doing: "rest" | "hearing" | "speaking" | "thinking" | "away";
  /** whose voice (its colour, hex) */
  voice?: string;
  /** the speaker's own glass, as its orb on screen has it (lookOf of its mark and colour): the whole tab orb takes it.
   *  None for Conn. Without one, the glass is found from `voice` alone (speakerGlass) */
  glass?: Glass;
  /** an agent waits for the human: an amber dot, whatever else happens */
  needs?: boolean;
};
export type TabRoom = { conn: string; held?: boolean; humanTalking?: boolean; muted?: boolean; voice?: string | null; glass?: Glass | null; thinking?: boolean; waiting?: boolean };

/** From the room to the tab. The human's own voice comes first: it says "I hear you" also from another tab. */
export function tabStateOf(r: TabRoom): TabState {
  const needs = !!r.waiting && r.conn !== "ended";
  if (r.conn !== "live" || r.held) return { doing: r.conn === "ready" ? "rest" : "away", needs };
  if (r.humanTalking && !r.muted) return { doing: "hearing", needs };
  if (r.voice) return { doing: "speaking", voice: r.voice, ...(r.glass ? { glass: r.glass } : null), needs };
  return { doing: r.thinking ? "thinking" : "rest", needs };
}
export const tabKey = (s: TabState) => `${s.doing} ${s.voice ?? ""} ${s.glass ? PARTS.map((k) => s.glass![k]).join(",") : ""} ${s.needs ? "needs" : ""}`;

type Channel = `${keyof Glass}${0 | 1 | 2}`;
/** The numbers a tab icon is drawn from; a change of state glides from one set to the next, colour by colour
 *  (components/conn-mark.tsx). `hi0`..`alt2`: the glass of the ball, as red, green and blue. */
export type TabPose = { /** 0 a full ball, 1 a ball in a ring */ ring: number; /** the ring is a quarter that goes round */ arc: number; grey: number; dot: number; /** the ring's colour */ r: number; g: number; b: number } & Record<Channel, number>;
const AMBER = "#F5A524", BLUE = "#8095F4"; // Conn's own ring: its pale blue, deep enough for a light tab bar
const REST: Glass = { ...ORB.conn, hue: "#9DB0F5" }; // a step deeper than the large orb, so a light tab bar does not wash it out
const HEARING: Glass = { ...ORB.human, hi: "#A9F2C6" };
const isHex = (h: string | undefined): h is string => !!h && /^#[0-9a-f]{6}$/i.test(h);

/** REST's trick for any glass: its body a step deeper (toward its shade) until it still reads on a white tab bar. */
export function deeper(p: Glass, min = 2.4): Glass {
  for (let k = 0; k <= 0.6; k += 0.05) { const hue = mix(p.hue, p.lo, k); if (contrast(hue, "#ffffff") >= min) return k ? { ...p, hue } : p; }
  return { ...p, hue: mix(p.hue, p.lo, 0.6) };
}
/** The glass of whoever speaks when only its colour is known (B121, 12 Dec): the drawn pair of the known orb with that
 *  colour (lib/orb-look.ts ORB), else a glass made from it the way the big orb makes one (lookOf). Conn keeps its tab blue.
 *  The room passes the speaker's own glass instead (TabState.glass), so two agents of one colour keep their own. */
export function speakerGlass(voice: string | undefined): Glass {
  if (!isHex(voice) || voice.toLowerCase() === ORB.conn.hue.toLowerCase()) return REST;
  const known = Object.values(ORB).find((o) => o.hue.toLowerCase() === voice.toLowerCase());
  const { hi, hue, lo, alt } = known ?? lookOf("letter:?", voice).paint;
  return deeper({ hi, hue, lo, alt });
}
export function tabPose(s: TabState): TabPose {
  const own = s.glass && { hi: s.glass.hi, hue: s.glass.hue, lo: s.glass.lo, alt: s.glass.alt };
  const body = s.doing === "hearing" ? HEARING : s.doing === "speaking" ? (own ? deeper(own) : speakerGlass(s.voice)) : REST;
  const [r, g, b] = rgb(s.doing === "hearing" ? ORB.human.hue : body === REST ? BLUE : body.hue);
  const glass = Object.fromEntries(PARTS.flatMap((k) => rgb(body[k]).map((v, i) => [`${k}${i}`, v]))) as Record<Channel, number>;
  return { ring: s.doing === "rest" || s.doing === "away" ? 0 : 1, arc: s.doing === "thinking" ? 1 : 0, grey: s.doing === "away" ? 1 : 0, dot: s.needs ? 1 : 0, r, g, b, ...glass };
}

const mixGlass = (a: Glass, b: Glass, k: number): Glass => ({ hi: mix(a.hi, b.hi, k), hue: mix(a.hue, b.hue, k), lo: mix(a.lo, b.lo, k), alt: mix(a.alt, b.alt, k) });
const hexOf = (...v: number[]) => "#" + v.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0")).join("");
/** the glass a pose is on its way through */
const glassOf = (p: TabPose): Glass => Object.fromEntries(PARTS.map((k) => [k, hexOf(p[`${k}0`], p[`${k}1`], p[`${k}2`])])) as Glass;

/** the ball at rest as plain colours, for the still icons (scripts/make-icons.mjs) */
export const tabGlass = () => ({ stops: stopsOf(REST), alt: REST.alt });
/** The tab icon in a square of `S` pixels. `beat`: 0 to 1, how loud; `turn`: where the thinking light is, in radians. */
export function drawTab(g: G, S: number, p: TabPose, beat = 0, turn = -0.9) {
  const c = S / 2, k = Math.max(0, Math.min(1, p.ring)), hex = hexOf(p.r, p.g, p.b);
  const body = mixGlass(glassOf(p), GREY_GLASS, Math.max(0, Math.min(1, p.grey)));
  g.clearRect(0, 0, S, S);
  const R = S * (0.46 - 0.19 * k);
  glassBody(g, c, R, stopsOf(body));
  backLight(g, c, R, body.alt, 0.75);
  if (k > 0.02) {
    const w = S * (0.1 + beat * 0.035) * k, r = S * (0.5 - 0.005) - w / 2;
    g.lineCap = "round";
    const ring = (a: number, from: number, to: number) => { g.beginPath(); g.arc(c, c, r, from, to); g.strokeStyle = A(hex, a); g.lineWidth = w; g.stroke(); };
    ring(k * (1 - p.arc * 0.7), 0, TAU);
    if (p.arc > 0.02) ring(k * p.arc, turn, turn + TAU * 0.3);
  }
  if (p.dot > 0.02) { // cut out of whatever is under it, so it reads on any tab bar
    const r = S * 0.225 * p.dot, x = S - S * 0.23, y = S * 0.23;
    g.save(); g.globalCompositeOperation = "destination-out"; g.beginPath(); g.arc(x, y, r + S * 0.065, 0, TAU); g.fillStyle = "#000"; g.fill(); g.restore();
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.fillStyle = AMBER; g.fill();
  }
}
