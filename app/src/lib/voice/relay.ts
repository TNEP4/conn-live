// Live captions for every tab (contract v1.2 gaps, 3). The controlling tab relays the human's caption line while they
// talk (POST /api/captions/live, throttled; never logged by the server); observer tabs show it as the interim line,
// and the STT event (the voice session's final transcript, the record) replaces it. Observers also show each voice's
// SAY line as a finished caption (withdrawn when a steer pre-empted that reply) and an agent's aloud line once its clip
// started playing in the controlling tab (CLIP started / cut / dropped), never on the VOICE event alone.
import { api } from "../api";
import { getIds } from "../roster";
import { captionTurn, getState, setState, subscribe } from "../store";
import type { FermiEvent } from "../types";
import { CaptionRelay, ObserverCaptions } from "./relay-logic";

/** an observer clears a turn that ended without a final transcript after this, and one that went quiet after STALE */
const END_GRACE_MS = 4000;
const STALE_MS = 15_000;

/* ------------------------------------------------------------------ the controlling tab */

const relay = new CaptionRelay(
  (f) => void api.captionsLive(f).catch(() => {}), // best effort: a dropped frame is replaced by the next one
  { now: () => Date.now(), set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) },
);
let relaying = false;
let lastTurns: unknown = null;
subscribe(() => {
  const s = getState();
  const on = s.control === "mine" && (s.conn === "live" || s.conn === "connecting") && !s.ended;
  if (!on) {
    if (relaying) relay.reset();
    relaying = false;
    return;
  }
  relaying = true;
  if (s.turns === lastTurns) return; // cheap: only caption changes matter
  lastTurns = s.turns;
  const human = getIds().human;
  relay.observe(s.turns.filter((t) => t.who === human));
});

/* ------------------------------------------------------------------ observer tabs */

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const watching = () => getState().control !== "mine";
function closeLater(turn: string, ms: number) {
  clearTimeout(timers.get(turn));
  timers.set(
    turn,
    setTimeout(() => {
      timers.delete(turn);
      if (getState().turns.some((t) => t.id === turn && !t.done)) captionTurn(turn, "", () => ({ done: true }));
    }, ms),
  );
}

/** SSE `caption { turn, who, text, end? }` */
export function captionFrame(m: { turn: string; who: string; text: string; end?: boolean }) {
  if (!watching() || !m.turn) return;
  const known = getState().turns.find((t) => t.id === m.turn);
  if (known?.done) return; // the final transcript already landed
  if (m.text) captionTurn(m.turn, m.who, () => ({ interim: m.text }));
  else if (!known) return;
  closeLater(m.turn, m.end ? END_GRACE_MS : STALE_MS);
}

const feed = new ObserverCaptions();
/** A live event in an observer tab: STT / SAY finished lines, a PREEMPT withdrawing a reply nobody heard, a CLIP
 *  (an aloud line that started playing, was cut off or never played). Replayed old events and the controlling tab's
 *  own events add no lines, but their corrections still apply to lines already shown. */
export function captionEvent(ev: FermiEvent) {
  if (!["STT", "SAY", "PREEMPT", "CLIP"].includes(ev.tag)) return;
  // new lines only in an observer tab and only fresh; corrections always (an outage's replay, a tab that took control)
  const live = watching() && Date.now() - (Date.parse(ev.ts) || 0) <= 30_000;
  // v1.4: an observer's orb shows who is saying a line aloud (the clip's speaker, from CLIP), not the director
  if (ev.tag === "CLIP" && watching()) {
    const st = (ev.data as { status?: string } | undefined)?.status;
    if (st === "started" && live) setState({ directorTalking: true, speakingId: ev.src });
    else if (st && st !== "started" && getState().speakingId === ev.src) setState({ directorTalking: false, speakingId: null });
  }
  for (const op of feed.event(ev, live)) {
    clearTimeout(timers.get(op.id));
    timers.delete(op.id);
    // a line that picks up again after a noise had cut it is no longer cut off
    if (op.op === "set") captionTurn(op.id, op.who, () => ({ text: op.text, done: true, cut: false }));
    else if (op.op === "cut") setState((st) => ({ turns: st.turns.map((t) => (t.id === op.id ? { ...t, cut: true } : t)) }));
    else setState((st) => ({ turns: st.turns.filter((t) => t.id !== op.id) }));
  }
}
