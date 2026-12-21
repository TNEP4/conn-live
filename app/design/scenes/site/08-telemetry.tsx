import "./_anon";
import { Room } from "../../harness/room";

export const meta = { title: "Site: the telemetry trace", viewport: "laptop", description: "Homepage shot: one turn's trace, where the time went between your words and the answer." };

export default () => <Room panel="open" panelTab="telemetry" view={{ panel: { telemetry: { view: "trace" } } }} />;
