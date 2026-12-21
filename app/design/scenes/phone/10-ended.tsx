import { Room } from "../../harness/room";

export const meta = { title: "Phone: the session is over", viewport: "mobile" };

export default () => <Room before={(h) => { h.room_override = { status: "ended", started_at: new Date(Date.now() - 2640000).toISOString(), ended_at: new Date().toISOString() }; }} conn="ended" state={{ ended: true, room: "ended" }} />;
