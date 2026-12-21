// S23 review (B313): the poll behind lib/ledger.ts, pure (no DOM, no store): unit-tested.
//
// Every 5 s a usage.summary goes out, and answers can land out of order: an older request resolving after a newer one
// put "$0.35" back over "$0.52". Each request carries a generation; an answer older than the one on screen is dropped.
// The call is a key too (its start): when it changes, what is cached is the last call's, so it goes, and any answer
// still on its way for the old call is dropped when it lands.

export function createLedgerPoll<T>(fetch: () => Promise<T>, callKey: () => unknown, refreshMs: number) {
  let data: T | null = null;
  let gen = 0; // the last request sent
  let shown = 0; // the request whose answer is on screen
  let key = callKey();
  let timer: ReturnType<typeof setInterval> | undefined;
  const readers = new Set<() => void>();
  const notify = () => { for (const f of readers) f(); };

  function load() {
    const mine = ++gen; const k = key;
    void fetch()
      .then((r) => {
        if (mine <= shown || k !== key) return; // superseded by a newer answer, or asked for a call that is over
        shown = mine; data = r; notify();
      })
      .catch(() => {});
  }
  /** The call may have changed: drop the old call's number and ask again. */
  function check() {
    const k = callKey();
    if (k === key) return;
    key = k; shown = gen; // everything sent before now is the old call's
    if (data !== null) { data = null; notify(); }
    if (readers.size) load();
  }
  function subscribe(f: () => void) {
    readers.add(f);
    if (readers.size === 1) {
      check();
      load();
      timer = setInterval(load, refreshMs);
    }
    return () => {
      readers.delete(f);
      if (!readers.size) clearInterval(timer);
    };
  }
  return { subscribe, get: () => data, load, check };
}
