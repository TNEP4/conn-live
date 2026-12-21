// S23 B313: the one source of "what you pay". The headline in Telemetry > Usage and the footer under every Telemetry view
// read the same usage.summary, polled once for every reader while any is mounted. Before, the footer added up its own
// number from the events this tab saw (the voice, transcription, captions, the helper: not the agenda keeper, the agents'
// voices or image reads) while the headline read the ledger as the last harvest left it: "$0.35" over "$0.44 paid" in the
// same frame, and the truth was $0.52. The server merges the room's own events over the ledger at every read
// (server/usage.mjs liveRecords), so the amount is current, and nothing in the app adds up money on its own.
import { useSyncExternalStore } from "react";
import { doAction } from "./api";
import { createLedgerPoll } from "./ledger-poll";
import { getState, subscribe as storeSubscribe } from "./store";

export type Agg = { calls: number; input: number; input_uncached: number; input_cached: number; cache_write: number; output: number; cost_usd: number; paid_usd?: number; cached_share: number; unpriced: number; title?: string };
export type Service = Agg & { label: string; models: string[] };
export type Summary = {
  total: Agg; hours: number; per_hour: number | null;
  paid?: Agg & { per_hour: number | null; by_service: Record<string, Service> };
  plan?: Agg & { by_agent: Record<string, Agg> };
  build?: Agg & { by_agent: Record<string, Agg>; by_task: Record<string, Agg> };
  by_agent: Record<string, Agg>; by_component: Record<string, Agg>; by_item: Record<string, Agg>;
  audit: { error_count: number; retries: number; tools: Record<string, number>; mcp: Record<string, number> };
};
export type Ledger = { run: number | null; summary: Summary; all: { total: Agg; hours: number; per_hour: number | null; paid?: { cost_usd: number; per_hour: number | null } }; harvested_at: string | null; notes?: string[]; error?: string };

export const LEDGER_REFRESH_MS = 5_000;

// S23 review: an older answer never overwrites a newer one, and a new call drops the last call's (lib/ledger-poll.ts)
const poll = createLedgerPoll<Ledger>(
  () => doAction("usage.summary", {}).then((r) => ((r as { result?: Ledger }).result ?? r) as Ledger),
  () => getState().startedAt ?? null,
  LEDGER_REFRESH_MS,
);
storeSubscribe(() => poll.check());

/** The ledger of this call: one poll shared by every reader (null until the first answer) */
export const useLedger = () => useSyncExternalStore(poll.subscribe, poll.get);

/** What you pay for this call, in USD: the one number the headline and the footer both show (null: not known yet) */
export const paidOf = (l: Ledger | null) => (l?.summary.paid ? l.summary.paid.cost_usd : null);
