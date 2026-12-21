import "./_anon";
import { Room } from "../../harness/room";

export const meta = { title: "Site: the agenda", viewport: "laptop", description: "Homepage shot: the agenda open over the brief on the stage, done, current and parked items with the current one's minutes." };

export default () => <Room orb="mini" stage="full" tab="pricing-brief.md" then={async (ui) => { await ui.click("Agenda"); await ui.wait(900); }} />;
