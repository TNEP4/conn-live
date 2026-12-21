import "./_anon";
import { Room } from "../../harness/room";

export const meta = { title: "Site: what it costs", viewport: "laptop", description: "Homepage shot: the usage view beside the room, what you really pay first." };

export default () => <Room panel="open" panelTab="telemetry" view={{ panel: { telemetry: { view: "usage" } } }} />;
