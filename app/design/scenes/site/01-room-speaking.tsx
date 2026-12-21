import "./_anon";
import { Room, says } from "../../harness/room";

export const meta = { title: "Site: an agent speaking", viewport: "laptop", description: "Homepage shot: the default room, orbs only, Alpha holds the floor and speaks." };

export default () => <Room orb="full" stage="hidden" panel="hidden" state={{ roomMode: { floor: "working", recording: false }, speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha", turns: [says("human", "Alpha, walk us through it.", true), says("alpha", "The middle plan is wider, and it is the only one with a filled button.")] }} />;
