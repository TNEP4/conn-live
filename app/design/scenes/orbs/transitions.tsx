import { useEffect, useState } from "react";
import { DOING_TEXT, LivingOrb, ORB, type Doing, type OrbWho } from "../../orbs/living-orb";
import { Page } from "./_shared";

export const meta = { title: "Try the transitions", viewport: "monitor", description: "Press P, then click any state, as fast as you like. Until you click, it tours them on its own. On the right, four journeys an orb makes all day." };
const ALL: Doing[] = ["rest", "listening", "thinking", "reading", "writing", "speaking", "needs", "done", "away"];
const TOUR: Doing[] = ["rest", "listening", "thinking", "reading", "writing", "done", "rest", "speaking", "needs", "listening", "speaking", "rest", "away"];
const name = (d: Doing) => DOING_TEXT[d] || "Resting";
const LOOPS: { who: OrbWho; title: string; steps: [Doing, number][]; tint?: boolean }[] = [
  { who: "conn", title: "Conn answers you", tint: true, steps: [["rest", 1800], ["listening", 2800], ["thinking", 1300], ["speaking", 3000]] },
  { who: "claude", title: "A task, start to finish", steps: [["rest", 1600], ["reading", 2600], ["thinking", 2200], ["writing", 3600], ["done", 2400]] },
  { who: "alpha", title: "You cut in", steps: [["speaking", 2600], ["listening", 1700], ["speaking", 2400], ["rest", 2200]] },
  { who: "neon", title: "Stuck, then back", steps: [["thinking", 2400], ["needs", 3000], ["thinking", 1800], ["away", 2600], ["rest", 1800]] },
];
function Loop({ who, title, steps, tint }: (typeof LOOPS)[number]) {
  const [i, set] = useState(0);
  useEffect(() => { const t = setTimeout(() => set((i + 1) % steps.length), steps[i][1]); return () => clearTimeout(t); }, [i, steps]);
  const d = steps[i][0];
  return (
    <div className="flex items-center gap-14 py-[44px] pl-8">
      <LivingOrb who={who} doing={d} tint={tint && d === "listening" ? "human" : undefined} size={112} />
      <div><p className="text-[21px] font-semibold">{title}</p><p className="mt-1 text-[17px] text-foreground/65">{steps.map((s, j) => <span key={j} className={j === i ? "font-medium text-foreground" : ""}>{j ? " · " : ""}{name(s[0])}</span>)}</p></div>
    </div>
  );
}
export default function Frame() {
  const [who, setWho] = useState<OrbWho>("alpha"), [d, set] = useState<Doing>("rest"), [mine, take] = useState(false), [n, next] = useState(0);
  useEffect(() => { if (mine) return; const t = setTimeout(() => { next(n + 1); set(TOUR[(n + 1) % TOUR.length]); }, 2400); return () => clearTimeout(t); }, [n, mine]);
  const chip = (on: boolean) => `h-11 rounded-full px-5 text-[17px] outline-offset-2 transition-colors focus-visible:outline-2 focus-visible:outline-foreground ${on ? "bg-foreground text-background" : "bg-foreground/[.08] text-foreground/85 hover:bg-foreground/[.16]"}`;
  return (
    <Page title="Try the transitions">
      <div className="mt-2 grid h-[860px] grid-cols-[1fr_640px] gap-10">
        <div className="flex flex-col items-center">
          <div className="grid flex-1 place-items-center"><LivingOrb who={who} doing={d} tint={who === "conn" && d === "listening" ? "human" : undefined} size={300} /></div>
          <div className="flex max-w-[860px] flex-wrap justify-center gap-2.5">{ALL.map((x) => <button key={x} type="button" className={chip(x === d)} aria-pressed={x === d} onClick={() => { take(true); set(x); }}>{name(x)}</button>)}</div>
          <div className="mt-6 flex items-center gap-2.5">{(["conn", "claude", "alpha", "neon"] as const).map((x) => <button key={x} type="button" className={chip(x === who)} aria-pressed={x === who} onClick={() => setWho(x)}>{ORB[x].name}</button>)}
            <button type="button" className={`${chip(false)} ml-6`} disabled={!mine} style={{ opacity: mine ? 1 : 0.5 }} onClick={() => { take(false); next(n + 1); }}>{mine ? "Play the tour" : "Playing the tour"}</button></div>
        </div>
        <div className="flex flex-col justify-center">{LOOPS.map((l) => <Loop key={l.who} {...l} />)}</div>
      </div>
    </Page>
  );
}
