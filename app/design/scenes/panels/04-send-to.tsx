import { Room } from "../../harness/room";

export const meta = { title: "Who hears it", viewport: "laptop", description: "Pick the room, one agent, or a few." };

export default () => <Room panel="open" panelTab="chat" then={(ui) => ui.click("New private conversation")} />;
