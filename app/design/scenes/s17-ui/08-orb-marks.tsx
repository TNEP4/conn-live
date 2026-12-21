import { LivingOrb } from "@/components/living-orb";
import { lookOf, LOOK, type Look } from "@/lib/orb-look";
import { CLAUDE_INK, weightScale, type Ink } from "@/lib/mark-weight";
import { useFrameDark } from "./_theme";

export const meta = { title: "B231: every logo at Claude's visual weight", viewport: "laptop", description: "Test 5, 13:55:30 and 13:56:12: logos were sized by their box, so a wide bird logo read far too small and Codex's >_ (drawn small in a padded square) too. Each mark's ink is measured once and scaled to the weight of Claude's mark, its ink box centred. The numbers are the scale each mark gets." };

// the measured ink of each mark at the orbs' old size (0.8 of the square; claude.svg 17 Dec, scripts in the S17 report)
const INK: Record<string, Ink> = {
  claude: CLAUDE_INK,
  codex: { area: 0.0401, bw: 0.4188, bh: 0.3438, bx: 0.5, by: 0.5 },
  neon: { area: 0.1377, bw: 0.7844, bh: 0.7844, bx: 0.5, by: 0.5 },
  hermes: { area: 0.3183, bw: 0.725, bh: 0.7781, bx: 0.5, by: 0.5 },
};
const ROW: { name: string; look: Look; ink: string }[] = [
  { name: "Claude", look: LOOK.claude, ink: "claude" },
  { name: "Codex", look: lookOf("logo:codex", "#5B63F2"), ink: "codex" },
  { name: "Gemini", look: LOOK.gemini, ink: "neon" },
  { name: "Hermes", look: lookOf("logo:hermes", "#8A6A3B"), ink: "hermes" },
];

export default function Frame() {
  const dark = useFrameDark();
  return (
    <div className="flex min-h-screen w-full flex-col items-center justify-center gap-10 overflow-auto bg-background px-6 py-10 text-foreground">
      <div className="flex flex-wrap items-end justify-center gap-x-12 gap-y-8">
        {ROW.map((r) => (
          <div key={r.name} className="flex flex-col items-center gap-3" data-orb-mark={r.name}>
            <LivingOrb who={r.look} doing="rest" size={120} light={!dark} />
            <div className="text-[15px] font-medium">{r.name}</div>
            <div className="font-mono text-[12px] text-muted-foreground">x{weightScale(INK[r.ink]).toFixed(2)}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-end justify-center gap-x-12 gap-y-6">
        {ROW.map((r) => (
          <div key={r.name} className="flex w-[120px] justify-center">
            <LivingOrb who={r.look} doing="rest" size={36} light={!dark} />
          </div>
        ))}
      </div>
    </div>
  );
}
