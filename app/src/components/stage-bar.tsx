// The stage bar (design board stage-bar, option B, 15 Dec: the old bars looked too busy, so one bar). Three
// things used to float at the foot of the stage and stack: a web tab's address pill (bottom right), the walkthrough bar
// (bottom centre) and the view proposal toast. Now one bar, one line (two on a narrow stage), filled by weight (lib/stage-bar.ts):
//   a proposal: a chip with the agent's orb, the ask in a few words, Apply and Not now (its sentence is the tooltip);
//   the tour: who presents, where it is, back / pause / next / stop (walkthrough.tsx);
//   the page (a web tab or a local app): its host and page, only when no tour runs. Back, Reload, Copy the address, Open
//   in the browser and Type another address sit behind the "..." at the bar's end, tour or not.
// Each pane of the stage keeps its own pill for the rest (version, comments, a split's Swap and Close: stage-dock.tsx);
// a pane whose page is in the bar keeps only what the stage adds to it.
import { ArrowClockwiseIcon, ArrowLeftIcon, ArrowSquareOutIcon, CircleNotchIcon, CopyIcon, DotsThreeIcon, PencilSimpleIcon, XIcon } from "@phosphor-icons/react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { createContext, useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { doAction } from "@/lib/api";
import { renderKind } from "@/lib/artifact-kind";
import { STAGE_BAR, TOUR_DOCK } from "@/lib/dock";
import { copyLink, normalizeTyped, openInBrowser } from "@/lib/links";
import { acceptProposal, dismissProposal, setBar, usePageControls, useProposal, type Proposal } from "@/lib/proposal";
import { memberOf, useRoster } from "@/lib/roster";
import { addressParts, barParts, dividerBefore, revealOnHover } from "@/lib/stage-bar";
import { useStore } from "@/lib/store";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Stay } from "./motion";
import { Tip } from "./primitives";
import { BAR_BTN, BarOrb } from "./stage-dock";
import { TourControls, TourWords } from "./walkthrough";

/** the artifact whose address is in the stage bar: its pane keeps no address pill of its own */
export const PageInBar = createContext<string | null>(null);

/** a web tab or a local app: what has an address the bar can hold */
export const isBarPage = (a: Artifact | null | undefined): a is Artifact => !!a && !a.id.startsWith("job:") && (renderKind(a) === "app" || (renderKind(a) === "url" && /\.url$/i.test(a.id)));
/** a web tab takes another address; a local app registered by the room keeps its own */
const editable = (a: Artifact) => /\.url$/i.test(a.id);

function Sep({ className, inside }: { className?: string; inside?: boolean }) {
  // on a narrow stage the bar wraps its parts onto a second line: a separator that leads a part would start a line
  // there; one `inside` a part never does
  return <span aria-hidden className={cn("mx-1 h-4 w-px shrink-0 bg-border", !inside && "@max-[480px]/bar:hidden", className)} />;
}

/** One part of the bar: it wraps as a whole, and only its words give way (review P1: never a button). */
function Part({ children, className, ...rest }: { children: ReactNode; className?: string } & HTMLAttributes<HTMLSpanElement>) {
  return <span {...rest} className={cn("flex min-w-0 max-w-full items-center", className)}>{children}</span>;
}

/** The bar at the foot of the stage (or of the phone's stage sheet). `page`: the web tab or local app on show; `tour`:
 *  this bar carries the walkthrough; `lift`: px above its usual place (a bare board's own pill is there); `active`: it is
 *  on screen, so a proposal comes here rather than to the toast row; `takeOver`: how a watching tab takes the room, for
 *  a proposal it cannot apply yet (the phone's sheet covers the strip that says so); `onHeight`: its height, 0 hidden,
 *  for the pills that ride above it; `docked` (B340): a walkthrough runs and the stage keeps a band for the bar at its
 *  bottom edge (lib/dock.ts tourBand): it sits in it, low, over no content. On a narrow stage it wraps: the tour on one line, the proposal and the ... on the
 *  next; the words shrink first, the buttons never. */
export function StageBar({ page, tour = true, lift = 0, active = true, docked = false, takeOver, onHeight }: { page?: Artifact | null; tour?: boolean; lift?: number; active?: boolean; docked?: boolean; takeOver?: () => Promise<void>; onHeight?: (h: number) => void }) {
  const walk = useStore((s) => s.walkthrough);
  const w = tour ? walk : null;
  const proposal = useProposal();
  const [editing, setEditing] = useState(false);
  const nav = useAddress(page ?? null);
  useEffect(() => setEditing(false), [page?.id]);
  const parts = barParts({ tour: !!w, page: !!page, proposal: !!proposal });
  const shown = !!parts || (editing && !!page);
  // B279: a bar with only the tour on it shows while the pointer is over the stage (the pane, a canvas in it), or a
  // keyboard focus is in it (review P3: a mouse click's focus does not keep it); it fades in and out. A touch screen has no hover: it always shows there
  const hover = revealOnHover(parts) && !editing;
  // its height, for the caption and the pills above it: one line, two when a narrow stage wraps it
  const bar = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!shown || !el) return setHeight(0);
    const measure = () => setHeight(Math.round(el.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shown]);
  const report = useRef(onHeight);
  report.current = onHeight;
  useEffect(() => report.current?.(shown ? height || STAGE_BAR.height : 0), [shown, height]);
  const key = useRef(Symbol("stage-bar"));
  useEffect(() => {
    if (!active) return;
    const k = key.current;
    setBar(k, shown ? height || STAGE_BAR.height : 0);
  }, [active, shown, height]);
  useEffect(() => {
    if (!active) return;
    const k = key.current;
    return () => setBar(k, null);
  }, [active]);
  const roster = useRoster();
  const who = w ? memberOf(roster, w.by).name : null;
  const edit = () => (nav.setError(null), setEditing(true));
  const menu = page && <PageMenu a={page} nav={nav} onEdit={edit} />;
  // the proposal and the ... wrap together: on a narrow stage they share the second line, the ask shrinking first
  // B228: its divider only when something is before it (the address being typed counts)
  const chip = (withMenu: boolean, lead: boolean) =>
    proposal && (
      <Part key={`proposal:${proposal.id}`}>
        {lead && <Sep />}
        {/* keyed by the proposal: a newer one never inherits a press meant for the one before (review P2) */}
        <ProposalChip key={proposal.id} p={proposal} takeOver={takeOver} />
        {withMenu && menu && (
          <>
            {w && nav.error && <NavError text={nav.error} />}
            <Sep inside />
            {menu}
          </>
        )}
      </Part>
    );
  return (
    <Stay show={shown} className="m-rise pointer-events-none absolute inset-x-0 z-20 flex justify-center px-3 @container/bar" style={{ bottom: docked ? TOUR_DOCK.gap : STAGE_BAR.bottom + lift }} data-docked={docked ? "" : undefined}>
      {/* B279: the fade is the wrapper's own, so the bar's entrance (Stay) and its fade never fight over one opacity */}
      <div data-reveal={hover ? "hover" : undefined} className={cn("flex min-w-0 max-w-full justify-center", hover && "opacity-0 transition-opacity duration-300 ease-out [&:has(:focus-visible)]:opacity-100 group-hover/stage:opacity-100 pointer-coarse:opacity-100 motion-reduce:transition-none")}>
      <div
        ref={bar}
        role="toolbar"
        aria-label={who ? `${who}'s walkthrough` : page ? "The page on the stage" : "A suggestion"}
        data-stage-bar=""
        className="pointer-events-auto flex min-w-0 max-w-full flex-wrap items-center justify-center gap-x-1 gap-y-1 whitespace-nowrap rounded-[19px] border bg-background/95 py-1 pl-1.5 pr-1 text-[12px] text-muted-foreground shadow-sm backdrop-blur pointer-coarse:rounded-[23px]"
      >
        {editing && page ? (
          <>
            <AddressForm a={page} nav={nav} onDone={() => setEditing(false)} />
            {/* a proposal that lands while the address is typed stays in sight (review P2) */}
            {chip(false, true)}
          </>
        ) : (
          parts?.map((part) => {
            if (part === "tour" && w)
              return (
                <Part key={part}>
                  <TourWords w={w} />
                  <Sep inside className="ml-1.5" />
                  <TourControls w={w} />
                </Part>
              );
            if (part === "address" && page)
              return (
                <Part key={part} className="shrink">
                  <Address a={page} yields={!!proposal} onEdit={edit} />
                  {nav.error && <NavError text={nav.error} />}
                </Part>
              );
            if (part === "proposal") return chip(true, dividerBefore(parts, part));
            if (part === "more" && page && !proposal)
              return (
                <Part key={part}>
                  {w && nav.error && <NavError text={nav.error} />}
                  {dividerBefore(parts, part) && <Sep />}
                  {menu}
                </Part>
              );
            return null;
          })
        )}
      </div>
      </div>
    </Stay>
  );
}

/** Back that did not work says why, in the bar (review P3); the entry it tried stays for another go */
function NavError({ text }: { text: string }) {
  return (
    <span role="alert" title={text} className="min-w-0 max-w-[240px] truncate px-1 text-[11.5px] text-destructive">
      {text}
    </span>
  );
}

/* ------------------------------------------------------------------ the proposal */

const WATCHING = "This tab is watching. Take over to apply it";

/** a proposal folded into the bar: the agent's orb, the ask in a few words, Apply and a way to say no. Its full sentence
 *  (what it would hide) is the tooltip, and a screen reader hears it. A tab that is only watching cannot apply it: the
 *  proposal stays and the chip says how to take over (review P2), with the button for it when the bar has one. */
function ProposalChip({ p, takeOver }: { p: Proposal; takeOver?: () => Promise<void> }) {
  const watching = useStore((s) => s.control === "other");
  const [told, setTold] = useState(false);
  const [taking, setTaking] = useState(false);
  useEffect(() => {
    if (!watching) setTold(false);
  }, [watching]);
  const blocked = told && watching;
  const apply = () => {
    if (acceptProposal(p) === "watching") setTold(true);
  };
  const ACTION = "h-6 shrink-0 rounded-full bg-foreground px-2.5 text-[11.5px] font-medium text-background outline-none hover:bg-foreground/90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 pointer-coarse:h-9 pointer-coarse:px-3.5";
  return (
    <span className="flex min-w-0 max-w-full shrink items-center gap-1.5 rounded-full bg-muted py-0.5 pl-0.5 pr-0.5 text-foreground" data-proposal={p.id}>
      <Tip label={blocked ? WATCHING : p.text}>
        <span className="flex min-w-0 shrink items-center gap-1.5" title={blocked ? WATCHING : p.text}>
          <BarOrb id={p.who} size={20} />
          <span className="min-w-0 max-w-[220px] truncate text-[12px]">{blocked ? "Watching: take over to apply" : p.ask}</span>
        </span>
      </Tip>
      <span role="status" aria-live="polite" className="sr-only">{blocked ? WATCHING : p.text}</span>
      {blocked && takeOver ? (
        <button type="button" disabled={taking} onClick={() => (setTaking(true), void takeOver().finally(() => setTaking(false)))} className={ACTION}>
          {taking ? <CircleNotchIcon size={12} className="animate-spin" /> : "Take over"}
        </button>
      ) : (
        <button type="button" aria-label={`${p.label}: ${p.text}`} onClick={apply} className={ACTION}>
          {p.label}
        </button>
      )}
      <button type="button" aria-label="Not now" title="Not now" onClick={() => dismissProposal(p.id)} className={cn(BAR_BTN, "hover:bg-background")}>
        <XIcon size={11} />
      </button>
    </span>
  );
}

/* ------------------------------------------------------------------ the page */

// what each web tab showed before (this tab only): Back steps through it
const backStack = new Map<string, string[]>();

/** Move a web tab to another address (contract v1.5), remembering where it was for Back. One per bar, so an error from
 *  Back (in the ... menu) shows in the bar like one from a typed address. */
export function useAddress(a: Artifact | null) {
  const [error, setError] = useState<string | null>(null);
  const url = a?.url;
  useEffect(() => setError(null), [url]);
  const go = async (to: string, push: boolean) => {
    if (!a || to === a.url) return true;
    try {
      await doAction("artifact.set_url", { name: a.id, url: to });
      if (push) backStack.set(a.id, [...(backStack.get(a.id) ?? []), a.url].slice(-20));
      setError(null);
      return true;
    } catch (e) {
      setError(String((e as Error).message || e).replace(/^\d+ [^:]*: /, ""));
      return false;
    }
  };
  return {
    error,
    setError,
    canGoBack: !!a && (backStack.get(a.id)?.length ?? 0) > 0,
    /** the address before; it leaves the history only once the tab got there */
    goBack: async () => {
      if (!a) return;
      const list = backStack.get(a.id) ?? [];
      const prev = list[list.length - 1];
      if (!prev) return;
      if (await go(prev, false)) backStack.set(a.id, (backStack.get(a.id) ?? []).slice(0, -1));
    },
    /** a typed address: true once the tab moved (or nothing to do) */
    submit: async (text: string) => {
      const to = normalizeTyped(text);
      if (!to) return (setError("Type a web address, like localhost:4807 or example.com"), false);
      return go(to, true);
    },
  };
}
export type AddressNav = ReturnType<typeof useAddress>;

/** the host and the page, quiet; a click on a web tab's types another address. `yields`: a proposal shares the bar, and
 *  on a narrow stage (a phone) the address gives it the room: it stays on top of the "..." menu. */
function Address({ a, yields, onEdit }: { a: Artifact; yields?: boolean; onEdit: () => void }) {
  const loading = usePageControls(a.id)?.loading;
  const { host, page, full } = addressParts(a.url);
  const inner = (
    <>
      {loading ? <CircleNotchIcon size={11} className="shrink-0 animate-spin" /> : <span className="size-1.5 shrink-0 rounded-full bg-live" />}
      <span className="min-w-0 max-w-[220px] truncate text-foreground">{host}</span>
      {/* the host leads, the page follows in the muted ink; both opaque, 4.5:1 or more in both themes (review P2) */}
      {page && <span className="min-w-0 max-w-[180px] shrink-[2] truncate @max-[420px]/bar:hidden">/{page}</span>}
    </>
  );
  const cls = cn("flex h-6 min-w-0 shrink items-center gap-1.5 rounded-full px-1.5 font-mono text-[11.5px] pointer-coarse:h-9", yields && "@max-[480px]/bar:hidden");
  if (!editable(a))
    return (
      <span className={cls} title={a.url} data-testid="address">
        {inner}
      </span>
    );
  return (
    <button type="button" aria-label={`Address: ${full}. Click to type another address`} title={`${a.url}\nClick to type another address`} onClick={onEdit} data-testid="address"
      className={cn(cls, "outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring")}>
      {inner}
    </button>
  );
}

/** Typing another address, in place of the bar's content: Enter moves the tab, Esc (or leaving it) cancels. */
function AddressForm({ a, nav, onDone }: { a: Artifact; nav: AddressNav; onDone: () => void }) {
  const [text, setText] = useState(a.url);
  const { error, setError, submit } = nav;
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const el = input.current;
    el?.focus({ preventScroll: true });
    el?.select();
    // a menu that closes hands focus back to its trigger after this: take it again
    const t = setTimeout(() => document.activeElement !== el && (el?.focus({ preventScroll: true }), el?.select()), 30);
    return () => clearTimeout(t);
  }, []);
  return (
    <form className="flex min-w-0 max-w-full shrink items-center gap-1" onSubmit={(e) => (e.preventDefault(), void submit(text).then((ok) => ok && onDone()))}>
      <input
        ref={input}
        value={text}
        onChange={(e) => (setText(e.target.value), setError(null))}
        onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onDone())}
        onBlur={() => !error && onDone()}
        aria-label="Address"
        aria-invalid={!!error}
        data-testid="address-input"
        spellCheck={false}
        className={cn("h-6 w-[min(440px,calc(100cqw-48px))] min-w-0 max-w-full rounded-full border bg-background px-3 font-mono text-[11.5px] text-foreground outline-none focus:ring-2 focus:ring-ring/40 pointer-coarse:h-9", error && "border-destructive")}
      />
      {error && <span role="alert" className="min-w-0 max-w-[min(240px,40cqw)] shrink truncate px-1 text-[11.5px] text-destructive" title={error}>{error}</span>}
    </form>
  );
}

const MENU = "z-50 w-[260px] rounded-xl border bg-popover p-1 text-popover-foreground shadow-[0_20px_60px_-20px_rgb(0_0_0/0.35)] outline-none";
const MENU_ITEM = "flex h-8 cursor-default items-center gap-2.5 rounded-lg px-2 text-[13px] outline-none data-[highlighted]:bg-muted data-[disabled]:text-muted-foreground data-[disabled]:opacity-60 pointer-coarse:h-11";
const ICON = "grid size-4 shrink-0 place-items-center text-muted-foreground";

/** The "..." at the bar's end: everything the address pill had, in one list, the full address on top. */
function PageMenu({ a, nav, onEdit }: { a: Artifact; nav: AddressNav; onEdit: () => void }) {
  const ctl = usePageControls(a.id);
  const { full } = addressParts(a.url);
  const typing = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Menu>
      <MenuTrigger ref={trigger} aria-label="The page: address, reload, open" title="The page: address, reload, open" data-page-menu="" className={cn(BAR_BTN, "data-[popup-open]:bg-muted data-[popup-open]:text-foreground")}>
        <DotsThreeIcon size={16} weight="bold" />
      </MenuTrigger>
      <MenuContent side="top" align="end" sideOffset={8} className={MENU} finalFocus={() => (typing.current ? null : trigger.current)}>
        <div className="whitespace-normal px-2 pb-1.5 pt-1 font-mono text-[11px] leading-tight text-muted-foreground [overflow-wrap:anywhere]" title={a.url}>{full}</div>
        <MenuSeparator className="my-1 h-px bg-border" />
        {editable(a) && (
          <MenuItem value="back" disabled={!nav.canGoBack} onSelect={() => void nav.goBack()} className={MENU_ITEM}>
            <span className={ICON}><ArrowLeftIcon size={14} /></span> Back
          </MenuItem>
        )}
        {ctl?.reload && (
          <MenuItem value="reload" onSelect={ctl.reload} className={MENU_ITEM}>
            <span className={ICON}><ArrowClockwiseIcon size={14} /></span> Reload
          </MenuItem>
        )}
        <MenuItem value="copy" onSelect={() => void copyLink(a.url)} className={MENU_ITEM}>
          <span className={ICON}><CopyIcon size={14} /></span> Copy the address
        </MenuItem>
        <MenuItem value="open" onSelect={() => openInBrowser(a.url)} className={MENU_ITEM}>
          <span className={ICON}><ArrowSquareOutIcon size={14} /></span> Open in the browser
        </MenuItem>
        {editable(a) && (
          <MenuItem value="type" onSelect={() => ((typing.current = true), onEdit())} className={MENU_ITEM}>
            <span className={ICON}><PencilSimpleIcon size={14} /></span> Type another address
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}
