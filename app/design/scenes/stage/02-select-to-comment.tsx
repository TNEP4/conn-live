import { Room } from "../../harness/room";

export const meta = { title: "Comment on a passage", viewport: "laptop", description: "Select words to highlight them, comment, or ask an agent." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" then={async (ui) => { await ui.wait(700); await ui.select("which is four months free"); }} />;
