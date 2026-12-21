// B231 (Test 5, 13:55:30 and 13:56:12): the logos on the orbs were sized by their box, so a wide bird (Alpha) or a mark
// drawn small inside a padded viewBox (Codex's ">_") looked far smaller than Claude's. Each logo is now scaled to the
// same visual weight as Claude's mark, the reference: its ink is measured once (how much of the square it covers, and
// the box of what it covers) and the scale that matches Claude's weight is applied, centred on the ink's own box.
// Pure, no DOM: the unit tests run it on measured numbers (test/s17-ui.test.mjs).

/** What a mark's ink covers, drawn "contain" at FIT of a square: `area` the inked share of the square (alpha-weighted),
 *  `bw`/`bh` the ink box's width and height and `bx`/`by` its centre, all as fractions of the square's side. */
export type Ink = { area: number; bw: number; bh: number; bx: number; by: number };

/** the share of the square a mark's longer side takes before it is weighed (the orbs' old size, 0.8) */
export const FIT = 0.8;
/** Claude's mark at FIT, measured (claude.svg on a 320 px square, 17 Dec): the reference every logo matches */
export const CLAUDE_INK: Ink = { area: 0.2541, bw: 0.8, bh: 0.8, bx: 0.5, by: 0.5 };
/** the ink box may take at most this share of the square once scaled (it must stay inside the orb's mark) */
export const MAX_SIDE = 0.98;

/** Measure the ink of an RGBA buffer (a canvas's getImageData) of a `size` square. */
export function inkOf(rgba: ArrayLike<number>, size: number): Ink {
  let a = 0, x0 = size, y0 = size, x1 = -1, y1 = -1;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const v = rgba[(y * size + x) * 4 + 3] / 255;
      if (v <= 0.02) continue;
      a += v;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  if (x1 < 0) return { area: 0, bw: 0, bh: 0, bx: 0.5, by: 0.5 };
  return { area: a / (size * size), bw: (x1 - x0 + 1) / size, bh: (y1 - y0 + 1) / size, bx: (x0 + x1 + 1) / 2 / size, by: (y0 + y1 + 1) / 2 / size };
}

/** How big a mark reads: halfway between its box (the geometric mean of its sides) and its ink (the side of a square
 *  of the same area), on a log scale. The box alone makes a thin wide mark look big; the ink alone blows up a line drawing. */
export const visualSize = (k: Ink) => Math.sqrt(Math.sqrt(k.bw * k.bh) * Math.sqrt(k.area));

/** The scale that gives a mark Claude's visual weight, softened (0.8 of the way, on a log scale: a mark keeps a little
 *  of its own character) and kept inside the square (MAX_SIDE). 1 for an empty mark. */
export function weightScale(k: Ink, ref: Ink = CLAUDE_INK): number {
  if (!(k.area > 0) || !(k.bw > 0) || !(k.bh > 0)) return 1;
  const s = Math.pow(visualSize(ref) / visualSize(k), 0.8);
  return Math.min(s, MAX_SIDE / Math.max(k.bw, k.bh));
}

/** B265 (Test 6, 15:35: the Codex logo was now a little too big): a line drawing's thin ink makes the weight formula
 *  overshoot. Codex's >_ came out at x1.95 and read heavier than Claude's mark beside it (two strokes at 5.2 of 64 carry
 *  more weight per inked pixel than a filled mark): it is held at x1.6, which matches Claude's mark by eye. */
export const MARK_MAX: Record<string, number> = { "logo:codex": 1.6 };

/** Where a mark goes, as fractions of its square: the scale (at most `max`), and the shift that puts its ink box in the middle */
export function markFit(k: Ink, ref: Ink = CLAUDE_INK, max = Infinity): { scale: number; dx: number; dy: number } {
  const scale = Math.min(weightScale(k, ref), max);
  return { scale, dx: (0.5 - k.bx) * scale, dy: (0.5 - k.by) * scale };
}
