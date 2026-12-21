import { Room, says } from "../../harness/room";
import { InTheBar } from "./_live";

export const meta = { title: "The logo in a call", viewport: "laptop", description: "The same moment. The logo has Conn's own colour, like the orbs of the call." };

export default () => <><Room orb="side" stage="open" tab="pricing-brief.md" state={{ speakingId: "voice", voiceTalking: true, agentBusy: true, turns: [says("voice", "The yearly price shows first now. Shall we look at the trial?")] }} /><InTheBar choice="colour" /></>;
