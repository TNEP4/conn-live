// The real app in a chosen state. <Room> boots src/App.tsx through its own lib/live.ts boot() against the played-back
// server, then puts the live parts of the store (who is talking, captions, a walkthrough) where the frame wants them.
// Change the app and every frame follows; a frame only ever says which state it shows.
import { boot, room } from "./server";
import { useEffect, useState } from "react";
import { App } from "@/App";
import { boot as bootApp } from "@/lib/live";
import { getState, setState, subscribe, upsertChat, type CaptionTurn, type State } from "@/lib/store";
import { onChatMessage } from "@/lib/notify";
import { showToast } from "@/lib/toast";
import { showProposal } from "@/lib/proposal";
import { proposalAsk } from "@/lib/stage-bar";
import { nameOf } from "@/lib/roster";
import type { ChatMessage, Layout, PanelTab, Task, View } from "@/lib/types";

type Json = Record<string, any>;
export type Ui = {
  /** type into an editable field as the keyboard would */
  keys: (selector: string, text: string) => Promise<void>;
  click: (label: string | RegExp) => Promise<void>;
  menu: (selector: string) => Promise<void>;
  hover: (selector: string) => Promise<void>;
  type: (selector: string, text: string) => Promise<void>;
  select: (text: string) => Promise<void>;
  wait: (ms: number) => Promise<void>;
};
export type RoomProps = {
  /** orb, stage, panel, the stage's tab (and a second one beside it), the panel's tab */
  orb?: Layout["orb"]; stage?: Layout["stage"]; panel?: Layout["panel"];
  tab?: string; beside?: string; panelTab?: PanelTab; view?: Json;
  /** not joined yet, joined, on a lost connection, over */
  conn?: State["conn"];
  /** change the recorded snapshot before the app starts */
  before?: (history: Json) => void;
  tailnet?: boolean;
  answers?: Record<string, unknown>;
  /** the live parts of the store, once the app runs */
  state?: Partial<State> | ((s: State) => Partial<State>);
  /** chat messages the server pushes once the room runs, in order, as its `chat` events: into the chat, and through the
   *  app's own reaction to them (bubbles, the unread count) */
  pushes?: ChatMessage[];
  /** shorten or stretch one of the app's own timers (ms -> ms), to hold a state that comes late or goes away */
  timers?: Record<number, number>;
  /** let the frame's live parts change when you click (a mute, a pause) */
  loose?: boolean;
  /** open what a click opens */
  then?: (ui: Ui) => Promise<void>;
};

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const labelOf = (e: Element) => e.getAttribute("aria-label") || e.getAttribute("title") || e.textContent || "";
async function find(get: () => Element | null | undefined): Promise<HTMLElement> {
  for (let i = 0; i < 60; i++) { const e = get(); if (e) return e as HTMLElement; await wait(50); }
  throw new Error("design frame: nothing on screen matches");
}
const press = (e: HTMLElement, button = 0) => {
  const r = e.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, composed: true, button, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, pointerType: "mouse", isPrimary: true, pointerId: 1 };
  e.dispatchEvent(new PointerEvent("pointerdown", o)); e.dispatchEvent(new MouseEvent("mousedown", o));
  if (button === 2) return void e.dispatchEvent(new MouseEvent("contextmenu", o));
  e.dispatchEvent(new PointerEvent("pointerup", o)); e.dispatchEvent(new MouseEvent("mouseup", o)); e.click();
};
const ui: Ui = {
  keys: async (selector, text) => { const e = await find(() => document.querySelector(selector)); e.focus({ preventScroll: true }); for (const c of text) { document.execCommand("insertText", false, c); await wait(60); } },
  wait,
  click: async (label) => { press(await find(() => [...document.querySelectorAll("button, a, [role=menuitem], [role=tab], [role=option], summary")].find((e) => (typeof label === "string" ? labelOf(e).trim().startsWith(label) : label.test(labelOf(e)))))); await wait(120); },
  menu: async (selector) => { press(await find(() => document.querySelector(selector)), 2); await wait(120); },
  hover: async (selector) => { const e = await find(() => document.querySelector(selector)); for (const t of ["pointerover", "pointerenter", "pointermove"]) e.dispatchEvent(new PointerEvent(t, { bubbles: t !== "pointerenter", pointerType: "mouse" })); e.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); await wait(400); },
  type: async (selector, text) => { const e = (await find(() => document.querySelector(selector))) as HTMLTextAreaElement; e.focus({ preventScroll: true }); const proto = e.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(e, text); e.dispatchEvent(new Event("input", { bubbles: true })); await wait(120); },
  select: async (text) => {
    await find(() => [...document.querySelectorAll("[data-streamdown], p, li, td")].find((e) => e.textContent?.includes(text)));
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let node: Node | null;
    while ((node = walk.nextNode())) { const i = node.textContent!.indexOf(text); if (i < 0) continue; const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + text.length); const s = getSelection()!; s.removeAllRanges(); s.addRange(r); node.parentElement!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })); node.parentElement!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })); document.dispatchEvent(new Event("selectionchange")); break; }
    await wait(200);
  },
};

const frameDark = () => { const r = document.documentElement; const t = r.dataset.theme || r.style.colorScheme; return t ? t.includes("dark") : matchMedia("(prefers-color-scheme: dark)").matches; };

let started = false;
async function start(p: RoomProps) {
  if (started) return; started = true;
  sessionStorage.clear();
  if (p.timers) { const later = window.setTimeout; const map = p.timers; window.setTimeout = ((f: TimerHandler, ms?: number, ...a: unknown[]) => later(f, map[ms ?? 0] ?? ms, ...a)) as typeof window.setTimeout; }
  boot.tailnet = p.tailnet ? { url: "https://room.your-tailnet.ts.net" } : null;
  boot.answers = p.answers || {};
  boot.patch = (h) => {
    const v = h.view as View;
    h.view = { ...v, rev: 1, by: "human", layout: { orb: p.orb ?? "full", stage: p.stage ?? "hidden", panel: p.panel ?? "hidden" }, stage: { tab: p.tab ?? "pricing-brief.md", highlight: null, beside: p.beside ?? null }, panel: { ...v.panel, tab: p.panelTab ?? "chat", ...(p.view?.panel || {}) }, ...(p.view ? Object.fromEntries(Object.entries(p.view).filter(([k]) => k !== "panel")) : {}) };
    h.tasks = []; h.director = null; h.walkthrough = null; h.agent_status = {}; h.presence = { director: "idle", jobs: 0 };
    // the recording's own background job is over, unless the frame is about the event stream
    if (p.panelTab !== "telemetry") h.events = h.events.filter((e: Json) => !/^JOB/.test(e.tag));
    p.before?.(h);
  };
  await bootApp();
  const conn = p.conn ?? "live";
  const live: Partial<State> = {};
  setState((s) => Object.assign(live, { conn, sse: "open", control: conn === "live" ? "mine" : "free", dark: frameDark(), directorPresence: { live: true, watching: true, last_seen: new Date().toISOString() }, ...(typeof p.state === "function" ? p.state(s) : p.state) }));
  // the app's speech scheduler mirrors real audio into the store, and here there is none: keep what the frame shows
  const HELD = ["conn", "speakingId", "voiceTalking", "directorTalking", "humanTalking", "thinking", "responding", "agentBusy", "turns", "startedAt", "control", "floorHolder"] as const;
  let again = 0;
  const hold = () => {
    const s = getState(); const off = HELD.filter((k) => k in live && s[k] !== live[k]);
    if (off.length && again++ < 40) queueMicrotask(() => setState(Object.fromEntries(off.map((k) => [k, live[k]])) as Partial<State>));
  };
  if (!p.loose) subscribe(hold);
  // the bubbles' layer is drawn on the next frame: the pushes come once it is there (a phone draws none: they go anyway)
  if (p.pushes?.length) {
    for (let i = 0; i < 50 && !document.querySelector("[data-chat-bubbles]"); i++) await wait(20);
    for (const m of p.pushes) pushChat(m);
  }
  new MutationObserver(() => { const d = frameDark(); if (d !== getState().dark) setState({ dark: d }); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
  if (p.then) { await wait(350); await p.then(ui).catch((e) => console.error(e)); }
}

export function Room(p: RoomProps) {
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); void start(p); }, []);
  return ready ? <App /> : null;
}

/** one chat push from the server, as lib/live.ts handles it */
export function pushChat(m: ChatMessage) {
  const prev = getState().chat.find((x) => x.id === m.id);
  upsertChat(m);
  onChatMessage(m, prev);
}

/* what frames say often */
export const says = (who: string, text: string, done = false): CaptionTurn => ({ id: `${who === "human" || who === "voice" ? "t" : "say"}-${who}-${text.length}`, who, text, done });
export const task = (t: Partial<Task> & { to: string; ask: string }): Task => ({ id: "t1", from: "human", status: "working", owner: t.to, created: new Date(Date.now() - 42_000).toISOString(), updated: new Date().toISOString(), ...t });
export { room };
export { showToast };
/** a view proposal waiting for the human, as lib/view.ts onProposal makes one from the server's (kept until clicked) */
export const propose = (by: string, summary: string, { hides = true, text, duration = 1e8 }: { hides?: boolean; text?: string; duration?: number } = {}) =>
  showProposal({ id: "p1", who: by, ask: proposalAsk(summary), text: text ?? `${nameOf(by)} ${hides ? "suggests" : "wants to"} ${summary}`, label: hides ? "Apply" : "Show", duration, run: () => {} });
/** an agent's own status line, as director.status sets it */
export const doing = (state: "reading" | "thinking" | "writing" | "delivered", note?: string) => ({ state, note, at: new Date().toISOString() });
/** one more event at the end of the room's feed */
export const event = (src: string, tag: string, text: string, data: Json = {}) => ({ seq: 9000 + Math.floor(Math.random() * 900), ts: new Date().toISOString(), src, tag, text, data });
export const FOREVER = 1e8;
