import { Room } from "../../harness/room";

export const meta = { title: "Review", viewport: "laptop", description: "The document and the chat side by side." };

export default () => <Room orb="mini" stage="open" panel="open" panelTab="chat" tab="pricing-brief.md" />;
