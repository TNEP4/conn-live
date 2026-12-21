// v1.9 meeting discipline (server/meeting.mjs): the session clock against its budget, time per agenda item, outcomes.
// The server pushes a snapshot when something changes; the app ticks the clock itself between pushes.
import { useEffect, useState } from "react";
import { doAction } from "./api";
import { getState, useStore } from "./store";
import { showToast } from "./toast";

const MIN = 60_000;

export type Clock = {
  budgetMin: number | null;
  elapsedMs: number;
  leftMs: number | null;
  /** quiet | late (the wrap-up: the last tenth, at least 3 min) | over */
  tone: "quiet" | "late" | "over";
  nowId: string | null;
  item: (id: string) => { plannedMin: number | null; spentMs: number };
};

/** Ticks once a second while the room runs. */
export function useClock(): Clock {
  const meeting = useStore((s) => s.meeting);
  const startedAt = useStore((s) => s.startedAt);
  const endedAt = useStore((s) => s.endedAt);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!startedAt || endedAt) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [startedAt, endedAt]);
  const now = endedAt ?? Date.now();
  const elapsedMs = startedAt ? Math.max(0, now - startedAt) : 0;
  const budgetMin = meeting?.budget_min ?? null;
  const leftMs = budgetMin && startedAt ? budgetMin * MIN - elapsedMs : budgetMin ? budgetMin * MIN : null;
  const late = budgetMin ? Math.max(3 * MIN, (budgetMin * MIN) / 10) : 0;
  const tone = leftMs === null ? "quiet" : leftMs <= 0 ? "over" : leftMs <= late ? "late" : "quiet";
  const nowId = meeting?.now?.id ?? null;
  const since = meeting?.now ? Date.parse(meeting.now.since) : 0;
  const item = (id: string) => {
    const it = meeting?.items.find((x) => String(x.id) === id);
    const running = startedAt && nowId === id && since ? Math.max(0, now - Math.max(since, startedAt)) : 0;
    return { plannedMin: it?.planned_min ?? null, spentMs: (it?.spent_ms ?? 0) + running };
  };
  return { budgetMin, elapsedMs, leftMs, tone, nowId, item };
}

export const fmtMin = (ms: number) => `${Math.max(0, Math.round(ms / MIN))}`;
/** "12 min left", "under a minute left", "3 min over" */
export function leftLabel(leftMs: number) {
  if (leftMs <= 0) return `${Math.max(1, Math.round(-leftMs / MIN))} min over`;
  if (leftMs < MIN) return "under 1 min left";
  return `${Math.ceil(leftMs / MIN)} min left`;
}
export const clockText = (ms: number) => {
  const s = Math.floor(ms / 1000); const h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ""}${String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`;
};

async function act(name: string, args: Record<string, unknown>, fail: string) {
  if (getState().control === "other") return;
  try {
    await doAction(name, args);
  } catch (e) {
    console.warn(name, e);
    showToast({ text: fail, tone: "error" });
  }
}
/** meeting.budget: the total in minutes, or minutes more (add) */
export const setBudget = (a: { minutes?: number; add?: number }) => act("meeting.budget", a, "Could not change the time budget");
/** agenda.close: the human's own outcome (confirmed); empty closes it with no outcome line */
export const closeItem = (id: string, outcome: string) =>
  outcome.trim() ? act("agenda.close", { item: Number(id), outcome: outcome.trim() }, "Could not close the item") : act("agenda.set_item", { item: Number(id), status: "done" }, "Could not close the item");
/** B273, B286: the human switches a dial of the room (the top bar): the floor (presentation, panel, working) or recording */
export const setRoomMode = (dials: { floor?: "presentation" | "panel" | "working"; recording?: boolean }) => act("room.mode", dials, "Could not change the room's mode");
export const confirmOutcome = (id: string) => act("agenda.close", { item: Number(id), confirmed: true }, "Could not confirm the outcome");
