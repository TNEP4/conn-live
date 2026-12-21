import { LivingOrb, type Doing, type OrbWho } from "../../orbs/living-orb";
import { Call, MINUTE, Page, Small } from "./_shared";

export const meta = { title: "In light, and small", viewport: "monitor", description: "Two moments in the light theme, and the orbs at the sizes of the phone and the top bar." };
const ROW: [OrbWho, Doing][] = [["conn", "rest"], ["neon", "rest"], ["claude", "listening"], ["alpha", "speaking"], ["neon", "thinking"], ["alpha", "reading"], ["claude", "writing"], ["neon", "needs"], ["claude", "done"], ["alpha", "away"]];
export default () => (
  <Page title="In light, and small">
    <div className="mt-9 grid grid-cols-2 gap-8"><Small scale={0.45} light><Call light moment={MINUTE[2]} /></Small><Small scale={0.45} light><Call light moment={MINUTE[0]} /></Small></div>
    <div className="mt-[62px] space-y-[46px]">
      {[56, 28].map((size) => <div key={size} className="flex items-center"><span className="w-[110px] shrink-0 text-[16px] tabular-nums text-foreground/60">{size} px</span><div className="flex flex-1 justify-between pr-6">{ROW.map(([who, doing], i) => <span key={i} className="grid w-[120px] place-items-center"><LivingOrb who={who} doing={doing} size={size} seed={i} /></span>)}</div></div>)}
    </div>
  </Page>
);
