// The bubbles on screen now (B152, chat A): the lines hanging under the orbs and the room event under the agenda pill.
// No unread indicator (B199, 17 Dec: the bubble and the orb states are enough). The rules are in chat-bubbles.ts
// (pure, tested); this holds the state and the clock. components/chat-bubbles.tsx draws it; notify.ts feeds it from the chat pushes.
import { useSyncExternalStore } from "react";
import { admit, BUBBLE_MS, eventLines, isAgendaEvent, join, makeBubble, release, retext, tick, type Bubble, type BubbleMsg, type EventLine } from "./chat-bubbles";
import { getIds, nameOf } from "./roster";
import { getState } from "./store";
import { showToast } from "./toast";
import { setThread } from "./threads";
import { setLayout } from "./view";

export type RoomEvent = { b: Bubble; line: EventLine };
type State = { bubbles: Bubble[]; event: RoomEvent | null; held: string | null };

let state: State = { bubbles: [], event: null, held: null };
const subs = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  subs.forEach((f) => f());
};

export function useBubbles(): State {
  return useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), () => state, () => state);
}

/** the bubbles are drawn on this page (not on a phone's, which keeps its toast) */
const drawn = () => typeof document !== "undefined" && !!document.querySelector("[data-chat-bubbles]");

/** A written line: a bubble under its speaker's orb, or one more line on the bubble its burst already has (B195).
 *  False when this page draws no bubbles (the caller toasts). */
export function offerBubble(m: BubbleMsg): boolean {
  if (!drawn()) return false;
  const now = Date.now();
  const b = makeBubble(m, now);
  const bubbles = join(state.bubbles, b, now) ?? admit(state.bubbles, b).list;
  set({ bubbles });
  return true;
}


/** a message changed while its bubble is up */
export function retextBubble(m: BubbleMsg) {
  const next = retext(state.bubbles, m);
  if (next !== state.bubbles) set({ bubbles: next });
}

/** An agenda move: one quiet row under the agenda pill, the newest replacing the one before. */
export function offerEvent(m: BubbleMsg): boolean {
  if (!drawn() || !isAgendaEvent(m)) return false;
  const lines = eventLines(m, nameOf, nameOf(getIds().host));
  const line = lines[lines.length - 1]; // several changes in one decision: the last is where the agenda is now
  if (!line) return false;
  set({ event: { b: { id: m.id, who: "event", text: line.text, link: null, long: false, more: 0, ms: BUBBLE_MS, until: Date.now() + BUBBLE_MS }, line } });
  return true;
}

/** One tick of the clock: bubbles past their time fade, then leave. */
export function tickBubbles(now = Date.now()) {
  const b = tick(state.bubbles, now, state.held);
  const e = state.event ? tick([state.event.b], now, state.held) : null;
  const event = !state.event || !e ? state.event : e.list.length ? (e.list[0] === state.event.b ? state.event : { ...state.event, b: e.list[0] }) : null;
  if (b.list !== state.bubbles || event !== state.event) set({ bubbles: b.list, event });
}

/** the pointer is on a bubble (or the event row): it stays; off it, a moment more */
export function holdBubble(id: string, on: boolean) {
  if (on) return set({ held: id });
  const now = Date.now();
  set({
    held: state.held === id ? null : state.held,
    bubbles: state.bubbles.map((b) => (b.id === id ? release(b, now) : b)),
    event: state.event?.b.id === id ? { ...state.event, b: release(state.event.b, now) } : state.event,
  });
}

/** The chat is on screen: everything there is read, nothing needs to hang by the orbs. */
export function clearBubbles() {
  if (state.bubbles.length || state.event) set({ bubbles: [], event: null, held: null });
}

/** Open in chat: the panel on the line's thread, scrolled to the line. The bubbles clear once the chat is on screen
 *  (components/chat-bubbles.tsx), not before: a watching tab cannot open it, and keeps them. */
export function openBubble(b: Bubble) {
  if (getState().control === "other") return void showToast({ text: "Watching: open the chat from the tab that runs the room" });
  setThread(b.thread ?? "room"); // a private line: its thread (a key, lib/threads.ts)
  // a full stage leaves no room for the panel (lib/view.ts normalizeLayout): it makes way, as the panel opens beside it
  setLayout((l) => ({ stage: l.stage === "full" ? "open" : l.stage, panel: l.panel === "hidden" ? "open" : l.panel, panelTab: "chat" }), "panel");
  let tries = 0;
  const find = () => {
    const el = document.querySelector<HTMLElement>(`[data-chat-msg="${CSS.escape(b.id)}"]`);
    if (el) {
      el.scrollIntoView({ block: "center" });
      el.setAttribute("data-revealed", "");
      setTimeout(() => el.removeAttribute("data-revealed"), 1600);
    } else if (++tries < 30) requestAnimationFrame(find);
  };
  // after the panel's own scroll to the newest line
  requestAnimationFrame(() => requestAnimationFrame(find));
}
