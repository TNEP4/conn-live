import { LivingOrb, type Doing, type Look, type OrbWho } from "../../orbs/living-orb-v1";
import { Page } from "./_shared";

export const meta = { title: "Conn, on its own", viewport: "monitor", description: "Conn's six states in each direction. Conn is the room's voice, so it can be a pearl with no logo, an open ring lit in dark glass, or the open rings alone." };

const COLS: { name: string; doing: Doing; tint?: OrbWho; how: string }[] = [
  { name: "Ready", doing: "rest", how: "Pearl, almost still" },
  { name: "Hearing you", doing: "listening", tint: "human", how: "Takes your green" },
  { name: "Thinking", doing: "thinking", how: "Two lights circle it" },
  { name: "Speaking", doing: "speaking", how: "Full light, rings open" },
  { name: "On hold", doing: "away", how: "The light is out" },
];
const ROWS: { look: Look; name: string; text: string; mark: boolean }[] = [
  { look: "glass", name: "A. Pearl", text: "No logo. The first orb, kept as it was, in mother of pearl.", mark: false },
  { look: "lit", name: "B. Lit ring", text: "Dark glass. Conn's open ring is the light inside.", mark: true },
  { look: "rings", name: "C. Open rings", text: "The living rings stay open on one side and draw the C.", mark: true },
];
export default () => (
  <Page title="Conn: the voice of the room">
    <div className="mt-6 grid grid-cols-[250px_repeat(5,1fr)] items-center gap-y-3">
      <span />
      {COLS.map((c) => <div key={c.name} className="text-center"><p className="text-[19px] font-semibold">{c.name}</p><p className="text-[15px] text-foreground/60">{c.how}</p></div>)}
      {ROWS.map((r, i) => [
        <div key={r.look} className="pr-6"><p className="text-[21px] font-semibold">{r.name}</p><p className="mt-1.5 text-[16px] leading-snug text-foreground/65">{r.text}</p></div>,
        ...COLS.map((c, j) => <div key={r.look + c.name} className="grid h-[272px] place-items-center"><LivingOrb who="conn" look={r.look} doing={c.doing} tint={c.tint} mark={r.mark} size={146} seed={i + j * 2} /></div>),
      ])}
    </div>
  </Page>
);
