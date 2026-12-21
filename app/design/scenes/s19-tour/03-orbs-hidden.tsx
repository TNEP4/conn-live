import { Room } from "../../harness/room";
import { BUSY } from "./_shared";

export const meta = { title: "B279: the orbs hidden", viewport: "laptop", description: "The orb minimised to the top bar: with no orbs in sight, the pill of what is in flight comes back, beside the live pill (hover it for the list and Cancel). The live pill already says who has the floor, so the tour cue beside it keeps where and why: 7/23 · waiting." };

export default () => <Room orb="mini" stage="full" tab="pricing-page.html" state={BUSY} />;
