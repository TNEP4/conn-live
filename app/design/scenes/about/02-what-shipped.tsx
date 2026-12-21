import { Col, Doc, Md, Row } from "@marver-design/marver/content";

export const meta = {
  title: "What shipped, 10 Dec",
  intent: "notes",
  description: "Every change in the 10 Dec release, grouped by where you notice it, with a link to the frame that shows it",
};

export default () => (
  <Doc layout="wide">
    <Md>{`# What shipped on 10 December

Everything that changed in Conn since the version you used in the morning call. Blue links jump to the screen that shows the change.`}</Md>
    <Row>
      <Col>
        <Md>{`## Talking with Conn

- **It waits for you.** A pause to think no longer ends your turn so easily.
- **A request with a pause in it stays one request.** Before, one agent answered half and Conn repeated the rest.
- **It talks less.** No repeating your words back, no "mm-hm", no describing itself.
- **[Quiet means quiet](goto:call/12-conn-quiet).** Ask it to stay quiet and it speaks only when you name it.
- **No more silence while an agent works.** After about 3 seconds, Conn says who is on it and what they are doing.
- **Captions fade** a few seconds after someone stops talking.`}</Md>
        <Md>{`## Presentations

- **[A deck plays through on its own](goto:walkthrough/01-presenting)**, one slide after another.
- **[Ask a question at any point](goto:walkthrough/02-paused-for-question).** The deck pauses, you get [an answer](goto:walkthrough/03-answer), with a new slide if it helps, then it carries on.
- **No repeats after a question.** The next slide skips what the answer already covered.
- **The bar shows the real slide**, such as "slide 6 of 11".
- **The first slides should come sooner.** Agents are told to show the first few while they build the rest.
- **Nothing takes over the screen** while an agent presents. Other work waits in a tab.`}</Md>
        <Md>{`## Documents and the stage

- **[The contents list](goto:stage/01-document) sits at the left edge**, not in the middle of the page.
- **Documents, images and apps open cleanly.** No blank flash, no jump to the top, and your place is kept.
- **Agents can open any page in a new tab.** Before, it failed if the tab did not exist yet.
- **Shorter file names**, taken from the document's title.`}</Md>
        <Md>{`## Chat and cost

- **[The chat shows answers only](goto:panels/01-chat).** No copies of what you said, no internal notes.
- **[The usage panel](goto:panels/11-telemetry-usage) starts with what you really pay.** Work covered by your plans is shown apart.`}</Md>
        <Md>{`## To confirm in a real call

1. Conn cuts you off less.
2. The agents sound as loud as Conn.
3. Alpha handles questions well in the middle of a deck.`}</Md>
        <Md>{`## Came a day later

The slower spoken answers and the last visual issues: see [what shipped on 11 December](goto:about/03-what-shipped-11-dec).`}</Md>
      </Col>
      <Col>
        <Md>{`## Agents

- **The agent you ask is the one who answers**, even in the middle of someone else's deck.
- **They say the whole answer out loud** instead of sending you to the chat. Only lists, tables, links and code go there.
- **No spoken line gets lost** when the turn passes from one agent to another.
- **They should sound as loud as Conn.**
- **An agent who is watching counts as here.** Alpha no longer shows as offline while it follows the room.
- **[A model limit shows on the agent](goto:call/08-model-limit)**, with the date it resets. An agent can switch to a backup model.
- **They know when [you are muted](goto:call/10-muted)** and still listening, so they carry on.
- **Every figure needs a source.** Agents leave out numbers they cannot trace.
- **[Free agents start useful work themselves](goto:panels/02-chat-cards).** Nothing to accept, a small Stop button, and no repeated ideas.
- **Neon can search the web.**`}</Md>
        <Md>{`## Agenda and outcomes

- **The agenda follows the conversation.** It updates when you agree a goal or change topic.
- **Ask for a change and it happens**, with no question back.
- **[One line per topic](goto:agenda/01-agenda)**, with "more" for the detail.
- **One count everywhere**: "1 of 4 done · 1 parked". Parked topics never count against you.
- **The outcomes document misses less.** It now includes decisions made in the chat or by agents, and keeps unanswered questions open.
- **Status icons**: ✅ Done, ⚙️ Doing now, ➡️ Next.`}</Md>
        <Md>{`## Look and phone

- **[Conn looks like one of the team](goto:call/04-conn-speaking)**: smaller, in the same style as the agents.
- **[The phone shows your agents](goto:phone/04-working)** and what each is doing. Tap one to write to it privately.
- **The phone's message box** no longer mentions Shift+Enter.
- **Small fixes**: [the hold screen](goto:call/11-on-hold), the presenter's bar covering a tab, formatting marks flashing before a document, wrong avatar colours, a finished room showing time left, and a few labels.`}</Md>
        <Md>{`## Behind the scenes

- **[This design board](goto:about/01-read-me)**: 96 screens that run the real app.
- **A test that replays your call** in a real room, with a real voice and Neon.`}</Md>
      </Col>
    </Row>
  </Doc>
);
