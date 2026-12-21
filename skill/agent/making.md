# Making things on a Marver canvas, then presenting them

How an agent makes each kind of artifact on a Marver canvas (frames, boards, devices, decks, dividers), checks it,
and presents it in the room. Marver's own guides are the authority on craft: read `design/AGENTS.md` and
`design/instructions/` in the canvas's repo first (wireframe.md, craft.md, slides.md, boards.md, draw.md). This page
is the room's side: what to make for each ask, and how to put it in front of the human. Driving the canvas live
(every drive command, the human's controls) is [marver.md](marver.md); voicing a deck is [teaching.md](teaching.md).

## The loop, for every artifact

1. **Structure first.** Write the frame files (empty shells are fine), pin them to their board, and mark them as
   being worked on so the human sees where they will land:
   `npx marver boards pin <board> <scene/frame ...>` then `npx marver work start <scene/frame ...>`.
2. **First pieces first.** Build three or four frames, check them, show them, and let subagents build the rest
   while you present (SKILL.md, "Parallel by default").
3. **Check before you say done.** `npx marver check --changed` in the canvas's folder. Exit 0 is done; 1 means a
   frame failed (fix it); 2 means it could not check, which is not a pass.
4. **Look at it.** `npx marver shot <scene/frame>` and open the PNG before you talk about it.
5. **Hand it over.** `npx marver work done <scene/frame ...>` prints the link. Give the link in one chat line; show it
   on the stage only if the human asked to see it.

Every frame says what it is: `export const meta = { title, description }`, plus `viewport`, `slide` and the rest
below. Numbered files keep the order (`01-cover.tsx`, `02-problem.tsx`). Give anything you will point at a
`data-part` name (`data-part="price"`), so the room can spotlight, scroll to and click it.

## What to make for each ask

| The ask | Make | Where it lives |
|---|---|---|
| "Write the spec" | Content frames: `Doc` or `Md` for the words, `Diagram` (Mermaid) for flows, `Chart` for numbers | A spec scene on the feature's board (spec band) |
| "Sketch the flow", "wireframe it" | Lo-fi frames, wired into a prototype | The lo-fi band |
| "Design it", "make it real" | Hi-fi frames from the app's own components, per device | The hi-fi band |
| "A post for LinkedIn", "an Instagram square" | A static frame at the post's size, exported as PNG | A social or marketing board |
| "Draw an illustration", "we need icons" | An SVG from Quiver, or icons from the icon set, placed in a frame | Beside the frame that uses them |
| "Make slides" | A deck: one scene of `slide: true` frames, with divider slides | A slides board |
| "Present it", "walk us through" | A walkthrough that moves between the deck and the live prototype | The room, from the frames above |

### Specs

- Import from `@marver-design/marver/content`: `Doc`, `Md`, `Diagram`, `Img`, `Chart`, `Video`.
- One spec frame per question the spec answers (what, who, the flow, the open questions), not one long page.
- A feature board made with `npx marver boards new <name> --type feature` starts with spec, lo-fi and hi-fi bands.
- Present a spec with `{"do":"play","frame":"spec/03-flow","as":"focus"}`: one frame alone, read as a document.

### Low-fi wireframes and a prototype walkthrough

- Follow `design/instructions/wireframe.md`: grayscale, system font, 1 px borders, real copy, grey boxes for images.
- Wire every screen with `data-goto="<scene>/<frame>"` so the flow can be walked end to end in play mode (`p`).
- States are frames too: empty, error and loading as sibling frames where they differ.
- Variants are siblings with a letter: `landing/a-single-column.tsx`, `landing/b-split.tsx`.
- Present it as a prototype: `{"do":"play","frame":"flow/01-start","as":"prototype","device":"mobile"}`, then
  `{"do":"click","on":"continue"}` to walk it, one spoken line per screen.

### Hi-fi designs on every device

- Build from the app's real components and theme (`design/instructions/craft.md`); the winning wireframe evolves into
  the hi-fi frame, same file and id, so links and boards survive.
- Each frame is a real iframe at a real width. The devices are the `viewports` in `design/config.ts` (by default
  `mobile`, `tablet`, `laptop`, `monitor`; `tv` when enabled). A frame names its own with `meta.viewport`.
- Check every device before you show it: `npx marver shot` the frame, and look at mobile and the big monitor at least.
- Present a phone screen in a phone: `"device": "mobile"` on its `play`. A desktop page plays at `"device": "fill"`
  (the whole window) or `"laptop"`. A big-monitor view: `"device": "monitor"`.

### Social media assets (statics, images)

- Add the format to `viewports` in `design/config.ts`, for example
  `"post-square": { width: 1080, height: 1080, label: "Square post", icon: "mobile" }` or
  `"post-landscape": { width: 1200, height: 627 }`, and set `meta.viewport` on the frame.
- One frame per asset, one variant per sibling file. Pictures go in with `Img`; generated images come from the room's
  `image.generate` (saved in the room's `artifacts/`; copy the file into the canvas repo before you use it).
- Export: `npx marver shot <scene/frame> --scale 2` prints the PNG path (in `design/.local/shots/`). Hand the human
  the path or the link; nothing is posted anywhere without their word.

### Illustrations and icons

- **Icons** come from the app's own icon set, or Phosphor when it has none (`design/instructions/craft.md`, "Real
  assets"). Never emoji, never hand-drawn copies of icons that exist.
- **Illustrations** are SVG. The room's `illustrate` action asks Quiver AI's Arrow model for one
  (`conn-live do illustrate '{"prompt":"..."}'`, off unless the room's `illustrate.enabled` is true and a
  `QUIVERAI_API_KEY` is set; Quiver trains on inputs by default, so the owner turns that off in their Quiver account
  first). It runs in the background (about 10 to 30 s) and saves `artifacts/<slug>.svg`. Copy the
  SVG into the canvas repo and place it with `Img` or inline. Marver has no Quiver integration of its own
  (integration notes: TODO).
- Keep one style per project: the same stroke, palette and level of detail on every illustration.

### Slide decks with divider frames

- One scene is one deck. Each slide is `export const meta = { title, slide: true }`; the stage is 1280 by 720 (or the
  `viewport` it names). Numbered files are the slide numbers the room shows and that "go to slide 6" jumps to.
- Follow `design/instructions/slides.md` and `design/slides.md` (the project's deck look). One idea per slide, the
  answer first, a picture rather than bullets.
- **Dividers** are slides of their own, a whole-slide tone and one line: the "bookend" layout in
  `design/instructions/reference/deck-layouts.md` (cover, section turn, closing). Put one before each chapter:
  `01-cover`, `02-problem`, `05-divider-how`, `06-flow`, ... A hard cut with no shared morph names reads as a new
  chapter; a shared `view-transition-name` reads as continuity.
- Talk tracks go in `<slide>.note.md`, never on the slide. Notes ship with a published canvas: keep private things out.
- A PDF of the deck: `npx marver pdf <board>` (`--notes` for a handout).

### A full presentation: the deck and the live prototype together

A presentation is a walkthrough whose steps move between slides and the real product. Slides set up each chapter; the
prototype shows it working; a divider slide turns to the next chapter.

```json
{"title": "The new onboarding", "pace": "auto", "gap_s": 2, "slides": 14, "steps": [
  {"drive": [{"do": "play", "frame": "story/01-cover", "device": "laptop"}], "say": "This is the new onboarding. We'll follow one new customer through her first morning."},
  {"drive": [{"do": "play", "frame": "app/01-sign-in", "as": "prototype", "device": "mobile"}], "say": "It's 8:40. Ana opens the app for the first time. One field, and a button that says Continue."},
  {"drive": [{"do": "type", "on": "email", "text": "ana@example.com"}, {"do": "click", "on": "continue"}], "say": "She types her email and taps Continue. No password yet."},
  {"drive": [{"do": "play", "frame": "story/05-divider-setup", "device": "laptop"}], "say": "Part two: the setup."}
]}
```

## Presenting it

- **The floor first.** Present only while you hold the floor; a walkthrough takes it for you. Warm the first slide
  while the host is still talking: `{"do":"prepare","frame":"story/01-cover"}`.
- **Hand the room the whole tour at once.** A live session: `walkthrough.start` with up to 12 steps, then the rest
  with `walkthrough.insert` (`"at": "end"`, 12 at a time) as they are written or as slides land. A read-only job: the
  room block's `steps` ([room-block.md](room-block.md)). Never drive a tour line by line from your own turns.
- **One drive command per spoken line**: the frame and its spotlight together, then the line. The room speaks once the
  canvas says the frame is on screen and settled.
- **The interface stays hidden** while you present: the room hides it on the first page and gives it back at the end.
- **Meaning first** (17 Dec, Test 7; [teaching.md](teaching.md), "The voice"). Say plainly what each slide is
  about; talk the point and let the slide illustrate it; read the visual only where it carries the point, and then name
  what a line or a colour means. Never over-describe.
  - Good: "Look at the two lines. The dotted grey one is today: it dips at every step. The blue line is what we want to
    build." ("You've done a much better job.")
  - Bad: "On the left, three moves from the best schools. On the right, a kids' showcase. Top: ... Then ... And at the
    bottom ..." ("I didn't understand slide nine.")
- **One unhurried beat per slide.** When the human is engaged, `pace: "wait"` with a question beat per slide; never
  move on seconds after a question.
- **The human steers**: next, back, go to slide five, pause, continue, stop. The room does these itself, in about a
  second; never repeat them. A question pauses the tour and comes to you as a task: answer it inside the tour with
  `walkthrough.insert` at `"now"` (teaching.md, "A question mid-deck").
- **Back means back.** A back or a restart is `walkthrough.control` (back, goto), never an insert, never steps he did
  not ask for; withdraw what he rejects at once (`walkthrough.undo_insert`, `walkthrough.remove`).
- **Paused, never silent.** Acknowledge his comment in one line, then say you wait ("say continue when you're ready").
  After about 5 s of quiet the room says "Shall I continue?" for you, once per pause.
- **After**: his comments with `npx marver comments list --board <board>`.
- **Panel seams (B273).** On floor panel (B286), mark where the panel may speak: `"panel": true` on the step it speaks
  after (a chapter's last slide, the closing "questions?" slide), one every five to eight minutes, never mid-chapter.
  The room sends the panel a pre-read a couple of minutes before each seam and runs the blind vote before the seam
  arrives. At the seam the room says "Over to the panel." in your voice if a point won, the winners speak and show
  what they made, and the tour plays on by itself; with no winner it simply plays on. Never invite the panel yourself; a question he asks still pauses you as usual. On floor presentation,
  or while recording (both shown in the top bar), the seams are skipped: you present alone and nobody else speaks
  until the end, unless he asks.

## A presentation worth recording

On 15 Dec a named agent presented a product (a parent app for a school) on a Marver canvas, and the cut was
recorded and shared with colleagues. It is the proven recipe for a product tour. Generalized:

1. **Shape: a story, not a feature list.** One person, one day, real times and names: "It's 2:47. Sarah's phone
   lights up." Slides are the chapters; the product shows each one working.
2. **Size:** about 10 minutes, about 55 steps, about 1,000 words. `pace: "auto"`, `gap_s: 2` (a breath after each
   line).
3. **Devices:** slides at `device: "laptop"`; every phone screen at `device: "mobile"`, never stretched to the window.
4. **Long screens part by part:** list `elements` first, then one part per line, `scroll` to that part's name
   (small `by` nudges of 0.25 to 0.4 screens only when a part has no name), and check it is fully on screen (`seen`)
   before the line about it. A page is done when every part he would care about was seen.
5. **A few live moments:** two or three real clicks on the prototype (a notification, a button, a choice), each
   announced, done, then described.
6. **Screen words quoted, not paraphrased.** Read the button's label as it is written.
7. **The interface hidden** once at the start (`ui all:false`), given back only at the end.
8. **Save the cut** as the tour itself, beside the deck: `design/scenes/<deck>/_walkthrough.json` with `title`,
   `pace`, `gap_s` and the `steps` as played. To play it again end to end, start it with its first 12 steps and
   insert the rest at `"end"`. No restarts, no improvising on the second take.
9. **Corrections while presenting** go to a background helper; the fix lands at the next seam. Re-plan once, from the
   slide he names; never stop and restart twice, and never add steps he did not ask for (B269).
10. **Meaning first, one beat per slide** (17 Dec): what each slide is about in plain words, the visual read only where
   it carries the point, nothing over-described. [teaching.md](teaching.md), "The voice", has the examples.

## Before you say it is ready

- `npx marver check --changed` exits 0.
- Every frame is pinned to its board, numbered in order, with `meta.title` and `meta.description`.
- Every part you will point at has a `data-part` name.
- You looked at a screenshot of each frame on the device it will be shown on.
- The first slide is prepared, and the walkthrough's `slides` count is the deck's full length.
