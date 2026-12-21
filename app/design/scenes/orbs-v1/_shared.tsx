import { useEffect, type ReactNode } from "react";
import { ClosedCaptioningIcon, MicrophoneIcon, PauseIcon, PhoneXIcon, PresentationIcon } from "@phosphor-icons/react";
import { DOING_TEXT, LabelledOrb, LivingOrb, ORB, type Doing, type Look, type OrbWho } from "../../orbs/living-orb-v1";

export function Page({ title, lede, children }: { title: string; lede?: string; children: ReactNode }) {
  useEffect(() => { document.documentElement.classList.add("dark"); }, []);
  return (
    <div className="dark relative h-screen w-screen overflow-hidden bg-[#08090c] px-20 py-14 text-foreground antialiased">
      <h1 className="text-[40px] font-semibold tracking-tight [text-wrap:balance]">{title}</h1>
      {lede && <p className="mt-3 max-w-[1040px] text-[18px] leading-relaxed text-foreground/65">{lede}</p>}
      {children}
    </div>
  );
}

export type Member = { who: OrbWho; doing: Doing; also?: Doing; note?: string; elapsed?: string; label?: string; tint?: OrbWho };
export type Moment = { crew: Member[]; caption?: { who: OrbWho; text: string } };
/** the same moment in every look: Alpha is speaking, Claude writes, Neon reads, Conn steps back */
export const MOMENT: Moment = {
  crew: [
    { who: "conn", doing: "rest" },
    { who: "claude", doing: "writing", note: "the plan descriptions", elapsed: "0:42" },
    { who: "alpha", doing: "speaking" },
    { who: "neon", doing: "thinking", note: "about trial lengths", elapsed: "0:18" },
  ],
  caption: { who: "alpha", text: "I put the yearly price first. Most teams compare that one." },
};
const AT: Record<string, [number, number]> = { conn: [960, 596], claude: [470, 452], alpha: [960, 206], neon: [1450, 452] };

export function TopBar({ look, crew, light, pearl }: { look: Look; crew: Member[]; light?: boolean; pearl?: boolean }) {
  return (
    <header className="absolute inset-x-0 top-0 flex h-[72px] items-center gap-4 px-8">
      <LivingOrb who="conn" look={pearl ? "glass" : look} doing="rest" size={22} light={light} mark={!pearl} />
      <span className="text-[19px] font-semibold tracking-tight">Conn</span>
      <span className="h-5 w-px bg-foreground/15" />
      <span className="text-[17px]">Pricing page</span>
      <span className="rounded-full bg-foreground/[.07] px-3.5 py-1 text-[14px] text-foreground/70">Price points · 1 of 4 done</span>
      <div className="ml-auto flex items-center gap-5">
        <span className="text-[15px] tabular-nums text-foreground/65">21 min left</span>
        <div className="flex items-center gap-4">{crew.map((m) => <span key={m.who} title={`${ORB[m.who].name}: ${DOING_TEXT[m.doing] || "Resting"}`}><LivingOrb who={m.who} look={m.who === "conn" && pearl ? "glass" : look} doing={m.doing} also={m.also} tint={m.tint} size={30} light={light} mark={m.who !== "conn" || !pearl} /></span>)}</div>
      </div>
    </header>
  );
}

export function Dock() {
  const b = "grid size-[52px] place-items-center rounded-full text-foreground/75";
  return (
    <div className="absolute bottom-8 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-foreground/10 bg-foreground/[.04] p-1.5">
      <span className={b} style={{ color: ORB.human.hue }}><MicrophoneIcon size={23} weight="fill" /></span>
      <span className={b}><PauseIcon size={22} weight="fill" /></span>
      <span className={b}><ClosedCaptioningIcon size={24} weight="fill" /></span>
      <span className={b}><PresentationIcon size={23} /></span>
      <span className="grid size-[52px] place-items-center rounded-full bg-[#f0524b] text-white"><PhoneXIcon size={23} weight="fill" /></span>
    </div>
  );
}

/** the call, full width. Conn in the middle, the agents around it; whoever speaks is a little larger. */
export function Call({ look, moment = MOMENT, light, pearl = look === "glass", bare, text = 1 }: { /** larger words, for a call shown small */ text?: number; look: Look; moment?: Moment; light?: boolean; /** Conn as the pearl with no logo */ pearl?: boolean; bare?: boolean }) {
  const cap = moment.caption;
  return (
    <div className="absolute inset-0">
      <svg className="absolute inset-0 size-full" aria-hidden><path d="M560 306 Q 660 226 810 200 M1110 200 Q 1260 226 1360 306" fill="none" stroke="currentColor" strokeOpacity=".16" strokeWidth="1.5" strokeDasharray="1 9" strokeLinecap="round" /></svg>
      {!bare && <TopBar look={look} crew={moment.crew} light={light} pearl={pearl} />}
      {moment.crew.map((m, i) => {
        const size = m.who === "conn" ? 208 : 156, up = m.doing === "speaking" ? 1.14 : 1, [x, y] = AT[m.who];
        return (
          <div key={m.who} className="absolute" style={{ left: x, top: y - size / 2, transform: "translateX(-50%)" }}>
            <div style={{ transform: `scale(${up})`, transformOrigin: `50% ${size / 2}px`, transition: "transform .6s cubic-bezier(.2,.8,.2,1)" }}>
              <LabelledOrb {...m} look={m.who === "conn" && pearl ? "glass" : look} size={size} seed={i} light={light} mark={m.who !== "conn" || !pearl} textScale={text} />
            </div>
          </div>
        );
      })}
      {cap && (
        <p className="absolute inset-x-0 bottom-[132px] mx-auto max-w-[1840px] text-center leading-snug [text-wrap:balance]" style={{ fontSize: 24 * text }}>
          <span className="font-medium" style={{ color: light ? ORB[cap.who].textLight : ORB[cap.who].text }}>{ORB[cap.who].name}</span> <span className="text-foreground/90">{cap.text}</span>
        </p>
      )}
      {!bare && <Dock />}
    </div>
  );
}

export function RoomFrame({ look, moment }: { look: Look; moment?: Moment }) {
  useEffect(() => { document.documentElement.classList.add("dark"); }, []);
  return <div className="dark relative h-screen w-screen overflow-hidden bg-[#08090c] text-foreground antialiased"><Call look={look} moment={moment} /></div>;
}

const STATES: { who: OrbWho; doing: Doing; also?: Doing; name: string; how: Record<Look, string> }[] = [
  { who: "neon", doing: "rest", name: "Resting", how: { glass: "Dim glass, one still ring", lit: "Only the logo is lit", rings: "Three lines lie together" } },
  { who: "claude", doing: "listening", name: "Listening", how: { glass: "Your green comes in to it", lit: "Your green comes in to it", rings: "Your green comes in to it" } },
  { who: "alpha", doing: "speaking", name: "Speaking", how: { glass: "Brightest, rings open with the voice", lit: "The glass fills with its colour", rings: "Its rings open with the voice" } },
  { who: "neon", doing: "thinking", name: "Thinking", how: { glass: "Two lights circle it", lit: "Two lights circle it", rings: "Two lights circle it" } },
  { who: "alpha", doing: "reading", name: "Reading", how: { glass: "A line of light passes over it", lit: "A line of light passes over it", rings: "A line of light passes over it" } },
  { who: "claude", doing: "writing", name: "Writing", how: { glass: "A pen draws a line around it", lit: "A pen draws a line around it", rings: "A pen draws the ring" } },
  { who: "alpha", doing: "needs", name: "Needs you", how: { glass: "Amber, open, breathing", lit: "Amber, open, breathing", rings: "Amber, open, breathing" } },
  { who: "claude", doing: "done", name: "Done", how: { glass: "The ring closes, with a check", lit: "The ring closes, with a check", rings: "The ring closes, with a check" } },
  { who: "neon", doing: "away", name: "Away", how: { glass: "The light is out", lit: "The light is out", rings: "The light is out" } },
  { who: "alpha", doing: "speaking", also: "writing", name: "Speaking while writing", how: { glass: "The two signs add up", lit: "The two signs add up", rings: "The two signs add up" } },
];
export function States({ look }: { look: Look }) {
  return (
    <div className="mt-[92px] grid grid-cols-5 gap-x-4 gap-y-[104px]">
      {STATES.map((s, i) => (
        <div key={s.name} className="flex flex-col items-center text-center">
          <LivingOrb who={s.who} doing={s.doing} also={s.also} look={look} size={168} seed={i} />
          <span className="mt-[58px] flex items-center gap-3.5 text-[20px] font-semibold" style={s.doing === "needs" ? { color: "#F5B544" } : undefined}>
            <LivingOrb who={s.who} doing={s.doing} also={s.also} look={look} size={26} seed={i} />{s.name}
          </span>
          <span className="mt-1.5 text-[16px] leading-snug text-foreground/60">{s.how[look]}</span>
        </div>
      ))}
    </div>
  );
}

/** one minute in the room: four moments, each with one clear centre */
export const MINUTE: (Moment & { title: string; say: string })[] = [
  { title: "You speak", say: "Conn turns green: it is hearing you. Everyone else rests.", caption: { who: "human", text: "Alpha, show me the page with the yearly price first." },
    crew: [{ who: "conn", doing: "listening", tint: "human" }, { who: "claude", doing: "rest" }, { who: "alpha", doing: "rest" }, { who: "neon", doing: "rest" }] },
  { title: "Conn passes it on", say: "Conn answers in one line. Alpha has already started.", caption: { who: "conn", text: "Alpha is on it. Claude, the descriptions?" },
    crew: [{ who: "conn", doing: "speaking" }, { who: "claude", doing: "writing", note: "the plan descriptions", elapsed: "0:04" }, { who: "alpha", doing: "reading", note: "pricing-page.html" }, { who: "neon", doing: "rest" }] },
  { title: "Alpha speaks, the others work", say: "One bright orb. The working ones move, but stay quieter.", caption: MOMENT.caption,
    crew: [{ who: "conn", doing: "rest" }, { who: "claude", doing: "writing", note: "the plan descriptions", elapsed: "0:42" }, { who: "alpha", doing: "speaking" }, { who: "neon", doing: "thinking", note: "about trial lengths", elapsed: "0:18" }] },
  { title: "Claude is done, Neon needs you", say: "Amber is the only thing that asks for you.", caption: { who: "neon", text: "Should the trial be 14 days or 30?" },
    crew: [{ who: "conn", doing: "rest" }, { who: "claude", doing: "done", label: "Finished", note: "the plan descriptions" }, { who: "alpha", doing: "rest" }, { who: "neon", doing: "needs", note: "14 days or 30?" }] },
];

/** a 1920 x 1080 call, scaled down to sit in a page */
export function Small({ scale, children, light, className }: { scale: number; children: ReactNode; light?: boolean; className?: string }) {
  return (
    <div className={`relative overflow-hidden rounded-[18px] ${light ? "bg-[#f7f8fb]" : "bg-[#0c0e13]"} ${className ?? ""}`} style={{ width: 1920 * scale, height: 1080 * scale, ...(light ? { "--foreground": "#14161c", color: "#14161c" } as object : {}) }}>
      <div className="absolute left-0 top-0" style={{ width: 1920, height: 1080, transform: `scale(${scale})`, transformOrigin: "0 0" }}>{children}</div>
    </div>
  );
}

/** the middle of a call, without its bars: for comparing moments side by side */
export function Crop({ width, height, scale, moment, look, pearl, top = 70 }: { width: number; height: number; scale: number; moment?: Moment; look: Look; pearl?: boolean; top?: number }) {
  return (
    <div className="relative overflow-hidden rounded-[18px] bg-[#0c0e13]" style={{ width, height }}>
      <div className="absolute" style={{ width: 1920, height: 1080, left: width / 2 - 960 * scale, top: -top * scale, transform: `scale(${scale})`, transformOrigin: "0 0" }}><Call look={look} moment={moment} pearl={pearl} bare text={1 / scale * 0.78} /></div>
    </div>
  );
}
