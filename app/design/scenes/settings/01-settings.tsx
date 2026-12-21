import { Room } from "../../harness/room";

export const meta = { title: "Settings", viewport: "panel-scroll", description: "The whole page: appearance, the voice, captions, agents, audio, the session." };

export default () => <Room orb="mini" panel="full" panelTab="settings" />;
