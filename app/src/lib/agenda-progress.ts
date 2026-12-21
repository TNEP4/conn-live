// One count with one meaning wherever the agenda shows progress (10 Dec test: what would a world class app do?).
// Parked means "not today": it never counts for or against the meeting, and it is named apart so it is not forgotten.
import type { AgendaItem } from "./types";

export function agendaProgress(items: Pick<AgendaItem, "status">[]) {
  const parked = items.filter((i) => i.status === "parked").length;
  const done = items.filter((i) => i.status === "done").length;
  const total = items.length - parked;
  const main = total ? (done === total ? "All done" : `${done} of ${total} done`) : "";
  return { done, total, parked, short: main || `${parked} parked`, full: [main, parked ? `${parked} parked` : ""].filter(Boolean).join(" · ") };
}
