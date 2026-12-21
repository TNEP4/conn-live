// B273 (17 Dec, Test 7): the room's mode in the top bar. 18:15: a recording should not ask for the
// agent panel, while working together the panel is very interesting; and the mode can change through the session.
// B286 (17 Dec, Test 8): two dials, each switchable at any time (server/room-mode.mjs). The floor policy: presentation
// (the presenter alone), panel (vote-picked points at the seams) or working (an open session). Recording, on or off:
// on, nothing interrupts the presenter. The top bar shows both: "Presentation · ● Rec". room.mode switches either one;
// 'room-mode' pushes them.

export type RoomMode = "working" | "recording"; // the old single value, still pushed
export const ROOM_MODES: RoomMode[] = ["working", "recording"];
export type RoomFloor = "presentation" | "panel" | "working";
export const ROOM_FLOORS: RoomFloor[] = ["presentation", "panel", "working"];
export type RoomDials = { floor: RoomFloor; recording: boolean };

/** The old single mode from the server (a snapshot's room_mode, a push), else working */
export const modeFrom = (v: unknown): RoomMode => {
  const m = typeof v === "string" ? v : v && typeof v === "object" ? (v as { mode?: unknown }).mode : null;
  return m === "recording" ? "recording" : "working";
};
/** Both dials from the server; a server that only sends the old mode maps as it does (working: panel; recording:
 *  presentation, recording on) */
export const dialsFrom = (v: unknown): RoomDials => {
  const o = v && typeof v === "object" ? (v as { floor?: unknown; recording?: unknown; mode?: unknown }) : {};
  const mode = modeFrom(typeof v === "string" ? v : o.mode);
  const floor = ROOM_FLOORS.includes(o.floor as RoomFloor) ? (o.floor as RoomFloor) : mode === "recording" ? "presentation" : "panel";
  const recording = typeof o.recording === "boolean" ? o.recording : mode === "recording";
  return { floor, recording };
};
/** What the top bar says, and its tooltip */
export const modeLabel = (m: RoomMode) => (m === "recording" ? "Recording" : "Working");
export const floorLabel = (f: RoomFloor) => (f === "presentation" ? "Presentation" : f === "panel" ? "Panel" : "Working");
/** "Presentation · Rec" */
export const dialsLabel = (d: RoomDials) => `${floorLabel(d.floor)}${d.recording ? " · Rec" : ""}`;
export const modeHint = (m: RoomMode) =>
  m === "recording"
    ? "Recording: the presenter speaks alone; the agents hold their points until the end. Click for a working session."
    : "Working: the agent panel speaks at the pauses (a blind vote picks the best one or two). Click to record a presentation.";
export const floorHint = (f: RoomFloor) =>
  f === "presentation"
    ? "Presentation: the presenter speaks alone; others only when you ask them. Click for the panel."
    : f === "panel"
      ? "Panel: agents bring prepared, vote-picked points at the pauses. Click for an open working session."
      : "Working: an open session, agents contribute when useful. Click for a presentation.";
export const recHint = (on: boolean) =>
  on ? "Recording: nothing interrupts the presenter, no agents, no Conn, no nudges. Click to stop recording." : "Not recording. Click to record: nothing will interrupt the presenter.";
export const otherMode = (m: RoomMode): RoomMode => (m === "recording" ? "working" : "recording");
/** The next floor on a click: presentation, panel, working, and round */
export const nextFloor = (f: RoomFloor): RoomFloor => ROOM_FLOORS[(ROOM_FLOORS.indexOf(f) + 1) % ROOM_FLOORS.length];
/** S22: the floor's order in the clock's popover, and its one line there. S23 R4: recording silences the agents (the
 *  server holds every line but the presenter's), so while it is on the line says that instead of what the floor promises */
export const ROOM_FLOORS_SHOWN: RoomFloor[] = ["working", "presentation", "panel"];
export const floorLine = (f: RoomFloor, rec = false) =>
  rec ? "Recording: the agents wait until it stops." : f === "presentation" ? "The presenter speaks alone. The others wait to be asked." : f === "panel" ? "The agents bring their best points at the pauses." : "An open session. The agents join in when useful.";
const FLOOR_NOW: Record<RoomFloor, string> = { presentation: "the agents wait to be asked", panel: "the agents bring points at the pauses", working: "the agents join in when useful" };
/** S22: the quiet line under Conn for a few seconds after a dial changes. S23 R4: both dials changed together are both
 *  said, and while recording no floor promises the agents' points (the server holds them until it stops) */
export const changeLine = (prev: RoomDials, next: RoomDials): string | null => {
  const floor = prev.floor !== next.floor, rec = prev.recording !== next.recording;
  if (!floor && !rec) return null;
  if (!floor) return next.recording ? "Recording now" : `Recording stopped · ${FLOOR_NOW[next.floor]}`;
  const name = floorLabel(next.floor);
  if (rec) return next.recording ? `${name} now, recording · nothing interrupts the presenter` : `${name} now, recording stopped · ${FLOOR_NOW[next.floor]}`;
  return next.recording ? `${name} now · recording, so the agents wait` : `${name} now · ${FLOOR_NOW[next.floor]}`;
};
/** S23 review: the room is as a dial change announced it (a reconnect's snapshot that says otherwise ends the line) */
export const sameDials = (a: RoomDials, b: RoomDials) => a.floor === b.floor && a.recording === b.recording;

/** S23 review: the clock's Budget choices. A budget no preset matches (30, then +5: 35) is its own checked choice, in its
 *  place among the presets, so one choice is always checked. value "0": no budget. */
export const BUDGET_PRESETS = [15, 30, 45, 60, 90];
export function budgetChoices(budgetMin: number | null | undefined, presets: number[] = BUDGET_PRESETS): { value: string; options: [string, string][] } {
  const m = budgetMin && budgetMin > 0 ? Math.round(budgetMin) : 0;
  const mins = m && !presets.includes(m) ? [...presets, m].sort((a, b) => a - b) : presets;
  return { value: String(m), options: [["0", "None"], ...mins.map((x) => [String(x), String(x)] as [string, string])] };
}
