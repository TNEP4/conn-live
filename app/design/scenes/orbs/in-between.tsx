import { LivingOrb, type Doing, type OrbWho } from "../../orbs/living-orb";
import { Page } from "./_shared";

export const meta = { title: "In between: the changes, frame by frame", viewport: "monitor", description: "Six everyday changes, stopped at eight moments. No state fades out: the same lines and lights take the next shape." };
const MS = [0, 80, 160, 260, 380, 540, 760, 1300];
const ROWS: { who: OrbWho; from: Doing; to: Doing; name: string; how: string; tint?: OrbWho }[] = [
  { who: "alpha", from: "rest", to: "speaking", name: "Resting to speaking", how: "The calm lines open into the voice" },
  { who: "alpha", from: "speaking", to: "rest", name: "Speaking to resting", how: "It breathes out, the last ring still leaves" },
  { who: "neon", from: "rest", to: "thinking", name: "Resting to thinking", how: "Two of the lines tilt into orbits" },
  { who: "claude", from: "thinking", to: "writing", name: "Thinking to writing", how: "The light on the orbit becomes the pen" },
  { who: "claude", from: "writing", to: "done", name: "Writing to done", how: "The line closes, then the check lands" },
  { who: "neon", from: "reading", to: "needs", name: "Reading to needs you", how: "The light goes up to the opening" },
];
export default () => (
  <Page title="In between: no state fades out, the lines and lights take the next shape">
    <div className="mt-5 grid grid-cols-[250px_repeat(8,1fr)] items-center">
      <span />{MS.map((m) => <p key={m} className="text-center text-[16px] tabular-nums text-foreground/60">{m < 1000 ? `${m} ms` : `${m / 1000} s`}</p>)}
      {ROWS.map((r, i) => [
        <div key={r.name} className="pr-4"><p className="text-[19px] font-semibold leading-tight">{r.name}</p><p className="mt-1 text-[15px] leading-snug text-foreground/65">{r.how}</p></div>,
        ...MS.map((m) => <div key={r.name + m} className="grid h-[146px] place-items-center"><LivingOrb who={r.who} doing={r.to} film={{ from: r.from, ms: m }} size={82} seed={i} /></div>),
      ])}
    </div>
  </Page>
);
