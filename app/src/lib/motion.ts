// What moves in the room, and how (B101). lib/spring.ts has the springs; this file applies them to the page.
//
//   Layout first. React puts everything at its final place at once; a move only draws the way there (a transform, or a
//   pane's edges). So a click, a scroll or a voice never waits for an animation, and a document is laid out once.
//   One pass. After a change, touch() asks for one pass before the next paint: read every place, then write every gap.
//   One body. A glide with a `body` (an orb, a caption line) is the same thing wherever it is drawn: when a new place
//   mounts (the pill, the orbit), the body goes there from where it is, at the speed it has.
// Reduced motion, a hidden tab, a window being resized and a dragged gutter all get the end state at once.
import { CSS_MS, FEEL, STAGGER_S, advance, seam, still, type Feel, type Gap } from "./spring.ts";

const still0 = (): Gap => ({ x: 0, v: 0 });
const mq = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
export const reduced = () => !!mq?.matches;

/* ------------------------------------------------------------------ one clock: first what moves, then the orbs draw */

type Draw = (t: number) => void;
const draws = new Set<Draw>();
const moving = new Set<Glide | Edges>();
let raf = 0, last = 0;
const t0 = typeof performance !== "undefined" ? performance.now() : 0;
/** a long frame (a document mounting) holds the motion, it never skips it */
const MAX_DT = 1 / 45;
/** whatever the change itself cost, a move starts with its first small step */
const FIRST_DT = 1 / 60;
function tick(now: number) {
  const dt = last ? Math.max(0, Math.min(MAX_DT, (now - last) / 1000)) : FIRST_DT;
  last = now;
  for (const m of moving) if (!m.step(dt)) moving.delete(m);
  for (const d of draws) d((now - t0) / 1000);
  raf = draws.size || moving.size ? requestAnimationFrame(tick) : 0;
  if (!raf) last = 0;
}
const wake = () => { if (!raf) raf = requestAnimationFrame(tick); };
/** Called every frame while mounted (the orbs). */
export function onFrame(d: Draw) { draws.add(d); wake(); return () => void draws.delete(d); }
export const isMoving = () => moving.size > 0;

/* ------------------------------------------------------------------ places: where the layout puts things, transforms aside */

type Box = { l: number; t: number; w: number; h: number };
function boxOf(el: HTMLElement): Box | null {
  if (!el.isConnected || (!el.offsetWidth && !el.offsetHeight)) return null;
  let l = 0, t = 0;
  for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) {
    if (e !== el && e.hasAttribute("data-pane-frame")) { l += e.clientLeft; t += e.clientTop; continue; } // its edges are on their way
    l += e.offsetLeft + (e === el ? 0 : e.clientLeft);
    t += e.offsetTop + (e === el ? 0 : e.clientTop);
  }
  return { l, t, w: el.offsetWidth, h: el.offsetHeight };
}

/* ------------------------------------------------------------------ a glide: one thing that goes to its new place */

export type GlideOptions = {
  /** the same thing in another place: "orb:alpha", "caption:t12" */
  body?: string;
  feel?: keyof typeof FEEL;
  /** which point keeps its place while the thing changes size */
  track?: "middle" | "top" | "bottom";
  /** rows in a box that shows the newest ones: it only rolls up inside the box, the box itself may be on its way */
  roll?: boolean;
  /** one half of a pane: its text only follows its place in the pane (the pane takes care of the rest). Two halves that
   *  swap do not cross each other, they fade in where they are. "whole": it has the pane to itself */
  within?: "left" | "right" | "whole";
  /** what "its size" means, when it also grows or shrinks on the way (an orb: its width; a caption: its letters) */
  size?: (el: HTMLElement) => number;
  /** how many rows it has: it only grows or shrinks on the way into as many (a line that wraps cannot shrink into one that does not) */
  rows?: (el: HTMLElement) => number;
  /** who leaves first */
  order?: number;
  /** how it comes in when it was nowhere before: a line rises, an orb grows */
  arrive?: "rise" | "grow";
};
type Spot = { x: number; y: number; size: number; rows?: number };
/** where each body is now. One whose place is gone is kept for a moment, for the place that comes next, then forgotten:
 *  every caption line is a body, and an entry holds its element with all its words */
const bodies = new Map<string, Glide>();
export const FRESH_MS = 400;
function forget(key: string | undefined, g: Glide) {
  if (key && bodies.get(key) === g) setTimeout(() => { if (bodies.get(key) === g) bodies.delete(key); }, FRESH_MS);
}

class Glide {
  x = still0(); y = still0(); k = still0();
  at: Spot | null = null;
  next: Spot | null = null;
  on = true; fresh = true; left = 0; wait = 0; half: GlideOptions["within"]; alone = [false, false];
  el: HTMLElement; o: GlideOptions;
  constructor(el: HTMLElement, o: GlideOptions) { this.el = el; this.o = o; }
  read() {
    if (this.o.roll) { const p = this.el.parentElement!; this.next = { x: 0, y: -Math.max(this.el.offsetHeight, p.offsetHeight), size: 1 }; return; }
    const b = boxOf(this.el), track = this.o.track;
    if (this.o.within) { const p = this.el.closest<HTMLElement>("[data-pane-slot]"), h = p && boxOf(p), text = this.el.querySelector<HTMLElement>("[data-page] > *"), t = text && boxOf(text); this.next = b && h && { x: (t ? t.l : b.l + b.w / 2) - h.l, y: b.t - h.t, size: 1 }; this.alone = [this.alone[1], !!p?.querySelector("[data-mid]")]; return; }
    this.next = b && { x: b.l + b.w / 2, y: track === "top" ? b.t : track === "bottom" ? b.t + b.h : b.t + b.h / 2, size: this.o.size?.(this.el) || 1, rows: this.o.rows?.(this.el) };
  }
  write(snap: boolean) {
    const to = this.next;
    if (!to) { this.at = null; return; }
    let from: { at: Spot; x: Gap; y: Gap; k: Gap } | null = this.at && { at: this.at, x: this.x, y: this.y, k: this.k };
    if (this.alone[0] && this.alone[1]) from = null; // one page in the pane: the pane moves it (Edges)
    if (this.o.within !== this.half) {
      const swap = !!this.half && this.half !== "whole" && this.o.within !== "whole";
      this.half = this.o.within;
      if (swap && from && !snap) this.el.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: CSS_MS.quick * 1.4, easing: "ease-out" });
      if (swap) from = null;
    }
    const key = this.o.body, was = key ? bodies.get(key) : undefined;
    if (key && was !== this) {
      if (was?.at && (!was.left || performance.now() - was.left < FRESH_MS)) from = { at: was.at, x: was.x, y: was.y, k: was.k };
      bodies.set(key, this);
      this.el.style.visibility = "";
      was?.give();
    }
    this.at = to;
    if (!from) {
      if (snap || !this.o.arrive) return;
      const line = this.o.arrive === "rise"; // a line waits for the one before it to step aside
      if (line) this.y.x = 18; else this.k.x = Math.log(0.6);
      this.el.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: CSS_MS.quick, delay: line ? 60 : 0, fill: "backwards", easing: "ease-out" });
      return this.go();
    }
    const dx = from.at.x - to.x, dy = from.at.y - to.y, dk = from.at.rows === to.rows ? Math.log(from.at.size / to.size) : 0;
    if (from.x !== this.x) { this.x = { ...from.x }; this.y = { ...from.y }; this.k = { ...from.k }; }
    if (snap) { this.x = still0(); this.y = still0(); this.k = still0(); return this.paint(); }
    if (Math.abs(dx) < 0.6 && Math.abs(dy) < 0.6 && Math.abs(dk) < 0.004) { if (!this.rests()) this.go(); return; }
    if (this.rests()) this.wait = (this.o.order ?? 0) * STAGGER_S;
    this.x.x += dx; this.y.x += dy; this.k.x += dk;
    this.go();
  }
  /** the body went to another place: this one is empty */
  give() { this.at = null; this.x = still0(); this.y = still0(); this.k = still0(); moving.delete(this); this.paint(); if (!this.left) this.el.style.visibility = "hidden"; }
  rests() { return still(this.x) && still(this.y) && still(this.k, 0.002); }
  go() { if (!moving.has(this)) this.fresh = true; this.paint(); moving.add(this); wake(); }
  step(dt: number) {
    if (this.wait > 0) { this.wait -= dt; return true; }
    if (this.fresh) { dt = Math.min(dt, FIRST_DT); this.fresh = false; }
    const f: Feel = FEEL[this.o.feel ?? "orb"];
    this.x = advance(this.x, f, dt); this.y = advance(this.y, f, dt); this.k = advance(this.k, f, dt);
    const go = !this.rests();
    if (!go) { this.x = still0(); this.y = still0(); this.k = still0(); }
    this.paint();
    return go;
  }
  paint() {
    const s = this.el.style;
    s.translate = this.x.x || this.y.x ? `${this.x.x.toFixed(2)}px ${this.y.x.toFixed(2)}px` : "";
    s.scale = this.k.x ? Math.exp(this.k.x).toFixed(4) : "";
  }
}
const glides = new Set<Glide>();

/** How much larger than its place a body is drawn right now: an orb on its way draws itself at that size, so it is
 *  never a blown-up small picture (components/living-orb.tsx). */
export const zoomOf = (body: string | undefined) => (body ? Math.exp(bodies.get(body)?.k.x ?? 0) : 1);
/** Is this the place where the body is now? (the other one, on its way out, draws nothing) */
export const isHome = (body: string | undefined, node: Node) => { const g = body ? bodies.get(body) : undefined; return !g || g.el.contains(node); };
/** How far a body still is from its place (the thread to the stage follows the orb). */
export const gapOf = (body: string) => { const g = bodies.get(body); return g ? { x: g.x.x, y: g.y.x } : { x: 0, y: 0 }; };

export function addGlide(el: HTMLElement, o: GlideOptions) {
  const g = new Glide(el, o);
  glides.add(g);
  touch();
  return {
    set: (next: GlideOptions, on: boolean) => { g.o = next; g.on = on; touch(); },
    remove: () => { g.left = performance.now(); glides.delete(g); moving.delete(g); forget(g.o.body, g); },
  };
}

/* ------------------------------------------------------------------ edges: a surface that grows and shrinks (a pane, a pill) */

const SIDES = ["l", "r", "t", "b"] as const;
type Rect = Record<(typeof SIDES)[number], number>;
/** the four edges; then, inside a pane, where the page is (across, down, its letters as a logarithm) and how far the
 *  buttons on the right are from their edge */
const PARTS = [...SIDES, "px", "py", "pk", "end"] as const;
type Part = (typeof PARTS)[number];
const none = () => Object.fromEntries(PARTS.map((k) => [k, 0])) as Record<Part, number>;
const rectOf = (b: Box): Rect => ({ l: b.l, r: b.l + b.w, t: b.t, b: b.t + b.h });
export type EdgesOptions = {
  /** a pane: its place in the row, left to right. It opens from the seam with its neighbour, and closes into it */
  order?: number;
  onGone?: () => void;
};
/** the page: the line the reader's eye is on (`mark`: the first one on screen; the page's top when it is not scrolled), from
 *  the pane's corner; `ox`, `oy`: where that is in the page */
type Page = { el: HTMLElement; mark: HTMLElement | null; x: number; y: number; ox: number; oy: number; size: number };
const LINES = "p, li, tr, h1, h2, h3, h4, pre, blockquote";
const scrollerOf = (page: HTMLElement) => { for (let e = page.parentElement; e; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e; return null; };
function firstLine(page: HTMLElement, sc: HTMLElement): HTMLElement | null {
  if (sc.scrollTop < 8) return null;
  const r = sc.getBoundingClientRect(), x = (page.firstElementChild ?? page).getBoundingClientRect().left + 40;
  for (let y = r.top + 12; y < Math.min(r.bottom, r.top + 420); y += 14)
    for (const e of document.elementsFromPoint(Math.max(r.left + 2, Math.min(r.right - 2, x)), y)) { const line = page.contains(e) && e.closest<HTMLElement>(LINES); if (line && page.contains(line)) return line; }
  return null;
}

/** `el` lies over its parent (absolute, inset 0); its first child, for a pane, is the content. The content has its final
 *  size from the first frame and rides with the left edge. Inside it, when a pane is resized, the page ([data-page], else
 *  all of [data-mid]) goes from where it was, at the size it had, and [data-end] keeps to the right edge: the reader
 *  never sees the text jump. */
class Edges {
  gap = none(); vel = none();
  /** where the edges are going, as a distance from the layout (only a closing pane goes anywhere else) */
  goal = { l: 0, r: 0 };
  at: Rect | null = null; next: Rect | null = null;
  /** the page may settle by itself (a document arrives, its contents list appears): know where it is now */
  eye = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => touch()); watched: HTMLElement | null = null;
  /** the top of the page's scroller, from the pane's corner (a tab bar may come above it) */
  headT = 0;
  page: Page | null = null; nextPage: Page | null = null; ends: HTMLElement[] = [];
  on = true; fresh = true; rowEnd = 0; border = 0;
  /** the place a closing pane keeps, in its row */
  local = { left: 0, top: 0, width: 0, height: 0 };
  el: HTMLElement; o: EdgesOptions;
  constructor(el: HTMLElement, o: EdgesOptions) { this.el = el; this.o = o; }
  get pane() { return this.o.order !== undefined; }
  get host() { return this.el.parentElement as HTMLElement; }
  read() {
    const b = boxOf(this.host);
    this.next = b && rectOf(b);
    if (!this.pane || !b) return;
    this.border = this.el.offsetWidth - this.el.clientWidth;
    this.local = { left: this.host.offsetLeft, top: this.host.offsetTop, width: b.w, height: b.h };
    const row = this.host.parentElement as HTMLElement, rb = boxOf(row);
    this.rowEnd = rb ? rb.l + rb.w - parseFloat(getComputedStyle(row).paddingRight || "0") : 0;
  }
  /** A pane on its way holds its content at the size it goes to: the new one, before its page is looked for. */
  hold() {
    const body = this.el.firstElementChild as HTMLElement | null, b = this.next;
    if (this.pane && b && body?.style.width) { body.style.width = `${wide(b) - this.border}px`; body.style.height = `${b.b - b.t - this.border}px`; }
  }
  /** where the page is now; `mark`: the line to follow (none: its top) */
  where(b: Rect, mark: HTMLElement | null): Page | null {
    const mid = this.el.querySelector<HTMLElement>("[data-mid]"), text = mid?.querySelector<HTMLElement>("[data-page]");
    const el = text ?? mid, p = el && boxOf(el);
    if (!el || !p) return null;
    if (!text) return { el, mark: null, x: p.l + p.w / 2 - b.l, y: p.t - b.t, ox: 0, oy: 0, size: 1 };
    const col = boxOf(text.firstElementChild as HTMLElement) ?? p, at = (mark && boxOf(mark)) ?? col;
    return { el, mark, x: col.l - b.l, y: at.t - (scrollerOf(text)?.scrollTop ?? 0) - b.t, ox: col.l - p.l, oy: at.t - p.t, size: parseFloat(getComputedStyle(text).getPropertyValue("--doc-size")) || 1 };
  }
  /** before a change: which line is the reader on */
  look() {
    if (!this.pane || !this.on || !this.at) return;
    const page = this.el.querySelector<HTMLElement>("[data-mid] [data-page]"), sc = page && scrollerOf(page);
    this.page = this.where(this.at, page && sc ? firstLine(page, sc) : null);
  }
  readPage() {
    this.nextPage = null;
    const b = this.next;
    if (!this.pane || !b) return;
    const was = this.page, mark = was?.mark?.isConnected ? was.mark : null, resized = !!this.at && SIDES.some((s) => Math.abs(this.at![s] - b[s]) > 0.5);
    let now = this.where(b, mark);
    if (now?.el !== this.watched) { if (this.watched) this.eye?.unobserve(this.watched); if (now) this.eye?.observe(now.el); this.watched = now?.el ?? null; }
    if (!now) return;
    // a pane of another width wraps the text anew: the reader stays on the same line
    if (resized && mark && was && was.el === now.el) {
      const sc = scrollerOf(now.el), head = sc && boxOf(sc), old = this.headT;
      if (sc && head) { sc.scrollTop += now.y - (head.t - b.t) - (was.y - old); now = this.where(b, mark)!; }
    }
    if (!resized && this.rests()) now.mark = null;
    this.nextPage = now;
    const sc = now.el.hasAttribute("data-page") ? scrollerOf(now.el) : null, head = sc && boxOf(sc);
    this.headT = head ? head.t - b.t : 0;
  }
  /** the edges as drawn */
  seen(): Rect { const a = this.at!; return { l: a.l + this.goal.l + this.gap.l, r: a.r + this.goal.r + this.gap.r, t: a.t + this.gap.t, b: a.b + this.gap.b }; }
  write(snap: boolean, before: { order: number; span: Rect }[], after: { order: number; span: Rect }[]) {
    if (!this.on) { // closing: into the seam
      if (!this.at) return;
      const to = seam(this.o.order ?? 0, after, this.rowEnd), g = { l: to - this.at.l, r: to - this.at.r };
      this.gap.l += this.goal.l - g.l; this.gap.r += this.goal.r - g.r; this.goal = g;
      if (snap) return this.end();
      return this.go();
    }
    const to = this.next;
    if (!to) { this.at = null; return; }
    const old = this.at, from = old ? this.seen() : this.pane ? { ...to, ...((x) => ({ l: x, r: x }))(seam(this.o.order ?? 0, before, this.rowEnd)) } : to;
    const a = this.page, b = this.nextPage;
    this.at = to; this.goal = { l: 0, r: 0 }; this.page = b;
    if (snap) { this.gap = none(); this.vel = none(); return this.paint(); }
    for (const s of SIDES) this.gap[s] = from[s] - to[s];
    if (old && SIDES.some((s) => Math.abs(old[s] - to[s]) > 0.5)) { // resized, not opened
      this.gap.end += wide(old) - wide(to);
      if (a && b && a.el === b.el) { this.gap.px += a.x - b.x; this.gap.py += a.y - b.y; this.gap.pk += Math.log(a.size / b.size); }
    }
    if (!this.rests()) this.go();
  }
  rests() { return PARTS.every((k) => still({ x: this.gap[k], v: this.vel[k] }, k === "pk" ? 0.001 : 0.25)); }
  go() { if (!moving.has(this)) this.fresh = true; this.ends = [...this.el.querySelectorAll<HTMLElement>("[data-end]")]; this.paint(); moving.add(this); wake(); }
  step(dt: number) {
    if (this.fresh) { dt = Math.min(dt, FIRST_DT); this.fresh = false; }
    for (const k of PARTS) { const g = advance({ x: this.gap[k], v: this.vel[k] }, FEEL.pane, dt); this.gap[k] = g.x; this.vel[k] = g.v; }
    if (!this.rests()) { this.paint(); return true; }
    this.gap = none(); this.vel = none();
    if (!this.on) { this.end(); return false; }
    this.paint();
    this.ends = [];
    return false;
  }
  end() { this.paint(); this.at = null; this.o.onGone?.(); }
  paint() {
    const s = this.el.style, g = this.gap, px = (x: number) => (x ? `${x.toFixed(2)}px` : ""), l = this.goal.l + g.l, r = this.goal.r + g.r;
    s.left = px(l); s.right = px(-r); s.top = px(g.t); s.bottom = px(-g.b);
    if (!this.pane || !this.at) return;
    const rest = !l && !r && !g.t && !g.b, w = wide(this.at), shown = Math.max(0, w + r - l), body = this.el.firstElementChild as HTMLElement | null;
    s.opacity = rest || shown > 56 ? "" : String(Math.round((shown / 56) * 100) / 100);
    if (body) { body.style.width = rest ? "" : px(w - this.border); body.style.height = rest ? "" : px(this.at.b - this.at.t - this.border); }
    const p = this.page?.el.style;
    if (p) { p.translate = g.px || g.py ? `${g.px.toFixed(2)}px ${g.py.toFixed(2)}px` : ""; p.scale = g.pk ? Math.exp(g.pk).toFixed(4) : ""; p.transformOrigin = g.pk ? `${this.page!.ox}px ${this.page!.oy}px` : ""; }
    for (const e of this.ends) e.style.translate = px(g.end);
  }
}
const wide = (r: Rect) => r.r - r.l;
const surfaces = new Set<Edges>();

export function addEdges(el: HTMLElement, o: EdgesOptions) {
  const e = new Edges(el, o);
  surfaces.add(e);
  touch();
  return {
    set: (next: EdgesOptions, on: boolean) => { e.o = next; e.on = on; touch(); },
    remove: () => { e.eye?.disconnect(); surfaces.delete(e); moving.delete(e); },
    get local() { return e.local; },
  };
}
/** Where the left edge of a pane is drawn, as a distance from its place. */
export const paneGap = (order: number) => { for (const e of surfaces) if (e.o.order === order && e.at) return e.goal.l + e.gap.l; return 0; };

/* ------------------------------------------------------------------ the pass */

let queued = false, snapUntil = 0;
/** Something may have moved: look once, after React is done and before the paint. */
export function touch() {
  if (queued) return;
  queued = true;
  queueMicrotask(pass);
}
/** The layout is about to change: remember which line of the page the reader is on (lib/view.ts calls it). */
export function look() { for (const e of surfaces) e.look(); }
/** The window or a gutter is being dragged: follow the hand, no spring. */
export function followHand() { look(); snapUntil = performance.now() + 90; touch(); }
function pass() {
  queued = false;
  const snap = reduced() || document.hidden || performance.now() < snapUntil;
  for (const g of glides) if (g.on) g.read();
  const on = [...surfaces].filter((e) => e.on);
  for (const e of on) e.read();
  for (const e of on) e.hold();
  for (const e of on) e.readPage();
  const panes = [...surfaces].filter((e) => e.pane);
  const before = panes.filter((e) => e.at).map((e) => ({ order: e.o.order!, span: e.seen() }));
  const after = panes.filter((e) => e.on && e.next).map((e) => ({ order: e.o.order!, span: e.next! }));
  for (const e of surfaces) e.write(snap, before, after);
  for (const g of glides) if (g.on) g.write(snap);
}
if (typeof window !== "undefined") addEventListener("resize", () => { snapUntil = performance.now() + 90; touch(); });
