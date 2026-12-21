import { Room, says } from "../../harness/room";

export const meta = { title: "An agent presents", viewport: "laptop", description: "The bar shows the deck, the slide and the controls. It plays through by itself." };

export default () => <Room orb="side" stage="open" tab="pricing-page.html" state={{ speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("alpha", "This is the page as a visitor sees it, with Pro in the middle.")], walkthrough: { id: "w1", by: "alpha", at: 5, n: 11, slide: 6, slides: 11, deck: "pricing", status: "playing", pace: "auto", title: "Pricing deck" } }} />;
