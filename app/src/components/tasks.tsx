// Handoffs in flight, above the orb, as one quiet pill (10 Dec test: three full rows were a bit too busy): the faces
// of whoever holds work and one lead line ("Alpha working · +2"); hovering or focusing it opens the full list. The crew
// orbs already show each agent's state, so the pill only says how much is in flight. A finished task leaves after 15 s
// (its answer is in the chat); a bench invite (quiet ideas while someone presents) never shows here.
import { CheckIcon, CircleNotchIcon, HourglassIcon, WarningIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Stay } from "@/components/motion";
import { Avatar } from "@/components/primitives";
import { doAction } from "@/lib/api";
import { showToast } from "@/lib/toast";
import { taskHeadline } from "@/lib/crew";
import { getRoster, nameOf } from "@/lib/roster";
import { useStore } from "@/lib/store";
import type { Task } from "@/lib/types";
import { cn } from "@/lib/utils";
import { focusArtifact, showPanel } from "@/lib/view";

const OPEN = new Set(["queued", "accepted", "working"]);
const KEEP_DONE_MS = 15_000;

// a named agent works its own tasks as a job: the chip shows that agent; a director task a job took over says so
const named = (t: Task) => getRoster().some((m) => m.id === t.to && m.kind === "agent" && m.mode !== "director");
const ownerId = (t: Task) => (t.owner?.startsWith("job:") ? (named(t) ? t.to : null) : t.owner || t.to);
const owner = (t: Task) => { const id = ownerId(t); return id ? nameOf(id) : "Background job"; };
const since = (iso: string | undefined, now: number) => {
  const s = Math.max(0, Math.round((now - Date.parse(iso || "")) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m`;
};
const label: Record<string, string> = { queued: "waiting", accepted: "on it", working: "working", delivered: "delivered", failed: "failed" };

/** `icon` (B279 review): the top bar's quiet way in while the orbs show (they wear each agent's status): a spinner and
 *  how many are in flight, the same list and Cancel on hover or focus. */
export function TaskStrip({ compact, icon }: { compact?: boolean; icon?: boolean }) {
  const tasks = useStore((s) => s.tasks);
  const [now, setNow] = useState(Date.now());
  const shown = tasks.filter((t) => !t.bench && (OPEN.has(t.status) || ((t.status === "delivered" || t.status === "failed") && now - Date.parse(t.updated || t.created) < KEEP_DONE_MS))).slice(-6);
  useEffect(() => {
    if (!shown.length) return;
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, [shown.length]);
  return <Stay show={shown.length > 0} className="m-drop">{shown.length > 0 && <Strip shown={shown} now={now} compact={compact} icon={icon} />}</Stay>;
}

function Strip({ shown, now, compact, icon }: { shown: Task[]; now: number; compact?: boolean; icon?: boolean }) {
  // the lead: a failure first, then the oldest open task, then the latest finished one
  const open = shown.filter((t) => OPEN.has(t.status));
  const lead = shown.find((t) => t.status === "failed") ?? open[0] ?? shown[shown.length - 1];
  const more = shown.length - 1;
  const faces = [...new Set(shown.map(ownerId).filter((x): x is string => !!x))].slice(0, 3); // a background job has no face
  const failed = lead.status === "failed";
  const Icon = failed ? WarningIcon : open.length ? CircleNotchIcon : CheckIcon;
  return (
    <div className={cn("group/tasks pointer-events-auto relative flex flex-col", icon ? "items-end" : "items-center")} data-task-list={icon ? "icon" : "pill"}>
      {icon ? (
        <button
          type="button"
          aria-label={`${shown.length} task${shown.length > 1 ? "s" : ""}: ${owner(lead)} ${label[lead.status] ?? lead.status}. Hover for the list and Cancel`}
          title={`${owner(lead)} ${label[lead.status] ?? lead.status}${more > 0 ? ` · +${more}` : ""}`}
          className={cn("flex h-7 items-center gap-1 rounded-full px-2 text-[12px] tabular-nums text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring", failed && "text-destructive")}
        >
          <Icon size={12} weight="bold" className={cn("shrink-0", open.length && !failed && "animate-spin motion-reduce:animate-none")} />
          {shown.length}
        </button>
      ) : (
      <button
        type="button"
        aria-label={`${shown.length} task${shown.length > 1 ? "s" : ""}: ${owner(lead)} ${label[lead.status] ?? lead.status}`}
        className={cn(
          "flex h-7 items-center gap-2 rounded-full border border-foreground/[0.07] bg-background/60 pr-3", faces.length ? "pl-1.5" : "pl-2.5", " text-[12px] text-muted-foreground backdrop-blur transition-colors hover:text-foreground",
          failed && "border-destructive/40 text-destructive",
        )}
      >
        <span className="flex -space-x-1.5">
          {faces.map((id) => <span key={id} className="rounded-full ring-2 ring-background"><Avatar who={id} size={18} /></span>)}
        </span>
        <Icon size={11} weight="bold" className={cn("shrink-0", open.length && !failed && "animate-spin motion-reduce:animate-none")} />
        <span className="whitespace-nowrap">
          <span className="font-medium text-foreground/85">{owner(lead)}</span> {label[lead.status] ?? lead.status}
          {more > 0 && <span className="text-muted-foreground/70"> · +{more}</span>}
        </span>
      </button>
      )}
      {/* the full list, on hover or keyboard focus */}
      <div className={cn(icon && "right-0", "invisible absolute top-full z-30 mt-1.5 flex w-max max-w-[34rem] flex-col gap-1 rounded-2xl border bg-popover/95 p-1.5 opacity-0 shadow-[0_18px_50px_-18px_rgb(0_0_0/0.6)] backdrop-blur-xl transition-[opacity,visibility,translate] duration-150 -translate-y-1 group-hover/tasks:translate-y-0 group-focus-within/tasks:translate-y-0 group-focus-within/tasks:visible group-focus-within/tasks:opacity-100 group-hover/tasks:visible group-hover/tasks:opacity-100", compact && "max-w-[22rem]")}>
        {shown.map((t) => {
          const done = t.status === "delivered";
          const bad = t.status === "failed";
          const art = t.artifact?.id;
          const RowIcon = done ? CheckIcon : bad ? WarningIcon : t.status === "queued" ? HourglassIcon : CircleNotchIcon;
          return (
            <div key={t.id} className="group/row flex max-w-full items-center">
            <button
              type="button"
              disabled={!art && !t.result}
              onClick={() => (art ? focusArtifact(art) : t.result && showPanel("chat"))}
              title={`${taskHeadline(t)}${t.note ? `\n${t.note}` : ""}${t.result ? `\n\n${t.result}` : ""}`}
              className={cn("flex h-7 max-w-full items-center gap-2 rounded-xl px-2 text-[12.5px]", art || t.result ? "cursor-pointer hover:bg-muted" : "cursor-default", bad && "text-destructive")}
            >
              <RowIcon size={12} weight={done ? "bold" : "regular"} className={cn("shrink-0", !done && !bad && t.status !== "queued" && "animate-spin motion-reduce:animate-none")} />
              {ownerId(t) && <Avatar who={ownerId(t)!} size={16} />}
              <span className="shrink-0 font-medium">{owner(t)}</span>
              <span className="truncate text-muted-foreground">{taskHeadline(t)}</span>
              <span className="max-w-[11rem] shrink-0 truncate font-mono text-[11px] tabular-nums text-muted-foreground/80">
                {done && art ? `${art} v${t.artifact!.version}` : `${label[t.status] ?? t.status} · ${since(t.created, now)}`}
              </span>
            </button>
            {/* B245: a task sent by mistake (or twice) is cancelled here: its job stops and nothing more is said for it */}
            {OPEN.has(t.status) && (
              <button
                type="button"
                aria-label={`Cancel ${owner(t)}'s task`}
                title="Cancel this task"
                onClick={() => void doAction("task.cancel", { id: t.id }).catch((e) => showToast({ tone: "error", text: `Could not cancel: ${(e as Error).message}` }))}
                className="ml-0.5 grid size-6 shrink-0 place-items-center rounded-lg text-muted-foreground/70 opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100"
              >
                <XIcon size={11} weight="bold" />
              </button>
            )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
