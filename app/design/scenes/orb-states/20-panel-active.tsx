import { O, says, PN } from "./_o";

export const meta = { title: "Panel: an agent makes its point", viewport: "laptop", description: "Neon speaks at a seam." };

export default () => <O dials={PN} state={{ speakingId: "neon", directorTalking: true, agentBusy: true, floorHolder: "neon", turns: [says("neon", "One point: the trial should say no card up front.")] }} />;
