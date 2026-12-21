import { Room } from "../../harness/room";

export const meta = { title: "Phone: the stage", viewport: "mobile" };

export default () => <Room stage="open" orb="side" tab="pricing-brief.md" then={(ui) => ui.click(/^Stage/)} />;
