import { Room, says } from "../../harness/room";

export const meta = { title: "An agent is speaking", viewport: "laptop", description: "Neon has the floor and says its answer aloud, in its own voice and colour." };

export default () => <Room state={{ speakingId: "neon", directorTalking: true, agentBusy: true, floorHolder: "neon", turns: [says("human", "Neon, what do similar apps charge?", true), says("neon", "Most show two or three plans, and the yearly price is usually a quarter lower per month.")] }} />;
