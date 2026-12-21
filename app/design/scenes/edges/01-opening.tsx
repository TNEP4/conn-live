import { Room } from "../../harness/room";

export const meta = { title: "Opening the room", viewport: "laptop", description: "The first moment, before the room answers." };

export default () => <Room state={{ loaded: false }} />;
