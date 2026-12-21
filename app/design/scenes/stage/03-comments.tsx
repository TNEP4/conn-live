import { Room } from "../../harness/room";

export const meta = { title: "Comments", viewport: "laptop", description: "Open comments with their replies." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" then={async (ui) => { await ui.wait(700); await ui.click("Comments"); }} />;
