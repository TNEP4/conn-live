import { Room } from "../../harness/room";

export const meta = { title: "An outcome to confirm", viewport: "laptop", description: "An agent closed the item; you confirm what was decided." };

export default () => <Room before={(h) => { h.meeting.outcomes["1"].confirmed = false; h.meeting.outcomes["1"].by = "voice"; }} then={(ui) => ui.click("Agenda")} />;
