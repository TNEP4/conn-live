# The room block: speak and show without write access

A read-only job (a named agent's turn, on any engine) cannot run `room.say`, `artifact.set_url` or `floor.release`.
The room does it for the job, from one fenced block at the end of its final answer.

## Shape

````
Short readable answer: what the chat shows.

```room
{"say": "...", "show": "...", "steps": [...], "pace": "wait", "release": true, "highlight": [{"quote": "..."}], "chat": ["...", "..."]}
```
````

- Exactly ONE block, info string `room`, body ONE JSON object. A second block, invalid JSON, an unknown field or a
  value over a cap drops the whole block; the drop is logged on the room's feed, never shown to the human.
- The block is stripped from the chat, the record and the voice. The text before it is your visible answer: keep it a
  short readable line. A block alone is fine. An answer that is spoken (`say`) posts nothing to the chat (B204): no copy
  of the spoken words, no note that you spoke; only text before the block with more in it than what you say is posted.

| Field | Type and caps | What the room does |
|---|---|---|
| `say` | string, 1 to 900 characters (about 20 s of it is said, B119: the gist) | Speaks it in your own voice, through `room.say`'s rules: you must be addressed (named or tasked in the last minute) or hold the floor. No voice of your own: it goes to the chat, marked |
| `show` | an artifact name, or `{"url", "tab"?, "title"?}` | A name: opens that artifact. A URL: points the open `.url` tab `tab` (or the open tab on that site) at the address. Only sites already open in the room; anything else becomes a link in the chat |
| `steps` | 1 to 12 objects `{"show"?, "say"?, "drive"?, "panel"?}` (`"panel": true`: the panel speaks after that step, B273) | A walkthrough the room plays itself: every line rendered up front; each step shows (a `drive`, the Marver canvas command of [marver.md](marver.md), speaks as soon as the canvas says it is on screen; a `show` waits about 1.5 s for it to paint), speaks, and waits for the clip. The human steers it by voice (next, back, repeat, go to slide N, pause, continue, stop) or with the stage buttons, with no model round trip. A question pauses it and comes to you as a task; cutting in pauses it on that step. Steps on a numbered deck frame (`#/f/<deck>/06-...`) carry the deck's slide number; starting again on the same deck continues the same walkthrough. On a page (`.html`, B338), each step shows the exact part its line is about, zoomed (`"plan.html#costs zoom"`): [SKILL.md](SKILL.md), "Walking through a page" |
| `pace` | `"auto"` (default) or `"wait"` | Leave it out for a readout or a deck: it plays through. `"wait"` (after each step the room waits for the human) only when the human asked to step through it |
| `release` | boolean | `true`: the floor goes back once your last line has played |
| `chat` | a string, or a list of 1 to 10 strings, each at most 2,000 characters | B205: each line posts as its own chat message, as you, in order (`room.chat`; the voices get it as context and never answer it). Asked for several separate chat lines, send the list: one merged message is one bubble. Text before the block that only repeats the lines is not posted again |
| `highlight` | 1 to 6 objects `{"quote", "note"?, "doc"?}`; quote and note at most 300 characters | Pins each passage on a doc as yours, through `comment.add`: a highlight, or a comment when it has a `note`. The doc is `doc`, else the first artifact the block shows, else the doc on the stage. Copy the quote verbatim from the doc; one that does not anchor is skipped and logged. Pinned before anything is said, so the human sees them land |
| `page` | an address (`"band.ai"`), or `{"url", "title"?}` | B260: opens a website as a new tab through `page.open` (a chat link's path), before anything is said. Only when the human affirmatively asked to open, show or browse something (or handed you the floor); otherwise it is a link in the chat, and the rest of your block is not played. Never an address the room could not verify as public, redirects included, unless the room already shows that site. A site that refuses being framed opens as its tab with Open in browser, and its link goes in the chat |
| `artifact` | `{"name", "content", "base_version"?, "open"?, "title"?, "reason"?}`, as `artifact.write` | Writes an artifact as you, the whiteboard included (skill/agent/whiteboard.md), before anything is said. `base_version` (the version you read) is required to replace one that exists; a stale one is refused and the rest of the block is not played. Never a `.url` file. `open` shows it under the usual rule |
| `ledger` | `{"name", "rows", "columns"?, "key"?, "title"?}`; 1 to 100 rows (objects of column: value), at most 12 columns | B254: appends your rows to the room's shared ledger (a sorted markdown table, `ledger.append`): rows merge on the key column (the first unless `key`), each keeps who proposed it, the table sorts by its Score column. Asked to add to a ledger, use this, never a file of your own |
| `panel` | `{"point", "say", "show"?}`; point at most 160 characters, say as `say` | B273: your answer to a panel pre-read: the ONE point you prepared for the coming pause in a presenter's walkthrough. `point`: the point in a few words (what the panel votes on, blind); `say`: what you will say at the pause, two sentences; `show`: an artifact or `{"url", ...}` to put up first. A `section` or an `artifact` in the same block is what you show if you win: kept sealed with the point, drawn or written only then. Nothing is said or shown now; at the pause the panel votes and only the one or two best points are said, in order. `{"point": "none"}`: nothing worth the floor |
| `vote` | `{"id"?, "scores": {"<item>": n}}` | B254: your ballot in an open vote round (`vote.cast`). Score every item of the ballot. In a blind round nothing is shown until every voter has cast: the text before the block is your one line of reasoning, shown with the tally. No say, no chat beside it |

All spoken lines together: at most 2,400 characters. `say` lines follow the spoken-first rules: no markdown, no URLs.

## When it runs

- **Shows apply only when the human asked to see something** (they said show, open, tour, walk through, demo, or the
  host handed you the floor). Otherwise a show is a suggestion the human can apply, and a URL is a link.
- **The floor.** One line takes the usual path (spoken now if the floor is free, else queued behind the holder).
  Several steps, or `release`, take the floor for the whole walkthrough first; if it stays busy about 30 seconds,
  the lines go to the chat, marked "not said aloud". While another agent's walkthrough holds it, your request waits
  for that tour's next seam, pause or end instead (B273), and on floor presentation or while recording until the presentation ends. A walkthrough gives the floor back when it ends or is stopped.
- **Your answer to a question asked during your own walkthrough** (`say`, or `steps` with a new slide) is played
  inside the tour, right after the step it paused on; the tour then stays on that page until the human says next or
  continue. One answer, one clip.
- **A floor hand-off** (the host handed you the floor; your request says so): your answer is always spoken. Your
  `say` or `steps` if you give them, else the opening sentences of your answer. Then the floor goes back.
- **Never** for a private request (ignored), and never for a remote agent (its verbs stop at its result).

## Examples

A spoken answer when you hold the floor:

````
The pilot went live in November, two weeks late. Sources: pilot-notes.md

```room
{"say": "The pilot went live in November, two weeks late, because the vendor slipped.", "release": true}
```
````

A tour of a local app already open as the tab `alpha-canvas.url`:

````
A two-stop tour of the board list and one client canvas.

```room
{"steps": [
  {"show": {"url": "http://localhost:4805/#/boards", "tab": "alpha-canvas.url"}, "say": "This is the board list. Each card is one client."},
  {"show": {"url": "http://localhost:4805/#/b/acme", "tab": "alpha-canvas.url"}, "say": "Open one and you get its canvas, with the open questions in orange."}
], "release": true}
```
````

Bring up a doc the human asked to see: `{"show": "decision-memo.md", "say": "It's on screen: the risks are in section two."}`
