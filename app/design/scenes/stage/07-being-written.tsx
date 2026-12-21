import { Room, doing } from "../../harness/room";

export const meta = { title: "An agent is writing", viewport: "laptop", description: "The tab spins and the words arrive as they are written." };

export default () => <Room orb="side" stage="open" tab="pricing-brief.md" before={(h) => { h.artifacts.find((a: { id: string }) => a.id === "pricing-brief.md").writing = true; }} state={{ directorStatus: doing("writing", "pricing-brief.md") }} />;
