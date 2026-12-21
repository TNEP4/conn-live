// What the meeting costs (contract v1.11, B52, B91): the usage ledger (usage.jsonl) read through usage.summary, refreshed
// while Telemetry is open (lib/ledger.ts: the same read as the footer's "paid", S23 B313). First what is really paid, as one number, then what each part of it does, in plain words
// (lib/cost-words.ts). Then the agents that run on a subscription: no extra cost, so how much they read and wrote. Work
// on something else during the call is one folded line. Everything for the curious (by agenda topic, the token table, what
// it would cost without the plans) is folded in Details.
import { CaretRightIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { amountWords, cents, minutes, money, partWords, serviceWords } from "@/lib/cost-words";
import { useLedger, type Agg, type Summary } from "@/lib/ledger";
import { fmtTokens } from "@/lib/metrics";
import { memberOf, useIds, useRoster } from "@/lib/roster";
import type { Src } from "@/lib/types";
import { Dot } from "./primitives";

const pct = (n: number) => `${Math.round(n * 100)}%`;
const fresh = (a: Agg) => a.input_uncached + a.cache_write; // input that was not read from a cache
const GRID = "grid grid-cols-[minmax(0,1fr)_56px_64px_56px] items-center gap-2";
const NOTE = "text-[11.5px] leading-relaxed text-muted-foreground";
const NUM = "text-right font-mono tabular-nums";
/** a part's whole cents as shown (S23 B313: the rows add up to the amount above them) */
const centsWords = (c: number, actual: number) => (c > 0 ? money(c / 100) : actual > 0 ? "under 1 cent" : money(0));

function Bar({ share }: { share: number }) {
  return (
    <span className="block h-1 w-full overflow-hidden rounded-full bg-muted">
      <span className="block h-full rounded-full bg-foreground/35 transition-[width] duration-300" style={{ width: `${Math.max(1, Math.min(100, share * 100))}%` }} />
    </span>
  );
}

/** What you really pay for the meeting: one number, then one row per part and what it does */
function Paid({ paid, host }: { paid: NonNullable<Summary["paid"]>; host: string }) {
  const parts = Object.entries(paid.by_service);
  // one number for the whole call (lib/ledger.ts paidOf, the footer's too), and rows in whole cents that add up to it
  const shown = cents(paid.cost_usd, parts.map(([, a]) => a.cost_usd));
  return (
    <div className="mt-2 rounded-xl border px-3.5 py-3" aria-label="What you pay">
      <div className="text-[12px] text-muted-foreground">You pay</div>
      <div className="mt-0.5 flex items-baseline gap-3">
        <span className="font-mono text-[26px] font-medium tabular-nums tracking-tight">{amountWords(paid.cost_usd)}</span>
        {!!paid.per_hour && <span className="text-[13px] text-muted-foreground">about {money(paid.per_hour)} an hour</span>}
      </div>
      {parts.length > 0 && (
        <div className="mt-2.5 space-y-2.5 border-t pt-2.5">
          {parts.map(([k, a], i) => {
            const [name, does] = serviceWords(k, host, a.label);
            return (
              <div key={k} title={`${a.models.join(", ")} · ${a.calls} calls`}>
                <div className="flex items-baseline gap-3 text-[13px]"><span className="min-w-0 flex-1 truncate">{name}</span><span className={`${NUM} shrink-0 text-[12.5px]`}>{centsWords(shown[i], a.cost_usd)}</span></div>
                {does && <div className={NOTE}>{does}</div>}
                <div className="mt-1"><Bar share={paid.cost_usd ? a.cost_usd / paid.cost_usd : 0} /></div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A folded line that opens on click (native details: keyboard and screen readers for free) */
export function Fold({ name, value, children }: { name: string; value?: string; children: ReactNode }) {
  return (
    <details className="m-details group mt-3 rounded-xl border px-3.5 py-2.5">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-[12.5px] outline-none focus-visible:underline [&::-webkit-details-marker]:hidden">
        <CaretRightIcon size={11} className="shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-90" />
        <span className="truncate">{name}</span>
        {value && <span className="ml-auto shrink-0 text-[12px] tabular-nums text-muted-foreground">{value}</span>}
      </summary>
      <div className="space-y-4 pt-2.5">{children}</div>
    </details>
  );
}

/** A small table in the details: what it is, then its rows */
function Table({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="text-[12px] font-medium">{title}</div>
      {note && <div className={NOTE}>{note}</div>}
      <div className="mt-1.5 space-y-1 text-[12px]">{children}</div>
    </div>
  );
}
const Line = ({ name, value }: { name: ReactNode; value: string }) => <div className="flex items-baseline gap-3"><span className="min-w-0 flex-1 truncate">{name}</span><span className={`${NUM} shrink-0`}>{value}</span></div>;

const readWrote = (a: Agg) => `read ${fmtTokens(a.input)}, wrote ${fmtTokens(a.output)}`;

export function RoomCost() {
  const data = useLedger();
  const roster = useRoster();
  const host = memberOf(roster, useIds().host).name;
  if (!data) return <div className="rounded-xl border px-3.5 py-3 text-[12px] text-muted-foreground">Adding up what this meeting costs</div>;
  const s = data.summary, { plan, build } = s;
  const name = (key: string) => {
    const [id, sub] = key.split(" ");
    return <span className="flex min-w-0 items-center gap-2"><Dot who={id as Src} /><span className="truncate">{id === "system" ? "The room itself" : memberOf(roster, id).name || id}{sub ? ", its helpers" : ""}</span></span>;
  };
  const agents = Object.entries(plan?.by_agent || {}).sort((a, b) => b[1].input - a[1].input);
  const topics = Object.entries(s.by_item).sort(([a], [b]) => (a === "none" ? 1 : b === "none" ? -1 : Number(a) - Number(b)));
  const earlier = (data.all.paid?.cost_usd || 0) - (s.paid?.cost_usd || 0);
  return (
    <section aria-label="What this meeting costs">
      <div className="flex items-baseline gap-2">
        <div className="text-[13px] font-medium">What this meeting costs</div>
        <span className="text-[12px] text-muted-foreground">{data.run ? `${minutes(s.hours)} so far` : "not started yet"}</span>
      </div>
      {s.paid && <Paid paid={s.paid} host={host} />}

      {agents.length > 0 && (
        <div className="mt-3 rounded-xl border px-3.5 py-3" aria-label="Included in your plans">
          <div className="flex items-baseline gap-3 text-[13px]"><span className="min-w-0 flex-1 truncate">Included in your plans</span><span className="shrink-0 text-[12px] text-muted-foreground">no extra cost</span></div>
          <div className={NOTE}>These agents run on your Claude, Codex or Antigravity subscription. What counts there is how much they read and write, in tokens (pieces of words).</div>
          <div className="mt-2 space-y-1.5 text-[12.5px]">
            {agents.map(([k, a]) => <div key={k} className="flex items-baseline gap-3"><span className="min-w-0 flex-1">{name(k)}</span><span className="shrink-0 tabular-nums text-muted-foreground">{readWrote(a)}</span></div>)}
          </div>
        </div>
      )}

      {build && build.calls > 0 && (
        <Fold name="Other work during the call" value={build.paid_usd ? money(build.paid_usd) : "no extra cost"}>
          <div className={NOTE}>Jobs the agents did at the same time that are not part of this meeting, like fixing the app. They are not in the amount above.</div>
          <div className="space-y-1 text-[12px]">{Object.entries(build.by_task || {}).map(([k, a]) => <Line key={k} name={k} value={readWrote(a)} />)}</div>
        </Fold>
      )}

      <Fold name="Details">
        {topics.length > 0 && <Table title="What you paid, by agenda topic">{topics.map(([k, a]) => <Line key={k} name={k === "none" ? "Before and between topics" : `${k}. ${a.title || `Topic ${k}`}`} value={money(a.paid_usd || 0)} />)}</Table>}
        {agents.length > 0 && (
          <Table title="Tokens, for each agent on a plan" note="Reused: text it had read before and did not have to read again in full.">
            <div className={`${GRID} text-[11px] text-muted-foreground`}><span /><span className="text-right">New</span><span className="text-right">Reused</span><span className="text-right">Written</span></div>
            {agents.map(([k, a]) => <div key={k} className={GRID} title={`${pct(a.cached_share)} reused, ${a.calls} calls`}>{name(k)}<span className={NUM}>{fmtTokens(fresh(a))}</span><span className={`${NUM} text-muted-foreground`}>{fmtTokens(a.input_cached)}</span><span className={NUM}>{fmtTokens(a.output)}</span></div>)}
          </Table>
        )}
        <Table title="Without your plans" note="What everything above would cost if every agent were paid by use, at the public prices. You do not pay this.">
          {Object.entries(s.by_component).map(([k, a]) => <Line key={k} name={partWords(k, host)} value={money(a.cost_usd)} />)}
          <div className="border-t pt-1 font-medium"><Line name="Together" value={money(s.total.cost_usd)} /></div>
        </Table>
        <div className={NOTE}>
          {earlier > 0.005 ? `Earlier calls in this room: ${money(earlier)}. ` : ""}
          {s.audit.error_count ? `${s.audit.error_count} calls failed and were logged. ` : ""}
          {data.harvested_at ? `Counted at ${new Date(data.harvested_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : ""}
        </div>
      </Fold>
    </section>
  );
}
