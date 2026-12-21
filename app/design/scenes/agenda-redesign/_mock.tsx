// A proposal for the agenda dropdown (Nic, 15 Dec: "awkward ... one clear CTA on the right, and then 3 dots with options
// ... it's a bit weird to make the rows grow/collapse"). Static mock, not the app's component: rows of one fixed height,
// one action on the right that depends on the item's state, everything else in a "..." menu, details never grow a row.
import { ArrowLeftIcon, CaretDownIcon, CheckIcon, CursorTextIcon, DotsThreeIcon, PauseIcon, PencilSimpleIcon, PlusIcon, TextAlignLeftIcon, TrashIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";

export type State = "now" | "next" | "parked" | "done" | "confirm";
export type Item = { title: string; line: string; state: State; time?: string; detail?: string };

export const ITEMS: Item[] = [
  { title: "Review wedding website tests", line: "Eight of nine checks passed; the status question went to Wedding.", state: "confirm", detail: "Stop, talk-over, a named request, Fill Window, back, the tour holding, screen context and the compact stage passed. \"What's going on?\" went to Wedding as a tour question instead of being answered from its status." },
  { title: "Rooms page tour", line: "Lodge 7 photos and details widened; six pictures in the row.", state: "done" },
  { title: "Booking flow after the transfer", line: "What a guest sees once the wire has arrived", state: "now", time: "4/10m" },
  { title: "Headlines for the rooms page", line: "Codex's three options", state: "next" },
  { title: "Kasbah Beldi room numbers", line: "Parked until the hotel answers", state: "parked" },
];

export function Mark({ state }: { state: State }) {
  if (state === "done" || state === "confirm")
    return <span className="grid size-4 shrink-0 place-items-center rounded-full bg-live text-background"><CheckIcon size={10} weight="bold" /></span>;
  if (state === "now") return <span className="grid size-4 shrink-0 place-items-center rounded-full ring-[1.5px] ring-voice"><span className="size-2 rounded-full bg-voice" /></span>;
  if (state === "parked") return <span className="grid size-4 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"><PauseIcon size={9} weight="fill" /></span>;
  return <span className="block size-4 shrink-0 rounded-full border-[1.5px] border-muted-foreground/35" />;
}

/** The one action a row offers on its right, by state. Done and confirmed: none (the menu still has the rest). */
export const ACTION: Record<State, { label: string; tone: "primary" | "amber" | "quiet" } | null> = {
  now: { label: "Close", tone: "primary" },
  confirm: { label: "Confirm", tone: "amber" },
  next: { label: "Start", tone: "quiet" },
  parked: { label: "Resume", tone: "quiet" },
  done: null,
};

/** What the "..." menu holds for each state: moves first, then the item itself. */
export const MENU: Record<State, string[]> = {
  now: ["Close with an outcome", "Back to next", "Park", "-", "Show details", "Rename", "Remove"],
  next: ["Make now", "Park", "Close with an outcome", "-", "Show details", "Rename", "Remove"],
  parked: ["Make now", "Back to next", "-", "Show details", "Rename", "Remove"],
  confirm: ["Edit the outcome", "Reopen", "-", "Show details"],
  done: ["Edit the outcome", "Reopen", "-", "Show details"],
};

function Action({ state, hover }: { state: State; hover?: boolean }) {
  const a = ACTION[state];
  if (!a) return null;
  const tone =
    a.tone === "primary" ? "bg-foreground text-background hover:bg-foreground/90"
      : a.tone === "amber" ? "border border-amber-500/50 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10"
        : cn("border border-border text-muted-foreground hover:text-foreground", !hover && "opacity-0 group-hover/row:opacity-100");
  return <button type="button" className={cn("h-7 shrink-0 rounded-md px-2.5 text-[12px] font-medium", tone)}>{a.label}</button>;
}

export function cn(...c: (string | false | undefined)[]) { return c.filter(Boolean).join(" "); }

/** One row: always the same height (two lines, each cut with an ellipsis), the action and the "..." on the right. */
export function Row({ item, hover, menuOpen, closing }: { item: Item; hover?: boolean; menuOpen?: boolean; closing?: boolean }) {
  const muted = item.state === "done" || item.state === "confirm" || item.state === "parked";
  return (
    <li className={cn("group/row relative flex h-[52px] items-center gap-2.5 rounded-lg px-2", item.state === "now" && "bg-voice/[0.07]", hover && "bg-muted/60")}>
      <Mark state={item.state} />
      <div className="min-w-0 flex-1">
        <div className={cn("truncate text-[13px] leading-snug", muted && "text-muted-foreground")}>{item.title}</div>
        {closing ? (
          <input autoFocus readOnly value="Decided: the big number is per night" className="mt-0.5 h-5 w-full rounded border-0 bg-transparent p-0 text-[12px] text-foreground outline-none ring-1 ring-voice/50 ring-offset-0" aria-label="Outcome" />
        ) : (
          <div className="truncate text-[12px] leading-snug text-muted-foreground">{item.line}</div>
        )}
      </div>
      {item.time && !closing && <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{item.time}</span>}
      {closing ? (
        <button type="button" className="h-7 shrink-0 rounded-md bg-foreground px-2.5 text-[12px] font-medium text-background">Done</button>
      ) : (
        <Action state={item.state} hover={hover} />
      )}
      <button type="button" aria-label="More" className={cn("grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground", menuOpen && "bg-muted text-foreground")}>
        <DotsThreeIcon size={18} weight="bold" />
      </button>
      {menuOpen && <Menu state={item.state} />}
    </li>
  );
}

/** Every menu item has an icon. A move wears the mark of the state it leads to, the same mark the row shows
 *  (Nic, 15 Dec: "They should all have icons!" and "the dropdown icons need to be linked to their states icon"). */
const MOVES_TO: Record<string, State> = { "Make now": "now", "Back to next": "next", "Park": "parked", "Close with an outcome": "done", "Reopen": "next" };
const TOOL_ICON: Record<string, ReactNode> = {
  "Show details": <TextAlignLeftIcon size={15} />,
  "Edit the outcome": <PencilSimpleIcon size={15} />,
  "Rename": <CursorTextIcon size={15} />,
  "Remove": <TrashIcon size={15} />,
};
function MenuIcon({ item }: { item: string }) {
  const to = MOVES_TO[item];
  return <span className="grid size-4 shrink-0 place-items-center text-muted-foreground">{to ? <Mark state={to} /> : TOOL_ICON[item]}</span>;
}

function Menu({ state }: { state: State }) {
  return (
    <div className="absolute right-1 top-[46px] z-10 w-56 rounded-lg border bg-popover p-1 text-[13px] shadow-lg">
      {MENU[state].map((m, i) =>
        m === "-" ? <div key={i} className="my-1 h-px bg-border" /> : (
          <div key={i} className={cn("flex items-center gap-2.5 rounded-md px-2 py-1.5", i === 0 && "bg-muted", m === "Remove" && "text-destructive [&>span]:text-destructive")}>
            <MenuIcon item={m} />{m}
          </div>
        ),
      )}
    </div>
  );
}

/** The pill in the top bar, as today. */
export function Pill({ label = "Now", done = 2, all = 5 }: { label?: string; done?: number; all?: number }) {
  return (
    <div className="inline-flex h-9 items-center gap-2 rounded-full bg-muted/70 px-3.5 text-[13px]">
      <span className="flex gap-1">{Array.from({ length: all }, (_, i) => <span key={i} className={cn("size-1.5 rounded-full", i < done ? "bg-live" : i === done ? "bg-voice" : "bg-muted-foreground/40")} />)}</span>
      <span>{label}</span>
      <span className="text-muted-foreground">· {done} of {all} done</span>
      <CaretDownIcon size={12} className="text-muted-foreground" />
    </div>
  );
}

/** The dropdown: a header, the rows, and the add line. `children` replaces the list (details, the drill-in). */
export function Dropdown({ items = ITEMS, hover, menu, closing, children, width = 420 }: { items?: Item[]; hover?: number; menu?: number; closing?: number; children?: ReactNode; width?: number }) {
  return (
    <div className="rounded-xl border bg-popover p-2 shadow-xl" style={{ width }}>
      {children ?? (
        <>
          <div className="flex items-center justify-between px-2 pb-1 pt-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            <span>Agenda</span><span className="normal-case tracking-normal">2 of 5 done</span>
          </div>
          <ul className="space-y-0.5">
            {items.map((it, i) => <Row key={i} item={it} hover={hover === i} menuOpen={menu === i} closing={closing === i} />)}
          </ul>
          <div className="mt-1 flex h-10 items-center gap-2 border-t px-2 pt-1 text-[13px] text-muted-foreground"><PlusIcon size={14} /> Add a topic to come back to</div>
        </>
      )}
    </div>
  );
}

/** Details without growing a row: the dropdown turns into the item's page, with a way back. */
export function Detail({ item }: { item: Item }) {
  return (
    <div className="p-1">
      <div className="flex items-center gap-1.5 pb-2 text-[12px] text-muted-foreground"><ArrowLeftIcon size={13} /> All topics</div>
      <div className="flex items-start gap-2.5 px-1">
        <span className="mt-[3px]"><Mark state={item.state} /></span>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-medium leading-snug">{item.title}</div>
          <div className="mt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Outcome</div>
          <p className="mt-0.5 text-[13px] leading-relaxed">{item.line}</p>
          {item.detail && (<><div className="mt-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Details</div><p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{item.detail}</p></>)}
        </div>
      </div>
      <div className="mt-4 flex items-center gap-2 border-t px-1 pt-2">
        <Action state={item.state} hover />
        <span className="flex-1" />
        <button type="button" className="grid size-7 place-items-center rounded-md text-muted-foreground"><DotsThreeIcon size={18} weight="bold" /></button>
      </div>
    </div>
  );
}

/** A frame's page: a title, a line, then the content laid out on the app's background. */
export function Page({ title, line, children }: { title: string; line: string; children: ReactNode }) {
  return (
    <div className="h-screen w-screen overflow-auto bg-background text-foreground antialiased">
      <div className="px-12 py-10">
        <h1 className="text-[26px] font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 max-w-[860px] text-[14px] text-muted-foreground">{line}</p>
        <div className="mt-8">{children}</div>
      </div>
    </div>
  );
}

export function Caption({ children }: { children: ReactNode }) {
  return <p className="mt-3 max-w-[420px] text-[12.5px] leading-relaxed text-muted-foreground">{children}</p>;
}
