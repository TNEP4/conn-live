import { Member, MOMENT, cn, useLight, LIVE, type Option } from "./_kit";
import { A, B, C, D, E, TODAY, VERDICT } from "./_options";

export const meta = { title: "Compare the options", viewport: "monitor", description: "Today and the five options side by side on the hard case: Claude is writing and has a line you missed, Codex waits on a question. Per option, what reads at a glance and what stays ambiguous. Recommended: e, the words instead of a dot." };

const ROWS: { key: keyof typeof VERDICT; letter: string; opt: Option; rec?: boolean }[] = [
  { key: "today", letter: "", opt: TODAY },
  { key: "a", letter: "a", opt: A },
  { key: "b", letter: "b", opt: B },
  { key: "c", letter: "c", opt: C },
  { key: "d", letter: "d", opt: D },
  { key: "e", letter: "e", opt: E, rec: true },
];

export default function Compare() {
  const light = useLight();
  return (
    <div className="h-screen w-screen overflow-hidden bg-background text-foreground antialiased">
      <div className="px-12 pt-8">
        <h1 className="text-[26px] font-semibold tracking-tight">Orb status: the options side by side</h1>
        <p className="mt-1 text-[14.5px] leading-relaxed text-muted-foreground">The hard case for each: Claude is writing and posted a line you missed (two things at once), Codex waits on your answer. An unread line is a message to you, not a state of the agent.</p>
      </div>
      <div className="mx-12 mt-5 grid grid-cols-[250px_440px_1fr_1fr] gap-x-6 border-b pb-2 text-[11.5px] font-medium uppercase tracking-wide text-muted-foreground">
        <span>Option</span><span>Claude and Codex</span><span>Reads at a glance</span><span>Ambiguous</span>
      </div>
      {ROWS.map((r, i) => (
        <div key={r.key} data-part={`row-${r.key}`} className={cn("mx-12 grid grid-cols-[250px_440px_1fr_1fr] items-center gap-x-6 border-b py-1", r.rec && "rounded-xl border-transparent ring-2")} style={r.rec ? { ["--tw-ring-color" as string]: "rgba(63,194,122,.55)", background: "rgba(63,194,122,.06)" } : undefined}>
          <div className="flex items-center gap-2.5 pl-2">
            <span className={cn("grid size-7 shrink-0 place-items-center rounded-full text-[13px] font-semibold", r.letter ? "bg-foreground text-background" : "border border-dashed text-muted-foreground")}>{r.letter || "now"}</span>
            <div className="leading-tight">
              <div className="text-[14.5px] font-semibold">{VERDICT[r.key].title}</div>
              {r.rec && <div className="mt-1 text-[12px] font-semibold" style={{ color: LIVE }}>Recommended</div>}
            </div>
          </div>
          <div className="flex items-start overflow-hidden pt-2" style={{ height: r.rec ? 150 : 118 }}>
            <div className="flex w-[220px] justify-center overflow-hidden"><Member s={MOMENT.claude} glass={46} opt={r.opt} light={light} seed={i} /></div>
            <div className="flex w-[220px] justify-center overflow-hidden"><Member s={MOMENT.codex} glass={46} opt={r.opt} light={light} seed={i + 7} /></div>
          </div>
          <p className="text-[13.5px] leading-relaxed">{VERDICT[r.key].good}</p>
          <p className="text-[13.5px] leading-relaxed text-foreground/75">{VERDICT[r.key].bad}</p>
        </div>
      ))}
      <div data-part="recommendation" className="mx-12 mt-3 rounded-xl border px-4 py-3 text-[14px] leading-relaxed">
        <span className="font-semibold" style={{ color: LIVE }}>Recommendation: e, with a's dock count. </span>
        The orb shows only what the agent does (today's motion and status line, amber when it waits); a missed line shows as its own first words under the name, so it explains itself and needs no legend. If e feels too busy, d is the cheap fallback: same idea, a glyph instead of the words.
      </div>
    </div>
  );
}
