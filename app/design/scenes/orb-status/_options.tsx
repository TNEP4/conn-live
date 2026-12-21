// The five options (and today), each as what it draws around the app's own orb. Shared by the option frames and the
// comparison frame, so both always show the same thing.
import type { ReactNode } from "react";
import { StatusIcon } from "@/components/status-icon";
import { AMBER, AMBER_LIGHT, Bubble, Keys, Name, Ring, TodayDot, TodayLine, hue, own, cn, type Option, type Seat } from "./_kit";

/* ---------------------------------------------------------------- today */
export const TODAY: Option = {
  label: (s, light) => <><Name s={s} light={light} /><TodayLine s={s} light={light} /></>,
  ring: (s, glass) => (s.unread ? <TodayDot glass={glass} /> : null),
};

/* ---------------------------------------------------------------- a: motion only */
export const A: Option = {
  label: (s, light) => <Name s={s} light={light} />,
  chatCount: true,
};

/* ---------------------------------------------------------------- b: a status word, coloured per state */
const SKY = ["#62B8F5", "#0A6CB4"], LAV = ["#C3A6FF", "#6A3FD0"];
type Word = { text: string; ink?: string; bold?: boolean; doing?: Parameters<typeof StatusIcon>[0]["doing"]; bubble?: boolean };
/** one word per orb: the most urgent thing wins (waiting, speaking, unread, working, listening, idle) */
function wordOf(s: Seat, light: boolean): Word {
  const L = light ? 1 : 0;
  if (s.doing === "needs") return { text: `Waiting for you`, ink: light ? AMBER_LIGHT : AMBER, bold: true, doing: "needs" };
  if (s.doing === "speaking") return { text: "Speaking", bold: true, doing: "speaking" };
  if (s.unread) return { text: s.unread > 1 ? `${s.unread} unread lines` : "1 unread line", ink: LAV[L], bold: true, bubble: true };
  if (s.doing === "writing" || s.doing === "thinking" || s.doing === "reading") return { text: `Working${s.elapsed ? ` · ${s.elapsed}` : ""}`, ink: SKY[L], doing: s.doing };
  if (s.doing === "listening") return { text: "Listening", doing: "listening" };
  return { text: "Idle" };
}
export const B: Option = {
  label: (s, light) => {
    const w = wordOf(s, light);
    return (
      <>
        <Name s={s} light={light} />
        <span className={cn("mt-0.5 flex h-4 items-center gap-1.5 text-[12px] tabular-nums", w.bold && "font-semibold", !w.ink && (w.text === "Idle" ? "text-foreground/40" : w.bold ? "text-foreground" : "text-foreground/65"))} style={{ color: w.ink }}>
          {w.bubble ? <Bubble size={12} /> : w.doing && <StatusIcon doing={w.doing} color={w.ink} />}
          {w.text}
        </span>
      </>
    );
  },
};
export const B_PALETTE: { text: string; ink: (light: boolean) => string | undefined }[] = [
  { text: "Idle", ink: () => undefined }, { text: "Listening", ink: () => undefined }, { text: "Working", ink: (l) => SKY[l ? 1 : 0] },
  { text: "Speaking", ink: () => undefined }, { text: "Unread", ink: (l) => LAV[l ? 1 : 0] }, { text: "Waiting", ink: (l) => (l ? AMBER_LIGHT : AMBER) },
];

/* ---------------------------------------------------------------- c: a thin arc around the orb */
function arc(r: number, c: number, from: number, to: number) {
  const p = (a: number) => [c + r * Math.cos(((a - 90) * Math.PI) / 180), c + r * Math.sin(((a - 90) * Math.PI) / 180)];
  const [x0, y0] = p(from), [x1, y1] = p(to);
  return `M${x0} ${y0} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
}
export function Arc({ s, glass, light }: { s: Seat; glass: number; light: boolean }): ReactNode {
  const sky = SKY[light ? 1 : 0], amber = light ? "#D98E12" : AMBER, fg = light ? "#14161c" : "#ffffff";
  const sw = glass > 90 ? 2.2 : 1.8;
  return (
    <>
      <Keys />
      {s.doing === "listening" && <Ring glass={glass}>{(r, c) => <circle cx={c} cy={c} r={r} fill="none" stroke={fg} strokeOpacity=".22" strokeWidth={sw * 0.7} />}</Ring>}
      {(s.doing === "writing" || s.doing === "thinking" || s.doing === "reading") && (
        <>
          <Ring glass={glass}>{(r, c) => <circle cx={c} cy={c} r={r} fill="none" stroke={sky} strokeOpacity=".16" strokeWidth={sw} />}</Ring>
          <Ring glass={glass} style={{ animation: "os-spin 1.6s linear infinite", transformOrigin: "50% 50%" }}>{(r, c) => <path d={arc(r, c, 0, 100)} fill="none" stroke={sky} strokeWidth={sw} strokeLinecap="round" />}</Ring>
        </>
      )}
      {s.doing === "speaking" && <Ring glass={glass} style={{ animation: "os-voice .9s ease-in-out infinite", transformOrigin: "50% 50%" }}>{(r, c) => <circle cx={c} cy={c} r={r} fill="none" stroke={hue(s.k)} strokeWidth={sw * 1.1} />}</Ring>}
      {s.doing === "needs" && <Ring glass={glass} style={{ animation: "os-breathe 2.4s ease-in-out infinite" }}>{(r, c) => <circle cx={c} cy={c} r={r} fill="none" stroke={amber} strokeWidth={sw * 1.1} />}</Ring>}
      {s.unread ? <Ring glass={glass} gap={s.doing === "rest" ? 9 : 15}>{(r, c) => <path d={arc(r, c, 28, 62)} fill="none" stroke={fg} strokeOpacity=".9" strokeWidth={sw * 1.3} strokeLinecap="round" />}</Ring> : null}
    </>
  );
}
const PLAIN: Record<string, string> = { rest: "Idle", listening: "Listening", writing: "Working", thinking: "Working", reading: "Working", speaking: "Speaking", needs: "Waiting for you" };
export const C: Option = {
  label: (s, light) => (
    <>
      <Name s={s} light={light} />
      <span className="mt-0.5 h-4 text-[12px] text-foreground/55">{PLAIN[s.doing] ?? ""}{s.unread ? " · unread" : ""}</span>
    </>
  ),
  ring: (s, glass, light) => <Arc s={s} glass={glass} light={light} />,
};

/* ---------------------------------------------------------------- d: a bubble glyph tucked in the label */
export const D: Option = {
  label: (s, light) => (
    <>
      <Name s={s} light={light}>{s.unread ? <Bubble n={s.unread} color={own(s.k, light)} size={13} /> : null}</Name>
      <TodayLine s={s} light={light} />
    </>
  ),
};

/* ---------------------------------------------------------------- e: the words themselves, not a dot */
export function Peek({ s, light }: { s: Seat; light: boolean }) {
  if (!s.unread || !s.line) return null;
  return (
    <span data-part={`peek-${s.k}`} className="mt-1.5 flex max-w-[212px] items-center gap-1.5 rounded-full border border-foreground/10 bg-foreground/[0.05] py-0.5 pl-1.5 pr-2.5 text-[12px] text-foreground/85">
      <Bubble size={12} color={own(s.k, light)} />
      <span className="min-w-0 truncate">{s.line}</span>
    </span>
  );
}
export const E: Option = {
  label: (s, light) => (
    <>
      <Name s={s} light={light} />
      {(s.doing !== "rest" || !s.unread) && <TodayLine s={s} light={light} />}
      <Peek s={s} light={light} />
    </>
  ),
  chatCount: true,
};

/* ---------------------------------------------------------------- the verdicts, one place for both frames */
export const VERDICT: Record<"today" | "a" | "b" | "c" | "d" | "e", { title: string; good: string; bad: string }> = {
  today: { title: "Today: a green dot on the glass", good: "Something is new about that agent.", bad: "What is new? Green is also Conn hearing you, the mic, and Alpha's own glass. Nic asked twice." },
  a: { title: "Motion and glow only", good: "Speaking (the brightest orb) and waiting (amber) read from across the room. Calmest screen.", bad: "Listening, working and idle all look like a slow breathe at a glance. Unread leaves the orb: the dock count says how many, not whose." },
  b: { title: "A status word, coloured per state", good: "Every state is a word, so nothing needs learning. Colour sorts urgency: amber asks, violet is unread, blue is busy.", bad: "One word per orb: Claude's unread hides that it is still writing. Six inks to learn, and state colours sit next to identity colours." },
  c: { title: "A thin arc around the orb", good: "Waiting (amber ring) and working (a spinning arc) read at a glance, even on the small orbs in the pill.", bad: "The orb already draws rings of its own, so arcs on rings get noisy. A notch for unread is as cryptic as the dot." },
  d: { title: "A bubble glyph in the label", good: "A chat glyph says chat: no one will ask what it means. Off the glass, so the orb stays the orb.", bad: "Small: it says there is a line, not what it says, so you still open the chat to know if it matters." },
  e: { title: "Show the words, not a dot", good: "The missed line itself sits under the agent: you read it without opening anything, and know at once whether it matters. Click to open it in chat.", bad: "Takes a line of room under the orb; two agents with long lines crowd a small window (truncate to one line, the dock counts the rest)." },
};
