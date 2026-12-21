import { useEffect, type ReactNode } from "react";
import { ClosedCaptioningIcon, MicrophoneIcon, PauseIcon, PhoneXIcon, PresentationIcon } from "@phosphor-icons/react";
import { DOING_TEXT, LabelledOrb, LivingOrb, ORB, type Doing, type OrbWho } from "../../orbs/living-orb";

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
/** Alpha is speaking, Claude writes, Neon reads, Conn steps back */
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

export function TopBar({ crew, light }: { crew: Member[]; light?: boolean }) {
  return (
    <header className="absolute inset-x-0 top-0 flex h-[72px] items-center gap-4 px-8">
      <LivingOrb who="conn" doing="rest" size={22} light={light} />
      <span className="text-[19px] font-semibold tracking-tight">Conn</span>
      <span className="h-5 w-px bg-foreground/15" />
      <span className="text-[17px]">Pricing page</span>
      <span className="rounded-full bg-foreground/[.07] px-3.5 py-1 text-[14px] text-foreground/70">Price points · 1 of 4 done</span>
      <div className="ml-auto flex items-center gap-5">
        <span className="text-[15px] tabular-nums text-foreground/65">21 min left</span>
        <div className="flex items-center gap-4">{crew.map((m) => <span key={m.who} title={`${ORB[m.who].name}: ${DOING_TEXT[m.doing] || "Resting"}`}><LivingOrb who={m.who} doing={m.doing} also={m.also} tint={m.tint} size={30} light={light} /></span>)}</div>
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
export function Call({ moment = MOMENT, light, bare, text = 1 }: { /** larger words, for a call shown small */ text?: number; moment?: Moment; light?: boolean; bare?: boolean }) {
  const cap = moment.caption;
  return (
    <div className="absolute inset-0">
      <svg className="absolute inset-0 size-full" aria-hidden><path d="M560 306 Q 660 226 810 200 M1110 200 Q 1260 226 1360 306" fill="none" stroke="currentColor" strokeOpacity=".16" strokeWidth="1.5" strokeDasharray="1 9" strokeLinecap="round" /></svg>
      {!bare && <TopBar crew={moment.crew} light={light} />}
      {moment.crew.map((m, i) => {
        const size = m.who === "conn" ? 208 : 156, up = m.doing === "speaking" ? 1.14 : 1, [x, y] = AT[m.who];
        return (
          <div key={m.who} className="absolute" style={{ left: x, top: y - size / 2, transform: "translateX(-50%)" }}>
            <div style={{ transform: `scale(${up})`, transformOrigin: `50% ${size / 2}px`, transition: "transform .6s cubic-bezier(.2,.8,.2,1)" }}>
              <LabelledOrb {...m} size={size} seed={i} light={light} textScale={text} />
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

export function RoomFrame({ moment }: { moment?: Moment }) {
  useEffect(() => { document.documentElement.classList.add("dark"); }, []);
  return <div className="dark relative h-screen w-screen overflow-hidden bg-[#08090c] text-foreground antialiased"><Call moment={moment} /></div>;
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
export function Crop({ width, height, scale, moment, top = 70 }: { width: number; height: number; scale: number; moment?: Moment; top?: number }) {
  return (
    <div className="relative overflow-hidden rounded-[18px] bg-[#0c0e13]" style={{ width, height }}>
      <div className="absolute" style={{ width: 1920, height: 1080, left: width / 2 - 960 * scale, top: -top * scale, transform: `scale(${scale})`, transformOrigin: "0 0" }}><Call moment={moment} bare text={1 / scale * 0.78} /></div>
    </div>
  );
}
