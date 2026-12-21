import { Room, showToast, FOREVER } from "../../harness/room";

export const meta = { title: "Something failed", viewport: "laptop", description: "An error says what failed, in one line." };

export default () => <Room then={async () => { showToast({ text: "Could not save the board: another tab controls this room", tone: "error", duration: FOREVER }); }} />;
