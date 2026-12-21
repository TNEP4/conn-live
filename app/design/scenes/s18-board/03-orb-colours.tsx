import { LivingOrb } from "@/components/living-orb";
import { lookOf, LOOK } from "@/lib/orb-look";
import { BOARD } from "./_board";
import { useFrameDark } from "../s17-ui/_theme";

export const meta = { title: "B259: one colour per agent, its orb's", viewport: "laptop", description: "Neon was added with green (#1F9D55) and its orb stayed purple, so the board's votes used the wrong colour. An agent on Antigravity (or Gemini) now wears the colour it was given; the room hands the same hue to agents (state.json cast, status) and to the board's vote circles." };

const ROW = [
  { name: "Neon before", look: LOOK.gemini, note: "#1F9D55, drawn purple" },
  { name: "Neon now", look: lookOf("logo:antigravity", "#1F9D55"), note: "#1F9D55" },
  { name: "Codex", look: lookOf("logo:codex", "#5B63F2"), note: "#5B63F2" },
  { name: "Claude", look: LOOK.claude, note: LOOK.claude.paint.hue },
];

export default function Frame() {
  const dark = useFrameDark();
  const votes = BOARD.cast.filter((c) => ["neon", "codex", "director", "human"].includes(c.id));
  return (
    <div className="flex min-h-screen w-full flex-col items-center justify-center gap-12 bg-background px-6 py-10 text-foreground">
      <div className="flex flex-wrap items-end justify-center gap-x-14 gap-y-8">
        {ROW.map((r) => (
          <div key={r.name} className="flex w-[150px] flex-col items-center gap-3 text-center">
            <LivingOrb who={r.look} doing="rest" size={110} light={!dark} />
            <div className="text-[15px] font-medium">{r.name}</div>
            <div className="font-mono text-[12px] text-muted-foreground">{r.note}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-col items-center gap-3">
        <div className="text-[13px] text-muted-foreground">On the board: the same colours, from the room's cast</div>
        <div className="flex items-center gap-5">
          {votes.map((c) => (
            <div key={c.id} className="flex items-center gap-2 text-[13px]">
              <span className="grid size-7 place-items-center rounded-full text-[13px] font-medium text-white" style={{ background: c.color }}>{c.initial}</span>
              {c.name}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
