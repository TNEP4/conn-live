import { Room } from "../../harness/room";

export const meta = { title: "Phone: before joining", viewport: "mobile" };

export default () => <Room conn="ready" state={{ startedAt: undefined, control: "free" }} />;
