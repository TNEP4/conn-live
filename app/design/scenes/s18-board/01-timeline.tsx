import { before, holdShot } from "./_board";
import { Room } from "../../harness/room";

export const meta = { title: "B256: the board as a timeline", viewport: "laptop", description: "Four sections of the naming room, each added with board.section: numbered headers with the time, name cards, domain chips (green free, red taken or risk, grey unknown), score bars, vote circles in each agent's orb colour. A new section goes 160 to the right of the last, its top aligned; earlier ones are never redrawn. Four sections, no render warnings." };

holdShot(1400);

export default () => <Room orb="mini" stage="full" tab="board.excalidraw" before={before} />;
