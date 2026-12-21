import { Caption, Dropdown, Page, Pill } from "./_mock";

export const meta = { title: "One action per row", viewport: "laptop", description: "Proposal (Nic, 15 Dec): every row is one height, with one action on the right that depends on its state, and a ... menu for the rest." };

export default () => (
  <Page title="One action per row" line="Every row keeps one height: the title and one line, both cut with an ellipsis. On the right, one action that fits the state, then a ... menu with everything else.">
    <div className="flex gap-12">
      <div>
        <Pill />
        <div className="mt-2"><Dropdown hover={3} /></div>
        <Caption>Close on the topic we are on, Confirm on an outcome to agree, Start or Resume on hover for the others. Nothing moves when the pointer passes over a row.</Caption>
      </div>
      <div className="max-w-[360px] pt-12 text-[13px] leading-relaxed text-muted-foreground">
        <div className="font-medium text-foreground">The action, by state</div>
        <ul className="mt-2 space-y-1.5">
          <li><b className="text-foreground">Now</b>: Close (asks for the outcome)</li>
          <li><b className="text-foreground">Outcome to confirm</b>: Confirm</li>
          <li><b className="text-foreground">Next</b>: Start, shown on hover</li>
          <li><b className="text-foreground">Parked</b>: Resume, shown on hover</li>
          <li><b className="text-foreground">Done</b>: no action, the ... only</li>
        </ul>
      </div>
    </div>
  </Page>
);
