import { Room } from "../../harness/room";
import { BUSY, Hovered } from "./_shared";

export const meta = { title: "B279: the pointer over the stage", viewport: "laptop", description: "The pointer comes over the stage (the canvas in it too): the tour bar fades in, with who presents, where, why it waits, and back, continue, next and stop. It fades out when the pointer leaves. A proposal on the bar keeps it in sight; a touch screen always shows it." };

export default () => (
  <>
    <Hovered />
    <Room orb="side" stage="open" tab="pricing-page.html" state={BUSY} />
  </>
);
