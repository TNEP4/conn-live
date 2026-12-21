import { O, says } from "./_o";

export const meta = { title: "An agent is speaking (active orb)", viewport: "laptop", description: "Alpha holds the floor and speaks." };

export default () => <O state={{ speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("human", "Alpha, walk us through it.", true), says("alpha", "The middle plan is wider, and it is the only one with a filled button.")] }} />;
