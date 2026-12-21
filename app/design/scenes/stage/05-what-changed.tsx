import { Room } from "../../harness/room";

export const meta = { title: "What changed in a version", viewport: "laptop", description: "An old version compared with the current one, with Restore." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" then={async (ui) => { await ui.wait(700); await ui.click("History"); await ui.wait(400); await ui.click(/^v1/); }} />;
