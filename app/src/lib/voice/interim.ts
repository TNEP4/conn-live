// Live-caption bookkeeping (pure, no imports; unit-tested in test/unit.test.mjs): which words from the captions
// session belong to which human turn. A turn opens on the host's speech_started and closes on its final transcript.

/** caption words that arrived this long before the host heard speech start still belong to the new turn */
export const LOOKBACK_MS = 1000;
/** a turn stuck after speech_stopped (its final never came) stops blocking idle commits after this */
const STUCK_MS = 10_000;
const KEEP_ITEMS = 12;

type Part = { at: number; text: string };
type Turn = { id: string; since: number; items: string[]; frozenAt: number; wordAt: number };
const WORD = /[\p{L}\p{N}]/u;
/** a completion lands about this long after the words it adds were said and committed */
const FINISH_MS = 500;

export class Interim {
  private items = new Map<string, Part[]>();
  private turn: Turn | null = null;
  /** items whose final text has landed: the recognizer has said whether their sentence is complete (B96) */
  private finished = new Set<string>();
  /** after speech stops, new caption items may still join the turn for this long (server-VAD models transcribe each
   * short segment only after their own commit) */
  grace: number;

  constructor(grace = 0) {
    this.grace = grace;
  }

  /** The host heard speech start: a new human turn, seeded with caption items heard just before. */
  start(turnId: string, now: number) {
    const recent = [...this.items].filter(([, ps]) => ps.some((p) => p.at >= now - LOOKBACK_MS)).map(([id]) => id);
    const wordAt = Math.max(0, ...recent.flatMap((id) => this.items.get(id)!.filter((p) => WORD.test(p.text)).map((p) => p.at)));
    this.turn = { id: turnId, since: now, items: recent, frozenAt: 0, wordAt };
    return this.paint();
  }

  /** The host heard speech stop: the turn keeps late words of its own items, and takes no new item after the grace. */
  stop(now: number) {
    if (this.turn && !this.turn.frozenAt) this.turn.frozenAt = now;
  }

  /** The host's final transcript landed: the turn is over. */
  done(turnId: string) {
    if (this.turn?.id === turnId) this.turn = null;
  }

  /** A word (or a few) from the captions session. Returns the turn to repaint, if any. */
  delta(itemId: string, text: string, now: number) {
    this.parts(itemId).push({ at: now, text });
    const p = this.bind(itemId, now);
    if (p && this.turn && WORD.test(text)) this.turn.wordAt = now;
    return p;
  }

  /** The captions session's own final for one of its items: it replaces that item's words (they may be revised),
   * unless the item began with stray words from before the turn, which its final would bring back. */
  completed(itemId: string, transcript: string, now: number) {
    const t = transcript.trim();
    this.finished.add(itemId);
    if (this.finished.size > 4 * KEEP_ITEMS) this.finished.delete(this.finished.values().next().value!);
    if (!t) return null;
    const had = this.text();
    const first = this.items.get(itemId)?.[0]?.at ?? now;
    if (this.turn && first < this.turn.since - LOOKBACK_MS) return this.bind(itemId, now);
    this.items.delete(itemId);
    this.parts(itemId).push({ at: first, text: t });
    const p = this.bind(itemId, now);
    // words its stream had not shown yet count as just heard
    if (p && this.turn && p.text.split(/\s+/).length > had.split(/\s+/).filter(Boolean).length) this.turn.wordAt = Math.max(this.turn.wordAt, now - FINISH_MS);
    return p;
  }

  /** When the newest word of the open turn landed (0: none yet). */
  get lastWordAt() {
    return this.turn?.wordAt ?? 0;
  }

  /** Every item of the turn has its final text: a full stop missing now is really missing, not only late (B96). */
  finishedText() {
    const ids = this.turn?.items.filter((id) => (this.items.get(id) || []).some((p) => WORD.test(p.text))) ?? [];
    return ids.length > 0 && ids.every((id) => this.finished.has(id));
  }

  /** The text of the open turn so far. */
  text(): string {
    const t = this.turn;
    if (!t) return "";
    return t.items
      .map((id) => (this.items.get(id) || []).filter((p) => p.at >= t.since - LOOKBACK_MS).map((p) => p.text).join("").trim())
      .filter(Boolean)
      .join(" ");
  }

  /** May the captions session commit now without cutting a turn (no turn open, or one stuck after speech stopped)? */
  idle(now: number) {
    return !this.turn || (!!this.turn.frozenAt && now - this.turn.frozenAt > STUCK_MS);
  }

  get turnId() {
    return this.turn?.id ?? null;
  }

  /** Forget the caption items (their session closed); `all` also forgets the open turn (the call went down). */
  reset(all = false) {
    this.items.clear();
    this.finished.clear();
    if (this.turn) this.turn.items = [];
    if (all) this.turn = null;
  }

  private bind(itemId: string, now: number) {
    const t = this.turn;
    if (!t) return null;
    if (!t.items.includes(itemId)) {
      if (t.frozenAt && now - t.frozenAt > this.grace) return null;
      t.items.push(itemId);
    }
    return this.paint();
  }

  private paint() {
    return this.turn ? { turn: this.turn.id, text: this.text() } : null;
  }

  private parts(id: string) {
    let ps = this.items.get(id);
    if (!ps) {
      this.items.set(id, (ps = []));
      for (const old of this.items.keys()) {
        if (this.items.size <= KEEP_ITEMS) break;
        if (!this.turn?.items.includes(old)) this.items.delete(old);
      }
    }
    return ps;
  }
}
