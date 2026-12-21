import { Room } from "../../harness/room";

export const meta = { title: "Telemetry: what it costs", viewport: "panel-tall", description: "What you really pay comes first, and what each part does. The rest is folded." };

export default () => <Room orb="mini" panel="full" panelTab="telemetry" view={{ panel: { telemetry: { view: "usage" } } }} />;
