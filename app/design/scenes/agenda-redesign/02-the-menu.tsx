import { Caption, Dropdown, Page, Pill } from "./_mock";

export const meta = { title: "The ... menu", viewport: "laptop", description: "Every other move lives in the row's ... menu, so the rows stay one line of controls." };

export default () => (
  <Page title="The ... menu" line="Make now, Back to next, Park, Close with an outcome, Show details, Rename and Remove move into the row's menu. The menu only lists what makes sense for that state.">
    <Pill />
    <div className="mt-2"><Dropdown menu={3} hover={3} /></div>
    <Caption>Today: Make now, Back to next and Park appear under each row on hover, so the list grows and shifts under the pointer.</Caption>
  </Page>
);
