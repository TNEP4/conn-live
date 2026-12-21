import { Room, says } from "../../harness/room";

export const meta = { title: "B197: Conn's caption wears its orb, name and blue", viewport: "laptop", description: "Conn's line looks like any agent's: its orb and name above it, its words in its own bright blue. Only the human's caption stands apart." };

export default () => <Room state={{ speakingId: "voice", voiceTalking: true, agentBusy: true, turns: [says("human", "Put the yearly price first.", true), says("voice", "Done. The yearly price shows first, and the trial stays at fourteen days with no card.")] }} />;
