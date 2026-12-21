import { Room, says } from "../../harness/room";

export const meta = { title: "Focus", viewport: "laptop", description: "The document alone; the call becomes a pill in the top bar." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" state={{ speakingId: "alpha", directorTalking: true, agentBusy: true, turns: [says("alpha", "The table is the part to read first.")] }} />;
