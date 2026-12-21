import { ArrowClockwiseIcon, ArrowCounterClockwiseIcon, ArrowLeftIcon, ArrowSquareOutIcon, CaretUpIcon } from "@phosphor-icons/react";
import { ADDRESS, ADDRESS_MENU, Apply, Btn, CLAUDE, Menu, Orb, Page, PROPOSAL, Room, Sep, State, TourControls, TourWords, UpClose, cn } from "./_mock";

export const meta = { title: "A. One pill: the tour left, the address folded right", viewport: "monitor", description: "Option A (Nic, 15 Dec): one pill at the foot of the stage. The tour on the left, the address folded into a menu on the right; a proposal rises out of the same pill as a top row." };

const SHELL = "pointer-events-auto flex flex-col overflow-hidden rounded-[19px] border bg-background/90 text-[12px] text-muted-foreground shadow-sm backdrop-blur";

/** the address, folded: the live dot and the host; a click opens everything the URL pill had */
function AddressChip({ open }: { open?: boolean }) {
  return (
    <button type="button" className={cn("flex h-6 items-center gap-1.5 rounded-full px-2 font-mono text-[11.5px] hover:bg-muted hover:text-foreground", open && "bg-muted text-foreground")} title={ADDRESS.full}>
      <span className="size-1.5 rounded-full bg-live" />{ADDRESS.host}<CaretUpIcon size={10} />
    </button>
  );
}

function ProposalRow() {
  return (
    <div className="flex items-center gap-2 border-b bg-muted/40 py-1.5 pl-1.5 pr-1.5">
      <Orb m={CLAUDE} size={22} />
      <span className="text-[12.5px] text-foreground">Claude {PROPOSAL.verb}</span>
      <span className="truncate">· {PROPOSAL.hides}</span>
      <span className="ml-auto flex items-center gap-1 pl-3">
        <button type="button" className="h-7 rounded-full px-2.5 hover:bg-muted hover:text-foreground">Not now</button>
        <Apply />
      </span>
    </div>
  );
}

function TourRow({ open }: { open?: boolean }) {
  return (
    <div className="flex items-center gap-1 py-1 pl-1.5 pr-1">
      <TourWords />
      <Sep className="ml-2" />
      <TourControls />
      <Sep />
      <AddressChip open={open} />
    </div>
  );
}

export function Bar({ proposal, open }: { proposal?: boolean; open?: boolean }) {
  return <div className={SHELL}>{proposal && <ProposalRow />}<TourRow open={open} /></div>;
}

/** no tour: the address has the pill to itself, so its controls unfold */
export function AddressOnly() {
  return (
    <div className={cn(SHELL, "flex-row items-center gap-0.5 p-1")}>
      <Btn label="Back"><ArrowLeftIcon size={13} /></Btn>
      <span className="flex h-6 items-center gap-1.5 px-2 font-mono text-[11.5px]"><span className="size-1.5 rounded-full bg-live" />{ADDRESS.full}</span>
      <Btn label="Reload"><ArrowClockwiseIcon size={13} /></Btn>
      <Btn label="Open in the browser"><ArrowSquareOutIcon size={13} /></Btn>
    </div>
  );
}

export default () => (
  <Page title="A. One pill: the tour on the left, the address folded on the right" line="Everything about the stage lives in one pill at its foot, always in the same place. The tour leads; the address shrinks to its host and opens a menu; a proposal rises out of the pill as its top row instead of floating above it as a second toast.">
    <div className="flex gap-12">
      <State label="A tour running, a proposal waiting" caption="One surface, two rows. The question you have to answer sits on top, the tour you are in sits under it, the address is one quiet word on the right. Not now or Apply folds the top row away and the pill goes back to one line.">
        <Room split bar={<Bar proposal />} />
      </State>
      <State label="No tour: just a canvas" caption="The same pill in the same place. With no tour to show, the address takes the pill and unfolds its controls (Back, Reload, Open in the browser). The corner button goes: the pill is centred and never sits on the canvas's own corner controls.">
        <Room bar={<AddressOnly />} />
      </State>
    </div>
    <div className="mt-7 flex gap-12">
      <UpClose label="Up close: the address, folded" className="w-[880px]">
        <div className="relative inline-block pt-[226px]">
          <div className="absolute bottom-[42px] right-0"><Menu title={ADDRESS.full} items={ADDRESS_MENU} /></div>
          <Bar open />
        </div>
      </UpClose>
      <UpClose label="Up close: after Apply" className="w-[880px]">
        <div className={SHELL}>
          <div className="flex items-center gap-2 border-b bg-muted/40 py-1.5 pl-1.5 pr-1.5">
            <Orb m={CLAUDE} size={22} /><span className="text-[12.5px] text-foreground">Split closed</span><span>· checklist.html is one tab away</span>
            <button type="button" className="ml-auto flex h-7 items-center gap-1 rounded-full px-2.5 hover:bg-muted hover:text-foreground"><ArrowCounterClockwiseIcon size={13} />Undo</button>
          </div>
          <TourRow />
        </div>
      </UpClose>
    </div>
  </Page>
);
