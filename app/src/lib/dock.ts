// B123: where the stage's floating pill (components/stage-dock.tsx) sits. Pure, no React: unit-tested directly.

/** the pill's gap to the pane's foot, at rest */
export const DOCK_GAP = 12;
/** The stage bar (components/stage-bar.tsx: the tour, a proposal, the page's address) sits 12 px up, on the pills' own
 *  line, one line of 38 px with a proposal's chip (46 px under a finger, more when a narrow stage wraps it). Every pane's
 *  pill rides above it while it shows anything (lib/stage-bar.ts pillsLifted), by its measured height, so neither covers
 *  the other and both stay clickable. */
export const STAGE_BAR = { bottom: 12, height: 38 };
/** B340 (S24 test, 21 Dec 15:46: "this floating panel should be lower. Its position is kind of awkward"): while a
 *  walkthrough runs, the stage keeps a band of its own at its bottom edge and the bar docks in it, `gap` px from the
 *  edge, so it never covers the page and never stacks on a pane's pill (the pill stays at the pane's foot, above the
 *  band). The band is the bar's measured height and a gap above and below it. */
export const TOUR_DOCK = { gap: 6 };
export const tourBand = (height = STAGE_BAR.height) => height + 2 * TOUR_DOCK.gap;
export const dockFloor = (lifted: boolean, base = DOCK_GAP, height = STAGE_BAR.height) => (lifted ? Math.max(base, STAGE_BAR.bottom + height + 10) : base);
/** a bare board's name pill (artifacts.tsx BarePill) owns the middle of the foot: the stage bar sits above it */
export const BARE_PILL_TOP = 16 + 34 + 8;

/** "v3 by Codex, 2 min ago" (a tab's tooltip, the version chip's label) */
export function versionText(a: { version?: number; writing?: boolean; at?: string }, writer: string | null, ago: (iso: string) => string): string {
  if (a.writing) return `${writer ?? "An agent"} is writing it`;
  const head = a.version ? `v${a.version}` : "new";
  const by = writer ? ` by ${writer}` : "";
  const when = a.at ? ago(a.at) : "";
  return `${head}${by}${when ? `, ${when}` : ""}`;
}

/* ------------------------------------------------------------------ which corner (an embedded app's own corner) */

// An app or web page drawn in the stage can have its own controls at its bottom right (a Marver canvas's Undo toast):
// the human can push the pill to the bottom left for that artifact. Kept on this Mac, per artifact.
type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void };
const KEY = "conn-live:dock-left";
const listeners = new Set<() => void>();
let left: Set<string> | null = null;
const storage = (): Store | null => (typeof localStorage === "undefined" ? null : localStorage);
function load(s: Store | null) {
  if (left) return left;
  try {
    const v = JSON.parse(s?.getItem(KEY) ?? "[]");
    left = new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(-200) : []);
  } catch {
    left = new Set();
  }
  return left;
}
export const dockSide = (id: string, s: Store | null = storage()): "left" | "right" => (load(s).has(id) ? "left" : "right");
export function flipDock(id: string, s: Store | null = storage()) {
  const set = new Set(load(s));
  if (set.has(id)) set.delete(id);
  else set.add(id);
  left = set;
  try {
    s?.setItem(KEY, JSON.stringify([...set]));
  } catch {
    /* kept for this page only */
  }
  for (const f of listeners) f();
}
export const onDockSide = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
/** tests: forget what was loaded */
export const resetDockSides = () => void (left = null);
