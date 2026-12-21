// One topic model (decision 4): agenda.md items with stable ids, now|next|parked|done and an outcome line.
// v1 items ({ n, q, status: open|live|done }) migrate on arrival. Human edits are actions.
import { doAction, HttpError } from "./api";
import { getState, setState } from "./store";
import { showToast } from "./toast";
import type { AgendaItem, AgendaStatus, LegacyAgendaItem } from "./types";

const LEGACY: Record<string, AgendaStatus> = { open: "next", live: "now", done: "done" };

export function agendaFrom(items: (AgendaItem | LegacyAgendaItem | Record<string, unknown>)[]): AgendaItem[] {
  return items.map((raw, i) => {
    const x = raw as Record<string, unknown>;
    const status = String(x.status ?? "next");
    const text = String(x.text ?? x.q ?? x.title ?? "");
    return {
      id: String(x.id ?? x.n ?? i + 1),
      text,
      title: typeof x.title === "string" && x.title ? x.title : text,
      detail: typeof x.detail === "string" && x.detail ? x.detail : undefined,
      status: (["now", "next", "parked", "done"].includes(status) ? status : LEGACY[status] ?? "next") as AgendaStatus,
      outcome: typeof x.outcome === "string" && x.outcome ? x.outcome : undefined,
    };
  });
}

/** agenda.set_item({ item, status, outcome? }), optimistic */
export async function setAgendaItem(id: string, status: AgendaStatus, outcome?: string) {
  if (getState().control === "other") return;
  const before = getState().agenda;
  setState({
    agenda: before.map((i) => (i.id === id ? { ...i, status, ...(outcome !== undefined ? { outcome } : {}) } : status === "now" && i.status === "now" ? { ...i, status: "next" } : i)),
  });
  try {
    await doAction("agenda.set_item", { item: /^\d+$/.test(id) ? Number(id) : id, status, ...(outcome !== undefined ? { outcome } : {}) });
  } catch (e) {
    console.warn("agenda.set_item failed", e);
    setState({ agenda: before });
    showToast({ text: "Could not update the agenda", tone: "error" });
  }
}

/** agenda.add_item({ text, status? }) */
export async function addAgendaItem(text: string, status: "next" | "parked" = "next") {
  if (getState().control === "other" || !text.trim()) return;
  try {
    await doAction("agenda.add_item", { text: text.trim(), status });
  } catch (e) {
    console.warn("agenda.add_item failed", e);
    showToast({ text: "Could not add to the agenda", tone: "error" });
  }
}

const itemRef = (id: string) => (/^\d+$/.test(id) ? Number(id) : id);

/** How a save from the dropdown ended: the field closes only on ok; a conflict or an error keeps the human's draft. */
export type SaveResult = "ok" | "conflict" | "error";
function failed(e: unknown, what: string): SaveResult {
  if (e instanceof HttpError && e.status === 409) return "conflict";
  console.warn(what, e);
  const why = e instanceof HttpError && typeof e.body?.error === "string" ? `: ${e.body.error}` : " (the room did not answer)";
  showToast({ text: `Could not ${what}${why}. Your text is still in the field: press Done to try again.`, tone: "error" });
  return "error";
}

/** Rename from the dropdown: agenda.set_item({ item, title }), checked against the agenda rev the edit began on. The
 *  title only, so the item keeps its wording and detail. A failure takes back this title alone, never later changes. */
export async function renameAgendaItem(id: string, title: string, rev: number | null): Promise<SaveResult> {
  const t = title.replace(/\s+/g, " ").trim();
  const it = getState().agenda.find((i) => i.id === id);
  if (getState().control === "other" || !t || !it) return "error";
  if (t === it.title) return "ok";
  const was = it.title;
  setState((s) => ({ agenda: s.agenda.map((i) => (i.id === id ? { ...i, title: t } : i)) }));
  try {
    await doAction("agenda.set_item", { item: itemRef(id), title: t }, rev !== null ? { expected_rev: rev } : {});
    return "ok";
  } catch (e) {
    setState((s) => ({ agenda: s.agenda.map((i) => (i.id === id && i.title === t ? { ...i, title: was } : i)) }));
    return failed(e, "rename the topic");
  }
}

/** Close from the dropdown with the human's own outcome (recorded as confirmed); empty closes it with no outcome line. */
export async function closeAgendaItem(id: string, outcome: string): Promise<SaveResult> {
  if (getState().control === "other") return "error";
  const text = outcome.replace(/\s+/g, " ").trim();
  try {
    await (text ? doAction("agenda.close", { item: itemRef(id), outcome: text }) : doAction("agenda.set_item", { item: itemRef(id), status: "done" }));
    return "ok";
  } catch (e) {
    return failed(e, "close the topic");
  }
}

/** Edit the outcome of a closed (or parked) item: the human's own close again, with its structure kept
 *  (lib/agenda-rows.ts outcomeEditArgs: the decision changes, the next steps and the open question stay). */
export async function editOutcome(args: Record<string, unknown>): Promise<SaveResult> {
  if (getState().control === "other") return "error";
  try {
    await doAction("agenda.close", args);
    return "ok";
  } catch (e) {
    return failed(e, "change the outcome");
  }
}

/** Remove from the dropdown: agenda.remove_item, the human's alone. Optimistic; a failure puts back this item only. */
export async function removeAgendaItem(id: string): Promise<SaveResult> {
  const before = getState().agenda;
  const at = before.findIndex((i) => i.id === id);
  if (getState().control === "other" || at < 0) return "error";
  const it = before[at];
  const rev = getState().agendaRev;
  setState((s) => ({ agenda: s.agenda.filter((i) => i.id !== id) }));
  try {
    await doAction("agenda.remove_item", { item: itemRef(id) }, rev !== null ? { expected_rev: rev } : {});
    return "ok";
  } catch (e) {
    setState((s) => (s.agenda.some((i) => i.id === id) ? {} : { agenda: [...s.agenda.slice(0, at), it, ...s.agenda.slice(at)] }));
    if (e instanceof HttpError && e.status === 409) {
      showToast({ text: `The agenda changed just now, so "${it.title}" is still on it. Check it, then remove it again.`, tone: "error" });
      return "conflict";
    }
    console.warn("agenda.remove_item failed", e);
    showToast({ text: `Could not remove "${it.title}" (the room did not answer). Try again.`, tone: "error" });
    return "error";
  }
}
