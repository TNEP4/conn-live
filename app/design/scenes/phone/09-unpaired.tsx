import { Room } from "../../harness/room";

export const meta = { title: "Phone: no longer paired", viewport: "mobile" };

export default () => <Room state={{ loadError: "unpaired" }} />;
