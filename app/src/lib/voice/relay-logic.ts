// The live caption relay's throttle (contract v1.2 gaps, 3). Pure, no imports; unit-tested in test/unit.test.mjs.
// The controlling tab feeds it the human's caption turns on every store change; it sends the open turn's line at
// most every `every` ms (the newest text wins, unchanged text is not sent) and one `end` frame when a turn closes.

export type RelayTurn = { id: string; text: string; interim?: string; done: boolean };
export type RelayFrame = { turn: string; text: string; end?: boolean };
type Clock = { now: () => number; set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void };

const KEEP = 20;

export class CaptionRelay {
  private sent = new Map<string, string>(); // turn -> the last text sent (turns this tab relayed)
  private pending: RelayFrame | null = null;
  private last = -Infinity;
  private timer: unknown = null;
  private send: (f: RelayFrame) => void;
  private clock: Clock;
  private every: number;
  constructor(send: (f: RelayFrame) => void, clock: Clock, every = 250) {
    this.send = send;
    this.clock = clock;
    this.every = every;
  }

  /** the human's caption turns, oldest first */
  observe(turns: RelayTurn[]) {
    for (const t of turns) {
      if (!t.done) continue;
      // closed: drop its pending words; if any were sent, send the end once
      if (this.pending?.turn === t.id) this.pending = null;
      if (!this.sent.has(t.id)) continue;
      const text = this.sent.get(t.id) ?? "";
      this.sent.delete(t.id);
      this.send({ turn: t.id, text, end: true });
    }
    const open = [...turns].reverse().find((t) => !t.done);
    if (!open) return;
    const text = (open.interim || open.text || "").trim();
    if (!text || text === (this.pending?.turn === open.id ? this.pending.text : this.sent.get(open.id))) return;
    this.pending = { turn: open.id, text };
    if (this.timer === null) this.timer = this.clock.set(() => this.flush(), Math.max(0, this.last + this.every - this.clock.now()));
  }

  /** forget everything (the call went down): nothing more is sent for these turns */
  reset() {
    if (this.timer !== null) this.clock.clear(this.timer);
    this.timer = null;
    this.pending = null;
    this.sent.clear();
  }

  private flush() {
    this.timer = null;
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    this.last = this.clock.now();
    this.sent.set(p.turn, p.text);
    while (this.sent.size > KEEP) this.sent.delete(this.sent.keys().next().value!);
    this.send(p);
  }
}

/* ------------------------------------------------------------------ observer tabs: finished lines from the feed */

/** what an observer tab does to its captions for one live event */
export type CaptionOp = { op: "set"; id: string; who: string; text: string } | { op: "cut"; id: string } | { op: "remove"; id: string };
export type FeedEvent = { tag: string; src: string; seq: number; text?: string; data?: unknown };

const KEEP_IDS = 200;
const remember = <K, V>(m: Map<K, V>, k: K, v: V) => {
  m.set(k, v);
  while (m.size > KEEP_IDS) m.delete(m.keys().next().value!);
};

/**
 * An observer's captions follow the record, not the raw feed (contract "v1.2 integration fixes"):
 * - `STT` and `SAY` are finished lines; a `SAY` of a reply a steer pre-empted (`PREEMPT` with its response id, before
 *   or after the `SAY`) is withdrawn and never shown again: nobody heard it.
 * - Every event is fed, live or not (a replay after an SSE outage, a tab that controls the room): new lines are shown
 *   only when `live` (an observer tab, a fresh event), but corrections (a withdrawal, a cut, a drop) always apply to a
 *   line already shown, so a reconnect or a takeover never leaves a caption the record has corrected.
 * - A director's (or any agent's) aloud line shows only once its clip actually started playing in the controlling
 *   tab (`CLIP started`, carrying the speaker and the line); `cut` marks it cut off, `dropped` withdraws it. A `VOICE`
 *   event alone shows nothing: the clip may never play. Fates are final, in any order (a late `started` is ignored).
 */
export class ObserverCaptions {
  private withdrawn = new Map<string, true>(); // response ids pre-empted
  private sayOf = new Map<string, string>(); // response id -> caption id shown for it
  private clipFate = new Map<string, "started" | "played" | "cut" | "dropped">(); // clip url -> its fate so far

  static clipId = (url: string) => `say-clip:${url}`;

  event(ev: FeedEvent, live = true): CaptionOp[] {
    return this.apply(ev).filter((op) => live || op.op !== "set");
  }

  private apply(ev: FeedEvent): CaptionOp[] {
    const d = (ev.data || {}) as { item_id?: string; response_id?: string; text?: string; url?: string; status?: string; resumed?: boolean };
    switch (ev.tag) {
      case "STT":
      case "SAY": {
        const text = String(d.text ?? ev.text ?? "").trim();
        if (!text) return [];
        if (ev.tag === "SAY" && d.response_id && this.withdrawn.has(d.response_id)) return [];
        const id = d.item_id || `${ev.tag.toLowerCase()}-${ev.seq}`;
        if (ev.tag === "SAY" && d.response_id) remember(this.sayOf, d.response_id, id);
        return [{ op: "set", id, who: ev.src, text }];
      }
      case "PREEMPT": {
        if (!d.response_id) return []; // the audio-cleared line names no response
        remember(this.withdrawn, d.response_id, true);
        const id = this.sayOf.get(d.response_id);
        return id ? [{ op: "remove", id }] : [];
      }
      case "CLIP": {
        if (!d.url || !d.status) return [];
        const was = this.clipFate.get(d.url);
        if (was && was !== "started" && !(was === "cut" && d.resumed)) return []; // already final
        const id = ObserverCaptions.clipId(d.url);
        if (d.status === "started") {
          if (was && !d.resumed) return [];
          const text = String(d.text ?? "").trim();
          remember(this.clipFate, d.url, "started");
          return text ? [{ op: "set", id, who: ev.src, text }] : [];
        }
        if (d.status !== "played" && d.status !== "cut" && d.status !== "dropped") return [];
        remember(this.clipFate, d.url, d.status);
        if (d.status === "dropped") return [{ op: "remove", id }];
        return d.status === "cut" && was ? [{ op: "cut", id }] : [];
      }
    }
    return [];
  }
}
