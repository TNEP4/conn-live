import { O, says, P } from "./_o";

export const meta = { title: "Presentation: the presenter speaks", viewport: "laptop", description: "Alpha presents; everyone else waits." };

export default () => <O dials={P} state={{ speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("alpha", "This is about the parents who have not found us yet.")] }} />;
