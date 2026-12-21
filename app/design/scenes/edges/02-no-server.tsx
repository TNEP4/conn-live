import { Room } from "../../harness/room";

export const meta = { title: "The server is not running", viewport: "laptop" };

export default () => <Room state={{ loadError: "Failed to fetch" }} />;
