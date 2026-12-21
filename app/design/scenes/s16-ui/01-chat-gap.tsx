import { Room } from "../../harness/room";

export const meta = { title: "B222: the chat's name row sits close to its text", viewport: "laptop", description: "Test 4, 12:19:54: Nic found the gap between an author's name and the message under it too big (shot attachments/image.png). The text now starts right under the name row; paragraphs, lists and the said-aloud line keep their own spacing." };

const at = (hms: string) => `2026-12-17T${hms}.000Z`;

export default () => (
  <Room
    panel="open"
    panelTab="chat"
    before={(h) => {
      h.chat = [
        { id: "g1", time: at("11:16:40"), who: "human", via: "chat", text: "@Alpha what do you think about Napoleon?" },
        { id: "g2", time: at("11:17:30"), who: "alpha", via: "chat", text: "Napoleon: a brilliant organiser who modernised law and administration across Europe with the Civil Code, but whose ambition cost millions of lives and undid much of what he built." },
        { id: "g3", time: at("11:17:42"), who: "director", via: "chat", text: "Two readings:\n\n- the reformer of the Civil Code\n- the conqueror\n\nBoth are in the brief." },
        { id: "g4", time: at("11:18:02"), who: "alpha", text: "The Civil Code still shapes French law.", spoken: true },
        { id: "g5", time: at("11:19:54"), who: "human", via: "chat", text: "The gap under the name is too big." },
      ];
    }}
  />
);
