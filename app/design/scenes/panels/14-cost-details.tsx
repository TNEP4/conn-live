import { Room } from "../../harness/room";

export const meta = { title: "What it costs: the details", viewport: "panel-scroll", description: "Details open: by agenda topic, the tokens of each agent, and what it would cost without the plans." };

export default () => <Room orb="mini" panel="full" panelTab="telemetry" view={{ panel: { telemetry: { view: "usage" } } }} then={(ui) => ui.click("Details")} />;
