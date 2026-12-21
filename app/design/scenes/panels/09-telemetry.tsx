import { Room } from "../../harness/room";

export const meta = { title: "Telemetry: the stream", viewport: "laptop", description: "Every event in the room, live." };

export default () => <Room panel="open" panelTab="telemetry" />;
