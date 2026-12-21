import { Room, room } from "../../harness/room";

export const meta = { title: "A choice made", viewport: "laptop", description: "The pick is recorded on the card." };

export default () => <Room orb="mini" stage="full" tab="c1.choices.json" before={() => { const c = JSON.parse(room.files["c1.choices.json"]); c.picked = ["a"]; c.by = "human"; room.files["c1.choices.json"] = JSON.stringify(c); }} />;
