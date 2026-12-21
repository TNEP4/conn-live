// The status-lines frame's examples (B121): four agents, every state, and the notes the room writes while they work.
// Plain objects shaped like Presence's props.
import type { Member } from "@/lib/roster";
import type { Doing } from "@/lib/status-label";

const agent = (id: string, name: string, color: string, avatar: string, runtime?: string): Member => ({ id, kind: "agent", name, color, avatar, runtime });
export const CREW: Member[] = [
  agent("claude", "Claude", "#E07A55", "logo:claude", "claude-code"),
  agent("alpha", "Alpha", "#3F62FF", "orb"),
  agent("neon", "Neon", "#9A7BFF", "orb", "antigravity"),
  agent("scout", "Scout", "#1FA37A", "glyph:S"),
];
export const STATES: { doing: Doing; name: string; mark: string }[] = [
  { doing: "listening", name: "Listening", mark: "Rings close in on a dot" },
  { doing: "thinking", name: "Thinking", mark: "Three dots breathe" },
  { doing: "reading", name: "Reading", mark: "Lines light up in turn" },
  { doing: "writing", name: "Writing", mark: "A stroke writes itself" },
  { doing: "speaking", name: "Speaking", mark: "Three bars (unchanged)" },
  { doing: "done", name: "Delivered", mark: "A check, drawn once" },
  { doing: "needs", name: "Needs you", mark: "Amber, a slow ring" },
  { doing: "away", name: "Away, Offline", mark: "An empty ring, still" },
  { doing: "rest", name: "Resting", mark: "No line" },
];
/** what the room writes under an orb while it works: its note, and how long */
export const NOTES: { m: number; doing: Doing; note?: string; elapsed?: string }[] = [
  { m: 0, doing: "writing", note: "Writing pricing.md", elapsed: "0:42" },
  { m: 1, doing: "reading", note: "Reading the web", elapsed: "0:08" },
  { m: 2, doing: "thinking", note: "Taking a task" },
  { m: 3, doing: "needs", note: "14 days or 30?" },
  { m: 0, doing: "done", note: "Delivered: the plan" },
  { m: 1, doing: "speaking", note: "Reading the web" },
  { m: 2, doing: "away", note: "Offline" },
  { m: 3, doing: "listening" },
];
