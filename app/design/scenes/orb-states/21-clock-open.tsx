import { O, says, PR } from "./_o";

export const meta = { title: "The clock: the room's status", viewport: "laptop", description: "S22: click the clock for the floor and recording. Recording on, so its dot is red." };

export default () => <O dials={PR} state={{ speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("alpha", "This is about the parents who have not found us yet.")] }} then={(ui) => ui.click("Session clock")} />;
