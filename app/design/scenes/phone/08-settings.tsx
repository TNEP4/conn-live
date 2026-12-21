import { Room } from "../../harness/room";

export const meta = { title: "Phone: settings", viewport: "phone-scroll" };

export default () => <Room then={(ui) => ui.click("Settings")} />;
