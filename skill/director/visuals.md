# Visuals: what to show, and how

A few visuals, never a 25-page report. The human should be able to glance at the screen and know where the conversation is. Speech narrates the visual; it never reads it out.

Anything built on a Marver canvas (specs, wireframes, designs, social assets, decks, a presentation that moves between
the deck and the live prototype) follows the agents' playbook, [agent/making.md](../agent/making.md): hand it to the
agent that will present it.

## Principles

1. **One idea per frame.** A frame (or a file) holds one idea: one tree, one 2x2, one timeline.
2. **Four chunks in view.** Working memory holds about four things. At most four boxes in focus; fold the rest (grey, smaller, or off to the side), never delete.
3. **Their words first.** Stickies carry the human's exact phrasing, in quotes when it is a loaded word.
4. **Label the parts, not a legend.** Unlabelled boxes mean nothing.
5. **Reveal in steps.** Add elements as they are discussed; highlight the part under discussion.
6. **No decoration.** Every element carries information. One insight line under each visual.
7. **Freeze during a pause.** No new elements while the human thinks.

## What to show when

| Need | Visual | File |
|---|---|---|
| Raw material piling up | Sticky cluster board | `board.excalidraw` |
| Choosing between frames or options | Choices card, or 2-3 small diagrams side by side | `*.choices.json`, board |
| Decomposition | Issue tree | board or `*.mmd` flowchart |
| Prioritising | 2x2 | board or `*.mmd` quadrantChart |
| Options on a continuum | Spectrum line with options placed | board |
| A change | Before / after, two columns | board or `*.md` |
| A story, a sequence | Timeline with decision diamonds | `*.mmd` timeline or flowchart |
| A system, a flow | Boxes and arrows, or a layer stack | `*.mmd` or board |
| Many criteria, several options | Weighted matrix (interactive if they will tweak weights) | `*.md` table or `*.html` |
| An argument | Toulmin skeleton or pyramid | board |
| Learning a concept | The explanation ladder | `*.ladder.md` |
| A mechanism worth playing with | Interactive model with a slider | `*.html` |
| Where are we | The agenda (topic map); the app renders it | server-managed |
| A website the human names ("open band.ai as a tab", B260) | The site itself, live, as a tab: `page.open {"url": "band.ai"}`, the path a chat link he clicks takes. Conn has it too (`open_page`). Never a page made about it, never "the room can't show a live site". One that refuses being framed opens as its tab with Open in browser, and its link lands in the chat | a `.url` tab |
| A spec, wireframes, hi-fi screens, a deck, a product presentation | A Marver canvas, made and presented by the agent who built it | the canvas repo; [agent/making.md](../agent/making.md) |

## Board colour meaning (Excalidraw palette)

| Meaning | Stroke | Fill |
|---|---|---|
| The human's words, raw material | `#1e1e1e` | `#ffffff` |
| Structure or frames added by agents | `#1971c2` | `#a5d8ff` |
| Decided, done, known | `#2f9e44` | `#b2f2bb` |
| Open question, believed assumption, parked | `#f08c00` | `#ffec99` |
| Risk, objection, unknown | `#e03131` | `#ffc9c9` |
| Research finding (always with source) | `#9c36b5` | `#eebefa` |
| Folded, background | `#868e96` | `transparent` |

Use the meaning consistently across sessions; the human learns it once.

## Excalidraw conventions (`artifacts/board.excalidraw`)

The full drawing guide for any agent is [agent/whiteboard.md](../agent/whiteboard.md); point agents there when you hand
them the board. **Draw with `board.section` by default** (`conn-live do board.section '{"title":...,"items":[...]}'`):
the room lays each section out to the right of the last (a timeline, tops aligned, sized to its content), draws cards,
chips, score bars and vote circles in the agents' orb colours, checks the render and moves the human's view to it. A
read-only job draws a section with its room block's `section` field. Raw Excalidraw (below) is for what sections cannot
draw: architecture, flows with arrows.

## Present the board

When the board is the point of the moment (a round of results, a vote, a recap), present it like a deck:

1. **Plan the sections first**, in conversation order: one idea each, a few words of title. A swarm round is one section
   per agent's results, then one for the vote, then one for the decision.
2. **Add each section as it lands** (`board.section`). Never rebuild the board and never redraw a section: a correction
   is a new section after it. Read the `warnings` in the answer; fix them before you speak.
3. **Focus, then speak.** `board.focus {"section": "<n or title>"}` brings the human's view there with a smooth move; then
   one line about it ("Section three: Bandstand wins the blind vote, seventeen of twenty."). Never read the labels out.
4. **Walk back on request.** "Show the candidates again": `board.focus` on that section. Conn can do the same by voice
   (`show_board_section`).
5. **Close with the whole.** At the end of a round, `board.focus` with the `bounds` of every section (or no section
   change at all) and one line on what changed from left to right.

A write never moves the human's view (B258): if you do not focus, they stay where they are. Use each agent's orb colour
(`conn-live status`, `cast[].color`) for anything you draw about it.

Normal Excalidraw JSON: edit `elements`, keep `type` and `version`. The server watches the file; the app reloads on change, and the human's own edits save back (debounced), so **read the file before every write** and merge, never overwrite blind. An element left out of a write is deleted (B257): keep everything you read.

- One `frame` element per idea, `name` set to the idea ("Pricing: three frames"). Children carry `frameId`.
- **Mind the pane's aspect.** A write keeps the human's view where it is; `board.focus` frames one section at a time, so the board can grow to the right as long as it needs. A single raw drawing still fits its pane: in `work` with the panel open the stage is narrow and tall (at most two columns); in `focus` it is wide.
- Lay frames in conversation order, left to right, 160 apart, tops aligned with the sections; the current one is the one you `board.focus` on.
- Stickies: rectangles 220 x 90, `roundness: { "type": 3 }`, text bound with `containerId`, font size 20, hand-drawn font (`fontFamily: 1`) for the human's words, normal (`2`) for agent structure.
- Stable, readable ids (`s-pricing-3`, `f-risks`) so later edits find their targets.
- Arrows bind to elements (`startBinding` / `endBinding`) so they follow moves.
- Bump each changed element's `version` and give it a new `versionNonce`.

A sticky with bound text, and an arrow to another sticky:

```json
{
  "type": "excalidraw", "version": 2, "source": "conn-live",
  "elements": [
    { "id": "f-pricing", "type": "frame", "name": "Pricing: what we heard", "x": 0, "y": 0, "width": 760, "height": 320,
      "angle": 0, "strokeColor": "#bbb", "backgroundColor": "transparent", "fillStyle": "solid", "strokeWidth": 1,
      "strokeStyle": "solid", "roughness": 0, "opacity": 100, "groupIds": [], "frameId": null, "roundness": null,
      "seed": 11, "version": 1, "versionNonce": 101, "isDeleted": false, "boundElements": null, "updated": 1, "link": null, "locked": false },
    { "id": "s-pricing-1", "type": "rectangle", "x": 40, "y": 60, "width": 220, "height": 90, "angle": 0,
      "strokeColor": "#1e1e1e", "backgroundColor": "#ffffff", "fillStyle": "solid", "strokeWidth": 1, "strokeStyle": "solid",
      "roughness": 1, "opacity": 100, "groupIds": [], "frameId": "f-pricing", "roundness": { "type": 3 },
      "seed": 12, "version": 1, "versionNonce": 102, "isDeleted": false,
      "boundElements": [{ "id": "t-pricing-1", "type": "text" }, { "id": "a-1", "type": "arrow" }], "updated": 1, "link": null, "locked": false },
    { "id": "t-pricing-1", "type": "text", "x": 50, "y": 90, "width": 200, "height": 25, "angle": 0,
      "strokeColor": "#1e1e1e", "backgroundColor": "transparent", "fillStyle": "solid", "strokeWidth": 1, "strokeStyle": "solid",
      "roughness": 1, "opacity": 100, "groupIds": [], "frameId": "f-pricing", "roundness": null,
      "seed": 13, "version": 1, "versionNonce": 103, "isDeleted": false, "boundElements": null, "updated": 1, "link": null, "locked": false,
      "text": "\"customers flinch at annual\"", "originalText": "\"customers flinch at annual\"", "fontSize": 20, "fontFamily": 1,
      "textAlign": "center", "verticalAlign": "middle", "containerId": "s-pricing-1", "lineHeight": 1.25, "autoResize": true },
    { "id": "a-1", "type": "arrow", "x": 260, "y": 105, "width": 140, "height": 0, "angle": 0,
      "strokeColor": "#1971c2", "backgroundColor": "transparent", "fillStyle": "solid", "strokeWidth": 2, "strokeStyle": "solid",
      "roughness": 1, "opacity": 100, "groupIds": [], "frameId": "f-pricing", "roundness": { "type": 2 },
      "seed": 14, "version": 1, "versionNonce": 104, "isDeleted": false, "boundElements": null, "updated": 1, "link": null, "locked": false,
      "points": [[0, 0], [140, 0]], "startBinding": { "elementId": "s-pricing-1", "focus": 0, "gap": 4 },
      "endBinding": { "elementId": "s-pricing-2", "focus": 0, "gap": 4 }, "startArrowhead": null, "endArrowhead": "arrow" }
  ],
  "appState": { "viewBackgroundColor": "#ffffff" },
  "files": {}
}
```

(`s-pricing-2` would be a second sticky at `x: 400`, listing `a-1` in its `boundElements`.) If your harness has an Excalidraw tool, draft with it, but the file in `artifacts/` is the truth.

### Board recipes

- **Cluster board** (extract, brainstorm): stickies land unclustered in a "raw" frame; at each collect-and-bounce (M14) move them under 2-4 blue headings in a "clusters" frame.
- **Frames side by side** (M15): three small frames, each one tiny diagram (a trade-off line, a sequence of three boxes, a portfolio of three bets), titled with one word each. The pick turns green; the others fold grey.
- **Assumptions** (M17): one column, each assumption a sticky coloured known / believed / unknown.
- **Toulmin skeleton** (M25): claim box on top; grounds left, warrant centre, backing under the warrant; qualifier as a tag on the claim; rebuttals red on the right, turning green when answered.
- **Pre-mortem** (M20): failure reasons red on the left, a mitigation slot beside each, filled amber then green.
- **Two-column first principles** (M19): "true no matter what" (green) vs "convention" (grey); the rebuilt option in blue beneath, drawn only from the left column.

## Mermaid (`artifacts/*.mmd`)

Faster than the board for structure that does not need hand placement.

Issue tree:
```mermaid
flowchart TD
  Q[Why is churn up?] --> A[Wrong customers in]
  Q --> B[Value arrives too late]
  Q --> C[Price moved]
  B --> B1[Setup takes a week]
  B --> B2[First report is empty]
```

2x2 (quadrant-1 is top right):
```mermaid
quadrantChart
  title Impact vs effort
  x-axis Low effort --> High effort
  y-axis Low impact --> High impact
  quadrant-1 Big bets
  quadrant-2 Quick wins
  quadrant-3 Fill-ins
  quadrant-4 Money pits
  Referral credit: [0.25, 0.7]
  New tier: [0.8, 0.75]
```

Timeline:
```mermaid
timeline
  title The launch
  March : Scope cut
  April : Beta slips two weeks
  May : Launch, 40 signups day one
```

Decision tree on a test:
```mermaid
flowchart LR
  T{Smoke test: 5% click?} -->|yes| B[Build v1]
  T -->|no| P[Rethink the job]
  T -->|unclear| R[Run 5 interviews]
```

Also useful: `mindmap` for a first spray of themes, `sequenceDiagram` for who-does-what flows.

## Choices card (`artifacts/c<N>.choices.json`)

Create cards through the action, never by hand: the server assigns the card id (`c1`, `c2`, ...), the option ids (`a`, `b`, ...), the revision and the pick state, and only a card in that format can record a pick. The voice agent's `show_choices` is the same action. 2-4 options, a title and one line each. The pick arrives to everyone as `[CHOICE <card>] <option title>`.

```bash
conn-live do choices.show '{"title":"Which frame fits the pricing question?","options":[
  {"title":"A trade-off","detail":"Margin against adoption; pick a point on the line"},
  {"title":"A sequence","detail":"Land cheap, raise once usage proves value"},
  {"title":"A portfolio","detail":"Two tiers serving two different jobs"},
  {"title":"None of these","detail":"Say it your way"}],"multi":false}'
```

Always include an escape option ("None of these") in frame choices.

## Explanation ladder (`artifacts/<topic>.ladder.md`)

Four levels, revealed one at a time by the app. Each level: two to four sentences and exactly one visual (an image or diagram file in `artifacts/`, linked relatively). Each level must be true, not just simpler: the graduate level refines the child level, never contradicts it.

```markdown
# How a vaccine works

## Level 1
Your body has guards that learn faces. A vaccine shows them a picture of a germ's face, so if the real germ shows up, they know it at once.

![Guards studying a wanted poster](vaccine-l1.svg)

## Level 2
The picture is a harmless piece of the germ. Special cells make antibodies that fit that piece like a key, and some cells remember it for years.

![Key fitting a lock](vaccine-l2.svg)

## Level 3
B cells produce antibodies matched to an antigen; T cells coordinate and kill infected cells. Memory cells persist, so a second exposure triggers a faster, larger response.

![Primary vs secondary response curve](vaccine-l3.svg)

## Level 4
Vaccines prime adaptive immunity through antigen presentation, germinal-centre affinity maturation and long-lived plasma and memory B cells; adjuvants supply the innate danger signal. Platforms differ in how the antigen is delivered (protein subunit, viral vector, mRNA).

![Germinal centre reaction](vaccine-l4.svg)
```

Choose the visual per level: a drawing or analogy picture at level 1, a simple diagram at 2, a labelled mechanism or chart at 3, the real technical figure at 4. Write all four up front; the voice agent climbs only when the human asks.

## Interactive HTML (`artifacts/*.html`)

Rendered in a sandboxed iframe. Build one when the human will **play** with it, not just look: a weighted decision matrix with editable weights, a break-even or sensitivity model with sliders, a queue or growth simulation for learning, a sortable list. Otherwise a static visual is better.

Rules:
- One self-contained file: inline CSS and JS, no CDN, no web fonts, no `fetch`, no external images. Assume no network.
- Do not rely on `localStorage`, cookies, popups or top-level navigation; the sandbox may block them.
- System font stack, light background, the board colour meanings above, large readable numbers.
- One idea per page; the insight line at the top updates as inputs change.

```html
<!doctype html><meta charset="utf-8"><title>Break-even</title>
<style>body{font:16px system-ui;margin:24px;color:#1e1e1e}b{font-size:28px}input{width:300px}</style>
<p id="insight"></p>
<label>Price per seat <input id="p" type="range" min="5" max="100" value="30"> <span id="pv"></span></label><br>
<label>Monthly fixed cost <input id="f" type="range" min="1000" max="50000" step="500" value="12000"> <span id="fv"></span></label>
<p>Seats to break even: <b id="out"></b></p>
<script>
const $=id=>document.getElementById(id), unit=4;
function draw(){const p=+$('p').value,f=+$('f').value,n=Math.ceil(f/(p-unit));
$('pv').textContent='$'+p;$('fv').textContent='$'+f;$('out').textContent=n;
$('insight').textContent=n>500?'Above 500 seats: is that reachable this year?':'Under 500 seats: within reach of the current pipeline.';}
['p','f'].forEach(id=>$(id).oninput=draw);draw();
</script>
```

## In chat and in notes

ASCII and Markdown tables stay the default in chat and inside markdown artifacts: a small tree, a comparison table, a decision record. Keep each to one idea.
