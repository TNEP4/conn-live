import { Room } from "../../harness/room";

export const meta = { title: "Telemetry: one turn", viewport: "laptop", description: "Where the time went between your words and the answer." };

export default () => <Room panel="open" panelTab="telemetry" view={{ panel: { telemetry: { view: "trace" } } }} />;
