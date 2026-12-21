import { BOARD, before, holdShot } from "./_board";
import { Room } from "../../harness/room";
import { boardFocusFromServer } from "@/lib/board-focus";

const vote = BOARD.sections.find((s) => s.title === "Blind vote")!;
export const meta = { title: "B258: show the vote section", viewport: "laptop", description: "Conn heard \"show the vote section\" (show_board_section) or the director presented it (board.focus): the board eases to section 3 and zooms to fit it. A write never moves the view; only a focus does." };

holdShot(2000);

export default () => <Room orb="mini" stage="full" tab="board.excalidraw" before={before} then={async (ui) => { await ui.wait(600); boardFocusFromServer({ name: "board.excalidraw", bounds: vote.bounds, padding: 48, by: "voice" }); await ui.wait(900); }} />;
