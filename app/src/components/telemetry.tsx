// Telemetry: Stream (one flat accumulating log, virtualised, follows live), Trace (one turn at a time
// from `span` fields), Usage (latency, tokens, context, cost). One source select filters all three.
import { ArrowDownIcon, CaretDownIcon, CaretLeftIcon, CaretRightIcon, CheckIcon, MagnifyingGlassIcon, PauseIcon, PencilSimpleIcon, PlayIcon, XIcon } from "@phosphor-icons/react";
import { Meter, MeterIndicator, MeterTrack } from "@ui-sdk/react/meter";
import { Select, SelectContent, SelectItem, SelectItemIndicator, SelectItemText, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Waterfall, WaterfallBar, WaterfallIndicator, WaterfallRow, WaterfallRowHeader, type WaterfallData } from "@ui-sdk/react/waterfall";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { amountWords } from "@/lib/cost-words";
import { paidOf, useLedger } from "@/lib/ledger";
import { computeUsage, durMs, fmtMs, fmtTokens, fmtUsd, type Usage } from "@/lib/metrics";
import { getIds, memberOf, participantConfig, useIds, useRoster } from "@/lib/roster";
import { getState, setState, useStore } from "@/lib/store";
import type { FermiEvent, Src } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useInk } from "@/lib/ink";
import { setTelemetry } from "@/lib/view";
import { Dot } from "./primitives";
import { Fold, RoomCost } from "./cost";

type Filter = "all" | Src;

const clock = (ts: string) => {
  const d = new Date(ts);
  if (isNaN(+d)) return ts;
  return `${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}.${String(d.getMilliseconds()).padStart(3, "0")}`;
};

/* ------------------------------------------------------------------ source select */

function SourceSelect({ value, onChange, events }: { value: Filter; onChange: (v: Filter) => void; events: FermiEvent[] }) {
  const roster = useRoster();
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: events.length };
    for (const e of events) c[e.src] = (c[e.src] || 0) + 1;
    return c;
  }, [events]);
  // the roster first (in roster order), then tools and system, then any other source seen in the log
  const ids = [...roster.map((m) => m.id), "tool", "system"];
  for (const id of Object.keys(counts)) if (id !== "all" && !ids.includes(id)) ids.push(id);
  const label = (id: string) => (id === "tool" ? "Tools" : id === "system" ? "System" : memberOf(roster, id).name);
  const items = [{ value: "all", label: "All sources" }, ...ids.map((x) => ({ value: x, label: label(x) }))];
  return (
    <Select items={items} value={value} onValueChange={(v) => v && onChange(v as Filter)}>
      <SelectTrigger aria-label="Filter by source" className="flex h-8 items-center gap-2 rounded-lg border bg-background px-2.5 text-[12.5px] hover:bg-muted data-[popup-open]:bg-muted">
        {value === "all" ? <span className="size-1.5 rounded-full bg-foreground/40" /> : <Dot who={value} />}
        <SelectValue />
        <CaretDownIcon size={12} className="text-muted-foreground" />
      </SelectTrigger>
      <SelectContent align="end" className="z-50 min-w-[180px] rounded-xl border bg-popover p-1 text-[13px] text-popover-foreground shadow-xl outline-none">
        {items.map((it) => (
          <SelectItem key={it.value} value={it.value} className="flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 outline-none data-[highlighted]:bg-muted">
            {it.value === "all" ? <span className="size-2 rounded-full bg-foreground/40" /> : <Dot who={it.value} className="size-2" />}
            <SelectItemText className="flex-1">{it.label}</SelectItemText>
            <span className="font-mono text-[11px] text-muted-foreground">{counts[it.value] || 0}</span>
            <SelectItemIndicator className="text-foreground">
              <CheckIcon size={13} weight="bold" />
            </SelectItemIndicator>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/* ------------------------------------------------------------------ stream */

const ROW = 26;
const PAD_BOTTOM = 44;

const StreamRow = memo(function StreamRow({ e, open, onToggle, measure }: { e: FermiEvent; open: boolean; onToggle: () => void; measure?: (h: number) => void }) {
  const roster = useRoster();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !measure || !ref.current) return;
    const el = ref.current;
    const ro = new ResizeObserver(() => measure(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, measure]);
  const fixable = e.tag === "STT" && memberOf(roster, e.src).kind === "human" && !!(e.data as { item_id?: string } | undefined)?.item_id;
  const who = memberOf(roster, e.src);
  const ink = useInk();
  return (
    <div ref={ref} className={cn("border-b border-border/60", open && "bg-muted/50")} style={open ? undefined : { height: ROW }}>
      <div role="button" tabIndex={0} onClick={onToggle} onKeyDown={(k) => (k.key === "Enter" || k.key === " ") && onToggle()} className="grid cursor-default grid-cols-[78px_62px_52px_1fr_auto] items-baseline gap-2 px-4 py-[3px] hover:bg-muted/40">
        <span className="tabular-nums text-muted-foreground/70">{clock(e.ts)}</span>
        <span className={cn("flex items-center gap-1.5 truncate", e.src === "system" && "text-muted-foreground")} style={e.src === "system" ? undefined : { color: ink(who.color) }}>
          <Dot who={e.src} />
          <span className="truncate">{who.name}</span>
        </span>
        <span className="truncate font-medium text-foreground/70">{e.tag}</span>
        <span className={cn("min-w-0 text-foreground/90", open ? "whitespace-pre-wrap break-words" : "truncate")}>{e.text}</span>
        <span className={cn("tabular-nums text-muted-foreground", e.dur === "running" && "text-director")}>{e.dur}</span>
      </div>
      {open && (
        <div className="mx-4 mb-2">
          {e.data !== undefined && <pre className="max-h-[50vh] overflow-auto rounded-lg border bg-background px-3 py-2 text-[11px] leading-[1.6] text-foreground/80">{JSON.stringify(e.data, null, 2)}</pre>}
          {fixable && <CorrectStt e={e} />}
          {e.data === undefined && !fixable && <div className="pb-1 text-[11px] text-muted-foreground">seq {e.seq} · {e.ts}{e.span ? ` · span ${e.span.id}` : ""}</div>}
        </div>
      )}
    </div>
  );
});

function CorrectStt({ e }: { e: FermiEvent }) {
  const itemId = (e.data as { item_id: string }).item_id;
  const corrected = useStore((s) => s.corrected[itemId]);
  const [text, setText] = useState(corrected ?? e.text);
  const [saved, setSaved] = useState(false);
  return (
    <form
      className="mt-2 flex items-center gap-2 font-sans"
      onClick={(ev) => ev.stopPropagation()}
      onSubmit={(ev) => {
        ev.preventDefault();
        const t = text.trim();
        if (!t) return;
        api.correct(itemId, t).then(() => setSaved(true)).catch(() => {});
        setState((s) => ({ corrected: { ...s.corrected, [itemId]: t } }));
      }}
    >
      <PencilSimpleIcon size={13} className="shrink-0 text-muted-foreground" />
      <input value={text} onChange={(ev) => (setText(ev.target.value), setSaved(false))} aria-label="Correct the transcription" className="h-7 min-w-0 flex-1 rounded-md border bg-background px-2 text-[12px] outline-none focus:border-ring" />
      <button type="submit" className="h-7 rounded-md bg-foreground px-2.5 text-[12px] font-medium text-background">
        {saved ? "Corrected" : "Correct"}
      </button>
    </form>
  );
}

function Stream({ rows }: { rows: FermiEvent[] }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(600);
  const [following, setFollowing] = useState(true);
  const [paused, setPaused] = useState(false);
  const [frozen, setFrozen] = useState<FermiEvent[] | null>(null);
  const [seenAt, setSeenAt] = useState(0); // rows.length when the user left the bottom
  const [openSeq, setOpenSeq] = useState<number | null>(null);
  const [openH, setOpenH] = useState(ROW);
  const userScroll = useRef(false);
  const shown = paused && frozen ? frozen : rows;
  const openIdx = openSeq === null ? -1 : shown.findIndex((e) => e.seq === openSeq);
  const extra = openIdx >= 0 ? Math.max(0, openH - ROW) : 0;
  const total = shown.length * ROW + extra;
  const top = Math.max(0, viewH - PAD_BOTTOM - total); // newest at the bottom even when few
  const offset = (i: number) => top + i * ROW + (openIdx >= 0 && i > openIdx ? extra : 0);

  // which rows are in view
  const y0 = scrollTop - top - 200;
  const y1 = scrollTop - top + viewH + 200;
  let first = Math.max(0, Math.floor(y0 / ROW));
  if (openIdx >= 0 && first > openIdx) first = Math.max(openIdx, Math.floor((y0 - extra) / ROW));
  let last = Math.min(shown.length - 1, Math.ceil(y1 / ROW));
  if (openIdx >= 0 && openIdx < last) last = Math.min(shown.length - 1, Math.ceil(y1 / ROW));

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && following && !paused) el.scrollTop = el.scrollHeight;
  }, [shown.length, following, paused, viewH, total]);

  const jump = () => {
    setPaused(false);
    setFrozen(null);
    setFollowing(true);
    requestAnimationFrame(() => {
      const el = scroller.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  };
  const newCount = Math.max(0, rows.length - seenAt);
  const pill = paused ? `Paused${newCount ? ` · ${newCount} new` : ""}` : following ? "Following live" : newCount ? `${newCount} new` : "Jump to live";

  return (
    <div className="relative flex h-full flex-col">
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain font-mono text-[11.5px] leading-[1.65]"
        onWheel={() => (userScroll.current = true)}
        onPointerDown={() => (userScroll.current = true)}
        onKeyDown={() => (userScroll.current = true)}
        onScroll={(ev) => {
          const el = ev.currentTarget;
          setScrollTop(el.scrollTop);
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 6;
          const intended = userScroll.current;
          userScroll.current = false;
          if (atBottom !== following && (atBottom || intended)) {
            setFollowing(atBottom);
            if (!atBottom) setSeenAt(rows.length);
          }
        }}
      >
        <div className="relative" style={{ height: top + total + PAD_BOTTOM }}>
          {shown.slice(first, last + 1).map((e, k) => {
            const i = first + k;
            return (
              <div key={e.seq || `${e.ts}-${i}`} className="absolute inset-x-0" style={{ top: offset(i) }}>
                <StreamRow
                  e={e}
                  open={e.seq === openSeq}
                  onToggle={() => {
                    setOpenSeq((cur) => (cur === e.seq ? null : e.seq));
                    setOpenH(ROW);
                  }}
                  measure={e.seq === openSeq ? setOpenH : undefined}
                />
              </div>
            );
          })}
        </div>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
        <button type="button" onClick={jump} className={cn("pointer-events-auto flex items-center gap-1.5 rounded-full bg-foreground px-3 py-1 text-[11.5px] font-medium text-background shadow-lg", following && !paused && "cursor-default")}>
          <ArrowDownIcon size={12} weight="bold" />
          {pill}
        </button>
      </div>
      <PauseHook paused={paused} onToggle={() => {
        if (paused) jump();
        else {
          setPaused(true);
          setFrozen(rows);
          setSeenAt(rows.length);
        }
      }} />
    </div>
  );
}

// The pause button lives in the telemetry toolbar; it reaches the stream through this tiny bridge.
let pauseBridge: { paused: boolean; toggle: () => void } | null = null;
const pauseListeners = new Set<() => void>();
function PauseHook({ paused, onToggle }: { paused: boolean; onToggle: () => void }) {
  pauseBridge = { paused, toggle: onToggle };
  useLayoutEffect(() => {
    pauseListeners.forEach((l) => l());
  });
  return null;
}
function PauseButton() {
  const [, force] = useState(0);
  useLayoutEffect(() => {
    const l = () => force((n) => n + 1);
    pauseListeners.add(l);
    return () => void pauseListeners.delete(l);
  }, []);
  const paused = pauseBridge?.paused;
  return (
    <button type="button" aria-label={paused ? "Resume stream" : "Pause stream"} title={paused ? "Resume" : "Pause"} onClick={() => pauseBridge?.toggle()} className="grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted">
      {paused ? <PlayIcon size={14} weight="fill" /> : <PauseIcon size={14} weight="fill" />}
    </button>
  );
}

/* ------------------------------------------------------------------ trace */

type TNode = { value: string; label: string; start: number; duration: number; who: Src; children?: TNode[] };

function buildTurns(events: FermiEvent[], filter: Filter, nameOf: (id: string) => string) {
  const spans = new Map<string, { id: string; parent?: string; start: number; end: number; label: string; who: Src; tag: string; order: number }>();
  let order = 0;
  for (const e of events) {
    const sp = e.span;
    if (!sp?.id) continue;
    const start = sp.start ?? 0;
    const end = sp.end ?? start + (durMs(e.dur) ?? 0);
    const cur = spans.get(sp.id);
    if (!cur) spans.set(sp.id, { id: sp.id, parent: sp.parent, start, end, label: e.text, who: e.src, tag: e.tag, order: order++ });
    else {
      cur.start = Math.min(cur.start, start);
      cur.end = Math.max(cur.end, end);
      if (!cur.parent && sp.parent) cur.parent = sp.parent;
    }
  }
  const kids = new Map<string, string[]>();
  const roots: string[] = [];
  for (const s of spans.values()) {
    if (s.parent) {
      if (!kids.has(s.parent)) kids.set(s.parent, []);
      kids.get(s.parent)!.push(s.id);
      if (!spans.has(s.parent) && !roots.includes(s.parent)) roots.push(s.parent);
    } else if (!roots.includes(s.id)) roots.push(s.id);
  }
  const build = (id: string): TNode | null => {
    const s = spans.get(id);
    const children = (kids.get(id) || []).map(build).filter(Boolean) as TNode[];
    children.sort((a, b) => a.start - b.start);
    const keep = filter === "all" || s?.who === filter || children.length > 0;
    if (!keep && s) return null;
    const start = s ? s.start : Math.min(0, ...children.map((c) => c.start));
    const end = Math.max(s ? s.end : 0, ...children.map((c) => c.start + c.duration), start + 1);
    const who = s?.who ?? children[0]?.who ?? "system";
    const label = s ? `${s.tag} ${s.label}`.slice(0, 90) : `${id.replace(/-/, " ")} · ${nameOf(who)}`;
    return { value: id, label, start, duration: Math.max(end - start, 30), who, children: children.length ? children : undefined };
  };
  const turns = roots
    .map(build)
    .filter((t): t is TNode => !!t)
    .sort((a, b) => {
      const n = (v: string) => parseInt(v.replace(/\D+/g, ""), 10) || 0;
      return n(a.value) - n(b.value);
    });
  return turns;
}

const flat = (s: TNode[]): TNode[] => s.flatMap((x) => [x, ...(x.children ? flat(x.children) : [])]);

function Trace({ events, filter }: { events: FermiEvent[]; filter: Filter }) {
  const names = useStore((s) => s.names);
  const roster = useRoster();
  const turns = useMemo(() => buildTurns(events, filter, (id) => memberOf(roster, id).name), [events, filter, roster]);
  const [pick, setPick] = useState<number | null>(null); // null = latest
  if (!turns.length)
    return <div className="grid h-full place-items-center px-6 text-center text-[12.5px] text-muted-foreground">No traced turns yet. Spans appear as the voice agent and the director work.</div>;
  const idx = pick === null ? turns.length - 1 : Math.min(pick, turns.length - 1);
  const turn = turns[idx];
  const rows = flat([turn]);
  const end = turn.start + turn.duration;
  const jobs = rows.filter((r) => /^job/i.test(r.value)).length;
  const say = rows.find((r) => r.who === "voice" && r !== turn);
  const summary = [`${rows.length - 1} spans`, say ? `${names.voice} at ${fmtMs(say.start - turn.start)}` : null, jobs ? `${jobs} brain job${jobs > 1 ? "s" : ""}` : null, fmtMs(turn.duration)].filter(Boolean).join(" · ");
  const expanded = rows.filter((r) => r.children).map((r) => r.value);
  const navBtn = "flex items-center gap-0.5 rounded border px-1.5 hover:bg-muted disabled:opacity-40";
  return (
    <div className="h-full overflow-y-auto px-4 py-3">
      <div className="mb-2 flex items-center gap-2 text-[12px]">
        <span className="font-medium">{turn.value.startsWith("turn-") ? `Turn ${turn.value.slice(5)}` : turn.value}</span>
        <span className="truncate text-muted-foreground">{summary}</span>
        <span className="ml-auto flex shrink-0 gap-1 font-mono text-[11px] text-muted-foreground">
          <button type="button" className={navBtn} disabled={idx === 0} onClick={() => setPick(idx - 1)} aria-label="Previous turn">
            <CaretLeftIcon size={10} />
            {idx > 0 ? turns[idx - 1].value.replace(/^turn-/, "") : ""}
          </button>
          <button type="button" className={navBtn} disabled={idx >= turns.length - 1} onClick={() => setPick(idx + 1 >= turns.length - 1 ? null : idx + 1)} aria-label="Next turn">
            {idx < turns.length - 1 ? turns[idx + 1].value.replace(/^turn-/, "") : "live"}
            <CaretRightIcon size={10} />
          </button>
        </span>
      </div>
      <Waterfall key={`${turn.value}-${rows.length}`} aria-label="Turn trace" items={[turn] as unknown as WaterfallData} range={[turn.start, end]} defaultExpanded={expanded} className="block overflow-hidden rounded-xl border text-[12px]">
        {rows.map((r) => (
          <WaterfallRow key={r.value} value={r.value} className="grid grid-cols-[220px_1fr] items-center border-b last:border-b-0">
            <WaterfallRowHeader className="flex items-center gap-1.5 truncate py-1.5 pr-2 font-mono text-[11.5px] [padding-inline-start:calc(var(--waterfall-level,1)*12px)]" title={r.label}>
              <WaterfallIndicator className="text-muted-foreground" />
              <span className="truncate">{r.label}</span>
            </WaterfallRowHeader>
            <WaterfallBar className={cn("relative h-6 border-l before:absolute before:top-1/2 before:h-3 before:-translate-y-1/2 before:rounded-[3px] before:[inset-inline-start:var(--waterfall-start)] before:[width:max(3px,var(--waterfall-size))] before:bg-(--bar)", r.who === "system" && "before:opacity-50")} style={{ "--bar": memberOf(roster, r.who).color } as React.CSSProperties} />
          </WaterfallRow>
        ))}
      </Waterfall>
      <div className="mt-2 flex justify-between pl-[220px] font-mono text-[10.5px] text-muted-foreground">
        {[0, 1 / 3, 2 / 3, 1].map((f) => (
          <span key={f}>{f === 0 ? "0" : fmtMs(turn.duration * f)}</span>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ usage */

function Metric({ label, value, unit, hint }: { label: string; value: string; unit?: string; hint: string }) {
  return (
    <div className="rounded-xl border px-3 py-2.5">
      <div className="text-[11.5px] text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-mono text-[20px] font-medium tabular-nums tracking-tight">
        {value}
        {unit && <span className="ml-1 text-[11px] font-normal text-muted-foreground">{unit}</span>}
      </div>
      <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{hint}</div>
    </div>
  );
}

const CONTEXT_MAX = 128000;

function UsageView({ u, filter }: { u: Usage; filter: Filter }) {
  const cfg = useStore((s) => s.config);
  const model = useStore((s) => s.model);
  const names = useStore((s) => s.names);
  const ids = useIds();
  const voiceModel = model || (participantConfig(cfg, getIds().host, "voice").model as string | undefined) || "gpt-realtime";
  const rows = [
    { model: voiceModel, who: ids.host as Src, input: fmtTokens(u.rt.input), output: fmtTokens(u.rt.output), usd: fmtUsd(u.voiceUsd) },
    { model: cfg.transcription?.model || "gpt-transcribe", who: "system" as Src, input: `${u.transcribe.minutes.toFixed(1)} min`, output: "", usd: fmtUsd(u.transcribe.usd) },
    ...(u.captions.usd || u.captions.minutes || (cfg.transcription?.live_captions !== false && cfg.transcription?.enabled !== false)
      ? [{ model: `${cfg.transcription?.captions_model || "gpt-live-transcribe"} · live captions`, who: "system" as Src, input: `${u.captions.minutes.toFixed(1)} min`, output: "", usd: fmtUsd(u.captions.usd) }]
      : []),
    ...(u.thin.shadow.turns || u.thin.live.turns
      ? [{ model: `${cfg.host?.thin_brain || "openai1:gpt-6-luna"} · background helper`, who: ids.host as Src, input: `${u.thin.shadow.turns + u.thin.live.turns} turns`, output: "", usd: fmtUsd(u.thin.shadow.usd + u.thin.live.usd) }]
      : []),
    { model: `${cfg.brain?.model ? `claude ${cfg.brain.model}` : "claude"} · ${names.director} jobs`, who: ids.director as Src, input: fmtTokens(u.brain.input), output: fmtTokens(u.brain.output), usd: u.brain.input || u.brain.output ? "plan" : "-" },
  ].filter((r) => filter === "all" || r.who === filter || (filter === ids.human && r.who === "system"));
  const ctx = Math.min(u.context, CONTEXT_MAX);
  return (
    <div className="h-full overflow-y-auto px-4 py-3">
      <RoomCost />
      <Fold name="How fast the voice is, and what each model did">
      <div className="grid grid-cols-2 gap-2">
        <Metric label="Answers after" value={u.rtt === null ? "-" : String(u.rtt)} unit={u.rtt === null ? undefined : "ms"} hint="from your last word to the first sound, the usual of the last 10" />
        <Metric label="Your words appear after" value={u.captionLag === null ? "-" : String(u.captionLag)} unit={u.captionLag === null ? undefined : "ms"} hint="from your last word to the final text, usually" />
        <Metric label="Background jobs" value={String(u.jobs.running)} unit="running" hint={`${u.jobs.done} done${u.jobs.failed ? `, ${u.jobs.failed} failed` : ""}${u.jobs.median !== undefined ? `, median ${fmtMs(u.jobs.median)}` : ""}`} />
        <Metric label="Tokens" value={fmtTokens(u.tokens)} hint={`the voice ${fmtTokens(u.rt.input + u.rt.output)} · ${names.director} ${fmtTokens(u.brain.input + u.brain.output)}`} />
        <div className="rounded-xl border px-3 py-2.5">
          <div className="text-[11.5px] text-muted-foreground">The voice&apos;s memory</div>
          <div className="mt-0.5 font-mono text-[20px] font-medium tabular-nums">
            {fmtTokens(ctx)}
            <span className="ml-1 text-[11px] font-normal text-muted-foreground">/ {fmtTokens(CONTEXT_MAX)}</span>
          </div>
          <Meter value={ctx} max={CONTEXT_MAX} aria-label="Realtime context used" className="mt-2 block">
            <MeterTrack className="block h-1.5 overflow-hidden rounded-full bg-muted">
              <MeterIndicator className="block h-full rounded-full bg-voice" />
            </MeterTrack>
          </Meter>
        </div>
      </div>
      <table className="mt-4 w-full text-[12px]">
        <thead>
          <tr className="text-left text-muted-foreground">
            <th className="pb-1.5 font-normal">Model</th>
            <th className="pb-1.5 text-right font-normal">In</th>
            <th className="pb-1.5 text-right font-normal">Out</th>
            <th className="pb-1.5 text-right font-normal">Cost</th>
          </tr>
        </thead>
        <tbody className="font-mono">
          {rows.map((r) => (
            <tr key={r.model} className="border-t">
              <td className="py-1.5">
                <span className="flex items-center gap-2 font-sans">
                  <Dot who={r.who} />
                  {r.model}
                </span>
              </td>
              <td className="py-1.5 text-right tabular-nums">{r.input}</td>
              <td className="py-1.5 text-right tabular-nums">{r.output}</td>
              <td className="py-1.5 text-right tabular-nums">{r.usd}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </Fold>
    </div>
  );
}

/* ------------------------------------------------------------------ panel */

/** The query box: local while typing, sent as view.telemetry after a short pause. */
function QueryField({ value }: { value: string }) {
  const [q, setQ] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => setQ(value), [value]);
  return (
    <label className="flex h-8 w-[180px] items-center gap-1.5 rounded-lg border bg-background px-2 text-[12.5px] focus-within:border-ring">
      <MagnifyingGlassIcon size={13} className="shrink-0 text-muted-foreground" />
      <input
        value={q}
        aria-label="Filter events"
        placeholder="Filter"
        onChange={(e) => {
          const v = e.target.value;
          setQ(v);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setTelemetry({ query: v }), 350);
        }}
        className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
      />
      {q && (
        <button type="button" aria-label="Clear filter" onClick={() => (setQ(""), setTelemetry({ query: "" }))} className="text-muted-foreground hover:text-foreground">
          <XIcon size={11} />
        </button>
      )}
    </label>
  );
}

export function TelemetryPanel() {
  const events = useStore((s) => s.events);
  const eventTotal = useStore((s) => s.eventTotal);
  const rtUsage = useStore((s) => s.rtUsage);
  const rtt = useStore((s) => s.rtt);
  const captionLag = useStore((s) => s.captionLag);
  const speechMs = useStore((s) => s.speechMs);
  const presence = useStore((s) => s.presence);
  const tv = useStore((s) => s.view.panel.telemetry);
  const roster = useRoster();
  const view = (tv?.view || "stream") as "stream" | "trace" | "usage";
  const filter = (tv?.source || "all") as Filter;
  const query = tv?.query || "";
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((e) => (filter === "all" || e.src === filter) && (!q || `${e.tag} ${e.text} ${memberOf(roster, e.src).name}`.toLowerCase().includes(q)));
  }, [events, filter, query, roster]);
  const usage = useMemo(() => computeUsage(getState(), events), [rtUsage, rtt, captionLag, speechMs, presence, events]); // eslint-disable-line react-hooks/exhaustive-deps
  const paid = paidOf(useLedger()); // S23 B313: the headline's number, from the same read (lib/ledger.ts)
  const sub = "h-7 rounded-md px-2.5 text-[12.5px] text-muted-foreground outline-none hover:text-foreground data-[selected]:bg-background data-[selected]:text-foreground data-[selected]:shadow-[0_0_0_1px_var(--border)]";
  return (
    <Tabs value={view} onValueChange={(v) => v && setTelemetry({ view: v as string })} className="flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <TabsList aria-label="Telemetry views" className="flex gap-0.5 rounded-lg bg-muted p-0.5">
          <TabsTab value="stream" className={sub}>Stream</TabsTab>
          <TabsTab value="trace" className={sub}>Trace</TabsTab>
          <TabsTab value="usage" className={sub}>Usage</TabsTab>
        </TabsList>
        <span className="ml-auto" />
        {view === "stream" && <QueryField value={query} />}
        {view === "stream" && <PauseButton />}
        <SourceSelect value={filter} onChange={(v) => setTelemetry({ source: v })} events={events} />
      </div>
      <TabsPanel value="stream" keepMounted className="min-h-0 flex-1 data-[hidden]:hidden">
        <Stream rows={rows} />
      </TabsPanel>
      <TabsPanel value="trace" className="min-h-0 flex-1">
        {view === "trace" && <Trace events={events} filter={filter} />}
      </TabsPanel>
      <TabsPanel value="usage" className="min-h-0 flex-1">
        {view === "usage" && <UsageView u={usage} filter={filter} />}
      </TabsPanel>
      <div className="flex h-8 shrink-0 items-center gap-3 border-t px-4 font-mono text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="size-1.5 animate-pulse rounded-full bg-live" />
          events.jsonl
        </span>
        <span>{rows.length !== events.length ? `${rows.length} of ${eventTotal}` : eventTotal} events</span>
        {usage.rtt !== null && <span>{usage.rtt}ms rt</span>}
        <span>
          {usage.jobs.running} job{usage.jobs.running === 1 ? "" : "s"}
        </span>
        {paid !== null && <span className="ml-auto" title="What you pay for this meeting. The agents on your subscriptions cost nothing extra: see Usage">{amountWords(paid)} paid</span>}
      </div>
    </Tabs>
  );
}
