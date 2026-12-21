import { Room } from "../../harness/room";

export const meta = { title: "An agent's menu", viewport: "laptop", description: "Right-click an orb: chat, nudge, mute, pause, or open its latest work." };

export default () => <Room then={(ui) => ui.menu("button[aria-label^='Neon:']")} />;
