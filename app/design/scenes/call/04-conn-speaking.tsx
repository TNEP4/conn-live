import { Room, says } from "../../harness/room";

export const meta = { title: "Conn is speaking", viewport: "laptop", description: "The host talks; Stop appears in the dock." };

export default () => <Room state={{ speakingId: "voice", voiceTalking: true, agentBusy: true, turns: [says("human", "Put the yearly price first.", true), says("voice", "Done. The yearly price shows first, and the trial stays at fourteen days with no card.")] }} />;
