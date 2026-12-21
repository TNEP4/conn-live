// S23 (21 Dec, the S22 test room): what the room says about the human's mic. Pure (no DOM, no store): unit-tested.
//
// B310: the live-caption transcriber is closed while he is muted (captions.ts plan: nothing is billed then), so on unmute
// it reconnects (a key from the server, then WebRTC: about a second). Words said in that second never reached the caption
// (11:34:00 unmute, captions live 11:34:01: the partial began "About fifteen seconds", the host's record "Okay, so now
// I'm talking about 15 seconds"). The mic button says "Unmuting" until the transcriber hears him: at least
// UNMUTE_FLOOR_MS, so it never flickers, and at most UNMUTE_CAP_MS, so a slow or failed reconnect never holds it.
//
// R1: the Done (after DONE_AFTER_MS of his voice) sits at the end of his words in the caption; when the caption cannot
// show it (captions off, only the agents' captions, "listening..." with no words yet, transcription off) it sits under
// Conn instead. Exactly one place, never both.
//
// R5: "You're muted" is Conn's own label, which loses to speaking, thinking and the floor holder; the grey line under
// Conn says it whenever that label does not.
import type { CaptionTurn } from "./store";

export const UNMUTE_FLOOR_MS = 1000;
export const UNMUTE_CAP_MS = 4000;

/** The "Unmuting" state is over: the transcriber is ready and the floor has passed, or the cap has. */
export const unmuteSettled = (elapsedMs: number, ready: boolean) => elapsedMs >= UNMUTE_CAP_MS || (ready && elapsedMs >= UNMUTE_FLOOR_MS);

export const DONE_AFTER_MS = 15_000;

/** Where the Done goes: at the end of his words in the caption, under Conn, or nowhere (not due). */
export function doneWhere(n: {
  /** his voice has run DONE_AFTER_MS and the call is live */
  due: boolean;
  captionsOn: boolean;
  /** the caption's newest visible line, and whether it shows words (false: "listening...") */
  current: Pick<CaptionTurn, "who" | "done"> | null | undefined;
  words: boolean;
  human: string;
}): "caption" | "status" | null {
  if (!n.due) return null;
  return n.captionsOn && n.current && n.current.who === n.human && !n.current.done && n.words ? "caption" : "status";
}

export const MUTED_LABEL = "You're muted";
/** The grey line under Conn says he is muted: he is, the call is live, and Conn's label does not already say it. */
export const mutedLine = (n: { muted: boolean; live: boolean; held: boolean; label: string }) => n.muted && n.live && !n.held && n.label !== MUTED_LABEL;

/** S23 review: the Done under Conn needs Conn's line on screen. With the orb minimised (Focus, Review) that line is not
 *  drawn, so the Done rides in the live pill instead: still one Done on screen, never two, never none. */
export const doneSlot = (where: "caption" | "status" | null, statusShown: boolean): "caption" | "status" | "pill" | null =>
  where === "status" && !statusShown ? "pill" : where;
