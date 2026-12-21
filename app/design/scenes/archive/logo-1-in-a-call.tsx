import { Room, says } from "../../harness/room";
import { InTheBar } from "../logo/_live";

export const meta = { title: "Logo 1 in a call (grey)", viewport: "laptop", description: "Retired 11 Dec: Nic chose 3, in colour." };

export default () => <><Room orb="side" stage="open" tab="pricing-brief.md" state={{ speakingId: "voice", voiceTalking: true, agentBusy: true, turns: [says("voice", "The yearly price shows first now. Shall we look at the trial?")] }} /><InTheBar choice="calm" /></>;
