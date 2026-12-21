import { Room, says } from "../../harness/room";

export const meta = { title: "Your question pauses it", viewport: "laptop", description: "Ask at any time: the tour stops and the presenter answers." };

export default () => <Room orb="side" stage="open" tab="pricing-page.html" state={{ humanTalking: true, turns: [{ ...says("human", ""), interim: "Why is the team plan on the right?" }], walkthrough: { id: "w1", by: "alpha", at: 5, n: 11, slide: 6, slides: 11, deck: "pricing", status: "paused", pace: "auto", title: "Pricing deck" } }} />;
