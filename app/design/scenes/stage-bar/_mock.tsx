// Proposals for the foot of the stage (Nic, 15 Dec, testing a live room: "this looks too busy / unclear yet - we should
// have one bar"). Today three things stack there: the canvas tab's address pill, the tour bar and a view proposal toast.
// Static mocks, not the app's components: a small room (top bar, stage, canvas) and, at the stage's foot, one bar per
// option. The pills copy the real look (walkthrough.tsx, stage-dock.tsx, toast.tsx): rounded-full, a faint border,
// bg-background/90 with a blur, 12px muted text, size-6 round icon buttons.
import {
  ArrowClockwiseIcon, ArrowLeftIcon, ArrowSquareOutIcon, BrowserIcon, CaretDownIcon, CaretLeftIcon, CaretRightIcon, CheckIcon,
  ColumnsIcon, CopyIcon, DotsThreeIcon, FileHtmlIcon, FileTextIcon, MicrophoneIcon, PauseIcon, PencilSimpleIcon, PhoneXIcon, PlayIcon, SidebarSimpleIcon, StopIcon, XIcon,
} from "@phosphor-icons/react";
import { useEffect, useState, type ReactNode } from "react";
import { Presence } from "@/components/presence";
import type { Member } from "@/lib/roster";

export function cn(...c: (string | false | null | undefined)[]) { return c.filter(Boolean).join(" "); }

/** the frame's theme, as Marver sets it on the root */
export function useTheme(): "dark" | "light" {
  const get = (): "dark" | "light" => { const r = document.documentElement; const t = r.dataset.theme || r.style.colorScheme || (r.classList.contains("dark") ? "dark" : ""); return (t ? t.includes("dark") : matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light"; };
  const [t, set] = useState<"dark" | "light">(get);
  useEffect(() => { const o = new MutationObserver(() => set(get())); o.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] }); return () => o.disconnect(); }, []);
  return t;
}

const agent = (id: string, name: string, color: string, avatar: string): Member => ({ id, kind: "agent", name, color, avatar });
export const CONN = agent("director", "Conn", "#8B93A7", "orb");
export const WEDDING = agent("wedding", "Wedding", "#3F62FF", "orb");
export const CLAUDE = agent("claude", "Claude", "#E07A55", "logo:claude");
export const NEON = agent("neon", "Neon", "#9A7BFF", "orb");

/** a member's orb at pill size: the same glass as the top bar */
export function Orb({ m, size = 18, doing }: { m: Member; size?: number; doing?: "rest" | "speaking" | "needs" | "writing" | "thinking" }) {
  const theme = useTheme();
  return <span className="grid shrink-0 place-items-center" style={{ width: size, height: size }}><Presence m={m} size={size} orb={Math.round(size * 0.92)} doing={doing} theme={theme} mark={m.id === "director" ? "conn" : undefined} /></span>;
}

/* ------------------------------------------------------------------ the parts of a bar */

export const PILL = "pointer-events-auto flex items-center whitespace-nowrap rounded-full border bg-background/90 text-[12px] text-muted-foreground shadow-sm backdrop-blur";
export const BTN = "grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground";
export function Btn({ children, label, on }: { children: ReactNode; label: string; on?: boolean }) {
  return <button type="button" aria-label={label} title={label} className={cn(BTN, on && "bg-muted text-foreground")}>{children}</button>;
}
export function Sep({ className }: { className?: string }) { return <span aria-hidden className={cn("mx-1 h-4 w-px shrink-0 bg-border", className)} />; }

export const TOUR = { title: "The wedding site", at: "step 2 of 7", extra: "an answer", status: "waiting for you" };
export const ADDRESS = { host: "localhost:4809", full: "localhost:4809/#/b/site-artsy?f=home-hero", page: "site-artsy" };
export const PROPOSAL = { verb: "suggests closing the split", hides: "hides checklist.html", short: "Close the split?" };

/** back / play / next / stop, as the tour bar has them */
export function TourControls({ playing }: { playing?: boolean }) {
  return (
    <span className="flex items-center">
      <Btn label="Previous step"><CaretLeftIcon size={13} /></Btn>
      {playing ? <Btn label="Pause"><PauseIcon size={13} /></Btn> : <Btn label="Continue"><PlayIcon size={13} /></Btn>}
      <Btn label="Next step"><CaretRightIcon size={13} /></Btn>
      <Btn label="End the tour"><StopIcon size={12} /></Btn>
    </span>
  );
}

/** the tour's words: who, what, where, and why it is stopped */
export function TourWords({ short, orb = true }: { short?: boolean; orb?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {orb ? <Orb m={WEDDING} size={18} /> : <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: WEDDING.color }} />}
      {!short && <span className="max-w-[160px] truncate">{TOUR.title}</span>}
      <span className="tabular-nums">{short ? "" : "· "}{TOUR.at}</span>
      <span className="text-foreground">· {TOUR.status}</span>
    </span>
  );
}

/** the seven steps as a thin row of ticks, the current one in the presenter's colour */
export function Steps({ at = 1, n = 7, className }: { at?: number; n?: number; className?: string }) {
  return (
    <span className={cn("flex items-center gap-[3px]", className)} aria-label={`step ${at + 1} of ${n}`}>
      {Array.from({ length: n }, (_, i) => <span key={i} className={cn("h-1 rounded-full", i === at ? "w-4" : "w-2", i < at && "bg-foreground/45", i > at && "bg-foreground/15")} style={i === at ? { backgroundColor: WEDDING.color } : undefined} />)}
    </span>
  );
}

/** Apply, the one strong button a proposal has (toast.tsx's "show" action) */
export function Apply({ label = "Apply", small }: { label?: string; small?: boolean }) {
  return <button type="button" className={cn("shrink-0 rounded-full bg-foreground font-medium text-background", small ? "h-6 px-2.5 text-[11.5px]" : "h-7 px-3 text-[12px]")}>{label}</button>;
}

/** a menu as the app draws them (crew.tsx MENU) */
export function Menu({ items, className, title }: { items: { icon: ReactNode; label: string; hint?: string; on?: boolean }[]; className?: string; title?: ReactNode }) {
  return (
    <div className={cn("w-[260px] rounded-xl border bg-popover p-1 text-popover-foreground shadow-[0_20px_60px_-20px_rgb(0_0_0/0.35)]", className)}>
      {title && <div className="px-2 pb-1.5 pt-1 font-mono text-[11px] leading-tight text-muted-foreground [overflow-wrap:anywhere]">{title}</div>}
      {title && <div className="my-1 h-px bg-border" />}
      {items.map((it, i) =>
        it.label === "-" ? <div key={i} className="my-1 h-px bg-border" /> : (
          <div key={i} className={cn("flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13px]", it.on && "bg-muted")}>
            <span className="grid size-4 place-items-center text-muted-foreground">{it.icon}</span>{it.label}
            {it.hint && <span className="ml-auto text-[11.5px] text-muted-foreground">{it.hint}</span>}
          </div>
        ),
      )}
    </div>
  );
}

/** what the address folds into: everything the URL pill had, in one list */
export const ADDRESS_MENU = [
  { icon: <ArrowLeftIcon size={14} />, label: "Back" },
  { icon: <ArrowClockwiseIcon size={14} />, label: "Reload" },
  { icon: <CopyIcon size={14} />, label: "Copy the address" },
  { icon: <ArrowSquareOutIcon size={14} />, label: "Open in the browser" },
  { icon: <PencilSimpleIcon size={14} />, label: "Type another address" },
];

/* ------------------------------------------------------------------ the room around it */

function Tab({ icon, name, on }: { icon: ReactNode; name: string; on?: boolean }) {
  return <span className={cn("flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px]", on ? "bg-muted text-foreground" : "text-muted-foreground")}>{icon}{name}</span>;
}

function TopBar() {
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 px-4 text-[13px]">
      <Orb m={CONN} size={20} />
      <span className="font-semibold">Conn <span className="font-normal text-muted-foreground">Live</span></span>
      <span className="h-4 w-px bg-border" />
      <span className="flex h-7 items-center gap-1.5 rounded-full bg-muted/70 px-2.5 text-[12px]">
        <span className="flex gap-0.5">{[0, 1, 2, 3, 4].map((i) => <span key={i} className={cn("size-1.5 rounded-full", i < 3 ? "bg-live" : i === 3 ? "bg-voice" : "bg-muted-foreground/40")} />)}</span>
        Now <span className="text-muted-foreground">· 3 of 5 done</span><CaretDownIcon size={10} className="text-muted-foreground" />
      </span>
      <span className="mx-auto flex h-9 items-center gap-2 rounded-full border bg-background/60 py-1 pl-1 pr-1">
        <Orb m={WEDDING} size={26} doing="speaking" />
        <span className="text-[12.5px]">Wedding <span style={{ color: WEDDING.color }}>has the floor</span></span>
        <span className="ml-1 flex gap-1"><Orb m={CLAUDE} size={20} /><Orb m={NEON} size={20} /></span>
        <span className="grid size-7 place-items-center text-live"><MicrophoneIcon size={15} weight="fill" /></span>
        <span className="grid h-7 w-9 place-items-center rounded-full bg-[#f0524b] text-white"><PhoneXIcon size={14} weight="fill" /></span>
      </span>
      <span className="flex items-center gap-1.5 font-mono text-[12px] text-muted-foreground"><span className="size-1.5 rounded-full bg-destructive" />21 min left</span>
    </header>
  );
}

/** a quiet Marver canvas page: the wedding site's home, as the tab shows it */
function WeddingSite({ narrow }: { narrow?: boolean }) {
  return (
    <div className="h-full overflow-hidden bg-[#f6f1ea] text-[#2b2620]">
      <div className="flex items-center justify-between px-8 pt-5 text-[11px] uppercase tracking-[0.2em] text-[#7b6f60]">
        <span>L &amp; O</span>
        {!narrow && <span className="flex gap-6"><span>Our story</span><span>Travel</span><span>Rooms</span><span>RSVP</span></span>}
      </div>
      <div className={cn("px-8", narrow ? "pt-8" : "pt-12")}>
        <div className="font-serif text-[46px] leading-[1.02] tracking-tight">Lina<br />&amp; Omar</div>
        <div className="mt-3 text-[13px] text-[#7b6f60]">12 September 2027 · Kasbah Beldi, Marrakech</div>
      </div>
      <div className="mx-8 mt-6 h-[150px] rounded-md bg-[linear-gradient(120deg,#d9b48f,#b9805a_45%,#8a5a3f)]" />
    </div>
  );
}

function Checklist() {
  const rows = ["Venue deposit", "Hotel block", "Shuttle from RAK", "Menu tasting", "Playlist"];
  return (
    <div className="h-full overflow-hidden bg-white p-6 text-[13px] text-[#1d1d1f]">
      <div className="text-[18px] font-semibold">Checklist</div>
      <ul className="mt-3 space-y-2">{rows.map((r, i) => <li key={r} className="flex items-center gap-2"><span className={cn("grid size-4 place-items-center rounded border", i < 2 && "border-[#1d1d1f] bg-[#1d1d1f] text-white")}>{i < 2 && <CheckIcon size={10} weight="bold" />}</span>{r}</li>)}</ul>
    </div>
  );
}

/** The room, small: top bar, the stage with the canvas (split with the checklist or not), and `bar` at the stage's foot.
 *  `rail`: a bar that takes its own row under the canvas instead of floating over it. */
export function Room({ split, bar, rail, w = 880, h = 470, over }: { split?: boolean; bar?: ReactNode; rail?: ReactNode; w?: number; h?: number; over?: ReactNode }) {
  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border bg-background text-foreground shadow-sm" style={{ width: w, height: h }}>
      <TopBar />
      <div className="mx-2 mb-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border bg-card">
        <div className="flex h-11 shrink-0 items-center gap-0.5 border-b px-1.5">
          <Tab icon={<FileTextIcon size={14} />} name="Brief" />
          <Tab icon={<BrowserIcon size={14} />} name="The wedding site" on />
          {split && <Tab icon={<FileHtmlIcon size={14} />} name="checklist.html" on />}
          <span className="ml-auto flex gap-0.5 text-muted-foreground">
            <span className="grid size-7 place-items-center"><ColumnsIcon size={14} /></span>
            <span className="grid size-7 place-items-center"><SidebarSimpleIcon size={14} /></span>
            <span className="grid size-7 place-items-center"><XIcon size={13} /></span>
          </span>
        </div>
        <div className="relative flex min-h-0 flex-1">
          <div className="min-w-0 flex-1"><WeddingSite narrow={split} /></div>
          {split && <div className="w-[38%] border-l"><Checklist /></div>}
          {bar && <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-3">{bar}</div>}
          {over}
        </div>
        {rail}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ the page */

export function Page({ title, line, children }: { title: string; line: string; children: ReactNode }) {
  return (
    <div className="h-screen w-screen overflow-hidden bg-background text-foreground antialiased">
      <div className="px-14 py-8">
        <h1 className="text-[28px] font-semibold tracking-tight">{title}</h1>
        <p className="mt-1.5 max-w-[1100px] text-[15px] leading-relaxed text-muted-foreground">{line}</p>
        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}

/** one state of the option: what it is, the room, and why */
export function State({ label, children, caption }: { label: string; children: ReactNode; caption?: ReactNode }) {
  return (
    <div className="w-[880px]">
      <div className="mb-2.5 text-[12px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      {children}
      {caption && <p className="mt-3 max-w-[860px] text-[13px] leading-relaxed text-muted-foreground">{caption}</p>}
    </div>
  );
}

/** the bar at its real size, on the stage's own background, with what opens from it */
export function UpClose({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <div className="mb-2 text-[12px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="flex min-h-[64px] items-end rounded-xl border border-dashed bg-muted/30 p-4">{children}</div>
    </div>
  );
}

export { DotsThreeIcon };

/** a proposal folded into a bar: the agent's orb, the ask in a few words, Apply, and a way to say no */
export function ProposalChip({ hides = false }: { hides?: boolean }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-muted py-0.5 pl-0.5 pr-0.5 text-foreground" title={`Claude ${PROPOSAL.verb} (${PROPOSAL.hides})`}>
      <Orb m={CLAUDE} size={20} />
      <span className="text-[12px]">{PROPOSAL.short}</span>
      {hides && <span className="text-[11.5px] text-muted-foreground">hides checklist.html</span>}
      <Apply small />
      <button type="button" aria-label="Not now" title="Not now" className="grid size-6 place-items-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground"><XIcon size={11} /></button>
    </span>
  );
}
