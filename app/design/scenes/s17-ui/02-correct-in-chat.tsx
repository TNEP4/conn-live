import { Room, says } from "../../harness/room";

// his last line from the call, as the store keeps it apart from the captions (finished a minute ago)
const line = { ...says("human", "In terms of the model and then the names for each.", true), doneAt: new Date(Date.now() - 60_000).toISOString() };

export const meta = { title: "B227: your last line from the call, in the chat", viewport: "laptop", description: "The correction moved from the caption to the chat: your last finished line from the call shows as your own line (\"said on the call\"). Hover shows a pencil; a click on the words edits them, Enter keeps them, and the voice is told what you actually said." };

const at = (s: number) => new Date(Date.now() - s * 1000).toISOString();

export default () => (
  <Room
    panel="open"
    panelTab="chat"
    before={(h) => {
      h.chat = [
        { id: "k1", time: at(140), who: "human", via: "chat", text: "@Claude which voices are we testing today?" },
        { id: "k2", time: at(120), who: "director", via: "chat", text: "Conn on Gemini Live, then Alpha and Codex on their new Gemini voices." },
      ];
    }}
    loose
    state={{ turns: [line, says("director", "Here is the cast.", true)], spoken: line }}
  />
);
