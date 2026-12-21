import { Room } from "../../harness/room";

export const meta = { title: "The view menu", viewport: "laptop", description: "Four layouts and every panel, with their shortcuts." };

export default () => <Room orb="side" stage="open" then={(ui) => ui.click("View")} />;
