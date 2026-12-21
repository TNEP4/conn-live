import { Room } from "../../harness/room";

export const meta = { title: "A moment to think", viewport: "laptop", description: "Conn asks one question and the room goes quiet until you speak." };

export default () => <Room before={(h) => { h.view.pause = { question: "What would make someone pick the yearly plan on their first visit?", seconds: 60, since: new Date(Date.now() - 18000).toISOString(), until: new Date(Date.now() + 42000).toISOString(), by: "voice" }; }} />;
