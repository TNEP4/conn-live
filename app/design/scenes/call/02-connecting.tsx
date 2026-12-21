import { Room } from "../../harness/room";

export const meta = { title: "Connecting", viewport: "laptop", description: "Between pressing Join and the first word." };

export default () => <Room conn="connecting" state={{ startedAt: undefined }} />;
