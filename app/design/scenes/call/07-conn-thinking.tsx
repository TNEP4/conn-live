import { Room, says } from "../../harness/room";

export const meta = { title: "Conn is thinking", viewport: "laptop", description: "A short wait before the host answers." };

export default () => <Room state={{ thinking: true, responding: true, agentBusy: true, turns: [says("human", "How long should the free trial be?", true)] }} />;
