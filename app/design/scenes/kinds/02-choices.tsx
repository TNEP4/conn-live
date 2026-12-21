import { Room } from "../../harness/room";

export const meta = { title: "A choice to make", viewport: "laptop", description: "An agent puts options on screen. Click one, or say it." };

export default () => <Room orb="mini" stage="full" tab="c1.choices.json" />;
