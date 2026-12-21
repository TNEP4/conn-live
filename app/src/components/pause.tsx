// The pause (offer_pause / view.pause): a calm full-stage card with the question to sit with and a soft timer.
// Agents stay silent meanwhile (the scheduler holds unsolicited speech). The human speaking or Resume ends it;
// the timer running out is visual only (decision 18).
import { PlayIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { memberOf, useRoster } from "@/lib/roster";
import { useStore } from "@/lib/store";
import { endPause } from "@/lib/view";
import type { View } from "@/lib/types";
import { CSS_MS } from "@/lib/spring";
import { LivingOrb } from "./living-orb";
import { Stay } from "./motion";

const ms = (x: string | number | undefined) => (x === undefined ? undefined : typeof x === "number" ? (x < 1e12 ? x * 1000 : x) : Date.parse(x) || undefined);

export function PauseOverlay() {
  const pause = useStore((s) => s.view.pause);
  return (
    <Stay show={!!pause} ms={CSS_MS.calm} className="m-calm absolute inset-0 z-40 grid place-items-center bg-background/70 px-6 backdrop-blur-xl">
      {pause && <PauseCard pause={pause} />}
    </Stay>
  );
}

function PauseCard({ pause }: { pause: NonNullable<View["pause"]> }) {
  const setBy = useStore((s) => s.view.by);
  const observer = useStore((s) => s.control === "other");
  const roster = useRoster();
  const dark = useStore((s) => s.dark);
  const [now, setNow] = useState(Date.now());
  const [since] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const until = ms(pause.until);
  const start = ms(pause.since) ?? (until && pause.seconds ? until - pause.seconds * 1000 : since);
  const total = until ? Math.max(1, until - start) : 60000;
  const left = until ? Math.max(0, until - now) : null;
  const frac = left === null ? 0 : 1 - left / total;
  const R = 54;
  const C = 2 * Math.PI * R;
  const secs = left === null ? 0 : Math.ceil(left / 1000);
  const who = pause.by ?? setBy ?? undefined;
  const by = who && roster.some((m) => m.id === who && m.kind !== "human") ? memberOf(roster, who).name : null;
  return (
      <div className="m-rise flex max-w-[620px] flex-col items-center text-center">
        <div className="relative grid size-[132px] place-items-center">
          <svg viewBox="0 0 132 132" className="absolute inset-0 -rotate-90" aria-hidden>
            <circle cx="66" cy="66" r={R} fill="none" stroke="currentColor" strokeWidth="2" className="text-border" />
            <circle cx="66" cy="66" r={R} fill="none" stroke="var(--voice)" strokeOpacity="0.55" strokeWidth="2" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - frac)} className="transition-[stroke-dashoffset] duration-300 ease-linear" />
          </svg>
          <LivingOrb who="conn" size={60} light={!dark} />
        </div>
        <div className="mt-7 flex items-center gap-2 text-[12px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
          {left === 0 ? "Take your time" : "A moment to think"}
          {left !== null && left > 0 && <span className="font-mono normal-case tracking-normal tabular-nums text-foreground/70">· {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}</span>}
        </div>
        <p className="mt-3 text-balance text-[30px] font-medium leading-tight tracking-tight">{pause.question}</p>
        <p className="mt-4 text-[13px] text-muted-foreground">{by ? `${by} will stay quiet` : "The room stays quiet"} until you speak.</p>
        {!observer && (
          <button type="button" onClick={() => endPause("resume clicked")} className="mt-7 flex h-10 items-center gap-2 rounded-full border bg-background px-4 text-[13.5px] font-medium shadow-sm hover:bg-muted">
            <PlayIcon size={14} weight="fill" />
            Resume
          </button>
        )}
      </div>
  );
}
