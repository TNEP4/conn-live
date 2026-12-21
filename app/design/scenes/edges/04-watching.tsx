import { Room } from "../../harness/room";

export const meta = { title: "Open in another tab", viewport: "laptop", description: "This tab watches. Take over moves the call here." };

export default () => <Room orb="side" stage="open" state={{ control: "other", conn: "ready" }} />;
