import { Room } from "../../harness/room";

export const meta = { title: "Choose what goes beside", viewport: "laptop", description: "The Split button." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" then={(ui) => ui.click("Show two side by side")} />;
