import { useEffect, useState } from "react";
import { setState, useStore } from "@/lib/store";
import { Room } from "../../harness/room";
import { layout, quiet, speak } from "../motion/_play";
import { CHOICES, InTheBar, Logo, Pick, type Choice } from "./_live";

export const meta = { title: "A whole call, with each logo", viewport: "laptop-tall", description: "The real room goes from closed to joined to over, by itself. Press P, then click a version to put it in the top bar." };

const MOMENTS: [string, () => void, number][] = [
  ["Before you join", () => { quiet(); layout("talk"); setState({ conn: "ready", held: false, ended: false, startedAt: undefined, control: "free" }); }, 3800],
  ["You join: Conn is here", () => setState({ conn: "live", startedAt: Date.now(), control: "mine" }), 3000],
  ["You speak", () => speak("human"), 2800],
  ["Conn answers", () => speak("voice"), 3400],
  ["To the document", () => { quiet(); layout("work"); }, 2400],
  ["Claude speaks", () => speak("director"), 3600],
  ["On hold", () => { quiet(); setState({ held: true }); }, 3400],
  ["Back in the call", () => setState({ held: false }), 2800],
];
export default function Frame() {
  const [choice, pick] = useState<Choice>("colour"), [i, next] = useState(-1);
  const loaded = useStore((s) => s.loaded), dark = useStore((s) => s.dark), awake = useStore((s) => s.conn === "live" && !s.held);
  useEffect(() => {
    if (!loaded) return;
    const t = setTimeout(() => { const k = (i + 1) % MOMENTS.length; MOMENTS[k][1](); next(k); }, i < 0 ? 900 : MOMENTS[i][2]);
    return () => clearTimeout(t);
  }, [i, loaded]);
  return (
    <div className="h-dvh overflow-hidden bg-background text-foreground [&_.h-dvh]:!h-[900px]">
      <Room loose /><InTheBar choice={choice} />
      <div className="relative z-[100] flex h-[calc(100dvh-900px)] items-center gap-10 border-t-2 border-foreground/15 bg-muted/40 px-6">
        <Pick now={choice} pick={pick} />
        <p className="text-[19px] font-medium">{i < 0 ? "Starting" : MOMENTS[i][0]}</p>
        <div className="ml-auto flex items-center gap-7">{CHOICES.map((c) => <span key={c.id} className="flex items-center gap-2 text-[15px] text-foreground/70"><Logo choice={c.id} awake={awake} zoom={3} light={!dark} />{c.tag}</span>)}</div>
      </div>
    </div>
  );
}
