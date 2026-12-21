// Which local apps the stage keeps loaded behind the one on show (B134). Pure (no DOM), so it is tested without a browser.
//
// A local app (a Marver canvas, another dev server) is a whole web app in a frame: reloading it takes seconds and loses
// where it was, so the stage keeps it loaded, out of sight, when another tab comes forward. But a hidden frame keeps
// running: on 15 Dec a Marver canvas cost the room's tab half a core and a GPU core, shown or not, and nothing frees its
// memory while its frame stays loaded (a canvas that sleeps when hidden, Marver 0.48, only stops its own timers). So a
// hidden app may be let go, and only when nothing can be lost:
//   - it has been off the stage for a whole minute, counted from the moment it left (APP_LINGER_MS);
//   - `mayGo` says so: the canvas holds no unsent words or capture and says when it does (0.47.1 `held`; an older canvas,
//     or an app that is no canvas, is kept), and no walkthrough is on (lib/canvas-messages.ts
//     mayUnload, components/artifacts.tsx).
// One that may not go yet is asked again every RECHECK_MS. It loads again when it is shown again.

/** how long an app stays loaded once it is off the stage */
export const APP_LINGER_MS = 60_000;
/** an app kept past its minute (something held, a tour on) is asked again this often */
export const RECHECK_MS = 10_000;

/** What the stage remembers: the apps it loaded (shown at least once and not let go since), and when each left the stage. */
export type KeepState = { loaded: Set<string>; left: Map<string, number> };
export const keepState = (): KeepState => ({ loaded: new Set(), left: new Map() });

/** Call at every render with the apps on show now. Returns the hidden apps to keep loaded, and when to look again (null:
 *  nothing waits). An app it lets go of is forgotten: shown again, it is loaded again. */
export function keptApps(
  s: KeepState,
  shown: (string | null | undefined)[],
  apps: string[],
  now: number,
  { ms = APP_LINGER_MS, mayGo = () => true, recheck = RECHECK_MS }: { ms?: number; mayGo?: (id: string) => boolean; recheck?: number } = {},
): { keep: Set<string>; next: number | null } {
  const on = new Set(shown.filter((x): x is string => !!x));
  for (const id of on) { s.loaded.add(id); s.left.delete(id); }
  const keep = new Set<string>();
  let next: number | null = null;
  const at = (t: number) => { next = next === null ? t : Math.min(next, t); };
  for (const id of apps) {
    if (on.has(id) || !s.loaded.has(id)) continue;
    if (!s.left.has(id)) s.left.set(id, now); // it left the stage now: its minute starts here
    const until = s.left.get(id)! + ms;
    if (until > now) { keep.add(id); at(until); }
    else if (!mayGo(id)) { keep.add(id); at(now + recheck); }
    else { s.loaded.delete(id); s.left.delete(id); }
  }
  for (const id of [...s.loaded]) if (!apps.includes(id)) { s.loaded.delete(id); s.left.delete(id); } // archived: forgotten
  return { keep, next };
}
