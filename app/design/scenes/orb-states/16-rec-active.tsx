import { O, says, PR } from "./_o";

export const meta = { title: "Recording: the presenter speaks", viewport: "laptop", description: "Recording on; nothing interrupts the presenter." };

export default () => <O dials={PR} state={{ speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("alpha", "This is about the parents who have not found us yet.")] }} />;
