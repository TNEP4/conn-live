import { OptionPage } from "./_kit";
import { E, VERDICT } from "./_options";

export const meta = { title: "e. Show the words, not a dot (recommended)", viewport: "monitor", description: "The orb shows only what the agent is doing, as today. A missed chat line shows as its own first words in a small pill under the status line, with a bubble glyph in the agent's colour; a click opens it in chat. The dock's Chat button counts the rest." };

export default () => (
  <OptionPage
    letter="e"
    title={VERDICT.e.title}
    line="An unread line is not a state of the agent, it is a message to you, so show the message. The orb and status line stay as today and carry what the agent is doing. Under them, the missed line's first words sit in a small pill with a bubble in the agent's colour: read it from where you are, click to open it in chat, and it goes once read. Waiting for you already works this way: the question is written in amber. The dock's Chat button counts what is unread."
    opt={E}
    good={VERDICT.e.good}
    bad={VERDICT.e.bad}
    recommended
    extra={<p className="text-[13px] leading-relaxed text-muted-foreground">Rules: one pill per agent, its newest unread line, one line long. It leaves when the chat is opened or the agent speaks it aloud. Only a line whose bubble faded without being read gets one, the same rule as today's dot.</p>}
  />
);
