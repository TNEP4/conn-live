import { Room } from "../../harness/room";

export const meta = { title: "Over time", viewport: "laptop", description: "The clock turns red when the budget is spent." };

export default () => <Room state={{ startedAt: Date.now() - 49 * 60000 }} />;
