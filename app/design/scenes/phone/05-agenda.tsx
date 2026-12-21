import { Room } from "../../harness/room";

export const meta = { title: "Phone: the agenda", viewport: "mobile" };

export default () => <Room then={(ui) => ui.click("Agenda")} />;
