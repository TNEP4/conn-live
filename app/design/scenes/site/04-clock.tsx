import "./_anon";
import { Room, says } from "../../harness/room";
import { setState } from "@/lib/store";

export const meta = { title: "Site: the time budget", viewport: "laptop", description: "Homepage shot: the session clock open, with the floor, recording and the time budget." };

export default () => <Room orb="full" stage="hidden" panel="hidden" state={{ roomMode: { floor: "presentation", recording: true }, speakingId: "director", directorTalking: true, agentBusy: true, floorHolder: "director", turns: [says("director", "Eight minutes left on price points, then the page layout.")] }} then={async (ui) => { setState({ clockOpen: true }); await ui.wait(900); }} />;
