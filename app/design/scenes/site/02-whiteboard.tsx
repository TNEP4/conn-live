import { holdShot } from "./_anon";
import { Room } from "../../harness/room";

export const meta = { title: "Site: the whiteboard", viewport: "laptop", description: "Homepage shot: the shared whiteboard on the full stage, the pricing page sketched by the agents." };

holdShot(1400);

export default () => <Room orb="mini" stage="full" tab="board.excalidraw" />;
