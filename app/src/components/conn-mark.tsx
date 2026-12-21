// Conn's mark on the page (B103): the orb in its colour beside the name, and the living icon of the browser tab. The drawing is
// lib/conn-mark.ts.
import { useEffect, useRef } from "react";
import { drawMark, drawTab, tabKey, tabPose, tabStateOf, type MarkStyle, type TabPose, type TabState } from "@/lib/conn-mark";
import { signal } from "@/lib/audio";
import { onFrame, reduced } from "@/lib/motion";
import { LOGO_FPS, pacer } from "@/lib/pace";
import { FEEL, advance, type Gap } from "@/lib/spring";
import { memberOf, useIds, useRoster } from "@/lib/roster";
import { hueOf, lookOf, markOf } from "@/lib/orb-look";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { useCrew } from "./crew";
import { hexOf } from "./presence";

/** The logo: Conn's glass orb in its own colour, with one line, breathing very slowly. */
export function ConnMark({ size = 24, style, light, className }: { size?: number; style?: MarkStyle; light?: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dark = useStore((s) => s.dark);
  const pale = light ?? !dark;
  useEffect(() => {
    const cv = ref.current!, g = cv.getContext("2d")!, dpr = Math.min(3, window.devicePixelRatio || 1);
    cv.width = cv.height = Math.round(size * dpr);
    const draw = (t: number) => { g.setTransform(dpr, 0, 0, dpr, 0, 0); drawMark(g, size, t, { style, light: pale }); };
    draw(2);
    if (reduced()) return;
    const pace = pacer();
    return onFrame((t) => { if (pace.due(t, LOGO_FPS)) draw(t + 2); }); // so slow that fifteen pictures a second are plenty, on any screen
  }, [size, style, pale]);
  return <canvas ref={ref} aria-hidden className={cn("shrink-0", className)} style={{ width: size, height: size }} />;
}

/* ------------------------------------------------------------------ the tab */

const PX = 32; // 16 points on a sharp screen
/** one picture every so many ms: while it changes, and while someone speaks or Conn thinks. Never faster, and in a tab
 *  nobody looks at only when the state changes */
const CHANGE_MS = 90, ALIVE_MS = 250, CHANGE_FOR = 520;

/** Draws a state into a canvas and keeps it alive. `put` gets every new picture. */
export function tabPainter(cv: HTMLCanvasElement, put: (cv: HTMLCanvasElement) => void, px = PX) {
  cv.width = cv.height = px;
  const g = cv.getContext("2d")!;
  let state: TabState = { doing: "rest" }, to = tabPose(state), now: TabPose = { ...to }, gaps: Partial<Record<keyof TabPose, Gap>> = {}, changed = -1e9, last = 0, turn = -0.9;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const paint = () => {
    clearTimeout(timer);
    const t = performance.now(), dt = Math.min(0.3, (t - last) / 1000), quiet = document.hidden || reduced();
    last = t;
    for (const k of Object.keys(to) as (keyof TabPose)[]) {
      const gap = quiet ? { x: 0, v: 0 } : advance(gaps[k] ?? { x: 0, v: 0 }, FEEL.orb, dt);
      gaps[k] = gap; now[k] = to[k] + gap.x;
    }
    turn += dt * 3.4;
    drawTab(g, px, now, state.doing === "speaking" && !quiet ? Math.min(1, signal().level * 1.3 + 0.25 * (1 + Math.sin(t / 190))) : 0.35, quiet ? -0.9 : turn);
    put(cv);
    if (quiet) return;
    const next = t - changed < CHANGE_FOR ? CHANGE_MS : state.doing === "speaking" || state.doing === "thinking" ? ALIVE_MS : 0;
    if (next) timer = setTimeout(paint, next);
  };
  const seen = () => { last = performance.now(); paint(); };
  document.addEventListener("visibilitychange", seen);
  return {
    set(s: TabState) {
      if (tabKey(s) === tabKey(state) && changed > 0) return;
      const next = tabPose(s);
      for (const k of Object.keys(next) as (keyof TabPose)[]) gaps[k] = { x: now[k] - next[k], v: gaps[k]?.v ?? 0 };
      state = s; to = next; last = changed = performance.now();
      paint();
    },
    stop() { clearTimeout(timer); document.removeEventListener("visibilitychange", seen); },
  };
}

/** The icon of this browser tab: Conn at rest, hearing you, someone speaking (the whole orb in their glass, its ring too,
 *  gliding back to Conn's blue after), thinking, and an amber dot while an agent waits for you. */
export function TabIcon() {
  const conn = useStore((s) => s.conn), held = useStore((s) => s.held), muted = useStore((s) => s.muted);
  const humanTalking = useStore((s) => s.humanTalking), thinking = useStore((s) => s.thinking);
  const voiceTalking = useStore((s) => s.voiceTalking), directorTalking = useStore((s) => s.directorTalking), speakingId = useStore((s) => s.speakingId);
  const roster = useRoster(), ids = useIds(), dark = useStore((s) => s.dark);
  const { states } = useCrew();
  const who = speakingId ?? (directorTalking ? ids.director : voiceTalking ? ids.host : null);
  const m = who ? memberOf(roster, who) : null;
  // the tab orb takes the glass the big orb has (B121): from its mark and its colour as hex (a roster colour may be a CSS
  // variable), never guessed back from the colour; Conn keeps its own
  const mark = m && markOf(m, who === ids.host), hex = m ? hexOf(m.color, dark) : "";
  const voice = m && mark && (hueOf(mark, hex) ?? hex);
  const glass = m && mark && mark !== "conn" ? lookOf(mark, hex).paint : null;
  const waiting = [...states.values()].some((e) => e.state === "waiting");
  const state = tabStateOf({ conn, held, muted, humanTalking, thinking, voice, glass, waiting });
  const painter = useRef<ReturnType<typeof tabPainter> | null>(null);
  useEffect(() => {
    // B134: in a frame (the room drawn on a design canvas) no browser shows this icon: no picture is made at all
    if (window.top !== window) return;
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? document.head.appendChild(Object.assign(document.createElement("link"), { rel: "icon" }));
    link.type = "image/png";
    let last = "";
    // B134: the browser decodes and repaints the tab strip for every new icon: only a picture that changed is handed over
    const mine = (painter.current = tabPainter(document.createElement("canvas"), (cv) => { const url = cv.toDataURL("image/png"); if (url !== last) link.href = last = url; }));
    return () => mine.stop();
  }, []);
  const key = tabKey(state);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => painter.current?.set(state), [key]);
  return null;
}
