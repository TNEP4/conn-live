import { Room } from "../../harness/room";

export const meta = { title: "Edit by hand", viewport: "laptop", description: "Edit the document yourself." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" then={async (ui) => { await ui.wait(700); await ui.click("Edit"); }} />;
