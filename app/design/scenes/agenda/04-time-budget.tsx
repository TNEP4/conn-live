import { Room } from "../../harness/room";

export const meta = { title: "The time budget", viewport: "laptop", description: "Click the clock to set or extend it." };

export default () => <Room then={(ui) => ui.click("Session clock")} />;
