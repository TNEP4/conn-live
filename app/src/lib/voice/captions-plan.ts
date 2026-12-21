// When the live-captions session runs, and what of it the director reads (pure, no imports; unit-tested).
//
// B102 (11 Dec): captions off and on opened a new transcription session each time (three in four seconds). Hiding the
// captions now only hides them: the session stays for LINGER_MS. And on a long turn nobody but the human knew what was being
// said until it ended (one ran 4.5 minutes, captions hidden): from LONG_TURN_MS on the session runs whether or not the
// captions show, and every PARTIAL_MS the words since the last time go to the director.
export const LINGER_MS = 30_000;
export const LONG_TURN_MS = 12_000;
export const PARTIAL_MS = 20_000;

export type CaptionsNeed = { /** the call is live here, the mic is on, the config allows it */ can: boolean; /** the captions show his words */ shown: boolean; /** a turn past LONG_TURN_MS */ longTurn: boolean };
/** open: have a session now. linger: keep the one there is, for a while. close: none, at once. */
export function captionsPlan(n: CaptionsNeed): "open" | "linger" | "close" {
  return !n.can ? "close" : n.shown || n.longTurn ? "open" : "linger";
}

const wordsOf = (t: string) => t.split(/\s+/).filter(Boolean);
/** The words of the open turn as they go to the director: only the new ones each time. */
export class Partials {
  private turn: { id: string; since: number; sent: number } | null = null;
  start(id: string, now: number) {
    this.turn = { id, since: now, sent: 0 };
  }
  end() {
    this.turn = null;
  }
  /** text: the whole turn so far, as captioned (it may have been revised) -> what to send, or null when nothing is new */
  next(text: string, now: number): { item_id: string; text: string; ms: number } | null {
    const t = this.turn;
    if (!t) return null;
    const all = wordsOf(text);
    // the last word may still be growing: it goes with the next ones
    const fresh = all.slice(t.sent, Math.max(t.sent, all.length - 1));
    if (!fresh.length) return null;
    t.sent += fresh.length;
    return { item_id: t.id, text: fresh.join(" "), ms: Math.round(now - t.since) };
  }
}
