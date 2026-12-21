import { Room, says } from "../../harness/room";

export const meta = { title: "Presenting on the full stage", viewport: "laptop", description: "With the call in the top bar, the caption rides above the presenter's bar." };

export default () => <Room orb="mini" stage="full" tab="pricing-page.html" state={{ speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("alpha", "This is the page as a visitor sees it, with Pro in the middle.")], walkthrough: { id: "w1", by: "alpha", at: 5, n: 11, slide: 6, slides: 11, deck: "pricing", status: "playing", pace: "auto", title: "Pricing deck" } }} />;
