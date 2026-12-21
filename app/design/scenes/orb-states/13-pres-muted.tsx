import { O, says, P } from "./_o";

export const meta = { title: "Presentation, muted", viewport: "laptop", description: "Nic listens with the mic off while Alpha presents." };

export default () => <O dials={P} state={{ muted: true, speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("alpha", "Here is what we could build for them.")] }} />;
