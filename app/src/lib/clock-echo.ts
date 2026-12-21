// S23 review (B306): the clock's pop-up is the room's, and the human's click reports there (ui.set clock). The server's
// `ui` push comes back to every tab, the one that clicked too. Before a tab took the room, every tab was "free", so each
// took every human click for its own echo and ignored it: a click in one tab never opened the clock in the other. Now
// a tab remembers what it sent: only its own echo is skipped (and only while a newer click of its own is still on its
// way, so a quick open-close is never undone); anyone else's change, the other tab's included, applies. Pure: unit-tested.

export const ECHO_TTL_MS = 5_000;

export function createEchoes<T>(ttlMs = ECHO_TTL_MS) {
  let sent: { v: T; at: number }[] = [];
  return {
    /** this tab sent v */
    sent(v: T, now = Date.now()) { sent.push({ v, at: now }); },
    /** an echo of a human change arrived (the server pushes only real changes, in order): true to skip it here */
    skip(v: T, now = Date.now()) {
      sent = sent.filter((e) => now - e.at < ttlMs); // a click that changed nothing never echoes: it expires
      if (!sent.length || sent[0].v !== v) return false; // not this tab's: apply it
      sent.shift();
      return sent.length > 0; // this tab's own; the latest of its own applies (it is the room's state now)
    },
  };
}
