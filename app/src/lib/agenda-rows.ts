// The agenda dropdown's rows (design agenda-redesign, approved 15 Dec: one clear CTA on the right, then three dots
// with options; rows that grow and collapse read as weird). Pure, no React: what state a row is in,
// the one action on its right, what its "..." menu holds, and the line under its title. agenda.tsx draws them.
import type { AgendaItem, AgendaStatus, MeetingOutcome } from "./types";

/** A row's state: the item's status, or "confirm" when it was closed (or parked) with an outcome nobody confirmed yet. */
export type RowState = AgendaStatus | "confirm";

export function rowState(item: Pick<AgendaItem, "status" | "outcome">, record?: { confirmed?: boolean } | null): RowState {
  if ((item.status === "done" || item.status === "parked") && item.outcome && record && !record.confirmed) return "confirm";
  return item.status;
}

/** What a press does. Moves set the status; close, rename and outcome edit the row in place; details drills in. */
export type RowCommand = "now" | "next" | "parked" | "close" | "confirm" | "details" | "rename" | "outcome" | "remove";

/** The one action a row offers on its right, by state. Start and Resume wait for the pointer; done has none. */
export const ACTION: Record<RowState, { cmd: RowCommand; label: string; tone: "primary" | "amber" | "quiet" } | null> = {
  now: { cmd: "close", label: "Close", tone: "primary" },
  confirm: { cmd: "confirm", label: "Confirm", tone: "amber" },
  next: { cmd: "now", label: "Start", tone: "quiet" },
  parked: { cmd: "now", label: "Resume", tone: "quiet" },
  done: null,
};

/** What the "..." menu holds for each state: moves first, then the item itself ("-" is a line between them).
 *  Remove (agenda.remove_item) is the human's alone; a closed item keeps its record and is not removed. */
export const MENU: Record<RowState, (RowCommand | "-")[]> = {
  now: ["close", "next", "parked", "-", "details", "rename", "remove"],
  next: ["now", "parked", "close", "-", "details", "rename", "remove"],
  parked: ["now", "next", "-", "details", "rename", "remove"],
  confirm: ["outcome", "next", "-", "details"],
  done: ["outcome", "next", "-", "details"],
};

/** The menu's words. "next" reads Reopen on a closed item, Back to next on an open one. */
export function menuLabel(cmd: RowCommand, state: RowState): string {
  switch (cmd) {
    case "now": return "Make now";
    case "next": return state === "done" || state === "confirm" ? "Reopen" : "Back to next";
    case "parked": return "Park";
    case "close": return "Close with an outcome";
    case "confirm": return "Confirm the outcome";
    case "details": return "Show details";
    case "rename": return "Rename";
    case "outcome": return "Edit the outcome";
    case "remove": return "Remove";
  }
}

/** A move wears the mark of the state it leads to (15 Dec test: the dropdown icons are linked to their states' icons). */
export const MOVES_TO: Partial<Record<RowCommand, AgendaStatus>> = { now: "now", next: "next", parked: "parked", close: "done" };

/** The menu a reader sees: an observing tab changes nothing, so it can only open the details. */
export const menuFor = (state: RowState, readOnly: boolean) => (readOnly ? (["details"] as const) : MENU[state]);

/** The line under the title: the outcome once there is one to show (closed, or waiting for a confirm), else the detail. */
export function secondLine(item: Pick<AgendaItem, "status" | "outcome" | "detail">, state: RowState) {
  return ((item.status === "done" || state === "confirm" ? item.outcome : "") || item.detail || item.outcome || "").trim();
}

/* ------------------------------------------------------------------ editing in place */

/** The server's limits (server/actions.mjs): a title of 96 characters, a decision or one-line outcome of 400. */
export const TITLE_MAX = 96;
export const OUTCOME_MAX = 400;

export type EditKind = "close" | "rename" | "outcome";
/** What the row looked like when the edit began: a save checks the room has not changed it since. */
export type EditBase = { title: string; status: AgendaStatus; outcome: string; rev: number | null };
export const editBase = (item: Pick<AgendaItem, "title" | "status" | "outcome">, rev: number | null): EditBase => ({ title: item.title, status: item.status, outcome: item.outcome ?? "", rev });

/** Did the room change the item while the human was editing it? (a rename against a new title, a close or an outcome
 *  edit against a new status or outcome, or the item is gone) */
export function editConflict(kind: EditKind, base: EditBase, now: Pick<AgendaItem, "title" | "status" | "outcome"> | undefined) {
  if (!now) return true;
  if (kind === "rename") return now.title !== base.title;
  if (kind === "close") return now.status !== base.status;
  return now.status !== base.status || (now.outcome ?? "") !== base.outcome;
}

/** An outcome edits its decision when it has one (or next steps), else its one-line outcome; the next steps, their
 *  owners and dates and the open question are never in the field, so they are never lost. */
const editsDecision = (r?: Partial<MeetingOutcome> | null) => !!r && (!!r.decision || !!r.next_steps?.length);
export function outcomeDraft(record: Partial<MeetingOutcome> | null | undefined, item: Pick<AgendaItem, "outcome">) {
  if (!record) return item.outcome ?? "";
  return (editsDecision(record) ? record.decision : record.outcome) ?? "";
}

/** The agenda.close arguments that save an edited outcome with its structure kept; null when nothing changed. */
export function outcomeEditArgs(id: string, record: Partial<MeetingOutcome> | null | undefined, item: Pick<AgendaItem, "outcome" | "status">, draft: string) {
  const text = draft.replace(/\s+/g, " ").trim();
  if (text === outcomeDraft(record, item).replace(/\s+/g, " ").trim()) return null;
  const steps = (record?.next_steps || []).filter((s) => s.step).map((s) => ({ step: s.step, ...(s.owner ? { owner: s.owner } : {}), ...(s.due ? { due: s.due } : {}) }));
  return {
    item: /^\d+$/.test(id) ? Number(id) : id,
    ...(text ? (editsDecision(record) ? { decision: text } : { outcome: text }) : {}),
    ...(steps.length ? { next_steps: steps } : {}),
    ...(record?.open_question ? { open_question: record.open_question } : {}),
    ...(item.status === "parked" ? { park: true } : {}),
  };
}

/** What is wrong with a draft before it is sent, in words that say how to fix it; null when it can go. */
export function draftProblem(kind: EditKind, draft: string, record?: Partial<MeetingOutcome> | null) {
  const text = draft.replace(/\s+/g, " ").trim();
  if (kind === "rename") {
    if (!text) return "Give the topic a name, or press Esc to keep the old one.";
    if (text.length > TITLE_MAX) return `Keep the name under ${TITLE_MAX} characters (it has ${text.length}); the rest of the topic stays in its details.`;
    return null;
  }
  if (text.length > OUTCOME_MAX) return `Keep the outcome under ${OUTCOME_MAX} characters (it has ${text.length}); put the rest in the notes.`;
  if (kind === "outcome" && !text && !record?.next_steps?.length) return "Write the outcome, or press Esc to keep it as it was.";
  return null;
}
