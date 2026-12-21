import { Room } from "../../harness/room";

export const meta = { title: "Files on a message", viewport: "laptop", description: "Drop, paste or pick files." };

export default () => <Room panel="open" panelTab="chat" state={{ drafts: [{ id: "d1", name: "competitor-page.png", size: 284000, kind: "image", status: "done" }, { id: "d2", name: "notes.pdf", size: 1240000, kind: "file", status: "uploading" }, { id: "d3", name: "old-prices.csv", size: 9000, kind: "file", status: "failed" }] }} />;
