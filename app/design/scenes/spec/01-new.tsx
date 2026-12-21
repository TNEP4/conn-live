import { Col, Doc, Md, Row } from "@marver-design/marver/content";

export const meta = {
  title: "New in this version, 11 to 12 Dec",
  intent: "spec",
  description: "What you asked for in the Conn test call, what changed, and what still needs your ear",
};

export default () => (
  <Doc layout="wide">
    <Md>{`# New in this version

11 and 12 December 2026. Everything here comes from your test call on the 11th, and from three spoken test calls after it. Blue links open the screen that shows it.`}</Md>
    <Row>
      <Col>
        <Md>{`## Talking feels quicker

- **Conn answers sooner when you stop.** It now ends your turn by your words, not by the sound in the room. A clear request goes through in about 1 second, down from 1.8.
- **Thinking aloud is safe.** An unfinished thought gets 4 seconds before Conn takes over. A finished one gets about 2.
- **Real words cut an agent off; noise rarely does.** If a fan or the speakers still cut a line, the agent picks it up again.
- **No request gets lost.** "Open that list" vanished this afternoon because a filter dropped the reply. Now it runs.
- **No finished answer gets lost.** If you talk to someone else first, the answer waits and is then said.
- **A short question stays short,** also when Conn passes it on for you.`}</Md>
        <Md>{`## The room runs itself

- **The agenda keeps itself.** It starts topics, moves on, and closes them with one line on what was really said. [See it](goto:agenda/01-agenda).
- **Claude runs the settings.** A dot appears on the settings icon, and one chat line sums up the changes, with Undo.
- **A question during an agent's slides is answered aloud** in about 3.5 seconds, then the slides go on.
- **Agents act without being asked.** Their guide says they have access to everything. Ending the room or spending much more still needs you.
- **Conn knows what is on your screen now,** not a moment ago.
- **Claude can follow a long turn while you speak,** instead of seeing your words only at the end.`}</Md>
      </Col>
      <Col>
        <Md>{`## Pages: a new format

Between a plain document and a Marver design, an agent can now write a [web page](goto:kinds/08-page). You see it appear after a few seconds, and it is finished in about 15. It looks good by default, in light, in dark and at phone size.

- **Everything in it has a name:** cards, images, text, tables down to a row, code down to a line. You and the agents can comment on any of it.
- **Agents steer what you see:** scroll to a part, zoom in and out, make the text bigger, press a button and read the result.
- **You always win.** Your scroll or click stops the agent at once.
- **"Make me a deck" now gives real slides,** and the agent can present them.`}</Md>
        <Md>{`## Everything moves smoothly

- **[Try every move](goto:motion/01-try).** Agents fly from the circle into the call pill and back. Panels open from the edge. Captions rise in.
- **[The logo](goto:logo/01-mark) is Conn's orb in its own colour** (3, your choice). [See it in a call](goto:logo/04-in-a-call). **[The tab icon](goto:logo/02-tab-icon)** changes with the call.
- **The command bar** sits where you drew the red line.
- **[The cost panel](goto:panels/11-telemetry-usage)** starts with what you really pay, in plain words.`}</Md>
        <Md>{`## Codex on GPT-6.3 Astra

A Codex agent in the room now runs on OpenAI's newest model unless you give it another one.

## It costs less

Two thirds of what Conn's voice cost came from re-reading the whole conversation each time the room changed. That is fixed at the cause. In the last test call, 8 of 11 replies kept what they had already read, against about half before.`}</Md>
      </Col>
    </Row>
    <Row>
      <Col>
        <Md>{`## How it was checked

| Check | Result |
|---|---|
| Codex, an independent reviewer, three times | It said "do not ship" each time. Every serious fault it found is fixed; one rare case is left and logged. The fixes after that have not been reviewed |
| Automatic tests | 518 of 518 pass. A few fail now and then by timing |
| Attack tests on web pages, in a real browser | 15 of 15 pass |
| Three spoken calls, with a computer voice | The first two found two faults with a question during slides: a 66 s wait, and an answer only written. Both fixed; the third call answered aloud in 3.5 s |
| What a reply costs | About 2 cents, against 7 on average in your last call |`}</Md>
      </Col>
      <Col>
        <Md>{`## Only you can judge

1. Does Conn answer at the right moment, with your fan running?
2. Is cutting an agent off still comfortable? It takes a little longer now, up to about half a second, because it waits for real words.
3. Do the voices sound right on your laptop speakers?

## Not in this version

- **Recording the call's audio.** First tell me how long to keep it, and what to do when someone else is in the room.
- **Neon's first quick answer** still takes 17 to 35 seconds when it starts cold. Later ones take about 7.
- **Safari and a real phone** are not tested yet.
- **A label can run past its shape** on an agent's slide (B113).`}</Md>
      </Col>
    </Row>
  </Doc>
);
