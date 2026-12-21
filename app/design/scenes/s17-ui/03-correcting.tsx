import { Room, says } from "../../harness/room";

// his last line from the call, as the store keeps it apart from the captions (finished a minute ago)
const line = { ...says("human", "In terms of the model and then the names for each.", true), doneAt: new Date(Date.now() - 60_000).toISOString() };
import { pressSoon } from "./_open";

export const meta = { title: "B227: correcting it in place", viewport: "laptop", description: "A click on the line (or its pencil) turns it into a field with its words selected: type what you said, Enter. The line then reads \"said on the call, corrected\"." };

const at = (s: number) => new Date(Date.now() - s * 1000).toISOString();

export default () => (
  <Room
    panel="open"
    panelTab="chat"
    before={(h) => {
      h.chat = [{ id: "k2", time: at(120), who: "director", via: "chat", text: "Conn on Gemini Live, then Alpha and Codex on their new Gemini voices." }];
    }}
    state={() => (pressSoon(() => document.querySelector('[aria-label="Correct what you said"]')), { turns: [line], spoken: line })}
    loose
  />
);
