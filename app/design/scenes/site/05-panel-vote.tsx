import { useNamingBoard, freshBoard, holdShot } from "./_anon";
import { Room } from "../../harness/room";
import { boardFocusFromServer } from "@/lib/board-focus";
import made from "../../fixtures/s18-board.json";

export const meta = { title: "Site: a blind vote", viewport: "laptop", description: "Homepage shot: the agents' blind vote on the whiteboard, the view eased onto its section." };

useNamingBoard();
holdShot(2000);
const vote = (made as { sections: { title: string; bounds: { x: number; y: number; width: number; height: number } }[] }).sections.find((s) => s.title === "Blind vote")!;

export default () => <Room orb="mini" stage="full" tab="board.excalidraw" before={freshBoard} then={async (ui) => { await ui.wait(600); boardFocusFromServer({ name: "board.excalidraw", bounds: vote.bounds, padding: 48, by: "voice" }); await ui.wait(900); }} />;
