import { O, doing, task } from "./_o";

export const meta = { title: "Agents working", viewport: "laptop", description: "Agents busy in the background, nobody speaking." };

export default () => <O state={{ directorStatus: doing("writing", "the plan descriptions"), agentStatus: { alpha: doing("reading", "pricing-page.html"), neon: doing("thinking", "comparing trial lengths") }, tasks: [task({ id: "t4", to: "alpha", ask: "Draw the pricing page" })] }} />;
