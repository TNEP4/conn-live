// Orb status options (Nic, 17 Dec): the small green dot on an orb's edge (a chat line he missed) asked twice what it
// means. "The orb's own state should be enough, maybe better colour coding by status." Each frame is one option, on the
// same four-orb room (Claude, Conn, Alpha, Codex) and the same six states. The orbs are the app's own LivingOrb
// (src/components/living-orb.tsx) through conn-day's Orb (Alpha's bird drawn over its green glass); the status marks are
// the app's StatusIcon. Only the words, rings and badges around them are mocked here.
import type { CSSProperties, ReactNode } from "react";
import { ChalkboardSimpleIcon, ChatCircleTextIcon, ClosedCaptioningIcon, MicrophoneIcon, PauseIcon, PhoneXIcon, ChatTeardropTextIcon } from "@phosphor-icons/react";
import { StatusIcon } from "@/components/status-icon";
import type { Doing } from "@/components/living-orb";
import { AGENTS, Orb, cn, useLight, type AgentKey } from "../conn-day/_mock";

export { cn, useLight };

/* ---------------------------------------------------------------- the six states */
export type State = "idle" | "listening" | "working" | "speaking" | "unread" | "waiting";
export const STATES: State[] = ["idle", "listening", "working", "speaking", "unread", "waiting"];
export const STATE_NAME: Record<State, string> = { idle: "Idle", listening: "Listening", working: "Working on a task", speaking: "Speaking", unread: "Has an unread chat line", waiting: "Waiting for you" };

/** one orb at one moment: what it does, and whether a line it wrote is still unread (the two are independent) */
export type Seat = { k: AgentKey; doing: Doing; note?: string; elapsed?: string; unread?: number; line?: string; question?: string };

/** the example per state, in the strip: different agents so the colours meet each other */
export const STRIP: Record<State, Seat> = {
  idle: { k: "codex", doing: "rest" },
  listening: { k: "alpha", doing: "listening" },
  working: { k: "claude", doing: "writing", note: "Writing pricing.md", elapsed: "0:42" },
  speaking: { k: "codex", doing: "speaking" },
  unread: { k: "alpha", doing: "rest", unread: 1, line: "Rooms page is up, want a look?" },
  waiting: { k: "claude", doing: "needs", note: "14 days or 30?", question: "14 days or 30?" },
};

/** the room, one moment: Alpha speaks, Claude works and has a line Nic missed, Codex waits on a question, Conn rests */
export const MOMENT: Record<"conn" | "claude" | "alpha" | "codex", Seat> = {
  conn: { k: "conn", doing: "rest" },
  claude: { k: "claude", doing: "writing", note: "Writing pricing.md", elapsed: "0:42", unread: 1, line: "Pricing table is in the doc, two options side by side." },
  alpha: { k: "alpha", doing: "speaking" },
  codex: { k: "codex", doing: "needs", note: "Ship the sign-in fix?", question: "Ship the sign-in fix?" },
};
const AT: Record<string, [number, number, number]> = { conn: [0.5, 0.42, 132], claude: [0.24, 0.27, 104], alpha: [0.76, 0.27, 104], codex: [0.74, 0.64, 104] };

/* ---------------------------------------------------------------- colours */
export const AMBER = "#F5B544", AMBER_LIGHT = "#9A6200", LIVE = "#3FC27A";
/** the agent's own text colour on this theme */
export const own = (k: AgentKey, light: boolean) => (light ? AGENTS[k].look.paint.textLight : AGENTS[k].look.paint.text);
/** the glass colour, for rings */
export const hue = (k: AgentKey) => AGENTS[k].look.paint.hue;

/* ---------------------------------------------------------------- what an option draws */
export type Option = {
  /** under the name: the whole label (name included) */
  label: (s: Seat, light: boolean) => ReactNode;
  /** on or around the glass (glass px) */
  ring?: (s: Seat, glass: number, light: boolean) => ReactNode;
  /** the dock's chat button shows the unread count */
  chatCount?: boolean;
};

/** the orb, its decoration, its label: as the call column draws one */
export function Member({ s, glass, opt, light, seed = 0 }: { s: Seat; glass: number; opt: Option; light: boolean; seed?: number }) {
  return (
    <div className="flex flex-col items-center">
      <div className="relative" style={{ width: glass, height: glass }}>
        <Orb who={s.k} doing={s.doing} size={glass} light={light} seed={seed} />
        {opt.ring?.(s, glass, light)}
      </div>
      <div className="flex flex-col items-center leading-tight" style={{ marginTop: Math.round(glass * 0.21 + 8) }}>{opt.label(s, light)}</div>
    </div>
  );
}

/* ---------------------------------------------------------------- labels: the pieces */
export function Name({ s, light, children }: { s: Seat; light: boolean; children?: ReactNode }) {
  return (
    <span className={cn("flex items-center gap-1.5 text-[13px] font-medium", s.doing === "rest" ? "text-foreground/80" : "text-foreground")} style={s.doing === "speaking" ? { color: own(s.k, light) } : undefined}>
      {AGENTS[s.k].name}
      {children}
    </span>
  );
}

/** today's status line (B121): the mark in the agent's colour, the words grey, Speaking and Needs you in colour */
export function TodayLine({ s, light }: { s: Seat; light: boolean }) {
  const speaking = s.doing === "speaking", needs = s.doing === "needs";
  const text = speaking ? "Speaking" : needs ? `Needs you${s.note ? `: ${s.note}` : ""}` : s.note ?? ({ rest: "", listening: "Listening", thinking: "Thinking", reading: "Reading", writing: "Writing", done: "Delivered", away: "Away" } as Record<string, string>)[s.doing] ?? "";
  const words = needs ? (light ? AMBER_LIGHT : AMBER) : speaking ? own(s.k, light) : undefined;
  return (
    <span className={cn("mt-0.5 flex h-4 max-w-[210px] items-center gap-1.5 text-[12px] tabular-nums", words ? "font-medium" : "text-foreground/65")} style={{ color: words }}>
      {text && <StatusIcon doing={s.doing} color={needs ? words : own(s.k, light)} />}
      <span className="min-w-0 truncate">{text}</span>
      {s.elapsed && !speaking && !needs && <span className="shrink-0 font-normal text-foreground/40">· {s.elapsed}</span>}
    </span>
  );
}

/** the dot that sits on the glass today (chat-bubbles.tsx): upper right, live green, a ring of the background */
export function TodayDot({ glass }: { glass: number }) {
  const g = glass / 2, x = g + g * 0.7 - 4, y = g - g * 0.7 - 4;
  return <span className="absolute size-2 rounded-full ring-2 ring-background" style={{ left: x, top: y, background: LIVE }} />;
}

/** a small chat glyph with a count, for labels and buttons */
export function Bubble({ n, color, size = 13, className }: { n?: number; color?: string; size?: number; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-0.5 font-medium tabular-nums", className)} style={{ color }}>
      <ChatTeardropTextIcon size={size} weight="fill" />
      {n !== undefined && n > 1 && <span className="text-[11px]">{n}</span>}
    </span>
  );
}

/* ---------------------------------------------------------------- the room */
export function Dock({ chat }: { chat?: number }) {
  const b = "flex h-10 items-center gap-2 rounded-full px-3.5 text-[13px] text-foreground/80";
  return (
    <div className="flex items-center gap-1 rounded-full border border-foreground/[0.07] bg-background/55 p-1.5 shadow-[0_10px_40px_-16px_rgb(0_0_0/0.3)]">
      <span className={cn(b, "px-3")}><MicrophoneIcon size={17} weight="fill" className="text-live" /><span className="font-mono text-[11px] tracking-[2px] text-live">......</span></span>
      <span className={b}><PauseIcon size={16} weight="fill" />Pause</span>
      <span className={b}><ClosedCaptioningIcon size={18} />Captions</span>
      <span className={b}><ChalkboardSimpleIcon size={17} />Board</span>
      {chat !== undefined && (
        <span data-part="chat-button" className={cn(b, "relative")}>
          <ChatCircleTextIcon size={17} />Chat
          {chat > 0 && <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-foreground px-1 text-[11px] font-semibold tabular-nums text-background">{chat}</span>}
        </span>
      )}
      <span className="mx-1 h-6 w-px bg-border" />
      <span className="grid h-10 w-11 place-items-center rounded-full bg-[#f0524b] text-white"><PhoneXIcon size={17} weight="fill" /></span>
    </div>
  );
}

/** the call column: Conn in the middle, the crew around it, Alpha's caption, the dock */
export function Room({ opt, w = 1010, h = 760, light }: { opt: Option; w?: number; h?: number; light: boolean }) {
  const unread = Object.values(MOMENT).reduce((n, s) => n + (s.unread ?? 0), 0);
  return (
    <div data-part="room" className="relative overflow-hidden rounded-2xl border bg-background" style={{ width: w, height: h }}>
      <svg className="absolute inset-0 size-full text-foreground" aria-hidden>
        <ellipse cx={w * 0.5} cy={h * 0.45} rx={w * 0.31} ry={h * 0.31} fill="none" stroke="currentColor" strokeOpacity=".1" strokeWidth="1.2" strokeDasharray="2 7" />
      </svg>
      {(["conn", "claude", "alpha", "codex"] as const).map((k, i) => {
        const [x, y, glass] = AT[k];
        return (
          <div key={k} data-part={`orb-${k}`} className="absolute -translate-x-1/2" style={{ left: x * w, top: y * h - glass / 2 }}>
            <Member s={MOMENT[k]} glass={glass} opt={opt} light={light} seed={i} />
          </div>
        );
      })}
      <p className="absolute inset-x-0 mx-auto max-w-[720px] text-center text-[17px] leading-snug" style={{ bottom: 92 }}>
        <span className="font-medium" style={{ color: own("alpha", light) }}>Alpha</span> <span className="text-foreground/90">The rooms page is up. Want me to walk you through it?</span>
      </p>
      <div className="absolute inset-x-0 bottom-5 flex justify-center"><Dock chat={opt.chatCount ? unread : undefined} /></div>
    </div>
  );
}

/** the six states side by side, one orb each */
export function Strip({ opt, light, cols = 3 }: { opt: Option; light: boolean; cols?: number }) {
  return (
    <div data-part="states" className="grid gap-2" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {STATES.map((st, i) => (
        <div key={st} data-part={`state-${st}`} className="flex h-[218px] flex-col items-center rounded-xl border border-dashed bg-muted/20 pt-3">
          <span className="text-[11.5px] font-medium uppercase tracking-wide text-muted-foreground">{STATE_NAME[st]}</span>
          <div className="mt-6"><Member s={STRIP[st]} glass={78} opt={opt} light={light} seed={i + 3} /></div>
        </div>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- the page */
export function Verdict({ good, bad }: { good: ReactNode; bad: ReactNode }) {
  return (
    <div data-part="verdict" className="grid grid-cols-2 gap-3 text-[13px] leading-relaxed">
      <div className="rounded-xl border bg-muted/30 p-3.5"><div className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-live">Reads at a glance</div>{good}</div>
      <div className="rounded-xl border bg-muted/30 p-3.5"><div className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide" style={{ color: AMBER }}>Ambiguous</div>{bad}</div>
    </div>
  );
}

export function OptionPage({ letter, title, line, opt, good, bad, extra, recommended }: { letter: string; title: string; line: string; opt: Option; good: ReactNode; bad: ReactNode; extra?: ReactNode; recommended?: boolean }) {
  const light = useLight();
  return (
    <div className="h-screen w-screen overflow-hidden bg-background text-foreground antialiased">
      <div className="px-12 pt-9">
        <div className="flex items-center gap-3">
          <span className="grid size-8 place-items-center rounded-full bg-foreground text-[15px] font-semibold text-background">{letter}</span>
          <h1 className="text-[26px] font-semibold tracking-tight">{title}</h1>
          {recommended && <span className="rounded-full px-2.5 py-0.5 text-[12px] font-semibold" style={{ background: "rgba(63,194,122,.15)", color: LIVE }}>Recommended</span>}
        </div>
        <p className="mt-1.5 max-w-[1500px] text-[14.5px] leading-relaxed text-muted-foreground">{line}</p>
      </div>
      <div className="flex gap-8 px-12 pt-6">
        <div>
          <div className="mb-2.5 text-[12px] font-medium uppercase tracking-wide text-muted-foreground">The room: Alpha speaks, Claude writes and posted a line you missed, Codex asks you something</div>
          <Room opt={opt} light={light} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div>
            <div className="mb-2.5 text-[12px] font-medium uppercase tracking-wide text-muted-foreground">The six states</div>
            <Strip opt={opt} light={light} />
          </div>
          <Verdict good={good} bad={bad} />
          {extra}
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- rings (option c, e) */
const KEYS = `
@keyframes os-spin { to { transform: rotate(360deg) } }
@keyframes os-breathe { 0%,100% { opacity: .45 } 50% { opacity: 1 } }
@keyframes os-voice { 0%,100% { opacity: .55; transform: scale(1) } 30% { opacity: 1; transform: scale(1.025) } 60% { opacity: .7; transform: scale(1.01) } }
@media (prefers-reduced-motion: reduce) { .os-anim { animation: none !important } }
`;
export function Keys() { return <style>{KEYS}</style>; }

/** an SVG ring centred on the glass, `gap` px outside it */
export function Ring({ glass, gap = 9, children, style, className }: { glass: number; gap?: number; children: (r: number, c: number) => ReactNode; style?: CSSProperties; className?: string }) {
  const S = glass + gap * 2 + 6, c = S / 2, r = glass / 2 + gap;
  return (
    <svg width={S} height={S} viewBox={`0 0 ${S} ${S}`} aria-hidden className={cn("os-anim pointer-events-none absolute", className)} style={{ left: -gap - 3, top: -gap - 3, overflow: "visible", ...style }}>
      {children(r, c)}
    </svg>
  );
}
