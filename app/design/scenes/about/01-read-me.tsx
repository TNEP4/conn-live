import { Doc, Md } from "@marver-design/marver/content";

export const meta = { title: "Conn Live today", intent: "notes" };

export default () => (
  <Doc layout="document">
    <Md>{`# Conn Live today

Every screen and panel of the app, as it ships. These are not mockups: each frame runs the real app code with a recorded demo room behind it, so when the code changes, the frame changes.

## How to review

- **Comment** on any element. The comment knows which frame and which part you meant.
- **Press P** to use a frame: tabs, menus and buttons work. Nothing you click reaches a real room.
- **Switch the theme** to see all of it in dark.

## What is here

This board has the key screens. The boards under **Every screen** in the sidebar have all 96, one area each.

| Board | What it shows |
|---|---|
| Call | Joining, talking, agents at work, muted, on hold, ending |
| Agenda and top bar | Topics, outcomes, the time budget, the view menu |
| Layouts | Talk, work, focus, review, and all three panes |
| Documents | Reading, commenting, versions, editing, two side by side |
| Presenting | An agent walks you through a deck and takes questions |
| On the stage | Whiteboard, choices, diagrams, code, pages, apps |
| Panels | Chat, private threads, transcript, telemetry, files |
| Settings | The whole page, adding an agent, joining from a phone |
| Phone | The same room on a phone |
| Edges | Opening, reconnecting, ended, errors, an empty room |

## Fixed on 11 Dec

The four visual issues that were listed here are fixed, and the glass orbs are in the app. See [what shipped on 11 December](goto:about/03-what-shipped-11-dec).

## Decided on 10 Dec

- [The phone shows the agents](goto:phone/04-working) and what each is doing. Tap one to write to it.
- [The agenda has one count](goto:agenda/01-agenda): "1 of 4 done". Parked topics never weigh on it and are named apart.
`}</Md>
  </Doc>
);
