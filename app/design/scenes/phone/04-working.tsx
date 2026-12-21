import { Room, doing, task } from "../../harness/room";

export const meta = { title: "Phone: agents working", description: "The same orbs as on the laptop, with what each agent is doing. Tap one to write to it.", viewport: "mobile" };

export default () => <Room state={{ directorStatus: doing("writing", "the plan descriptions"), agentStatus: { neon: doing("thinking", "trial lengths") }, tasks: [task({ id: "t4", to: "alpha", ask: "Draw the pricing page" })] }} />;
