import { Room, says } from "../../harness/room";

export const meta = { title: "Beside a small call", viewport: "laptop", description: "The document while an agent speaks: the call keeps its captions." };

export default () => <Room orb="side" stage="open" tab="value.ladder.md" state={{ speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("alpha", "Start with what it costs, then say what that buys.")] }} />;
