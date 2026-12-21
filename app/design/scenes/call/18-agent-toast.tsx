import { Room, showToast, FOREVER } from "../../harness/room";

export const meta = { title: "An agent changed the view", viewport: "laptop", description: "Every change an agent makes on screen says who and why, with Undo." };

export default () => <Room orb="side" stage="open" tab="pricing-brief.md" then={async () => { showToast({ who: "director", text: "Claude opened pricing-brief.md: the yearly price is in", duration: FOREVER, action: { label: "Undo", kind: "undo", run: () => {} } }); }} />;
