import { OptionPage } from "./_kit";
import { D, VERDICT } from "./_options";

export const meta = { title: "d. A bubble glyph in the label", viewport: "monitor", description: "Today's status line stays as it is (B121). The dot leaves the glass: a missed line shows as a tiny chat bubble after the agent's name, in its colour, with a count from two." };

export default () => (
  <OptionPage
    letter="d"
    title={VERDICT.d.title}
    line="The smallest change. The orb and its status line stay exactly as today. The green dot leaves the glass and becomes a tiny chat bubble after the name, in the agent's own colour, with a number from two lines up. Opening the chat clears it."
    opt={D}
    good={VERDICT.d.good}
    bad={VERDICT.d.bad}
  />
);
