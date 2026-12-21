import { Room, says } from "../../harness/room";

export const meta = { title: "B198: the floor holder, before it speaks", viewport: "laptop", description: "Neon has been handed the floor and has not spoken yet: its own orb says \"Has the floor\"; Conn's line stays blank." };

export default () => <Room state={{ floorHolder: "neon", agentBusy: true, turns: [says("human", "Neon, take it from here.", true)] }} />;
