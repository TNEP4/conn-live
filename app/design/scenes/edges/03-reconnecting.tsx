import { Room } from "../../harness/room";

export const meta = { title: "Reconnecting", viewport: "laptop", description: "The stream dropped; it catches up by itself." };

export default () => <Room orb="side" stage="open" state={{ sse: "reconnecting" }} />;
