import { Room, FOREVER } from "../../harness/room";

export const meta = { title: "Ending the session", viewport: "laptop", description: "End asks once more. It goes back by itself after five seconds." };

export default () => <Room timers={{ 5000: FOREVER }} then={(ui) => ui.click("End session")} />;
