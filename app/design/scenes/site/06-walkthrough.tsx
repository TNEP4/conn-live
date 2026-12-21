import "./_anon";
import { Room, says } from "../../harness/room";

export const meta = { title: "Site: an agent presents", viewport: "laptop", description: "Homepage shot: Alpha walks the room through a deck on the stage, slide 6 of 11." };

export default () => <Room orb="side" stage="open" tab="pricing-page.html" state={{ speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("alpha", "This is the page as a visitor sees it, with Team in the middle.")], walkthrough: { id: "w1", by: "alpha", at: 5, n: 11, slide: 6, slides: 11, deck: "pricing", status: "playing", pace: "auto", title: "Pricing deck" } }} />;
