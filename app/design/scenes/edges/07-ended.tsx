import { Room } from "../../harness/room";

export const meta = { title: "The session is over", viewport: "laptop", description: "The room stays open to read." };

export default () => <Room before={(h) => { h.room_override = { status: "ended", started_at: new Date(Date.now() - 2640000).toISOString(), ended_at: new Date().toISOString() }; }} conn="ended" state={{ ended: true, room: "ended" }} />;
