import { Room, says } from "../../harness/room";

export const meta = { title: "Phone: an agent is speaking", viewport: "mobile" };

export default () => <Room state={{ speakingId: "neon", directorTalking: true, agentBusy: true, turns: [says("neon", "Most show two or three plans, and the yearly price is usually a quarter lower.")] }} />;
