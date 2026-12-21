// The topic map in the top bar: a slim progress row (Now · next · parked · done) that opens a dropdown listing every
// item. Design agenda-redesign (approved 15 Dec): every row is one height (the title and one line, both cut
// with an ellipsis) and never grows; one action on its right that fits its state (Close, Confirm, Start, Resume);
// everything else in its "..." menu; Show details turns the dropdown into the item's page; Close, Rename and Edit
// the outcome edit the row in place. The human marks items through agenda actions. Rows: lib/agenda-rows.ts.
import { ArrowLeftIcon, CaretDownIcon, CheckIcon, CursorTextIcon, DotsThreeIcon, PauseIcon, PencilSimpleIcon, PlusIcon, TextAlignLeftIcon, TrashIcon } from "@phosphor-icons/react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/react/popover";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { addAgendaItem, closeAgendaItem, editOutcome, removeAgendaItem, renameAgendaItem, setAgendaItem, type SaveResult } from "@/lib/agenda";
import { agendaProgress } from "@/lib/agenda-progress";
import { ACTION, MOVES_TO, draftProblem, editBase, editConflict, menuFor, menuLabel, outcomeDraft, outcomeEditArgs, rowState, secondLine, type EditBase, type EditKind, type RowCommand, type RowState } from "@/lib/agenda-rows";
import { confirmOutcome, fmtMin, useClock, type Clock } from "@/lib/meeting";
import { getState, useStore } from "@/lib/store";
import { showToast } from "@/lib/toast";
import type { AgendaItem, AgendaStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { humanView } from "@/lib/view";

function Mark({ status }: { status: AgendaStatus }) {
  if (status === "done")
    return (
      <span className="grid size-4 shrink-0 place-items-center rounded-full bg-live text-background">
        <CheckIcon size={10} weight="bold" />
      </span>
    );
  if (status === "now") return <span className="grid size-4 shrink-0 place-items-center rounded-full ring-[1.5px] ring-voice"><span className="size-2 animate-pulse rounded-full bg-voice" /></span>;
  if (status === "parked")
    return (
      <span className="grid size-4 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
        <PauseIcon size={9} weight="fill" />
      </span>
    );
  return <span className="block size-4 shrink-0 rounded-full border-[1.5px] border-muted-foreground/35" />;
}

/** Esc inside the dropdown backs out of an edit or the details first; only then does it close the dropdown. The
 *  popover asks through this ref (it hears Esc before the row does); the phone's sheet has no popover and asks itself. */
type Back = RefObject<(() => boolean) | null>;
const BackContext = createContext<Back | null>(null);

/** An edit in progress: which row, what kind, and the row as it was when it began (a save checks it against the room). */
type Edit = { id: string; kind: EditKind; base: EditBase };
type Run = (cmd: RowCommand, item: AgendaItem) => void;

// data-no-hotkeys: a letter typed to pick a menu item (M for Make now) never reaches the room's M-to-mute shortcut
const MENU = "z-50 w-56 rounded-xl border bg-popover p-1 text-popover-foreground shadow-[0_20px_60px_-20px_rgb(0_0_0/0.35)] outline-none";
const MENU_ITEM = "flex cursor-default items-center gap-2.5 rounded-lg px-2 outline-none data-[highlighted]:bg-muted data-[disabled]:text-muted-foreground";
// the phone's targets are at least 44 px (docs/contract.md, phone); the row stays 68 px
const TAP = "h-11";

const TOOL_ICON: Partial<Record<RowCommand, ReactNode>> = {
  details: <TextAlignLeftIcon size={15} />,
  rename: <CursorTextIcon size={15} />,
  outcome: <PencilSimpleIcon size={15} />,
  remove: <TrashIcon size={15} />,
};

/** Every menu item has an icon: a move wears the mark of the state it leads to, the rest a Phosphor icon. */
function MenuIcon({ cmd }: { cmd: RowCommand }) {
  const to = MOVES_TO[cmd];
  return <span className={cn("grid size-4 shrink-0 place-items-center", cmd === "remove" ? "text-destructive" : "text-muted-foreground")}>{to ? <Mark status={to} /> : TOOL_ICON[cmd]}</span>;
}

/** The row's "..." menu (and the details page's). Only what makes sense for the state; an observer gets Show details. */
function RowMenu({ item, state, readOnly, big, run, skip, onOpen, focusAfter }: {
  item: AgendaItem; state: RowState; readOnly: boolean; big?: boolean; run: Run; skip?: RowCommand; onOpen?: (open: boolean) => void; focusAfter?: () => HTMLElement | null | undefined;
}) {
  const items = menuFor(state, readOnly).filter((c) => c !== skip);
  const cleaned = items.filter((c, i) => c !== "-" || (i > 0 && i < items.length - 1 && items[i - 1] !== "-"));
  const trigger = useRef<HTMLButtonElement | null>(null);
  if (!cleaned.length) return null;
  return (
    <Menu onOpenChange={(o) => onOpen?.(o)}>
      <MenuTrigger
        ref={trigger}
        aria-label={`More: ${item.title}`}
        data-agenda-menu=""
        className={cn("grid shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted data-[popup-open]:text-foreground", big ? "size-11" : "size-7")}
      >
        <DotsThreeIcon size={18} weight="bold" />
      </MenuTrigger>
      <MenuContent align="end" sideOffset={4} finalFocus={() => focusAfter?.() ?? trigger.current} data-no-hotkeys="" className={MENU}>
        {cleaned.map((c, i) =>
          c === "-" ? (
            <MenuSeparator key={`-${i}`} className="my-1 h-px bg-border" />
          ) : (
            <MenuItem key={c} value={c} onSelect={() => run(c, item)} className={cn(MENU_ITEM, big ? "h-11 text-[15px]" : "h-8 text-[13px]", c === "remove" && "text-destructive")}>
              <MenuIcon cmd={c} />
              {menuLabel(c, state)}
            </MenuItem>
          ),
        )}
      </MenuContent>
    </Menu>
  );
}

/** The one action on the right. Close and Confirm are always there (the room is waiting on them); Start and Resume
 *  wait for the pointer, the keyboard or an open menu where there is a pointer that hovers, so nothing moves when it
 *  passes over the list. Without one (a tablet, a phone) they are always shown: never an invisible button to tap. */
function RowAction({ item, state, readOnly, big, run, shown }: { item: AgendaItem; state: RowState; readOnly: boolean; big?: boolean; run: Run; shown?: boolean }) {
  const a = ACTION[state];
  if (!a) return null;
  if (readOnly) return a.tone === "amber" ? <span className={cn("shrink-0 text-amber-600 dark:text-amber-400", big ? "text-[13.5px]" : "text-[12px]")}>To confirm</span> : null;
  const tone =
    a.tone === "primary" ? "bg-foreground text-background hover:bg-foreground/90"
      : a.tone === "amber" ? "border border-amber-500/50 text-amber-600 hover:bg-amber-500/10 dark:text-amber-400"
        : cn("border border-border text-muted-foreground hover:text-foreground", !shown && "[@media(hover:hover)]:opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100");
  return (
    <button type="button" onClick={() => run(a.cmd, item)} data-agenda-action={a.cmd} className={cn("shrink-0 rounded-md font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring", big ? `${TAP} px-3.5 text-[14px]` : "h-7 px-2.5 text-[12px]", tone)}>
      {a.label}
    </button>
  );
}

/** The field that takes a row's line (or its title, to rename) while it is edited. Enter saves, Esc cancels. */
function EditField({ edit, item, start, big, invalid, inputRef }: { edit: Edit; item: AgendaItem; start: string; big?: boolean; invalid?: string | null; inputRef: RefObject<HTMLInputElement | null> }) {
  // the menu that asked for the edit hands focus back to its trigger as it closes: take it once that is done
  useEffect(() => {
    const id = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, [inputRef]);
  return (
    <input
      ref={inputRef}
      autoFocus
      name="draft"
      defaultValue={edit.kind === "close" ? "" : start}
      aria-label={edit.kind === "rename" ? `New name for ${item.title}` : "Outcome"}
      aria-invalid={invalid ? true : undefined}
      title={invalid ?? undefined}
      data-agenda-edit={edit.kind}
      placeholder={edit.kind === "rename" ? "The topic in a few words" : edit.kind === "outcome" ? "The decision, in a line" : "Outcome: decision, next step, owner"}
      className={cn(
        "block w-full min-w-0 rounded border-0 bg-transparent p-0 text-foreground outline-none ring-1 ring-offset-0 placeholder:text-muted-foreground",
        invalid ? "ring-destructive" : "ring-voice/50",
        edit.kind === "rename" ? (big ? "h-6 text-[16px]" : "h-5 text-[13px]") : big ? "mt-0.5 h-6 text-[16px]" : "mt-0.5 h-5 text-[12px]",
      )}
    />
  );
}

/** One row: always the same height. The mark, the title and one line open the details; the action and "..." sit right. */
function Row({ item, readOnly, big, clock, edit, saving, invalid, run, onSave }: {
  item: AgendaItem; readOnly: boolean; big?: boolean; clock: Clock; edit: Edit | null; saving: boolean; invalid: string | null; run: Run; onSave: (edit: Edit, item: AgendaItem, value: string) => void;
}) {
  const record = useStore((s) => s.meeting?.outcomes?.[item.id]);
  const state = rowState(item, record);
  const [menuOpen, setMenuOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const t = clock.item(item.id);
  const over = !!t.plannedMin && t.spentMs > t.plannedMin * 60_000;
  // v1.9: time on the item is one quiet number on the current row; the rest is on hover
  const timeTitle = t.plannedMin || t.spentMs >= 60_000 ? `${fmtMin(t.spentMs)} min spent${t.plannedMin ? ` of ${t.plannedMin} planned` : ""}` : undefined;
  const line = secondLine(item, state);
  const editing = edit?.id === item.id && !readOnly ? edit : null;
  const start = editing?.kind === "rename" ? item.title : editing?.kind === "outcome" ? outcomeDraft(record, item) : "";
  const muted = state === "done" || state === "confirm" || state === "parked";
  const titleCls = cn("truncate leading-snug", big ? "text-[15px]" : "text-[13px]", muted && "text-muted-foreground");
  const lineCls = cn("truncate leading-snug text-muted-foreground", big ? "text-[13.5px]" : "text-[12px]");
  const time = item.status === "now" && t.plannedMin && !editing ? (
    <span className={cn("shrink-0 font-mono tabular-nums", big ? "text-[13px]" : "text-[11px]", over ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")} data-item-time="">
      {fmtMin(t.spentMs)}/{t.plannedMin}m
    </span>
  ) : null;
  const field = editing ? <EditField edit={editing} item={item} start={start} big={big} invalid={invalid} inputRef={inputRef} /> : null;
  const body = (
    <>
      <Mark status={item.status} />
      <span className="block min-w-0 flex-1">
        {editing?.kind === "rename" ? field : <span className={cn("block", titleCls)} data-agenda-title="">{item.title}</span>}
        {editing && editing.kind !== "rename" ? field : line ? <span className={cn("block", lineCls)} data-agenda-line="">{line}</span> : null}
      </span>
    </>
  );
  const rowCls = cn("group/row relative flex items-center gap-2.5 rounded-lg px-2", big ? "h-[68px]" : "h-[52px]", state === "now" && "bg-voice/[0.07]", !editing && "hover:bg-muted/60", menuOpen && "bg-muted/60", "has-[[data-agenda-open]:focus-visible]:ring-2 has-[[data-agenda-open]:focus-visible]:ring-inset has-[[data-agenda-open]:focus-visible]:ring-ring");
  if (editing)
    return (
      <li title={timeTitle} className={rowCls} data-agenda-item={item.id} data-state={state}>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            if (!saving) onSave(editing, item, String(new FormData(e.currentTarget).get("draft") ?? ""));
          }}
        >
          {body}
          <button type="submit" disabled={saving} className={cn("shrink-0 rounded-md bg-foreground font-medium text-background outline-none hover:bg-foreground/90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60", big ? `${TAP} px-3.5 text-[14px]` : "h-7 px-2.5 text-[12px]")}>
            Done
          </button>
        </form>
      </li>
    );
  return (
    <li title={timeTitle} className={rowCls} data-agenda-item={item.id} data-state={state}>
      <button
        type="button"
        onClick={() => run("details", item)}
        aria-label={`Show details: ${item.title}`}
        data-agenda-open=""
        className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch text-left outline-none"
      >
        {body}
      </button>
      {time}
      <RowAction item={item} state={state} readOnly={readOnly} big={big} run={run} shown={big || menuOpen} />
      <RowMenu item={item} state={state} readOnly={readOnly} big={big} run={run} onOpen={setMenuOpen} focusAfter={() => inputRef.current} />
    </li>
  );
}

/** Details without growing a row: the dropdown becomes the item's page (its outcome and details in full, its action,
 *  its menu), with All topics to go back. A long topic scrolls inside the dropdown; the action row stays in view. */
function Detail({ item, readOnly, big, run, onBack }: { item: AgendaItem; readOnly: boolean; big?: boolean; run: Run; onBack: () => void }) {
  const record = useStore((s) => s.meeting?.outcomes?.[item.id]);
  const state = rowState(item, record);
  const details = item.detail || (item.text !== item.title ? item.text : "");
  const head = "mt-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground first:mt-2";
  return (
    <div className="flex min-h-0 flex-col p-1" data-agenda-detail={item.id}>
      <button type="button" autoFocus onClick={onBack} className={cn("mb-2 flex shrink-0 items-center gap-1.5 self-start rounded px-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring", big ? `${TAP} text-[14px]` : "h-6 text-[12px]")}>
        <ArrowLeftIcon size={13} /> All topics
      </button>
      <div className={cn("flex min-h-0 items-start gap-2.5 px-1 [overflow-wrap:anywhere]", !big && "max-h-[min(55vh,var(--available-height,55vh))] overflow-y-auto")} data-agenda-detail-body="">
        <span className="mt-[3px] flex"><Mark status={item.status} /></span>
        <div className="min-w-0 flex-1">
          <div className={cn("font-medium leading-snug", big ? "text-[17px]" : "text-[15px]")}>{item.title}</div>
          {item.outcome && (
            <>
              <div className={head}>Outcome{state === "confirm" ? <span className="ml-1.5 normal-case tracking-normal text-amber-600 dark:text-amber-400">to confirm</span> : null}</div>
              <p className={cn("mt-0.5 leading-relaxed", big ? "text-[15px]" : "text-[13px]")}>{item.outcome}</p>
            </>
          )}
          {details && (
            <>
              <div className={head}>Details</div>
              <p className={cn("mt-0.5 leading-relaxed text-muted-foreground", big ? "text-[15px]" : "text-[13px]")}>{details}</p>
            </>
          )}
        </div>
      </div>
      <div className="mt-4 flex min-h-9 shrink-0 items-center gap-2 border-t px-1 pt-2">
        <RowAction item={item} state={state} readOnly={readOnly} big={big} run={run} shown />
        <span className="flex-1" />
        <RowMenu item={item} state={state} readOnly={readOnly} big={big} run={run} skip="details" />
      </div>
    </div>
  );
}

export function AgendaRow({ compact }: { compact?: boolean }) {
  const agenda = useStore((s) => s.agenda);
  // B116: the room opens and closes the drawer (the host goes over the agenda with the human, then closes it once it is
  // agreed: view.agenda). The human's own click is a view action like any other (humanView): applied at once, sent in
  // order, and reconciled with the server's answers, so a late push never reopens what he just closed
  const shown = useStore((s) => s.view.agenda === true);
  const observer = useStore((s) => s.control === "other");
  const [local, setLocal] = useState<boolean | null>(null); // an observing tab's own popover, never the room's
  const [mine, setMine] = useState(false); // he opened it himself: the keyboard may go in
  const back: Back = useRef<(() => boolean) | null>(null);
  useEffect(() => { setLocal(null); if (!shown) setMine(false); }, [shown]);
  const open = observer && local !== null ? local : shown;
  const onOpenChange = (next: boolean, details?: { reason?: string; cancel?: () => void }) => {
    // Esc backs out of an edit or the details before it closes the dropdown
    if (!next && details?.reason === "escape-key" && back.current?.()) return details.cancel?.();
    setMine(next);
    if (observer) return setLocal(next);
    humanView("agenda.show", { open: next }, (v) => ({ ...v, agenda: next }), { revisioned: false });
  };
  if (!agenda.length) return null;
  const p = agendaProgress(agenda);
  const now = agenda.find((a) => a.status === "now");
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        aria-label={`Agenda: ${p.full}`}
        title={p.full}
        className="flex h-7 min-w-0 shrink items-center gap-2 rounded-full bg-muted px-2.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:text-foreground"
      >
        <span className="flex shrink-0 items-center gap-[3px]" aria-hidden>
          {/* one dot per topic of this meeting: done, now, to come. Parked topics are not in it */}
          {agenda.filter((a) => a.status !== "parked").map((a) => (
            <span key={a.id} className={cn("h-1.5 w-1.5 rounded-full", a.status === "done" ? "bg-live" : a.status === "now" ? "w-3 bg-voice" : "bg-muted-foreground/45")} />
          ))}
        </span>
        {compact ? (
          <span className="shrink-0 tabular-nums">
            {now ? <span className="font-medium text-foreground">Now</span> : "Agenda"} · {p.short}
          </span>
        ) : now ? (
          <span className="min-w-[4.5rem] max-w-[18rem] truncate" title={now.text}>
            <span className="font-medium text-foreground">{shortLabel(now.title)}</span>
          </span>
        ) : (
          <span className="shrink-0">Agenda</span>
        )}
        {!compact && <span className="shrink-0 tabular-nums">{p.short}</span>}
        <CaretDownIcon size={10} className="shrink-0" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={8} initialFocus={mine ? () => document.querySelector<HTMLElement>("[data-agenda-list]") : "none"} className="z-50 w-[420px] max-w-[calc(100vw-16px)] rounded-2xl border bg-popover p-2 text-popover-foreground shadow-[0_20px_60px_-20px_rgb(0_0_0/0.35)] outline-none">
        <BackContext.Provider value={back}>
          <AgendaList />
        </BackContext.Provider>
      </PopoverContent>
    </Popover>
  );
}

/** The agenda: every item with its status and outcome, and a field to add one (the popover, and the phone's sheet).
 *  On a phone (`big`) the rows are taller, every action is always shown at touch size, and fields do not zoom the page. */
export function AgendaList({ big }: { big?: boolean }) {
  const agenda = useStore((s) => s.agenda);
  const readOnly = useStore((s) => s.control === "other");
  const [draft, setDraft] = useState("");
  const [detail, setDetail] = useState<string | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [saving, setSaving] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [refocus, setRefocus] = useState<string | null>(null); // the row to give the keyboard back to
  const list = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLUListElement>(null);
  const scrolled = useRef(0); // where the list was when the details replaced it
  const clock = useClock();
  const order: AgendaStatus[] = ["now", "next", "parked", "done"];
  const sorted = [...agenda].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
  const shown = detail ? agenda.find((a) => a.id === detail) : undefined;

  const begin = (id: string, kind: EditKind) => {
    const it = getState().agenda.find((a) => a.id === id);
    if (!it) return;
    setDetail(null);
    setInvalid(null);
    setEdit({ id, kind, base: editBase(it, getState().agendaRev) });
  };
  const run: Run = (cmd, item) => {
    if (cmd === "details") return (scrolled.current = rows.current?.scrollTop ?? 0), setEdit(null), setDetail(item.id);
    if (readOnly) return;
    if (cmd === "close" || cmd === "rename" || cmd === "outcome") return begin(item.id, cmd);
    setEdit(null);
    if (cmd === "confirm") return void confirmOutcome(item.id);
    if (cmd === "remove") {
      if (detail === item.id) setDetail(null);
      return void removeAgendaItem(item.id).then((r) => r === "ok" && showToast({ text: `Removed "${item.title}" from the agenda` }));
    }
    void setAgendaItem(item.id, cmd);
  };
  // a save: checked here first (the limits, and whether the room changed the item meanwhile); the field stays, with the
  // human's words in it, until the room has it
  const onSave = async (e: Edit, item: AgendaItem, value: string) => {
    const record = getState().meeting?.outcomes?.[item.id];
    const problem = draftProblem(e.kind, value, record);
    if (problem) return setInvalid(problem), void showToast({ text: problem, tone: "error" });
    const current = getState().agenda.find((a) => a.id === item.id);
    if (editConflict(e.kind, e.base, current)) {
      if (!current) return setEdit(null), void showToast({ text: `"${e.base.title}" was taken off the agenda while you were editing it.`, tone: "error" });
      const what = e.kind === "rename" ? `now reads "${current.title}"` : current.status !== e.base.status ? `is now ${current.status}` : "has a new outcome";
      showToast({ text: `"${current.title}" changed while you were editing: it ${what}. Press Done again to save yours, or Esc to keep it.`, tone: "error" });
      return setEdit({ ...e, base: editBase(current, getState().agendaRev) });
    }
    setInvalid(null);
    setSaving(true);
    let r: SaveResult;
    if (e.kind === "close") r = await closeAgendaItem(item.id, value);
    else if (e.kind === "rename") r = await renameAgendaItem(item.id, value, e.base.rev);
    else {
      const args = outcomeEditArgs(item.id, record, current ?? item, value);
      r = args ? await editOutcome(args) : "ok"; // unchanged: nothing to send, nothing re-closed
    }
    setSaving(false);
    if (r === "ok") return setEdit(null), setRefocus(item.id);
    if (r === "conflict") {
      const now = getState().agenda.find((a) => a.id === item.id);
      showToast({ text: `"${now?.title ?? e.base.title}" changed while you were editing. Check it, then press Done again to save yours, or Esc to keep it.`, tone: "error" });
      if (now) setEdit({ ...e, base: editBase(now, getState().agendaRev) });
    }
  };
  // Esc: an edit first, then the details, then (the popover's own) the dropdown
  const backOut = () => {
    if (edit) return setRefocus(edit.id), setEdit(null), setInvalid(null), true;
    if (detail) return setRefocus(detail), setDetail(null), true;
    return false;
  };
  const back = useContext(BackContext);
  if (back) back.current = backOut;
  // back from an edit or the details: the list is where it was, and the keyboard lands on that row, in view
  useEffect(() => {
    if (!refocus || edit || detail) return;
    if (rows.current && scrolled.current) rows.current.scrollTop = scrolled.current;
    scrolled.current = 0;
    const row = list.current?.querySelector<HTMLElement>(`[data-agenda-item="${CSS.escape(refocus)}"] [data-agenda-open]`);
    row?.focus({ preventScroll: true });
    row?.closest("li")?.scrollIntoView({ block: "nearest" });
    setRefocus(null);
  }, [refocus, edit, detail]);

  return (
    // he opened it himself: the keyboard goes into the list (Tab reaches the first row), with no row lit up for it
    <div
      ref={list}
      tabIndex={-1}
      data-agenda-list=""
      className="outline-none"
      onKeyDown={(e) => {
        if (back || e.key !== "Escape") return;
        // a row's menu already took this Esc: it closes the menu, not the details or the sheet
        if (e.defaultPrevented) return e.stopPropagation();
        if (backOut()) e.stopPropagation();
      }}
    >
      {shown ? (
        <Detail item={shown} readOnly={readOnly} big={big} run={run} onBack={() => (setRefocus(shown.id), setDetail(null))} />
      ) : (
        <>
          <div className={cn("flex items-center justify-between px-2 pb-1 pt-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground", big && "hidden")}>
            <span>Agenda</span>
            <span className="normal-case tabular-nums tracking-normal">{agenda.length ? agendaProgress(agenda).full : null}</span>
          </div>
          {!agenda.length && <div className="px-2 py-3 text-[14px] text-muted-foreground">No agenda yet. Add a topic below, or just talk.</div>}
          <ul ref={rows} className={cn("space-y-0.5 overflow-y-auto", !big && "max-h-[60vh]")}>
            {sorted.map((a) => (
              <Row key={a.id} item={a} readOnly={readOnly} big={big} clock={clock} edit={edit} saving={saving} invalid={edit?.id === a.id ? invalid : null} run={run} onSave={onSave} />
            ))}
          </ul>
          {!readOnly && (
            <form
              className={cn("mt-1 flex items-center gap-2 border-t px-2", big ? "h-14 pt-1" : "h-10 pt-1")}
              onSubmit={(e) => {
                e.preventDefault();
                void addAgendaItem(draft);
                setDraft("");
              }}
            >
              <PlusIcon size={big ? 16 : 14} className="shrink-0 text-muted-foreground" />
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                aria-label="Add a topic"
                placeholder="Add a topic to come back to"
                className={cn("min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground", big ? "h-11 text-[16px]" : "h-7 text-[13px]")}
              />
              {draft.trim() && (
                <button type="button" onClick={() => (void addAgendaItem(draft, "parked"), setDraft(""))} className={cn("rounded-md text-muted-foreground hover:bg-muted hover:text-foreground", big ? "h-11 px-3 text-[14px]" : "px-1.5 py-0.5 text-[11.5px]")}>
                  Park it
                </button>
              )}
            </form>
          )}
        </>
      )}
    </div>
  );
}

// The pill shows a label, not the question (exported for the phone's top bar): the part before the first colon ("Approach: how you...") or the first few words.
export function shortLabel(text: string) {
  const head = text.split(":")[0].trim();
  if (head.length <= 32) return head;
  const words = text.split(/\s+/).slice(0, 5).join(" ");
  return words.length < text.length ? `${words}…` : words;
}
