import { Room } from "../../harness/room";

export const meta = { title: "Waiting for you", viewport: "laptop", description: "Step by step, when you ask for it: it waits for \"next\"." };

export default () => <Room orb="side" stage="open" tab="pricing-page.html" state={{ floorHolder: "alpha", walkthrough: { id: "w1", by: "alpha", at: 5, n: 11, slide: 6, slides: 11, deck: "pricing", status: "waiting", pace: "wait", title: "Pricing deck" } }} />;
