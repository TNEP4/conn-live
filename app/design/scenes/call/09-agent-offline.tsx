import { Room, task } from "../../harness/room";

export const meta = { title: "An agent is offline", viewport: "laptop", description: "Alpha has no live session: two tasks wait for it. Claude is away too." };

export default () => <Room state={{ directorPresence: { live: false, watching: false, last_seen: null }, tasks: [task({ id: "t6", to: "alpha", ask: "Draw the page", status: "queued", owner: null, offline: true }), task({ id: "t7", to: "alpha", ask: "Write the questions", status: "queued", owner: null, offline: true })] }} />;
