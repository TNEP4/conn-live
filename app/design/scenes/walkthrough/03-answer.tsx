import { Room, says } from "../../harness/room";

export const meta = { title: "The answer, inside the tour", viewport: "laptop", description: "The presenter can add a slide to answer. The tour then carries on." };

export default () => <Room orb="side" stage="open" tab="signup-flow.mmd" state={{ speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("alpha", "Because it is the rarest pick. Here is where each plan leads.")], walkthrough: { id: "w1", by: "alpha", at: 5, n: 11, slide: 6, slides: 11, deck: "pricing", status: "playing", pace: "auto", title: "Pricing deck", inserted: true } }} />;
