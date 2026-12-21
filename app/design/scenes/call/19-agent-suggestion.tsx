import { propose, Room } from "../../harness/room";

export const meta = { title: "An agent suggests a view", viewport: "laptop", description: "While you are looking at something, an agent suggests instead of switching: a chip in the stage bar (option B, 15 Dec), its sentence on hover." };

export default () => <Room orb="side" stage="open" tab="pricing-brief.md" then={async () => { propose("neon", "opened signup-flow.mmd", { hides: false, text: "Neon wants to show signup-flow.mmd: the sign-up steps" }); }} />;
