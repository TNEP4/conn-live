import { Room, event } from "../../harness/room";

export const meta = { title: "Phone: an agent hit its limit", viewport: "mobile", description: "When an agent needs something or is not there, its own words replace the state." };

export default () => <Room before={(h) => { h.events.push(event("alpha", "AGENT", "Alpha: model limit (resets Dec 13)", { agent: "alpha", event: "limited", until: "Dec 13" })); }} />;
