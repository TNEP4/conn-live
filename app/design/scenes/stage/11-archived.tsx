import { Room } from "../../harness/room";

export const meta = { title: "The archive", viewport: "laptop", description: "Archived files stay one click away." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" then={(ui) => ui.click(/^Archived/)} />;
