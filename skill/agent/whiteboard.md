# Drawing on the whiteboard

The room's whiteboard is an Excalidraw file, `artifacts/board.excalidraw` (any `*.excalidraw` artifact is a board).
The human sees it on the stage and edits it with Excalidraw's own tools; every save is a new version. Colour meanings
and the thinking-move recipes (clusters, 2x2, Toulmin, pre-mortem) are in the director's `skill/director/visuals.md`.

**The default is the sections API, `board.section`.** You say what goes in a section; the room lays it out, colours it
and moves the human's view to it. Write raw Excalidraw only for what sections cannot draw (an architecture diagram, a
flow with arrows), and then follow "Raw Excalidraw" below.

## The four rules

1. **The board is a timeline.** Each new piece of thinking is a new section to the right of the last one. Earlier
   sections stay as they were: they are the record of how the room got here.
2. **Never rebuild.** Never rewrite the whole board to tidy it, never redraw a section you already drew. A section that
   is wrong gets a new section after it ("Candidates, corrected"); one in the wrong place gets `after`.
3. **Focus as you present.** Talking about a section? Bring the view to it with `board.focus` first, then speak. One
   section at a time. The view never jumps on its own: a write keeps the human where they are.
4. **Verify.** Every write answers with `warnings` (sections that overlap, text that runs out of its box). Not empty:
   fix it with a new write before you say it is on the board.

## board.section

| You are | Call |
|---|---|
| A live session or the director | `conn-live do board.section '{"title":"Blind vote","items":[...]}' --as <id>` |
| A read-only job | the room block's `"section"` field (below) |

```
{ "title": "Blind vote",                       a few words; the header gets the next number and the time
  "body": "Bandstand wins with 17 of 20.",      optional: a short paragraph under the header
  "items": [                                    optional: cards (a body or items is required)
    { "title": "Bandstand",                     the name or idea
      "note": "leading an ensemble of voices",  one line under it
      "chips": ["getbandstand.com:free", { "label": "band.ai", "state": "risk" }],
      "score": 17, "max": 20,                   a score bar (max defaults to 5)
      "votes": ["codex", "neon", "director"],   one circle per voter, in its orb colour, with its initial
      "tone": "decided" } ],                    the card's colour by meaning (below); default blue
  "kind": "cards",                              cards (a grid, the default), list (one wide card per row), text (body only)
  "columns": 3,                                 cards per row (default from the count)
  "after": "2",                                 put it right after section 2 (number, id or title); later ones move right
  "focus": true }                               bring the view to it (default); false only draws
```

- **Chips:** green for `ok` or `free`, red for `taken` or `risk`, grey for `unknown`. A plain string is grey;
  `"label:free"` sets the state.
- **Tones:** `structure` (blue), `decided` (green), `open` (amber), `risk` (red), `research` (purple), `human`
  (black on white), `folded` (grey).
- **Votes** take participant ids or names. The circle is the voter's real orb colour, the one the app paints (a Gemini
  agent added with green votes in green). The colours are in `conn-live status` (`cast[].color`) and in the
  session's `state.json` (`cast`); use them for anything else you draw about an agent.
- The answer: `section` (`id`, `number`, `bounds`), `sections` (every section on the board), `warnings`.
- Several agents can add sections at once: each lands to the right of the others, never on top.

**From a read-only job: the room block's `section` field.** End your answer with:

````
```room
{"section": {"title": "Codex shortlist", "items": [{"title": "Rolling", "note": "we're rolling: all live",
  "chips": ["rolling.dev:free"]}]},
 "say": "Section five is up: my three names, Rolling first."}
```
````

The section is drawn as you, before any line is said; if it fails, nothing of your block is played and the task says why.

## board.focus

`conn-live do board.focus '{"section":"vote"}'` scrolls and zooms the human's view of the board to a section (its
number, id or a word of its title), with a smooth move; the board comes on stage first if it is not. Also
`{"ids":["blind-vote-c0"]}` (elements, a card's group, a section id) or `{"bounds":{"x":0,"y":0,"width":800,"height":600}}`,
and `padding` (default 48). Conn has it as a voice tool, `show_board_section`, for "show the vote section".

## board.clear

`conn-live do board.clear '{}'` empties the board when the human asks to clear, empty or wipe it: one versioned write,
the board stays on screen. Its answer names the version to bring back (`artifact.restore` with that `version` is the
undo). Never a view change for it. Conn has it as a voice tool, `clear_board`.

## Raw Excalidraw (when sections cannot draw it)

Every write is the whole file, conflict-safe: read the board and its version, change it, write it back with that
version as `base_version`. A 409 means someone (often the human) saved in between: read again, merge, write again.

| You are | Read | Write |
|---|---|---|
| A live session | `conn-live do artifact.read '{"name":"board.excalidraw"}' --as <id>` (gives `content` and `version`) | `conn-live do artifact.write '{"name":"board.excalidraw","content":"<the file>","base_version":<version>,"reason":"..."}' --as <id>` |
| The director | the same, or the file itself | the same; writing the file directly works too, but read it first and merge |
| A read-only job | the file, `artifacts/board.excalidraw` in the session folder (its version: `artifacts.board.excalidraw.version` in the session's `state.json`) | the room block's `artifact` field: `{"artifact": {"name": "board.excalidraw", "base_version": 12, "reason": "...", "content": "<the file>"}}` |

What the room does with a write (B257): an element you leave out of the file is deleted, an element you change wins over
every open editor's copy, and an element you leave as it was stays as the human may be editing it. So:

- **Keep every element you read,** the human's and the sections, exactly as they are. Leaving one out deletes it.
- **Place new things to the right** of everything there, 160 or more away, tops aligned with the sections (read their
  `bounds`: a section's box carries `customData.fl.part = "section"`). Never on top of a section.
- One idea per raw drawing; a `frame` element named after the idea ("Request flow") holds it, its elements carry that
  `frameId`, and `board.focus` finds it by that name.
- Read the `warnings` in the answer and fix what they name.

**Patterns.** Architecture: components as rectangles in layers (clients, services, data), a dashed grey rectangle for a
boundary, arrows labelled with a verb, at most about seven boxes. Flows: steps left to right, one verb phrase per box, a
decision as a diamond with labelled exits. Comparisons: two or three equal columns, the same rows in the same order, the
winner green and the others grey (or one `board.section` per option).

**Grid and text.** A box is 240 by 100 (columns every 320, rows every 180); arrows 4 to 8 from the boxes they bind. Text
fits its box: about 0.6 times the font size per letter, plus a margin; a label that does not fit gets a bigger box, not
a smaller font. Sizes for a call: frame title 36, heading 28, box label 20 to 24, a note 18, never under 16.
`fontFamily: 2` for agent structure, `1` (hand-drawn) for the human's own words; `roughness: 0`, stroke width 2.

**Colour by meaning** (the same as the section tones):

| Meaning | Stroke | Fill |
|---|---|---|
| The human's words, raw material | `#1e1e1e` | `#ffffff` |
| Structure added by agents | `#1971c2` | `#a5d8ff` |
| Decided, done, known | `#2f9e44` | `#b2f2bb` |
| Open question, assumption, parked | `#f08c00` | `#ffec99` |
| Risk, objection, unknown | `#e03131` | `#ffc9c9` |
| Research finding (with its source) | `#9c36b5` | `#eebefa` |
| Folded, background, boundaries | `#868e96` | `transparent` |

**An element.** Every element carries `id` (readable: `b-flow-1`), `type`, `x`, `y`, `width`, `height`, `angle: 0`,
`strokeColor`, `backgroundColor`, `fillStyle: "solid"`, `strokeWidth`, `strokeStyle`, `roughness`, `opacity: 100`,
`groupIds: []`, `frameId`, `roundness` (`{"type": 3}` for a rounded box, else null), `seed`, `version`, `versionNonce`,
`isDeleted: false`, `boundElements`, `updated`, `link: null`, `locked: false`. A label is a `text` element (`text`,
`originalText`, `fontSize`, `fontFamily`, `textAlign`, `verticalAlign`, `lineHeight: 1.25`) whose `containerId` names
its box, and the box lists it in `boundElements`. An arrow has `points` relative to its own `x` and `y`, and
`startBinding` / `endBinding` (`{"elementId": "b-flow-1", "focus": 0, "gap": 4}`) that both boxes list. To change one
of your elements, edit it and bump its `version`; the room stamps it above the editors' copies.

## On a call

- Four things in focus at once; fold the rest grey. Never delete what the human drew.
- Say what you drew in one line ("Section four: two picks, Bandstand first."), never read the labels out.
- Do not draw while the human is thinking or drawing. One section per idea, not a stream of small writes.
