// *.ladder.md: the same idea at four levels (`## Level 1` .. `## Level 4`), revealed one at a time.
// "Next level" reveals the next; a highlight such as "Level 3" (view.stage.highlight) reveals up to it.
import { ArrowDownIcon, CircleNotchIcon } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { MarkdownBody, useText } from "./common";

type Level = { n: number; title: string; body: string };
const DEFAULT_TITLES = ["For a child", "For a 12-year-old", "High school", "Graduate"];

export function parseLadder(md: string): { intro: string; levels: Level[] } {
  const re = /^##\s+Level\s+(\d+)\b[ \t]*[:.\-]?[ \t]*(.*)$/gim;
  const marks: { n: number; title: string; at: number; end: number }[] = [];
  for (let m = re.exec(md); m; m = re.exec(md)) marks.push({ n: Number(m[1]), title: m[2].trim(), at: m.index, end: m.index + m[0].length });
  if (!marks.length) return { intro: md, levels: [] };
  return {
    intro: md.slice(0, marks[0].at).trim(),
    levels: marks.map((k, i) => ({ n: k.n, title: k.title || DEFAULT_TITLES[k.n - 1] || `Level ${k.n}`, body: md.slice(k.end, marks[i + 1]?.at ?? md.length).trim() })),
  };
}

/** revealed count per artifact, kept across tab switches */
const revealed = new Map<string, number>();

export function LadderView({ a }: { a: Artifact }) {
  const text = useText(a);
  const highlight = useStore((s) => (s.view.stage.tab === a.id ? s.view.stage.highlight : null));
  const { intro, levels } = useMemo(() => parseLadder(text || ""), [text]);
  const [shown, setShown] = useState(() => revealed.get(a.id) ?? 1);
  const scroller = useRef<HTMLDivElement>(null);
  const lastRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const m = /level\s*(\d)/i.exec(highlight || "");
    if (m) setShown((s) => Math.max(s, Number(m[1])));
  }, [highlight]);
  useEffect(() => {
    revealed.set(a.id, shown);
    lastRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [shown, a.id]);
  if (text === null) return <div className="grid h-full place-items-center text-muted-foreground"><CircleNotchIcon className="animate-spin" /></div>;
  if (!levels.length) return <div className="h-full overflow-y-auto"><div className="mx-auto max-w-[680px] px-10 py-9"><MarkdownBody text={text} /></div></div>;
  const visible = levels.slice(0, shown);
  return (
    <div ref={scroller} className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[700px] px-10 py-9">
        <ol className="flex items-center gap-1.5" aria-label="Levels">
          {levels.map((l, i) => (
            <li key={l.n} className="flex flex-1 flex-col gap-1.5">
              <button type="button" onClick={() => setShown(Math.max(shown, i + 1))} className={cn("h-1 rounded-full transition-colors", i < shown ? "bg-voice" : "bg-muted")} aria-label={`Reveal level ${l.n}`} />
              <span className={cn("truncate text-[11px]", i < shown ? "text-foreground" : "text-muted-foreground/70")}>
                {l.n}. {l.title}
              </span>
            </li>
          ))}
        </ol>
        {intro && <MarkdownBody text={intro} className="mt-6" />}
        <div className="mt-6 space-y-5">
          {visible.map((l, i) => {
            const latest = i === visible.length - 1;
            return (
              <section
                key={l.n}
                ref={latest ? lastRef : undefined}
                className={cn("scroll-mt-6 rounded-2xl border px-6 py-5 transition-colors animate-in fade-in-0 slide-in-from-bottom-2 duration-300", latest ? "bg-card shadow-[0_10px_40px_-24px_rgb(0_0_0/0.35)]" : "border-transparent bg-muted/40")}
              >
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-[11.5px] text-muted-foreground">Level {l.n}</span>
                  <span className={cn("text-[15px] font-semibold", !latest && "text-muted-foreground")}>{l.title}</span>
                </div>
                <MarkdownBody text={l.body} className={cn("mt-2", !latest && "opacity-75")} />
              </section>
            );
          })}
        </div>
        <div className="mt-6 flex items-center gap-3 pb-6">
          {shown < levels.length ? (
            <button type="button" onClick={() => setShown(shown + 1)} className="flex h-9 items-center gap-2 rounded-full bg-foreground px-4 text-[13px] font-medium text-background hover:opacity-90">
              <ArrowDownIcon size={13} weight="bold" />
              Next level
            </button>
          ) : (
            <span className="text-[12.5px] text-muted-foreground">All {levels.length} levels. Explain it back in your own words?</span>
          )}
          {shown > 1 && (
            <button type="button" onClick={() => setShown(1)} className="text-[12.5px] text-muted-foreground hover:text-foreground">
              Start over
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
