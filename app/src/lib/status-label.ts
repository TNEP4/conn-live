// The line under an orb (B121, 12 Dec test: the little animated icon beside speaking works, and listening and thinking
// should always have one too). Every state the orb shows has a small animated mark beside its
// words, the same size and colour as Speaking's three bars: the participant's own colour. Only Speaking and Needs you write
// their words in colour too (amber stays the one colour that asks for you); away and rest stay quiet. The marks are drawn by components/status-icon.tsx.
// Pure (no DOM): unit-tested directly.
import type { CrewState } from "./crew";

/** What an orb is doing: one gesture per verb (components/living-orb.tsx draws it). */
export type Doing = "rest" | "listening" | "thinking" | "reading" | "writing" | "speaking" | "needs" | "done" | "away";

/** The small mark beside the words, one per state:
 *  bars    three bars that bounce (speaking)
 *  waves   rings that close in on a dot: the sound comes in (listening)
 *  dots    three dots that breathe one after another (thinking)
 *  lines   three lines of text lit one after another (reading)
 *  pen     a stroke that writes itself, again and again (writing)
 *  check   a check that draws itself once and stays (done)
 *  beacon  an amber dot in a ring that breathes slowly (needs you)
 *  seat    an empty ring, still and dim: its place is kept (away)
 *  null    nothing (rest) */
export type StatusIcon = "bars" | "waves" | "dots" | "lines" | "pen" | "check" | "beacon" | "seat";
/** a colour: the participant's own, amber, or the quiet grey of the theme */
export type StatusInk = "self" | "amber" | "dim";
/** `mark`: the colour of the mark. `words`: the colour of the words beside it (12 Dec test: only Speaking and Needs you
 *  write their words in colour, so five orbs listening do not all light up at once; the marks carry the colour). */
export type StatusLabel = { icon: StatusIcon | null; mark: StatusInk; words: StatusInk; text: string };

const line = (icon: StatusIcon | null, mark: StatusInk, text: string, words: StatusInk = "dim"): StatusLabel => ({ icon, mark, words, text });
export const STATUS: Record<Doing, StatusLabel> = {
  rest: line(null, "dim", ""),
  listening: line("waves", "self", "Listening"),
  thinking: line("dots", "self", "Thinking"),
  reading: line("lines", "self", "Reading"),
  writing: line("pen", "self", "Writing"),
  speaking: line("bars", "self", "Speaking", "self"),
  needs: line("beacon", "amber", "Needs you", "amber"),
  done: line("check", "self", "Delivered"),
  away: line("seat", "dim", "Away"),
};

/** The line for a state: its mark, its ink, and its words (a note, when there is one, says it better). Speaking always
 *  says "Speaking": the note of a speaker is what it was doing before. */
export function statusLabel(doing: Doing, note?: string): StatusLabel {
  const s = STATUS[doing];
  return doing === "speaking" || note === undefined ? s : { ...s, text: note };
}

/** The room's live states (lib/crew.ts), as what an orb is doing. */
export const DOING_OF: Record<CrewState, Doing> = {
  idle: "rest", listening: "listening", handoff: "thinking", thinking: "thinking", reading: "reading", writing: "writing",
  speaking: "speaking", delivered: "done", waiting: "needs", offline: "away",
};

/** Conn's own states (components/call.tsx useCallState), as what its line shows. Ready, Connecting, "has the floor", and
 *  paused, on hold, muted, quiet and ended show their words alone (12 Dec test: the still ring is for Away and Offline). */
export type HostState = "idle" | "listening" | "thinking" | "speaking" | "asleep";
export const HOST_DOING: Record<HostState, Doing> = { idle: "rest", listening: "listening", thinking: "thinking", speaking: "speaking", asleep: "rest" };

/** B198 (S15: never say it twice): whether the line under Conn's own orb shows the room's status. Not while the
 *  status is another member's (an agent speaking, an agent holding the floor): that member's own orb carries it, and
 *  Conn's shows nothing. Conn's own states, and the human's (listening, muted), stay under Conn. */
export function hostOwnsStatus(whoId: string | null | undefined, ids: { host: string; human: string }): boolean {
  return !whoId || whoId === ids.host || whoId === ids.human;
}
