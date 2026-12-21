// The walkthrough controls: while the room plays an agent's tour or deck (server/walkthrough.mjs), the stage bar
// (stage-bar.tsx) carries who presents, where it is and back / pause / next / stop. The room handles them itself, like
// the spoken "next": no model round trip. 9 Dec: "go back to slide five" took 30 to 60 s through the director and
// Alpha's next turn.
// B43 (10 Dec): the bar reads the deck's own position ("Alpha deck · slide 6 of 11"), never the step of a restarted
// run, and every control says what it does on hover.
// Stage bar, option B (15 Dec): the tour owns the bar; its own pill is gone, and a proposal or the page join it there.
import { CaretLeftIcon, CaretRightIcon, PauseIcon, PlayIcon, StopIcon } from "@phosphor-icons/react";
import { doAction } from "@/lib/api";
import { useStore } from "@/lib/store";
import { tourCue } from "@/lib/tour-cue";
import { memberOf, useRoster } from "@/lib/roster";
import type { Walkthrough } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Tip } from "./primitives";
import { BAR_BTN, BarOrb } from "./stage-dock";

const steer = (op: string, n?: number) => void doAction("walkthrough.control", n === undefined ? { op } : { op, n }).catch(() => {});

/** "slide 6 of 11" on a deck, "step 4 of 9" otherwise; an answer added mid-tour says so */
export function position(w: Pick<Walkthrough, "at" | "n" | "slide" | "slides" | "inserted">): string {
  const at = w.slide ? `slide ${w.slide} of ${w.slides ?? w.slide}` : `step ${w.at + 1} of ${w.n}`;
  return w.inserted ? `${at} · an answer` : at;
}

/** who presents, the tour's name, where it is and why it is stopped */
export function TourWords({ w }: { w: Walkthrough }) {
  const who = memberOf(useRoster(), w.by);
  // B107 (review r1): why it paused, said where he looks ("paused: Sam moved the canvas (wheel)"): his own move, a question, a cut-in
  const label = w.status === "waiting" ? "waiting for you" : w.status === "paused" ? (w.why ? `paused: ${w.why}` : "paused") : null;
  const unit = w.slide ? "slide" : "step";
  const about = `${who.name} presents. ${w.pace === "wait" ? `It waits for you after each ${unit}: say "next" or "continue".` : `It plays through on its own.`} Ask a question any time: it pauses and ${who.name} answers.`;
  return (
    <Tip label={about}>
      <span className="flex min-w-0 shrink items-center gap-1.5" data-tour-words="">
        <BarOrb id={w.by} />
        <span className="min-w-0 max-w-[200px] truncate @max-[560px]/bar:hidden">{w.title || `${who.name}'s walkthrough`}</span>
        {/* on a narrow stage the words give way, the why first, then where it is; the buttons never (review P1) */}
        <span className="min-w-[4ch] shrink truncate tabular-nums" title={position(w)}>
          <span className="@max-[560px]/bar:hidden">· </span>
          {position(w)}
        </span>
        {label && <span className="min-w-0 max-w-[240px] shrink-[4] truncate text-foreground" title={label}>· {label}</span>}
      </span>
    </Tip>
  );
}

/** back / pause or continue / next / stop */
export function TourControls({ w }: { w: Walkthrough }) {
  const running = w.status === "playing" || w.status === "starting";
  const unit = w.slide ? "slide" : "step";
  const btn = cn(BAR_BTN, "disabled:opacity-40");
  return (
    <span className="flex shrink-0 items-center">
      <Tip label={`Previous ${unit} (or say "back")`}>
        <button type="button" aria-label={`Previous ${unit}`} disabled={w.at === 0} className={btn} onClick={() => steer("back")}>
          <CaretLeftIcon size={13} />
        </button>
      </Tip>
      {running ? (
        <Tip label={`Pause here (or say "pause"); a question pauses it too`}>
          <button type="button" aria-label="Pause the walkthrough" className={btn} onClick={() => steer("pause")}>
            <PauseIcon size={13} />
          </button>
        </Tip>
      ) : (
        <Tip label={`Continue from here (or say "continue")`}>
          <button type="button" aria-label="Continue the walkthrough" className={btn} onClick={() => steer("resume")}>
            <PlayIcon size={13} />
          </button>
        </Tip>
      )}
      <Tip label={`Next ${unit} (or say "next")`}>
        <button type="button" aria-label={`Next ${unit}`} className={btn} onClick={() => steer("next")}>
          <CaretRightIcon size={13} />
        </button>
      </Tip>
      <Tip label={`End the walkthrough (or say "stop the tour")`}>
        <button type="button" aria-label="Stop the walkthrough" className={btn} onClick={() => steer("stop")}>
          <StopIcon size={12} />
        </button>
      </Tip>
    </span>
  );
}

/** B279: the tour's place in the top bar, beside the agenda pill ("Alpha presents · 7/23 · waiting"): the stage bar
 *  with its controls shows only while the pointer is over the stage. */
export function TourCue({ compact }: { compact?: boolean }) {
  const w = useStore((s) => s.walkthrough);
  const roster = useRoster();
  const who = w ? memberOf(roster, w.by) : null;
  // the orb minimised: the live pill already says who has the floor, so the cue keeps where and why ("7/23 · waiting")
  const full = w && who ? tourCue(w, who.name) : null;
  const cue = compact && full ? full.split(" · ").slice(1).join(" · ") : full;
  if (!w || !cue) return null;
  const still = w.status === "waiting" || w.status === "paused";
  return (
    <span data-tour-cue="" aria-label={full ?? undefined} title={`${w.title || `${who!.name}'s walkthrough`}: ${position(w)}${still ? ". Say next or continue" : ""}`} className="m-fade flex h-7 min-w-0 shrink items-center gap-1.5 whitespace-nowrap rounded-full px-1.5 text-xs text-muted-foreground">
      <BarOrb id={w.by} size={16} />
      <span className="min-w-0 truncate tabular-nums">
        {cue.split(" · ").map((part, i) => (
          <span key={i} className={cn(((i === 0 && !compact) || (part === "waiting" || part === "paused")) && "text-foreground")}>
            {i > 0 && <span aria-hidden> · </span>}
            {part}
          </span>
        ))}
      </span>
    </span>
  );
}
