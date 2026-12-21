import { Room, says } from "../../harness/room";

export const meta = { title: "Phone: in the call", viewport: "mobile" };

export default () => <Room state={{ turns: [says("human", "Put the yearly price first.", true)] }} />;
