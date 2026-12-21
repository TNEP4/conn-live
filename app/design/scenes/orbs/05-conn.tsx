import { LivingOrb, type Doing, type OrbWho } from "../../orbs/living-orb";
import { Page } from "./_shared";

export const meta = { title: "Conn, the pearl", viewport: "monitor", description: "Conn's six states: no logo, mother of pearl, green while it hears you." };
const S: { name: string; doing: Doing; tint?: OrbWho; how: string }[] = [
  { name: "Ready", doing: "rest", how: "In shadow, breathing" }, { name: "Hearing you", doing: "listening", tint: "human", how: "Takes your green, and lets it in" }, { name: "Thinking", doing: "thinking", how: "Two lights, outside and in" },
  { name: "Speaking", doing: "speaking", how: "Light swells with its voice" }, { name: "Taking notes", doing: "writing", how: "The pen goes round and round" }, { name: "On hold", doing: "away", how: "Steps back, its place is kept" },
];
export default () => (
  <Page title="Conn, the pearl">
    <div className="mt-16 grid grid-cols-3 gap-y-12">
      {S.map((s, i) => <div key={s.name} className="flex flex-col items-center text-center"><div className="grid h-[320px] place-items-center"><LivingOrb who="conn" doing={s.doing} tint={s.tint} size={196} seed={i} /></div><p className="mt-2 text-[22px] font-semibold">{s.name}</p><p className="mt-1 text-[17px] text-foreground/65">{s.how}</p></div>)}
    </div>
  </Page>
);
