import { Room, event } from "../../harness/room";

export const meta = { title: "An agent hit its model limit", viewport: "laptop", description: "The orb says so, with the reset date, so silence never reads as absence." };

export default () => <Room before={(h) => { h.events.push(event("alpha", "AGENT", "Alpha: model limit (resets Dec 13)", { agent: "alpha", event: "limited", until: "Dec 13" })); }} />;
