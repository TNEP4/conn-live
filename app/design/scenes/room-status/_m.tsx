// Room-status proposals (21 Dec): the real app, orbs only, with a proposal drawn over it. Nothing here changes the app:
// a proposal hides what it removes and draws what it adds, so Nic can approve it before it is built.
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Room, says, type RoomProps } from "../../harness/room";
import type { RoomDials } from "@/lib/room-mode";
export { says };
export const W: RoomDials = { floor: "working", recording: false };
export const P: RoomDials = { floor: "presentation", recording: false };
export const PR: RoomDials = { floor: "presentation", recording: true };
export const ALPHA = { speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("alpha", "This is about the parents who have not found us yet.")] };

export function O({ dials = W, state, ...p }: RoomProps & { dials?: RoomDials }) {
  const s = (typeof state === "function" ? undefined : state) || {};
  return <Room orb="full" stage="hidden" panel="hidden" {...p} state={{ roomMode: dials, ...s }} />;
}

/** The deepest element on screen whose own text is exactly `t` (inside `scope`) */
export const byText = (t: string, scope = "main") => {
  const all = [...document.querySelectorAll(`${scope} *`)].filter((e) => e.textContent?.trim() === t);
  return all.find((e) => ![...e.children].some((c) => c.textContent?.trim() === t)) ?? null;
};
const usePoll = <T,>(get: () => T) => {
  const [v, set] = useState<T>(get);
  useEffect(() => { const id = setInterval(() => set(get()), 150); return () => clearInterval(id); }, []);
  return v;
};

/** What the proposal removes */
export function Gone({ css, els = [] }: { css?: string; els?: (() => Element | null)[] }) {
  usePoll(() => { for (const f of els) { const e = f() as HTMLElement | null; if (e) e.style.visibility = "hidden"; } return 0; });
  return css ? <style>{css}</style> : null;
}
/** The pill that said the floor and recording: off */
export const NO_PILL = "[data-room-mode]{display:none!important}";
/** The clock's dot: neutral unless the room records (today it pulses red whenever the call is live) */
export const QUIET_DOT = "[data-clock]>span:first-child{background:var(--muted-foreground)!important;opacity:.45;animation:none!important}";
export const REC_DOT = "[data-clock]>span:first-child{background:var(--rec)!important;opacity:1}";

/** What the proposal adds, placed against something already on screen */
export function At({ at, place, children }: { at: () => Element | null; place: (r: DOMRect) => CSSProperties; children: ReactNode }) {
  const r = usePoll(() => at()?.getBoundingClientRect() ?? null);
  if (!r) return null;
  return createPortal(<div style={{ position: "fixed", zIndex: 80, ...place(r) }}>{children}</div>, document.body);
}

export const ink = { fg: "var(--foreground)", mute: "var(--muted-foreground)", bg: "var(--background)", pop: "var(--popover)", line: "var(--border)", muted: "var(--muted)", rec: "var(--rec)" };
