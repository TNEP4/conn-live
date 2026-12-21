# Voicing over a deck or a canvas

9 Dec 2026 test: the voice carries the slide, it never just reads it. A walkthrough in the room is live tutoring, not a slideshow.

## The slides

Two kinds of deck, opposite rules (9 Dec test). A deck read offline must carry everything, so it is text-heavy. A deck that is voiced over is the opposite: visual-heavy, and the voice carries the context and nuance. In a room, build the second kind.

- Know the deck's purpose first, then make every slide serve it.
- The visual vocabulary: a title, one big number, a diagram (Mermaid, a flow, a map), a real product image, or an illustration made for the slide with an image model. Fan the visuals out to subagents in parallel to go faster.
- One idea per slide, shown as a picture: a real product screenshot, a diagram, a map. A short headline and a few words at most.
- The voice carries the explanation. It adds what the slide does not show; it never reads the slide aloud.
- Image first, and high quality: real product screenshots at full resolution, crisp diagrams, nothing blurred or tiny. More pictures, fewer words (9 Dec test: a decent job that more images, at higher quality, would have made better).
- Responsive: the slide fills whatever view the human has (the room's stage pane, a phone, full screen) without cropping or tiny type. Design for the stage first (wide, about 1600 by 1000), and check it at half width.
- Show a frame alone, never the board: on a Marver canvas the step drives it (`{"do": "play", "frame"}`, the UI hidden for the tour), else its focus view (`#/f/<scene>/<frame>`). Bigger and calmer than the board.

## The pace

- One slide, two or three spoken sentences. A readout plays through on its own (`pace` auto, B42); wait after each slide only when the human asked to step through it.
- End some slides with a short question for them, and answer their questions before moving on.
- One line per step, two or three sentences (about 20 s at most: B119 cuts a longer `room.say`). Lines queue in order; only `replace: true` withdraws a line nobody has heard yet.
- Never speak while the human talks. A line held through a long turn is dropped ("not played: waited too long"). Wait for their line to end in the transcript, then say it.
- If they talk mid-slide, the tour pauses (never stops) and the presenter answers inside it: one clip, a new slide when a picture answers better (`walkthrough.insert` at "now"), the next line trimmed of what the answer covered. "Yes, continue" is a reply, not an interruption.

## Who speaks

- The agent that made the work presents it, in its own voice. If it runs as a read-only job and cannot speak, its live session must do it (it acts with `--as <id>`); the director voicing it is a stopgap.
- Before a tour, tell the host voice to stay quiet unless named, so "next" goes to the presenter.
- Move the screen first, then speak. On a Marver canvas a step's `drive` (skill/agent/marver.md) speaks the moment the canvas says the slide is on screen, and from Marver 0.48 still: the room sends `settle: true`, so no line plays over a moving slide. A step shown by its address waits about 1.5 s for it to paint.
- Talk only about what he can see whole: before a line on one part of a page, `elements` says its `seen`; `part` or `out`, the step scrolls to it first (`{"do": "scroll", "to": "<name>", "align": "nearest"}`).
- A deck still being built is not ready until `npx marver check --changed` exits 0 in the canvas's folder (skill/agent/marver.md, "Check before you say done"); never start or extend a tour on a frame that fails.

## Hand it to the room

- A tour goes to the room once, never line by line: the presenter calls `walkthrough.start` (steps of `{show, say}`; the first three or four slides, the rest added with `walkthrough.insert` as they are built), or a read-only job ends its answer with a room block holding the `steps`. The room renders every line up front and handles next, back, repeat, go to slide N, pause, continue and stop itself, with no model round trip (9 Dec: "go back to slide five" took 30 to 60 s through the director and Alpha's next turn). A question pauses it and goes to the presenter as a task.
- Do not relay "next" yourself while a walkthrough runs: the room already did. Steer it only with `walkthrough.control` when the human asks you to.
