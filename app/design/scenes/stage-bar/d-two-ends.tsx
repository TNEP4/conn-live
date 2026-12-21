import { ArrowClockwiseIcon, ArrowLeftIcon, ArrowSquareOutIcon, XIcon } from "@phosphor-icons/react";
import { ADDRESS, Apply, Btn, CLAUDE, Orb, Page, PROPOSAL, Room, State, Steps, TourControls, UpClose, WEDDING, cn } from "./_mock";

export const meta = { title: "D. One rail under the canvas", viewport: "monitor", description: "Option D (Nic, 15 Dec): the foot of the stage becomes a thin rail of its own, under the canvas, with three fixed places: the page left, the tour centre, a proposal right." };

/** a rail as wide as the stage, under the canvas: it takes its own row, so nothing covers the page */
function Rail({ tour = true, proposal, playing }: { tour?: boolean; proposal?: boolean; playing?: boolean }) {
  return (
    <div className="grid h-10 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 border-t bg-background/60 px-1.5 text-[12px] text-muted-foreground">
      <span className="flex min-w-0 items-center gap-0.5">
        <Btn label="Back"><ArrowLeftIcon size={13} /></Btn>
        <span className="flex min-w-0 items-center gap-1.5 px-1 font-mono text-[11.5px]" title={ADDRESS.full}><span className="size-1.5 shrink-0 rounded-full bg-live" /><span className="truncate">{tour ? ADDRESS.host : ADDRESS.full}</span></span>
        <Btn label="Reload"><ArrowClockwiseIcon size={13} /></Btn>
        <Btn label="Open in the browser"><ArrowSquareOutIcon size={13} /></Btn>
      </span>
      {tour ? (
        <span className="flex items-center gap-2">
          <Orb m={WEDDING} size={18} doing={playing ? "speaking" : undefined} />
          <Steps />
          <span className="tabular-nums">2 of 7</span>
          <span className="text-foreground">{playing ? "playing" : "waiting for you"}</span>
          <TourControls playing={playing} />
        </span>
      ) : <span />}
      <span className="flex min-w-0 items-center justify-end gap-1.5">
        {proposal && (
          <>
            <Orb m={CLAUDE} size={20} />
            <span className="truncate text-foreground">{PROPOSAL.short}</span>
            <Apply small />
            <Btn label="Not now"><XIcon size={11} /></Btn>
          </>
        )}
      </span>
    </div>
  );
}

export default () => (
  <Page title="D. One rail under the canvas, three fixed places" line="The stage gets a thin rail of its own under the canvas, like a player's or a browser's status bar. Each thing has a place it never leaves: the page on the left, the tour in the middle, a proposal on the right. Nothing floats over the canvas, so nothing can stack.">
    <div className="flex gap-12">
      <State label="A tour running, a proposal waiting" caption="Three zones, one line. The canvas is 40px shorter instead of covered. The tour reads as a player (seven ticks, the step, its buttons); the proposal sits where your eye ends, and Apply is the only filled button on the rail.">
        <Room split rail={<Rail proposal />} />
      </State>
      <State label="No tour: just a canvas" caption="The rail stays, mostly empty: the address on the left with its controls, nothing else. Being always there is the cost: 40px every time a canvas is on stage, even with nothing to say.">
        <Room rail={<Rail tour={false} />} />
      </State>
    </div>
    <UpClose label="Up close: the rail at the stage's real width, the tour playing" className="mt-7 w-[1808px]">
      <div className={cn("w-full overflow-hidden rounded-lg border bg-card")}><Rail proposal playing /></div>
    </UpClose>
  </Page>
);
