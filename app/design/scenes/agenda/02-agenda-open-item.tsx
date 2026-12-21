import { Room } from "../../harness/room";

export const meta = { title: "An item's details", viewport: "laptop", description: "A click on a row opens it inside the dropdown: the whole topic and its outcome, with All topics to go back." };

export default () => <Room then={async (ui) => { await ui.click("Agenda"); await ui.click(/^Show details: Plans/); }} />;
