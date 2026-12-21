import { Room } from "../../harness/room";

export const meta = { title: "The agenda", viewport: "laptop", description: "One title and one line per item. Green is done, blue is now." };

export default () => <Room then={(ui) => ui.click("Agenda")} />;
