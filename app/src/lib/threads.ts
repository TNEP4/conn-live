// Who the chat input talks to (design conn-calm-states/08, 9 Dec): the room, or a private thread with one agent or a
// few. A private thread is keyed by its sorted member ids; "room" is the default. This is the shared contract between
// the crew card's Message button (crew.tsx) and the chat panel (chat.tsx): the card calls openThread([id]).
import { useSyncExternalStore } from "react";
import { setLayout } from "./view";

export type ThreadKey = "room" | string; // a private thread: member ids sorted and joined with ","
export const keyOf = (ids: string[] | null | undefined): ThreadKey => (ids && ids.length ? [...new Set(ids)].sort().join(",") : "room");
export const membersOf = (k: ThreadKey): string[] => (k === "room" ? [] : k.split(","));

let current: ThreadKey = "room";
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** the thread the input points at now */
export function useThread(): ThreadKey {
  return useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => current, () => current);
}
/** the thread the input points at now, outside React (lib/notify.ts) */
export const currentThread = (): ThreadKey => current;
export function setThread(k: ThreadKey) {
  if (k === current) return;
  current = k;
  emit();
}
/** open the chat panel on a thread: [] or null for the room, [id] for one agent, several ids for a group */
export function openThread(ids: string[] | null) {
  setThread(keyOf(ids));
  setLayout((l) => ({ panel: l.panel === "hidden" ? "open" : l.panel, panelTab: "chat" }), "panel");
}

/** the thread a chat message belongs to: its own key; a private answer with none (a crew card's Privately) is that agent's */
export const threadOf = (m: { thread?: string; private?: boolean; who: string }): ThreadKey => m.thread || (m.private ? keyOf([m.who]) : "room");
