import { LivingOrb, type Doing, type OrbWho } from "../../orbs/living-orb";
import { LivingOrb as V1 } from "../../orbs/living-orb-v1";
import { Page } from "./_shared";

export const meta = { title: "What changed since round 1", viewport: "monitor", description: "Round 1 above, now below, for the states Nic commented on." };
const S: { who: OrbWho; doing: Doing; name: string; now: string }[] = [
  { who: "neon", doing: "rest", name: "Resting", now: "Dark shadows instead of white light. Four calm lines, breathing." },
  { who: "neon", doing: "thinking", name: "Thinking", now: "Each light outside now has its own light inside." },
  { who: "claude", doing: "writing", name: "Writing", now: "Endless: the start fades as the pen goes on." },
  { who: "alpha", doing: "reading", name: "Reading", now: "The bar is clear glass. It magnifies what is under it." },
  { who: "alpha", doing: "speaking", name: "Speaking", now: "The light swells from the middle with the voice." },
  { who: "neon", doing: "away", name: "Away", now: "Steps back and loses its colour. Its ring keeps the place." },
];
export default () => (
  <Page title="What changed">
    <div className="mt-10 grid grid-cols-[90px_repeat(6,1fr)] items-center">
      <span />{S.map((s) => <p key={s.name} className="text-center text-[21px] font-semibold">{s.name}</p>)}
      <p className="text-[17px] text-foreground/60">Round 1</p>{S.map((s, i) => <div key={s.name} className="grid h-[330px] place-items-center"><V1 who={s.who} doing={s.doing} look="glass" size={150} seed={i} /></div>)}
      <p className="text-[17px] font-semibold">Now</p>{S.map((s, i) => <div key={s.name} className="grid h-[330px] place-items-center"><LivingOrb who={s.who} doing={s.doing} size={150} seed={i} /></div>)}
      <span />{S.map((s) => <p key={s.name} className="mx-auto max-w-[230px] self-start text-center text-[16px] leading-snug text-foreground/65">{s.now}</p>)}
    </div>
  </Page>
);
