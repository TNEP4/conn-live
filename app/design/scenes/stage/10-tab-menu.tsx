import { Room } from "../../harness/room";

export const meta = { title: "A tab's menu", viewport: "laptop", description: "Right-click a tab: show beside, flag it, archive it." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" then={(ui) => ui.menu("[data-artifact-tab='plans.ts']")} />;
