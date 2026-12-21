import { Room } from "../../harness/room";

export const meta = { title: "B260: \"open band.ai as a tab\"", viewport: "laptop", description: "Test 6, 16:12:08: Conn had no tool to open a website and said \"You've got the latest board v20\". Conn's open_page (page.open, the path a chat link takes) now opens it as a tab. band.ai refuses being framed (frame-ancestors 'self'), so the tab says so with Open in browser, and Conn's card in the chat carries the link: clicking it is the chat-link path, Open in browser first." };

const at = (s: number) => new Date(Date.now() - s * 1000).toISOString();

export default () => (
  <Room
    orb="mini"
    stage="open"
    panel="open"
    panelTab="chat"
    tab="band-ai.url"
    answers={{ "artifact.probe_url": { framable: false } }}
    before={(h) => {
      h.artifacts = [...h.artifacts, { id: "band-ai.url", name: "band-ai.url", kind: "url", url: "https://band.ai/", version: 1, writer: "voice", at: at(4), title: "band.ai" }];
      h.chat = [
        { id: "n1", time: at(12), who: "human", via: "voice", text: "Con, can you please open band.ai as an artifact, web artifact tab, please?" },
        { id: "page-band", time: at(4), who: "voice", via: "chat", text: "**band.ai** forbids being shown inside other apps (its own setting, not a fault of the room), so its tab has an Open in browser button. The link: [band.ai](https://band.ai/)" },
      ];
    }}
  />
);
