import { Room } from "../../harness/room";

export const meta = { title: "The chat", viewport: "laptop", description: "Everything written, beside the call. An answer said aloud shows as one quiet line." };

export default () => <Room panel="open" panelTab="chat" before={(h) => { h.chat.push({ id: "x1", who: "alpha", time: new Date().toISOString(), text: "The middle plan is wider, and it is the only one with a filled button.", spoken: true }); }} />;
