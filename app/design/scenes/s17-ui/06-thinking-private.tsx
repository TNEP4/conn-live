import { Room } from "../../harness/room";
import { openThread } from "@/lib/threads";

export const meta = { title: "B230: a private ask is thinking, then its answer", viewport: "laptop", description: "Test 5, 13:47:29 and 13:47:45: no \"Working on a private ask\", no \"Answered privately\". While Alpha works the card is one line, thinking and three dots in Alpha's colour; its answer takes its place." };

const at = (s: number) => new Date(Date.now() - s * 1000).toISOString();
const where = { private: true, thread: "alpha", to: ["alpha"] };

export default () => (
  <Room
    panel="open"
    panelTab="chat"
    before={(h) => {
      h.chat = [
        { id: "p1", time: at(60), who: "human", via: "chat", text: "Are you here?", ...where },
        { id: "job-j7", time: at(58), who: "alpha", via: "chat", text: "Yes, I'm here. This is just between us, and I'm ready when you need me.", ...where },
        { id: "p3", time: at(20), who: "human", via: "chat", text: "Do you like them? The other agents?", ...where },
        { id: "job-j8", time: at(19), who: "alpha", via: "chat", text: "Working on a private ask.", job: "j8", status: "running", steps: [], ...where },
      ];
    }}
    then={async (ui) => { openThread(["alpha"]); await ui.wait(200); }}
  />
);
