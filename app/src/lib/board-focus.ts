// B258 (17 Dec, Test 6, 16:14): every board write zoomed the whole board out to fit, and nobody could steer the view to
// the section being talked about. A write now keeps the human's view; the room moves it only on purpose, with
// board.focus (or a new board.section): the server pushes { name, bounds, padding } and the open board eases there.
// Pure (no React, no Excalidraw): unit-tested directly.

export type Bounds = { x: number; y: number; width: number; height: number };
export type BoardFocus = { name: string; bounds: Bounds; padding: number; by?: string; n?: number; at: number };

const listeners = new Set<(f: BoardFocus) => void>();
let last: BoardFocus | null = null;
/** how long a focus waits for its board to mount (the same action may bring the board on stage first) */
export const FOCUS_FRESH_MS = 6000;

export function boardFocusFromServer(msg: { name?: string; bounds?: Partial<Bounds>; padding?: number; by?: string; n?: number }, now = Date.now()) {
  const b = msg.bounds || {};
  if (!msg.name || ![b.x, b.y, b.width, b.height].every((v) => typeof v === "number" && Number.isFinite(v))) return;
  last = { name: msg.name, bounds: b as Bounds, padding: Math.max(0, Math.min(800, msg.padding ?? 48)), by: msg.by, n: msg.n, at: now };
  for (const l of listeners) l(last);
}
export function onBoardFocus(fn: (f: BoardFocus) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
/** a focus for this board that arrived before it mounted, if still fresh */
export const pendingFocus = (name: string, now = Date.now()) => (last && last.name === name && now - last.at < FOCUS_FRESH_MS ? last : null);
/** mark a focus as done, so a remount does not replay it */
export const consumeFocus = (f: BoardFocus) => { if (last === f) last = null; };

/** The target Excalidraw's scrollToContent fits: a plain rectangle over the bounds, grown by the padding. */
export function focusTarget(f: Pick<BoardFocus, "bounds" | "padding">) {
  const { x, y, width, height } = f.bounds; const p = f.padding;
  return {
    id: "conn-live-focus", type: "rectangle", x: x - p, y: y - p, width: Math.max(1, width + 2 * p), height: Math.max(1, height + 2 * p), angle: 0,
    strokeColor: "transparent", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 1, strokeStyle: "solid", roughness: 0, opacity: 0,
    groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, index: null,
  };
}

/** Excalidraw 0.18's reconcile rule (shouldDiscardRemoteElement), for the tests: the local copy stays when it is being
 *  edited, has a higher version, or the same version and a lower versionNonce. */
export function keepsLocal(local: { id: string; version: number; versionNonce: number } | undefined, remote: { version: number; versionNonce: number }, editing: string[] = []): boolean {
  if (!local) return false;
  return editing.includes(local.id) || local.version > remote.version || (local.version === remote.version && local.versionNonce < remote.versionNonce);
}
/** reconcile(local, remote): what an open board shows after a write lands (the remote elements, unless keepsLocal;
 *  local elements the write does not name stay as they are) */
export function reconcile<T extends { id: string; version: number; versionNonce: number }>(local: T[], remote: T[], editing: string[] = []): T[] {
  const mine = new Map(local.map((e) => [e.id, e]));
  const out = remote.map((r) => (keepsLocal(mine.get(r.id), r, editing) ? mine.get(r.id)! : r));
  const named = new Set(remote.map((r) => r.id));
  return [...out, ...local.filter((e) => !named.has(e.id))];
}

type Raw = { id?: string; version?: number; isDeleted?: boolean; label?: unknown; [k: string]: unknown };
/** S18 review P1: a board with a hand-written skeleton element (a `label`, or no id) goes through Excalidraw's
 *  convertToExcalidrawElements, which sets isDeleted: false on everything it makes. The room's tombstones must not come
 *  back to life that way: they skip the conversion and rejoin the scene before it is restored and reconciled. */
export function normalizeElements<T>(els: Raw[], convert: (els: Raw[]) => Raw[], restore: (els: Raw[]) => T[]): T[] {
  const gone = els.filter((e) => !!e && e.isDeleted === true && !!e.id && e.version !== undefined);
  let live = els.filter((e) => !gone.includes(e));
  if (live.some((e) => !e?.id || e.version === undefined || e.label)) live = convert(live);
  return restore([...live, ...gone]);
}

/** S18 (the Test 6 board screenshot): the first view of a board fits its content and puts it at the top of the pane,
 *  under the toolbar, rather than centred in a tall pane with half of it empty above. -> Excalidraw's zoom and scroll. */
export function fitTop(b: Bounds, view: { width: number; height: number }, { top = 72, side = 32, factor = 0.92, maxZoom = 1.25, minZoom = 0.1 } = {}) {
  const w = Math.max(1, b.width), h = Math.max(1, b.height);
  const zoom = Math.max(minZoom, Math.min(maxZoom, factor * Math.min((view.width - 2 * side) / w, (view.height - top - side) / h)));
  return { zoom, scrollX: (view.width / zoom - w) / 2 - b.x, scrollY: top / zoom - b.y };
}
/** the box around elements that are not deleted (lines and arrows from their points) */
export function liveBounds(els: { x: number; y: number; width: number; height: number; isDeleted?: boolean; points?: readonly (readonly number[])[] }[]): Bounds | null {
  const boxes = els.filter((e) => !e.isDeleted).map((e) => {
    if (e.points?.length) { const xs = e.points.map((p) => p[0]), ys = e.points.map((p) => p[1]); return { x: e.x + Math.min(...xs), y: e.y + Math.min(...ys), r: e.x + Math.max(...xs), b: e.y + Math.max(...ys) }; }
    return { x: e.x, y: e.y, r: e.x + e.width, b: e.y + e.height };
  });
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((q) => q.x)), y = Math.min(...boxes.map((q) => q.y));
  return { x, y, width: Math.max(...boxes.map((q) => q.r)) - x, height: Math.max(...boxes.map((q) => q.b)) - y };
}
