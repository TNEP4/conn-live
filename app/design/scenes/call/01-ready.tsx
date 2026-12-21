import { Room } from "../../harness/room";

export const meta = { title: "Before joining", viewport: "laptop", description: "The room is open; the microphone is off until you press Join." };

export default () => <Room conn="ready" state={{ startedAt: undefined, control: "free" }} />;
