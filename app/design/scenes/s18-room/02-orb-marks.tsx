import { LivingOrb } from "@/components/living-orb";
import { lookOf, LOOK, type Look } from "@/lib/orb-look";
import { MARK_MAX } from "@/lib/mark-weight";
import { useMarkFit } from "@/lib/mark-measure";
import claudeLogo from "@/assets/claude.svg";
import codexLogo from "@/assets/codex.svg";
import antigravityLogo from "@/assets/antigravity.svg";
import geminiLogo from "@/assets/gemini.svg";
import { useFrameDark } from "./_theme";

export const meta = { title: "B265: Codex at x1.6, an Antigravity agent in Antigravity's mark", viewport: "laptop", description: "Test 6, 15:35: the Codex logo was a little too big after B231 (x1.95: a line drawing's thin ink makes the weight formula overshoot, and two strokes read heavier than Claude's filled mark beside it). It is held at x1.6. Neon ran on Antigravity in Gemini's spark: it now wears Google Antigravity's own arch. The spark stays for an agent on a plain Gemini engine. Under each orb, the scale its mark gets, measured live from its file as the orbs do (and the formula's own where it is capped)." };

const ROW: { name: string; look: Look; file: string; max?: number }[] = [
  { name: "Claude", look: LOOK.claude, file: claudeLogo },
  { name: "Codex", look: lookOf("logo:codex", "#5B63F2"), file: codexLogo, max: MARK_MAX["logo:codex"] },
  { name: "Antigravity agent", look: LOOK.gemini, file: antigravityLogo },
  { name: "Gemini engine", look: lookOf("spark", "#4E82EE"), file: geminiLogo },
];

function Scale({ file, max }: { file: string; max?: number }) {
  const own = useMarkFit(file).scale;
  const got = Math.min(own, max ?? Infinity);
  return <div className="font-mono text-[12px] text-muted-foreground" data-mark-scale={got.toFixed(2)}>x{got.toFixed(2)}{got < own - 0.005 ? ` (was x${own.toFixed(2)})` : ""}</div>;
}

export default function Frame() {
  const dark = useFrameDark();
  return (
    <div className="flex min-h-screen w-full flex-col items-center justify-center gap-10 overflow-auto bg-background px-6 py-10 text-foreground">
      <div className="flex flex-wrap items-end justify-center gap-x-12 gap-y-8">
        {ROW.map((r) => (
          <div key={r.name} className="flex flex-col items-center gap-3" data-orb-mark={r.name}>
            <LivingOrb who={r.look} doing="rest" size={120} light={!dark} />
            <div className="text-[15px] font-medium">{r.name}</div>
            <Scale file={r.file} max={r.max} />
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
