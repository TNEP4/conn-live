import { ArrowRightIcon } from "@phosphor-icons/react";
import { Caption, Detail, Dropdown, ITEMS, Page } from "./_mock";

export const meta = { title: "Details without growing a row", viewport: "laptop", description: "Show details opens the topic in the dropdown itself, with a way back; no row grows or collapses." };

export default () => (
  <Page title="Details without growing a row" line="Show details (in the menu, or a click on the row) opens the topic inside the dropdown: its outcome and details in full, its action, and All topics to go back. The list never changes height.">
    <div className="flex items-start gap-6">
      <div><Dropdown hover={0} /><Caption>Click the row, or Show details in its menu.</Caption></div>
      <ArrowRightIcon size={20} className="mt-40 text-muted-foreground" />
      <div><Dropdown><Detail item={ITEMS[0]} /></Dropdown><Caption>The same dropdown, now the topic. Esc or All topics goes back. On the phone it is the same sheet.</Caption></div>
    </div>
  </Page>
);
