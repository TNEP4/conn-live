// One controlling tab (decision 12): the first tab to join owns audio and tools; every other tab is an observer
// (read-only, no mic, a banner). Three signals agree: a Web Lock held by the controlling tab (same browser),
// a BroadcastChannel for join / leave / take-over, and the server (SSE `control { tab }`, 409 from /api/session).
import { hasLease, setLease } from "./api";
import { getState, setState } from "./store";

export const TAB_ID = (crypto.randomUUID?.() || Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 12);
const KEY = `conn-live:control:${location.host}`;
const bc = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(KEY) : null;

type Msg = { type: "joined" | "left" | "who" | "release"; tab: string; to?: string };
let release: (() => void) | null = null;
let onReleaseRequest: (() => void) | null = null;
let controller: string | null = null;

const post = (m: Msg) => bc?.postMessage(m);

bc?.addEventListener("message", (e: MessageEvent<Msg>) => {
  const m = e.data;
  if (!m || m.tab === TAB_ID) return;
  const mine = getState().control === "mine";
  if (m.type === "who" && mine) post({ type: "joined", tab: TAB_ID });
  else if (m.type === "joined" && !mine) {
    controller = m.tab;
    setState({ control: "other" });
  } else if (m.type === "left" && m.tab === controller) {
    controller = null;
    if (getState().control === "other") setState({ control: "free" });
  } else if (m.type === "release" && m.to === TAB_ID && mine) onReleaseRequest?.();
});

// On load: is someone already holding the room?
post({ type: "who", tab: TAB_ID });
void navigator.locks?.query().then((q) => {
  if (q.held?.some((l) => l.name === KEY) && getState().control === "free") setState({ control: "other" });
});

/** Try to become the controlling tab. False = another tab owns the room. After a take-over the old tab may need a
 * moment to let go of the lock, so a tab that already holds the server lease retries for up to 3 s. */
export async function claim(): Promise<boolean> {
  if (getState().control === "mine") return true;
  if (navigator.locks) {
    const tryLock = () => new Promise<boolean>((resolve) => {
      void navigator.locks.request(KEY, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false);
          return undefined;
        }
        resolve(true);
        return new Promise<void>((r) => (release = r)); // held until relinquish() or the tab closes
      });
    });
    let got = await tryLock();
    for (let i = 0; !got && hasLease() && i < 15; i++) {
      await new Promise((r) => setTimeout(r, 200));
      got = await tryLock();
    }
    if (!got) {
      setState({ control: "other" });
      return false;
    }
  }
  controller = TAB_ID;
  setState({ control: "mine" });
  post({ type: "joined", tab: TAB_ID });
  return true;
}

/** Give the room up (End, take-over by another tab, or the server refused our session). */
export function relinquish(next: "free" | "other" = "free") {
  release?.();
  release = null;
  if (getState().control === "mine") post({ type: "left", tab: TAB_ID });
  controller = next === "other" ? controller : null;
  setState({ control: next });
}

/** The controlling tab hangs up when another tab asks to take over. */
export const onTakeoverRequest = (fn: () => void) => (onReleaseRequest = fn);

/** Ask the controlling tab to let go; resolves once it has (or after 3 s). */
export function requestTakeover(): Promise<void> {
  post({ type: "release", tab: TAB_ID, to: controller ?? undefined });
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => (getState().control !== "other" || Date.now() - t0 > 3000 ? resolve() : setTimeout(tick, 100));
    tick();
  });
}

/** SSE `control { tab }` (and the snapshot's `control`): who holds the server lease. A controlling tab that lost
 * the lease (another tab took control) hangs up and becomes an observer. */
export function serverControl(tab: string | null | undefined) {
  if (!tab) {
    if (getState().control === "other") setState({ control: "free" });
    return;
  }
  if (tab === TAB_ID) {
    if (getState().control === "other") setState({ control: "free" });
    return;
  }
  controller = tab;
  if (getState().control === "mine") {
    setLease(undefined);
    if (onReleaseRequest) onReleaseRequest();
    else relinquish("other");
  } else setState({ control: "other" });
}

addEventListener("pagehide", () => {
  if (getState().control === "mine") post({ type: "left", tab: TAB_ID });
});
