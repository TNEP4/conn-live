import { O, says } from "./_o";

export const meta = { title: "Conn is speaking", viewport: "laptop", description: "The host answers." };

export default () => <O state={{ speakingId: "voice", voiceTalking: true, agentBusy: true, turns: [says("human", "Put the yearly price first.", true), says("voice", "Done. The yearly price shows first.")] }} />;
