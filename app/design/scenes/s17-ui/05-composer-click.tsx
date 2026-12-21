import { Room } from "../../harness/room";
import { pressSoon } from "./_open";

export const meta = { title: "B229: a click anywhere in the composer types", viewport: "laptop", description: "Test 5, 13:46:31: only a thin strip focused the input. A press anywhere in the box that is not a button (here, the empty space beside the hint line) puts the caret at the end of the message." };

export default () => (
  <Room
    panel="open"
    panelTab="chat"
    state={() => (pressSoon(() => document.querySelector("[data-composer-box] > div:last-child"), (r) => [r.right - 80, r.y + r.height / 2]), {})}
  />
);
