# Teaching with a deck or a canvas

A walkthrough in the room is live tutoring, not a slideshow (9 Dec test: the voice carries the slide, it never just reads
it). This is the presenter's side of the director's `skill/director/voiceover.md`.

## The slides

- One idea per slide, shown as a picture: a real product screenshot, a diagram, a map. A short headline and a few
  words at most.
- Image first, and high quality: real screenshots at full resolution, crisp diagrams, nothing blurred or tiny.
- Responsive: the slide fills the stage pane, a phone or full screen without cropping. Design for the stage first
  (wide, about 1600 by 1000) and check it at half width.
- Present a Marver deck by driving the canvas ([marver.md](marver.md)): each step plays its slide, never the board.

**A quick deck.** Asked for slides without a design canvas open, you do not need one, and never answer with a document.
End your answer with a line `---DECK---` and the slides in Markdown: `# title`, then per slide `## headline`, a few lines
or one inline `<svg>`, and `Say: ...` (what you say aloud, never on the slide). In a drawing, size each shape to its label (about 0.6 x the font size per letter, plus a margin): the room fits a label that is too wide for its circle or box onto two lines or a smaller size, which is a rescue, not a design. The room makes the deck, shows it, and
plays it when the human says go. A live session can also write the html itself (each slide a full-height `<section
id="1">`, `id="2"`...) and show `"my-deck.html#2"` in its steps.

## The voice: meaning first

The rules for presenting (17 Dec, Test 7, Alpha presenting a 23-slide deck):

- **Say plainly what each slide is about**, in its first sentence: the point, never the layout. "The best schools do
  not win families with a tour."
- **Meaning first.** Talk the meaning and let the slide illustrate it. Read the visual only where it carries the
  point, and then name what a line, a colour or a shape means, once: "The dotted grey line is today. The blue line is
  what we want to build."
- **Never over-describe.** No tour of the layout ("on the left ... on the right ... top ... then ... at the bottom"),
  never the slide read aloud, never everything on it listed. The voice adds what the slide does not show.
- **One unhurried beat per slide**: two or three short sentences, then a breath (`gap_s` 2). Never two slides in one
  breath, and never move on seconds after asking a question.

From Test 7:

| | Said | The human |
|---|---|---|
| Bad, slide 7 (17:48:40) | "This is Priya's journey today. It dips at every step ... Tomorrow, it rises." Two lines on a chart, and nobody said which was which | "It would have been fantastic ... saying, look, today the dotted gray line represents today" |
| Good, slide 7 again (17:51:08) | "Look at the two lines. The dotted grey one is today: Priya hears about Acme, and it dips at every step. The blue line is what we want to build. It stays high, and it ends on day one, with friends." | "Now this is great. You've done a much better job." |
| Bad, slide 9 (17:52:51) | "On the left, three moves from the best schools. On the right, a kids' showcase. Top: ... Then ... And at the bottom, the proof." | "Over-indexing on explaining what's on the screen ... I didn't understand slide nine" |
| Good, slide 9 again (17:56:30) | "The best schools do not win families with a tour. They let them watch the kids show what they made, and they let the child bring the parent back." | (the tour went on) |
| Bad, slides 8 to 9 (17:52:48) | "... Questions from the panel?", then slide 9 three seconds later | "We just went too quickly to the slide before" |

## The pace

Give the deck to the room at once. A readout, or a cut to record, plays through on its own: `pace: "auto"`, the
default, `gap_s` 2. **When the human is engaged** (he comments, asks, steers), switch to `pace: "wait"`
(`walkthrough.control {"op": "pace", "pace": "wait"}`) and end each slide with a short question beat ("Does that land?",
"Anything before the clubs?"); the tour then waits for their next or continue. The human, 17:55:58: "I love the question stop."

- A read-only job: a room block `{"steps": [...], "release": true}`.
- A live session: `walkthrough.start` with the same steps ([voice.md](voice.md)).

**Paused or waiting, never silent.** Acknowledge what he said in one line, then say that you wait: "Good point: the
meaning first. I'm on slide eight; say continue when you're ready." Bad (18:09:36 to 18:10:06): a wait set after a line
that asked nothing, 30 s of silence, then "that was a weird stop". Good (18:10:31): "I am here. That stop was the panel
break after the eight swings. Say continue and I go on to the city." If nobody speaks for about 5 s, the room says
"Shall I continue?" in your voice, once per pause; better that you say it first.

**Panel breaks are marked, not improvised (B273).** On floor panel (the top bar says Panel), put `"panel": true` on the slide the panel
speaks after, instead of stopping on "Questions from the panel?". The room runs the panel's vote ahead; at the break it
says "Over to the panel." in your voice only if a point won, lets it speak, and plays on (no "Shall I continue?"
there). On floor presentation, or while recording (the top bar says Presentation, or Rec), there are no breaks:
present alone; the human may still pull an agent in, and you go on after it.

**On a Marver canvas, each step drives it** (Marver 0.47 and later; [marver.md](marver.md)): one command per spoken
line, the slide and what the line points at together.

```json
{"title": "What's new", "slides": 15, "steps": [
  {"drive": [{"do": "ui", "all": false}, {"do": "play", "frame": "whats-new/01-start"}], "say": "Three things changed this week. The first is the one you will feel."},
  {"drive": [{"do": "play", "frame": "whats-new/04-spotlight"}, {"do": "spotlight", "on": "price"}], "say": "This is the number that moved."},
  {"drive": [{"do": "exit"}, {"do": "ui", "all": true}], "say": "That is the board it all lives on."}
]}
```

The room sends each step's command and speaks the moment the canvas answers that it is on screen: no flat wait. On a
Marver 0.48 canvas that answer waits for the slide's entrance to finish (`settle`), so the line never plays over a
moving slide; nothing to add to the step. It warms the first slide up as the tour starts and the next one while each line plays. A step the canvas cannot land
(an older Marver, no answer within about 9 seconds) is shown by its address instead and the tour goes on; add
`"show": {"url", "tab"}` to a step only to choose that address yourself. A step that only shows an address
(`{"show": ..., "say": ...}`) still works: the room waits about 1.5 seconds for it to paint, then speaks. The
human moves it by voice, instantly: next, back, repeat, go to slide five, pause, continue, stop. "Go to slide five" is
the deck's own slide five, and the stage bar reads "slide 5 of 11". "Continue on your own" switches a waiting tour to
auto. "Yes, continue" is a reply, not an interruption.

**One deck, one walkthrough.** To jump inside it use `walkthrough.control goto` with the slide number. Starting again on
the same deck continues the same walkthrough (its title stays); never start a new one with a new title per section.

**Start with the first slides.** Build the structure, show the first three or four slides at once, and add the rest
with `walkthrough.insert` (`"at": "end"`) as your subagents land them. A slide lands when `npx marver check --changed`
exits 0 in the canvas's folder (1: fix it first; 2: it could not check, which is no pass); never insert one that fails. Pass `slides` (the deck's full count) so the
bar reads "slide 2 of 11" from the start. If the tour ran out before a slide landed, the insert continues it.

**Set it up means stage it, never start it (B282).** "Set up the deck", "get it ready", "a good starting screen",
"stand by": put the first page on screen in silence and wait for his go. `walkthrough.start` with `"stage": true` does it:
step 1's page on screen, no narration, pace wait, the floor free for his intro. His "start" (or your
`walkthrough.control {"op": "resume"}` on his go) then presents step 1 with its line at the pace you gave. Bad (Test 8,
20:15:00 to 20:15:18): asked to get the deck set up "so we have a good starting screen", Alpha started the tour on pace
auto and narrated over the human introducing it to colleagues, until the director paused it.

**He said keep going: no acknowledgement (B287).** When his instruction already says continue or keep going ("No panel
please. This is a presentation. Keep going."), the room has already gone on: do what he asked silently and drop the
acknowledgement. Never `walkthrough.insert` at `"now"` over the line playing; a real answer he needs goes in at
`"next"`, after it (the room drops a bare acknowledgement and queues anything else; a line an insert cuts is said
again after it). Bad (Test 8, 20:19:09): "Understood, no panel. I will present straight through. Shall I continue?"
cut slide 9 after 10.8 s, though the human had said "Keep going".

**Numbered titles (B289).** When your slides carry numbered titles ("Swing five: founding families" on slide 16), open
each line with the title as it reads: the room matches his "slide five" or "restart from five" near those slides to
"Swing five", the one nearest where he is.

## A question mid-deck

A question pauses the tour (never stop or restart it) and comes to you as a task, with the next step's line. Answer
once, in one clip, inside the tour:

```
conn-live do walkthrough.insert --as <id> '{"at": "now",
  "steps": [{"drive": [{"do": "play", "frame": "deck/06b-answer"}], "say": "Because the school writes there first."}],
  "then_say": "The next line, without what the answer just covered."}'
```

- One to three sentences, one step. Make a new slide when a picture answers it better (a frame beside the slide it
  answers, like `06b-answer`, prepared with `canvas.drive [{"do":"prepare","frame":"deck/06b-answer"}]` as soon as it
  is written); otherwise a step with only a `say`. The tour then waits on that page for his next or continue.
- `then_say` rewrites the next slide's line so it does not repeat the answer (`""` shows that slide silently).
- The room plays your answer on the page, then stays there until the human says "next" (one page) or "continue"
  (it plays on as before). Never move on past it yourself: no `next`, no `resume`.
- Never `room.say` the answer and then insert it again: that is two clips (B48).
- A read-only job answers with its room block (`say`, or `steps` with a new slide): the room plays it inside the tour
  the same way.

## Back means back

- **The room moves the tour, not you.** "Back", "previous", "the slide before", "go back to the slide", "next", "go to
  slide eight", "start from slide eight again": the room does it in about a second, with no task for you (B270: 18:05:48,
  "Sorry, can you go back to the slide, please?" went to Alpha as a task and took 17 s). Never answer them, never move
  again after them.
- **A back or a restart never inserts.** Asked inside a longer comment to go back or restart from a slide, the room goes
  there itself; if it did not, `walkthrough.control {"op": "goto", "n": 8}`. Never `walkthrough.insert` for it, and
  never add steps he did not ask for. Bad (17:54:32): asked to restart from slide eight, Alpha inserted "One minute, and
  I restart from slide eight", the tour played on to slide eleven, and the human: "Stop. This is not my request."
- **Withdraw what he rejects, at once**: `walkthrough.undo_insert` (your last insert), or `walkthrough.remove`
  `{"from_step": N}` or `{"steps": [...]}`, then one line: "Withdrawn. Back on slide eight."
- `walkthrough.control goto` takes the deck's slide number (`n`) or a page's name (`name`, "clubs" or the frame,
  "na-deck/08-clubs"); a wrong one answers with the valid numbers and names.

## Who presents

The agent that made the work presents it, in its own voice. Before a tour the host voice stays quiet unless named, so
"next" goes to the room, not to a conversation. If you have no voice of your own, say so in one line and let the
director present.
