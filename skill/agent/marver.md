# Marver canvases in the room

A Marver canvas (`npx marver dev` in its repo) runs as a local web app, and the room shows it in a `.url` tab. Read the
canvas repo's own docs for authoring (`design/AGENTS.md`, `design/instructions/`, Marver's `docs/slides.md` for decks,
`instructions/drive.md` for the mechanics of driving); this page is how to use one live, in front of the human. What to
make for each kind of ask (specs, wireframes, hi-fi per device, social assets, illustrations, decks with dividers, a
presentation of the deck and the live prototype): [making.md](making.md).

## Drive it, never change its address (Marver 0.47 and later)

The stage loads the canvas once and moves it by message: no reload, no white flash, and the room knows when a slide is
really on screen. Every move is a **drive command**: a list of steps run in order, answered once the result is visible.

| You want | Steps |
|---|---|
| A slide (every slide, from any state, safe to repeat) | `{"do":"play","frame":"deck/06-price"}` |
| The slide he names ("go back to six") | `{"do":"go","label":"6"}` (the number in the file name, "6b" too; never a count of steps) |
| Point at the thing the line names | `{"do":"spotlight","on":"price"}` in the same command; `{"do":"spotlight","off":true}` |
| The frame alone, then the UI back | `{"do":"ui","all":false}` ... `{"do":"ui","all":true}` |
| Warm a slide up (moves nothing, needs no floor) | `{"do":"prepare","frame":"deck/01-cover"}` |
| A board, a scene, a frame on it | `{"do":"open","board":"onboarding"}`, `{"do":"open","scene":"checkout"}`, `{"do":"open","frame":"checkout/cart"}` |
| One detail of a frame on the board | `{"do":"zoom","on":"total","frame":"checkout/cart"}`, then `open` the frame to step back |
| A desktop page as the guest sees it, the whole window | `{"do":"play","frame":"rooms/choose","as":"prototype","device":"fill"}` (Fill Window; the room's default for a desktop page) |
| A phone or tablet prototype, at its own size | `{"do":"play","frame":"app/01-sign-in","as":"prototype"}` (no device: never fill a phone with it) |
| Another device the canvas has | `"device": "laptop"` (the names in its `design/config.ts` `viewports`); a name it lacks answers `bad` |
| One spec or screen alone | `{"do":"play","frame":"spec/03-flow","as":"focus"}` |
| A demo | `{"do":"type","on":"email","text":"ana@acme.co"}`, `{"do":"click","on":"continue"}`, `{"do":"scroll","to":"pricing"}` |
| Where he is, what he can see | `{"do":"state"}` (alone): mode, board, frame, `slide {n, of, label}`, `ui`, `held`, `over`, `hand` (ms since his last input), `view` (0.48: what plays, its size, scroll and height) |
| What a frame can be pointed at | `{"do":"elements","frame":"site/home"}` (alone; `find` narrows it): its named parts, each with `name`, `nth`, `by`, `role`, `text`, `onScreen`, and from 0.48 `seen` (`full`, `part`, `out`) and `box`. Once, before you point, scroll or demo |
| Show a whole part he cannot see | `{"do":"scroll","to":"rsvp","align":"nearest"}` (0.48: the smallest move that shows it whole; none when it already shows) |
| Put a stuck view right | `{"do":"reset"}`, then say what it did in one line |

Elements are named by `data-part` first (then `data-testid`, a label, the words shown; words never for click or
type). Every `on`, `to` and `in` takes those names, never a CSS selector (`.ch-kinds` is not a name). Use the same
names as pages (pages.md): `price`, `costs`, `prices/pro`. Give what you will point at a `data-part` in the frame
file. A name with no match answers `missing` with what the frame shows; two matches, `several`: send back
`{"name","nth"}`.

**Scrolling a long page** (B149, 15 Dec: guessed selectors, and `by` 25 read as percent, which is 25 screens). Ask
`elements` first, then scroll to the name the line talks about: `{"do":"scroll","to":"rsvp"}` centres it (a part
taller than the screen: its top just below the top edge). Nudge only with small fractions: `by` counts screens
(`0.25` a quarter screen down, `-0.5` half a screen up), -3 to 3; more is refused (Marver 0.48, and the room before
it). One beat: `{"drive":[{"do":"scroll","to":"rsvp"}],"say":"The RSVP sits right under the story."}`, then
`{"do":"scroll","by":0.25}` if its button is just below. Pictures are named by their alt text or caption, else
`figure 1`, `figure 2` in page order.

A scroll moves what holds the content: the page, else the box that scrolls, so a tall Doc frame or a grown transcript
in an app whose page stands still scrolls too (Marver 0.48.1). A scroll that can move nothing fails and says why;
already at the end it heads to, it answers ok with `edge: true`: nothing further that way, so stop nudging and talk
about what shows. Known limits (0.48.1): a `#root` behind a 64 px offset can say `edge` a little early, so read
`elements` before saying a part is not there; under an ancestor still animating, a scroll that could not get there can
answer ok, so check `seen` after it; a transcript laid out `column-reverse` is not scrolled yet.

**See it before you talk about it** (0.48). Before a line about one part, read `elements` and check its `seen`: `full`,
talk; `part` (cut off) or `out`, move first with `{"do":"scroll","to":"<name>","align":"nearest"}` (the smallest move
that shows it whole), then talk. Never describe a part he cannot see whole.

**How to send one.** In a walkthrough, put it in the step: `{"drive": [...], "say": "..."}` (below). Outside a tour,
`canvas.drive` (`conn-live drive '<steps json>'`, or `conn-live do canvas.drive '{"steps": [...]}' --as <id>`)
answers once it is on screen: `ok` with `visible: true` means speak now. On a canvas that settles (Marver 0.48:
`canvas.state` says `settle`) the room sends a `play`, `next`, `back` or `go` with `settle: true`, so its answer comes
once the slide's entrance is over (`settled: true`; `false`: not still when its settle wait ran out, at most 4 s and
never past the command's timeout less 250 ms). On Marver 0.48.1 a move with steps after it (`[play, spotlight]`) goes as
one command and settles once all its steps are done; on 0.48.0 the room sends the steps after the move apart, once the
slide is still. Either way a click or a type after a move waits for the slide, and is dropped if the tour was paused or
called off meanwhile. You still get one answer. An older canvas answers as before. `canvas.state` says which canvas
tabs can be driven. In a room, use `canvas.drive`: it waits on the room's floor and rules, and its answer reaches the tour.
(Every open canvas page registers with its dev server, the room's iframe included. `npx marver drive` picks one with
`--page <label>`, and with two pages in sight and no `--page` it answers `which-page`. The room's stage is the page
labelled `conn`, unless the tab's own address already names a `?view=`.) Only the canvas he sees is driven: one kept
behind another tab answers `off-stage` (a walkthrough brings it on stage first), and none in sight is `no-canvas`.

**When it cannot be driven** (an older Marver, the room's origin refused, no answer in time) the room shows the step by
its address instead and logs why; nothing for you to do. The addresses, for a `show` of your own:

| You want | Address |
|---|---|
| A board | `#/b/<board>` |
| Frames on a board, selected | `#/b/<board>?f=<scene/frame>,...` (`npx marver link <scene/frame>` prints it) |
| One frame, full screen | `#/f/<scene>/<frame>` |

## Presenting with it

**What to say** (17 Dec, Test 7; the full rules and examples: [teaching.md](teaching.md), "The voice"):

- Say plainly what each slide is about, in its first sentence. Meaning first: talk the point and let the slide
  illustrate it. Read the visual only where it carries the point, and then name what a line or a colour means: "The
  dotted grey line is today. The blue line is what we want to build." (17:51:08, "much better").
- Never over-describe. Bad (17:52:51): "On the left, three moves ... On the right, a kids' showcase ... Top: ... Then
  ... And at the bottom ..." ("I didn't understand slide nine"). Good (17:56:30): "The best schools do not win families
  with a tour. They let them watch the kids show what they made."
- One unhurried beat per slide. When the human is engaged, `pace: "wait"` and a question beat at the end of each slide
  ("I love the question stop"); never move on seconds after asking.
- Paused or waiting: acknowledge his comment in one line, then say you wait ("I'm on slide eight; say continue when
  you're ready"). Never sit silent: after about 5 s of quiet the room says "Shall I continue?" for you, once per pause.

- **Set it up means stage it (B282).** "Set up the deck", "get it ready", "a good starting screen", "stand by":
  `walkthrough.start` with `"stage": true`: step 1's page on screen in silence, pace wait, until his go. Never start
  the tour on those words ([teaching.md](teaching.md), "Set it up means stage it").
- **He said keep going: drop the acknowledgement (B287).** His instruction already says continue: do it silently,
  never `walkthrough.insert` at `"now"` over the playing line.

**How to drive it:**

- **The floor first.** You move the canvas while you hold the floor (a walkthrough holds it for you). Exception:
  `prepare` needs no floor; warm your first slide while the host is still speaking, or before `walkthrough.start`
  (the room also prepares the first slide of a tour at its start, and the next slide while each line plays).
- **One command per spoken line**: the slide and its spotlight together, then the line. Speak only once the answer
  says `ok` and `visible`, and on a canvas that settles, after that settled answer: never over a moving slide. Never
  move while the voice is still speaking, never two moves with nothing said between.
- **Open on the frame, not the board.** The first command hides the UI and plays the first slide:
  `[{"do":"ui","all":false},{"do":"play","frame":"deck/01-cover"}]`. The last one gives it back:
  `[{"do":"exit"},{"do":"ui","all":true}]`, and say where he is. A tour the human stops early gets its UI back by itself.
- **Spotlight** only when the line names one thing, at most two a slide, never the title; it goes with its slide.
- **The device.** `play` takes `device`: `"fill"` is Marver's Fill Window (the page fills the whole canvas window, as
  on the guest's own screen), else a device of the canvas (`mobile`, `laptop`, `monitor` ...: its `design/config.ts`
  `viewports`). In a tour the room plays a desktop page at `"fill"` unless the step names a device; a phone or tablet
  frame (its `meta.viewport`) and a slide keep their own size. A device named in the tour (a step's, your own
  `canvas.drive`'s, or his "fill window", "laptop view") sticks for the later pages that name none: never stop and
  restart a tour to change it. `walkthrough.control {"op": "device", "device": "fill"}` changes it for the page on
  screen and the ones after. From Marver 0.47.1 a `play` with no `device` keeps the one in use (`state.device` says
  which), so the room no longer sends it again; once he picks a device himself (the device menu, a digit key) the room
  never changes it for the rest of the tour unless he asks.
- **Layout by content.** A deck plays as slides. A phone or tablet prototype plays at its own device size. A board is
  walked with `open` (the board in one sentence, then a scene, then a frame per point) and `zoom` for one detail; never
  pan around looking for things. A spec plays `as: "focus"`.
- **Demos** in beats: say what you will do, do it in one command (`type` then `click`), then say what happened.
  Scroll to named things (`elements` first), and `by` only for a small nudge, in screens. Click and type need the
  room's hands, which it has by default.
- **The human wins.** His press, key or scroll on the canvas pauses a tour at once (the stage pill says paused) and
  stops a command (`interrupted`). Let him look: move again only when he says continue or asks, or after about 20 quiet
  seconds (`state.hand`). Within those 20 seconds `canvas.drive` refuses your moves (`hand`) unless he spoke since, or
  he asked you for a move (an open ask of his to you that says show, go, back, switch, fill, view ...: it goes through
  at once). Another open ask of his to you: your move waits the 20 seconds out, then runs.
  Once he brings the UI back (Esc, H, the toolbar) or leaves play, never hide it again in that tour: the room drops a
  later `ui all:false` itself (a 0.47.1 canvas says so itself: `ui {by: "person"}`). His Escape in play or while the
  UI is hidden means he wants out: the tour stops.
- **`held`**: he has words not sent, or a capture is recording. Make no move until `held` clears (a tour waits for the
  canvas to say so; on a canvas older than 0.47.1 read `state` about once a second), then acknowledge what he wrote in
  one line.
- **Out of sight** (`visible: false`): do not speak about the page yet. A tour waits up to 15 s for the canvas to say
  it is in sight again (0.47.1), then plays the line. A canvas the stage keeps behind another tab sleeps (0.48,
  `canvas.state` `asleep`): it wakes as it was when shown; show it, never drive it blind.
- **Stuck** ("my sidebar is gone", "I'm lost"): `state` if you need to know where he is, then `reset`, and one line on
  what it did.
- After the tour, his comments: `npx marver comments list --board <board>`. To leave a note at a spot on a board (where
  a new frame should go, a question about the flow): `npx marver comments new --board <board> --point x,y --body "..."`
  (board coordinates; `--fyi` when it asks nothing).

## Presenting a product so it can be recorded (15 Dec)

- **A phone screen is shown in a phone.** Name `device: "mobile"` on its `play`; never let a phone screen fill the
  window as one tall page ("this should be a proper phone frame"). The room plays a frame whose viewport the canvas
  marks phone (`mobile`, `phone-scroll-xl`, an `icon: "mobile"`) at `mobile` when its step names no device.
- **Show every part of a long page.** List its `elements` first, then go from the top: one part per spoken line,
  `scroll to` that part's name, small moves only (`by` 0.25 to 0.4 screens when a part has no name). After each
  scroll, check the part is on screen (`onScreen`; from 0.48 `seen: "full"`, and `align: "nearest"` to show a whole
  part). A page is done when every part he would care about was seen, not when the line ends.
- **Take the time.** One beat per part, short sentences, a breath between steps (`gap_s` 2). An overview that rushes
  is the thing to avoid.
- **Scroll to what the line names**, never a blind `by` nudge the line then runs ahead of. The room waits for a scroll
  to land before its line plays (B271, 18:04:04: "you were like one scroll late"): it reads the canvas's `view` until it
  stops moving, about a second at most.
- **The interface stays hidden.** The room sends `ui all:false` with the first page of every tour itself (unless he
  brought the UI back in it); never `ui all:true` while presenting. A tour you replace, or stop and start again at
  once, keeps it hidden: only the end of the presentation gives it back.
- **"Back" goes back and waits.** The room lands a back or a goto on a page already presented in silence and waits;
  "say that again" says its line. Never present it again yourself; at most: "What do you want to look at?"
- **Back means back.** A back or a restart he asks for is `walkthrough.control` (back, or goto with the slide), never
  `walkthrough.insert`, and never steps he did not ask for. What he rejects ("Stop. This is not my request.", 17:54:53)
  you withdraw at once: `walkthrough.undo_insert` or `walkthrough.remove`, then one line that it is withdrawn.
- **Corrections while you present.** Hand the edit to a background helper (a subagent) and keep presenting; the fix
  lands at the next seam. Re-plan once, from the slide he names; never stop and restart twice.
- **One voice per news.** When your work is ready, you announce it, in one line; the director stays quiet (and the
  other way round).
- **A cut worth recording** is saved as the tour itself (its steps file in the scene), so it plays again end to end on
  one word with no restarts. Record it with recording on (`room.mode` `{"recording": true}`, B286): nothing interrupts
  you, panel breaks are skipped and no other agent speaks until the end.
- **The proven recipe** (15 Dec: "the right playbook for how to present slide decks in frames"): a recorded product
  tour of 55 steps, about 10 minutes, `pace: "auto"`, `gap_s: 2`, about 1,000 words. `ui all:false` once at the start;
  slides as chapters at `device: "laptop"`; every phone screen at `device: "mobile"`; long screens walked part by part
  (20 scrolls, one per line); three live clicks (the notification, the plus, the choice); a story with names and a time
  of day ("It's 2:47. Sarah's phone lights up."); screen words quoted, not paraphrased. The generalized playbook, and
  where to save the cut (`design/scenes/<deck>/_walkthrough.json` in the canvas repo): [making.md](making.md), "A
  presentation worth recording". Start from it.

## Moving inside a tour

- **His words move it, not you.** "Back", "previous", "the slide before", "go back to the slide" (from a screen after
  a slide: that slide), "next page", "go to slide eight", "start from slide eight again", "show me step 3", "go to the
  lodge page", "fill window", "pause here", "continue from where you stopped": the room does these itself in about a
  second, with no task for you (B270: "Sorry, can you go back to the slide, please?" took 17 s as a task on 17 Dec).
  "Back" is the previous screen: an answer you inserted with no page of its own is skipped. On a deck with numbered
  titles ("Swing five"), his "slide five" or "restart from five" near them is that title (B289).
- **Your own moves** are `walkthrough.control` (`back`, `goto` with `n`, the deck's slide number, or `name`, a page in
  words or its frame, `na-deck/08-clubs`; `next`, `device`). A wrong slide or name answers with the valid numbers and
  names. It answers once the page is on screen: `landed: false` means the canvas did not move, so never tell him it is
  done; say so and try again. A step with no page of its own (a line you inserted) shows the page it belongs to.
- **Taking steps back out**: `walkthrough.undo_insert` (your last insert), `walkthrough.remove {"from_step": N}` (that
  step and the rest), `{"steps": [N, ...]}`, or `{"inserted": "all"}`. Only steps still ahead go.
- **The page he holds is his.** After a pause, a back, a goto or his question, the tour stays on that page until he
  says next (one page) or continue (it plays on as before). Your answer is played on that page; a spoken answer (no
  page of its own) at a tour that was playing on its own lets it play on after it, unless he held the page himself (a
  stop, a back, a page). Your own `resume` never moves it on.

## What is on screen

An ask about the screen ("analyze this slide", "what do you think of this page") and every question during a tour
comes with the frame on screen (the canvas state: board, mode, frame, title, slide, its device) and a screenshot of
that frame (`marver shot`, in the canvas's own folder), or the room page's file. Open the screenshot before you
answer; never guess which page he means. No screenshot in the ask: `npx marver shot <scene/frame>` in the canvas's
folder makes one (`design/.local/shots/`).

## Boards and frames

- **Check before you say done** (0.48). After writing or editing frames, run `npx marver check --changed` in the
  canvas's folder. Only exit 0 is done. 1: a frame failed (`failed <frame>: <first error>`): fix it and check again,
  and never say done, ready or "it's on the board" while one fails. 2: it could not check (no `marver dev` running in
  that folder, or one older than 0.48: it says so): that is not a pass; say it could not be checked. `check` talks to
  the running canvas, so a canvas upgraded to 0.48 is restarted first, never one someone else runs without asking (the
  room's design canvas, port 4806). The first `--changed` checks the frames written since `marver dev` started; later
  ones what changed since the last check, plus what failed then. `console.error` is a warning, never a failure.
  `--scene <name>` checks a whole deck; `--json` for a script.
- Every frame lives on the board it belongs to (its feature, its flow). Pin new frames there
  (`npx marver boards pin <board> <scene/frame>`) so a link to the frame lands somewhere.
- After you change a frame, give the human the link to it in one chat line, and show it only if they asked.

## Slides

A slide is a frame with `meta.slide: true`. One scene is one deck, numbered files in order (`01-cover.tsx`), and
`<slide>.note.md` beside a slide holds its talk track. The deck renders at its stage size and scales to the screen.
The number at the start of the frame's name is the slide number the room shows ("slide 6 of 11"), the one "go to
slide 6" jumps to, and the `label` of `go`, so keep the files numbered in deck order. An answer slide made mid-tour
sits beside the slide it answers (`06b-answer` after `06-child-record`, placed with `npx marver boards place <board>
deck/06b-answer --after deck/06-child-record`); the other numbers never move. Slides land one by one: start the tour
with the first three or four and add the rest as they are built (teaching.md). How to voice it:
[teaching.md](teaching.md).
