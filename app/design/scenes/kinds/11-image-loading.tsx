import { Room } from "../../harness/room";

export const meta = { title: "An image on its way", viewport: "laptop", description: "An image job shows as a tab until the picture lands." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" state={{ imageJobs: [{ id: "job:i1", name: "a calm desk at dusk", kind: "image", url: "", version: 0, writing: true }] }} />;
