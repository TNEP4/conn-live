import { Dropdown, type Item, Page } from "./_mock";

export const meta = { title: "Every state, at rest and on hover", viewport: "laptop", description: "Each state's row alone, at rest and with the pointer over it." };

const ONE: Item[] = [
  { title: "Booking flow after the transfer", line: "What a guest sees once the wire has arrived", state: "now", time: "4/10m" },
  { title: "Headlines for the rooms page", line: "Codex's three options", state: "next" },
  { title: "Kasbah Beldi room numbers", line: "Parked until the hotel answers", state: "parked" },
  { title: "Review wedding website tests", line: "Eight of nine checks passed", state: "confirm" },
  { title: "Rooms page tour", line: "Lodge 7 widened; six pictures", state: "done" },
];

export default () => (
  <Page title="Every state, at rest and on hover" line="Left at rest, right with the pointer over the row. Only Start and Resume wait for the pointer; Close and Confirm are always there because they are what the room is waiting on.">
    <div className="flex gap-10">
      <Dropdown items={ONE} />
      <div className="space-y-2">
        {ONE.map((it, i) => <Dropdown key={i} items={[it]} hover={0} />)}
      </div>
    </div>
  </Page>
);
