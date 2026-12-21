import { Chart, Col, Doc, Md, Row } from "@marver-design/marver/content";

export const meta = {
  title: "Everything Conn does",
  intent: "spec",
  description: "The whole product as it stands on 11 December, with a link to each screen, and how the calls have gone",
};

/** scripts/scorecard.mjs on every call longer than ten minutes */
const CALLS = ["7 Dec", "8 Dec", "9 Dec, afternoon", "9 Dec, evening", "10 Dec, early", "10 Dec, late", "11 Dec"];
const CUT = [34, 36, 42, 25, 9, 29, 12];

export default () => (
  <Doc layout="wide">
    <Md>{`# Everything Conn does

Conn is a live voice room on your Mac. You talk, and a small team of AI agents answers, works and shows things on one shared screen. Started on 7 December 2026, tested with you in seven calls since.`}</Md>
    <Row>
      <Col>
        <Md>{`## Who is in the room

| | What they do |
|---|---|
| **You** | Talk, decide, interrupt at any time |
| **Conn** | The live voice. Keeps the talk going and passes work on |
| **Claude** | The director. Watches everything, keeps the record, runs the room |
| **Alpha, Neon and others** | Build, research and review, each in their own voice |

Agents can run on Claude, Codex, Gemini or Hermes, on this Mac or on another machine.`}</Md>
        <Md>{`## Talking

- [Talk, and interrupt anyone](goto:call/03-you-speak). One voice at a time.
- [Each agent speaks in its own voice](goto:call/05-agent-speaking), as loud as Conn.
- Name an agent to ask it directly, or let Conn choose.
- [Ask for quiet](goto:call/12-conn-quiet), [mute](goto:call/10-muted), [pause the room](goto:call/11-on-hold) or [take a moment to think](goto:call/14-pause-to-think).
- [Live captions](goto:call/15-captions-menu) for you, the agents, or everyone.`}</Md>
        <Md>{`## Seeing who does what

- [A glass orb for everyone](goto:call/06-agents-working), in their colour, with their logo.
- Each verb has one gesture: listening, thinking, reading, writing, speaking, needs you, done, away.
- [Right-click an orb](goto:call/16-agent-menu) to nudge, pause or mute an agent.
- [A model limit shows on the agent](goto:call/08-model-limit), with the date it ends.`}</Md>
        <Md>{`## Agenda and outcomes

- [An agenda that follows the talk](goto:agenda/01-agenda), one line per topic.
- [A time budget](goto:agenda/04-time-budget), with a word at half time and near the end.
- [Each topic ends with one line](goto:agenda/03-outcome-to-confirm) on what was decided, which you can confirm or change.
- At the end: a page of outcomes, and a report of what it cost.`}</Md>
      </Col>
      <Col>
        <Md>{`## The shared screen

- [Documents](goto:stage/01-document), with [comments and highlights](goto:stage/03-comments), [versions](goto:stage/04-history) and [editing](goto:stage/06-edit).
- [Web pages](goto:kinds/08-page), new: light, good-looking, and every part can be pointed at.
- [A whiteboard](goto:kinds/01-whiteboard) you and the agents both draw on.
- [Choices to pick from](goto:kinds/02-choices), [diagrams](goto:kinds/05-diagram), [charts](goto:kinds/07-chart), [code](goto:kinds/06-code), images and live apps.
- [Two things side by side](goto:stage/08-split).
- Your Marver canvases, which agents can drive.`}</Md>
        <Md>{`## Presenting

- [An agent presents slides](goto:walkthrough/01-presenting) by itself, one after another.
- [Ask in the middle](goto:walkthrough/02-paused-for-question). It stops, [answers](goto:walkthrough/03-answer), and carries on.
- Say "next", "back" or "go to slide 5". It reacts at once.`}</Md>
        <Md>{`## Chat, record and cost

- [Room chat](goto:panels/01-chat) and [private threads](goto:panels/03-private-thread) with one agent or a few.
- [One transcript](goto:panels/07-transcript) of everything said and done. [Search it](goto:panels/08-transcript-find) or fix a misheard line.
- [What you really pay](goto:panels/11-telemetry-usage), by part and by topic. Work covered by your plans is apart.
- Every room is a plain folder on your Mac.`}</Md>
        <Md>{`## Anywhere

- [The same room on your phone](goto:phone/04-working), over your own private network. [Scan a code to join](goto:settings/03-join-from-phone).
- [Agents from other machines](goto:settings/02-add-remote-agent), with their own key.
- [Four layouts](goto:layouts/01-talk): Talk, Work, Focus, Review. By click, by key or by voice.`}</Md>
        <Md>{`## Agents control everything too

Anything you can do on screen, an agent can do through the same 115 actions. What you do yourself always comes first: if you have just moved the view, an agent's change is only a suggestion.`}</Md>
      </Col>
    </Row>
    <Md>{`## How the calls have gone

How often one of Conn's replies was cut off or talked over. The goal is under 10%. These calls ran before today's new version.`}</Md>
    <Chart
      h={280}
      option={{
        grid: { left: 44, right: 48, top: 24, bottom: 32 },
        xAxis: { type: "category", data: CALLS },
        yAxis: { type: "value", axisLabel: { formatter: "{value}%" }, max: 50 },
        series: [{ type: "bar", data: CUT, barMaxWidth: 56, label: { show: true, position: "top", formatter: "{c}%" }, markLine: { symbol: "none", data: [{ yAxis: 10, label: { formatter: "Goal" } }] } }],
      }}
    />
  </Doc>
);
