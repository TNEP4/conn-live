import { Caption, Dropdown, Page } from "./_mock";

export const meta = { title: "Closing a topic in place", viewport: "laptop", description: "Close turns the row's second line into the outcome field; the row keeps its height." };

export default () => (
  <Page title="Closing a topic in place" line="Close turns the row's second line into the outcome field, with Done on the right. Enter saves, Esc cancels. The row keeps its height, so nothing below it moves.">
    <Dropdown closing={2} />
    <Caption>Today a form appears under the row and pushes the list down.</Caption>
  </Page>
);
