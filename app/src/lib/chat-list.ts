// The chat as a list (S15, 17 Dec test 3). Pure, so the tests import it.
// - B201: a card is placed where its work started and updated in place while it runs; the update that turns it into its
//   answer places it again, at its post time, so the chat reads in the order things were said (a Codex line posted
//   08:55:43 sat above a director line from 08:55:33). The server keeps the same order (server/chat-answer.mjs
//   answerSettles), so a reload agrees.
// - B200: a card for an ask the human made, in the chat or aloud (`asked: "human"`), is an answer, not a trace: no tool
//   rows under it ("shell: /bin/zsh -lc cat ..."). They stay in the feed and Telemetry.

export type Listed = { id: string; status?: string; gone?: boolean; asked?: string; steps?: unknown[]; job?: string; task?: string; placeholder?: boolean };
type Card = Pick<Listed, "status" | "job" | "task" | "placeholder">;

const working = (m: Card | undefined) => m?.status === "queued" || m?.status === "running";
/** still waiting for its answer: working, or a task's "Done: ..." placeholder (the delivery follows) */
const waiting = (m: Card | undefined) => working(m) || !!m?.placeholder;

/** The update that turns a card into its answer (or its end): from a working card, or from a task's job placeholder
 *  (flagged, or, before the flag, a job card without a task answered by the task's post). Same rule as the server's
 *  (server/chat-answer.mjs answerSettles). */
export const answerSettles = (prev: Card | undefined, m: Card) => !!prev && !waiting(m) && (waiting(prev) || (!!prev.job && !prev.task && !!m.task));

/** One chat push into the list: new at the end; an update in place, unless it is the card's answer (then at the end);
 *  a withdrawn card leaves (B59). Returns the same list when nothing changes. */
export function placeChat<T extends Listed>(list: T[], msg: T): T[] {
  const i = list.findIndex((m) => m.id === msg.id);
  if (msg.gone) return i < 0 ? list : list.filter((m) => m.id !== msg.id);
  if (i < 0) return [...list, msg];
  if (answerSettles(list[i], msg)) return [...list.slice(0, i), ...list.slice(i + 1), msg];
  const out = list.slice();
  out[i] = msg;
  return out;
}

/** B230 (Test 5): a card still waiting for its answer shows as "thinking" and three dots, one line high, not its
 *  placeholder words ("Working on a private ask", "Working on: ...", "Queued: ...", a task's "Done: ..."). Its answer
 *  replaces it (the same id) or it is withdrawn. */
export const thinkingCard = (m: Card & { gone?: boolean }) => !m.gone && waiting(m);

/** whether the chat shows a message's tool rows: not for an ask the human made */
export const toolRowsShown = (m: Listed) => !!m.steps?.length && m.asked !== "human";

/** B229 (Test 5, 13:46:31: only a thin strip of the composer focused it): a press anywhere in the composer types, unless
 *  it lands on a control (a button, a link, a field, a chip's remove) or in the input itself, where the caret goes where
 *  it was pressed. */
export const COMPOSER_CONTROLS = 'button, a, input, textarea, select, label, [role="button"], [contenteditable="true"], [contenteditable="plaintext-only"], [aria-label="Message"]';
export const composerPressFocuses = (target: { closest: (sel: string) => unknown } | null) => !!target && typeof target.closest === "function" && !target.closest(COMPOSER_CONTROLS);

/** B227 (Test 5, 13:43:06): the caption no longer shows the line before it, where the human fixed a mis-heard line of
 *  his. The fix moved to the chat: his last finished line from the call shows there, as his own line, and a click
 *  corrects it. Not an acknowledgement, not a line someone typed into the caption (say-, stt- ids), not an empty
 *  transcript's "(inaudible)" (`empty`: the server records nothing to correct). */
export type SpokenTurn = { id: string; who: string; text: string; done: boolean; empty?: boolean; doneAt?: string };
export const spokenEligible = (t: SpokenTurn, human: string) => t.who === human && t.done && !t.empty && !!t.text.trim() && !t.id.startsWith("say-") && !t.id.startsWith("stt-");
export function lastSpoken<T extends SpokenTurn>(turns: T[], human: string): T | undefined {
  for (let i = turns.length - 1; i >= 0; i--) if (spokenEligible(turns[i], human)) return turns[i]; // one still being said: the one before stays
  return undefined;
}
/** review S17: the spoken line is kept apart from the caption buffer (six turns, every speaker): agents talking on never
 *  push it out; only a newer finished line of his replaces it (or its own update). */
export function nextSpoken<T extends SpokenTurn>(prev: T | null, turn: T, human: string): T | null {
  if (spokenEligible(turn, human)) return turn;
  return prev; // anything else (an agent line, his next line still being said) leaves it
}

/** One caption update (lib/store.ts captionTurn), pure: the turn is added (the last six kept) or updated by id; a turn
 *  that finishes is stamped (doneAt: where the chat puts it); the human's last finished line is kept apart (spoken). The
 *  same objects come back when nothing of them changed, so a store reader of `spoken` does not redraw. */
export function applyCaption<T extends SpokenTurn>(s: { turns: T[]; spoken: T | null }, id: string, who: string, update: (t: T) => Partial<T>, human: string, now = () => new Date().toISOString()): { turns: T[]; spoken: T | null } {
  const i = s.turns.findIndex((t) => t.id === id);
  const was = (i < 0 ? { id, who, text: "", done: false } : s.turns[i]) as T;
  let nt = { ...was, ...update(was) } as T;
  if (nt.done && !was.done && !nt.doneAt) nt = { ...nt, doneAt: now() };
  const turns = i < 0 ? [...s.turns.slice(-5), nt] : s.turns.map((t, k) => (k === i ? nt : t));
  return { turns, spoken: nextSpoken(s.spoken, nt, human) };
}

/** review S17: a thread's unread count counts settled messages only: a thinking card is not news, its answer is (the
 *  answer replaces the card under the same id, so counting every message never moved) */
export function settledCounts<M extends Listed>(chat: M[], keyOf: (m: M) => string): Map<string, number> {
  const c = new Map<string, number>();
  for (const m of chat) {
    if (thinkingCard(m)) continue;
    const k = keyOf(m);
    c.set(k, (c.get(k) || 0) + 1);
  }
  return c;
}

/** review S17: one list for the chat, the spoken line inserted at its place, so moving it never remounts a message */
export function withSpoken<M, S>(chat: M[], spoken: S | undefined, at: number): ({ kind: "msg"; m: M } | { kind: "spoken"; s: S })[] {
  const out: ({ kind: "msg"; m: M } | { kind: "spoken"; s: S })[] = chat.map((m) => ({ kind: "msg", m }));
  if (spoken !== undefined && at >= 0) out.splice(Math.min(at, out.length), 0, { kind: "spoken", s: spoken });
  return out;
}

/** Where the spoken line sits in the chat: after every message posted before it was heard (`at`, ISO). */
export function spokenIndex(chat: { time?: string }[], at: string): number {
  let i = chat.length;
  while (i > 0 && (chat[i - 1].time ?? "") > at) i--;
  return i;
}
