// The events the page keeps (B134). Pure (no DOM, no React), so it is tested without a browser.
//
// The room streams an event for nearly everything (a word heard, a step of a job, a usage report). The page keeps the
// newest MAX_EVENTS for the crew, the telemetry and the usage. Each change copies the list (the store is immutable, React
// compares by identity), so events that arrive together are added together: one copy per batch, never one per event.

export const MAX_EVENTS = 20000;
/** events that arrive within this long are added in one change of the store */
export const EVENT_BATCH_MS = 100;

type Ev = { seq?: number };

/** `events` with `add` after them: the ones already there (same seq) left out, in seq order, the newest `max` kept.
 *  Returns the same list when nothing is new. */
export function appendEvents<E extends Ev>(events: E[], add: E[], max = MAX_EVENTS): { events: E[]; added: number } {
  const last = events.length ? events[events.length - 1].seq || 0 : 0;
  let fresh = add;
  // the common case is cheap: every event newer than the last one kept, in order
  const inOrder = add.every((e, i) => !e.seq || (e.seq > last && (i === 0 || !add[i - 1].seq || e.seq > add[i - 1].seq!)));
  if (!inOrder) {
    const seen = new Set(events.map((e) => e.seq).filter(Boolean));
    const mine = new Set<number>();
    fresh = add.filter((e) => !e.seq || (!seen.has(e.seq) && !mine.has(e.seq) && (mine.add(e.seq), true)));
  }
  if (!fresh.length) return { events, added: 0 };
  let next = events.concat(fresh);
  if (!inOrder) next.sort((a, b) => (a.seq || 0) - (b.seq || 0));
  if (next.length > max) next = next.slice(next.length - max);
  return { events: next, added: fresh.length };
}

/** A queue that hands its events over in batches: `push` now, `flush` gets them all at most `ms` later. */
export function batcher<E>(flush: (batch: E[]) => void, ms = EVENT_BATCH_MS, timer: { set: (f: () => void, ms: number) => unknown } = { set: (f, d) => setTimeout(f, d) }) {
  let pending: E[] = [], armed = false;
  const go = () => { armed = false; const b = pending; pending = []; if (b.length) flush(b); };
  return {
    push(e: E) { pending.push(e); if (!armed) { armed = true; timer.set(go, ms); } },
    /** hand over what waits now (before something reads the store) */
    flush: go,
    get size() { return pending.length; },
  };
}
