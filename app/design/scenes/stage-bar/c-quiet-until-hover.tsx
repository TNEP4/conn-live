import { ArrowClockwiseIcon, ArrowLeftIcon, ArrowSquareOutIcon, CursorIcon } from "@phosphor-icons/react";
import { ADDRESS, Btn, CLAUDE, Orb, Page, PILL, ProposalChip, Room, Sep, State, Steps, TourControls, TourWords, UpClose, WEDDING, cn } from "./_mock";

export const meta = { title: "C. A quiet line that opens on hover", viewport: "monitor", description: "Option C (Nic, 15 Dec): at rest the foot of the stage is one slim line with no buttons; the pointer near it opens the full bar." };

/** at rest: no border, no buttons; where the tour is, and an orb when someone asks something */
function Line({ tour = true, proposal }: { tour?: boolean; proposal?: boolean }) {
  return (
    <div className="pointer-events-auto flex h-7 items-center gap-2 rounded-full bg-background/70 px-2.5 text-[11.5px] text-muted-foreground backdrop-blur">
      {tour ? (
        <>
          <span className="size-1.5 rounded-full" style={{ backgroundColor: WEDDING.color }} />
          <Steps />
          <span className="text-foreground">waiting for you</span>
        </>
      ) : (
        <span className="flex items-center gap-1.5 font-mono opacity-70"><span className="size-1.5 rounded-full bg-live" />{ADDRESS.host}</span>
      )}
      {proposal && (
        <span className="flex items-center gap-1 border-l pl-2">
          <Orb m={CLAUDE} size={18} doing="needs" />
          <span className="text-amber-700 dark:text-amber-400">1 suggestion</span>
        </span>
      )}
    </div>
  );
}

/** under the pointer: everything, as in B */
function Open({ tour = true, proposal }: { tour?: boolean; proposal?: boolean }) {
  return (
    <div className={cn(PILL, "gap-1 py-1 pl-1.5 pr-1")}>
      {tour && <><TourWords /><Sep className="ml-1.5" /><TourControls /><Sep /></>}
      {proposal && <><ProposalChip hides={!tour} /><Sep /></>}
      {!tour && <Btn label="Back"><ArrowLeftIcon size={13} /></Btn>}
      <span className="flex items-center gap-1.5 px-1 font-mono text-[11.5px]"><span className="size-1.5 rounded-full bg-live" />{tour ? ADDRESS.host : ADDRESS.full}</span>
      {!tour && <Btn label="Reload"><ArrowClockwiseIcon size={13} /></Btn>}
      <Btn label="Open in the browser"><ArrowSquareOutIcon size={13} /></Btn>
    </div>
  );
}

const Pointer = () => <CursorIcon size={22} weight="fill" className="pointer-events-none absolute -bottom-3 left-1/2 text-foreground drop-shadow" />;

export default () => (
  <Page title="C. A quiet line that opens on hover" line="At rest the foot of the stage is one slim line with no buttons and no border: where the tour is, and an orb when someone asks you something. Bring the pointer near it (or press a key) and the full bar opens in place.">
    <div className="flex gap-12">
      <State label="A tour running, a proposal waiting (at rest)" caption="Seven ticks and three words for the tour, Claude's orb in amber for the suggestion. The canvas keeps almost all of its foot. The risk: a suggestion you have to notice. Here it waits for you (no 30 second timeout) and Claude also says it aloud.">
        <Room split bar={<Line proposal />} />
      </State>
      <State label="No tour: just a canvas (at rest)" caption="Only the host, faint. The URL pill's Back, Reload, Open and corner buttons are gone until you reach for them.">
        <Room bar={<Line tour={false} />} />
      </State>
    </div>
    <div className="mt-7 flex gap-12">
      <UpClose label="Up close: under the pointer, with a tour and a proposal" className="w-[880px]">
        <div className="relative"><Open proposal /><Pointer /></div>
      </UpClose>
      <UpClose label="Up close: under the pointer, no tour" className="w-[880px]">
        <div className="relative"><Open tour={false} /><Pointer /></div>
      </UpClose>
    </div>
  </Page>
);
