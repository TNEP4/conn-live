import { Room, says } from "../../harness/room";

export const meta = { title: "You are muted", viewport: "laptop", description: "You can listen; the agents know and keep going." };

export default () => <Room state={{ muted: true, speakingId: "alpha", directorTalking: true, agentBusy: true, turns: [says("alpha", "The middle plan is wider, and it is the only one with a filled button.")] }} />;
