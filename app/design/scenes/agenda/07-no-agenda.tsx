import { Room } from "../../harness/room";

export const meta = { title: "A room with no agenda", viewport: "laptop", description: "The top bar without an agenda or a budget." };

export default () => <Room before={(h) => { h.agenda = []; h.meeting = { ...h.meeting, budget_min: null, now: null, items: [], outcomes: {} }; }} />;
