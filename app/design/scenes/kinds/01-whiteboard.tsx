import { Room } from "../../harness/room";

export const meta = { title: "Whiteboard", viewport: "laptop", description: "You and the agents draw on the same board." };

export default () => <Room orb="mini" stage="full" tab="board.excalidraw" />;
