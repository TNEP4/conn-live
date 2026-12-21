// B136: what a Marver canvas says by postMessage, turned into what the room is told (`canvas.report`). Pure: no window,
// no store, so it is tested in node (test/marver-0471.test.mjs). lib/canvas-drive.ts owns the iframe and the greeting.
//
// Marver 0.47.1 (its docs/agent-drive.md, "The messages"): `ready.events` lists what a canvas sends besides `ready`,
// `refused`, `answer` and `hand`: `reloading`, `visibility`, `held`, `ui`. Test `ready.events?.includes(...)`, never the
// version. A 0.47.0 canvas has no `events` and sends none of them.
// Marver 0.48 adds two flags to `ready` (B193): `settle` (it reads `settle: true` on a move and answers once the slide is
// still, with `settled`) and `sleeps` (hidden with display:none it says `visibility` false, stops its timers and boots no
// frames until shown). Its state gains `view` (what plays: size, scroll, height). An older canvas has neither flag.
export type CanvasMsg = { marver?: string; v?: number; id?: string; [k: string]: unknown };

/** What the room keeps of a canvas state: what it reads (board, slide, ui, held, device...), never the lists */
export const BRIEF_KEYS = ["page", "place", "input", "board", "mode", "frame", "title", "slide", "ui", "over", "held", "hand", "zoom", "spotlight", "device", "view"] as const;
export function brief(st: unknown): Record<string, unknown> | undefined {
  if (!st || typeof st !== "object") return undefined;
  const s = st as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of BRIEF_KEYS) if (k in s) out[k] = s[k];
  return out;
}

/** B193: what a 0.48 `ready` says it does beyond events: reads `settle`, sleeps when hidden. false on an older canvas */
export const featuresOf = (m: CanvasMsg): { settle: boolean; sleeps: boolean } => ({ settle: m.settle === true, sleeps: m.sleeps === true });

/** ready.events, as strings (empty for a canvas older than 0.47.1) */
export const eventsOf = (m: CanvasMsg): string[] => (Array.isArray(m.events) ? m.events.filter((x): x is string => typeof x === "string") : []);

/** A message the canvas sent by itself, or an answer -> the report for the room (without tab and client), else null.
 *  `ready` and `refused` change the greeting and are the caller's. */
export function reportOf(m: CanvasMsg): Record<string, unknown> | null {
  switch (m.marver) {
    case "hand": // the person: press, key, wheel, go, and from 0.47.1 esc (they want out)
      return { hand: String(m.kind || "press").slice(0, 20), state: brief(m.state) };
    case "answer": {
      if (typeof m.id !== "string") return null;
      const { marver: _m, v: _v, ...answer } = m;
      return { answer: { ...answer, state: brief(answer.state) } };
    }
    case "reloading": // about to load again: its pending answers never come
      return { event: "reloading" };
    case "visibility":
      return { event: "visibility", visible: m.visible === true, state: brief(m.state) };
    case "held":
      return { event: "held", held: m.held === "words" || m.held === "capture" ? m.held : "none", state: brief(m.state) };
    case "ui": // the person brought back what an agent hid, or picked a device
      return { event: "ui", by: "person", state: brief(m.state) };
    default:
      return null;
  }
}

/** B134: what the room knows of a canvas it might let go of (off the stage a minute, lib/keep.ts) */
export type Keepable = { status?: string; events?: string[]; held?: string | null } | null | undefined;
/** The held state a message carries, when it carries one: "words" | "capture" | null (free); undefined: it does not say */
export function heldOf(m: CanvasMsg): string | null | undefined {
  if (m.marver === "held") return m.held === "words" || m.held === "capture" ? m.held : null;
  const st = m.state as Record<string, unknown> | undefined;
  if (st && typeof st === "object" && "held" in st) return st.held === "words" || st.held === "capture" ? st.held : null;
  return undefined;
}
/** B134: may the stage let go of this canvas's frame? Only when it is sure nothing is lost: a ready canvas that says when
 *  something is held (0.47.1 `held` events) and holds nothing now. Never an older canvas (it cannot say), an app that is
 *  no canvas, or one still loading. A canvas that announces `ready.sleeps` (Marver 0.48) is no exception: sleeping only
 *  stops its own timers, and nothing frees its memory while its frame stays loaded (the Marver team, 15 Dec). */
export function mayUnload(c: Keepable): boolean {
  if (!c || c.status !== "ready") return false;
  if (!c.events?.includes("held")) return false;
  return c.held === null;
}
