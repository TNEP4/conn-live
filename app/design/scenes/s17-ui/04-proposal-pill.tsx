import { propose, Room } from "../../harness/room";

export const meta = { title: "B228: a proposal alone has no divider", viewport: "laptop", description: "Test 5, 13:46:01: the pill showed a divider on its left with nothing before it. A divider now sits only between two parts of the bar (a tour or a page, then the proposal)." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" state={() => (propose("neon", "show todays-voice-tests.html", { hides: false }), {})} />;
