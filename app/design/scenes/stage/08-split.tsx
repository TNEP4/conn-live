import { Room } from "../../harness/room";

export const meta = { title: "Two side by side", viewport: "laptop", description: "Any two things on the stage, with a handle between them." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" beside="pricing-page.html" />;
