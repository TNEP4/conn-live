import { LivingOrb, type Look } from "../../orbs/living-orb-v1";
import { Call, MINUTE, Page, Small } from "./_shared";

export const meta = { title: "In light, and small", viewport: "monitor", description: "The same moment in the light theme for each direction, and every orb at the sizes of the top bar and the phone." };
const LOOKS: [Look, string][] = [["glass", "A. Glass"], ["lit", "B. Lit from inside"], ["rings", "C. Rings only"]];
export default () => (
  <Page title="In light, and small">
    <div className="mt-10 grid grid-cols-3 gap-7">
      {LOOKS.map(([look, name]) => (
        <div key={look}>
          <p className="mb-4 text-[20px] font-semibold">{name}</p>
          <Small scale={0.297} light><Call look={look} light pearl={look !== "rings"} /></Small>
          <div className="mt-[72px] space-y-[60px]">
            {[64, 40, 24].map((size) => (
              <div key={size} className="flex items-center">
                <span className="w-[76px] shrink-0 text-[15px] tabular-nums text-foreground/55">{size} px</span>
                <div className="flex items-center" style={{ gap: Math.max(26, size * 0.62) }}>
                  {MINUTE[2].crew.map((m, i) => <LivingOrb key={m.who} who={m.who} doing={m.doing} look={m.who === "conn" && look === "lit" ? "glass" : look} size={size} seed={i} mark={m.who !== "conn" || look === "rings"} />)}
                  <LivingOrb who="neon" doing="needs" look={look} size={size} />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  </Page>
);
