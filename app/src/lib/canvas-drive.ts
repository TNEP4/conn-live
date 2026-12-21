// B107: the iframe side of driving a Marver canvas (Marver 0.47 "agent drive", its docs/agent-drive.md).
//
// The stage keeps one iframe per canvas and moves it by postMessage, never by its address: no reload, no white flash.
// Each canvas iframe is greeted (`hello` every 250 ms until it answers, up to 15 s: it may still be booting). It answers
// `ready` (it can be driven: its `steps` say which steps it has), `refused` (this room's origin is not allowed on this
// Mac yet: the server allows it and asks for another hello) or nothing at all (a Marver older than 0.47, or not a Marver
// page). Every status, from the start of each greeting on, is reported with the action canvas.report, as this browser
// tab's (`client`). The server sends a command as SSE `canvas { drive: { tab, client, cmd } }`: only that browser tab
// posts it and reports its answer (review r1: one executor). It also reports the human's own moves inside the canvas
// (`hand`). Observer tabs greet too, but never report or drive; a tab that takes control reports all it has again.
//
// B136 (Marver 0.47.1): `ready.events` says what else the canvas sends; each is passed on as it comes (lib/canvas-
// messages.ts): `visibility`, `held`, `ui` (the person brought the UI back) and `reloading` (it is about to load again:
// the room drops what it had pending, and this tab greets it again on the iframe's load, as for any new document).
// B193 (Marver 0.48): `ready.settle` and `ready.sleeps` are passed on with its status (the server sends `settle: true` on
// a move only to a canvas that reads it; a canvas that sleeps says honestly when the stage hides it).
import { doAction } from "./api";
import { brief, eventsOf, featuresOf, heldOf, mayUnload, reportOf } from "./canvas-messages";
import { TAB_ID } from "./control";
import { getState, subscribe } from "./store";

type Status = "connecting" | "ready" | "refused" | "none" | "gone";
type Entry = { tab: string; frame: HTMLIFrameElement; origin: string; status: Status; timer?: number; until: number; version?: string; hands?: boolean; steps?: string[]; events?: string[]; state?: unknown; settle?: boolean; sleeps?: boolean;
  /** B134: what it holds unsent ("words", "capture"), null: nothing, undefined: it never said */
  held?: string | null };
type Msg = { marver?: string; v?: number; id?: string; [k: string]: unknown };

export const HELLO_MS = 250;
export const HELLO_FOR_MS = 15_000;
/** The name the room's stage gives a canvas page (Marver's `?view=`): `npx marver drive --page conn` reaches it */
export const VIEW_LABEL = "conn";
const entries = new Map<string, Entry>();

const writer = () => getState().control !== "other"; // an observer tab watches; the controlling tab drives
const report = (tab: string, args: Record<string, unknown>) => {
  if (writer()) void doAction("canvas.report", { tab, client: TAB_ID, ...args }).catch(() => {});
};
/** Everything this tab knows of a canvas, as a status report */
const statusOf = (e: Entry) =>
  e.status === "ready" ? { status: "ready", ...(e.version ? { version: e.version } : {}), hands: !!e.hands, ...(e.steps ? { steps: e.steps } : {}), events: e.events ?? [], ...(e.settle ? { settle: true } : {}), ...(e.sleeps ? { sleeps: true } : {}), ...(e.state ? { state: e.state } : {}) }
    : e.status === "refused" ? { status: "refused", origin: location.origin } : { status: e.status };

function originOf(url: string): string | null {
  try {
    const u = new URL(url, location.href);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
}

/** A local app's address with the room's page name (`?view=conn`), unless it already names one */
export function withView(url: string): string {
  try {
    const u = new URL(url, location.href);
    if (!/^https?:$/.test(u.protocol) || u.searchParams.has("view")) return url;
    u.searchParams.set("view", VIEW_LABEL);
    return u.href;
  } catch {
    return url;
  }
}

function post(e: Entry, m: Msg) {
  try {
    e.frame.contentWindow?.postMessage(m, e.origin);
  } catch {
    /* the frame is gone */
  }
}

function stopHello(e: Entry) {
  if (e.timer !== undefined) clearInterval(e.timer);
  e.timer = undefined;
}

/** Greet the canvas in `frame` (call again at each load of the frame: a new document knows nobody). -> detach, for
 *  when the frame leaves the stage */
export function attachCanvas(tab: string, frame: HTMLIFrameElement, url: string): () => void {
  const origin = originOf(url);
  const old = entries.get(tab);
  if (old) stopHello(old);
  if (!origin) return () => {};
  const e: Entry = { tab, frame, origin, status: "connecting", until: Date.now() + HELLO_FOR_MS };
  entries.set(tab, e);
  report(tab, { status: "connecting" }); // the server lets a command wait a few seconds for it (review r1)
  hello(e);
  return () => {
    stopHello(e);
    if (entries.get(tab) === e) {
      entries.delete(tab);
      report(tab, { status: "gone" });
    }
  };
}

function hello(e: Entry) {
  stopHello(e);
  e.until = Date.now() + HELLO_FOR_MS;
  if (e.status !== "ready") e.status = "connecting";
  const tick = () => {
    if (entries.get(e.tab) !== e) return stopHello(e);
    if (e.status === "ready" || e.status === "refused") return stopHello(e);
    if (Date.now() > e.until) {
      stopHello(e);
      e.status = "none"; // an older Marver, or not a canvas: shown by its address
      report(e.tab, { status: "none" });
      return;
    }
    post(e, { marver: "hello", v: 1 });
  };
  tick();
  e.timer = window.setInterval(tick, HELLO_MS);
}

/** B134: may the stage let go of this tab's canvas frame (lib/canvas-messages.ts mayUnload: only when sure) */
export const canvasMayUnload = (tab: string): boolean => mayUnload(entries.get(tab));

/** The canvas's status in this tab (for tests and debugging) */
export const canvasStatus = (tab: string): Status | null => entries.get(tab)?.status ?? null;

addEventListener("message", (ev: MessageEvent) => {
  const m = ev.data as Msg;
  if (!m || typeof m !== "object" || typeof m.marver !== "string") return;
  const e = [...entries.values()].find((x) => x.frame.contentWindow === ev.source);
  if (!e || ev.origin !== e.origin) return; // only the canvas in that frame, from its own origin
  if (m.marver === "ready") {
    stopHello(e);
    const first = e.status !== "ready";
    e.status = "ready";
    e.version = typeof m.version === "string" ? m.version : undefined;
    e.hands = m.hands === true;
    e.steps = Array.isArray(m.steps) ? m.steps.filter((x): x is string => typeof x === "string") : undefined; // what it can do: the server needs play
    e.events = eventsOf(m); // B136: what else it sends (Marver 0.47.1), feature-tested by the server
    ({ settle: e.settle, sleeps: e.sleeps } = featuresOf(m)); // B193: Marver 0.48
    e.state = brief(m.state);
    e.held = e.events.includes("held") ? (heldOf(m) ?? null) : undefined; // a 0.47.1 canvas tells each change from here on
    if (first) report(e.tab, statusOf(e));
  } else if (m.marver === "refused") {
    stopHello(e);
    e.status = "refused";
    report(e.tab, statusOf(e));
  } else {
    const h = heldOf(m);
    if (h !== undefined && e.events?.includes("held")) e.held = h;
    const r = reportOf(m);
    if (!r) return;
    if (m.marver === "reloading") {
      // B136: it loads again: greeted again (the iframe's load greets the new document too), its answers given up on
      e.status = "connecting";
      hello(e);
    }
    report(e.tab, r);
  }
});

// a tab that becomes the one that may drive (it took control, or the controller left) says what its canvases are: the
// server must not keep the last controller's word (review r1)
let wasWriter = writer();
subscribe(() => {
  const now = writer();
  if (now && !wasWriter) for (const e of entries.values()) report(e.tab, statusOf(e));
  wasWriter = now;
});

/** SSE `canvas`: a command to send, or a hello to say again (the room allowed its origin meanwhile) */
export function canvasFromServer(msg: { drive?: { tab: string; client?: string; cmd: Msg }; hello?: string }) {
  if (msg.hello) {
    const e = entries.get(msg.hello);
    if (e && e.status !== "ready") hello(e);
    return;
  }
  const d = msg.drive;
  if (!d || !writer() || (d.client ? d.client !== TAB_ID : false)) return; // one browser tab executes each command
  const e = entries.get(d.tab);
  const id = typeof d.cmd?.id === "string" ? d.cmd.id : null;
  if (!id) return;
  if (!e || e.status !== "ready") {
    report(d.tab, { answer: { id, ok: false, done: 0, ms: 0, error: { code: "not-ready", message: e ? `the canvas is ${e.status}` : "the canvas is not on this tab's stage" } } });
    return;
  }
  post(e, d.cmd);
}
