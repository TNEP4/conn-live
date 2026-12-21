import { LivingOrb, type Doing, type OrbWho } from "../../orbs/living-orb";
import { Page } from "./_shared";

export const meta = { title: "Every state", viewport: "monitor", description: "Ten states. The light inside the glass always makes the same move as the rings outside." };
const S: { who: OrbWho; doing: Doing; also?: Doing; name: string; out: string; inn: string }[] = [
  { who: "neon", doing: "rest", name: "Resting", out: "Calm lines, slowly breathing", inn: "Dark shadows, no light" },
  { who: "claude", doing: "listening", name: "Listening", out: "Your voice comes in, in green", inn: "Its light sinks to the middle" },
  { who: "alpha", doing: "speaking", name: "Speaking", out: "Rings open with the voice", inn: "Light swells with it" },
  { who: "neon", doing: "thinking", name: "Thinking", out: "Two lights circle it", inn: "Each one lights the glass" },
  { who: "alpha", doing: "reading", name: "Reading", out: "A bar of clear glass", inn: "Light travels with it" },
  { who: "claude", doing: "writing", name: "Writing", out: "The pen never stops", inn: "The glass is lit by the pen" },
  { who: "alpha", doing: "needs", name: "Needs you", out: "Amber, open at the top", inn: "Amber light comes in there" },
  { who: "claude", doing: "done", name: "Done", out: "The ring closes, a check", inn: "One bloom, then even light" },
  { who: "neon", doing: "away", name: "Away", out: "Its ring keeps the place", inn: "The orb steps back, no colour" },
  { who: "alpha", doing: "speaking", also: "writing", name: "Speaking while writing", out: "Both at once", inn: "Both at once" },
];
export default () => (
  <Page title="Glass: what the rings do, the light inside does too">
    <div className="mt-[86px] grid grid-cols-5 gap-x-4 gap-y-[92px]">
      {S.map((s, i) => (
        <div key={s.name} className="flex flex-col items-center text-center">
          <LivingOrb who={s.who} doing={s.doing} also={s.also} size={178} seed={i} />
          <span className="mt-[62px] flex items-center gap-3.5 text-[20px] font-semibold" style={s.doing === "needs" ? { color: "#F5B544" } : undefined}><LivingOrb who={s.who} doing={s.doing} also={s.also} size={26} seed={i} />{s.name}</span>
          <span className="mt-1.5 text-[16px] leading-snug text-foreground/60">{s.out}{s.also ? "" : <><br />{s.inn}</>}</span>
        </div>
      ))}
    </div>
  </Page>
);
