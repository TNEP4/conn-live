import { Room } from "../../harness/room";

export const meta = { title: "A private thread", viewport: "laptop", description: "Only you and Neon see this; Conn never hears it." };

export default () => <Room panel="open" panelTab="chat" before={(h) => { const m = h.chat.find((x: { id: string }) => x.id === "job-j1"); if (m) { m.text = "Fourteen days is common. Seven is too short to build a habit."; m.status = "done"; } }} then={(ui) => ui.click(/^Private: Neon/)} />;
