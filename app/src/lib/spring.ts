// The room's springs (B101, 11 Dec: much more refined motion). One small set, shared by everything that moves. Pure (no
// DOM), so it is tested without a browser.
//
// Every move is a gap that a spring closes: the thing is already where it belongs, and what is drawn is the gap to where
// it was. Moved again on its way, the new gap is added to what is left of the old one and the speed is kept, so a change
// may come at any moment and nothing jumps (the same rule as the orbs, components/living-orb.tsx).

/** how fast (per second) and how damped: 1 never overshoots */
export type Feel = readonly [w: number, z: number];
export const FEEL = {
  /** panes, bars and whatever rides with them: they lead */
  pane: [17, 1],
  /** an orb on its way to a new place, and its name: it follows, and lands softly */
  orb: [15.5, 0.96],
  /** words: the captions */
  word: [21, 1],
} as const satisfies Record<string, Feel>;
/** the orbs leave one after another, never as a block */
export const STAGGER_S = 0.014;

/** The same two speeds for the things CSS moves (menus, toasts, labels): styles.css holds them as --move-quick and
 *  --move-calm, with the pane spring's own curve as --move-ease. test/motion.test.mjs keeps the two in step. */
export const CSS_MS = { quick: 180, calm: 340 };

export type Gap = { x: number; v: number };

/** One spring, `dt` seconds later. Exact, so the frame rate never changes the path. */
export function advance(g: Gap, [w, z]: Feel, dt: number): Gap {
  const { x, v } = g;
  if (z >= 1) {
    const c = v + w * x, e = Math.exp(-w * dt);
    return { x: (x + c * dt) * e, v: (v - w * c * dt) * e };
  }
  const d = w * Math.sqrt(1 - z * z), e = Math.exp(-z * w * dt), c = Math.cos(d * dt), s = Math.sin(d * dt), b = (v + z * w * x) / d;
  return { x: e * (x * c + b * s), v: e * (v * c - ((z * w * v + w * w * x) / d) * s) };
}

/** Close enough to stop: under a tenth of a pixel, and slow. */
export const still = (g: Gap, eps = 0.1) => Math.abs(g.x) < eps && Math.abs(g.v) < eps * 12;

/** The pane spring as a CSS linear() curve over `calm`, for styles.css. */
export function curve(feel: Feel = FEEL.pane, ms = CSS_MS.calm, n = 14): number[] {
  const end = 1 - advance({ x: 1, v: 0 }, feel, ms / 1000).x;
  return Array.from({ length: n + 1 }, (_, i) => Math.round(((1 - advance({ x: 1, v: 0 }, feel, (ms / 1000) * (i / n)).x) / end) * 1000) / 1000);
}

/* ------------------------------------------------------------------ where a pane comes from */

export type Span = { l: number; r: number };
/** A pane that opens takes its room from its neighbours: it starts as a line at the edge it will share with the pane on
 *  its right (or the end of the row), and grows from there. One that closes goes back to that line.
 *  `others`: the panes that were (or are) on screen, left to right, with their place in the row. */
export function seam(order: number, others: { order: number; span: Span }[], end: number): number {
  const right = others.filter((o) => o.order > order).sort((a, b) => a.order - b.order)[0];
  return right ? right.span.l : end;
}
