import { DotsThreeIcon } from "@phosphor-icons/react";
import { ADDRESS, ADDRESS_MENU, Btn, Menu, Page, PILL, ProposalChip, Room, Sep, State, TourControls, TourWords, UpClose, cn } from "./_mock";

export const meta = { title: "B. The tour owns the bar, a proposal is a chip in it", viewport: "monitor", description: "Option B (Nic, 15 Dec): one slot at the foot of the stage, filled by what matters most: a proposal, then the tour, then the address. The address lives behind ..." };

const More = ({ on }: { on?: boolean }) => <Btn label="The page: address, reload, open" on={on}><DotsThreeIcon size={16} weight="bold" /></Btn>;

function Bar({ tour = true, proposal, more }: { tour?: boolean; proposal?: boolean; more?: boolean }) {
  return (
    <div className={cn(PILL, "gap-1 py-1 pl-1.5 pr-1")}>
      {tour ? <><TourWords /><Sep className="ml-1.5" /><TourControls /></> : <span className="flex items-center gap-1.5 px-1.5 font-mono text-[11.5px]"><span className="size-1.5 rounded-full bg-live" />{ADDRESS.host}<span className="text-muted-foreground/60">/{ADDRESS.page}</span></span>}
      {proposal && <><Sep /><ProposalChip /></>}
      <Sep />
      <More on={more} />
    </div>
  );
}

function Rung({ n, what, children }: { n: number; what: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4">
      <span className="w-[132px] shrink-0 text-[12.5px] text-muted-foreground"><span className="mr-2 font-mono text-foreground">{n}</span>{what}</span>
      {children}
    </div>
  );
}

export default () => (
  <Page title="B. The tour owns the bar, a proposal is a chip inside it" line="One slot at the foot of the stage, and what matters most fills it: a proposal first, then the tour, then the address. The address never takes room of its own any more: it is behind the ... at the bar's end, with Back, Reload and Open.">
    <div className="flex gap-12">
      <State label="A tour running, a proposal waiting" caption="Claude's suggestion lands inside the bar, between the tour's buttons and the ..., in a chip with its orb, the ask in three words, Apply and a no. Its full sentence (what it would hide) is the chip's tooltip and is said aloud. One line, one height, nothing stacks.">
        <Room split bar={<Bar proposal />} />
      </State>
      <State label="No tour: just a canvas" caption="The same bar, smaller: the host and the page, then the .... No Back, Reload or Open sitting on the canvas while nobody needs them. A proposal with no tour still lands here, as the same chip.">
        <Room bar={<Bar tour={false} />} />
      </State>
    </div>
    <div className="mt-7 flex gap-12">
      <UpClose label="Up close: what fills the slot, by weight" className="w-[880px]">
        <div className="flex flex-col gap-3">
          <Rung n={1} what="Just a canvas"><Bar tour={false} /></Rung>
          <Rung n={2} what="A proposal, no tour"><Bar tour={false} proposal /></Rung>
          <Rung n={3} what="A tour"><Bar /></Rung>
          <Rung n={4} what="A tour and a proposal"><Bar proposal /></Rung>
        </div>
      </UpClose>
      <UpClose label="Up close: the ... holds the page" className="w-[880px]">
        <div className="relative inline-block pt-[226px]">
          <div className="absolute bottom-[42px] right-0"><Menu title={ADDRESS.full} items={ADDRESS_MENU} /></div>
          <Bar more />
        </div>
      </UpClose>
    </div>
  </Page>
);
