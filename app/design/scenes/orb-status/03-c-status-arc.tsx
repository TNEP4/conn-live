import { OptionPage } from "./_kit";
import { C, VERDICT } from "./_options";

export const meta = { title: "c. A thin arc around the orb", viewport: "monitor", description: "A thin ring outside the glass carries the state by colour and motion: none at rest, a faint still ring listening, a blue arc spinning while it works, its own colour pulsing with its voice, amber breathing while it waits. An unread line is a short bright notch at the upper right." };

export default () => (
  <OptionPage
    letter="c"
    title={VERDICT.c.title}
    line="One ring around every orb, the same width for all, its colour and motion per state: nothing at rest, faint and still while listening, a blue arc going round while it works, its own colour pulsing with its voice, amber breathing while it waits on you. An unread line adds a short bright notch at the upper right, where the dot sits today. The words under the name go grey."
    opt={C}
    good={VERDICT.c.good}
    bad={VERDICT.c.bad}
  />
);
