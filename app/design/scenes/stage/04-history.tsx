import { Room } from "../../harness/room";

export const meta = { title: "Version history", viewport: "laptop", description: "Every version, who wrote it and why." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" then={async (ui) => { await ui.wait(700); await ui.click("History"); }} />;
