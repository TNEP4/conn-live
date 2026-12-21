// A view proposal waiting for the human (SSE `view-proposal`, lib/view.ts onProposal). It is not a toast any more
// (design board stage-bar, option B): it lands in the stage bar as a chip, and stays until it is applied, dismissed or
// expires, whatever toasts come and go. With no stage bar on screen (the stage closed, the phone's stage sheet shut) the
// toast row shows it instead (components/toast.tsx).
// Also here: the stage bars on screen, and what a page on the stage lends its bar (Reload, whether it is loading).
import { useSyncExternalStore } from "react";
import { getState } from "./store";

export type Proposal = {
  id: string;
  /** the agent that asks */
  who: string;
  /** a few words, as a question: "Close the split?" (lib/stage-bar.ts proposalAsk) */
  ask: string;
  /** the whole sentence: "Claude suggests closing the split (hides checklist.html)" (the chip's tooltip) */
  text: string;
  /** "Apply" when it would hide something, else "Show" */
  label: string;
  run: () => void;
  duration: number;
  /** the artifact it would put in focus, when it changes that (the phone's stage sheet follows it) */
  tab?: string | null;
};

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (v: T) => {
      value = v;
      listeners.forEach((l) => l());
    },
    sub: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  };
}

/* ------------------------------------------------------------------ the proposal */

const proposal = store<Proposal | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

/** The newest proposal replaces the one waiting. */
export function showProposal(p: Proposal) {
  clearTimeout(timer);
  proposal.set(p);
  timer = setTimeout(() => dismissProposal(p.id), p.duration);
}
export function dismissProposal(id?: string) {
  const cur = proposal.get();
  if (!cur || (id !== undefined && cur.id !== id)) return;
  clearTimeout(timer);
  proposal.set(null);
}
const accepted = new Set<(p: Proposal) => void>();
/** someone here applied a proposal: `f` hears which (the phone's stage sheet shows what it put in focus) */
export const onAccepted = (f: (p: Proposal) => void) => (accepted.add(f), () => void accepted.delete(f));
/** Apply it. A tab that is only watching the room cannot: the proposal stays, and the caller says how to take over. */
export function acceptProposal(p: Proposal): "applied" | "watching" {
  if (getState().control === "other") return "watching";
  dismissProposal(p.id);
  p.run();
  accepted.forEach((f) => f(p));
  return "applied";
}
export const useProposal = () => useSyncExternalStore(proposal.sub, proposal.get, proposal.get);

/* ------------------------------------------------------------------ the stage bars on screen */

// each mounted bar that is on screen: its height when it shows something (it can wrap onto two lines), else 0
const bars = store<ReadonlyMap<symbol, number>>(new Map());
export function setBar(key: symbol, height: number | null) {
  if (bars.get().get(key) === height) return;
  const next = new Map(bars.get());
  if (height === null) next.delete(key);
  else next.set(key, height);
  bars.set(next);
}
/** a stage bar is on screen: a proposal goes there, not to the toast row */
export const useBarOnScreen = () => useSyncExternalStore(bars.sub, () => bars.get().size > 0, () => false);
/** the tallest stage bar showing something, 0 for none: the floating caption rides above it */
export const useBarHeight = () => useSyncExternalStore(bars.sub, () => Math.max(0, ...bars.get().values()), () => 0);

/* ------------------------------------------------------------------ what a page lends the bar */

export type PageControls = { reload?: () => void; loading: boolean };
const pages = store<ReadonlyMap<string, PageControls>>(new Map());
export function setPageControls(id: string, c: PageControls | null) {
  const next = new Map(pages.get());
  if (c) next.set(id, c);
  else next.delete(id);
  pages.set(next);
}
export const usePageControls = (id: string | null | undefined) => useSyncExternalStore(pages.sub, () => (id ? pages.get().get(id) : undefined), () => undefined);
