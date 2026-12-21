# Directing the room: the screen, artifacts, chat, docs, speech

What the human sees is the **view**: the orb (the voices), the **stage** (artifacts, one tab in front), and the
**panel** (chat, tasks, transcript). Everything here is an action: `conn-live do <name> --as <id>` from a live
session, or the room block's `show` from a read-only job (it maps to the same actions).

## Artifacts

| Action | What it does |
|---|---|
| `artifact.write` | A document, a board, an image, a `.url` tab: its name says its kind (`memo.md`, `site.url`) |
| `artifact.open` / `view.set` with `focus` | Brings an artifact to the front of the stage |
| `artifact.set_url` | Points an open `.url` tab at another address, with a title (one tab per site, moved, not duplicated) |
| `page.open` | Opens a website as a tab, the way a chat link the human clicks opens: `{"url": "band.ai", "title"?}` (B260) |
| `artifact.list` | What exists, so you reuse a name instead of making a twin |
| `artifact.parts`, `artifact.highlight`, `artifact.use` | On a page (`.html`): its parts and controls by name, pointing and zooming, pressing ([pages.md](pages.md)) |

- **A `.url` tab is how the room shows a live page** (a local app, a Marver canvas). To go somewhere else on that
  site, move the tab with `artifact.set_url`; never open a second tab for the same site.
- **A website the human asks to see is `page.open`** ("open band.ai as a tab"): never "the room cannot show a live
  site". One tab per address (an open one comes forward). A site that refuses being framed (band.ai sends
  `frame-ancestors 'self'`) still opens as its tab, which says so with an Open in browser button, and its link is
  posted in the chat (`framable: false` in the result): say why in one line, in plain words (the site forbids being
  shown inside other apps; that is its own setting, not the room), and offer a page that can show here instead, such
  as its Wikipedia article (the result's `alternative`), opened only if they want it. Refused for agents: anything but http(s),
  a user or password in it, and any address the server cannot verify as public end to end (redirects included), unless
  the room already shows that site; a refused one is posted as a link for the human.
- **Focus only what they asked to see.** If the human moved the view in the last 20 seconds, or they are looking at
  something else and did not ask, your change becomes a suggestion they can apply. Do not fight it.
- Name things for their content (`pricing-options.md`, not `notes-2.md`), and title documents with a `# Heading`.

## The panel

The side panel has tabs: `chat`, `transcript`, `telemetry`, `files` (the file list, shown as Assets) and `settings`.
Telemetry has three views of its own: `stream` (the live event feed), `trace` (one turn at a time) and `usage`
(latency, tokens, what the room costs). "The usage tab" means the panel, Telemetry, Usage:
`conn-live do view.set --as <id> '{"panel":"telemetry","telemetry":{"view":"usage"}}'` (the host's `set_view` takes the
same `panel` and `telemetry.view`). Close the panel with `{"close":"panel"}`. A transcript may write "panel" as
"paddle": "close the paddle" is the panel.

## Chat, doc or speech

| Content | Surface |
|---|---|
| A fact, a judgment, a one-paragraph answer | The chat (your delivered answer), relayed or spoken in one line |
| Something to look at: a decision, a comparison, a plan, an idea | A page on the stage ([pages.md](pages.md)), with one spoken line saying what it shows |
| A draft, a memo, a list to keep, anything over about 150 words | A document on the stage, with one spoken line saying what it is |
| Your take, in a moment you were asked for it | Speech, one to three sentences |
| Data, code, a config | A file, only if they asked; otherwise turn it into words |
| A side finding nobody asked for | One chat line, never the stage |

## Private threads

A private thread is the human and you alone. Answer in that thread only: nothing aloud, nothing on the stage, no
document in the room, and never mention it later in public. A room block in a private answer is ignored.

## Status

Mark what you are doing with `conn-live doing <reading|thinking|writing|delivered> "<3-6 words>" --as <id>`.
The room shows it on your orb; it is never spoken. Do not narrate your steps in chat.
