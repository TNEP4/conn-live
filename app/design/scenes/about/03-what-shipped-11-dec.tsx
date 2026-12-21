import { Col, Doc, Md, Row } from "@marver-design/marver/content";

export const meta = {
  title: "What shipped, 11 Dec",
  intent: "notes",
  description: "The living orbs in the real app, and the last open items of the round 4 feedback",
};

export default () => (
  <Doc layout="wide">
    <Md>{`# What shipped on 11 December

The glass orbs are now in the real room. The last open items from your round 4 feedback are done too. Blue links jump to the screen that shows the change.`}</Md>
    <Row>
      <Col>
        <Md>{`## The orbs

- **[Everyone is a glass orb](goto:call/06-agents-working)** in their own colour, with their real logo. Conn is a pearl with no logo.
- **[Conn turns green while it hears you](goto:call/03-you-speak)**, and moves with your real voice.
- **[The brightest orb is the one speaking](goto:call/05-agent-speaking).** Its rings follow the real sound.
- **You can see an agent speak and write at the same time.**
- **[Amber means it needs you](goto:call/08-model-limit).** [Away](goto:call/09-agent-offline) steps back and goes grey.
- **[Conn shows when it is thinking](goto:call/07-conn-thinking).**
- **Every change flows into the next one.** [Try any of them](goto:orbs/transitions).
- The same orbs are in the top bar, the call pill and on [the phone](goto:phone/04-working).`}</Md>
      </Col>
      <Col>
        <Md>{`## Small fixes

- **One colour per agent everywhere**: orb, name, captions and [chat](goto:panels/01-chat). Alpha's dark blue is readable now.
- **The call pill no longer covers the avatars** in a narrow window. Its text gets shorter instead.
- **[The transcript](goto:panels/07-transcript) shows clean text.** Bold and links work, with no stray symbols.
- **[Comment markers sit beside the text](goto:phone/07-stage)**, never on top of it.`}</Md>
        <Md>{`## Faster answers

- **Agents start speaking sooner.** A 15-second answer now starts after about 1 second, not 2.5. On an iPhone or in Safari it is the same as before.
- **A short spoken question gets a quick answer.** In test calls Neon answered in 4 to 9 seconds. The first try had taken 51.
- **Long answers are no longer cut off at 45 seconds.**
- **An agent's orb stops thinking when it is done.** Before, it could stay on for minutes.`}</Md>
        <Md>{`## To confirm in a real call

1. The orbs feel smooth and make it clear who is doing what.
2. Conn cuts you off less.
3. The agents sound as loud as Conn.
4. Alpha handles questions well in the middle of a deck.`}</Md>
      </Col>
    </Row>
  </Doc>
);
