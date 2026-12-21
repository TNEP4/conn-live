import { LivingOrb, type AwayStyle, type RestStyle } from "../../orbs/living-orb";
import { Page } from "./_shared";

export const meta = { title: "Resting and Away: three ways each", viewport: "monitor", description: "The two states with an open choice. The first of each is used in the other frames." };
const REST: [RestStyle, string, string][] = [["lines", "1. Calm lines", "Four lines that nearly touch, breathing"], ["ripple", "2. Slow ripples", "Rings drift outward, very faint"], ["eclipse", "3. Eclipse", "In shadow, with a lit edge and one line"]];
const AWAY: [AwayStyle, string, string][] = [["seat", "1. Stepped back", "Smaller, grey, its place kept by a ring"], ["frost", "2. Frosted", "The glass has clouded over"], ["empty", "3. Empty glass", "Only the clear glass is left"]];
export default () => (
  <Page title="Resting and Away: three ways each">
    {([["Resting", REST], ["Away", AWAY]] as const).map(([name, list], r) => (
      <div key={name} className="mt-9 grid grid-cols-[150px_repeat(3,1fr)] items-center">
        <p className="text-[24px] font-semibold">{name}</p>
        {list.map(([id, title, text], i) => (
          <div key={id} className="flex flex-col items-center">
            <div className="flex h-[290px] items-center gap-[74px]">
              {(["claude", "neon", "conn"] as const).map((who, j) => <LivingOrb key={who} who={who} doing={r ? "away" : "rest"} rest={r ? undefined : (id as RestStyle)} away={r ? (id as AwayStyle) : undefined} size={104} seed={i + j * 2} />)}
            </div>
            <p className="text-[20px] font-semibold">{title}</p><p className="mt-1 text-[16px] text-foreground/65">{text}</p>
          </div>
        ))}
      </div>
    ))}
  </Page>
);
