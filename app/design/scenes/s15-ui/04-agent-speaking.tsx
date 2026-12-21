import { Room, says } from "../../harness/room";

export const meta = { title: "B198: another agent speaks, Conn's orb shows nothing", viewport: "laptop", description: "Neon speaks: Speaking shows under Neon's orb only. Conn's line under its orb stays empty (no \"Neon is speaking\" there)." };

export default () => <Room state={{ speakingId: "neon", directorTalking: true, agentBusy: true, floorHolder: "neon", turns: [says("human", "Neon, what do similar apps charge?", true), says("neon", "Most show two or three plans, and the yearly price is usually a quarter lower per month.")] }} />;
