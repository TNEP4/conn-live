// Proposals for chat in the room (Nic, 15 Dec: "maybe a different UI for chat? Like a reaction wherever the orb is?!").
// An agent's short line or reaction shows by that agent's orb, not in a side panel; anything long still has the chat
// panel, one click away. Room events (the agenda moving) stop being chat messages from "system": they become one muted
// row with the agenda icon and the actor's name. Static mocks; the orbs are the app's own Presence.
import { CaretDownIcon, ChatCircleTextIcon, GlobeIcon, ListChecksIcon, MicrophoneIcon, PhoneXIcon } from "@phosphor-icons/react";
import type { CSSProperties, ReactNode } from "react";
import { Presence } from "@/components/presence";
import type { Member } from "@/lib/roster";
import { cn, useTheme } from "../stage-bar/_mock";

export { cn, useTheme };

const agent = (id: string, name: string, color: string, avatar: string, kind: Member["kind"] = "agent"): Member => ({ id, kind, name, color, avatar });
export const CONN = agent("conn", "Conn", "#8B93A7", "orb");
export const CLAUDE = agent("director", "Claude", "#E07A55", "logo:claude");
export const WEDDING = agent("wedding", "Wedding", "#3F62FF", "orb");
export const NEON = agent("neon", "Neon", "#9A7BFF", "orb");
export const CREW = [CLAUDE, WEDDING, NEON];

type Doing = "rest" | "speaking" | "needs" | "writing" | "thinking" | "done" | "reading";
export function Orb({ m, size = 22, doing, label, note }: { m: Member; size?: number; doing?: Doing; label?: boolean; note?: string }) {
  const theme = useTheme();
  const big = size > 40;
  return <Presence m={m} size={size} orb={big ? undefined : Math.round(size * 0.92)} doing={doing} theme={theme} mark={m.id === "conn" ? "conn" : undefined} label={label} note={note} />;
}

/* ------------------------------------------------------------------ what shows by an orb */

/** a link, as a chip: what it is and where it goes */
export function LinkChip({ title = "The wedding site", host = "localhost:4809" }: { title?: string; host?: string }) {
  return (
    <span className="mt-1.5 flex max-w-full items-center gap-1.5 rounded-lg border bg-muted/50 py-1 pl-1.5 pr-2 text-[12px]">
      <GlobeIcon size={13} className="shrink-0 text-muted-foreground" />
      <span className="truncate">{title}</span>
      <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{host}</span>
    </span>
  );
}

export function OpenInChat({ more }: { more?: string }) {
  return (
    <span className="mt-2 flex items-center gap-2 border-t pt-1.5 text-[12px]">
      <span className="flex items-center gap-1 font-medium text-foreground"><ChatCircleTextIcon size={13} />Open in chat</span>
      {more && <span className="text-muted-foreground">{more}</span>}
    </span>
  );
}

/** a speech bubble hanging from an orb: its tail points up at it */
export function Bubble({ m, children, w = 280, opacity = 1, timer, tail = "up", className, style }: { m: Member; children: ReactNode; w?: number; opacity?: number; timer?: number; tail?: "up" | "left"; className?: string; style?: CSSProperties }) {
  return (
    <div className={cn("relative rounded-2xl border bg-popover px-3 py-2 text-left text-[13px] leading-snug text-popover-foreground shadow-[0_14px_40px_-16px_rgb(0_0_0/0.45)]", className)} style={{ width: w, opacity, ...style }}>
      <span aria-hidden className={cn("absolute size-2.5 rotate-45 border-l bg-popover", tail === "up" ? "-top-[5px] left-1/2 -translate-x-1/2 border-t" : "-left-[5px] top-4 border-b")} />
      <div className="text-[11.5px] font-semibold" style={{ color: m.color }}>{m.name}</div>
      <div className="mt-0.5">{children}</div>
      {timer !== undefined && <div className="absolute inset-x-3 bottom-1 h-[2px] overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-muted-foreground/40" style={{ width: `${timer * 100}%` }} /></div>}
    </div>
  );
}

/** A room event: one muted line, the agenda's icon where an avatar would be, the one who did it named in the sentence.
 *  Never a chat message from "system". */
export function EventRow({ actor = "Conn", children, className }: { actor?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-center gap-1.5 text-[12px] text-muted-foreground", className)}>
      <ListChecksIcon size={14} className="shrink-0" />
      <span className="min-w-0 truncate"><span className="font-medium text-foreground/80">{actor}</span> {children}</span>
    </div>
  );
}

/** the reaction an agent sends: one emoji that rises from its orb */
export function Burst({ emoji, size = 22, style, className }: { emoji: string; size?: number; style?: CSSProperties; className?: string }) {
  return <span aria-hidden className={cn("pointer-events-none absolute select-none leading-none", className)} style={{ fontSize: size, ...style }}>{emoji}</span>;
}

/* ------------------------------------------------------------------ the room */

export function AgendaPill({ children }: { children?: ReactNode }) {
  return (
    <span className="relative inline-flex h-7 items-center gap-1.5 rounded-full bg-muted/70 px-2.5 text-[12px]">
      <span className="flex gap-0.5">{[0, 1, 2, 3, 4].map((i) => <span key={i} className={cn("size-1.5 rounded-full", i < 4 ? "bg-live" : "bg-voice")} />)}</span>
      {children ?? <>Now <span className="text-muted-foreground">· 4 of 5 done</span></>}
      <CaretDownIcon size={10} className="text-muted-foreground" />
    </span>
  );
}

/** what hangs under something in the top bar */
function Hang({ children, align = "center" }: { children?: ReactNode; align?: "center" | "left" }) {
  if (!children) return null;
  return <div className={cn("absolute top-full z-30 mt-3", align === "center" ? "left-1/2 -translate-x-1/2" : "left-0")}>{children}</div>;
}

export type Under = Partial<Record<string, ReactNode>>;

/** The top bar: Conn, the agenda pill, the floor pill with the crew's orbs, the clock. `under` hangs things below an
 *  orb (by member id) or below the agenda pill ("agenda"); `on` hangs things on the orb itself (a burst, a badge). */
export function TopBar({ under = {}, on = {}, agenda, doing = {}, minis = true }: { under?: Under; on?: Under; agenda?: ReactNode; doing?: Partial<Record<string, Doing>>; minis?: boolean }) {
  return (
    <header className="relative z-20 flex h-12 shrink-0 items-center gap-3 px-4 text-[13px]">
      <Orb m={CONN} size={20} />
      <span className="font-semibold">Conn <span className="font-normal text-muted-foreground">Live</span></span>
      <span className="h-4 w-px bg-border" />
      <span className="relative"><AgendaPill>{agenda}</AgendaPill><Hang align="left">{under.agenda}</Hang></span>
      <FloorPill className="mx-auto" under={under} on={on} doing={doing} minis={minis} />
      <span className="flex items-center gap-1.5 font-mono text-[12px] text-muted-foreground"><span className="size-1.5 rounded-full bg-destructive" />21 min left</span>
    </header>
  );
}

/** the floor pill: who has the floor, the crew's small orbs, the mic and the hang-up */
export function FloorPill({ under = {}, on = {}, doing = {}, minis = true, className }: { under?: Under; on?: Under; doing?: Partial<Record<string, Doing>>; minis?: boolean; className?: string }) {
  return (
    <span className={cn("flex h-9 w-max items-center gap-2 rounded-full border bg-background/60 py-1 pl-1 pr-1", className)}>
      <Orb m={CONN} size={26} doing={doing.conn} />
      <span className="text-[12.5px]">Nic <span className="text-live">listening</span></span>
      {minis && <span className="ml-1 flex gap-1.5">
        {CREW.map((m) => (
          <span key={m.id} className="relative grid place-items-center">
            <Orb m={m} size={22} doing={doing[m.id]} />
            {on[m.id]}
            <Hang>{under[m.id]}</Hang>
          </span>
        ))}
      </span>}
      <span className="grid size-7 place-items-center text-live"><MicrophoneIcon size={15} weight="fill" /></span>
      <span className="grid h-7 w-9 place-items-center rounded-full bg-[#f0524b] text-white"><PhoneXIcon size={14} weight="fill" /></span>
    </span>
  );
}

/** the canvas on the stage, quiet so what hangs over it reads */
export function Canvas() {
  return (
    <div className="h-full overflow-hidden bg-[#f6f1ea] text-[#2b2620]">
      <div className="flex items-center justify-between px-10 pt-6 text-[11px] uppercase tracking-[0.2em] text-[#7b6f60]"><span>L &amp; O</span><span className="flex gap-6"><span>Our story</span><span>Travel</span><span>Rooms</span><span>RSVP</span></span></div>
      <div className="px-10 pt-24"><div className="font-serif text-[52px] leading-[1.02] tracking-tight">Lina &amp; Omar, Marrakech</div><div className="mt-3 text-[14px] text-[#7b6f60]">12 September 2027 · Kasbah Beldi</div></div>
      <div className="mx-10 mt-8 h-[220px] rounded-md bg-[linear-gradient(120deg,#d9b48f,#b9805a_45%,#8a5a3f)]" />
    </div>
  );
}

/** the room with the stage: top bar, then the canvas */
export function StageRoom({ w = 1100, h = 640, children, ...bar }: { w?: number; h?: number; children?: ReactNode } & Parameters<typeof TopBar>[0]) {
  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border bg-background text-foreground shadow-sm" style={{ width: w, height: h }}>
      <TopBar {...bar} />
      <div className="relative mx-2 mb-2 min-h-0 flex-1 overflow-hidden rounded-[14px] border bg-card">{children ?? <Canvas />}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ the page */

export function Page({ title, line, children }: { title: string; line: string; children: ReactNode }) {
  return (
    <div className="h-screen w-screen overflow-hidden bg-background text-foreground antialiased">
      <div className="px-14 py-8">
        <h1 className="text-[28px] font-semibold tracking-tight">{title}</h1>
        <p className="mt-1.5 max-w-[1160px] text-[15px] leading-relaxed text-muted-foreground">{line}</p>
        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}

export function Label({ children }: { children: ReactNode }) { return <div className="mb-2.5 text-[12px] font-medium uppercase tracking-wide text-muted-foreground">{children}</div>; }
export function Caption({ children, className }: { children: ReactNode; className?: string }) { return <p className={cn("mt-2.5 text-[13px] leading-relaxed text-muted-foreground", className)}>{children}</p>; }

/** one case up close: the words, then the drawing on a dashed field */
export function Case({ label, children, caption, h }: { label: string; children: ReactNode; caption?: ReactNode; h?: number }) {
  return (
    <div>
      <Label>{label}</Label>
      <div className="relative rounded-xl border border-dashed bg-muted/30 p-4" style={{ height: h }}>{children}</div>
      {caption && <Caption>{caption}</Caption>}
    </div>
  );
}

/** The room in orb layout: no stage, Conn's big orb in the middle and the crew around it, names and states under them.
 *  `under` hangs things under an orb's label (by member id). */
export function OrbRoom({ w = 1100, h = 640, under = {}, on = {}, doing = {}, notes = {}, agenda, agendaUnder }: { w?: number; h?: number; under?: Under; on?: Under; doing?: Partial<Record<string, Doing>>; notes?: Partial<Record<string, string>>; agenda?: ReactNode; agendaUnder?: ReactNode }) {
  const at: Record<string, [number, number, number]> = { conn: [0.5, 0.36, 190], director: [0.2, 0.3, 120], wedding: [0.8, 0.3, 120], neon: [0.66, 0.72, 96] };
  return (
    <div className="relative flex flex-col overflow-hidden rounded-2xl border bg-background text-foreground shadow-sm" style={{ width: w, height: h }}>
      <TopBar minis={false} agenda={agenda} under={{ agenda: agendaUnder }} doing={doing} />
      <div className="relative flex-1">
        {[CONN, ...CREW].map((m) => {
          const [x, y, size] = at[m.id];
          return (
            <div key={m.id} className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center" style={{ left: `${x * 100}%`, top: `${y * 100}%` }}>
              <div className="relative">
                <Orb m={m} size={size} doing={doing[m.id]} label note={notes[m.id]} />
                {on[m.id]}
              </div>
              {under[m.id] && <div className="mt-3">{under[m.id]}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
