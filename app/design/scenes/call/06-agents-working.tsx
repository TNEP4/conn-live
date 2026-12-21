import { Room, doing, task } from "../../harness/room";

export const meta = { title: "Agents working while you talk", viewport: "laptop", description: "Claude writes, Alpha reads, Neon thinks. The task strip sits at the top." };

export default () => <Room state={{ directorStatus: doing("writing", "the plan descriptions"), agentStatus: { alpha: doing("reading", "pricing-page.html"), neon: doing("thinking", "comparing trial lengths") }, tasks: [task({ id: "t4", to: "alpha", ask: "Draw the pricing page with the yearly price first" }), task({ id: "t5", to: "neon", ask: "Compare trial lengths" })] }} />;
