// When a chat push deserves the chime and the toast (pure: test/unit.test.mjs imports it as TypeScript).
// B17 (10 Dec room): an agent's answer replaces its own progress card in place (same message id: a named agent's
// job card, a remote task's card), so it was never "new" and never toasted. The human opened the chat 7 times in 25 minutes
// to look for answers that had already landed. An update that turns a progress card into an answer counts as new.
export type ChatLike = { id: string; job?: string; status?: string; text?: string };

const progress = (m: ChatLike) => !!m.job || m.status === "queued" || m.status === "running";

/** prev: the message as the app had it before this push (undefined: never seen). */
export function answerArrived(prev: ChatLike | undefined, msg: ChatLike): boolean {
  if (!prev) return true;
  return progress(prev) && !progress(msg) && !!msg.text?.trim();
}

/** One line for the toast. A task answer ("**t18** the ask\n\nthe answer") shows the answer, not the ask. */
export function previewOf(text: string, max = 110): string {
  const t = /^\*\*t\d+\*\*/.test(text) && text.includes("\n\n") ? text.slice(text.indexOf("\n\n") + 2) : text;
  return t.replace(/[#*_`>[\]]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** review S17: the chat is in view for a message only when the panel shows the chat on that message's own thread (an
 *  answer landing in a private thread while the room's chat is open is still news) */
export const chatShows = (v: { panelOpen: boolean; tab: string; visible: boolean; thread: string }, msgThread: string) => v.panelOpen && v.tab === "chat" && v.visible && v.thread === msgThread;
