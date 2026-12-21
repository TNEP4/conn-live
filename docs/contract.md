# Conn Live - the contract

The one document the server, the app, the CLI and the skill all agree on. Change it first, then the code.

## What it is

A local, voice-first workspace for one human and two agents:

| Role | Default name | What it is |
|---|---|---|
| `human` | "You" | Speaks, types, drops files, corrects the transcript |
| `voice` | "Live" | A realtime voice agent (OpenAI Realtime over WebRTC). Interruptible, calls tools, asks the director for anything it can't see |
| `director` | "Claude" | The Claude Code session that started the room. Watches the feed, steers, researches through background jobs, edits artifacts, can speak in its own TTS voice |

Names, voices, models and playbooks are **config**. Nothing in the core knows about any particular user,
vault or company. A user customises it with a playbook and a session `config.json`.

## Repo layout

```
conn-live/
  bin/conn-live.mjs     CLI (node, zero deps)
  server/                local server (node, zero runtime deps), ES modules
  app/                   the UI: Vite + React 19 + Tailwind v4 + @ui-sdk/react; builds to app/dist
  skill/SKILL.md         the generic Claude Code skill (how a director runs a room)
  playbooks/             generic playbooks: interview.md, brainstorm.md
  docs/contract.md       this file
```

The server serves `app/dist` at `/`. `conn-live dev` runs Vite with a proxy to the server for UI work.

## Session folder

Everything for one room lives in one folder, passed to the server. The folder is the truth; the UI is a view.

```
<session>/
  config.json        see below
  brief.md           optional: what the voice agent knows going in
  agenda.md          optional: numbered list = the agenda ("1. ...")
  transcript.md      appended: speaker-labelled, corrections applied
  chat.md            appended: the text chat
  notes.md           record_note output (playbooks may rename via config.outputs.notes, e.g. answers.md)
  artifacts/         one file per artifact: board.excalidraw, *.md, *.html, *.url (a URL on one line), code files
    .versions/<name>/  v1, v2, ...: the bytes of every version of a text artifact, plus index.jsonl (hidden)
    .comments/<name>.jsonl  highlights and comments on that doc, one per line (hidden)
  attachments/       files the human dropped
  audio/             director TTS clips
  events.jsonl       every event, one JSON per line (the telemetry source)
  feed.log           the same, one human-readable line each (what the director watches)
  jobs/<id>.jsonl    raw stream of each background job
  state.json         agenda status, captions on/off, counters
```

### config.json

```json
{
  "title": "Weekly brainstorm",
  "playbook": "interview",                 // name in playbooks/ or an absolute path to a .md
  "participants": {
    "human":    { "name": "You" },
    "voice":    { "name": "Live", "model": "gpt-realtime-2.1", "voice": "marin", "eagerness": "low" },
    "director": { "name": "Claude", "voice": "achird", "tts_model": "gemini-3.8-flash-lite-tts", "tts_tag": "warm, thoughtful", "speak_aloud": true }
  },
  "transcription": { "model": "gpt-transcribe", "vocab": ["Excalidraw"], "live_captions": true, "captions_model": "gpt-live-transcribe" },
  "search_roots": ["/abs/path/to/notes"],  // what search_files / read_file may touch (read-only)
  "brain": {
    "model": "opus",
    "cwd": "/abs/path",                    // where background jobs run
    "allowed_tools": ["Read", "Grep", "Glob", "WebSearch", "WebFetch"],
    "extra_prompt": ""                     // appended to every job prompt
  },
  "outputs": { "notes": "notes.md" },
  "host": { "mode": "conversational",   // or "router" (v1.7): routes by tool calls, replies capped; or "thin" (v1.8)
            "shadow": true,               // v1.8: the thin brain decides beside the host, logged only (THIN)
            "thin_brain": "openai1:gpt-6-luna", "thin_vad": "semantic_vad",  // v1.8: the thin host's brain and turn detection
            "thin_tier": "priority" },    // the OpenAI service tier for the thin brain: priority (default) or default (B13)
  "port": 4477
}
```

Every key is optional; defaults are above. Keys come from `OPENAI_API_KEY` or the macOS keychain item `openai-api-key`.

## Event (events.jsonl, SSE, feed.log)

```json
{ "seq": 412, "ts": "2026-12-07T18:40:05.320Z",
  "src": "human|voice|director|tool|system",
  "tag": "STT",
  "text": "one line, human readable",
  "dur": "410ms",            // optional, short display string
  "span": { "id": "job-j7", "parent": "turn-14", "start": 940, "end": 3380 },  // optional, ms from turn start
  "data": { }                // optional raw payload, shown when a stream row is opened
}
```

Tags (closed set, extend here first): `STT` (human final transcript), `SAY` (voice agent said, final), `VAD`, `BARGE`,
`RT` (realtime lifecycle), `TOOL` (voice tool call), `JOB+` / `JOB=` / `JOB!` (background job start / done / failed),
`READ` `GREP` `MCP` `WEB` `BASH` (job steps), `STEER`, `VOICE` (director spoke via TTS), `CHAT`, `ATTACH`, `FILE`
(artifact written), `DRAW` (board changed), `FIX` (transcript correction), `AGENDA`, `CAPTIONS`, `SETTINGS`, `LAYOUT`, `TO-DIRECTOR` (a note from the voice agent to the director), `COMMENT` (a highlight, comment, reply or resolve on a doc), `ASK` (a comment addressed to an agent: the quote and the ask), `AGENT` (a remote agent: minted, connected, claimed, lease lost, revoked; v1.3), `THIN` (the thin host's decision on a human turn, in shadow or live; v1.8), `CONNECT`, `END`, `ERROR`. v1.9: `TIME` (the session clock: a budget set or changed, a threshold nudge; src the setter or `system`) and `OUTCOME` (an agenda item closed, parked or confirmed with its outcome, or outcomes.md written). v1.11: `USAGE` (a usage report from an agent, or an agenda item's spend snapshot; never spoken, never in the chat). v1.12: `BUG` (the app reporting one of its own errors through `client.error`).

`feed.log` line: `HH:MM:SS TAG     src: text`.

## Server -> app: SSE on `GET /api/stream`

Each message is `data: <json>\n\n` with a `type`:

| type | payload | app does |
|---|---|---|
| `event` | `{ ev: Event }` | append to telemetry stream; update trace and usage |
| `chat` | `{ msg: ChatMessage }` | append or replace by `msg.id` (replace = steps updated) |
| `artifact` | `{ artifact: Artifact }` | open or update a tab; reload board/doc content when `version` changed |
| `artifact-removed` | `{ id }` | close the tab |
| `comments` | `{ name }` | the comments on that doc changed: refetch with `comment.list` |
| `agenda` | `{ items: [{ n, q, status: "open"|"live"|"done" }] }` | top bar "Q4 of 10" |
| `inject` | `{ item, respond: "now"|"when_idle"|"no" }` | send `conversation.item.create` with `item` on the realtime data channel; then `response.create` per `respond` (when_idle = after the current response finishes) |
| `say` | `{ url, text }` | play the director's clip; duck the voice agent to 25% while it plays |
| `presence` | `{ director: "idle"|"busy", jobs: number, activity?: string }` | presence dot, orb tint (clay when busy and nobody speaks), status line |
| `captions` | `{ on: boolean }` | toggle state |
| `config` | `{ config }` | settings changed: refresh names, voices, toggles |
| `end` | `{}` | show ended state |

```ts
type ChatMessage = { id: string; who: "human"|"voice"|"director"|"system"; time: string; text: string;
  attachments?: { name: string; url: string; kind: "image"|"file"; size: number }[];
  steps?: { label: string; state: "running"|"done"|"failed" }[]; via?: "voice"|"chat" }

type Artifact = { id: string; name: string; kind: "board"|"markdown"|"html"|"code"|"url";
  url: string;            // /artifacts/<file> or the external URL for kind=url
  version: number;        // bumps on every change
  writer?: "human"|"voice"|"director"; writing?: boolean }
```

## App -> server: REST

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/config` | | `{ config, names, history: { events, chat, artifacts, agenda, captions } }` |
| POST | `/api/session` | `{ captions: boolean }` | `{ client_secret, model, voice }`: an ephemeral realtime key; instructions, tools and transcription are baked into it server-side (a Gemini Live host adds `provider: "gemini"` and `gemini: { token, url, ... }`, see "B213") |
| POST | `/api/session/captions` | `{ tab }` | `{ client_secret, model, commit: "client"|"server", expires_at }`: an ephemeral key for the live-captions session (see "Live captions") |
| POST | `/api/rt` | `{ events: RealtimeServerEvent[] }` | `{}`: the app forwards realtime events it receives (batched, max 1/250ms) so the server can log STT, SAY, VAD, BARGE, RT and usage |
| POST | `/api/tool` | `{ name, arguments, call_id }` | `{ output }`: the app sends it back as `function_call_output`, then `response.create` |
| POST | `/api/chat` | `{ text, attachments?: string[] }` from the human; `@voice-name` / `@director-name` / no mention routing is done server-side | `{ id }` |
| POST | `/api/attach` | raw bytes, header `x-filename` | `{ name, url, kind, size }` |
| POST | `/api/correct` | `{ item_id, text }` | `{}`: logs FIX, rewrites transcript.md, injects `[CORRECTION]` |
| POST | `/api/captions` | `{ on }` | `{}`: persists; the app re-sends `session.update` to turn transcription on or off |
| POST | `/api/settings` | partial config patch (same shape as config.json) | `{ ok, applies: "now"|"next_session" }`: deep-merged into config.json, logs `SETTINGS`, pushes `config` SSE |
| PUT | `/api/artifacts/:file` | file body | `{ version }`: board saves from the app (debounced 800ms); ignore an echo of your own version |
| GET | `/artifacts/:file` | | the file |
| GET | `/attachments/:file`, `/audio/:file` | | the file (a clip still being rendered is streamed as it grows: B66) |

## Director -> server (the CLI wraps these)

| CLI | Endpoint | Effect |
|---|---|---|
| `conn-live steer "<text>" [now|when_idle|no]` | `POST /api/steer` | inject a system message `[DIRECTOR] ...` (default `no` = silent context) |
| `conn-live say "<text>"` | `POST /api/say` | TTS in the director's voice, played in the room |
| `conn-live chat "<markdown>"` | `POST /api/chat` with `{ from: "director" }` | a chat message from the director |
| `conn-live ask "<task>"` | `POST /api/ask` | start a background job; result lands in chat and is injected to the voice agent |
| `conn-live artifact <file> [--open]` | `POST /api/artifact` | register or refresh an artifact (the server also watches `artifacts/`) |
| `conn-live status` | `GET /api/status` | JSON: connected, agenda, jobs, last events |
| `conn-live feed [-n 40]` | reads feed.log | |
| `conn-live watch` | tails feed.log, filtered to what a director acts on (STT, SAY, TOOL, CHAT to director, COMMENT and ASK from others, JOB=, ERROR, END) | for the Monitor tool |
| `conn-live watch --quiet` | the director's live view (B171; the director resolved as the server does, `directorIdOf`): STT, PARTIAL, every TASK line to it, owned by it or given out by it (bookkeeping repeats aside), CHAT/ASK to it, every floor grant to it, its dropped line, its own background jobs, TO-DIRECTOR, ERROR, STALL, END, FLAG, the human's COMMENT, ATTACH, CHOICE, UI; no other agent's SAY/TOOL/JOB/FILE | live; the full watch after the call |
| `conn-live watch --as <id>` | a named agent's live session (B169; `<id>` may be a name or alias, any case, resolved as `doAction` resolves `by`): every TASK line addressed to it, owned by it or given out by it, stateless, minus the bookkeeping repeats (`data.merged` "already asked", "addressed to", "waiting: ... offline"), CHAT to it or @mentioning it or the human's chat naming it, every floor grant to it, its dropped line, ASK to it, the human's STT naming it (name or alias, whole word; never `unsure`), ERROR about it, the human's UI (mute, stop), END. `--all`: every event (server/watch-filter.mjs) | its heartbeat; every line wakes the session |

Other CLI: `conn-live new <dir> [--title t] [--playbook p]`, `conn-live start <dir> [--port n] [--open]`,
`conn-live open`, `conn-live install` (symlinks `skill/` to `~/.claude/skills/conn-live` and the CLI to `~/.local/bin`).
`CONN_LIVE_PORT` overrides the port for director commands.

## Voice agent tools (core)

| Tool | Does |
|---|---|
| `ask_director(task)` | background job (`claude -p`, read-only, stream-json). Returns `{status:"started", job_id}` immediately; steps stream as events and as `steps` on a chat message; the result is injected as `[DIRECTOR RESULT jN] ...` with respond `when_idle` |
| `message_director(text)` | a note for the director only (feed line `TO-DIRECTOR`), no job |
| `search_files(query)` | ripgrep over `search_roots`, top 12 hits `path:line: text` |
| `read_file(path)` | a file under `search_roots` or the session folder, 12k chars max |
| `record_note(section, text)` | upsert a section in the notes output (e.g. an answer to agenda item n) and mark agenda status |
| `post_to_chat(markdown)` | a chat message from the voice agent (`via: "voice"`) |
| `set_agenda_item(n, status)` | open / live / done |
| `end_session(summary)` | logs END, writes the summary to notes, tells the app |

Playbooks add instructions, never code. A playbook may set `outputs.notes` and the note section format.

## Instructions sent to the voice agent

Built server-side: core persona (lively, brief, one question at a time, interruptible, never invent facts, ask the
director when unsure) + playbook + brief.md + agenda with status + the names of the three participants + the message
conventions: `[DIRECTOR] ...`, `[DIRECTOR RESULT jN] ...`, `[CHAT from <human>] ...`, `[ATTACHMENT <name>] ...`,
`[CORRECTION] ...`, `[DIRECTOR said aloud] ...`.

## UI rules that bind the app

- Model names, voices and engine details appear only in **Settings** and **Telemetry**, never in the call view.
- Captions are centred; speaker is shown by colour, not bullets.
- Settings opens from a cog left of the sidebar toggle, in the sidebar's slot (mutually exclusive), styled as the same panel card.

## Layout (one model, changeable by the human, the voice agent and the director)

Three regions: **orb** (left), **stage** (artifacts, middle), **panel** (chat / telemetry / files / settings, right).

```ts
type Layout = {
  orb: "full" | "side" | "mini";        // mini = a small live orb pill in the centre of the top bar
  stage: "hidden" | "open" | "full";
  panel: "hidden" | "open" | "full";
  stageTab?: string;                    // artifact id
  panelTab?: "chat" | "telemetry" | "files" | "settings";
}
```

Presets (the **view menu**, top right beside the Settings cog; replaces the sidebar toggle; shortcuts Cmd+1..4; Cmd+J/Y/T/F open the panel on Chat/Transcript/Telemetry/Files):
| Preset | orb | stage | panel |
|---|---|---|---|
| `talk` | full | hidden | hidden |
| `work` | side | open | hidden or open (kept) |
| `focus` | mini | full | hidden |
| `review` | mini | hidden | full |

Rules:
- The top-bar centre is empty unless the orb is `mini`; then it holds only the live voice pill (orb, who is speaking, state, level meter, mic, End; click restores the orb).
- Exactly one region can be `full`; making one full minimises the orb and hides the other. Collapsing the last open region returns to `talk`.
- Every region header has one expand/restore button and one close button; the orb column has a minimise button; the mini orb pill restores the orb to `side`.
- **The stage has one header row** (B123): the artifact tabs on the left, the stage's own buttons on the right (Archived, Split, expand/restore, close). Nothing else sits above the artifact. What belongs to the artifact on show floats in a small pill at the bottom right of its pane (`StageDock`, components/stage-dock.tsx; lib/dock.ts): a version chip (`v3 · Claude`; "writing" while an agent writes; a click opens History), then that kind's controls: a page's Whole page (first, only while zoomed into a part), Smaller text, its percentage (back to normal) and Bigger text, Comments with the open count, Open in a browser tab; a doc's Comments and Edit; a file's line count; a board's version (above Excalidraw's footer, and left of its History drawer while that is open). At rest the pill is quiet through its frame (a faint border, no shadow), never its words: they keep the muted text's contrast, 4.5:1 or more in both themes; under the pointer, the keyboard focus or an open drawer it lifts (a full border, a shadow). It fades in with the shared motion (`.m-dock`, none under reduced motion). The pill fits its pane: an address shrinks first, then the pill wraps onto another line; no control is ever cut off. It sits in a row as wide as its pane that lets clicks through to the page; only the pill takes them. **The stage bar** (option B of the stage-bar design board, 15 Dec; components/stage-bar.tsx, lib/stage-bar.ts): one bar at the foot of the stage, centred, on the pills' line, holds what used to stack there (a web tab's address pill, the walkthrough bar and a view proposal's toast). One slot, filled by weight: a view proposal first, as a chip (the agent's orb, the ask in a few words such as "Close the split?", Apply or Show, and Not now; its whole sentence is the tooltip and is read to a screen reader), then the walkthrough (who presents, its title, where it is, why it is stopped; back, pause or continue, next, stop), then the page on show (a web tab's or a local app's host and page, only while no walkthrough runs). With a page on show the bar ends with a ... menu, the full address on top: Back, Reload, Copy the address, Open in the browser, Type another address (a web tab). A proposal waits there until it is applied, dismissed or expires, whatever toasts come and go, and stays in sight while an address is typed; with no stage on screen it shows in the toast row instead (lib/proposal.ts). A tab that only watches the room cannot apply one: Apply keeps it and says so (the phone's chip offers Take over, since its sheet covers the strip). Applying one that focuses another artifact moves the phone's stage sheet to it. A Back that fails says why in the bar and keeps its entry; a page that refuses being framed offers no Reload. The bar's own row lets clicks through. Every pane's pill rides above the bar whenever the bar shows, by the bar's measured height, the pane whose page is in the bar included (it keeps only what the stage adds to it: a split's Swap and Close, an edge-to-edge tab's name and buttons), so both stay clickable. On a bare board the bar sits above the board's name pill. On a narrow stage the words give way (the tour's title, why it stopped, where it is, the page's name, beside a proposal the address, the ask) and the bar wraps its parts onto a second line, the proposal and the ... together; no button ever shrinks or leaves it (36 px under a finger). The bar is as opaque as a pill, so its muted words keep 4.5:1. The phone's stage sheet has the same bar (the address and a proposal; no walkthrough there). A web tab or local app can have its own controls at its bottom right: its pill has a corner button that moves it to the bottom left for that artifact (kept on this Mac, `conn-live:dock-left`). An open Comments or History drawer pushes the pill left with the content. Each button keeps its label for a screen reader; the pill is a `toolbar`. The file name, version, author and age moved to the tab's tooltip (three lines: the file, "v3 by Claude, 2 min ago", what a right click offers; a web tab shows its address) and the chip's label. Each pane of a split has its own pill: the right one adds Swap sides and Close the split, the left one Close this side; there is no pane header. With one artifact edge to edge (`bare`), its name, Archive, Expand and Close join its pill, so the two never meet; a board keeps its name pill in the middle, clear of Excalidraw's zoom. The phone's stage sheet shows the same pill, with 36 px targets.
- **The human always wins.** An agent layout change applies immediately only if the human has not touched the layout in the last 20 s; otherwise the app shows a toast "<agent> wants to show <thing> · Show" and applies nothing until clicked. Every applied change shows a short toast with Undo.
- Persisted in `state.json` (`layout`), restored on reload.
- **A room opens in Talk** (B114). Starting the server on a room, and `room.reopen`, put the layout back to the first layout (config `layout`, `talk` unless the human's config.json says otherwise), whatever was on the stage when it last ran; the artifact last shown stays the stage's tab, hidden, and every artifact stays in the tab bar. A `LAYOUT` line from `system` says so; on a reopen the reset is written before the room turns active (a failed write leaves it ended, to be reopened again), is the system's, not the caller's (`REOPEN` names the caller), and comes with no toast or Undo (`view` push `quiet: true`). A kept tab behind a closed stage is not on screen: the voice that joins is told the stage is closed and which artifact was last on it, and so is the thin host (`stage: null`, `stage_closed`). A reload of the page keeps the layout. From there the stage opens only when someone asks or an agent shows something; a playbook no longer picks the first layout.

Wire:
- SSE `layout` `{ layout, by: "human"|"voice"|"director", reason?: string }`
- `POST /api/layout` `{ layout?: Partial<Layout>, preset?: string, focus?: string /* artifact id or panel tab */, by, reason? }` -> `{ layout, applied: boolean }`; logs a `LAYOUT` event (add to the tag set).
- The app also POSTs its own human changes (`by: "human"`) so state.json and telemetry stay true.
- Voice tool `set_layout({ preset?, focus?, reason })` ("show", "focus on", "open the board" become this).
- CLI `conn-live layout <preset> | focus <artifact|panel-tab> [--reason "..."]`.

## Accepted additions (from the server build)

- `conn-live watch` follows `events.jsonl` and prints feed.log-format lines (it can tell chat addressed to the director apart).
- Runtime file `~/.conn-live/current.json` (port, dir, pid) lets `watch` / `feed` / `open` work without arguments; `CONN_LIVE_HOME` relocates it.
- Optional config: `layout` (starting preset), `brain.permission_mode` (default `dontAsk`), `brain.disallowed_tools`, `director_chat_jobs`, `participants.director.tts_instructions`.
- `/api/artifact` also takes `path`, `url` or `content`. `record_note` takes an optional `agenda_item`.
- Attachments: small text files are inlined to the voice agent; images up to 2 MB are sent as `input_image`.
- Playbooks may carry front matter (`outputs.notes`; `layout` is ignored since B114) and a `## For the director` section that is stripped from the voice agent's instructions.
- The app renders unknown tags generically.

---

# v2 DRAFT (2026-12-07): a roster, a method, a research memory

Status: FINAL for v1.0 (research landed: docs/research/tech.md, docs/research/method.md). The decisions below resolve every (R)/(M) mark.

## Purpose (binding on every agent in the room)

A jet fighter for the mind. The room exists to get what is in the human's head out, then make it better: framing, first principles, angles, objections cracked, evidence brought in, all shown visually and concisely. **Agents never think for the human.** They ask, reflect, offer options, and bring leverage (search, data, code, drawings) only where it raises the human's own thinking. Silence is allowed: offering a pause to think is a move, not a failure. The human sets the intention; the agents serve it.

The loop, for every topic: **extract** (draw it out, in their words) -> **frame** (offer two or three framings as visible options; the human picks) -> **elevate** (first principles, steelman / red team, evidence, the explanation ladder) -> **align** (teach-back, check they are with us, record it, check it off). (M) refines the moves.

## Roster (replaces the fixed human / voice / director trio)

```jsonc
"participants": [
  { "id": "human",  "kind": "human", "name": "You" },
  { "id": "fermi",  "kind": "voice", "name": "Fermi", "runtime": "openai-realtime",
    "model": "gpt-realtime-2.1", "voice": "marin", "role": "host", "avatar": "orb:blue",
    "instructions": "playbook + role file" },
  { "id": "claude", "kind": "agent", "name": "Claude", "runtime": "claude-code", "mode": "director",
    "role": "director", "voice": "cedar", "speak_aloud": true, "avatar": "logo:claude" },
  { "id": "skeptic","kind": "agent", "name": "Red", "runtime": "claude-code", "mode": "job",
    "role": "red-team", "avatar": "glyph:triangle", "allowed_tools": ["Read", "Grep", "WebSearch"] }
]
```

- `kind`: `human` | `voice` (a realtime speaking agent) | `agent` (a background mind: a driving session or spawned jobs).
- `runtime` is an adapter: `openai-realtime` for voice; `claude-code`, `codex` for agents (more adapters later; work rooms never use a Grok adapter).
- `mode` for agents: `director` (a live session driving the room through the CLI, at most one) or `job` (the server spawns it on demand with its role prompt).
- `role` names a role file (`roles/<role>.md` in the repo or a session path): angle, when it speaks, what it produces.
- Every event's `src` is a participant id. The app draws avatars, colours, the source filter and the presence stack from the roster, never from a hardcoded three.
- Old configs (`participants.human/voice/director`) are migrated on load.

**Floor control (R).** One voice speaks at a time. The host voice owns the floor by default; other voice agents speak only when the floor manager grants it (the host hands over, the human addresses them by name, or the director asks). Every voice agent hears the room as text (what others said is injected as items), so nobody pays for audio twice. Exact mechanism (one realtime session per voice vs one session switching voices) waits on the cost and echo findings.

## Research memory (the file system is the brain)

```
research/
  index.md                 one line per item: id, question, verdict, date, link
  q3-gpu-costs.quick.md    quick answer (voice agent, seconds)
  q3-gpu-costs.deep.md     verification (background agent, minutes)
```

- **Quick search (R):** a voice tool `quick_search(query)` answers in seconds so the conversation moves on; it always triggers a deep job on the same question.
- **Deep result verdict**, set by the job in front matter: `confirms` | `adds` | `changes` | `nothing-new`.
  - `confirms`, `nothing-new`: stored and indexed, never interrupts.
  - `adds`: offered at the next natural pause ("I've got more on the GPU costs when you want it").
  - `changes` (what we said was wrong or incomplete): surfaced smoothly at the next pause by the host, with the one-line delta, a visual if it helps, and a link to go deeper.
- Every session's `research/index.md` is searchable by later sessions (search roots), so work compounds across sessions.

## Conversation surfaces (what the human sees)

- **Topic map** (`topics.md`, rendered in the top bar as a slim progress row and on the board): `Now`, `Next`, `Parked`, `Done`. Tools: `set_topic`, `park_topic`, `close_topic` (close = one-line summary written down). Signposted aloud when the topic changes.
- **Choices card** (`*.choices.json` artifact): 2-4 options, each a title, one line and an optional sketch; the human clicks or says one; the pick is injected to every agent.
- **Explanation ladder** (`*.ladder.md` artifact): the same idea at 4 levels (child, 12, high school, graduate), revealed one level at a time, each with one visual (diagram, drawing, real image, or generated illustration (R)).
- **Pause**: the host can offer "Want a minute to think? Here's the question I'd sit with." The UI shows a calm timer and the question; agents stay silent until the human speaks.

## The director's playbook and the thinking toolkit (shipped in the repo, not borrowed)

The room is only as good as its direction. The repo ships everything a director session needs, harness-neutral and brand-neutral, so any Claude Code (or other agent) install gets the same world-class room:

```
skill/
  SKILL.md              entry: set up, start, direct, close (short; links below)
  director/
    room.md             running the room: the loop, cadence, when to speak, pauses, seams, closing well
    moves.md            the move catalogue (from docs/research/method.md), indexed by phase and mode
    thinking.md         the toolkit: clarify, decompose, frame, hypothesize, invert, map, zoom;
                        altitudes (purpose -> strategy -> plan -> detail); first principles per field
    visuals.md          what to show when: board conventions, 2x2 / issue tree / pyramid / spectrum /
                        before-after / timeline / matrix, Mermaid, choices cards, the explanation ladder,
                        interactive HTML artifacts; one visual per idea, four chunks per view
    research.md         quick vs deep, verdicts, parallel subagents for wide questions, how to land a finding
    notes.md            the living notes: agenda/topic map at the highest level, one-line outcome per topic,
                        depth goes to separate artifacts; nothing important lives only in speech
playbooks/              the voice agent's mode recipe (short): interview, brainstorm, think, justify, learn
roles/                  angle files for extra agents: skeptic, researcher, synthesizer, expert, coach
```

- The voice prompt carries only the core doctrine plus the current mode's recipe (long prompts drift). The full catalogue lives with the director.
- The director uses whatever its harness offers (MCP servers, subagents, web search, code) to bring leverage; the playbook says when, never which vendor.
- The board, the artifacts and the notes are shared by everyone: the human, every voice agent, every background agent. Any participant can write; the server versions and broadcasts every change.

## Voice tools, v2 (final names; the persona and playbooks use exactly these)

Kept: `ask_director`, `message_director`, `search_files`, `read_file`, `record_note`, `post_to_chat`, `end_session`.

`set_layout` is replaced by `set_view({ preset?, focus?, highlight?, telemetry?: { view?, source?, query? }, captions?, reason })` (the voice face of the `view.*` actions): open or focus anything, filter telemetry, highlight a section of an artifact, toggle captions.

Multi-voice: `hand_floor({ to, why })` (host only).

Changed:
- `set_agenda_item({ item, status: "now"|"next"|"done"|"parked", outcome? })` - `outcome` is the one-line answer written next to the item (the high-level notes).

New:
- `add_agenda_item({ text, status?: "next"|"parked" })` - capture a new thread or park one without losing it.
- `quick_search({ query })` - a fast web answer with sources in seconds; always starts a deep verification job on the same question (see Research memory).
- `show_choices({ title, options: [{ title, detail? }], multi?: false })` - writes `artifacts/<slug>.choices.json` and brings it on screen; the human clicks or says one; the pick arrives as `[CHOICE] <title>` to everyone.
- `offer_pause({ question, seconds?: 60 })` - the UI shows the question and a calm timer; the voice agent stays silent until the human speaks or time is up.
- `ask_agent({ agent, question })` - hand a question to a background roster agent by id (e.g. the skeptic); the answer returns at the next seam.

Artifact conventions rendered specially by the app: `*.choices.json` (choices card), `*.ladder.md` (sections `## Level 1` .. `## Level 4`, revealed one at a time), `*.mmd` (Mermaid), `*.excalidraw`, `*.md`, `*.html` (sandboxed iframe, may be interactive), images, `.url`.

## One action registry: every participant drives the room the same way (v2, binding)

The room is built for agents first. Everything anyone can do in the UI is an **action** in one registry, `server/actions.mjs`:

```js
{ name: "view.set", description, schema /* JSON Schema */, who: ["human","voice","agent"], handler(ctx, args, by) }
```

The same registry is exposed four ways, generated from the one definition (no hand-written duplicates):
| Surface | For | Shape |
|---|---|---|
| `POST /api/do/<action>` `{ args, by, reason? }` | the app, scripts | REST |
| `conn-live <action> ...` | a director in a shell | CLI (flags from the schema) |
| `conn-live mcp` (stdio MCP server) | Claude Code, Codex, any MCP client | one MCP tool per action |
| realtime tools (subset marked `voice: true`) | voice agents | function tools |

Every call is appended to `events.jsonl` as `UI` / `ACTION` with `by` and `reason`, and broadcast as SSE. Human clicks in the app go through the same actions with `by: "<human id>"`, so the human's interactions are as visible and replayable as the agents'.

### The view state (one file, the truth: `view.json` in the session folder)

```jsonc
{
  "layout":   { "orb": "side", "stage": "open", "panel": "open" },
  "stage":    { "tab": "memo.md", "highlight": "## Options" },          // section, element id or line range
  "panel":    { "tab": "telemetry",
                "telemetry": { "view": "stream", "source": "claude", "query": "", "paused": false, "expanded": null },
                "files": { "path": "research/" } },
  "captions": true,
  "pause":    null,                                                      // { question, until }
  "rev": 42, "by": "claude", "reason": "memo drafted"
}
```

Writing `view.json` directly is also an action (the server watches it). The 20-second "human wins" rule still applies to agent changes.

### Core actions (v2)

- `view.get`, `view.set({ patch, reason })` (JSON merge patch on the view state), `view.preset({ name: talk|work|focus|review })`, `view.focus({ target, highlight? })` (an artifact id or `chat|telemetry|files|settings`), `view.telemetry({ view?, source?, query? })`.
- `room.status`, `room.steer`, `room.say`, `room.chat`, `room.end`.
- `artifact.write({ name, content })`, `artifact.open`, `artifact.list`, `artifact.highlight`.
- `agenda.set_item`, `agenda.add_item` (statuses now/next/done/parked + one-line outcome).
- `choices.show`, `pause.offer`, `research.quick`, `research.list`, `agent.ask({ agent, question })`.
- `settings.set`.

The voice tools listed under "Voice tools, v2" are the `voice: true` subset under friendlier names; their behaviour is the action's. `POST /api/layout` and `set_layout` become thin aliases of `view.preset` / `view.focus`.


## Docs you can work in: versions, human editing, comments (binding; design in docs/design/docs-collab.md)

**Versions.** Every new version of a text artifact (anything but boards, images and `.url`) is kept: `artifacts/.versions/<name>/v<n>` holds its bytes and `artifacts/.versions/<name>/index.jsonl` one line per version `{ v, by, at, reason?, size }`. This covers writes through actions, app saves and the director editing the file directly (kept when the server notices the change). Hidden folders never appear in `artifact.list`, the Assets tab or `/artifacts/`. Version numbers never go backwards, even if a file is removed and recreated. Boards save every 800 ms and are versioned by editing burst (see v1.2 gaps, 5).

- `artifact.write({ name, content, base_version?, reason? })`: `reason` is a one-line why, kept in the history. An agent write without `base_version` to a doc whose current version the human wrote is refused with 409 (read it, then pass `base_version`), so nobody silently overwrites the human.
- `artifact.history({ name })` -> `{ name, version, versions: [{ v, by, at, reason?, size }] }` (oldest first).
- `artifact.read({ name, version? })` -> `{ name, version, by, at, content }` (utf8; the current version by default).
- `artifact.diff({ name, from, to? })` -> `{ from, to, added, removed, blocks }`: paragraph-level (blank-line separated blocks), `blocks: [{ op: "same"|"add"|"del"|"change", text, words?: [{ op: "same"|"add"|"del", text }] }]`; a `change` block carries a word-level diff. `to` defaults to the current version.
- `artifact.restore({ name, version, base_version?, reason? })`: a new write of the old bytes (history is never rewritten).

**Human editing.** The app's Edit toggle on a Markdown doc saves with `artifact.write` and `base_version`. If an agent writes the doc meanwhile, the app keeps the draft and shows "<agent> wrote v<n> while you were editing: view diff / take theirs / keep mine" (keep mine saves with the new base).

**Highlights and comments.** `artifacts/.comments/<name>.jsonl`, one comment per line:
`{ id, name, kind: "highlight"|"comment", anchor: { quote, prefix, suffix, version }, by, text, to?, status: "open"|"resolved", at, replies: [{ by, text, at }] }`.
Anchors are made from the rendered text (`quote` is the selection, `prefix`/`suffix` up to 32 characters around it). They re-locate by quote after rewrites, matching letters and digits only (markup, punctuation and whitespace ignored) and using prefix/suffix to pick between repeats; an anchor that no longer matches is `outdated: true` in `comment.list` and keeps its original quote. A quote that does not match exactly (a voice paraphrase like "the Q6 credit line") is anchored to the sentence with the best word overlap; no plausible sentence is a 404.

- `comment.add({ name?, quote, prefix?, suffix?, text?, kind?, to?, version? })`: `name` defaults to the doc on stage. `to` addresses an agent (e.g. the director): an **ask**. Every add emits `COMMENT` (an ask emits `ASK`) with `{ name, comment }`, pushes SSE `comments`, and injects a one-line `[COMMENT]` system context to the voice (respond no). An ask creates a task through `ctx.tasks.create({ from, to, ask, context: { artifact, quote }, expects: { kind: "edit", artifact } })` when the task system is present.
- `comment.reply({ id, text, name? })`, `comment.resolve({ id, name?, status? })` (status `resolved` by default, `open` reopens), `comment.list({ name, all? })` -> `{ name, version, comments: [{ ...comment, outdated }] }` (open ones; `all` includes resolved).
- Voice tools: `artifact_history({ name })` (read-only), `comment_on_doc({ about, text, artifact? })` ("comment on the Q6 credit line: say it was the standards team").
- The director answers an `ASK` or `COMMENT` by editing the doc (with `reason`) and resolving, or by replying.

## Tech decisions (resolve the (R) marks; from docs/research/tech.md)

- **Several voice agents:** one realtime WebRTC session per voice participant, all opened by the app. The host (first voice in the roster) owns the mic and auto-responds. Other voice agents are added with a recvonly audio transceiver (no mic) and `turn_detection.create_response: false`; they speak only when the floor manager grants the floor (server pushes SSE `floor { to, reason }`, the app sends `response.create` on that agent's data channel). Everyone hears the room as text: the app injects each finished human transcript and each agent's spoken text into every other voice session as a `conversation.item.create` (no response). One voice at a time: a grant is queued until the current speaker finishes. The host hands over with the voice tool `hand_floor({ to, why })`; the human gets the floor back by speaking (barge-in cancels any agent response).
- **Voice is fixed per session** (OpenAI locks it after first audio): every voice participant needs its own session; never switch voices.
- **Quick search:** `research.quick` uses a provider adapter: `openai` (Responses API with the `web_search` tool and a small model; default, no new vendor) or `exa` (when `EXA_API_KEY` is set and `research.provider: "exa"`). It always chains a deep `claude -p` job on the same question.
- **Background runtimes:** adapters `claude-code` (`claude -p --output-format stream-json`, read-only as today) and `codex` (`codex exec --json --sandbox workspace-write -C <scratch> --ephemeral --skip-git-repo-check --ignore-user-config -c approval_policy="never"`; B142: its only writable folder is a private per-job scratch folder, deleted when the job ends, plus a Marver canvas root's `design/.local` (with the network, for `marver shot`); the roots stay read-only and are named in its prompt, which lets it read with shell commands; with no scratch folder it falls back to `--sandbox read-only`). Config `runtimes_allowed` (default `["claude-code","codex"]`) gates which adapters a room may use.
- **Images:** `image.find({ query })` searches Openverse (no key), saves the image and its attribution into `artifacts/`, shows it with the credit line.
- **Illustration:** `illustrate({ prompt })` uses Quiver Arrow (env `QUIVERAI_API_KEY`) as a background job (~12 s), saving `artifacts/<slug>.svg`. Off unless `illustrate.enabled: true` (the provider trains on inputs by default; the owner must opt out first). Diagrams default to Mermaid written by the director (free, local).
- **Director audio:** while a director TTS clip plays, the app sets the host session's `create_response` to false (so the host does not answer the clip) and injects the clip's text as an item; it restores afterwards. Mic stays live; barge-in still cuts the clip.
- **Cost table:** gpt-realtime-2.1 text output is $24 / 1M (fix the current $16). `/api/rt` forwards floor-relevant events immediately (no 250 ms batching for `response.done`, `input_audio_buffer.speech_started`, `output_audio_buffer.stopped`).

## v1.0 decisions after review (supersede anything above that conflicts; from the Codex spec and server reviews, round 1)

**Authority and state**
1. The server is the only writer of `view.json`, `state.json`, `agenda.md` and research records. Mutations are serialized, carry `expected_rev` (optional for agents, required for human UI saves), write via temp file + atomic rename, and stale writes get 409. Direct edits to `view.json` are not supported (the director uses `conn-live do view.set`). Artifacts stay directly writable by the director (that is the point), but PUT from the app requires a base version and returns 409 on conflict; the app keeps the human's draft and offers "reload / keep mine".
2. Presentation state lives only in `view.json` (layout, captions visibility, tabs, telemetry filters, highlight, pause). `state.json` keeps operational data (agenda status, usage, jobs, room status). One normalizer for presets in `server/view.mjs`, shared by every caller; "only one region is full" applies to `full`, `work` has none.
3. The "human wins" rule is enforced by the server: an agent `view.*` within 20 s of the last human view action becomes a **proposal** (SSE `view-proposal { id, patch, by, reason, expires }`, 30 s); the human accepts with `view.accept({ id })`. Applied agent changes carry an undo token (`view.undo({ rev })`). Only accepted state is persisted.
4. One topic model: `agenda.md` with stable ids (`1.`, `2.` ... preserved), statuses `now|next|parked|done`, and an outcome line. `topics.md` and `set_topic` are dropped.
5. Room lifecycle in `state.json`: `active | ending | ended`. End cancels queued jobs, grants and TTS; late results are logged but never spoken.

**Identity and security**
6. The server binds 127.0.0.1, checks `Host` is `localhost|127.0.0.1:<port>` and `Origin` equals the server's own origin; every mutating request needs the session token (random, written to `~/.conn-live/current.json` mode 0600 and injected into the served index.html). The CLI and MCP read the token from the runtime file. `by` is still sent, but the server only trusts it for display; capabilities come from the channel (app = human or voice per message type, CLI/MCP = director/agents).
7. Untrusted artifact HTML/SVG is served with `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'` and rendered in a sandboxed iframe without `allow-same-origin`, so it cannot call the API. Canonical-path containment (realpath) for every read and write; symlinks out of the session or roots are refused. Size caps: uploads 25 MB, read_file prefix 64 KB.
8. Background jobs stay read-only. They return results; the server writes research records and job artifacts. Built-ins are restricted with `--tools` (not just allowed), MCP servers are explicit, the job env strips `CLAUDECODE*`, `OPENAI_API_KEY` and other launch markers. Concurrency cap 3, queue 10, timeout escalates SIGTERM then SIGKILL, all children killed on shutdown.

**Ordering and voice**
9. One ordered dispatcher in the app per voice session: every injected item has an id, is deduplicated, and is acknowledged before a response may be requested; tool outputs complete before continuation. The server dedupes realtime `event_id`s and tool `call_id`s.
10. One speech scheduler (app) owns every response start: host auto-response, floor grants, research landings, director TTS. A grant releases on `output_audio_buffer.stopped` (playback drained), with a 45 s timeout and return to host on failure or empty response. Barge-in stops playback at once, clears queued grants, and injects what was actually heard. An explicit Stop control in the dock.
11. Transcription is independent of caption visibility: captions off hides them; `transcription.enabled: false` (Settings) is the separate switch and disables features that need text (multi-voice hearing, director feed of human speech) with a visible note.
12. One controlling tab: the first tab to join owns audio and tools; others are observers (read-only UI, no mic, banner). SSE reconnect sends a snapshot with a cursor (`seq`), then deltas.
13. Multi-voice ships **experimental** in v1.0: extra `voice` participants per the tech decisions, all through the scheduler. One voice in the roster is the default and must work perfectly on its own.

**Surface area**
14. Registry: one file `server/actions.mjs` (name, description, JSON Schema, who, voice name if any, handler). REST `POST /api/do/:name`. CLI: friendly commands kept, plus generic `conn-live do <name> '<json>'`. MCP: `conn-live mcp` using the official `@modelcontextprotocol/sdk` (zero-dependency rule relaxed for this one package). Separate endpoints remain only for SSE, realtime session minting, `/api/rt` forwarding, file upload and artifact bytes.
15. Choices: `choices.show` writes `artifacts/<id>.choices.json` with card id and option ids; `choices.pick({ card, option })` is revision-checked, persisted in the file, injected as `[CHOICE <card>] <option title>`, and included in later job prompts.
16. Ladder: plain Markdown `*.ladder.md` with `## Level 1..4`; the app reveals one level at a time (a small renderer). Mermaid: `*.mmd` and fenced mermaid in Markdown.
17. Research: records `research/<id>.json` (id `r<n>`, question, quick { answer, sources[], at }, deep { status: queued|running|done|failed, verdict, delta, sources[], at }, said_in_room) are the truth; `research/index.md` is generated from them. Deep verification runs on the room's selected runtime, deduplicated by normalized question, configurable (`research.verify: true`). Failed verification stays visibly unverified. Cross-session memory only through explicit `memory_roots` (default none).
18. `image.find` (Openverse) and `illustrate` (Quiver, `illustrate.enabled` default false) ship as small actions; both write files the server serves; attribution shown.
19. Config: one versioned schema (`"schema": 1`), neutral defaults (human "You", voice "Live", director "Claude"), precedence defaults -> playbook -> session config -> explicit overrides; old shapes migrate on load.
20. Release: MIT license file, `prepack` builds and verifies the UI, `roles/` packaged, `conn-live doctor` preflight (node, key, ripgrep, claude/codex present), README with real install steps, data-flow privacy table per provider, SECURITY.md and CONTRIBUTING.md.

## v1.1: one head, speech discipline (from the H2 dogfood room, 2026-12-07)

Binding; supersedes anything above that conflicts. Design: `docs/design/united-front.md`.

**Room memory.** `room.md` in the session folder, kept by the director (`memory.set`, CLI `conn-live memory <file>`; the human may edit it too). Free markdown; the recommended sections are Facts (each with its source), Do not say (retracted claims), Open with the human, Doc names. Capped at 24,000 characters; `base_version` makes writes conflict-safe (409). Background jobs are told to read it first and that it outranks every other source.

**Director status.** `director.status { state: idle|reading|thinking|writing|delivered|away, note }` (CLI `conn-live doing`). An agent's artifact write sets `delivered <name> vN`. SSE `director { status }`; the snapshot carries `director`. The UI shows it under the orb (working states up to 15 min, a delivery for 2 min).

**Whisper.** `room.whisper { text }`: one slot, newest wins, empty clears. Never produces speech.

**How the voice gets it.** All three, plus the last delivery and what is on screen, are appended to the voice instructions (`# Room memory`, `# Right now`). On any change the server pushes SSE `context` (debounced 1.2 s); the controlling tab fetches `voice.instructions { participant }` and sends `session.update { instructions }` to each live voice (v1.7: coalesced, at most one per 10 s and never during speech). Context is never a conversation item and never asks for a response.

**Speech discipline (the scheduler).**
- One pending `nudge`, `grant` or `now` request per voice; a second one adds nothing.
- At most one unsolicited response per voice between two human turns. A human turn resets the budget and drops queued nudges (their content is already in context).
- A response drops nudges queued before it started.
- A finished human turn with no response after 6 s gets one (`STALL` event on the feed).
- Before the human first joins, system injects are downgraded to `respond: no` and marked "do not open with this".
- The voice may call `end_session` only when the human's last turn (within 90 s) explicitly asks to end; otherwise it is refused.

## v1.1: handoffs are tasks (docs/design/handoff.md)

`tasks.jsonl` (one full snapshot per change; last line per id wins). Task: `{ id: "tN", from, to, ask (verbatim), context: { artifact?, quote?, agenda_item? }, expects: { kind: draft|edit|research|decision|other, artifact? }, status: queued|accepted|working|delivered|declined|failed|cancelled, owner (participant id or "job:jN"), note, result?, artifact?: { id, version }, created, updated }`.

- Created by `task.create` (voice tool `handoff`), by the voice's `ask_director`, and by the human addressing the director by name at the start of a turn ("Claude, ..."; STT aliases for Claude: cloud, Claude Code, the code session).
- Routing: a director is live if it acted or pinged (`director.ping`, sent by `conn-live watch` every 30 s) in the last 3 minutes. A live director gets `config.tasks.accept_ms` (default 10 s) to `task.accept`; otherwise, or on `task.decline`, a background job on the brain runtime takes it (owner `job:jN`) and its result delivers the task. The director may still deliver a better answer after a job did.
- `task.deliver { id, artifact?, summary }` injects one `[TASK tN delivered by X]` line (`when_idle`); the voice says it once. Open tasks appear in the voice instructions under `# Tasks`; the voice never answers them itself.
- Bus: `TASK` events (shown by `conn-live watch`), SSE `task { task }`. `room.end` cancels queued tasks.
- `turn?: { ref, ms }` (B28, 10 Dec): the human turn the task followed, when one came in the last 2 minutes (`ref` is `stt:<item_id>` for a spoken turn; `ms` the time since it). `scripts/scorecard.mjs` uses it to link a request to the right agent's first response.

## Live captions (a second, transcription-only session)

The voice session transcribes the human only after the turn is committed (end of speech), so nothing exists to caption while the human talks. A second realtime session, of type `transcription`, listens to the same mic track and streams interim text into the human's caption line. The voice session's own transcript stays the source of truth for the record. Since round 5 the interim words are also a witness for the handover (see "Round 5: the handover"): when the human stopped, and whether a sound over an agent is speech.

- **Config.** `transcription.live_captions` (boolean, default `true`) and `transcription.captions_model` (string, default `gpt-live-transcribe`). `transcription.vocab` is passed as `keywords` (for `gpt-live-transcribe`; entries containing `<`, `>` or a line break are dropped) and as the prompt `Vocabulary: a, b, c` (not for `gpt-realtime-whisper`, which refuses a prompt). `gpt-transcribe` is refused as a captions model: it only transcribes after a turn ends.
- **When it runs.** Only in the controlling tab, from the moment the host's key is minted (it connects alongside the host, not after it) while the call is live, `transcription.enabled` and `transcription.live_captions` are true and the mic is not muted, whether or not captions are shown (round 5; B102: hiding and showing them started a new session each time). Muting, pausing, ending or losing the lease closes it; unmuting opens it again.

- **When it runs.** Only in the controlling tab, from the moment the host's key is minted (it connects alongside the host, not after it) while the call is live, `transcription.enabled` and `transcription.live_captions` are true, captions are visible and the mic is not muted. Muting, pausing, ending or losing the lease closes it; unmuting or showing captions opens it again. Hidden captions keep it 30 s, and a long turn opens it whether they show or not (round 5, B102).
- **Route.** `POST /api/session/captions` `{ tab }` returns `{ client_secret, model, commit, expires_at }`. From the app it needs the controller lease (409 otherwise); it needs a live room, and returns 409 when transcription or live captions are off. Logs one `CONNECT` event. Minting is free.
- **Session sent to `POST /v1/realtime/client_secrets`.** `{ type: "transcription", audio: { input: { format: { type: "audio/pcm", rate: 24000 }, transcription: { model, prompt?, keywords? }, turn_detection, noise_reduction } } }` (the room's noise filter, round 5). `gpt-live-transcribe` and `gpt-realtime-whisper` refuse turn detection: `turn_detection: null`, the app commits (`commit: "client"`); `gpt-realtime-whisper` also gets `delay: "low"`. Any other model (`gpt-4o-transcribe`, `gpt-4o-mini-transcribe`) gets `server_vad` with `silence_duration_ms: 400`, `prefix_padding_ms: 200` and the server commits (`commit: "server"`).
- **Transport.** WebRTC, `POST https://api.openai.com/v1/realtime/calls` with the ephemeral key and the SDP offer (no `model` parameter: the key carries the session). The host's mic track is added to a second peer connection; data channel `oai-events`. The session returns no speech.
- **Events.** `conversation.item.input_audio_transcription.delta` (`{ item_id, delta }`: interim text, word by word as speech arrives with `gpt-live-transcribe`), `conversation.item.input_audio_transcription.completed` (`{ item_id, transcript, usage: { type: "duration", seconds } }`) and `error`. None of them is forwarded to `/api/rt` or to any voice session. The only event the app sends on this channel is `input_audio_buffer.commit`; it never sends `response.create` or a conversation item.
- **Commits (client mode).** When the host session reports `input_audio_buffer.speech_stopped`, every 20 s while no human turn is open, so items stay short, and at a silence inside a turn whose text has no closing punctuation yet (round 5: the recognizer then finishes its sentence).

- **Events.** `conversation.item.input_audio_transcription.delta` (`{ item_id, delta }`: interim text, word by word as speech arrives with `gpt-live-transcribe`), `conversation.item.input_audio_transcription.completed` (`{ item_id, transcript, usage: { type: "duration", seconds } }`) and `error`. None of them is forwarded to `/api/rt` or to any voice session (one exception, for the director alone: the words of a long turn, `conn.partial`, round 5). The only event the app sends on this channel is `input_audio_buffer.commit`; it never sends `response.create` or a conversation item.
- **Commits (client mode).** When the host session reports `input_audio_buffer.speech_stopped`, and every 20 s while no human turn is open, so items stay short.
- **Caption state.** A human caption turn opens on the host's `speech_started`, as before. Caption deltas that arrive from 1 s before that moment fill the turn's `interim`; after the host's `speech_stopped` the turn takes no new caption items, only late words of the ones it has. While the turn is open the line shows `interim` (else the host's own deltas). The host's `input_audio_transcription.completed` sets `text` and `done` and replaces the interim; transcript.md, STT events, corrections and multi-voice hearing use only that final text.
- **Renewal and drops.** The host's silent renewal tears the caption session down and opens a new one on the new mic. The transcription session has its own 60-minute cap, so it also renews itself after 54 minutes (at a quiet moment, at most 4 minutes late) and on a "maximum duration" error. After a drop it reconnects with backoff (1 s, 3 s, 10 s), then stays off until the next connection.
- **Fallback.** While a human turn is open and has no text yet (captions session off, failed or connecting), the line shows "listening..." with the mic level bars instead of an empty cursor. Without the caption session the handover falls back to the detector, the mic's level and the final transcript.
- **Cost and data.** Billed by audio duration streamed, silence included: `gpt-live-transcribe` is $0.017 per minute of call (about $1 per hour) while it runs. Counted in `cost_usd` (v1.2 gaps, 2). Same vendor and the same microphone audio as the voice session: no new data processor.

## The record: one transcript built by code (v1.1)

The conversation is recorded by the server, not by an agent. `server/record.mjs` is a pure reducer over `events.jsonl`
(the raw evidence, unchanged): the same events always give the same record, so a restart, a correction and an offline
rebuild agree.

- **What is in it:** the human's speech and typed chat, every voice's speech, the director's aloud lines, and quiet
  action lines between turns: docs written (a run of versions of one doc by one writer is one line, "Claude wrote
  answers.md (v3 to v7)"), agenda moves (an item going `now` is a chapter heading; done carries its outcome), tasks,
  background jobs (start and answer), choice picks, attachments, the director's steering and whispers, the voice's
  messages to the director, comments and asks on docs, and the end summary.
- **Order:** speech sits where it started (the human's VAD start for that item, the voice's `response.created`), not
  where its text arrived, so a late STT lands before the reply it caused.
- **Clean:** one speaker's consecutive lines in one medium within 45 s merge into one turn; a voice reply cut off by the
  human is marked `(cut off)`; a cut-off scrap under 5 words (nobody heard it) is dropped; a correction (`FIX`) rewrites
  the line in place and marks it `(corrected)`; an attachment shown on its chat line is not repeated; `*.choices.json`
  writes are not listed (the pick is).
- **transcript.md** is the record as markdown, rewritten (atomically, debounced 1 s, at once on `END`) whenever it
  changes. It starts with a `<!-- conn-live record ... -->` mark; a transcript.md without it (written by an older server)
  is kept once as `transcript.legacy.md` before the first rebuild.
- **`transcript.read { after?, last?, wait?, merged? }`** -> `{ rev, entries, text }`. Every entry carries `rev`, the seq
  of the last event that changed it; pass the returned `rev` as `after` to get only what is new. `wait` (seconds, max 30)
  blocks until something new lands: followers long-poll, nobody sleeps in a loop. `merged: false` gives one entry per
  utterance (a changed one comes again). `text` is the same entries as plain lines.
- **Reading it** (v1.1.1): `chapter: N` returns one agenda question (every entry carries `chapter`, the agenda number
  current when it happened; a heading carries `minutes` and the item's `outcome`); `q` keeps entries containing the
  words plus the turn before each; `clean: true` gives clean verbatim (hesitations, comma-bounded fillers like ", like,"
  and stutters removed; transcript.md stays word for word); `format: "md"` returns the whole record as markdown.
  Speech entries carry `items: [{ item_id, text }]`, the utterances behind a merged turn, so the app can correct each.
- **Recognizers know the room's names:** participants' names go first into the transcription vocabulary of the voice
  session and the captions session, ahead of `transcription.vocab` (first spelling wins).
- **SSE** `record { rev }` whenever the record moves; the app's Transcript tab (Cmd+Y) refreshes from it: Speech / Conversation (no steering) / Everything, Clean, Find, Fix on your own lines, doc lines open the doc, your live words at the bottom, Copy and Download.
- **CLI:** `conn-live transcript [-f] [--last N] [--md]`; `conn-live transcript <dir> [--md|--write]` rebuilds any
  session's record offline from its events.

## v1.2: images the room reads, one room per director, suggestions instead of surprises (dogfood #4, #8, #9, #18, #22, #23)

Binding; supersedes anything above that conflicts.

### Attached images are read (dogfood #4, #18)

In the H2 room the human dropped five screenshots of the review questions. The voice did receive each picture (the
realtime log billed about 320 image tokens per screenshot), but nobody turned them into anything: the director read
them by hand and typed the agenda. Now the room does it.

**1. The picture goes to the voice, as context.** The GA realtime models (`gpt-realtime`, `gpt-realtime-2`,
`gpt-realtime-2.1`) accept image input: a user `message` item with an `input_image` part (`image_url` = a
`data:image/png|jpeg;base64,...` URL) sent with `conversation.item.create`. The server injects
`[{ input_text: "[ATTACHMENT <name>] ..." }, { input_image }]` with respond `no`: an image never asks for a response.
- Sent only when `attachments.inline` (default `true`) and the image fits `attachments.inline_max` (default 180,000
  bytes): the event travels over the WebRTC data channel, whose messages are capped (256 KiB in Chrome). On macOS a
  larger image (or a HEIC/BMP/WebP/GIF one) is first downscaled with the built-in `sips` to a JPEG (1600, 1280, 1024 or 768 px on the long
  side, the first that fits); otherwise only the text goes and the note says the reading follows.
- The app checks every inject against the negotiated `RTCPeerConnection.sctp.maxMessageSize`; an item too large to
  send loses its image parts (a text note takes their place) instead of failing the dispatcher.
- The `[ATTACHMENT]` note tells the voice the text is being read (asked before it lands: "reading it now"), and not to
  describe the picture unprompted.

**2. The text is read by a vision call.** Unless `attachments.read` is `false`, each image (PNG, JPEG, WebP, GIF; up
to 20 MB) becomes a media job (`JOB+` / `JOB=`, the same queue and cap as image generation) that calls the OpenAI
Responses API (`attachments.model`, default `gpt-6-luna`, image `detail: "high"`, 60 s timeout) with a strict JSON
schema:

```jsonc
{ "kind": "questions" | "text" | "other",   // questions = a form, survey, interview or review asking the reader things
  "title": "short title of what it is",
  "summary": "one line",
  "text": "the visible text, verbatim, in reading order (max 6,000 chars)",
  "questions": ["each question or prompt the reader must answer, verbatim, in order"] }
```

The reading is stored in `attachments/.read/<name>.json` (`{ name, at, model, ...reading }`; hidden, never listed,
readable by jobs) and logged as a `VISION` event (tag added to the set) whose data is the reading. Readings are rebuilt
from `VISION` events after a restart.

**3. Who gets what.**
- **Voice:** a system item `[IMAGE READ <name>] <kind>: <summary>` plus the verbatim text (4,000 chars max), respond
  `no`, ending "Context only: do not read it out or describe it unprompted; use it when asked or at the next seam."
  The voice instructions' "Attachments already shared" list carries each reading's summary and its questions, so a
  renewed session still knows them.
- **Director:** the `VISION` line in `feed.log` and in `conn-live watch` ("image.png read: 5 questions (Approach, ...);
  added as agenda 1-5"), and a note in the record ("Read image.png: 5 questions"). It is the image's `TO-DIRECTOR`:
  what was found and what the room did with it.
- **Background jobs** are told `attachments/.read/` holds the text read from images.

**4. Batches and the agenda** (`attachments.agenda`: `auto` (default) | `propose` | `off`). Images uploaded less than
8 s apart are one batch (a human dropping several screenshots); a batch settles 8 s after its last upload once every
reading in it is done (or failed). Its questions are merged in upload order and deduplicated (overlapping screenshots
repeat questions), then compared with the agenda the same way. Two questions are the same when, on their content
words (small words like "how", "did", "the" ignored, so "how did you do it with the client" and "... with the team"
stay apart), one contains the other (at least 3 content words) or they share at least 80%.
- `auto`, agenda empty: the questions become the agenda (added by the human: they shared them), exactly like a
  numbered list pasted in the chat; the voice gets `[AGENDA SET] ... from <images>` as context (respond `no`; the
  human's own chat line or speech is what it answers).
- `auto` with a non-empty agenda, or `propose`: questions not already on the agenda are **proposed**: a system chat
  message lists them with buttons (see "Chat actions": one "Add" per question, and "Add all" when there are several).
  The voice is told they are not on the agenda yet and the human can add them with one click; the director sees them
  on the `VISION` line and may add them itself.
- `off`: reading only. A batch without questions changes nothing.

**5. Cost** (OpenAI list prices, December 2026). Reading: `gpt-6-luna` at $0.10 / $0.50 per 1M input / output
tokens; measured on a 760x460 screenshot of three questions: 735 input and 339 output tokens, 5.3 s, **$0.00024**; a
dense full-page screenshot is about 1,500 / 600 tokens, **about $0.0005 per image**. The picture in the voice: about 300 to 400 image tokens at $5 per
1M, about **$0.002 on the next response**, then about $0.0002 per later response while it stays in the conversation
(cached image input, $0.50 per 1M). Five screenshots over a two-hour room: under $0.30 all in. `inline: false` removes
the second part.

**6. Privacy.** Same vendor and the same image as the voice session (OpenAI): no new data processor. `read: false` and
`inline: false` together keep images entirely local.

**Config** (Settings, applies now): `"attachments": { "read": true, "inline": true, "inline_max": 180000, "agenda": "auto", "model": "gpt-6-luna" }`.

### Chat actions

`ChatMessage.actions?: [{ id, label, action, args, done?: boolean }]`: buttons under a message. Clicking runs
`POST /api/do/<action>` with `args` as the human (one click, no confirm). Only `agenda.add_items` is offered today.

- `agenda.add_items({ items: [text], status?: "next"|"parked", message?, action? })`: adds the items in order, skipping
  any already on the agenda (same matching as above); with `message` and `action` it marks that button `done` on the
  chat message (pushed as a chat upsert), so a reload never offers it again. Returns `{ added: [item], skipped: [text] }`.

### Director commands find their room (dogfood #23)

After a throwaway test room on another port, the real room's director commands went to the dead test server (401):
the CLI targeted "the most recently started server". Now the first rule that applies decides, and a rule that names
a room that is not running is an **error, never a fall-through** to another room:

1. `--port <n>` or `CONN_LIVE_PORT`: the room on that port. (`CONN_LIVE_PORT` with `CONN_LIVE_TOKEN` and no runtime
   file still works: the `dev` command.)
2. `--dir <session>` or `CONN_LIVE_DIR`: the live room serving that folder, whatever its port.
3. The working directory is inside a live room's session folder: that room (the deepest).
4. The working directory is **bound** to a session folder: the room serving it. `conn-live start <dir>` binds the
   directory it was started from, unless that directory is already bound to another room that is still running (a
   test room never steals the real room's director; it prints how to target it). `conn-live use <dir|port>` binds
   explicitly, `conn-live use` prints where commands go and why, `conn-live use --clear` unbinds. If the bound room
   is not running: "This folder is bound to the room <dir>, which is not running. Not switching to another room on my
   own ...".
5. Otherwise exactly one live room is used; several is an error listing them (port, folder, start time) and the ways
   to choose; none is "No conn-live room is running".

**An agent's calls carry their session (B292).** Each command finds its room anew, so a call an agent meant for a room
that just ended landed in the next room on the same port (Test 9, 20:20:39: Alpha's restart from slide 5, meant for
Test 8). A room's **session stamp** is its session folder's (`s-` and 12 hex of the folder's sha1: the same across
restarts of that room, different for every other room); it is in `room.status`, `/api/status` (`session`) and the
runtime file. The CLI keeps, per agent session (`CLAUDE_CODE_SESSION_ID`: one folder of pins each, so a second
session attaching as the same agent never replaces the first one's) and per agent (its participant id, found by its
id, name or any alias), the room it attached to (`<runtime>/agents/<session>/<id>.json`), and every `POST /api/do/*`
it makes as that agent carries `x-conn-session: <stamp>` (and `x-conn-session-dir`, the folder URI-encoded). It
attaches (re-pins) on `conn-live watch --as <id>`, on `settings.set` marking itself `attached: true`, on a folder the
caller names (`--dir` / `CONN_LIVE_DIR`; never the CLI's own cached lookup, so an MCP process never re-pins on its
own), and on an explicit `--session <stamp>` (or `CONN_LIVE_SESSION`). A call stamped for another session is refused
with **409** before anything counts it (not even the director's presence) and nothing happens: "<action> was sent for
the room in <folder>, not for this room (...): it was not applied ... attach to it first (conn-live watch --as <id>,
or pass --dir <folder>)". The feed keeps one ACTION line, "<action> refused: sent for another session (...)", with
neither the call's arguments nor its reason (they belong to the other room). Reads (`readonly` actions) are never
refused. Compatible with every caller today: no stamp (the director's own commands, an agent that never attached, a
new agent session, the app, the voices, remote agents) is accepted as before.

A room is live when its `~/.conn-live/port-<n>.json` pid is alive and `GET /api/status` on that port answers with
the same session folder (a reused pid or port does not count). Bindings: `~/.conn-live/bindings.json`
`{ "<cwd realpath>": { dir, at } }`, mode 0600. A long-running command (`transcript -f`, `watch`, `mcp`) stays with the
folder it first resolved to: after a restart it finds that room again, never another one. `current.json` is still
written for older tools but no director command reads it.

### Agent layout changes that hide something are suggestions (dogfood #9)

The director's `layout focus` hid the chat the human was using. An agent `view.*` change now applies directly only
when it hides nothing the human can see. A change that would hide a visible region (the stage or the panel going
from `open`/`full` to `hidden`: the `talk`, `focus` and `review` presets, or a patch) becomes a **proposal** (SSE
`view-proposal`, 30 s) carrying `hides: ["stage"|"panel"]`, so the app says what it would hide: "Claude suggests the
focus layout (hides the chat) · Apply".
- Exception: the human asked for it. Their last turn (speech or chat, within 30 s) asked to show, open, pull up, go
  to, focus, hide, close or go full screen: the #6 rule, now for every agent, not only the voice. An asked change
  applies at once (an agent's still carries an undo token).
- The 20 s "human wins" rule applies on top. Opening a region, focusing an artifact and switching the panel tab are
  never disruptive.

### Focus is by name (dogfood #22)

The voice called `set_view({ focus: "files", highlight: "q1-approach.md:The principle" })` to open a doc and got the
file list. The voice tool `set_view` now takes `artifact` (an artifact name; fuzzy: "q1 approach" finds
`q1-approach.md`) and `panel` (`chat|transcript|telemetry|files`: the side panel's tabs; `files` is the file list,
never a doc) instead of one `focus` string. `view.set` / `view.focus` keep `focus` / `target` and resolve it the same
way for every caller: an exact artifact name wins; then `files` (or `file`, `doc`, `docs`, `document`, `artifact`)
with an artifact named in `highlight` ("q1-approach.md:The principle", "q1-approach.md") or in the reason focuses
that artifact (the highlight keeps what follows the name); then a panel tab name is that tab; then a loose artifact
match (without the extension, letters and digits only, or a unique partial name). Anything else is a 404 listing
the artifact names and the tabs. The voice's "Right now" context lists the artifact names.

### Boards fit the pane (dogfood #8)

After every board write that is not this tab's own save (an agent, the server, another tab), the app fits the scene
to the stage pane, even if the human zoomed or panned before; the human's own drawing never refits, and a write
that lands while the human is mid-gesture (pointer down) waits for the pointer to lift. The fit zooms in as well as
out (a board redrawn smaller grows back), filling about 88% of the pane, never past 125%, below the floating toolbar. Directors draw to the pane's aspect: in `work` with the panel open the stage is narrow and
tall (stack sections vertically, at most two columns), in `focus` it is wide; `conn-live status` shows the layout.

### v1.2 review fixes (Codex r1)

- Room targeting: when the working directory is inside a session folder whose room does not answer, the command is
  refused; it never falls through to another live room. A dev target (port and token from the environment, no
  runtime file) stays that target for every lookup in the process.
- `agenda.add_items` and the auto-agenda path deduplicate inside the agenda transaction, so a click and a director
  add racing land the question once. An add with nothing new writes nothing.
- A proposal with more than 60 new questions gets "Add 1-60", "Add 61-..." buttons (one call takes at most 60).
- `view.set` takes `panel` (chat, transcript, telemetry, files, settings): that tab opens, beside a focused artifact,
  and a full-screen stage is demoted so it shows. The voice's `set_view` panel maps to it; only the old shape
  (panel "files" with a doc name in highlight) still means the doc.
- An ask only authorizes a layout change when it is not negated ("don't hide the chat", "keep", "leave") and the
  human has not changed the view since saying it.
- A finished reading job drops its picture bytes.

## v1.2 gaps (binding; supersedes anything above that conflicts)

Six gaps found after the record shipped. Each rule below is tested.

**1. Unsaved doc edits survive a reload.** The app keeps the human's draft of a doc in `localStorage`, one record per
room and doc: key `conn-live:draft:<room>:<artifact id>`, value `{ v: 1, room, id, base, text, orig, at, rev }` where
`room` is the session folder, `base` the version the edit started from, `orig` a hash of that version's text and `at`
the time of the last keystroke (written at most every 400 ms, and at once on `pagehide`). On load, a doc with a stored
draft opens in the editor with a banner: "Restored your unsaved edit from 14:32, based on v7" (Discard drops it). If
the doc moved past `base` meanwhile, the editor shows the existing conflict banner (view diff / take theirs / keep
mine). The draft is removed on save, Cancel, Discard and Take theirs; a draft whose text equals its base (`orig`) is
not restored. A tab removes only the revision (`rev`) it stored or restored itself, so a tab that lost control cannot
drop the draft the new controlling tab stored since; a tab without control stores nothing. Drafts older than 14 days
are pruned on load. Observer tabs keep a stored draft but do not open it.

**2. Live caption cost is counted.** The captions session's usage is reported by the app and lands in
`state.counters` and `cost_usd`:
- `POST /api/captions/usage` `{ session, model, items?: [{ item_id, usage }], streamed_s? }` (app: controller lease;
  no transcript text is ever sent). `items` are the `usage` objects of the session's
  `conversation.item.input_audio_transcription.completed` events, including empty ones (a committed silence is billed
  too); deduplicated by `item_id`. `streamed_s` is sent once when the session closes: the seconds the mic streamed to
  it. For a model billed by duration the server adds the part no item reported (the audio after the last commit),
  so the total equals the time streamed; an item report that arrives after the close is offset against that part,
  never billed twice. A session that reported token usage gets no per-second remainder. The report is accepted with
  the controller lease or for a session the server minted (the tab that just lost control still sends its last one).
- Pricing (OpenAI list prices, developers.openai.com/api/docs/pricing, checked 2026-12-07), per minute of audio:
  `gpt-live-transcribe` $0.017, `gpt-realtime-whisper` $0.017, `gpt-transcribe` $0.0045, `gpt-4o-transcribe` $0.006,
  `gpt-4o-mini-transcribe` $0.003, `whisper-1` $0.006. Usage of type `tokens` is priced per 1M tokens:
  `gpt-4o-transcribe` $2.50 in / $10 out, `gpt-4o-mini-transcribe` $1.25 in / $5 out. An unknown model is priced at
  $0.017 per minute (the dearest, so an estimate never undercounts).
- Counters: `captions_seconds`, `captions_usd`, plus the voice session's own input transcription (the `usage` on its
  `input_audio_transcription.completed`, priced the same way): `transcription_seconds`, `transcription_usd`. Both add
  to `cost_usd`.
- Each report emits one `RT` event `captions 12.4s ~$0.0035 (total ~$0.41)` with `data: { captions: true, model,
  seconds, cost_usd, totals }` (never a `usage` key, so it is not counted as a voice response). The telemetry Usage
  view shows a "live captions" row from the newest `totals`.

**3. Observer tabs see the human's live words.** The controlling tab relays the caption line while the human talks:
`POST /api/captions/live` `{ turn, text, end? }` (controller lease; `text` up to 1,000 characters), sent at most every
250 ms and only when the text changed, plus one `end: true` when the turn closes. The server pushes SSE
`caption { turn, who, text, end? }` to every tab and nothing else: no event, no `events.jsonl` line, no snapshot, no
record. At most 10 frames per second are accepted (more get 429). Observers show it as the human's interim caption;
the `STT` event (the voice session's final transcript) replaces it and stays the record. An observer also shows each
voice's `SAY` line as a finished caption. A turn that ends without an `STT` within 4 s is cleared.
`/api/captions/live` and `/api/captions/usage` are transport endpoints, not actions (like `/api/rt`): every action is
logged to `events.jsonl`, and interim words must never be.

**4. Restoring a version moves comments back.** Comments stay anchored by quote. On every new version of a doc that
has comments, each open comment is re-checked: `seen_in` is the last version its quote was found in, `outdated_since`
the first version it was missing from (cleared when it is found again). `artifact.restore` returns
`comments: { reattached: [ids], outdated: [ids] }`: comments whose quote is back in the restored text are active
again; ones still missing stay outdated. SSE `comments` is pushed when any comment changed state. The app's toast
says "Restored v3 as v9 · 2 comments back on the text". The outdated note reads "this passage changed in v<n>".

**5. Boards are versioned, by editing burst.** A board (`*.excalidraw`) still gets a new version number on every save
(that is what `base_version` checks). Its history keeps one snapshot per editing burst: a burst ends after 30 s
without a save, when a different writer saves, after 5 minutes of continuous editing, on a write with a `reason`
(agents, restores), and when the server stops. The kept snapshot is the burst's last version, so kept numbers have
gaps (v3, v41, v57). `artifact.history` lists the kept versions and, if the current one is not kept yet, it as the
last entry with `live: true`. `artifact.read`, `artifact.restore` work on any listed version (`artifact.diff` stays
text-only). A board restore writes a scene that wins every editor's merge: each restored element gets a version above
both its old and its current one, and elements added since come back as deleted. The board has a History button
that opens the same history drawer as docs; picking a version previews it read-only with Restore.

**6. Edit never overwrites a newer agent version.** Edit loads text and version together (`artifact.read`) and saves
with that version as `base_version`; an agent write in between makes the save a 409 and the editor shows the conflict
banner. Verified in a browser (the rendered text loading late while the SSE version ran ahead, the read answered late
with an agent write in between, the save sent late with an agent write in between: each time the agent's version
stood and the editor showed the conflict); the read/save protocol has a regression test.

## v1.2 voice: cancels, steers that arrive in time, choices after listening, the director aloud (from the H2 dogfood room)

Binding; supersedes anything above that conflicts. Dogfood rows #2, #12, #13, #16 and the director's spoken lines.

**The active response (#2).** Each voice session tracks its response as the realtime server sees it: pending from the
app's `response.create` (sent with an `event_id`) until `response.created`, active until `response.done`. A
`response.cancel` always names the active `response_id`, is sent at most once, and is never sent once `response.done`
arrived. A cancel asked for while a create is pending is sent when that response is created (within 2 s; never to a
later, unrelated response). On the human's barge-in the host's response is cancelled by the realtime server itself
(`interrupt_response: true`): the app no longer sends its own cancel then, and only backs it up if the same response is
still active and uncancelled 600 ms later. Other voices, Stop, the floor timeout and End cancel explicitly. A realtime
error `response_cancel_not_active` (or "Cancellation failed: no active response found") is benign: logged as `RT`
`cancel not needed` with `data.benign`, never as `ERROR`. In the H2 room 51 of 52 ERROR events were this.

**Steers that arrive in time (#16).** A steer's inject carries `steer: true`.
- *Absorb:* a response sees every item acked before it starts, so on `response.created` the app drops the queued
  requests of that voice that came from steers (any `respond`), nudges, replies and stall/pre-emption requests acked
  before it. A `now` steer that lands while the human talks rides on the answer to that turn; it never adds a second
  response. A steer acked after a response started still gets its own (that is what `now` means).
- *Pre-empt:* when a steer is acked, or a whisper's `session.update` is sent, and the voice's active response has no
  audio yet (`output_audio_buffer.started` not seen), no function call, is under 2.5 s old, and nothing is playing,
  the app cancels it and asks for a new one, which sees the steer. If the app's own create is still pending, the
  pre-emption is applied when that response is created (within 2 s). A whisper superseded by a later context refresh
  still counts as landed once any `session.update` carrying it reaches the voice. The human hears nothing of the replaced reply. The app
  reports `conn.preempt { response_id, why: steer|whisper|hold, inject }` on `/api/rt`; the server logs `PREEMPT`, does
  not log that cancel as `BARGE`, and the record leaves the replaced reply out (followers get it with `removed: true`).
- *Whisper at once:* `room.whisper` pushes SSE `context` immediately (other context changes keep the 1.2 s debounce).
- *Hold:* `room.hold { seconds?: 0.5..5 (default 3), note? }` (CLI `conn-live hold [s]`) pushes SSE `hold { ms }`. The
  controlling tab turns the host's auto-response off; a reply nobody has heard yet is stopped (pre-empted, why `hold`);
  the human's next turn queues a `reply` that waits. The hold ends when a steer or whisper lands on the host (reported
  `conn.hold { state: off, why: steer, waited_ms }`) or when the time runs out (`why: expired`); then the reply starts.
  A reply already playing is not stopped (`conn.hold { state: late }`). Only tool continuations and the goodbye start
  during a hold. Server events: `HOLD`.
- Every landed steer is reported `conn.steer { inject, how: preempted|ahead|next|now, whisper, respond }`
  (`ahead`: before the reply to the human's turn; `next`: the voice was already speaking). Server: `RT` with
  `data.steer`.
- *Measured* (see "Latency" below).

**Choices after listening (#13).** A voice's `choices.show` (`show_choices`) is refused with
`{ ok: false, refused: true, why, note }` (HTTP 200, a `GUARD` event on the feed) unless: the human's last turn (within
90 s) asks for options or frames, or says they are stuck (shown at once; one ask opens one card, so it does not carry
over to the next question); otherwise it must not end mid-thought (a
trailing comma, "..." or a dangling "and", "so", "well", "like" ... refuses with `why: mid-thought`), and the human must
have had two turns (speech or chat) on the current agenda item, or one that states what they are after (`why: listen`
otherwise). An item becoming `now` starts the count. A voice tool call waits up to 2 s for the transcript of a turn that
just ended, and the app flushes its forwarded events before every tool call, so the guard reads the turn that caused
the call. The director's `choices.show` is never held back. With `transcription.enabled: false` the server cannot hear
the turns and does not refuse (the persona rule is the guard). Persona rule 20 and the tool description say the same.

**The human's framing overrides keep-out rules (#12).** Persona hard rule 19: keep-out rules in the brief limit what the
voice raises unprompted; when the human raises it, it is in. The brief in the instructions is preceded by the
one-line reminder `(Keep-out rules here limit what you raise unprompted; <human>'s own framing overrides them.)`.

**The director aloud.** `room.say` stays the one way, and it is rare (skill: a wrong fact the human is building on, a
handoff that matters landing, or a direct question the voice cannot answer).
- The voice gets the line once, from the server (`[DIRECTOR said aloud] ...`, `respond: no`, every voice); the app no
  longer injects a second copy when the clip plays. Persona: never repeat or paraphrase it.
- While the clip plays the floor is the director's: the host's auto-response is off, nothing else starts, the caption
  line carries the director's avatar and "<name>, aloud", and the orb's label shows the avatar and "<name> is speaking".
  The human speaking (barge-in) or Stop cuts the clip at once.
- The app reports each clip's fate: `conn.clip { url, status: played|cut|dropped, heard_ms }`; the server logs `CLIP`.
  The record shows the line as "<name> (aloud)", marked `(cut off)` when cut, and leaves it out when it never played
  (dropped by Stop or End before it started). A clip whose audio fails to load or play is `dropped` when nothing was
  heard (under 0.3 s) and `cut` otherwise, never `played`.

**Latency.**
Measured with the real realtime API (`npm run test:voice`, 7 Dec 2026, two runs): a steer sent 3 ms after the voice's
`response.created` for the human's turn was acked and the unheard reply pre-empted in the browser 141 to 142 ms later;
the replacement response was created 471 ms after the steer, the replaced reply played no audio, and the voice's
first sentence used the steer ("Quick note: ..."). Before v1.2 the same steer reached the voice only after the reply it
missed: in the H2 room a `now` steer that arrived while the voice was replying reached speech after a median 11.4 s
(n = 11, the rest of the reply plus a second reply that often repeated it), and a `no` steer waited for the human's next
turn. A whisper's context push went from a 1.2 s debounce to immediate (test: under 300 ms from the call, including the
HTTP round trip). The cost of a pre-emption is one regenerated reply start (about 0.3 s to the new `response.created`).

## v1.2 integration fixes (Codex review of the merged branch)

Binding; supersedes anything above that conflicts. Each rule is tested.

**Agenda items can be reworded.** `agenda.set_item` takes `text` (up to 400 characters, whitespace collapsed, not
empty) alongside or instead of `status` / `outcome`: the human (the app) and agents (the director, roster agents) may
reword an item, a voice may not (403: it adds or parks items instead; its `set_agenda_item` tool has no `text`; v1.15: the host voice may). It is
revision-checked like every agenda write (`expected_rev`, 409 with the current items when stale); a text-only edit
that changes nothing writes nothing. It is logged as `AGENDA` with `data.reworded` (the old text) and, when only the
text changed, `data.text_only: true`; the record shows one note, "Agenda: reworded 3. old => new", and a text-only
edit opens or closes no chapter. `room.status` carries `agenda_rev`. There are no agenda groups: two image questions
that are one are merged by rewording one and parking the other. The `VISION` line and the director skill say exactly
this.

**Observer captions follow what was heard.** An observer tab shows `STT` and `SAY` lines as before, except a reply a
steer or whisper pre-empted: a `PREEMPT` naming its `response_id` withdraws a caption already shown for it, and every
later `SAY` of that response is ignored (the `PREEMPT` and the `SAY` can arrive in either order). The controlling tab
does the same with the late transcript deltas of a response it pre-empted, and the pre-emption removes that
response's caption even when its transcript had already completed. New lines are shown only by an observer tab and
only from fresh events (under 30 s old), but corrections (a withdrawal, a `cut`, a `dropped`) always apply to a line
already shown: after an SSE outage's replay, and in a tab that took control while the outgoing tab's late clip fate
arrives. Neither tab shows a line the record leaves out.

**Aloud lines are captioned when their audio starts.** The controlling tab reports `conn.clip { url, status: started }`
when the clip's audio actually begins (the audio element's `playing` event, once), then its one final fate (`played`,
`cut`, `dropped`). The server logs `CLIP started` with `data.text` (the line, from its `VOICE` event) under the speaker
who said it (`room.say`'s caller, so a roster agent with its own voice is itself, not the director); every `CLIP` is
emitted by that speaker. Observer tabs caption the line, with the speaker's avatar and "<name>, aloud", on `CLIP
started`, mark it "(cut off)" on `cut`, and withdraw it on `dropped`; a `VOICE` event alone shows nothing (the clip may
never play). A clip has one fate: a later one is ignored by the server and by observers, and a `started` that arrives
after the fate shows nothing. A clip stopped before its audio started is `dropped`, not `cut`. The controlling tab's
own caption takes the same marks.

**Clips are finalized on teardown and handover.** Pause, a lost connection, a renewal, End and a handover to another
tab all report the fate of every clip the tab holds before it lets go: the one playing is `cut` (or `dropped` if its
audio had not started), each queued one `dropped`. The floor timeout cuts a clip the same way. Clip fates are sent on
their own (not in a session's batch), in order, and `/api/rt` accepts a batch without the lease when it holds only
final fates (`played`, `cut`, `dropped`) of clips the server issued that have no fate yet: the tab that just lost
control still reports what it was playing, like the captions usage report. Anything else without the lease is 409.
A renewal waits while a clip plays.

## v1.3 remote agents (design: docs/design/remote-agents.md)

Binding; supersedes anything above that conflicts. Agents on other machines (a bot on a Linux box, a hosted OpenClaw,
Hermes or Delta harness agent, this laptop running jobs for a hosted room later) join the room as roster agents with
runtime `remote`. Each rule below is tested.

**Config.**
- `scope: "work" | "personal"` (default `work`). Not settable through `settings.set` (config.json only, read at start):
  no agent, and no click, can widen a room's scope while it runs.
- `remote: { enabled: true, runtimes_allowed: ["claude-code", "codex"], listen: null, port: null, lease_s: 60,
  claim_timeout_s: 600 }`. Not settable through `settings.set` either.
- **Scope guard.** Grok is never connected to work data (the owner's standing rule). In a work room, `grok` in
  `runtimes_allowed`, `brain.runtime` or `remote.runtimes_allowed` is a config error; a remote agent whose runtime, model
  or vendor names Grok or xAI (`/grok|xai|x\.ai/i`) is refused at mint, at hello and at every claim, with
  `403 This is a work room: Grok is never connected to work data. Use a personal room (scope: "personal").` A work room
  also refuses a remote runtime that is not in `remote.runtimes_allowed`. A personal room allows any runtime, and may
  list the local `grok` adapter (experimental, read-only flags, never in the default list) in `runtimes_allowed`.

**Agents are minted by the human.** `agents.mint { name, runtime, color?, avatar?, scope? }` (human only: the app
channel; the CLI and MCP get 403, so no agent creates another) returns the token once, with a ready `join` command.
`scope` is a list of grants: `context` (work items carry the room's memory, agenda, recent record and the doc in
question) and `docs` (the agent may deliver a doc artifact); default both. The record lives in `agents.json` in the
session folder (mode 0600, through the store): `{ id, name, color, avatar, runtime, scope, status: active|paused|revoked,
token_sha256, token_hint, created, ... }`. The token (`flagt_` + 32 random bytes, base64url) is never stored, logged,
pushed or returned again; lookups compare SHA-256 hashes. `agents.pause { id, paused }` stops new claims (running work
may finish); `agents.revoke { id }` kills the token at once, voids its claims and fails its open tasks. `agents.list`
returns every agent with presence (no hashes). A minted agent joins the roster as `{ id, kind: "agent", mode: "job",
runtime: "remote", remote: { runtime, status } }` (config.json is not written), so avatars, the presence stack, task
chips, @mentions and the voice's participant list treat it like any roster agent. A config.json participant cannot
declare runtime `remote`. Up to 20 agents per room.

**Work reaches a remote agent the same ways it reaches a local one**: `task.create { to }` (voice `handoff`), the
voice's `ask_agent`, `agent.ask { agent }`, an `@Name` chat mention, a comment ask addressed to it. Each becomes a task
addressed to that agent (`remote: true`), queued until the agent claims it. There is no fallback to a local job: the
human chose who reads it. A paused agent is refused (423); an agent the scope guard refuses is refused (403). A task
nobody claims within `claim_timeout_s` fails ("<name> did not pick it up").

**The agent protocol** (HTTP+JSON, outbound from the agent; every call carries `Authorization: Bearer <agent token>`;
never the session token, the lease or an Origin):

| Call | Body | Returns |
|---|---|---|
| `GET /api/agents/me` | | `{ agent, room: { title, scope, status }, limits }` |
| `POST /api/agents/hello` | `{ runtime, model?, vendor?, client?, version?, host? }` | same as `me`; the scope guard runs here. `runtime` must equal the minted one (409) |
| `GET /api/agents/work?wait=25` | | `{ items: [{ task, ask, from, kind, created }] }` (tasks addressed to this agent, queued); long-polls up to 30 s; `{ paused: true }` / `{ ended: true }` |
| `POST /api/agents/claim` | `{ task }` | `{ claim, lease_ms, expires_at, work }`: `work` = `{ task, ask, from, kind, expects, room, context?, prompt, limits }` |
| `POST /api/agents/renew` | `{ claim }` | `{ expires_at }` |
| `POST /api/agents/steps` | `{ claim, steps: [{ label, tool? }] }` (1-20) | `{ ok }`: shown as job steps on the task's chat message and the feed |
| `POST /api/agents/result` | `{ claim, text, doc?: { name, content, base_version? } }` | `{ task, artifact? }`: delivers the task; idempotent per claim |
| `POST /api/agents/fail` | `{ claim, error }` | `{ task }`: the task fails |
| `POST /api/agents/release` | `{ claim }` | `{ task }`: back to the queue (shutdown) |

- `hello` is required once per server run before `claim` (428 otherwise). A claim is a random id held in server memory
  only; it is never written to tasks.jsonl, events or SSE. The lease is `remote.lease_s` (default 60 s); `renew`
  extends it. A lease that runs out puts the task back in the queue (`queued`, owner cleared, `AGENT` event); the third
  lost lease fails it. Every transition runs in the task's serial section and re-checks the claim (task `working`,
  owned by this agent, claim current), so a late result after expiry, a revoke, a director delivery or a re-claim is a
  409 and work is never delivered twice. A replayed result for the same claim returns the first answer
  (`duplicate: true`). After a server restart, open remote tasks go back to the queue (the agent still holds the work).
- A doc result needs the `docs` grant (403 otherwise), a text name (`.md .txt .mmd .csv`, validated like every artifact
  name) and is written as the agent with the usual rules (409 over a doc the human wrote last unless `base_version`).
- **Caps and limits.** Request bodies 256 KB; result text 20,000 characters; doc 200 KB; step labels 300 characters,
  20 per call, 200 per task; error 2,000; hello fields 100. Per agent: 300 calls a minute, 5 step calls a second, 2
  open long-polls, 2 claims at once (429 with `retry_after`). 30 bad tokens a minute from one address get 429.
- **What an agent can never do.** The agent token is refused everywhere outside `/api/agents/*` (401 on `/api/do`,
  `/api/tool`, `/api/rt`, uploads, artifact PUT). The CLI and MCP cannot act as a remote agent (`by` = a remote id is
  403). The protocol has no verb to act as the human, approve or accept anything, create a task, ask another agent,
  steer, speak or change the view: delegation stays the human's act. Work items say so and invite the agent to propose
  a hand-off in its answer. No key, session token or lease is ever in a work item.
- **Network.** The main listener stays on 127.0.0.1. `/api/agents/*` there skips the `Host` check (the token is the
  credential) and refuses any request with an `Origin` (browsers). Opt in to remote machines with
  `remote.listen: "tailscale"` (this machine's Tailscale IPv4, found in the network interfaces; 100.64.0.0/10) or an
  explicit local IP, or `conn-live start --agents-listen <tailscale|ip>`; wildcards (`0.0.0.0`, `::`) are refused. That
  second listener (`remote.port`, default room port + 1) serves only `/api/agents/*` (everything else 404, no UI, no
  page carrying the session token). `tailscale serve` can front it instead (HTTPS on the tailnet name).
- **Presence.** An agent is `connected` while a long-poll is open or it called within the last 40 s. SSE
  `agents { agents }` (and the snapshot's `agents`) carries `{ id, name, color, avatar, runtime, scope, status,
  connected, last_seen, working: { task, ask, step?, lease_until } | null, client?, token_hint, refused? }`.
  Events: `AGENT` (minted, connected, offline, claimed, lease lost, released, failed, paused, resumed, revoked, refused).
- **UI.** Settings > Agents lists agents with presence (connected, working on tN, last seen) and Pause / Resume /
  Revoke; "Add an agent" mints (name, runtime, colour, letter, grants) and shows the token once with the join command
  and where agents connect. The room's scope is shown read-only. Remote agents appear in the presence stack (busy while
  working, faded when offline) and in task chips like local ones.
- **Reference client.** `conn-live agent join <room-url> --token-file <path> --runtime <claude-code|codex|hermes|grok>
  [--model m] [--cwd dir] [--timeout s]`: outbound only, reads the token from a file that must not be readable by
  group or others, never prints it or passes it to a child, says hello, long-polls, claims, runs the work with the local
  read-only adapter (`server/runtimes.mjs`, scrubbed environment), renews at a third of the lease, streams steps,
  posts the result (a `<doc name="x.md">...</doc>` block in the answer becomes the doc), and reconnects with
  exponential backoff (1 s to 30 s, jittered). It exits on 401 (revoked) and when the room ends; SIGINT releases its
  claim.

## v1.3 phone and tailnet (binding; supersedes anything above that conflicts)

Goal: the room runs on the laptop (server, jobs, director), and a phone on the same tailnet joins it: talks, reads,
takes the microphone and gives it back. Phase 1 is tailnet-only; nothing here exposes the room to the public internet.
Phase 2 (the room server on the House, the laptop as its runner) is a design, not code: docs/design/hosted-room.md.

**Serving to the tailnet.**
- `conn-live start <dir> --tailnet [--tailnet-port 443]`, or `config.json` `tailnet: { enabled: true, https_port: 443 }`
  (default `{ enabled: false, https_port: 443 }`; `--no-tailnet` overrides the config). `tailnet` is not settable from
  the app (`settings.set` ignores it).
- The room keeps its loopback listener (`127.0.0.1:<port>`, unchanged). With the tailnet on, the server opens a second
  listener, the **tailnet listener**, on `127.0.0.1:<a free port>`; every request that arrives there is remote.
- The mapping is `tailscale serve --https=<https_port> --yes http://127.0.0.1:<tailnet listener>`, run in the
  **foreground** as a child of the server (never `--bg`, never `funnel`, never `serve reset`). tailscaled removes a
  foreground mapping when that CLI exits, and a shell watchdog stops the CLI when the server's end of its stdin pipe
  closes, so a stop, a crash and a SIGKILL of the room all take the mapping down.
- Before: `tailscale status --json` must say `Running` with a `*.ts.net` MagicDNS name, and `tailscale serve status
  --json` must have no mapping on that HTTPS port (background or any foreground session). Any mapping there refuses
  the start, naming it ("does not overwrite a mapping it did not make"). The start succeeds once `serve status` shows
  our mapping (within 15 s); if tailscale says Serve or HTTPS is not enabled for the tailnet, the start fails at once
  with the enable link. A failed start closes both listeners and leaves serve status as it was.
- On stop the CLI child is stopped first (no phone reaches a room that is shutting down), then `serve status` is read
  again: back to exactly the before-state prints "removed"; anything else prints the state and the
  `tailscale serve --https=<port> off` command (the server never runs it). If the CLI child dies while the room runs,
  an `ERROR` event says phones cannot reach the room.
- The binary is `tailscale` on PATH, or `$CONN_LIVE_TAILSCALE` (tests use a fake).
- Printed at start: the URL `https://<machine>.<tailnet>.ts.net[:port]/`, a QR code of a pairing link (below; valid
  once, 5 minutes) drawn black on white in a TTY, and its 8-letter code. `/api/config`, the SSE snapshot and
  `device.list` carry `tailnet: { url } | null`; the runtime file carries `tailnet`.

**The tailnet boundary** (the loopback listener's rules are unchanged).
- `Host` must be the room's ts.net host (`<name>` for 443, `<name>:<port>` otherwise), or the tailnet listener's own
  `127.0.0.1:<port>` with `X-Forwarded-Host` equal to it; else 421. `Origin`, when sent, must be exactly
  `https://<host>`; else 403. The loopback listener refuses the ts.net origin and host as before.
- Every request needs a paired device's cookie or the session token (`x-conn-token` / Bearer); else 401. Open
  without either: `GET /pair` and `GET /` (the pair page, 200 and 401), `POST /api/pair`, and what "Add to Home
  Screen" fetches (`/manifest.webmanifest`, `/icon-192.png`, `/icon-512.png`, `/apple-touch-icon.png`, `/icon.svg`).
- A device-authenticated request that changes anything (not GET/HEAD/OPTIONS) must carry that exact `Origin`; else
  403. So a device always acts on the app channel (the human, or a voice through `/api/tool`); the session token over
  the tailnet keeps its CLI meaning (an agent), which is the seam phase 2 uses.
- The page served on the tailnet never contains the session token: `window.__CONN_LIVE__ = { token: null, remote:
  true, device: { id, name } }`. On the loopback listener it is `{ token }` plus the meta tag, as before.
- What a paired device may not do: any `device.*` change (403: "on the laptop"), and `settings.set` patches that widen
  what the room's jobs on the laptop can reach: `search_roots`, `memory_roots`, `playbook`, `runtimes_allowed`,
  `port`, `tailnet`, and any `brain` field except `model` (403, nothing written). Everything else the human can do in a
  browser tab, a paired phone can do.

**Pairing.**
- `device.pair {}` (the human, app channel; `control: false`, so a watching laptop tab can make one) returns
  `{ url: "https://<host>/pair#p=<secret>", code: "ABCD-EFGH", expires_at, svg }`: `secret` is 32 random bytes
  (base64url) in the URL fragment, so it never reaches a server log or a Referer; `code` is 8 characters from a
  32-letter alphabet without 0/O/1/I; `svg` is the QR of `url` (server-side, zero dependencies). One pairing is open
  at a time (a new one cancels the last); it lasts 5 minutes and works once. 409 when the room is not on the tailnet.
  The `ACTION` event keeps only `expires_at` of the result (`redact`): the secret and code are never logged.
- `POST /api/pair { secret | code, name? }` (tailnet listener only; `Origin` must be the room's) exchanges it: 200
  `{ ok, device: { id, name } }` with `Set-Cookie: __Host-fermi-<room>=<token>; Path=/; Secure; HttpOnly;
  SameSite=Lax; Max-Age=2592000`. `<room>` is the first 12 hex of sha256(session folder), so two rooms on one machine
  never share or overwrite a cookie. A wrong, used or replayed secret or code: 401; an expired one: 410 (and it is
  used up). Ten failures in ten minutes lock pairing for everyone until the oldest ages out: 429. The device name comes
  from `name` or the user agent ("iPhone", "Android phone").
- Device tokens are 32 random bytes, stored only as sha256 in `$CONN_LIVE_HOME/devices/<room>.json` (mode 0600),
  never in the session folder. A device unused for 30 days expires; `last_seen` is written at most once a minute.
- Events: `DEVICE paired <name> (<id>)`, `DEVICE revoked <name> (<id>)`. SSE `devices { devices, paired? | revoked? }`.
- `device.list {}` (read-only) -> `{ devices: [{ id, name, created, last_seen }], tailnet, pairing_open, current? }`
  (`current`: the calling device's id).
- `device.revoke { id }` (human; `control: false`): the token stops working at once, the device's open event streams
  are closed, and if it held the room the lease is dropped (SSE `control { tab: null }`). 404 for an unknown id.
- The pair page (`GET /pair`, and `GET /` for an unpaired device) is self-contained (no app bundle, a nonce CSP,
  `frame-ancestors 'none'`): with `#p=<secret>` it removes the fragment from the address bar and history, pairs at
  once and opens `/`; otherwise it asks for the code (large field, uppercase, the hyphen optional). A paired device
  asking for `/pair` is sent to `/`.

**Control across devices.** The phone and the laptop tab are tabs like any other (decision 12): one lease.
- The phone takes the room with `room.take_control` + join, in the same tap (the laptop tab gets SSE `control`, hangs
  up and watches). A lease minted by a device remembers it (`lease.device`), for revocation.
- `room.release_control {}` (human, app channel, with the lease; new): this tab gives the room up. Nobody holds it;
  the tab that held it before the last take-over, if it still has an open stream, is offered it back: SSE `control
  { tab: null, released, offer: <tab> }`. The offered tab rejoins on its own (it had the microphone already) and shows
  "Your phone gave the room back" with a Join button if the browser blocks that. Jobs, the director and background
  work never depend on which tab holds the room.

**The phone room (app).** A viewport narrower than 640 CSS px gets the phone layout; the layout state there is local
(opening a sheet on the phone never moves the laptop's view).
- One screen, one hand: the top bar is the room title, the current agenda item (tap: the agenda sheet) and a menu
  (Settings); the middle is the orb, its status line and the last caption lines; the bottom bar holds Chat (with an
  unread count), the microphone (a 72 px round button: join, mute, unmute), the stage (with the number of docs) and
  End. Watching (another tab has the room): a "Take over here" button above the bar.
- Chat and Transcript are a bottom sheet (tabs, drag handle, close); the stage is a full-screen sheet with the doc
  reader (one artifact at a time, a chip row to switch, picked locally). When an agent puts something on the stage the
  phone shows a chip "<name> opened <doc>" that opens the sheet.
- Safe areas (`env(safe-area-inset-*)`, `viewport-fit=cover`), `100dvh`, no horizontal scroll (checked at 360 and 390
  px), every target at least 44 px, inputs at 16 px (no iOS zoom).
- Settings on the phone: Appearance, Captions, the voice's name and voice, and "This phone" (its name, "Give the room
  back", "Forget this phone" is done from the laptop). Settings > Devices on the laptop lists paired devices with
  Remove, and "Join from phone" (also in the top bar while the room is on the tailnet) opens the QR with its code and
  a countdown; it closes itself when the phone pairs.
- PWA: `manifest.webmanifest` (standalone, the orb icon at 192/512, a 180 px apple-touch-icon, theme colour), so it can
  be added to the home screen. iOS gives a home-screen app its own cookie jar: the first launch shows the pair page;
  type the code from "Join from phone" there.

**Mobile audio.**
- Unlock on the first tap: the first touch anywhere (and every Join) resumes the AudioContext, plays a silent buffer
  through it, and primes the director's clip element and the host voice's element with a silent play, so later clips
  and the voice can start without a gesture (iOS and Android Chrome block audio that was never started from a tap).
- Microphone: `getUserMedia` is asked on Join, never on load. Its errors are said in plain words under the orb:
  blocked (NotAllowedError: where to allow it on iPhone and in Chrome, then press Join), none found, busy in another
  app (a phone call), or no `mediaDevices` at all (not a secure page: open the https ts.net address). The page is a
  secure context (HTTPS on ts.net), which mobile browsers require for the microphone.
- iOS: the app does not set `navigator.audioSession`; WebKit switches to play-and-record itself while the microphone
  is captured, and back after. WebRTC audio plays through a detached `<audio autoplay>` element primed by the unlock.
- Screen wake lock (`navigator.wakeLock`) while the call is live, re-taken when the page becomes visible again;
  released when the call ends or pauses.
- Background and lock: a phone browser suspends a page that is not visible, and iOS stops its microphone. The room
  keeps running on the laptop (jobs, the director, the record); the phone's event stream drops, so its lease is up for
  grabs (the laptop can take over). Back in the foreground the phone reconnects its stream at once. If the call died
  (microphone track ended, peer connection failed or closed) it is paused with "The call paused while the phone was
  in the background. Tap the mic to rejoin: everything so far is kept" (a tap, because iOS only restarts the
  microphone and audio from one); the rejoin is a renewal, so the voice gets the recent conversation. A call that
  survived (a short switch away) carries on. If another tab took the room meanwhile, the phone watches.

## v1.3 engines and named agents

Binding; supersedes anything above that conflicts. A roster agent backed by any engine is a participant with a name,
an avatar and a colour, addressed by name like the director, with its own conversation memory in the room.

### Engines (runtime adapters)

`server/runtimes.mjs` stays the one registry. An adapter may now also have:
- `reads: false`: the engine cannot read local files; the server inlines the room context into its prompt (room memory,
  agenda, the last part of the record).
- `memory: true`: `args()` receives `resume` (the agent's conversation id in this room, or null) and `state` (a folder
  the engine may keep its own data in); `parse()` may return `{ kind: 'session', id }` (the conversation id to keep)
  and `{ kind: 'usage', usage: { input, output, thinking?, cached? } }` (tokens).
- `probe()` -> `{ installed, version, signed_in: true|false|null, model?, note? }` for `conn-live doctor` and
  `agent.engines` (never prints keys or account names).

**`antigravity`** (Google Antigravity CLI `agy`, Gemini 4 Neon / Carbon / Hydrogen; default model `gemini-4-neon-high`).
Driven over ACP (`agy acp`, the Agent Client Protocol on stdio) by `server/engines/agy-acp.mjs`, a small bridge the
job runner spawns like any CLI; it prints NDJSON the adapter parses. Read-only by construction, in layers:
1. **Our client answers every permission request.** The engine runs with `toolPermission: "strict"` (it asks before
   every tool action, reads included) and `agentMode: ""` (edits need review). The bridge allows a request only when
   its kind is `read`, `search`, `fetch` or `think`, its tool is not a browser, subagent, scheduling, messaging, image
   or knowledge tool, and every path it names is inside the session folder, `search_roots`, `memory_roots` or
   `brain.cwd`. Everything else (edits, deletes, moves, commands, MCP, unknown kinds) is refused.
2. An ACP client that offers no file writing and no terminal. The engine's settings also carry deny rules
   (`write_file(*)`, `command(*)`, `unsandboxed(*)`, `mcp(*)`, `execute_url(*)`) and the terminal sandbox
   (`--sandbox`), but measured on agy 1.5.25 ACP mode does not apply settings deny rules before asking: they are a
   backstop only, and layer 1 is the gate.
   A refused request ends the engine's turn without an answer, so the bridge tells it, in the same conversation, which
   calls were refused and asks for the answer without them (at most 3 times).
3. A watchdog: an edit, delete, move or execute tool call that reports `completed` ends the job at once (SIGKILL)
   and fails it, like a codex `file_change`.
4. **Isolation.** A private engine folder per room, `<session>/.engines/antigravity/` (`--gemini-dir`), so the user's
   own `~/.gemini` hooks, MCP servers, plugins and global rules never load (sign-in still works: it is kept by the OS,
   not in that folder). The working directory is an empty private temp folder outside any repository, and no folder is
   added to the workspace (an added folder's `.agents/hooks.json` would run commands): the folders the job may read
   are reached as non-workspace paths, each read asked of and checked by the bridge. Telemetry is off
   (`--disable-telemetry`).
Usage: tokens only (`input`, `output`, `thinking`, `cached`); Antigravity bills a Google plan, not per token, so no
price is claimed. Data: the prompt and whatever the job reads go to Google.

**`hermes`** (Nous Research Hermes Agent, `hermes chat -q ... --oneshot --format stream-json`). Schema: `{type:"system",
subtype:"init",session_id}`, `{type:"tool_use",name,input}`, `{type:"tool_result",name,output,duration_ms,is_error}`,
`{type:"text",text}` (a delta), `{type:"result",session_id,exit_code,text,tokens:{input,output,total,cache_read,...},
duration_ms}`. `--safe-mode` only switches off customisation (user config, AGENTS.md and memory injection, plugins,
MCP); it is not a sandbox: the default toolsets include `terminal` and `file` (write and patch). Read-only therefore
comes from the toolset: `-t web` (only `web_search` and `web_extract`, which load only when a web backend is
configured; otherwise the job has no tools at all). A `tool_use` of any other tool fails the job at once (SIGKILL).
`--ignore-rules --source tool` keep it out of the user's own sessions; `--max-turns 12`. Hermes cannot read local
files (`reads: false`). Data and price: whatever provider and model the user's Hermes uses (OpenRouter by default);
tokens only. A model or provider naming Grok or xAI is refused.

Both stay out of the default `runtimes_allowed` (`["claude-code", "codex"]`): adding a named agent adds its runtime to
the room's list, which is the owner's explicit act.

### Named agents

```jsonc
{ "id": "gemini", "kind": "agent", "name": "Gemini", "mode": "job", "runtime": "antigravity",
  "model": "gemini-4-neon-high", "avatar": "logo:gemini", "color": "oklch(0.62 0.16 255)", "aliases": ["Jemini"] }
```

- Presets: `gemini` (antigravity, `gemini-4-neon-high`, `logo:gemini`) and `hermes` (hermes, the user's Hermes model,
  `logo:hermes`). `aliases` are other spellings the recognizer may produce; they are matched when addressing the agent (the vocabulary gets the name itself, so the recognizer leans to the right spelling).
- `agent.add({ preset?, id?, name?, runtime?, model?, avatar?, color?, role?, aliases? })` (human, agent): appends the
  participant, adds its runtime to `runtimes_allowed`, validates and writes `config.json`; `agent.remove({ id })`
  removes a job agent (never the director). CLI `conn-live agents [list]`, `conn-live agents add <preset|id>
  [--name N] [--model M] [--runtime R]`, `conn-live agents remove <id>`; Settings has an Agents section.
- `agent.engines` -> `{ engines: [{ id, installed, version, signed_in, allowed }], agents: [...] }`; `conn-live doctor`
  prints the same per engine (installed, signed in, allowed in the running room).

**Addressing by name.** "Gemini, can you dig into X?" at the start of a human turn, spoken or typed, becomes a task
to that agent (`directAddress` matches every agent's name and aliases; the director keeps its STT aliases). A typed
`@Gemini` mention does the same. The voice is told it was addressed to that agent and does not answer it. The voice
hands work to a named agent with `ask_agent({ agent, question })` or `handoff({ to, ask })`; both create a task.

**Tasks to a job agent** run on that agent's runtime and model with its prompt (name, role file, the room), never on
the brain runtime. Its chip shows its avatar and name. Delivery is in the agent's name: the chat message is from the
agent, the voice gets `[TASK tN delivered by Gemini]` and relays "Gemini found ..." at the next seam per the existing
rules, and the record names it ("Gemini started on ...", "Gemini answered t3").

**Room memory per agent.** An agent with a `memory: true` engine keeps one conversation per room: the id is stored in
`<session>/engines.json` (`{ "<agent id>": { runtime, conversation, turns, updated } }`, written by the server) and
passed back on its next job (`agy` ACP `session/load`; `hermes --resume`). One job per agent runs at a time (the next
waits in the queue) so a follow-up always sees the previous turn. An antigravity conversation lives in the room's own
engine folder, so an id cannot be resumed from another room; a stale id starts a fresh conversation (noted on the
job). `agent.forget({ agent })` drops it.

**Results on the stage.** Jobs stay read-only; the server writes. A named agent's answer becomes a doc when the task
expects a `draft` or `edit`, or the answer is longer than 900 characters: `artifacts/<agent id>-<slug>.md`, written by
the server with the agent as writer (version history and the record say "Gemini created gemini-pricing.md (v1)"),
and delivered with that artifact; the chat carries the short answer and the doc name.

## v1.3 integration: one roster, two kinds of agent (binding)

- **Named agents** (engines section above) run on this machine as read-only jobs: Gemini on Antigravity, Hermes, Claude Code, Codex. **Remote agents** (remote agents section) run on their own machine and connect outbound with their own token. Both are roster agents (`kind: "agent"`); a remote one carries `remote: { runtime, status }`, and that field is what tells them apart everywhere (task routing, the voice's participant list, Settings, delivery).
- Addressing is the same for both: "Gemini, ..." or "Scout, ..." spoken or typed becomes a task to that agent; a remote agent's task waits for it and never falls back to a local job.
- Delivery: a named agent's job and a remote agent both answer in the chat as themselves, and the voice relays it as theirs ("Gemini found ..."). Remote answers keep the protocol's 20,000-character limit.
- Settings: "Agents" lists named agents (add Gemini or Hermes, Forget, Remove); "Agents on other machines" mints, pauses and revokes remote agents. `conn-live agents add` is for named agents; `conn-live agent join` is the remote client.
- A remote agent may run the `antigravity` runtime on its own machine: each run gets a private state folder (removed after the run), and the permission bridge's read-only violations kill the run, exactly as a room job.
- Work-room scope for remote agents: a remote agent's runtime must be in `remote.runtimes_allowed` **or** in the room's own `runtimes_allowed` (adding a named agent such as Gemini puts its engine there, which is the human choosing that engine for this room). Grok and xAI stay refused in work rooms whatever either list says, at config load, mint, hello, task creation and every claim.
- Integration review (Codex), all six fixed with tests: the remote runner runs the engine's preflight (Hermes pinned, never Grok) before joining and before every task; a paired phone cannot widen `runtimes_allowed` through `agent.add` nor mint a remote agent; named and remote agents share one namespace of ids and names (409 on a clash, either way); a startup failure drops open connections before closing its listeners; one chat ask makes one task even when it also mentions a remote agent; with `--tailnet`, the HTTPS tailnet URL is advertised (and used in join commands) for remote agents.
- A forget during a named agent's preflight wins: the conversation generation is taken once, when the job is queued.

## v1.4 floor: one speaker at a time, a quiet voice, the voice named Conn (binding; from the 8 Dec deck room, findings #1, #2, #13, #14)

The server is the floor's authority (`server/floor.mjs`); the app obeys what it is pushed.

**Who speaks aloud.** The director may `room.say` at any time. A roster agent's `room.say` is spoken only when the human named it (name or alias, anywhere in a spoken or typed turn) or handed it a task in the last 60 s, or when it holds the floor; otherwise the line is posted to the chat and the result says why (`spoken: false`, `note`). A clip's speaker is `room.say`'s caller: the speaking orb, its colour (the participant's `color`, the director's clay) and "X is speaking" follow it, in the controlling tab and in observer tabs (the `CLIP started` relay carries `src`).

**The talking stick.** At most one agent holds the floor (`ctx.floor`: `to`, `by`, `since`, `reason`, `auto`).
- `floor.request { why? }` (agents with a voice, and the director) is granted at once when the floor is free, otherwise queued. Order: an agent the human named in the last 60 s, then the director, then the oldest. `floor.release` gives it back, or withdraws a request.
- `room.say` from an agent that holds nothing takes a one-line stick (`auto: true`) when nobody holds the floor and nobody is queued; the stick goes back when every line it issued has a final clip fate (`played`, `cut`, `dropped`), or after 45 s with no fate. When another agent holds the floor or is queued, the line becomes a request carrying the line (`spoken: false`, `queued`); it plays when granted; a newer line from the same agent replaces it.
- `hand_floor` (the host's tool, called silently) gives the floor to another voice, to the director, or to an agent with a voice (by id, name or alias); to an agent without a voice it is refused with a reason. A held stick with no line for 120 s goes back.
- **An absent director (B7).** The director is away when it has not acted or pinged in 3 minutes (`directorLive`). `hand_floor` to it never grants a silent floor: with `config.director.away_floor: "decline"` it returns `{ ok: false, away: true }` and the host says in one line that the director is away and offers someone else; with `"standin"` (the default) it creates a floor task to the director, a background job (the stand-in) takes it, and when its answer lands the stand-in takes the floor itself and speaks it in the director's voice, the first words "<Director>'s stand-in here:", then gives the floor back; the host is told to say one line meanwhile. The chat card carries `standin: true` ("Claude (stand-in)"). `# Right now` says "<Director> (the director) is away (last acted HH:MM)"; `room.status` has `director: { live, watching, last_seen }`, the stream snapshot `director_presence`, and SSE `director-presence` pushes a change (an `AGENT` line logs away and back). No bench invite for an absent presenter. The same holds for an `attached: true` named agent whose live session is offline (B8's `sessionLive`): `hand_floor` to it returns `{ ok: false, away: true }`, the host says so in one line and offers someone who is here (offline and disconnected agents are never offered); no floor task is created. (Superseded by v1.14 presence: it first waits `tasks.presence_wait_s` for the session; `presence_wait_s: 0` keeps this rule.)
- **First line (B7).** A floor someone else handed over (`hand_floor`) must start: no clip after 10 s (`FIRST_LINE_MS`; the director, which composes its line by hand, 15 s: `DIRECTOR_FIRST_LINE_MS`, B207), and it is released ("did not start speaking within N s") with one `[FLOOR]` line telling the host to say so and offer someone else. Exempt while an open floor task to the holder is being worked on (a named agent's job, the stand-in), or is still inside its live session's accept window (a task parked for an offline session is no exemption).
- **The stand-in's room block (B9).** The director's stand-in job gets the room block guide and the room's artifact names: it shows, focuses or highlights itself instead of asking the human to. Without the floor its `say` is not spoken (its answer is in the chat); a `show` the human asked for (show, open, focus the doc, put X on the stage) applies at once.
- `director.ping` counts only from the director (B18): another agent's ping marks only that agent's own session as live.
- The human always takes it back: barge-in cuts a playing clip; a turn that names the host voice releases the floor; a turn that does not name a queued agent drops its request (its line goes to the chat, marked "not said aloud: the conversation moved on"). A request waiting over 30 s is dropped the same way. A grant waits 1.2 s after the human stops talking.
- In the app, at most one clip waits per agent: a newer clip from the same agent replaces the waiting one (`conn.clip dropped`, `reason: replaced`); a clip queued over 15 s, the human's own talking not counted (round 5), is not played (`reason: stale`) and goes to the chat marked "not said aloud". Both inject `[NOT SAID ALOUD]` so the voices never treat the line as heard, and the record leaves it out.

**The voice is gated** while an agent holds the stick, while any request waits, and in quiet mode unless a permit runs. Gated, the app turns the host's auto-response off and sends no `response.create`; the server checks every host `response.created` and, if gated and not yet audible, preempts it: `FLOOR preempted` (with `cancel: <response_id>` in the push) and a `PREEMPT` event, so the app cancels it, the record leaves its words out, and its cancel is not a barge-in. Audio already playing is never cut by the server. When the floor moves while the voice is preparing a reply nobody has heard, that reply is preempted the same way.

**Quiet mode.** `voice.quiet { on }` (the human, Settings > Voice > Quiet; the host's `go_quiet` tool; agents) or a human turn: "shush"/"hush" at the start, or the host's name with quiet, shush, hush, silence or stop talking ("Conn, quiet"). On: `state.quiet`, `[QUIET]` injected, the orb muted with "Conn is listening quietly". The voice speaks only when (a) named, which lifts quiet, or (b) a solicited delivery arrives (a result the human asked for), which pushes a 30 s permit. "You can talk again" lifts it (`[QUIET OFF]`). "Conn, shush, I want the director to talk to me" turns quiet on and permits one silent reply so the voice can act (`hand_floor`). Quiet survives a reconnect (`state.quiet`, the snapshot's `floor.quiet`).

**Events and state.** `FLOOR` events carry `data.kind`: `requested`, `granted`, `released`, `preempted`, `replaced`, `withdrawn`, `quiet`, `loud`; and `data.state` `{ holder, requests, quiet }`. SSE `floor` pushes carry `kind` and `state` (plus `permit { ms, answer }`, where `answer: true` asks the app to start the reply the human's turn is waiting for); a push without `kind` is the old voice-to-voice grant. `state.counters.floor` counts requested, granted, released and preempted, so overlaps are a number to watch fall. The snapshot and `/api/config` `history` carry `floor: { holder, requests, quiet }`.

**Capability news.** When `settings.set` gives an agent a voice it did not have, the realtime voices get `[ROOM] <Agent> can now speak aloud in its own voice` once.

**Conn.** The default host voice is named Conn, with aliases Con, Khan and Kon (speech-to-text mishears it). A room whose config names the voice keeps its name and gets no default aliases.

## v1.5 links open inside Conn, Settings by voice (binding; dogfood 8 Dec #5)

**One rule for every link the room renders** (chat, deliveries, documents, task results shown in the chat, bare URLs in the transcript; `app/src/lib/links.ts`, rules in `app/src/lib/link-rules.ts`). A modified click (cmd, ctrl, shift, alt, middle) keeps the browser's behaviour. A plain click:
- a room artifact URL (`/artifacts/<name>` on the room's own origin or its tailnet URL) focuses that artifact;
- `localhost`, `127.0.0.1`, `[::1]`, `*.ts.net` and the room's own origins open on the stage at once;
- a link whose Markdown title is `stage` or `conn` (`[Board](http://... "stage")`) opens on the stage at once and shows a small stage icon: this is how an agent marks a link it posts in the chat;
- any other http(s) link opens a dialog: **Open in Conn** (primary), **Copy link**, **Open in browser**. Esc or a click outside closes it. Streamdown's own "Open external link?" dialog is off.

**Framing.** `artifact.probe_url { url }` (human, agent; read-only) answers `framable: true | false | null`. The server GETs the URL (4 s timeout, 10 min cache) and reads `X-Frame-Options` (`DENY`, `SAMEORIGIN` = false) and CSP `frame-ancestors` (anything but `*` = false). Local and tailnet URLs are true without a fetch; private IP literals are not probed (null). When the probe is null or fails, a known host list decides (google.com, github.com, x.com, linkedin.com, notion.so, stripe.com and others). A blocked site greys out Open in Conn and makes Open in browser primary; a blocked URL tab shows a card with Copy link and Open in browser instead of a blank frame.

**Opening a website for someone who is not clicking (B260, B264).** `page.open { url, title?, reason? }` (human, voice, agent) takes a chat link's path: the address as said (`band.ai` gets `https://`), `artifact.open_url`'s one tab per address, and the tab brought on screen under the usual view rules. Conn has it as `open_page` (host only); a read-only job has the room block's `page` field, played only on the human's affirmative ask (one clause of his last words, or of the task, that asks to open, show or browse, with no negation: `asksToOpen`) or a floor hand-off, else posted as a link; a page not on screen stops the rest of its block (its chat lines still post), and a stand-in never opens one over its agent's paused tour. For anyone but the human, the destination is checked before any tab exists: http(s) only, no user or password, an engine redirect resolved, and then either a site the room already shows in a tab that is not archived, or a name that resolves only to public addresses whose page the server fetches as the browser would, every redirect vetted again (a hop to a private, local or tailnet address refuses it). Unverified (a DNS failure, a timeout) is refused too, and the link is posted in the chat for the human. Only the host among the voices may open one, by either tool. A probe that does not answer falls back on the stage's own list of hosts known to refuse framing. A tab that could only be proposed (the human is using the screen) is said as such (`applied: false`, the proposal). The result says `framable` (the probe above): a site that refuses being framed still opens as its tab, whose card offers Open in browser, and a chat card with its link is posted as the caller (a `PAGE` feed line either way). `view.set` with a `focus` that is no artifact and no panel tab but names a website (`band.ai`, not `notes.md`) opens it through `page.open` instead of a 404.

**One tab per address.** `artifact.open_url` finds an open `.url` artifact with the same address (host case, a default port and a trailing slash ignored; the query and the hash kept, since single-page apps route on the hash), focuses it and returns `{ artifact, existing: true }` instead of writing another. Finding the tab, picking a free name (`<title>.url`, then `<title>-2.url` when that name shows another address) and writing it are one step, one at a time across all URL tabs, and `artifact.set_url` takes the same step: concurrent opens of one title and two addresses make two tabs, of one address under two titles one tab. The CLI's `conn-live artifact <url> --open`, the app's Open in Conn, and a proposal's "X wants to show ..." toast all go through it.

**The address.** A URL tab's address is in the stage bar (above): a live dot (a spinner while it loads), the host and the page; Back, Reload, Copy the address, Open in the browser and Type another address are behind its ... (B123 had them in the tab's own pill; the second web tab of a split still keeps that pill). It is editable: click the address, or Type another address, type or paste (the field takes the bar), Enter moves this tab; Esc cancels; an error shows beside it. A typed address without a scheme gets `http://` for this machine's hosts and `https://` for the rest. `artifact.set_url { name, url, title? }` (human, agent) rewrites the `.url` artifact in place (a new version; the title is kept unless given) and focuses it; if another tab already shows that address, that tab is focused instead (`existing: true`). Back steps through this browser tab's earlier addresses for that artifact (in memory, up to 20; not shared across tabs or reloads).

**Settings by voice.** The voice's `set_view` takes `panel: "settings"`; its description says "open up the settings" means panel settings.

## v1.5 agents that edit, a director that accepts, facts the voice can trust, a live agent door (binding; from the 8 Dec deck room, findings #3, #4, #8, #10)

**Write grants.** A named agent is read-only unless it holds a write grant: `participants[].write: { roots: [absolute folders] }`, set with `agent.grant_write { agent, roots[], off? }` (the human, Settings > Agents > "<Agent> can edit files", or the director; never another agent, never a paired phone: 403, the same device guard as widening `runtimes_allowed`). A root (absolute, or relative to the session folder) must be an existing folder inside the room's `artifacts/` or inside a `search_roots` / `memory_roots` folder; in the session folder only `artifacts/` (not its dot folders) may be granted. Roots are resolved through symlinks when granted and again before every job; a root that has gone or moved out of reach is dropped silently. `off: true` makes the agent read-only again. A grant is refused with a reason for an engine that cannot confine writes:
- **Antigravity (Gemini)** can hold one. The bridge (`server/engines/agy-acp.mjs --write <folder>...`) allows an edit (kind `edit`, a tool named write_file, edit_file, replace_file_content, ...) only when every path it names is inside a granted folder and the room has leased each file to the agent; delete, move, rename, commands and anything outside the folders stay refused. An edit that completes without having been allowed still ends the job (violation). Measured on agy 1.5.26 (`edit_file`, then a refused `write_file` outside): the edit landed, the outside write did not.
- **Hermes** cannot: its `file` toolset has no folder confinement and no per-call permission (the room only sees a call after it starts), so it stays web-only.
- **Codex** can, by staging (B280, 17 Dec). `codex exec` cannot ask before a write (its approval policy is `never`: nobody could answer), and a `workspace-write` sandbox on the granted folders would let its shell write, delete or touch `artifacts/.versions` there with no lease or check, and keep writing after a revoke. So the granted folders stay read-only to its sandbox. Each granted folder gets a staging folder in the job's private scratch folder (`<scratch>/write/<n>-<name>`, named at the end of its prompt); Codex writes a file's whole new version at the same relative path there, and the room puts it in place itself with the same check and lease as an Antigravity write (inside the grant as it stands now, not the room's data or a dot folder, not a symlink; a temp file, then a rename), as each `file_change` lands and once more when the job ends (a shell write there too). A refused file is a failed step (`FILE` line "refused ..."); nothing can be deleted, moved or renamed. An in-place edit attempt the sandbox refused is a failed step, not the end of the job.
- **Claude Code named agents** cannot yet: no per-file gate is wired for them. A Claude Code *session* (the director, a remote agent) edits on its own and takes leases (below).

The agent's prompt names the folders it may edit and the lease rule instead of "strictly read-only"; the voice's roster line says "it can edit files in ...".

**Leases: one writer per file** (`server/leases.mjs`). A lease is `{ path, holder, until }`, in memory (a restart frees all), 600 s by default (10-3600), renewed by claiming again.
- `lease.claim { path, ttl_s? }` (human, agents): 423 when someone else holds the file. `lease.release { path, force? }`: only the holder, or the human with `force`. `lease.list` (everyone): who is writing what. A path is absolute or relative to the session folder (`artifacts/deck.md`) and compared after resolving symlinks.
- A named agent never claims by hand: before each write its bridge prints `{"type":"lease","id","path"}` and the server answers on the bridge's stdin `{"type":"lease_reply","id","ok","reason?"}` after its own check (inside the grant, not the room's data, not a symlink) and a claim for the agent tagged with the job. The bridge waits 10 s, then refuses. The job's leases are released when it ends.
- Every artifact save refuses (423) a file someone else holds, the human included: `artifact.write`, the app's `PUT /api/artifacts/<name>` (the editor and board saves), `artifact.restore`, `artifact.set_url`, choices picks and every other write through the store. The check runs under the artifact's lock, and `lease.claim` on `artifacts/<name>` takes the same lock, so a claim never lands between a save's check and its bytes (it waits for a save in flight). The 423 body carries `lease` (who, until when); to the human it adds how to take it back (`lease.release` with `force`). A board save that meets a lease retries every 3 s. A file in `artifacts/` changed on disk while leased is credited to the holder.
- A grant counts as it stands now: a job's folders are cut down to the agent's current grant when it launches (a job queued before a revoke) and again before every lease (a job already running). Revoked, the next write is refused ("its write grant was taken back"); narrowed, only the narrower folders.
- The director, a Claude Code session or a remote agent takes a lease before editing a shared file (`conn-live do lease.claim '{"path":"..."}'`) and releases it when done: the per-slide split, one file per writer.
- Every claim, release and expiry is a `LEASE` event (`data.lease`, `data.event`) and an SSE `leases` push; `conn-live watch` shows LEASE lines.

**Every write shows.** An allowed edit that completes prints `{"type":"wrote","path"}`; a file directly in `artifacts/` becomes a new version written by the agent (its `FILE` event carries `data.by_agent` and `data.job`, the stage refreshes); a file elsewhere in a granted folder gets a `FILE` event with `data.path`, `data.by_agent` (and an SSE `file` push). `conn-live watch` shows FILE lines that carry `by_agent`.

**Director auto-accept.** `conn-live watch` pings `director.ping { watch: true }` every 30 s. While a watch ping is under 95 s old, or the director participant has `auto_accept: true` (config; the director only) and is live, a task addressed to the director is accepted on arrival: status `accepted`, owner the director, `auto: true`, note "accepted on arrival (...)", one `TASK ... accepted by <name> on arrival` line; no background job races it. If the watch stops before the director updates (any `task.update`, a note alone included, clears `auto` and the rescue) or delivers the task, it goes to a background job after all (checked every 30 s, or `tasks.accept_ms` when shorter). Without a watch and without the flag, v1.3 holds: 10 s to accept, then a job. `director.ping` returns `auto_accept`.

**Capability facts.** When what someone in the room can do changes, the realtime voices get one silent `[ROOM] ...` context line at once (respond `no`, to all voices) and a `FACT` event; their instructions catch up at the next settle anyway. Sources: `agent.add` (who joined, on which engine, read-only or what it can edit), `agent.remove`, `agent.grant_write` on and off ("Never say <Agent> cannot edit"), `settings.set` giving a voice (v1.4), `speak_aloud`, `search_roots` / `memory_roots`, and `agents.listen` opening or closing the door. Quiet mode keeps its v1.4 `[QUIET]` / `[QUIET OFF]` lines.

**The live agent door.** `agents.listen { where?, address?, off? }` (the human or the director; never a paired phone) opens the door for remote agents without a restart: `where: "tailscale"` (default) listens for the agent protocol on this machine's Tailscale address (`remote.port`, else the room's port + 1), `"address"` on one IP of this machine (never a wildcard), `"tailnet"` serves the whole room to the tailnet over HTTPS with `tailscale serve` (phones too). `off: true` closes it (the tailnet mapping is removed and serve status restored, or a warning says what is left). Opening and closing run one at a time (the tailnet, and the agent door, each in order): an `off` that arrives while an open is pending waits for it and then closes it, so nothing is left open once `off` has returned; shutdown waits the same way. The result and `agents.list` carry the new `endpoints`; a `SETTINGS` event and an `agents` push say so.

**Join preflight.** `conn-live agent join` probes its engine fresh before it says hello: not installed, signed out (`signed_in: false`) or blocked, it does not join. It sends `hello` once with `not_ready: "<message>"` so the room shows it (an `AGENT` event `not_ready`, a system line in the chat, `agents.list` `not_ready`, the agent not connected; the hello answers 412), then exits with that message. Messages: "Claude Code on this machine is not logged in: run claude, then /login"; "Codex on this machine is not logged in: run codex login"; "Antigravity on this machine is not signed in: run agy once and sign in with Google"; "Hermes on this machine has no model provider signed in: run hermes setup (or hermes model)". Sign-in unknown (`null`) joins with a note. A clean hello clears `not_ready`.

## v1.5 crew orbs and real branding (binding; design: the crew scene, option 01-a "orbit" picked on 8 Dec)

**The crew.** Every participant but the human and the host voice (the director, named agents, remote agents, extra voices; revoked agents excluded) is drawn as a small orb in its colour on a faint orbit around the voice's big orb, the top of the orbit left to the task strip and the bottom to the voice's label. Ten slots at most. The orb carries the agent's mark: its logo in white, its `img:` avatar filling the sphere, else its glyph or initial.

**States, derived only from room events** (`app/src/lib/crew.ts`, pure and unit-tested), first match wins:

| State | When | Motion |
|---|---|---|
| offline | a remote agent not connected, paused ("Paused"), or whose lease was lost in the last 60 s with no claim | dashed outline, grey |
| speaking | its clip is playing (`speakingId`, the v1.4 floor) | three ripples |
| needs you | its `ASK` or `CHOICE` to the human, an `ERROR` from it, a refusal, or a job that ended other than done, newer than the human's last words and under 10 minutes old; or its task failed or was declined in the last 60 s | dashed amber ring |
| taking a task | a task to it is queued or accepted, no job of its running yet, under 60 s old | a fast comet |
| reading / writing | its job's latest step (READ, GREP, WEB, MCP, BASH events of a job its `JOB+` names) in the last 8 s; a write tool (Edit, Write, write_file, replace, apply_patch...) is writing | a scan band / three ticks |
| (remote) | a remote agent's `working.step`, classified the same way | |
| thinking | the director's `director.status` reading, writing or thinking; else an open task, an open job, or a remote claim with no fresh step | a slow comet |
| delivered | a task to it delivered, its job ended, or it wrote a file, in the last 4 s | a check pops |
| listening | idle while the human or a voice talks on a live call | an open arc |
| idle | otherwise | breathes, desaturated |

The label under an orb is its name and a short note ("Reading decisions.md", "t6 · slide 06"). **B121 (12 Dec):** the
note carries a small animated mark for the state, 10 px, in the participant's colour like Speaking's three bars: listening,
rings that close in on a dot; thinking (and taking a task), three dots that breathe; reading, lines lit one after another;
writing, a stroke that writes itself; speaking, the three bars; delivered, a check drawn once; needs you, an amber dot in a
slow ring; away or offline, an empty ring, still and grey; idle, no mark. Only Speaking (the participant's colour) and Needs
you (amber) colour their words; every other line, a working note included, is written in the soft grey beside its coloured
mark, so a room where five orbs listen stays calm. Conn's own line, the same on the desktop and the phone (`HostStatusLine`, components/call.tsx): listening stays wholly green; thinking, the dots in
Conn's colour (never the director's) and grey words; "X is speaking" with the bars and words in X's colour; Ready,
Connecting, "has the floor", paused, on hold, muted, quiet and ended show their words with no mark. Code:
`app/src/lib/status-label.ts` (which state shows which mark and ink, tested), `app/src/components/status-icon.tsx`, the `st-` keyframes in styles.css. Under
reduced motion each mark holds a still pose (the crew's one `.crew-motion` rule), and the line's change of colour (`.m-ink`)
is instant. **Thread to the stage:** while an agent works on the artifact on the stage (it is that artifact's `writer` while `writing`, its open task names it in `context.artifact` or `expects.artifact`, its fresh step's target names it, or it just delivered it), a dashed thread in its colour runs from its orb to the stage, with a moving dot unless reduced motion is on.

**The card.** Hovering, focusing or clicking an orb opens its card: name, engine (runtime and model, "remote" for a remote agent), state, **Now** (task id, note, time open) and **Last** (its last delivered task). Actions, all existing ones: **Ask** (`task.create { to, ask }`), **Privately** (`director.message` for the director, `agent.ask { agent, question, deliver: "none" }` for any other agent: the voice is not told), **Its work** (focuses the newest artifact it wrote; disabled when none) and **Pause/Resume** (`agents.pause`; remote agents only, disabled for the rest).

**Minimised** (orb `mini`, which the focus layout uses): the live pill keeps the voice's orb and state, and adds the crew as small orbs with state rings. When a crew member's clip is playing it takes the lead slot: its small orb speaking, its name in its colour, and the line it is saying (its latest `CLIP` text or `VOICE` line).

**Presence stack** (top right): one size (26 px) for everyone; the human's avatar (photo or initial) with a ripple while they talk; the host voice as a shaded mini orb (not a flat disc) that listens or speaks; each crew member as its small orb wearing its state ring.

**Reduced motion.** Under `prefers-reduced-motion: reduce` every crew animation stops (floating, rings, scans, ticks, the thread's flow and its moving dot); states still read from colour, rings and labels.

**Avatars.** `avatar` (participants in config.json, `agent.add`, `agents.mint`) is one of `initial`, `orb`, `glyph:<one or two letters>`, `logo:claude|gemini|hermes|codex|antigravity` (marks shipped in the app; Gemini draws its gradient sparkle), or `img:<file>`:
- `img:<file>` names a file in the room's `assets/` folder: letters, digits, dot, dash and underscore, an `.svg`, `.png`, `.jpg`/`.jpeg` or `.webp` extension, no path and no `..` (`server/brand.mjs`, `IMG_FILE`). Anything else is refused with 400. The human can wear a photo the same way (`"avatar": "img:nic.jpg"` with the file in `assets/`).
- The app loads it from `GET /avatars/<file>`, served from `assets/` under the same rules as `/artifacts/` (no symlinks, sandbox CSP, the tailnet needs a paired device). `/assets/` stays the app's own build.
- An https URL given to `agent.add` or `agents.mint` (bare or as `img:https://...`) is fetched **once**, at that moment: 5 s, 512 KB, `image/svg+xml|png|jpeg|webp` only, an SVG with script, event handlers, `javascript:` or embedded frames refused; it is stored as `assets/<name>-<sha8>.<ext>` and the avatar becomes `img:<that file>`. Nothing is fetched at render time.

**Brand lookup.** When a named agent is added with no avatar (or only an initial or glyph), the room looks for its brand: a built-in mark first (a name or id starting with Gemini, Claude or Hermes; Gemini `#4E82EE`), then a logo in the room's own repos (`search_roots`: `logo.svg|png`, `<name>.svg`, `<name>-logo`, `logo-<name>`..., under a folder naming the brand, depth 5, 4000 entries per root, `node_modules`/`dist`/dot folders skipped, shortest path wins), copied into `assets/` with the SVG's dominant non-grey colour. Only then, and only with `BRANDFETCH_API_KEY` set, Brandfetch (`<name>.com`, 4 s, icon before symbol before logo), **after** the add returns: a mark it finds lands on the participant later with a SETTINGS line, if the participant still has a placeholder. The add never waits on the network. A colour the caller passes always wins. A remote agent named for a built-in brand gets its mark and colour at mint.

## v1.6 agents that act in the room, walkthroughs the room plays (binding; from the 9 Dec Alpha tour)

- **One agent guide, every engine.** `skill/agent/SKILL.md` (with `room-block.md`, `voice.md`, `directing.md`, `marver.md`, `teaching.md`) is the baseline for every agent in a room. Every named agent's job prompt carries the condensed form (`skill/agent/prompt.md`, via `agentGuide()`) on every runtime; a remote agent's work item carries it without the room block. `conn-live agent skill --install <claude-code|codex|antigravity|grok|hermes|all>` installs it for an engine's live sessions (a skill folder for Claude Code; a bundled file plus an idempotent pointer block in `~/.codex/AGENTS.md` or `~/.gemini/GEMINI.md`; for Grok and Hermes the pointer line to paste). `--home` overrides the home folder.
- **The room block.** A read-only job's final answer may end with ONE fenced block, info string `room`, body ONE JSON object: `say` (1 to 400 characters), `show` (an artifact name, or `{url, tab?, title?}`), `steps` (1 to 12 `{show?, say?}`), `pace` (`auto` | `wait`), `release` (boolean). All spoken text at most 2,400 characters. An unknown field, invalid JSON, a second block or any value out of range drops the whole block (a `DIRECTIVE` event says why). The block is stripped from chat, record and voice. The server runs it as the agent through the ordinary paths: `room.say` (addressed or holding the floor), the view's human-wins rule, `artifact.set_url` for a `.url` tab. A URL is only shown on the origin of a `.url` tab already open in the room, and only when the human asked to see something (else it is a chat link); an artifact show that was not asked for is a suggestion when it would replace what is on the stage. Private answers and remote agents: the block is ignored.
- **Floor hand-off to a named agent.** `floor.hand` to a named agent creates a task (`t.floor`) with the human's last words (if under 2 minutes old) and the reason. Not attached: a job takes it; its answer is always spoken (its `say` or `steps`, else the answer's speakable opening) and the floor is released after the last clip. The human taking the floor back first turns it into a plain answer.
- **`attached: true`** (participant, applies now): a live session is this agent; its tasks wait for it and never fall back to a read-only stand-in job.
- **Code answers.** An answer that is mostly JSON or code (60% or more of its lines, 120+ characters) is kept as `<agent>-data.json` or `<agent>-code.md`, never titled from its content and never focused unless a file was asked for; the chat says what was kept.
- **Unasked stage changes.** `view.change(..., { suggest: true })`: when the human did not ask and the change would replace the tab on an open stage, it becomes a proposal.
- **Walkthroughs.** `walkthrough.start` (agent; `steps`, `pace`, `title`) or a room block with several steps (or a `pace`) hands the whole tour to the room (`server/walkthrough.mjs`). Every line is rendered to audio up front (a step may start on its line's first bytes: B66). Each step shows, waits `PAINT_MS` (1.5 s) when it also speaks, issues the clip (`say` SSE, VOICE event, context copy), and waits for its fate. The walkthrough holds the floor for its run and releases it when done or stopped. The human's short turns steer it without a model round trip (`parseControl`: next, back, repeat, go to slide N, pause, continue, stop; whole-turn matches only, at most eight words, the presenter's name may lead); such a turn is consumed (no task, no direct address). A cut clip pauses it on that step; `pace: wait` waits for the human after each step. A question or anything longer pauses it and becomes a task to the presenter with the step. `walkthrough.control` (human or agent) and `walkthrough.state`. SSE `walkthrough { walkthrough, cancel? }`: `cancel` is a clip url the app cuts now (a skipped line); the snapshot carries `walkthrough`. The stage shows back, pause, next and stop while one runs. `room.end` stops it.

## v1.6 host voice: silent hand-offs, room casting, faster turns, proactive bench (binding; from the 9 Dec live test)

- **Silent hand-offs.** Routing to another agent (`handoff`, `ask_agent`, `ask_director`, `hand_floor`) is silent: nothing before the tool call and nothing after (at most two words if the human is plainly waiting). Tool descriptions and task return notes never invite narration. While another agent holds the floor or presents a walkthrough, `# Right now` tells the host to stay silent unless called by name.
- **Room casting.** `memory.cast { parts: [{ who, part }] }` (human, voice tool `set_cast`, agent) upserts a `## Cast` section in `room.md` without overwriting other sections; `memory.set` with a `## Cast` (or `## Parts`) section works the same way. When a room has named agents and no cast is recorded in `room.md`, the host's instructions prompt it to ask the human in one short line at the start who plays what (presenter, critic, researcher, builder, and the human's own part) and save it with `set_cast` (one question, never a speech; re-cast when asked). Recorded parts appear in the host and panel voices' `# Participants`, in every named agent's prompt (`Your part in this room: ...`), in background brain prompts, and in remote agents' work prompts.
- **Faster turns (trade-off).** Default host `eagerness` changes from `low` to `medium`, with `PATIENCE_MS = { low: 800, medium: 0, high: 0, auto: 0 }`. Previously `low` eagerness stacked OpenAI `semantic_vad`'s conservative wait with an 800 ms client-side patience delay and an extra `response.create` round trip, adding up to ~2.5 s from speech end to first audio. At `medium` (`create_response: true`), `semantic_vad` still holds off on incomplete phrases and trailing conjunctions while starting generation immediately (~1.2-1.5 s to first audio), trading a slightly higher chance of starting a reply during a long mid-thought pause (which `interrupt_response: true` still cancels before audio plays). Users can adjust **Turn taking** (`low` / `medium` / `high`) live in Settings (`session.update` applies it immediately without reconnecting; `patience_ms` also overrides it directly). When a patience delay is active (e.g. `low` or custom `patience_ms`), `effectivePatience` shortens the wait to at most 150 ms when the human's live caption ends like a clear question, and keeps the full wait on a trailing mid-thought fragment. (`effectivePatience` and the server's own `create_response` are gone since round 5: "Round 5: the handover".)
  **Reverted by B46 (10 Dec):** the default is `low` again (800 ms patience, full on a mid-thought fragment, 150 ms on a clear question). On `medium` a think-aloud turn was cut into fragments at each pause and the host answered them (B46 design notes). `medium` stays available per room. A change to the host's `eagerness` or `patience_ms` from any source (Settings, `settings.set` by the director) reaches the live session: the controlling tab applies it once per value. Every host session logs its turn detection on `session.created`, and again (`turn detection now ...`) when a `session.updated` changes its type or eagerness.
- **Proactive bench (off by default and gated since B132, at the end of this file).** When a walkthrough starts (`walkthrough.start` or a multi-step room block) or an agent takes a non-auto floor for a presentation, the server (`server/bench.mjs`) invites each other idle named agent once, in the background (never aloud, never marking it addressed, never posting noisy job cards), via a silent bench task to propose in one plain line what it could work on meanwhile. Proposals aggregate into one chat card (`bench-<id>`) with one-click `Accept <Agent>` (and `Accept all`) buttons backed by `bench.accept` (`who: ['human', 'agent']`). Accepting marks the button done and creates a background task for that agent to do the work quietly and land its result as a card at the next seam, never aloud over the presenter.

## Split view and the reading width (binding; 9 Dec: "two artifacts shown at the same time", "text artifacts are very narrow")

**The view state.** `stage.beside` (an artifact id, or `null`) is a second artifact shown to the right of the focused one
(`stage.tab`, the left pane). It is never the focused artifact itself (the normalizer drops it), and a beside naming an
artifact that is gone draws no split.
- `view.set`, `view.focus` and `artifact.open` take `beside`: an artifact name, resolved like a focus (exact, then
  loose) but only to an artifact, never a panel tab (404 with the names); `""` closes the split. With nothing focused
  yet, the one asked for becomes the stage. A beside equal to the focused artifact is a 400. It opens a hidden stage and
  demotes a full panel, like a focus. A merge patch on `stage.beside` (`null` clears) works too.
- The voice's `set_view` takes `beside` (with `artifact`).
- Focusing another artifact keeps the split; focusing the one on the right swaps the panes, so both stay on screen.
- An agent closing a split the human can see is a suggestion (`hides: ["beside"]`, "closing the split (hides <name>)"),
  under the same rules as dogfood #9; the 20 s human-wins rule applies on top. Opening or changing a split hides nothing.

**The app.** The tab strip marks the two shown tabs with a half glyph. Ways in: right click a tab (Open on the left,
Show beside, Swap sides, Close the split), the Split button in the stage header (pick what goes on the right; swap;
close), or drag a tab onto the right half of the stage (the left half shows it there). Each pane has no header of its own
(B123): its floating pill carries its controls, and the right one's adds Swap and Close the split, the left one's closes its side. The gutter between them resizes the
split (25-75%, kept for the session). Clicking a tab replaces the left pane; the right pane's own tab does nothing.
While split, the orb column defaults narrower (380 px).

**Reading width.** A Markdown doc's type follows its pane (a container query): 14.5 px under 860 px (a narrow stage, one
side of a split), 16 px from 860 px, 17 px from 1240 px. The measure is 44 times the font size: about 85 to 90 characters
a line at every size, never wider; tables still break out to the pane. From 1200 px a contents rail (the doc's `##` and
`###` headings, two or more) sits in the left margin: click to jump, the section being read is marked. Task list items
show their box without a bullet.

**Crew on dark (same pass).** While a crew presence works or speaks, its identity chip (its mark on a disc of its
colour) sits at the sphere's lower right; at rest the dot-matrix mark sits on a faint crisp copy of its shape. A
speaking crew orb steps forward (12%), its rim, rings and glow carry its colour (lifted on dark), and its label reads
"Speaking" in that colour (at least 6:1) with moving bars. The live pill shows Conn's own presence.

## v1.6 room mechanics (9 Dec; supersedes the v1.4 replacement rule)

- **Say queue.** `room.say { text, replace? }` preserves each speaker's lines in arrival order, including requests waiting behind another speaker. The app plays them one at a time. Only `replace: true` discards that speaker's unheard waiting lines, never the playing clip. The existing human-speech hold, 15 s clip expiry and 30 s floor-request expiry remain; time spent playing the speaker's preceding clips does not age its queue.
- **Acknowledgements.** A spoken or typed turn addressed to an agent at the start creates its task and marks it thinking. With `room.ack: true` (default, changeable through `settings.set`), the room plays one short acknowledgement in that agent's configured voice, from a small fixed list cached in `audio/` and warmed when the room or roster loads. It never waits on the job or live session. It skips busy audio, private messages, walkthrough controls, agents without a voice, and `speak_aloud: false`. A cold cache gets at most one second to become ready; a late acknowledgement is skipped. The host is told silently that the task is routed, with no spoken handoff. Each turn gets at most one acknowledgement.
- **Reopen.** `room.reopen {}` (human or agent) and `conn-live reopen <session-folder>` restore `state.json` status `active`, remove `ended`, clear stale floor/end timers and publish the active room state. They log `REOPEN` (added to the event tag set), keep all history and do not restart cancelled work. The CLI works with a running room or an offline folder under its session lock. `conn-live start` prints a reopen hint for an ended session.
- **Artifact titles.** `conn-live artifact <file> --name "Some title"` uses the name as the display title and saves to its slug plus the source extension, so a Markdown source remains a Markdown tab.

## v1.7 the host's instruction budget, router mode (binding; from the 9 Dec evening room, artifacts/host-audit.md)

Evidence: input tokens per host reply grew from 8.3k to 25.3k in 35 minutes and 32 of 79 replies had no cached tokens. Measured offline (`node scripts/instructions-budget.mjs <session-dir>`): the host's instructions were 5.8k tokens (the resume block alone 1.4k, rebuilt from the record on every refresh), the 22 tool definitions another 3.2k, and the stable prefix ended at 2.7k tokens because volatile parts (the cast cue, the agenda, "12 s ago" times) sat in the middle. Every refresh that changes a byte busts the realtime prompt cache from that byte on, including the whole conversation after the instructions.

- **Order.** `instructionParts()` builds, in this order: persona, router section (router mode), participants, role, playbook, brief, room line (search roots, transcription, notes, date) = the stable prefix; then the volatile parts, least volatile first: resume, cast cue, attachments, room memory, agenda, tasks, right now. A whisper or a director status only rewrites the tail.
- **Byte-identical when nothing changed.** No relative times in the instructions: statuses and deliveries carry clock times (`since 18:21`). The resume block (`# Resuming`) is computed once per realtime session at mint (`ctx.resumeOf`) and repeated byte for byte by every refresh; a renewal mints a new one. The conversation already holds what was said since.
- **Caps.** Brief 4,000 characters (head, with a pointer to brief.md); resume 2,400 (the newest turns, one line each, 280 characters a line); room memory 3,200 for the voices (jobs read it whole; the rest is pointed to room.md); attachments newest first, 8 listed, the newest 3 with their reading (400 characters), the rest 100, older ones counted; artifacts the newest 10, older counted; agenda: earliest done items fold into a count, then lines shorten, then the last items are counted. Each volatile part also has a ceiling (`CEILINGS`); when the stable parts leave less room than the ceilings add up to, all ceilings scale by one factor computed from the stable parts only (`limitsOf`), so a volatile change never re-trims a part above it. `HOST_BUDGET` is 6,000 tokens (about 4 characters each) for the instructions; tool definitions come on top. test/host-diet.test.mjs asserts it on a busy room (three agents, full memory, 20 attachments, 40 artifacts, 25 agenda items, 200 turns).
- **Refreshes coalesce (app).** `refreshInstructions` goes through `RefreshGate` (app/src/lib/voice/logic.ts): at most one per `REFRESH_MIN_MS` (10 s), never while the host's audio plays or the human talks (it looks again every 400 ms); a whisper skips the interval but still waits for the speech. A session.update whose instructions and cap equal the last one that session got is not sent. The server's 1.2 s debounce stays.
- **`host.mode`** (config, `settings.set { host: { mode } }`, applies now; Settings > Voice agent > Router mode): `conversational` (default) or `router`. Router mode, host only: the persona drops The loop and Opening and closing and gets a `# Router mode` section (route by tool calls, at most one short sentence a turn, never narrate, never answer for an agent, a named agent is already routed), and the session's `max_output_tokens` is `host.max_output_tokens` (1 to 4096) or `ROUTER_MAX_OUTPUT` (400), so a long speech is cut off by the API. `voice.instructions` returns `max_output_tokens` (`"inf"` when conversational) and the app sends it with every refresh, so a toggle applies to the live session. The mint logs the mode and cap on CONNECT; `session.created` logs the truncation and `max_output_tokens` the realtime server took. Field name per developers.openai.com client_secrets create (GA session: `max_output_tokens`, integer 1-4096 or `inf`; the beta name was `max_response_output_tokens`).
- **Why conversational stays the default.** The audit's case for router mode is one room with three named agents. A room with no named agent (an interview, a learn or think playbook with only the director) has nobody to route to: there the host is the conversation, and the playbooks (signature moves, closing recaps) are written for a host that talks. Router mode is also untested live: the 400-token cap includes tool-call arguments, so a long `ask` can be cut mid-call. It becomes the default once a router room has run clean, and then for rooms with named agents.
- **Truncation, unverified.** `truncation.token_limits.post_instructions` (8,000) counts what follows the instructions and tool definitions. In the 9 Dec room the last reply had about 9k of instructions plus tools and 25.3k input in all, so about 16k after them: the cap did not hold as configured, or did not apply. The new `session.created` log shows what the server took; check it in the next room before tuning `context_tokens`.

## v1.8 the thin host: shadow beside Conn, then a host without a realtime voice (binding; from the 10 Dec replay, artifacts/thin-host-benchmark.md)

Evidence: on 106 real turns from the 8 and 9 Dec rooms, `gpt-6-luna` with one forced `host_decision` function (prompt v2) was right on 100 with 0 harmful actions and a 1.0 s median decision, at $0.008 an hour; Conn was right on 52 with 47 harmful. The brain, the prompt and the scorer are `server/thin-host.mjs`; the bench is `scripts/host-replay.mjs`.

- **One state, live and replay.** `roomTracker(getConfig)` (server/thin-host.mjs) folds the room's events (FLOOR, CLIP, STATUS, JOB, TASK, LAYOUT, FILE, CHAT, SAY, STT) into the state a brain sees: human, host, crew, floor, quiet, speaking, busy, open tasks (5), stage, artifacts, the last 6 lines. The replay harness folds `events.jsonl`; the live room (`server/thin-room.mjs`) folds the bus as it emits (`bus.onEmit`), starting from the recent events after a restart. The snapshot for a turn is taken just before its `STT` event, so live and replay see the same state (checked: the refactored `extract` reproduces the benchmark's 106 turns byte for byte).
- **Two rules in code, ahead of any model** (`fastPath`): a hearing check ("can you hear me") is answered "Yes, I hear you."; "Conn, shush" (and "Connsúch", "hush", "be quiet", "I don't need you" addressed to the host) is `go_quiet`, with a hand-off to an agent the same turn names. Everything else goes to the brain.
- **Shadow** (`host.shadow`, default true; on only when an OpenAI key exists for an `openai*` brain; `settings.set { host: { shadow } }` applies now; Settings > Voice agent > Thin host shadow). On every completed human transcript (not a walkthrough control) the server runs the decision asynchronously: nothing waits on it, a decision later than 6 s is dropped, and an error or timeout lands in its THIN line only. Shadow never acts. One `THIN` event a turn, src `system`: `data { mode: "shadow", turn { item_id, seq, text }, brain, rule, decision, actions, say, words, ms, cost_usd, usage, error, conn { tools, say }, totals }`, where `decision` is `silent | ack | route:<id> | quiet | show:<x> | error` and `conn` is what Conn had done (its TOOL and SAY lines) by the time the decision landed.
- **Costs.** `state.counters.thin_shadow_usd` / `thin_shadow_turns` (shadow) and `thin_host_usd` / `thin_host_turns` (live), each also added to `cost_usd`. Telemetry > Usage shows a thin host row.
- **The table after a room.** `node scripts/host-replay.mjs shadow <session-dir> [--labels labels.json] [--md] [--all] [--json]` pairs every human turn with its THIN line and with what Conn did in the 45 s after it (the replay harness's own pairing): agreement on the shadow turns, each side's decisions and words, decision latency p50 and p95, the thin cost and its hourly rate, and with labels the scorer's right and harmful counts for both. Live rows show what the thin host executed instead.
- **Thin mode** (`host.mode: "thin"`; applies when the call (re)joins; Settings > Voice agent > Host mode > Thin). `POST /api/session` for the host mints a transcription-only session (`type: "transcription"`, model `transcription.model`, or `gpt-transcribe` when that model refuses turn detection, `turn_detection` `semantic_vad` with the host's eagerness, or `server_vad` 600 ms with `host.thin_vad: "server_vad"`) and answers `{ mode: "thin", thin: { model, turn_detection, brain } }`. Probed 10 Dec: `gpt-transcribe` and `gpt-4o-mini-transcribe` take both VAD types, `gpt-live-transcribe` refuses turn detection. The app connects it like the host (the mic track, no `model` parameter, as live captions) and relays its events to `/api/rt` as the host's; `speech_started`, `speech_stopped` and `transcription.completed` run the same server path as Conn's (VAD, barge-in on clips, `onHumanTurn`, quiet and floor, direct "Claude, ..." hand-offs to tasks, the STT line, the record). The app never sends anything but `input_audio_buffer.*` on it, never requests a response, never runs a stall watch, and settles every inject at once. Live captions, the M key (the mic track) and walkthrough controls work as with Conn.
- **The thin host acts.** On each turn the same decision runs (`THIN` with `mode: "live"`, src the host, `executed`). `hand_floor`, `set_view` and `go_quiet` run as the host's own tool calls through the voice channel (`TOOL` lines from the host, exactly as Conn's through `/api/tool`); `say` is spoken through the agents' TTS clip path in the host's voice (`hostSay`: `VOICE` from the host, SSE `say`, CLIP fates from the browser), and only when the host is not gated (no agent holds the floor, no request waits, not quiet unless named) and no newer human turn has arrived. The hearing check's line is rendered when the session is minted, so it plays at once (10 Dec e2e: 0.5 s from end of speech to sound, against 1.8 s rendered on demand). With the host thin, injects for it are not queued (nobody reads them; other voices still get theirs), and `room.steer` to the host is a no-op: the director speaks for itself.
- **UI.** The orb's listening state reads "Listening (thin host)"; there is no "thinking" state after a turn (no reply is coming); speaking shows only when the host's clip plays. Telemetry names the voice row `thin host · <brain> · <model>`.
- **Tests.** `test/thin-room.test.mjs` (offline, the fake brain): the fold, the fast path, shadow lines and costs, timeouts and failures, shadow off, conversational and router unchanged, thin minting, a named agent getting the floor, a spoken hearing check, quiet, the report. `npm run test:thin` (opt-in, network, about $0.01): the built app in Chromium with a fake mic against a real transcription session, brain and TTS.


## FYI flags (binding; B10, from the 10 Dec room: "It would be nice to have a way to flag an artifact FYI")

- **Action.** `artifact.flag { name, on?, note? }` (human or agent; `on` defaults to true, `on: false` removes the flag). State in `state.json` `flags` (newest first, at most 5; flagging again moves it to the front; an artifact removed takes its flag with it). It creates no task, injects nothing, and never moves the view.
- **Event and push.** `FLAG` (src the flagger, `data { name, on, by, note? }`), shown by `conn-live watch` and in the record ("the human flagged x.md FYI"). SSE `flags { flags }`; the snapshot and `/api/config` history carry `flags`, so a reload keeps them.
- **What the room reads.** Voices: one line per flag in "Right now" ("the human flagged "Title" (x.md) FYI at 07:57: ... Never bring the flag up or act on it yourself; if asked what was flagged, say it."), clock times only, so the cached prefix survives. Jobs: one "Flagged FYI" line in the director's brain prompt; named agents see `[flagged FYI]` beside the name in their room list.
- **App.** Right click a stage tab: "Flag FYI" or "Remove flag". A flagged tab shows a small amber flag after its title; its tooltip says who flagged it and when. The flag is both a reminder for the human and context for the agents.


## v1.9 meeting discipline: a time budget, outcomes agreed, a deliverable, speak or chat (binding; 10 Dec, north star "Productive"; design and risks in the design notes)

- **Config.** `meeting { budget_min?, nudges (default true), speech_guard (default true) }`; `settings.set { meeting }` applies now. `budget_min` is the session's starting budget in minutes.
- **State.** `state.json` `meeting { budget_min, set_by, set_at, shares { item: minutes }, spent { item: ms }, now { id, since }, nudged { half|ten|wrap|end|over:<item>: iso }, outcomes { item: { decision?, next_steps?: [{ step, owner?, due? }], outcome?, open_question?, by, at, confirmed, confirmed_by?, confirmed_at? } } }`. Time on an item accrues while it is `now` and after `started_at`; the agenda's commit banks it when the item stops being now.
- **Actions.**
  - `meeting.budget { minutes? (0..480, 0 clears), add? (-480..480), shares?: [{ item, minutes }] }` (human, voice, agent; voice `set_time_budget`, host only) -> `{ budget_min, planned, time }`. A later end re-arms the thresholds ahead of it. `TIME` line, src the setter.
  - `agenda.close { item, decision?, next_steps?, outcome?, open_question?, park?, confirmed?, next? (true | item id) }` (all; voice `close_item`, host only). Records the outcome, writes its one line (`outcomeLine`: "Decision: X. Next: Y (Owner, when). Open: Z") as the agenda outcome, sets done (or parked), starts `next`. Needs a decision, next steps, an outcome or `park`. `item` + `confirmed` alone confirms (or unconfirms) the recorded outcome. The human's close is confirmed; the host's returns `read_back` and an instruction to say it in one line and wait; anyone else's injects `[OUTCOME] ...` (when_idle) for the host to read back. `OUTCOME` line. At each close, `usage.snapshot { item }` runs silently when that action exists.
  - `meeting.deliverable {}` (all, live; voice `write_outcomes`, host only) writes `artifacts/outcomes.md` and focuses it. `room.end` does the same before the room leaves `active` (failure is an ERROR line, never a blocked end).
  - `room.say` gains `whole` (boolean) and returns `diverted` (the reasons) and `said` (the words spoken) when the speech guard moved the line to the chat.
- **outcomes.md.** `# Outcomes: <title>`, the date, start and end clock times, minutes against the budget; then `## Decisions`, `## Next steps` (table: step, owner, when, from; a step with no owner shows **no owner**), `## Artifacts made` (written since the room opened, version, writer), `## Open questions` (items not closed, parked, open questions recorded, outcomes to confirm, owners missing), `## Time against plan` (planned, spent, "(over)" past a minute of slack, between items, total). No spend: at most one line naming the usage report artifact when one exists.
- **Context.** The host's "Right now" carries one line, clock times only, byte-stable until the budget or agenda changes: `- Time: <B> min budget, HH:MM to HH:MM. On <item> since HH:MM, planned N min. Next: ... ` A silent `[TIME] HH:MM: <status line>. Context only.` item every 5 minutes. `room.status` and `/api/status` carry `time { line, budget_min, elapsed_min, left_min, now, open }`.
- **Nudges.** A 15 s sweep: `half` (budgets of 20 min or more), `ten` (10 min left, or a quarter of a shorter budget), `wrap` (the last tenth, at least 3 min), `end`, `over:<item>` (the item on now past its planned share, plans of 2 min or more). Each once; several due: the most urgent is delivered, the ones it covers are marked. Delivered as a `[TIME] ...` inject with `respond: when_idle` carrying one suggested line and the three answers; held while an agent holds the floor or a walkthrough plays (at most 3 min, then context only); context only (`respond: no`) when quiet or `meeting.nudges` is false. A thin host speaks the line with `hostSay`. `TIME` line, src `system`, `data { kind, line, budget_min, elapsed_min, left_min, now, open, say, spoken }`.
- **Speech guard.** Superseded by "B58 talk to the human" below. Was: `speechShape(text)` (server/speech.mjs): `list | markdown | link | code | numbers | long` (long: over 300 characters, or more than 4 sentences and over 240). A line that fails, in `room.say` (every agent line, room-block `say`, floor answers, stand-ins; walkthrough steps excepted), is posted to the chat whole (`CHAT`, `data { msg, diverted, said }`) and only `spokenPointer()` is spoken. `scripts/speech-shape.mjs <session>... [--md] [--json]` reports it over a recorded room (agents guarded, host for the record).
- **SSE and snapshot.** `meeting { budget_min, set_by, started_at, ended_at, now { id, since }, items [{ id, planned_min, spent_ms }], outcomes { item: {..., line } } }`, pushed on every change; the snapshot carries `meeting`. The app ticks the clock between pushes.
- **UI.** The top bar clock is one quiet element: time left with a budget (amber in the wrap-up, red when over), elapsed without; detail on hover; click for the budget chips. The agenda popover: one quiet "spent/planned" on the current row, time on hover for the rest, "Close..." opens an outcome field, an unconfirmed outcome shows "Confirm". Nothing about spend or usage in either.
- **Rules every agent reads.** Persona rules 22 (speak or chat) and 23 (keep the time), the Tools and closing sections (close_item, set_time_budget, write_outcomes); skill/agent/prompt.md and voice.md (speak or chat; usage.report at an item's close and the room's end, silently); skill/director/room.md (time, speak or chat, outcomes).
## v1.10 agent-native parity (binding; 10 Dec: "everything in the UI is changeable by the agent"; audit in the design notes)

Every human control in the app has an action an agent can call; the voice host reaches the human-facing ones by voice through two compact tools, `set_view` (what is on screen) and `set_ui` (the human's own controls).

- **`ui.get`** (anyone, read-only) answers `{ ui: { captions, captions_mode, muted, held, theme, unmute_by }, archived: [{ name, by, at }] }`. `theme` is `null` until someone sets it (each device keeps its own until then).
- **`ui.set { captions?, captions_mode?, mute?, hold?, theme?, stop?, archive?, unarchive?, flag?, unflag?, reason? }`** (human, voice, agent). Answers `{ ui, archived, changed: [...] }` (a voice also gets a one-line note: confirm in two or three words). Host voice tool `set_ui { captions, captions_mode, mute, hold, theme, archive, unarchive, flag }`.
  - `captions_mode`: `both` (default), `me` (only the human's words, to check the transcription), `agents` (only what the voices say). Setting a mode turns captions on. Captions are stored in view.json and are not layout: they apply at once, even inside the human-wins window, and never become a proposal.
  - `mute` and `hold` (the dock's Pause) are stored in `state.json` `ui` and pushed; the tab holding the mic obeys. A hold is cleared when the server starts. `stop: true` cuts whoever is speaking and is not stored. `theme`: `light | dark | system`, pushed to every tab (also `settings.set { theme }`).
  - `archive` / `unarchive` / `flag` / `unflag` name an artifact (as `artifact.archive` and `artifact.flag`).
- **Unmute privacy.** Anyone may mute the human. `mute: false` and `hold: false` from anyone but the human depend on `room.unmute_by` (config, `host | agents | human`, default `host`; Settings > Audio > Who can unmute you):
  - `host`: only the voice host, and only within 60 s of a human chat line asking for it ("unmute me", "I'm back", "let me talk", "carry on", "resume"); a muted mic hears nothing, so the ask is typed or the human uses the toast. Otherwise 403 naming the rule.
  - `agents`: any agent. `human`: nobody but the human.
  - Only the human may change `room.unmute_by`: `settings.set` from an agent gets 403.
- **`artifact.archive { name, on?, reason? }`** (human, agent; `on` defaults to true). Takes an artifact off the tab bar without deleting it: the file and its versions stay; `state.json` `archived[name] = { by, at }`. Archiving the shown tab moves the stage to the split's other side or the newest other artifact, or hides the stage when none is left. Opening it again by any path (`view.set` focus or beside, `artifact.open`, `set_view`, a write or URL that opens it, a tab click) unarchives it. Removing the file drops its entry. `artifact.list { archived: true }` lists only archived ones; every listed artifact carries `archived: true` when it is.
- **`view.set { close: "panel" | "stage" }`** hides that region (`set_view { close }` for the host: "close the settings"). Hiding is still a suggestion from an agent unless the human asked (the v1.6 rule). `view.set { captions_mode }` works as in `ui.set`.
- **Events.** `UI` (src the caller, never the human: "Claude muted the human - reason") and `ARCHIVE` (src the archiver, `data { name, on, by }`); both in `conn-live watch` and the record.
- **SSE.** `ui { ui, by, reason?, mute?, hold?, theme?, stop? }` and `archived { archived, name, on, by }`; the `artifact` push carries `archived`. The snapshot and `/api/config` history carry `ui`.
- **What the voices read.** "Right now" lists artifacts without the archived ones, then one line: `- Archived (off the tab bar; set_ui unarchive="<name>" brings one back): a, b.` (newest 5).
- **App.** Dock: right-click Captions for Everyone / Just me / Just the agents / Hide; the button reads "My captions" or "Agent captions" in those modes. Settings > Captions > Whose words; Settings > Audio > Who can unmute you. Tab menu: Archive. Stage header: an Archived menu (count, click to bring back); Assets > Archived with Restore. An agent's mute, pause or archive shows a toast with Unmute, Resume or Undo.

## v1.11 the usage ledger: every token the room spends, by agent, component and agenda item (binding; 10 Dec, north star "Cost"; code: server/usage.mjs, server/usage-room.mjs, server/prices.mjs)

- **The ledger.** `<session>/usage.jsonl`, one record per model call, rebuilt idempotently from the room's own logs (merge by a stable `id`, replace when changed, atomic write) plus a cursor `.usage-cursor.json` (byte offsets per transcript, held turns). Record: `{ id, ts, run, item, agent, sub?, component, provider, model, input_uncached, input_cached, cache_write, output, audio_in, audio_out, seconds?, cost_usd, cost_basis, tools {name: n}, errors [..], status?, ms?, estimated?, source }`. `component`: `host` (the realtime voice: RT response.done), `thin` (THIN), `captions` (live transcription and the host's STT), `tts` (an agent line rendered to speech), `job` (jobs/j*.jsonl: Claude Code stream-json with result modelUsage, Codex, Antigravity; and VISION reads), `session` (a live Claude Code or Codex session acting in the room), `report` (usage.report). `cost_basis`: `api` (paid by key) or `api-equivalent on subscription` (Claude Code, Codex and Antigravity on a plan, priced at list).
- **Runs and items.** A run starts at `CONNECT` "controlling tab" (or the first STT) and ends at `END`; a record outside every run has `run: null`. `item` is the agenda item that was `now` at the record's time (AGENDA events; agenda.md when the agenda never changed).
- **Sessions.** A transcript under `~/.claude/projects` (or `CONN_LIVE_CLAUDE_PROJECTS`) and `~/.codex/sessions` (or `CONN_LIVE_CODEX_SESSIONS`) counts when, inside a run (end plus 60 s), it runs `conn-live` or names the session folder; its agent is the majority of `--as <id>` / `CONN_LIVE_AS` (none: the director). Turns before the first mention in a run are held and released when it comes. Subagent files inherit the parent's agent and carry `sub`. Config: `usage.transcripts { participantId: folder or cwd }` pins a session, `usage.sessions: false` turns transcripts off, `usage.billing { participantId: "api" | "subscription" }` overrides the basis.
- **Prices.** `server/prices.mjs` is the only table (per model: in, cached, cache write 5m and 1h, out, audio, per minute; a source URL and the date read). Unknown models stay unpriced (`cost_usd: null`) and are named in the report.
- **TTS.** Every rendered agent line logs `RT` with `data { tts: true, provider, model, seconds, input_tokens, chars, cost_usd }` (B226: `chars` is what the provider was sent, tags included; ElevenLabs is priced per character, Gemini by text and audio tokens, OpenAI by text tokens and minutes; the ledger's `tts` rows carry `provider` and `chars`) and adds to the counters `tts_seconds`, `tts_usd`, `cost_usd`. Older rooms are estimated from audio/ (128 kbps), marked `estimated`.
- **Actions.**
  - `usage.report { item?, model, provider, input, cached_input?, cache_write?, output, cost_usd?, cost_basis?, tools? {name: n}, errors? [..], note? }` (agents). For spend the room cannot read itself (a remote agent, another engine). `USAGE` line, `data { report }`; a `report` record. Agents call it at an item's close and at the room's end, silently.
  - `usage.snapshot { item? }` (all) harvests now and logs one quiet `USAGE` line, `data { snapshot: true, item, run, total, by_component, by_agent }`: never spoken, never in the chat or the agenda. `agenda.close` runs it at each close (v1.9).
  - `usage.summary { item?, run? }` (all, read only, not logged) -> `{ run, runs, summary, all { total, hours, per_hour }, notes, harvested_at }`; harvests in the background when older than 15 s. `summary` = `{ total, hours, per_hour, by_agent, by_component, by_model, by_basis, by_item, by_run, audit { tools, mcp, errors, error_count, retries, slowest_jobs } }`.
- **room.end** harvests and writes `artifacts/usage-report.md` (totals, per agent, component, item and model, cached share, $/hour, the audit, what is not covered).
- **CLI.** `node scripts/usage-ledger.mjs <session> [--md] [--json] [--live] [--out <dir>] [--run N] [--item N] [--from ISO] [--to ISO] [--no-transcripts]`. `--out` leaves the session folder untouched.
- **UI.** Telemetry > Usage opens on "Room cost": total, per hour, cached share of input, output for the current call; one select (All sections, or one agenda item); per section, per agent, per component (cached share, output, $, a thin share bar). Refreshed every 15 s while open.
- **Not covered.** Quick web search inside the voice, generated images, and any engine with no transcript and no report. Harvests run in a child process so a large transcript never blocks the room.

## v1.12 the app reports its own errors (10 Dec, north star "Quality": UI bugs are measured, not guessed)

- `client.error` (who: human, i.e. the app): `{message, kind?: error|rejection|render, source?}`. Logged as a `BUG` event, at most 30 per room run; no speech, no chat.
- The app sends one report per distinct uncaught error or unhandled rejection, at most 30 per tab.
- `scripts/scorecard.mjs` counts `BUG` events under Quality "UI or artifact bugs seen". Visual bugs the app cannot see still need the human's flag.

## v1.13 named agents may use allowlisted MCP servers: exa (10 Dec: Neon researches with Exa)

- A named agent opts in with `"mcp": ["exa"]` on its participant entry (or `conn-live agents add gemini --mcp exa`, `agent.add { mcp }`). Only names in `AGENT_MCP` (`server/runtimes.mjs`) are accepted: today just `exa`. Any other name is a config error; so is `mcp` on a runtime whose adapter lacks `agentMcp` (only `antigravity` has it).
- `exa` runs `npx -y exa-mcp-server` (stdio). Its key: the process env `EXA_API_KEY`, else `~/.claude.json` `mcpServers.exa.env.EXA_API_KEY`. The job runner passes it in the job's env as `CONN_LIVE_MCP_EXA_KEY` (never argv, never logged); the bridge hands it only to the Exa server's env and strips it from agy's. No key: the agent runs without Exa and the room logs one `ERROR` line per agent and server (no key value).
- The agy bridge puts the server in ACP `mcpServers` for `session/new` and `session/load` (agy 1.5.28 honours it; the private `mcp_config.json` stays empty). The permission answerer allows a `call_mcp_tool` call only when agy reports `ServerName` in the opted-in set (not a pattern on the tool name), plus reads of that server's schema mirror (`<state>/antigravity-cli/mcp/<name>/`) and of this conversation's own tool-output spill files. Every other MCP call is refused; the watchdog still ends a job on any other completed execute; `mcp(*)` stays in the engine's deny list as a backstop. Steps show as `mcp:exa` / `exa: web_search_exa`.

## v1.14 presence: a watching agent is here; set_url opens a missing tab (binding; B38, B39, 10 Dec round 4)

Alpha (an `attached: true` named agent, a live Claude Code session) was watching the room when the human handed it the floor, and the room said "Alpha's live session is offline": the server had restarted at 09:58 and presence (`sessionLive`, B8) counted only recent actions. Presence now counts what a watching session does, survives a restart, and a hand-off waits for a sign before anyone is told the agent is offline. (Numbered after v1.13 on this branch; a branch merged meanwhile may also take v1.14: the section name is what to cite.)

- **Signs of a live session** (`markAgentSeen`, server/presence.mjs). A named agent's live session is here when, within `WATCH_MS` (95 s), it did any of: a CLI or MCP action as it (`--as <id>`), the heartbeat `director.ping` as it (`conn-live watch --as <id>` every 30 s; `feed -f --as <id>` too), a `transcript.read` as it (`transcript -f --as <id>` long-polls as the agent), a `GET /api/status?as=<id>` (`conn-live status --as <id>`); or it holds an SSE stream `GET /api/stream?as=<id>` open (live while open, seen when it closes). `?as=` counts only from the CLI channel with the session token, never from the app, a paired device or the tailnet, and only for a named agent (not the director, not a remote agent). `$CONN_LIVE_AS` stands in for `--as` on these commands.
- **Kept across a restart.** Each sign is written to `state.json` `agent_seen: { <id>: ISO }` (at most every 15 s per agent). A session seen within 5 minutes before the server started counts as live for `tasks.restart_grace_s` (default 120 s) after it, with no new sign; its heartbeat confirms it well inside that.
- **`room.status` `sessions`**: `{ <id>: { live, last_seen, via?: "action"|"heartbeat"|"status"|"stream", streaming?, restart_grace? } }` for every named agent that is attached or has shown a sign. **`attached`** (B170): `{ <id>: "here" | "not yet" }` for each `attached: true` named agent; `here` needs a sign since this server started or an open stream (a remembered session in its restart grace alone is `not yet` until its heartbeat lands). `conn-live start` prints the same after `ready`, and one line per agent when it arrives (for 10 minutes).
- **Not seen lately is not offline yet.** A task to an `attached: true` agent that is not live is `checking: true` (note "waiting for <Agent>'s live session") for `tasks.presence_wait_s` (default 12 s; 0 turns the wait off and gives B8 at once). `task.create` returns `routed: "checking"`, and its note tells the host to say nothing and never call the agent offline. Any sign of the session inside the window clears `checking` (no `session_back` line: nobody was told). None: the task becomes B8's offline task (note "waiting: <Agent>'s session is offline", the reminder, the cap), and only then the host is told once, when idle: as `[TASK tN addressed to <Agent>]` when the human asked it directly, as `[TASK tN waiting]` when the host handed it over.
- **A floor hand-off waits for it.** `hand_floor` to such an agent no longer declines at once: its floor task goes out (`checking`, so a watching session sees the `TASK` line), the result is `{ ok: true, to, holder: "agent", waiting: true, wait_s, task }`, the host says one short neutral holding line ("Over to Alpha, one moment.") and nothing about offline or away, and a `FLOOR` `{ kind: "checking", task, wait_s }` line logs it. The agent's first sign (it accepts, asks for the floor, acts, or its heartbeat lands) gives it the floor, also from whoever held it at the hand-off and still does (a presenter whose tour is paused), (`FLOOR` `{ kind: "session_here" }`; never taken from someone who got it meanwhile, never re-granted if it took it with `floor.request`). No sign by the end of the window: the task is `cancelled` (no `[TASK failed]` line), `FLOOR` `{ kind: "away", waited_s }`, and one `[FLOOR]` line tells the host, now, to say in one line that the agent is not answering and offer someone who is here.
- **The agent's side** (skill/agent/voice.md, Joining): run `conn-live watch --as <id>` in the background for the whole room; it prints only what concerns the agent (B169), and a `TASK` naming it is accepted, answered and delivered in one turn.
- **`artifact.set_url` with no tab by that name (B39)** opens a new URL tab under exactly that name (a bare name gets `.url`, and the same bare name moves that tab afterwards; its title is `title`, else the name), focuses it, and returns `{ artifact, created: true }`, the same as `conn-live artifact <url> --open --name`. An address already open in another tab is still brought forward (`existing: true`); a name that is some other artifact (`memo.md`) is still 404; a non-http(s) URL is still 400.
- Tests: test/agent-room.test.mjs (B38 checking window, restart grace, stream presence), test/director-away.test.mjs (the floor wait, its first sign, the cancel; status and stream `?as=` on the wire), test/server.test.mjs (B39).

## v1.15 the agenda follows the room (binding; B36, B37, 10 Dec round 4: "the agenda should automatically be reflecting the consensus of the room"; design, measurements and risks in the B37 design notes)

- **The host acts on any agenda ask.** `set_agenda_item` takes `text` from the host voice (reword an item when the human states or changes its goal, in their words); other voices still get 403. Its tool description and the persona: any agenda ask ("update the agenda", even "someone needs to...") is done at once with the tool, never asked back, then silent or "Done."; `outcome` is the answer once landed, never the goal. A voice's `add_agenda_item` writes nothing when an open item says the same in other words (`sameQuestion`); the result carries `duplicate: <id>`. With the keeper on, the thin brain's prompt gains rule 8: agenda asks are the keeper's, stay silent, never route them to the director.
- **The agenda keeps itself (B92, 11 Dec: "everything is fully automatic").** `server/agenda-keeper.mjs`; config `meeting.agenda_follow` (default true, applies now), `meeting.agenda_model` (default `gpt-6.1-terra`), `meeting.agenda_max` (default 5 open items). It follows what was **done** as well as what was said. It looks at two moments, never awaited: a completed human transcript that passes the word filter (six words or more, an agenda word, or a yes to someone else's line) and is not a walkthrough control; and 6 s after work the human asked for (by name or through the host) is delivered, unless one of his turns was judged since. Each look is one OpenAI Responses call (default tier, low reasoning, one forced function) on the agenda with its outcomes, the room's log (`roomLog`: the last 24 lines said, plus `[asked]`, `[done]`, `[failed]` and `[agenda]` lines for work, highlights, interruptions, walkthroughs and agenda moves, with "(3 min ago)" marks) and what is new. Calls run one at a time. Off without an OpenAI key; offline (`CONN_LIVE_FAKE_PROVIDERS=1`) a phrasing-rule fake.
- **A decision** is `agenda_decision { room_is_on, changes: [0 to 3 of { op, item, why_new, text, title, status, outcome, asked, reason }], reason }`. Ops: `start` (the room is on it), `close` (with a one-line outcome; on an item already done it corrects the outcome), `reopen`, `reword`, `add`, `park`. An item may close without ever having been now. Told that the agenda was not kept, it brings all of it up to date at once.
- **Rules held in code** (`refusal()`), whatever the model says: **an outcome may only use what the room said or did** (`ungrounded()`: every number, and most of the words, must be in the log, the turn or the agenda; a word like "decided" or "agreed" only when somebody used one); an ask to an agent (`why_new: request`) and an idea (`idea`) are never items unless he asks for it; an add or reword matching an open item is refused; no add past `agenda_max`; an item the human worded by hand is not reworded unless that turn asks; an outcome someone else wrote on an open item is kept when it closes, and an outcome someone else closed with is not corrected unless he asks; no unasked change within 60 s of a hand edit; unasked `start`s at least 30 s apart, and so are unasked rewords, adds and parks; an item just left is not started again within 60 s; a close, a reopen and anything asked for are never held back. The keeper commits 3 s after the turn (0 under a thin host) with `expected_rev` = the rev it decided on: any change in between wins (409, dropped), and the next look sees the same log, so nothing is lost.
- **A change** is one `AGENDA` event, src `system`, with `data.via: "keeper"`, `data.reason`, `data.asked`, `data.turn { item_id, seq, text, landed? }`. One decision is one chat message from `system` ("Agenda: closed 1. ...", "Agenda: on 2. ..."), and one context-only inject to the voices, with its last change: `[AGENDA] The agenda followed <human> (<reason>). It is on screen: do not announce it, read it out or ask about it[. <human> asked for it: if you have not answered yet, at most "Done."]. The agenda now: ...`. A thin host says "Done." for an asked change when the floor is free. A close is on the record as not confirmed (`meeting.outcomes[id].auto`), takes a usage snapshot, and is **not** read back aloud (the v1.9 read-back is for a close the host or an agent makes).
- **`KEEP`** (src `system`), one per model call: `data { turn, model, decision (the first change), changes? (all of them with their result, when more than one), reason, result: done | none | skipped: <rule> | error, ms, cost_usd, usage { input, cached, output }, error, msg?, totals { keeper_usd, keeper_turns, cost_usd } }`. `state.counters.keeper_usd` / `keeper_turns`. The usage ledger prices it as component `keeper`; the scorecard counts it.
- **Replay.** `node scripts/agenda-replay.mjs [--brain <model>|fake] [--runs N] [--json]` runs the cases in test/fixtures/agenda-replay.json; `--session <folder> [--until HH:MM]` runs a whole recorded room with the agenda kept by the keeper alone (everybody else's agenda changes ignored) and prints what it does on the room's clock. Read only.

## B41 bench work starts on its own; cards never show an agent's prompt (binding; 10 Dec: "what was this? It should be automatic")

Supersedes the accept step of "Proactive bench" (v1.6). Code: `server/bench.mjs`, `server/tasks.mjs`, `server/jobs.mjs`, `server/bus.mjs` (`headline`), `app/src/lib/crew.ts` (`headline`, `taskHeadline`).

- **Auto-accept.** **B278 (17 Dec, Test 7) reverses the default: `config.bench.auto_accept` is `false` unless a room sets it.** A proposal waits on the card with `Accept <Agent>` until the human says yes (his click, or his spoken yes relayed by the host voice or the director through `bench.accept`); a named agent calling `bench.accept` is refused (403). With `auto_accept: true`, as B41 had it: A bench proposal starts its work task the moment it arrives: no click, no host injection asking anyone to accept (the host gets one `[BENCH] Neon is reviewing ... ; nothing to accept or announce` line with `respond: "no"`). The invite tells each idle agent to be proactive within its role (its cast part, else its `role`) and decide on its own one productive thing to do meanwhile, with nobody approving it (10:19: "Agents should be proactive within their role and figure out productive ways to contribute"); it names it in one line that reads after "<Agent> is" ("reviewing the three V1 frames for item 2") and the room starts the work itself. With `auto_accept: false` the opt-in path stays: the card offers `Accept <Agent>` (and `Accept all N`) backed by `bench.accept`.
- **The card** (`bench-<id>`, `who: system`) is informational once work runs: one line per agent, `**Neon** is reviewing ...`, then `stopped`, `finished` or `could not finish` in place of `is` (a proposal that does not start with an -ing verb shows as `**Hermes**: <text>` with the state in brackets). Each running agent has a small Stop (`{ action: "bench.stop", quiet: true }`); a stopped one keeps it as done ("Stopped Neon"); a finished one has none. Chat actions may carry `quiet: true`: the app draws them smaller and muted.
- **`bench.stop { bench, agent? }`** (human, agent; live only): cancels that agent's work task (or all on the card) via `tasks.stop` and stops its job. `tasks.stop(id, { note }, by)` (any open task; B38's `tasks.cancel` only takes back a queued one) sets status `cancelled`, kills a job owner (`jobs.cancel`), drops a remote claim and refuses a later delivery (409). A job stopped this way posts `Stopped: <title>`. A bench work task that lands, fails or is cancelled updates its line (`bench.settled`).
- **Never the prompt on a card.** Every bench work task is titled by its proposal. Every task or job card (running, queued, done, requeued, a remote agent's presence line, the app's task strip and its tooltip, the crew orb note) shows the task's title, else `headline(ask)`: the first line, cut at a sentence end or word boundary within 100 characters (titles within 120). The full ask stays on the task, in the TASK and JOB+ feed events and in the job log (Telemetry).
- **No twin merge for bench tasks.** A bench invite or bench work task is never merged with a hand-off to the same agent (before this, an Accept within 15 s of the invite merged into the delivered invite and started nothing).

## B52 the cost panel leads with real API spend; plan agents are tokens; build work is apart (binding; 10 Dec round 4: "We should lead with the real API cost ... for the other agents it should be token consumption (input, cached input, output). The current cost is scary")

Extends v1.11. The Usage panel led with "$44.81 total, $98.40 per hour": about $3.20 of it was real cash (API keys: the realtime voice, transcription, TTS, the thin host); the rest was Claude Code and Antigravity tokens included in subscription plans, priced at list, and $28 of that was the director's builder subagents fixing backlog items in worktrees during the call, which is product work, not the meeting. Code: `server/usage.mjs` (`billingOf`, `workOf`, `workFor`, `serviceOf`, `summarize`, `toMarkdown`, `itemLine`), `server/usage-room.mjs` (`tag`), `server/actions.mjs` (`usage.tag`), `scripts/usage-ledger.mjs`, `scripts/scorecard.mjs`, `app/src/components/cost.tsx`.

- **Every record says who pays and whose work it is.** `billing`: `paid` (an API key pays real money: `cost_basis` `api`, or none) or `plan` (included in a subscription CLI plan: claude-code, codex, antigravity; `cost_basis` "api-equivalent on subscription"). `work`: `meeting` (default) or `build` (product work outside the meeting), with `work_why` on build records and `desc` (the Claude Code subagent's description from its `.meta.json`) on subagent records. Stamped at every harvest, including records an older harvest wrote, so a tag set later re-labels them. `config.usage.billing` also takes a participant id now (`{ "fable": "api" }`) besides a runtime; values `api` | `subscription` (`paid` | `plan` accepted).
- **How build work is identified**, in order (`workFor`): (1) `config.usage.work { "<pattern>": "build" | "meeting" }`, a case-insensitive substring of a subagent's id or description, a record id (`job:j12`) or a transcript path; (2) an explicit marker in a session's or subagent's first prompt: `[conn-live work: build]` or `[conn-live work: meeting]` (also `[work: build]`); (3) the default for a subagent with no marker: its brief mentions a worktree, or a backlog item next to the word backlog (`B41`), so it is build; (4) everything else is meeting work (the room's own jobs, the voice, the director's own turns, the attached agents and their subagents). Only subagent transcripts get the default in (3); a top-level session is build only by a marker or a pattern.
- **`usage.tag { match, work: build | meeting | clear }`** (human, agent) writes `config.usage.work[match]` (clear removes it) and starts a harvest; returns `{ work }`. Silent. For a builder the director already launched without the marker: `conn-live do usage.tag '{"match":"Fix B41","work":"build"}'`.
- **`summarize` adds** `paid { ...totals, per_hour, by_service }` (meeting work paid by key; services in order `voice` "Live voice model", `transcription` (the host's input STT), `captions` (live captions), `speech` (TTS), `thin` (the thin host), `other` (keeper, vision, keyed reports and jobs); each with `label` and `models`), `plan { ...totals, by_agent }` (meeting work on plans: tokens, `cost_usd` is the list-price equivalent), `build { ...totals, paid_usd, by_agent, by_task }` (by subagent description), `by_billing`, `by_work`; every aggregate gains `paid_usd`. `total` and `per_hour` stay as the blended list-price total; `by_item` counts meeting work only. paid + plan + build = total.
- **`usage.summary`** returns those; `all` gains `paid { cost_usd, per_hour }`. **`usage.snapshot`** leads its quiet line with paid ("Item 2 (Hiring): paid $0.41 (voice $0.30, captions $0.05); plan agents 1.2M in, 92% cached, 30.0k out") and its `USAGE` data carries `paid`, `plan`, `build`; still never spoken, never in the chat or the agenda (cost lives only in Telemetry).
- **The panel** (Telemetry > Usage; its words and order are B91's now), in order: (a) "Paid (API keys)": $ and $/h for the meeting, one row per service with its models and a share bar; (b) "Agents on plans": per agent (and its subagents) In (uncached plus cache writes), Cached in, Out, Cache share, with "list-price equivalent $X, included in plan" small under the name, and an "All plan agents" row; (c) "Build work (outside the meeting)": one collapsed line (tokens in, cache share, out), opening to one row per builder task; (d) "Details", collapsed: the blended list total and $/h, paid and list $ by section and by component, errors, updated time. The section select scopes all of it. The Telemetry footer and the Live voice table show paid only (director jobs read "plan").
- **`artifacts/usage-report.md`** and `node scripts/usage-ledger.mjs <session> [--md]` follow the same order: Paid by service, Agents on plans (tokens, list-price equivalent), Build work, then Details (blended total, runs, by agent, component, agenda item, model) and the audit.
- **Scorecard.** The Cost metric is now "Paid spend per hour (API keys, the meeting)" against the north-star target (under $10 an hour, then $20 a day): `value { paid_usd, usd_per_hour, usd_per_day_at_8h, call_hours, plan_tokens { input, input_cached, output, list_usd }, build_tokens | null }`. Amber or red for a gap only when the gap is paid (TTS, a keyed call with no price, a remote agent); unpriced plan tokens never change it. `detail.cost` gains `paid_usd`, `by_service`, `plan { by_agent }`, `build`; agenda rows' `usd` is paid. Without a ledger, a job on claude-code, codex or antigravity is plan, the rest paid.
- Tests: test/usage.test.mjs (billing and work stamps, the worktree default, the marker, `workFor` patterns, paid by service, plan by agent, build by task, the report order, the snapshot line, `usage.tag`), test/scorecard.test.mjs (paid scoring with plan and build apart).

## Walkthroughs in round 4: the deck's own position, questions answered inside the tour, slides that stream in (binding; B42, B43, B45, B48, B51, 10 Dec, Alpha V1 room)

Extends "Walkthroughs" (v1.6). Code: `server/walkthrough.mjs`, `server/actions.mjs`, `server/directives.mjs` (`playDirectives`), `app/src/components/walkthrough.tsx`, `scripts/scorecard.mjs` (`firstSlides`).

- **Pace (B42).** `pace` defaults to `auto` everywhere (`walkthrough.start`, the room block). The agent guide (`teaching.md`, `voice.md`, `room-block.md`, `prompt.md`), the action description and the host's instructions say: a readout or a deck plays through; `wait` only when the human asked to step through it. While a walkthrough runs, a human turn that asks it to run on its own (`asksAutoPace`: "autonomously", "on your own", "all the way", "without stopping", "straight through", "through the whole deck", with a go-on verb; any length) sets `pace: auto`, resumes it if it was waiting or paused, and is consumed like a control (no task). WALK `pace auto (asked to play on its own)`, `data.op: "pace"`.
- **The deck's own position (B43).** A step whose show is a Marver deck frame (`#/f/<deck>/<NN>-<slug>`, `frameOf`) carries `slide: NN` when the frame is in the walkthrough's deck (the deck of its first frame step). The state (`walkthrough.state`, SSE `walkthrough`, the snapshot) adds `deck`, `slide` (this step's slide, or the last deck slide before an inserted step), `slides` (`walkthrough.start { slides }`, else the highest slide seen) and `inserted: true` on a step added mid-tour. The stage bar reads `<title> · slide 6 of 11` (`· an answer` on an inserted step); without a deck, `step 4 of 9`. Every bar control has a tooltip naming what it does and its spoken equivalent; the label's tooltip says who presents, the pace, and that a question pauses it.
- **One deck, one walkthrough (B43).** `walkthrough.start` by the agent whose running (or last) walkthrough shows the same deck continues it: the same `id`, `title` and `why`, `slides` the larger of the two; the old run is not reported stopped, keeps the floor with the agent and never drops the bar (WALK `continued from slide N of M`, `data.op: "continue"`; a new one is `data.op: "start"`). No bench invite on a continuation. `walkthrough.control goto n` on a deck goes to the deck's slide `n` (the first non-inserted step showing it; 400 `slide n is not in this walkthrough (slides a to b)`); `-1` is the last step; a walkthrough without a deck keeps step numbers. Spoken "go to slide six" is the same.
- **`walkthrough.insert` (B45, B51; agent, live only)** `{ steps (1 to 12, the room-block step rules), at?: "now" | "next" | "end" (default "end"), then_say? (at most 400; "" shows that step silently) }` adds steps to the caller's running walkthrough: `end` appends (slides that land while it plays), `next` after the current step, `now` after the current step and played at once (cancelling a clip in flight); the tour then carries on by its pace. `then_say` replaces the line of the step right after the inserted ones (its clip re-rendered). A walkthrough holds at most 60 steps (400). The caller's walkthrough already ended: the steps continue it (same id and title, its pace). Not the caller's, or none: `{ ok: false }`. WALK `N steps added at the end | after step K[, playing now]`, `data.op: "insert"`.
- **A question mid-tour (B45, B48).** A question or longer turn still pauses the walkthrough (never stops it) and creates the presenter's task, whose ask now names the deck slide, says never to stop or restart the tour, asks for one answer in one clip through `walkthrough.insert` at `now` (a `show` when a new slide answers better, `then_say` trimmed against the answer) and quotes the next step's current line. A read-only job's room block from the presenter while its own walkthrough is paused or waiting is inserted at `now` the same way (`playDirectives` returns `{ walkthrough, said }`), never a new walkthrough. `walkthrough.control` takes `say`: on `resume`, `next`, `back`, `repeat` or `goto` the line of the step it lands on is replaced first.
- **Scorecard: ask to first slide (B51).** Speed metric `first_slide`, target 2 min or less (`TARGETS.first_slide_s`): for each new walkthrough (WALK `started`, not `continued`), its ask is the last request routed to its presenter in the 15 minutes before (each ask counted once); the time is from the end of that ask to the presenter's first LAYOUT or DIRECTIVE from the start. Value `{ median_s, longest_s, within, of }`, green when all are within, amber when some, red when none; rows in `detail.first_slides { by, walkthrough, ask_at, first_slide_s }`. On the round-4 room: median 71.5 s, longest 382 s, 7 of 8 within.

## Floor round 4: holding lines, the presenter's turns, no line lost (binding; B44, B54, B55, B56, B57, 10 Dec round 4, Alpha V1 room)

Code: `server/holding.mjs`, `server/floor.mjs`, `server/walkthrough.mjs`, `server/actions.mjs` (`floor.hand`), `server/http.mjs` (voice tools), `server/index.mjs` (`ctx.handFloor`, `ctx.holding`), `app/src/lib/voice/scheduler.ts`. Tests: `test/floor-round4.test.mjs` (the 10:12, 10:33, 10:34, 10:38 and 10:40 sequences replayed).

- **Holding lines (B44, B55, one mechanism; the words, the wait and the limits superseded by B132 at the end of this file).** After a spoken human turn (not a walkthrough control), if an agent owns it and nothing has been said for `HOLDING_MS` (3 s), the room says one short neutral line for that agent in the host's voice, a prerendered TTS clip: "<Agent> is checking the code." (the turn mentions code), "<Agent> is building it, a few minutes." (build words, or its status is writing), else "<Agent> is looking into it." It also sets the agent's doing state (`reading`, `writing`, `thinking`, the STATUS event and `agent-status` push) unless the agent set a busy status of its own since the turn. **Owner:** an open task to an agent created (or joined, `said_at`) since the turn from the human's own words (an addressed turn, a walkthrough question) or a floor hand-off for it (not private, bench or offline tasks); or the agent the human was answering (the last voice heard before the turn) setting a busy status since. **Never over anyone:** any VOICE or SAY since the turn (an "On it.", an answer, the host's own reply) means nothing to hold; the human talking or within 3 s of his last speech, the host responding, or a clip playing or rendering defers it (checked every 500 ms up to `OWNER_MS`, 6 s after the turn, then dropped); the clip goes out as an acknowledgement (`ack: true`, `holding: true`: the app drops it unplayed if anyone is speaking or the human talks). **Quiet mode:** the doing state only, no line. An agent at its model limit with no `fallback_model` gets neither (B40). At most one line per task (or per status change) and per turn. One `HOLDING` event (src `system`, `data { to, key, text | quiet }`). The app counts a clip that starts playing as the answer to the turn, so its 6 s stall watch no longer makes the host add "Mm-hm." after a holding line. Agents are told (skill/agent/SKILL.md section 1, voice.md) to say their own short ack first; the holding line is the floor's net.
- **"Go back" after a presentation is the presenter's (B54).** Within `PRESENTER_MS` (2 min) of a walkthrough's end, a human turn that names no agent and not the host, says "go back / the latest / the last ones / those / these / that one / that again / the slides / the deck / the frames / the screens" (a bare "you" is not enough: "can you add ten minutes to the budget" is the host's), does not go on with an open ask to an agent (B59), while the presenter is still the last voice heard, goes to the presenter by rule: `ctx.handFloor(presenter)` (the same `floor.hand` path as the host's `hand_floor`, in the host's name), so the presenter holds the floor with a floor task carrying the human's recent turns, and the host's reply is preempted. A WALK event (`data.presenter: true`) records it. **A failed `set_view` is never spoken:** its voice tool result is `{ ok: false, silent: true, note }` (nothing changed; do not mention it; hand_floor to the agent that showed it), never `{ error }`.
- **A turn naming another agent mid-walkthrough goes to that agent (B57).** While a walkthrough runs, a turn (not a control, not naming the host) that names an agent other than the presenter, and not the presenter, pauses the tour and hands that agent the floor at once (`ctx.handFloor`); no task goes to the presenter. "Continue" resumes the tour after that agent gives the floor back. `floor.hand` to an agent that already holds a floor someone else handed it returns `{ ok: true, already: true }` and creates no second task (Conn's own hand_floor 7 s later is a no-op).
- **No line lost when the floor moves; the named agent first (B56).**
  - `giveFloor` to the agent that already holds the stick keeps the same stick (its clips in flight, pending renders, spoken mark), now held: a hand to Alpha while its one line plays no longer forgets that line's fate.
  - `giveFloor` to an agent with lines waiting in its request plays those lines (they were silently discarded with the request).
  - A request's lines waiting behind a holder are in line, not stale: the `REQUEST_STALE_MS` clock (30 s) runs only while the floor is free (`request.since`).
  - The agent named in the human's latest turn (`ctx.namedTurn`, from his words only, not from being handed a floor) ranks first, then one addressed lately, then the director, then the oldest. Until that agent has issued a line that is not an acknowledgement, an agent he did not name waits for it, at most `NAMED_FIRST_MS` (10 s) after the turn.
  - A request dropped with lines (the conversation moved on, stale, withdrawn) is never quiet: the lines still go to the chat marked "not said aloud", and one FLOOR event `kind: "dropped"` (src the speaker, `data { who, why, lines }`, text "<Agent>'s line was NOT said aloud (why): ...; say it again with room.say if it still matters") is counted in `state.counters.floor.dropped` and shown by `conn-live watch` (with or without `--as`), so the speaker learns it was not heard.

## B40, B49, B50, B58: what the room knows about its people, and talking to them (binding; 10 Dec round 4, Alpha V1 room)

Code: `server/limits.mjs`, `server/speech.mjs`, `server/ui.mjs` (`mutedLine`), `server/memory.mjs` (Right now), `server/named-agents.mjs` (`SOURCES_RULE`), `server/jobs.mjs`, `server/directives.mjs` (`speakable`), `app/src/lib/crew.ts`. Tests: test/awareness.test.mjs, test/meeting.test.mjs (B58), test/scorecard.test.mjs.

- **B58 talk to the human (supersedes the v1.9 speech guard).** The human: "I don't want you to tell me to look at the chat. I want you to talk to me." `speechShape(text)` -> `{ ok, reasons, sentences, chars, spoken }`, reasons `list` (two or more bullet or numbered lines) | `table` (a markdown table) | `link` | `code` (a fence or code-shaped text) | `long` (over `SPEECH_LIMITS.chars`, 900 characters, about 150 words). Numbers, ordinals in prose ("First, ... Second, ...") and markdown emphasis are not reasons: spoken. `spoken` = `speakable(text)`: markdown marks out, list items and table rows as sentences (at most 6, then "And N more."), a URL as its site name, fenced code dropped, a `Sources:` line and everything after it dropped, at most 900 characters in whole sentences, a trailing lead-in colon made a full stop. It never contains a pointer to the chat.
  - `room.say { text, spoken?, whole?, replace? }`. `meeting.speech_guard` stays on by default. A line that is `ok` is said whole (as `spoken`: no markdown marks reach the voice). A line that is not: posted to the chat as written (`CHAT`, `data { msg, diverted, said }`), and the room says `spoken` (the agent's own sentences) else `shape.spoken`; the result carries `diverted` and `said`. Nothing speakable (code only): nothing is said, the result says so and asks for `spoken`. `whole: true` speaks the text as written.
  - The room-block `say` (and each step's) is at most 900 characters (`DIRECTIVE_LIMITS.say`); a floor answer without a block speaks `directives.speakable(answer)`, up to 900 characters (was 300). Sentences split only at punctuation followed by a space: "36.2%" and "notes.md" stay whole.
  - Persona rule 22: lists, links, code and tables go to `post_to_chat` and the host says the gist in a full sentence, never "it's in the chat". Skill (SKILL.md 1, voice.md, prompt.md, director room.md): speak the whole answer up to about 150 words; never "the rest is in the chat" or "see the chat"; `room.say { text, spoken }` for a list.
  - `scripts/speech-shape.mjs` and the scorecard's `chat_lines` use the same rule; the script prints what is said for each diverted line.
- **B40 a model limit is a room fact.** `state.json` `limits { <agent id>: { detail, until, source, at, fallback_model?, job? } }`.
  - `agent.status { state: "limited" | "ok", detail?, until? }` (agents): a live session that sees a usage or rate limit error says so (skill: `conn-live do agent.status --as <id> '{"state":"limited","detail":"...","until":"Dec 13"}'`); `ok` clears it. Real output by that agent (`task.deliver`, `room.say`) also clears it; nothing else does, so the `floor.release` or `task.decline` it does while bowing out keeps it.
  - **Limited with no `fallback_model`** (`cannotAnswer`, server/limits.mjs): no "On it.", no holding line, no bench invite, not offered as someone else. An ask to it still becomes its task, and the host is told to say so in one line and offer someone else (the `[TASK tN addressed to X]` line of an addressed turn, the `note` of a hand-off). `floor.hand` to it is declined (`{ ok: false, away: true, note }`). A hand-off the room made by rule (`ctx.handFloor`: B54, B57) that is declined releases the floor and gives the host that note as `[FLOOR] ...`.
  - Jobs: a failed job's output (result, error, stderr) is read by `limitOf()` for the engines' words (Claude Code "usage limit reached" / "You've hit your limit · resets ...", Codex "rate_limit_exceeded" / "usage limit", Gemini and agy "RESOURCE_EXHAUSTED" / "Quota exceeded", "Too Many Requests"); `until` from "resets <when>". It sets the limit (`source` = the runtime). A participant's `fallback_model` (config, string): the same job runs once more on it (a step "model limit: running again on <model>"), and while the agent is limited every new job for it runs on it (`jobModel`). A job that finishes clears the limit.
  - `AGENT` event, src the agent, `data { agent, event: "limited", detail, until, source, at, fallback_model?, job? }`, text `<Name>: model limit (resets <until>): <detail>[; its jobs switch to <model>]`; cleared: `data { agent, event: "limit_cleared", why }`. Each pushes a context refresh at once.
  - The orb: state `waiting`, note `Model limit[, resets <until>]`, until `limit_cleared` or a finished job of that agent.
  - The host's Right now, per limited agent: `- <Name> hit its model limit (since HH:MM[, resets <until>]): it cannot answer[ live; its background jobs run on <model>]. If <human> waits on it, tell them in one line and offer someone else.`
- **B50 the human's own mute is a room fact.** `ui.set { mute }` from the human (their mic button) now logs `UI`, src the human, `data { mute, by, human: true }`, text `<Human> is muted, listening` / `<Human> unmuted: can answer aloud again` (so `conn-live watch` prints it), stores `state.ui.muted_at`, and refreshes the voices at once. While muted: the host's Right now and every named agent's job prompt carry `<Human> is muted, listening (since HH:MM): <Human> hears everything but cannot answer aloud. Keep going (a presenter carries on); put any question for <Human> in the chat, never wait on a spoken reply.` Skill (SKILL.md 1): presenters keep their pace; questions for the human go to the chat while muted.
- **B49 a source per figure.** `SOURCES_RULE` (server/named-agents.mjs) is in every named agent's job prompt, the director's research job prompt and a remote agent's work prompt (not a document draft): every number, percentage, count, price or date maps to a `Sources:` line (the figure, the path or URL, where in it); a computed one is marked `derived: <how>`; an unsourced one is left out or said to be unknown; a reviewer checks each figure against its source and names any without one. The Sources list is never spoken (`speakable` in speech.mjs and directives.mjs stops at it). Persona rule 10: the host repeats a figure from an agent or a result only when it names its source; an uncited figure is never said. Skill SKILL.md 1: "Every figure has a source".

## B62-B65 a walkthrough keeps the stage, silent unless named, outcomes from the chat, bench hygiene (binding; 10 Dec, Alpha V1 room round 4)

- **B62, the stage during a walkthrough.** While a walkthrough runs (`ctx.walk.running()`), any agent's change of what is on the stage from someone other than the presenter is a proposal (the `view-proposal` toast, 30 s), never applied, with the reason "<presenter>'s walkthrough holds the floor". A paused tour lets a change the human asked for (`asked`) through; a background deliverable (`landResult`, which never passes `asked`) is a proposal even then. The doc stays in the tab bar to open after, and its chat line says "Wrote <doc>". The agent that holds the floor (handed to it mid-tour, B57) is exempt: what it shows to answer follows the ordinary view rules. Bench work never counts as a doc ask (`docAsked` is false for a task with `context.bench`: the room wrote that ask). The human's own view changes are never affected.
- **B63, silent unless named.** `voice.quiet { on: true }` from the director or an agent (CLI `conn-live quiet [on|off]`) is held quiet: `state.quiet_held`, the `FLOOR quiet` event's `data.held: true`, and a `[QUIET] Silent unless named` line. Naming the host permits one answer and the quiet stays: the permit (at most 30 s, its tool continuations included) ends when the human next speaks or types after the host has answered (`permit_end` on the `floor` push); until it has answered, a turn cut in two by a pause keeps it. only "you can talk again", `voice.quiet { on: false }` or Settings lift it. Quiet set by the human or the voice's `go_quiet` behaves as in v1.4 (the host's name lifts it). The director hardening a quiet the human set marks it held, with no second `[QUIET]` line. Persona: the host never repeats the human back verbatim or opens with "You said...", never says a bare backchannel ("mm-hm" alone), and never narrates itself ("I'll pause here and stay quiet"). The app's 6 s stall watch asks for no reply when the room is quiet, a walkthrough runs, or an agent other than the host owns the human's latest turn (`stallExcused`, `latestTurn`, app/src/lib/voice/logic.ts): an open task (queued, accepted, working) from the human to it was created or joined by that turn; or the turn does not name the host, the last voice before it (acknowledgements aside) was that agent, and the open task was created or moved in the last 2 minutes. **What the host would say on its own** about an agent that is not there (`tellHost`, server/floor.mjs: the B38 hand-off wait and its "not answering" line, an offline or model-limited agent's task) is context only in held quiet (`respond: "no"`); a hand-off nobody picked up shows as one chat line. The room's own ack line (B44) is not a host backchannel.
- **B64, outcomes from the chat; items with two questions.** outcomes.md harvests labelled chat lines (`harvestDecisions`, server/meeting.mjs): a line (or a sentence) starting `Decision:` from anyone is listed under Decisions as "Decided in the room (<who>, <hh:mm>)"; `Correction:` from the same author replaces their latest decision (marked corrected); `Recommendation:`, `I recommend ...` or `My take ...:` from an agent is listed under "Proposed, not yet decided". Private messages and lines before the call started are skipped; repeats and lines already in an agenda outcome are dropped. `close_item` on an item whose text holds two questions ("X, then Y"; "X? Y?", `itemQuestions`) checks the outcome against each: a part the outcome shares no key word with, when another part is answered, becomes the outcome's `open_question` (`unanswered: true`), and the result carries `unanswered` and an `ask` telling the closer to answer it or leave it open. An explicit `open_question` or `park` skips the check.
- **Bench work gives way.** A named agent runs one job at a time, so an ask to it from the human (or handed over by the voice, or a floor hand-off) stops its running or queued bench job, invite or work (`bench.yieldTo`): the task is cancelled, its card line says stopped.
- **B65, bench hygiene.** An agent with an unanswered bench proposal (not accepted, in any round) is not invited again. A proposal that repeats an earlier one of the same agent (`sameProposal`: 60% of the shorter one's words of four letters or more in common) is dropped with a `CHAT` feed line "repeated an earlier proposal", never shown or started. A named agent's doc is named by `fileSlug`: its `# Title` (or first line), the lead before a colon when that is a short label, parentheses removed, at most five words. A named job's context lists the folders under the search and memory roots (`rootsMap`: breadth first, three levels, skipping hidden, node_modules, dist, build and the like, at most 40 names a folder and about 2,500 characters), so the agent uses real paths instead of guessing.

## B59 a delivered task posts only its answer; B60 the agents' clips match the realtime voice (binding; 10 Dec round 4: "Why is it saying what I said?", "Alpha keeps messaging the same thing?", "the Neon voice is way less loud than the live agent?")

Code: `server/chat-answer.mjs` (`chatAnswer`, `stripPreamble`, `isInternalNote`, `sameWords`), `server/tasks.mjs` (`deliverNow`, `fragmentOf`, `joinFragment`), `server/walkthrough.mjs`, `server/session.mjs` (`gone`), `app/src/lib/loudness.ts`, `app/src/lib/clip-level.ts`, `app/src/lib/audio.ts` (`setClipGain`, `voiceLevel`). Supersedes the "**tN** <headline>" heading on answer cards (B41 kept it; the card is now the answer alone).

- **The card is the answer.** A delivered task's chat card carries only what is meant for the human: no task id, no headline, no quote of the human, no sentence of the task's own text, no `Answering <name>: "..."` / `<name> said ...: "..."` / `You asked: "..."` preamble (stripped from a live session's summary and a job's answer alike).
- **Notes stay in the feed.** A summary that is only the agent's bookkeeping (every clause shaped like "holding", "handed to Neon", "for Neon (...)", "said it aloud", "done", "nothing to add"; under 220 characters) posts no card. Each shape matches the bare bookkeeping only, anchored at both ends (an aside in parentheses may follow): "Done: the deck has 8 slides", "Holding the price at $29 ..." and "Alpha has 8 slides" are answers; when unsure the text is kept. A quoted block (`> ...`) on top is stripped only when it quotes the ask. Its words go on the `TASK tN delivered by X (its note, kept out of the chat: ...)` line; the host gets one `respond: "no"` line ending "say nothing about it". A named agent's or remote agent's progress card for that task is withdrawn: `chatPost({ id, gone: true })`, carried on a `CHAT` event so a restart drops it too; the app removes it (`ChatMessage.gone`). A remote agent's card with nothing for the human keeps its steps and reads `Done.`.
- **Said aloud: a quiet copy, not a second message.** When the answer was spoken (a named agent's room block, or a live session's `task.deliver { aloud: true }` after `room.say`) and the written answer is the same words (`sameWords`), the card is `{ spoken: true, text: <the spoken words> }`, in place of the agent's own job card: the app draws it small, muted and italic with a speaker icon and "said aloud", no toast; `chat.md` marks it "(said aloud)"; `transcript.md` leaves it out (the VOICE line is the record). A written answer that says more than the voice did is an ordinary card.
- **`task.deliver` schema**: `summary` is "the answer for the human (or a short note on what you did)"; new `aloud: boolean` ("you already said the answer aloud with room.say").
- **Fragments are one task.** The human's spoken words to the same agent within `tasks.fragment_merge_s` (default 8; 0 turns it off) of the last fragment, while that task is open, join it: `tasks.create({ said })` (a walkthrough question passes the human's words; a spoken `"Alpha, ..."` turn is its own `said`; a typed chat message never merges, nor a floor hand-off, bench work, a private ask or a remote agent's task). The task's quoted words grow in place (`said: [...]`, `said_at`), one `TASK tN the human went on (one task, not a new one): "..."` line tells its agent; `create` returns `routed: "merged"`. A job that already took the shorter ask is stopped silently (its card withdrawn, no "Stopped") and a new job takes the whole ask. A walkthrough question task is titled `Question at step N`. **The rest of an ask, with no name in it** (`tasks.goOn`, `goesOn`): a spoken turn that names nobody, within the same window of the human's last words to an agent, joins that open task when it reads as their continuation (it opens with "...", in lower case or with "specifically", "versus", "for", "and" and the like, or the last words trailed off), and the host is told to say nothing; its reply to those words is stopped, or dropped when it starts just after the join (`dropReply`). The window is timed from when the human spoke again, not from when the transcript landed (seconds later), and words that follow within `RESUME_MS` (1.5 s) of the last ones are the same breath: they join unless they open a new request ("can you open..."). A question, a request, a backchannel or a word about the room (agenda, notes, stage) is a new turn, for the host. While a walkthrough runs its own routing applies.
- **B60 loudness matching.** Every agent clip (`say` SSE, played by the app's clip element) is fetched and decoded once at enqueue and measured: the gated mean power of 50 ms frames (absolute gate -55 dBFS, relative gate -20 dB, as BS.1770 gating does) and the sample peak (`speechLevel`). It plays through a Web Audio GainNode and a limiter (threshold -2 dBFS, ratio 20) at `clipGain(level, target, { ceilingDb: 2 })`: target minus level, clamped to +12 / -12 dB, and never pushing the peak more than 2 dB over full scale (the limiter takes that back; the pure default ceiling is -1 dBFS). The target is the realtime voices' own speech level, measured the same way from their streams' analysers while they talk (`LiveLevel`, the last ~2400 speech frames, silence ignored), -18 dBFS until 60 speech frames were heard. Measured on 10 Dec: gpt-4o-mini-tts clips sit at -21.5 to -25.4 dBFS gated, peaks -6 to -10 dBFS. A clip not measured yet starts at its speaker's last measured level and glides to its own (B66). Without a Web Audio route (no gesture yet) the element volume can only cut.

## B66 a line is heard while it is still being rendered (binding; round 4 replay, 10 Dec: Neon's 20 s answer started about 3 s after its text was ready)

Code: `server/clips.mjs`, `server/providers.mjs` (`tts`), `server/actions.mjs` (`renderLine`, `issueLine`), `server/http.mjs` (`serveSessionFile`), `server/floor.mjs` (`onClipWhole`, `waitClip`), `app/src/lib/clip-level.ts`. Tests: the B66 block of `test/floor-round4.test.mjs`.

- **One clip, one url, one fate, as before.** A line (`room.say`, an agent's handed-over answer, a walkthrough step, the thin host, a holding line) is issued (`VOICE`, SSE `say`) on the first bytes from the speech provider, under the url it keeps. `room.say` returns then. Acknowledgements are still rendered whole ahead of time.
- **`GET /audio/:file` on a clip still growing** answers 200, chunked, with no `Content-Length`: every reader gets the clip from its first byte and then each piece as it lands, so a second tab, the loudness measure and a client that reconnects mid-clip all get the same whole audio. A request for part of it (any `Range` but `bytes=0-`; Safari probes with `bytes=0-1` and stalls on a stream with no length) waits for the whole file, so Safari and the iPhone start a line when they did before. `audio/<name>` is written once, when the clip is whole: a file there is always a complete line.
- **A clip that breaks off** (the provider fails, 10 s pass with no new audio, the room ends): its readers' connections are destroyed, so the player errors and reports `cut` (or `dropped`, nothing heard), and its url is a 404 from then on. The feed gets `ERROR` "<name>'s line broke off (...)" (`data { url, broke: true }`) and the chat the whole line, marked; neither when the room ended or the human had already cut the line. A failure before the first byte, or while the line waits behind its speaker's earlier one, is the `room.say` error it always was. A walkthrough pauses with "the line's audio broke off" and renders the line again on resume; a step whose clip broke before its turn is rendered again.
- **Timers.** The floor's hold is re-armed when the clip is whole, with its real length, and `waitClip` starts its clock then, so no timer runs out earlier than when a line was issued whole.
- **Metering** is per render, from the final byte count; a clip that broke off is metered for what arrived, `partial: true`.
- **Loudness.** A clip can only be measured whole, a few seconds into its playing. It starts at its speaker's last measured level (a voice not heard yet: `TYPICAL_CLIP`, the middle of the measured range, within 2 dB) and glides to its own over `LATE_GLIDE_S` (1.5 s). A clip that cannot be measured keeps the level it started with.

## B47 Conn is one of the crew (binding; 10 Dec round 4: "the live agent orb could be smaller / better integrated with the other agents")

Supersedes the host-orb size in v1.5 crew orbs (design conn-calm-states/06 B: "larger than the agents, centred"). Code: `app/src/components/call.tsx` (`OrbStage`, `HostLabel`), `app/src/lib/crew.ts` (`HOST_SCALE`, `crewSizeFor`, `hostBoxFor`, `layoutCrew`), `app/src/components/presence.tsx` (`disc`).

- **Same family.** On the call view Conn stays at the centre of the orbit but is drawn like an agent: the same body (a soft disc and a ring in its colour, `disc` on `HostPresence`), at most `HOST_SCALE` = 1.2x an agent's orb (`hostBoxFor` of the crew size that fits: when `layoutCrew` shrinks the crew, it lays it out around the smaller host, `hostRFor`, and the host is drawn at that size, its label moving up to it), and the agents' label under it: its name (13 px), then one status line (12 px): "Listening" in the human's green, "Thinking", "Ready", or the floor ("Alpha is speaking" in Alpha's colour); while Conn itself speaks, the line is the agents' "Speaking" with the three bars. The room's extra line stays under it, unchanged: "Still hearing you" with its Done button, muted, on hold, paused, errors. Clicking Conn still joins the call. The top bar and the phone keep their own host presence.
- **The orbit** is no longer sized by the host: its height is at least the crew stacked on one side (an orb x1.45, its label, a gap), so the agent who speaks (scaled 1.12, rings on) never runs into its neighbour (test/mechanics.test.mjs).
- The alternative the human did not get (Conn first in one row with the agents, no orbit) is in the round-4 screenshots; it loses the orbit's threads to the stage and needs its own narrow-pane layout.

## B53 agenda titles: one line per item, one line of detail (binding; 10 Dec round 4: "the agenda dropdown is too wordy")

Code: `server/agenda.mjs` (`titleOf`, `labelsOf`), `server/actions.mjs`, `server/agenda-keeper.mjs`, `app/src/components/agenda.tsx`.

- **The model.** An agenda item may carry `title` (a few words, at most 96 characters) and `detail` (at most 400), beside `text` (unchanged: the wording the voices and the record use). `agenda.md` keeps them as sub-lines under the item (`   - title: ...`, `   - detail: ...`, before `   - outcome: ...`). On the wire (`agenda` push, `GET /api/config`, `conn-live status`) every item has both, derived when none was given: a text of 48 characters or less is its own title (no detail); `Head: the rest` splits at the colon (title `Head`, detail the rest, capitalised); otherwise the title is the text cut at a word near 48 characters with `...` and the detail is the whole text. A given title with no detail shows the text as the detail when they differ.
- **Actions.** `agenda.add_item { text, title?, detail?, status? }` and `agenda.set_item { item, ..., title?, detail? }` (human, agents; the voice tools are unchanged). A new `text` drops the old `title` and `detail`; what is not given with it is derived again from the new text; `title`/`detail` alone is a change of its own (`AGENDA` line `<id> titled: <title>`).
- **The keeper** writes a title with every add and reword: `agenda_decision` gains `title` (2 to 5 words; strict, so it is in `required`, null for other ops); `KEEP` `data.decision.title`.
- **The dropdown** (popover and phone sheet): each item is its title on one line (ellipsis), then one line: the outcome when done or still to confirm (a parked item's too), else the detail. When either line is cut, a title alone included (or the item has both an outcome and a detail), a `more` link opens the whole item in place (`less` closes it); the outcome's Confirm stays at the end of its line. The top bar pill and the phone's "Now:" use the title.

## B76 the living orbs (binding; 11 Dec: of three directions Glass is "my favourite one by far"; transitions "very smooth, very organic, very natural")

Everyone but the human is a glass orb. This supersedes every earlier line here on dots, dot-matrix marks and identity chips.

- **Who never changes**: the glass colour and the real logo in it (`app/src/lib/orb-look.ts`, pure). Claude, Alpha and
  Neon have drawn looks; any other agent gets a glass made from its own colour, with its built-in logo or first letter.
  Conn is a pearl with no logo. The same colour is used for the agent's name, avatar, dots and threads, so a config
  colour on a known mark is not used: one agent, one colour, readable on both themes.
- **Doing is always the same gesture** (`app/src/components/living-orb.tsx`): calm lines breathe at rest; the voice opens
  them and sends rings out; sound comes in green while Conn hears the human; a light goes round two orbits while it
  thinks; a bar of clear glass passes over while it reads; a pen draws a line that never ends while it writes; an amber
  ring with a gap waits for the human; a closed ring and a check say done (held 6 s, then it rests; the words stay for
  the state's own time); away steps back inside its empty place.
- **One body for life.** A state is a pose of the same four lines, three lights and one glass. On a change every number
  goes on from where it is, at the speed it has, so any change may interrupt any other. Between the working verbs an orb
  waits 350 ms, so a burst of tool steps never flickers.
- **The real voice.** A speaking orb follows the sound this window plays (`signal()`), smoothed; if none has been heard
  900 ms into the turn (the sound plays in another window) it moves on its own. An agent that speaks while it edits a file
  shows both (`CrewEntry.also`).
- **Room for the lines.** The glass is `ORB_SHARE` of its box and the name starts at `orbLabelTop`: `layoutCrew` uses
  both, so nothing collides while someone speaks. Reduced motion shows the pose and holds it.

Also in this pass: the live pill gives way between the two sides of the top bar instead of covering them (B74), the
transcript shows a chat line's words, bold and links without the marks (`app/src/lib/inline-marks.ts`, B72), and in a
narrow document a comment's marker sits in the page's padding, never on the words (B71).

**Two rules that came with B66.** A short question said aloud to an agent, by name or through a floor hand-off, with no word
of work in it (`isQuickAsk`, `quickTask` in server/named-agents.mjs: a deck, a draft, a review, research... are work), is
answered as one: the job is told to answer in one to three sentences from what it knows, with one lookup at most, and runs
on the agent's `quick_model` when it has one (a participant field, beside `fallback_model`). Everything else, typed asks
included, keeps `model`. And the app cuts a spoken line for holding the floor too long only when its sound has stopped
moving: a full answer may run past the 45 s timeout.

A doing state the room gave an agent with a holding line (B44, B55) is taken back when the agent's job ends or it speaks or
writes; a status the agent set itself is never touched.

## B101 everything that changes on screen moves (binding; 11 Dec: "much more refined", "little things, but will make a big difference")

One small motion system, shared by everything; no motion library. Code: `app/src/lib/spring.ts` (the springs, pure),
`app/src/lib/motion.ts` (the page), `app/src/components/motion.tsx` (the React parts), `app/src/styles.css` ("the motion
system"), `app/src/components/words.tsx` (captions).

- **Layout first.** React puts everything at its final place at once; a move only draws the way there. A click, a scroll, a
  voice or a document never waits for one. After a change there is one pass before the paint: every place is read, then
  every gap is written. While panes move, their content already has its final size, so text is laid out once.
- **Three springs** (`FEEL`): `pane` (panes, the command bar: they lead, about 0.35 s), `orb` (orbs and their names: they
  follow, 14 ms after one another), `word` (captions). What CSS moves has two lengths, `--move-quick` (180 ms) and
  `--move-calm` (340 ms), and the pane spring's own curve, `--move-ease`; test/motion.test.mjs keeps CSS and code in step.
  Leaving is quicker than arriving.
- **Any change may interrupt any other.** A new gap is added to what is left of the old one and the speed is kept. Never
  add a keyframe animation for something that can be turned round: use a transition class or a glide.
- **Panes** (`Pane`) open out of the edge they share with their right neighbour (`seam`), else from the end of the row, and
  close back into it; the others are pushed. A pane that is resized keeps its page where the eye is: same line, same left
  edge, the letters grow on the way (`[data-page]`, `[data-mid]`; buttons at the right carry `[data-end]`). The stage is one
  tree whether it is a card or edge to edge (`StageCard bare`), so a layout change never reloads a page, an app or a board.
  `look()` runs before every view change and remembers the reader's line.
- **An orb is one body** (`body: "orb:<id>"`): one simulation and one position, wherever it is drawn. From the orbit to the
  live pill and back it flies, drawn at the size it is seen at. The place it left draws nothing. The pill shows everyone:
  while an agent leads, Conn rides with the others. One `body` is on screen in one place at a time; the presence stack at the
  top right has its own small orbs.
- **Captions.** The newest line rises in; the line before steps up, gets smaller and dims, and is the same line. Words keep
  their place in the row and glide when the row is centred anew; new ones fade in; rows roll up from below. An open line is
  bright except for its last two words, which may still change. `text-balance` is not used on a line that still grows.
- **Menus, popovers, lists and tips** open out of what opened them (one rule on `data-slot`). Toasts, dialogs, the pause, the
  walkthrough bar, the phone's sheets and the bar's buttons come and go with `Stay` and one of the `m-` classes. The End
  button opens to say "End session"; a second click within 450 ms does nothing.
- **Leaving the same way.** Closing a split, the page that goes slides out to its side while the other takes the room. An
  agent that leaves the room steps back and fades where it was (`useLeaving`, `keepLeaving`, class `m-leave`); the others
  make new places and the rows in the top bar close. Back within 0.36 s, it is the same orb.
- **Nothing is kept that has left.** A body is remembered for `FRESH_MS` (400 ms) after its last place is gone, for the place
  that comes next, then forgotten with its element (every caption line is a body); an orb's simulation the same.
  test/motion-memory.test.mjs holds this.
- **At once, with no motion:** reduced motion, a hidden tab, a window being resized, a gutter being dragged.

**Measured** (11 Dec, the design board in Chromium, 1440 x 1010 at 2x, a document and the live orbs on screen): no jump
between two frames in any layout change, also when it is interrupted every 60 to 200 ms; 60 frames a second (p95 16.8 ms).

## B94 the foot of the call (binding; 11 Dec)

`FOOT` (app/src/lib/crew.ts) holds every distance from the window's edge: the command bar 14 px above it in every layout (it
was 40, 28 edge to edge), the captions 18 px above the bar (14 in a narrow column), then the room the orbs leave free. The
call's column reaches the window's edge in every layout. The phone has its own bar, unchanged.

## B103 the logo and the tab icon are Conn's orb (binding; 11 Dec: "that kind of orb is the right logo for us")

Code: `app/src/lib/conn-mark.ts` (the drawing, pure), `app/src/components/conn-mark.tsx`. The glass is painted by the same
`glassBody` as the orbs.

- **Top bar:** the orb at rest in grey, with two of its lines, breathing every nine seconds (`MARK` = 1; the other two
  versions are on the board).
- **Browser tab:** at rest the whole ball; hearing you, green in a green ring; Conn speaks, its blue ball in a blue ring that
  beats; an agent speaks (B121, the human, 12 Dec), the whole orb takes its glass, inside and ring: the room passes the glass its orb has
  on screen (`lookOf` of its mark and colour, `TabState.glass`), so an agent that shares a known orb's colour keeps its own
  (from a colour alone, `speakerGlass` takes the known orb of that colour, else `lookOf`), and glides back to Conn's blue when it stops
  (`tabPose` carries the glass colour by colour, so the spring moves them); a body too pale for a light tab bar is taken a
  step toward its shade (`deeper`, REST's trick); thinking, a light that goes round; paused, on hold or ended, grey. An agent that waits for you adds an amber dot to
  any of these. It comes from the room's state (`tabStateOf`), not from the sound, so it is right in a background tab too.
  A picture is made when the state changes (one every 90 ms for half a second) and four times a second while someone speaks
  or Conn thinks; at rest none; in a hidden tab one per change. Only a picture that differs from the last is handed to the
  browser (B134), and inside a frame (the room drawn on a design canvas) none is made: no browser shows a frame's icon.
- **Still icons** (`icon.svg`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` and the first one in index.html) are
  made by the orb's code: `npm --prefix app run icons`. Run it when the orb changes.

## B134 what the room's tab costs (binding; 15 Dec: "the room is very slow ... opening a chat ... the animations")

Code: `app/src/lib/pace.ts`, `app/src/lib/event-window.ts`, `app/src/lib/keep.ts`; measured by `scripts/room-perf.mjs`
(offline: a fake realtime connection, four agents, a page and a Marver canvas on the stage; it prints the numbers below).

- **One clock, 60 pictures a second at most.** Everything that moves by itself draws on lib/motion.ts's one frame loop; a
  120 Hz screen is never drawn at 120. The audio levels are read at most 60 times a second.
- **An orb draws as often as it moves.** 60 a second while anything is on its way (a voice, a spring, a bead, a ring of
  sound); 30 once it rests, is away, done or asks (`CALM`) and every spring has landed; none while it is not on screen
  (scrolled away, a closed pane), and at once when it shows again or its state changes. Under reduced motion the still
  picture is drawn once and again only when it changes (its size, its logo arriving, a new state). The look is the same:
  the rest pose breathes over six seconds and its shadows turn once a minute.
- **The logo** beside the name draws 15 pictures a second on any screen. **The level bars** of the dock and the pill draw
  30, and write a bar's height only when it changed.
- **Events come in batches.** Events that arrive within 100 ms (`EVENT_BATCH_MS`) change the store once; a snapshot flushes
  what waits first. The page still keeps the newest 20000 (`MAX_EVENTS`: the usage and the telemetry read a long call).
- **The crew is worked out once.** The eight parts that read the crew share one second hand and one computation per change
  of the room.
- **A local app is loaded when it is shown, and let go only when nothing can be lost** (`app/src/lib/keep.ts`). A Marver
  canvas or another dev server in a frame is a whole web app, and a hidden frame keeps running. The stage loads an app the
  first time it is shown (never behind another tab before that), keeps it loaded, hidden, when another tab comes forward,
  and lets its frame go only when all of these hold: it has been off the stage a whole minute (`APP_LINGER_MS`, counted
  from when it left); no walkthrough is on (playing, paused or held); and it is a canvas that says when something is held
  (Marver 0.47.1 `held`) and holds nothing now (`mayUnload`, app/src/lib/canvas-messages.ts). An older canvas, an app that
  is no canvas and one still loading are kept, hidden. A canvas that announces `ready.sleeps` (Marver 0.48) follows the
  same rule: sleeping only stops its own timers, and nothing frees its memory while the frame stays loaded. One kept past
  its minute is asked again every 10 s (`RECHECK_MS`). While it is unloaded
  `canvas.state` reads `gone`, and the room still knows it as the canvas (`candidate`, before any other local app).
- **A canvas loading on the stage is waited for** (server/canvas.mjs). A local app on the stage that has not said a word
  yet (shown for the first time, or back after it was let go) is mounting: a move waits for its ready through the whole
  cold boot, the greeting included (`RETURN_WAIT_MS`, 10 s), instead of failing as not ready and falling back to its
  address; a read keeps its own short budget (the caller's timeout, at most `CONNECT_WAIT_MS`), so a slow canvas never holds
  up an answer about the screen. A canvas back after it was let go comes back as after a reload (B136): its state is read
  before the first move, and a walkthrough's page on it counts as no longer on screen, so a resumed step plays it again
  before its line. Only the browser tab that executes for a canvas speaks for it: another tab's frame going changes nothing.
- **Pictures keep to a grid** (`pacer`): deadlines 1/fps apart, so a 75, 90, 144 or 165 Hz screen gets the pace asked for
  (or its own rate when slower). Under reduced motion an orb's still is drawn again when its look changes (theme, logo,
  glass), not only its state.

**Measured** (15 Dec, `scripts/room-perf.mjs`: headless Chrome 1512 x 900 at 2x, a 60 Hz clock, a live call with a silent
mic, four agents at rest, a page on the stage; before = main at fa111c0):

| | before | after |
|---|---|---|
| canvas pictures a second, everyone at rest | 615 | 328 |
| requestAnimationFrame callbacks a second | 180 | 120 |
| renderer main thread busy, at rest | 9% | 7% |
| renderer CPU / GPU process CPU, at rest | 13% / 19% | 10% / 13% |
| JS heap after GC, start and after 5 min of call | 10 / 13 MB | 10 / 13 MB |

With the app's own Marver canvas beside the page (27 frames, each a scene of the room with its orbs): main thread 59% to
35%, renderer CPU 71% to 49%, GPU 112% to 77%; the canvas off the stage for a minute: JS heap 139 MB to 14 MB, frames 27 to
11 (the room alone has 5), renderer CPU 22% to 12% (measured before the review's conservative rule: the canvas measured
was a Marver 0.45, which says nothing of what it holds, and is now kept, hidden; a 0.47.1 canvas holding nothing goes). The heap, DOM nodes and listeners do not grow over a call (10 to 13 MB, 671 nodes, 281
listeners after 5 minutes, before and after): the weight of the 15 Dec tab (3.9 GB) was the frames it held, not a leak.
On a 120 Hz screen the old code drew every orb 120 times a second; now 60 at most and 30 at rest.

## B91 the cost panel in plain words (binding; 11 Dec; supersedes the panel part of B52)

Code: `app/src/components/cost.tsx`, `app/src/lib/cost-words.ts`. The ledger and its fields are unchanged.

- **In order:** "You pay", one number and about how much an hour; one row per part with a line that says what it does
  (Conn's voice; Your words, written down; Live captions; The agents' voices; Background helper, which the code calls the
  thin host; Small jobs). Then "Included in your plans: no extra cost", with what each agent read and wrote. Then, folded:
  "Other work during the call" (the ledger's `build`), "Details", and the live voice's numbers.
- **Details** holds what was paid by agenda topic (it replaces the section filter), the tokens of each agent (new, reused,
  written), and "Without your plans": what it would all cost at public prices ("blended list" until now).
- An amount under a cent says "under 1 cent". A new service in `SERVICES` (server/usage.mjs) needs its words in `SERVICE`:
  test/cost-words.test.mjs fails without them.

## B99 pages: a light artifact agents write fast, point at and operate (binding for the slice; the human, 11 Dec; design and measurements in the B99 design notes)

A **page** is an `.html` artifact. Two kinds, told apart by content, never by name: a *fragment* (no `<html>`, no doctype, no `<script>`) gets the house look (`server/page/house.css`) and no script of its own runs; a *complete document or anything with a script* keeps its own look and runs its script. The file is never rewritten; what the room works out is in `artifacts/.pages/<name>.json` `{ version, memory, state }` (hidden, as `.versions` and `.comments` are).

- **Parts.** `server/page-parts.mjs` names every part: blocks by their own short name (`costs`, `option-b`, `money-flow`), pieces inside them (`prices/pro` a row, `prices/pro/cost` a cell, `setup/3-7` lines of code, `costs/p2` a paragraph). An author's `id` wins; else a part keeps the name of the part it was in the version before (label, then words, then place), and a name that went is kept for a restore. `artifact.parts({ name?, part? })` lists them in short lines, with the controls; `artifact.read({ name, part })` and `artifact.edit({ name?, part, html | find + with | op })` work on one.
- **Comments.** `comment.add` takes `part` (alone, or with a `quote`). `comment.list` adds `spot: { how, part?, quote? }`: `exact`, `close` (reworded: `quote` is what stands there now), `part` (the words went, the comment stays on their part), `gone` (then `outdated` is true).
- **Direction.** `view.stage` has `zoom` (a part) and `text` (0.8 to 2). `artifact.highlight({ name?, highlight?, zoom?, text? })` (and `view.set`, the voice's `set_view`) names a part in plain words; the server puts the part's name in the view, so undo, proposals and every screen work as before. `view.moved` (the app, on the human's scroll, key or click in a page) starts the 20 second rule, and for it an earlier "asked" does not count; words said after it do. In the frame, the human's input ends an agent's move where it stands. A walkthrough step may show `"plan.html#costs"` or `"plan.html#prices zoom"`.
- **Controls.** Native named elements declare them (choice, number, text, on/off, fold, button with `data-set`), `<output data-calc>` what is worked out from them (`calc`, read by hand on both sides, never `eval`). `artifact.use({ name?, control, value? })` checks the value against the declaration, keeps the state on the server, and returns the whole state. An agent is refused for 20 s after the human used a control there, whatever else he asks to see meanwhile (checked in the same turn as the write). A button pressed by an agent comes back to the frames as values: only a page with its own script has its button clicked, once.
- **Writing.** `artifact.append({ name, html, done?, base_version? })`, or an engine's answer after a line `---PAGE---` (jobs.mjs `partial` output): the artifact is listed with `writing: true`, SSE `page { name, by, at, text }` carries the pieces, and the finished page is one version. SSE `page-state { name, state, control, by }` carries a control's change.
- **Nothing is lost or overwritten.** A page being written starts from a version and lands only on that version. If someone changed it meanwhile, theirs stays and the new one is kept beside it (`plan-neon.html`; the result has `beside`); the same holds for a doc or page a job revises, against the version it was when the job started. An append over a page the human wrote last needs `base_version`. A write that fails keeps the draft. A page whose writer stopped (a failed job, three silent minutes, the room closing, past 1 MB) is kept with an "Unfinished" note, never over a finished one. Only the first megabyte of a page is read for parts: `artifact.edit` splices the whole file, and refuses (413) a part that reaches past that line.
- **The cage.** Every way to see a page is a sandbox with no origin, token, storage, network, frames, forms or popups, and with host lookups turned off. `/page-frame` (a fragment's frame, filled by the app) runs only the room's own script (a nonce). `/page/<name>` is a page in a tab of its own: a fragment drawn by that same script; a page with its own script inside an outer frame of ours whose `frame-src` allows nothing but `/page-raw/`, so it cannot leave by changing its own address. `/page-raw/<name>` answers only a request for a frame. `/artifacts/<file>` runs no script at all.
- **What a page may be given.** Pictures and clips its markup declares (`artifact.page` lists them as `media`), and no other file of the room.
- **Who did it.** A frame without a page's script is the room's own code, and it reports only real input. A page with its own script is only ever quoted: `artifact.report` files what it shows as the page's (`system`, never the human), keeps only names it declares with values they take (an `<output name>` must be in the markup), and never starts the human's 20 seconds. The app does, from what it observes itself (`view.moved { name, ago_ms }`, app/src/lib/frame-input.ts: the browser's record of real input, less what the room's own document saw), and what is unclear does not count: a wheel alone, or a click in the page within 5 s of one in the room until those 5 s are over. Without fresh input in the tab, nothing the page sends opens or selects anything; every link in it asks first. An outside link is never probed, looked up or opened before the human presses a button of the room's own prompt. A page that keeps taking the keyboard from a field of the room is paused.

## Round 5: the handover (binding; B79, B81, B82, B84, B86, B93, B96, 11 Dec: "it's not that smooth to transition from I stop talking to something is happening")

Code: `app/src/lib/voice/handover.ts` (the rules and every wait, `HANDOVER`), `turn.ts` (`TurnKeeper`), `scheduler.ts`, `captions.ts`, `interim.ts`; `server/realtime.mjs` (`noiseFilter`, `conn.turn`, `clipOf`). Tests: `test/handover.test.mjs` (the real scheduler in a stubbed browser). Bench: `scripts/handover-bench.mjs`. Reasons and numbers: the B96 design notes.

- **The app ends the turn, not only the detector.** Every conversational host is minted with `create_response: false`, on every eagerness; the app asks for each reply once `TurnKeeper` has judged the turn. While the detector still holds a turn open, the app closes it (`input_audio_buffer.commit`, then its own `speech_stopped` with `by: "app"`, same item id) after, counted from the last new word in the live captions: **a clear ask** (question, request, order) 250 ms; **a finished sentence** that asks nothing 2.2 s, answered once the final transcript confirms it (0.8 to 1.3 s later; one that ends on "and" after all waits on); **an open thought** 4 s. A voice on the mic holds that off, never past 5.5 s, unless it stands 12 dB or more over the room: then the captions may have stalled and the detector decides. A sound with no words at all is closed after 2.5 s (from the voice's end, when one was heard).
- **When the detector closes it first:** an ask is answered at once, a finished sentence after `patience_ms` (800 on low, 0 on medium and high), an open thought still gets its 4 s, from its last word, or from the stop when no word was timed. The final transcript does not shorten it.
- **Only captions that write words as they are spoken prove a silence.** A model the server commits for (`commit: "server"`) writes a batch after a pause of its own, so with it, as with no captions, only a silence measured on the mic (4 s) or the detector ends a turn.
- **A turn with no words is not a turn** (B84): no reply, no stall asked about. If an earlier turn was still owed its answer, that answer is asked for. A final transcript that lands after its turn was given up on is answered too, unless a reply begun since already had it in front of it. Two looks at the queue never depend on one event: it is checked after every end of playback and once a second while something waits (B81).
- **Only words cut an agent's clip** (B93): two words of the human's own that say something, or one of "stop", "wait", "not" and the like, or a name once the final transcript has it. Once five of the agent's words have come back, the speakers leak into the mic, and it takes a run of five (or one of those single words). Its own line coming back through the speakers, hums, coughs and a "yeah" do not. With no captions connected, 0.9 s of voice does, as before; a captions model that writes only after a pause counts as connected, so there an agent is cut at that pause or by the final transcript. The host's own voice is still cut by the provider at once (`interrupt_response`).
- **Nothing the human says is erased.** The one transcript taken off the record, the screen and the conversation is a complete echo (`wholeEcho`): eight words or more (twelve when the clip was over before the sound was), every one the agent's, in its order, none missing, added or misheard. It leaves `conn.turn { verdict: "echo", said }` with the whole text. A sign, a currency, a percent, a decimal point, a range, a question mark and "US" against "us" are words in that comparison ("-5" is not "5"); commas, full stops and "five" against "5" are not. Anything less certain stays as the human's, a misheard echo included. A long one that is the agent's line but for a few words (`mostlyEcho`) is marked `unsure: true` on the `STT` event: on the record, and neither answered, handed to an agent, read back to a renewed host, nor counted as something the human said since a held line was made. Its line in the feed says what it is. Likeness (`ownWords`) only decides who is cut and what is answered: a "not" (also inside "shouldn't"), a "stop", a number or a name is never taken for a mishearing; a "not" cuts the agent; another word of the human's own in three, or a question, is answered once the agent's line is over (`saysSomething`). An empty final transcript of a turn in which the captions heard a question or three words goes on the record with those words (`from_captions: true`).
- **One turn, one answer.** A commit the app sent is tied to its turn until the provider names it (`turnIdOf`), however late; words found in the tail of a turn already taken join the record and are answered, and the microphone's events are never played a second time.
- **A cut that brought no words is picked up, once:** a clip from the start of the phrase (`CLIP` `started` with `resumed: true`, "picked up again"; the record drops its "cut off"), the host's own thought with a private note. Not during a walkthrough, which pauses on its step. Stop, End, a hang-up, another tab taking over, the human speaking, or the same line said again by the room lets it go: a tab without the call plays nothing.
- **A held line** does not age while the human talks. When the floor is free it plays unless what they said since has overtaken it: a new ask, another agent by name, or more than 60 words. Then `conn.clip dropped, reason: "overtaken"`: in the chat, marked, `[NOT SAID ALOUD]` to the voices, a toast for the human, and the author reads in the feed that it was not said. If the floor returns with the human's turn unanswered, the host answers within 0.7 s instead of the 6 s stall watch.
- **A renewal waits for the turn** (up to its hard limit). At the limit, or when the provider closes the session, the transcripts already received and the words heard so far go on the record before the new session is minted (it reads the record once; at most 1 s: a transcript still on its way then is told to the new session as a `[ROOM]` note), and the new session gives the answer still owed.
- **A short echo (B263).** One more turn comes off the record: a short one (2 to 12 words) begun while a line of the host's or an agent's played, or within 8 s of its end (`ECHO_GAP_MS`), whose words are nearly all that line's, in its order, a word that starts like the line's counting, covering at least half the line, with no word of its own but a small one (`shortEcho`: Conn's "Understood. I will wait." heard back as "I understand. I wait."). The words that turn a sentence round, stop it or say an amount must agree both ways ("Stop it." is not "Do not stop it."), a question is matched against the sentence it echoes, only a line already playing when his sound began counts (never Conn's answer begun after it), and a muted filler nobody heard never does; the same words after a long gap are his. Captions that look like such an echo hold the turn for its final transcript (at most 2.5 s after it closes), so no reply is made on them. It leaves `conn.turn { verdict: "echo", why: "short", said, line, gap_ms }`, and the feed an `ECHO` line.
- **The thin host** shares the clip's guard: words cut an agent, noise and echo do not, a cut that brought no words is picked up. Taking and answering the turn stay the server's.
- **The filler guard mutes, it does not cancel** (B14, B81): a reply that opens with an announcement is muted and goes on being made. If it calls a tool, the tool runs and its continuation is heard; words alone are asked again (`conn.filler { outcome: "tool" | "again" | "human" }`). A muted reply is nobody speaking (B118): its audio never sets `voiceTalking` or `speakingId` and never ends "thinking", so the orb, the tab icon and the status line stay on thinking until audio the human hears starts (the next reply's, or this one's if the mute lifts while it plays, which also counts as the turn's first audio). Its stream, still analysed, is left out of the orb's level and its speaker hold. Its end with a tool call keeps thinking too, until nothing more can come: the 4 s cap with nothing running, the floor going to someone else, or a tool result that never reached the voice ends it.
- **Noise filter.** `mic_filter` on the host voice: `auto` (default), `near_field`, `far_field`, `off`; Settings > Voice agent > Microphone; applies live. Auto goes by the microphone's name (`micKind`): a headset is near_field, anything else far_field. The app sends it as `mic` in `POST /api/session`; the captions and the thin host follow. The `CONNECT` line says which one is on.
- **The floor is in the room note.** A change of holder or of quiet refreshes the host's [ROOM NOW] note (B104), so the question that stopped an agent is not answered with "Claude has the floor". A host reply that follows such a change, or a permit to answer, waits for that note, as asked for after the change (an older answer does not count), at most 400 ms (`FACTS_MS`). Then it goes with the last note plus one line the app knows by itself: who holds the floor now, or nobody. No other reply waits. The note counts as told only once the provider confirms it: refused, deleted, or unconfirmed after 2 s, it goes out again with the next reply.
- **What cut an agent** is logged: `the agent speaking is cut by: "..."`, `data { turn_cut: true, said, line }`.
- **On the record.** Each turn leaves one `RT` line, `turn taken: a clear ask, closed by the app after 2.4 s, judged in 0 s` (or `turn dropped, nobody spoke: ...`), `data { turn_end: true, verdict, why, words, by, turn_ms, judged_ms }`.

## Round 5 (binding; 11 Dec, the Conn test room)

**An answer he asked for is never lost, and never said twice (B88, and the second review).** Each ask by the human (by name, passed on by the host, or with the floor) is one debt, kept **by its task's id** (`oweAnswer`, server/floor.mjs) until he has heard that answer (its clip `played`, or cut after 1.5 s), he ends it, its task fails or stops, or ten minutes pass. The line that answers carries the id (`VOICE` and `say` `data.answers`): a job's answer its own, a `room.say` its `task` argument, else the speaker's oldest answer nobody is saying yet. Hearing, retrying or ending one answer never touches another, also of the same agent. While one is owed:

- The agent may say it aloud, also when it was named more than a minute ago (v1.4's limit is for unasked lines).
- What he says to somebody else neither drops its request for the floor nor stops it when it gets the floor. The request **yields**: the reply to his newer words goes first (3 s to start, and for as long as the host is answering), the host is not gated meanwhile (`floorState.requests` leaves it out; `FLOOR` kind `yield`, and a `permit` push with `answer: true` when his words were for the host), then the answer is said at the next free moment. Its clock stops while he talks and while the room is on hold; after five minutes in line it goes to the chat.
- A line whose sound went stale, or was cut before 1.5 s, goes back in line (`answerFate`, `sayAgain`, three times at most, `VOICE` with `again: true`), with no "not said aloud" in the chat. After a cut the app may pick the same clip up itself (B93): the retry waits 6 s for that, unless his words came, and is taken back when the clip resumes or plays (`lineResumed`).
- The other way round is closed too: a clip picked up when its answer has been said again in full, or is being heard, is cancelled (`lineResumed`).
- **On hold** nothing grows old: what he waits for keeps its place, and Resume wakes the line (`onHold`).
- A walkthrough he asked for is owed like any answer, also while it waits for the floor.
- **Stop ends it.** The Stop button reports `ui.set { stop: true }`: every clip out at that moment is ended **by its url** (`stopSpeaking`), so a report that comes late finds it ended, and a line sent afterwards is not touched; lines in line or being rendered are taken back. The words go to the chat.
- **He calls it off** in words at the start of a turn (`callOff`): "never mind", "forget it", "stop", "I don't need it"... said to that agent, or to nobody in eight words or fewer. It means the answer its words name ("never mind the pricing question"); with none named, the one being said or cut or ended in the last 10 s, then the one in line, then the only one there is. Its task is stopped (its job killed, a later delivery refused) and the words stay in the chat. **More than one left: nothing is stopped**, and one `system` chat line says so and lists them. A turn that says nothing else is **consumed**, spoken or typed: no task, no fragment, no reply. "Stop" while or just after an agent spoke, and "be quiet", are about its voice: no work stops. Words that also give orders ("cancel that subscription") call off only what they match, else they are an ask; "never mind, check the yearly price" does both; "don't stop until..." calls nothing off.

A line nobody asked for still leaves when the conversation moves on (v1.4).

**A short question stays short (B83).** When the host passes something on (`ask_agent`, `handoff`, `ask_director`), the room waits for the transcript of the turn and puts the human's own words on the task (`task.words`: his last turns within 45 s, from the one that shares most words with the ask). The quick-answer rule (B66) now covers these too, judged on **his** words: a short question with no word of work in it goes out as he said it (`task.ask` = his words, the host's version kept as `task.passed_as` and shown to the agent only to see what "it" means), kind `other`, on the agent's `quick_model`. Anything he asked for as work ("research", "look into", "with sources", a report, a deck...) keeps the host's ask, with his words beside it and the rule that they win where the two differ. A TASK line shows his words when they are not the ask. The host is told to pass a question on in his words and never widen it.

**"Make me a deck" gives slides (B87).** A named agent asked for a deck, slides or a presentation (`deckAsked`, server/deck.mjs) is told to hand back its slides after a line `---DECK---`: `# title`, then per slide `## headline`, a few lines, one table or one inline `<svg>`, and `Say: ...`, what it says aloud. The room makes them into **one self-contained html artifact** (`<title>.html`, at most 12 slides, no script, nothing loaded; each slide fills the pane, light and dark, the agent's colour as the accent; its source is in the JSON at the end, so a deck is changed by giving it again under the same title). A document written for a deck ask, with two `##` sections or more, becomes one too. A label in a slide's drawing that is wider than the circle, ellipse or rect it sits in is fitted to it (B113, `fitLabels`): on two lines when it has a space and that keeps it bigger, else smaller, centred where it was. Labels that fit, labels in no shape and drawings with a `transform` are left as written, and so is any label the room cannot read exactly: a coordinate or size with a unit (`%`, `em`), an anchor, size or baseline it inherits, a `font` shorthand, or one that would end up under half its size. Shapes in `defs`, clip paths, masks, markers, patterns and symbols hold no label.

- A show `"<name>.html#3"` is slide 3 of it (in `steps`, `show` and `walkthrough.start`; any html whose slides carry `id="3"` works): the view's `stage.highlight` reads `slide 3`, and the frame goes there with no reload. The walkthrough bar counts the deck's slides.
- Asked to present it too ("and present it", "walk me through", or handed the floor): the room plays it at once. Else the first slide goes on the stage, the agent says one line that it is up, and the walkthrough waits ten minutes for a short yes ("go ahead", "present it"): `walk.offer`, no model round trip. While another agent presents, its own tour does not start: it says so in the chat and offers it when that one is done, unless he called it off.
- **Asked for by name counts as asked**: anything he wants made or written (`docAsked`: a deck, a table, a map, a page...) takes the stage, also when he clicked in the last 20 s. Somebody else's running walkthrough still keeps the stage (B62).

**Agents run the settings, and he is told once (B97).** `settings.set` was open to agents; now what they change is kept, told and undone (server/settings-log.mjs, state.json `settings_log`). Every changed leaf is recorded with what it was, who, when (`settings.changes`, the last 60). Changes by one agent within 6 s of each other (30 s at most) are one batch and one `system` chat line in plain words, with an **Undo** button: "Claude changed 2 settings: turn taking from Low to Medium, live captions off." Nothing is said aloud and nothing is injected to the voices: the host does not manage settings and has no tool for it. The gear shows a small dot while something is unseen (SSE `settings_log` and the snapshot: `{ unseen, recent }`); opening the settings is seeing it (`settings.seen`, human only), and a "Changed for you" section at the top lists the last five, each with its Undo. `settings.undo { batch? | id? }` (human or agent; neither: the last batch) puts back what it was, except a setting changed again since. The human's own changes are not recorded. Every write of a setting by anyone is counted, so an Undo never reverses a later choice, also when the value is the same again (an agent writing the value it already had is not one).

**Every agent acts without being asked (B98).** One rule in skill/SKILL.md (with the signals to watch and what to do about each), skill/agent/SKILL.md and prompt.md: agents have access to everything in the room and use it unasked when it can be undone. Three things wait for the human's word: ending the room, spending notably more, and anything outside the room (sending, publishing, files or folders elsewhere, letting other devices or agents in). It is a rule for agents, not a lock in code: the server still enforces only what it did before (roles, `room.unmute_by`, the paired-phone limits).

**Talking about Conn is not talking to it (B89).** Quiet mode, the floor going back to the host, its permit to answer and a walkthrough's pause now need the host **called** (`callsHost`, server/floor.mjs): its name opening a sentence before a comma or a request ("Okay, Conn, ..."), closing one ("..., Conn?"), between commas, after "hey" or "thanks", or asked for ("let Conn answer", "back to Conn", "@Conn"). A mention ("it worked because Conn listened quietly") changes nothing, and "quiet" said about it does not set quiet mode.

**The host knows what is on the screen now (B80).** With the stage closed, "On screen" in its context says that no artifact is visible. Every change of the view reaches the voices as one silent `[SCREEN] <human> sees now: ...` item (server/screen.mjs): when his flipping around has settled for half a second, at the latest when he starts or stops talking, and after a walkthrough rather than during it; nothing when he ended where he was. A change made while the host was speaking says so in the item. (What the host is already saying cannot be taken back.)

**A name wherever an id is taken (B100).** `to`, `agent` and `participant` in every action (arrays too), the id of `agents.pause`, `agents.revoke` and `agent.remove`, the participants of a `settings.set` patch, and `by` take a participant's name or alias, any case, "@" allowed (`namesToIds`, server/actions.mjs). An unknown one is refused with the names of who is here.

**An engine's redirect links become the real pages (B90).** Google grounding links (and google.com/url, duckduckgo /l) in a named agent's answer are replaced before it lands by the address they stand for, with a readable name (`[granola.ai/pricing](...)`, server/links.mjs): one HEAD request per link through `safeFetch` with `manual: true` (the redirect's own headers; the page is never fetched, a private target is refused), all at once, 2.5 s at most. The same when one is opened as a tab (`artifact.open_url`, `artifact.set_url`): the tab shows the real page as "granola.ai: Pricing". One that does not resolve keeps working and reads "Google search source". Any tab with no title whose address ends in a long token is named after its site. One that leads to a private or local address, by number or by name (the name is looked up), or to no web page, is refused: 403 from both actions, wrapper included, and in a text the link is left out with a note.

**Hidden captions keep their session (B102); a long turn is readable before it ends.** The live-captions session now follows `captionsPlan` (app/src/lib/voice/captions-plan.ts): open while the captions show the human's words; kept 30 s after they are hidden (off and on again is the same session); opened too from 12 s into a turn when they are hidden; closed at once when the mic is off, the call ends or `transcription.live_captions` is off. Every 20 s of a turn the words since the last time go to the server (`conn.partial { item_id, text, ms }`), which logs one `PARTIAL` event: "(partial, the human is still talking, 40 s so far) ... <words> ...". It is for the director: `conn-live watch` and `conn-live transcript -f` print it, except with `--as <agent>`, and an agent's own event stream leaves it out. It is never a transcript: not in the record, no turn, no task, no agenda or thin-host decision, nothing to the voices; the final transcript says it better and is the only one to act on. (Captions hidden, the first 12 s or so of the turn are missing from it.)

## B107 the stage drives an open Marver canvas, no reload (binding; 11 and 12 Dec: "interactivity for the coding agent to fully drive things"; Marver 0.47.0, its spec 47-agent-drive.md and docs/agent-drive.md; review r1 by Codex folded in)

- **One iframe per canvas.** A local app (`AppView`) is keyed by its document (the address without what follows `#`) and a reload: an address that changes only after `#` moves the same page in place. Its address carries `?view=conn` unless it already names a view, so Marver labels the room's page `conn` (`npx marver drive --page conn`). The stage keeps app iframes mounted behind other tabs. Each load greets the page (`lib/canvas-drive.ts`): `{marver:"hello", v:1}` every 250 ms to its exact origin, for up to 15 s. `ready` = it can be driven, if its `steps` include `play`; `refused` = this origin is not allowed on this Mac; no answer = an older Marver or not a canvas (`none`). A browser tab that may drive (the controlling one, or any while nobody controls the room) reports `connecting` at the start of every greeting, then each status, as `canvas.report {tab, client, status, version?, hands?, steps?, state?, origin?}` (readonly, `human`; `client` = its TAB_ID); the frame leaving the page reports `gone`, a new document in the same frame `connecting` again (a reload: the commands it had pending end as `no-page`). A tab that becomes the one that may drive reports all its canvases again.
- **Which canvas.** A command goes to the canvas tab named, else the one the human sees: the stage's tab, then the one beside it, never while the stage is hidden. A tab named but not shown answers `off-stage`; none shown, `no-canvas`. Only reads, `prepare` and `{do:"ui", all:true}` may reach a canvas he does not see.
- **Commands.** `canvas.drive {steps (1 to 12), tab?, timeout? (100 to 12000), motion? "none", if? {page, place?, input?}}` (human, agent; CLI `conn-live drive '<steps json>'`, `conn-live drive state`). The server pushes SSE `canvas { drive: { tab, client, cmd } }` with `cmd = {marver:"drive", v:1, id, steps, motion?, timeout?, if?}`; only the browser tab `client` posts it (the controlling tab when it reported this canvas, else the last that did) and reports the answer as `canvas.report {tab, answer}`. The action returns `{ answer }`: Marver's answer (`ok`, `visible`, `state`, `edge`, `elements`, `error {code, message, step, options, input}`) plus `tab` and `url`, or the room's own refusal at once: `no-canvas`, `off-stage`, `not-ready`, `no-drive` (never answered hello, or no `play`), `refused`, `unsupported` (a step not in the canvas's `ready.steps`), `no-app`, `hand` (an agent, within 20 s of the human's own move on that canvas and with no word of his since; reads always pass), `cancelled` (its caller stopped before it was sent). A canvas still being greeted holds a command up to 4 s. No answer within the command's timeout (default 12000 ms) plus 1000 ms: `no-answer`. Every command and answer is one `CANVAS` line on the feed (a warm-up `prepare` only when it fails). `canvas.state` lists each canvas tab: status, version, hands, steps, whether it is on stage, its last state (board, mode, frame, slide, ui, held, over, hand), the human's last move, and the origins allowed this run.
- **The human's hand.** Marver's `hand` event (his press, key, wheel or own navigation inside the canvas, never a command's) is reported as `canvas.report {tab, hand, state}`. A walkthrough that drove that tab pauses at once (the line playing stops), and the stage pill says why ("paused: the human moved the canvas (wheel)"); it waits for continue.
- **Walkthrough steps** take `drive`: `{drive: [...steps], say?, show?}` in `walkthrough.start`, `walkthrough.insert` and the room block (`steps[]` and top level; checked whole before anything moves: known `do`, reads alone, at most 4000 characters). A plan with a driven step is always played by the walkthrough player. Each step pins its canvas (the tab its `show` names, else the one on stage, else the canvas the room knows best) for its command, its retries and its fallback. A tour nobody asked to see (a background answer) never drives: the step is offered by address under the show rules. A step whose command already landed is not sent again when its line resumes (a `next`, a click or a type happen once), unless the human moved the canvas since. The player sends the command with a timeout of 8000 ms (`TOUR_DRIVE_MS`), passing `alive` so a stopped tour sends nothing later, and speaks as soon as it answers `ok`, with no paint wait (`visible: false` is logged and the line is spoken). `off-stage`: the pinned canvas is brought on stage (a show of its tab, same rules), then the command goes once more. `held`: the step reads `state` about once a second, at most 20 s (`HELD_MS`), sends the command once more when it clears, else pauses. `interrupted`: paused on that step. Anything else: the step is shown by its address (its own `show`, else the frame its `play`/`go`/`open` names as `#/f/<frame>` on the pinned canvas), with the 1.5 s paint wait, and the reason is a WALK line. The deck's slide number comes from the frame (`deck/06-price` is slide 6). The first slide is prepared when the tour starts (prepare needs no floor) and the next slide while each line plays. A UI hide counts from the steps a command applied (`done`) and the state it reports, answers that come after the tour moved on or ended included; once the human brings the UI back (his Esc, his leaving play), later `{do:"ui", all:false}` steps are dropped for that tour; a tour that ends or is stopped with the UI hidden sends `{do:"ui", all:true}`. A `{show, say}` step is unchanged: shown, `PAINT_MS` (1.5 s), spoken. The walkthrough state's `step` carries `drive` (a few words) for a driven step.
- **A voiceless agent's driven step** (room block): driven only when the human asked to see it; refused for his input (`hand`, `held`, `interrupted`, `moved`), nothing is shown over his work; any other refusal shows it by address.
- **Allowed at start.** `conn-live start` (never a test room) runs `marver drive allow <origin> --hands` (plus `--for 12h` when that CLI has it, from 0.47.1) for `http://localhost:<port>` and `http://127.0.0.1:<port>`, in the background, with the first Marver CLI that has `drive` (0.47 or later, or one whose `drive --help` lists the command) found in a running canvas's repo (`~/.marver/running/*.json`) or this repo's `app/`. Exit 1 (the human said no to that origin in Marver before) is final: canvases are shown by address. A canvas that refuses waits for that origin: when an allow lands (the start's own, or one the room runs again for that loopback origin, at most twice a run, never against a final no) every canvas waiting on it gets SSE `canvas { hello: tab }` and the app greets it again.
- **Observer tabs** greet canvases but never report or drive them.

## The design board (app/design)

A Marver canvas of every screen and panel: `npm --prefix app run design` (it prints its link). **Frames run the app, they never redraw it**: a frame renders `<Room>` (app/design/harness/room.tsx), which boots `src/App.tsx` through its own `boot()` against a played-back server (harness/server.ts) and then sets the live parts of the store (who talks, captions, a walkthrough). The data is `design/fixtures/room.json`, recorded from the real server by `npm --prefix app run design:record` (offline, fake providers, a demo room about a pricing page: never client material). Record again when a snapshot or a read's shape changes. A new state in the app gets a frame, on the board of its area. Frames reach no real room and no voice; `tsc -p app/design` checks them.

Seen on it and fixed (B68): **on hold** the dock, the pill and the phone show the mic off ("Mic off", `useMic().off`), Conn's line says "On hold" and the line under Conn wraps inside the orbit (`UNDER`, call.tsx); the **walkthrough bar** sits at the foot of the stage and the floating caption rides above it; the **clock** of an ended room shows how long it ran; a document shows the soft loading lines, never raw markdown, and the Markdown renderer is fetched once the room is up (`preloadMarkdown`).

**The agenda's count (B70).** `agendaProgress` (app/src/lib/agenda-progress.ts) is the only one: parked topics are not this meeting's, so they are in no total and no dot; where there is room they are named apart ("1 of 4 done · 1 parked"). **The phone's crew (B69).** `PhoneCrew` (phone.tsx) shows the same orbs and states as the laptop under the top bar, the state in a word, and for an agent that waits or is away why, in short; a tap opens its private thread in the chat sheet (local to the phone, the laptop's view does not move). Hidden with no agents and on screens under 600 px high.

## B115-B117 the opening and the local history (binding; 12 Dec test call: "we would need to effectively have some sort of intro")

Code: `server/opening.mjs`, `server/history.mjs`, `server/persona.md`; the guard in `app/src/lib/voice/logic.ts` (`hostGuard`, `readBackOpener`) and `scheduler.ts`. Tests: `test/opening.test.mjs`, the scheduler's part in `test/handover.test.mjs`.

**The local history (B117).** One master log of the user's calls on this machine: `<CONN_LIVE_HOME or ~/.conn-live>/history.jsonl`, mode 0600, one JSON line per session folder, at most 2,000 lines (the oldest go). **Local only:** no line, title, topic, date or count from it ever goes to a provider. The host's opening is decided on this machine and only its guidance is sent; `history.list` answers the director and the human only (403 for a named agent, whose engine is a provider); `room.status` carries only `history.calls_before`.
- A line (v 2): `{ v, room, topic, director_session, started, ended, minutes, status, dir, log, since, acc_min, imported? }`. `room` is the room's title; `topic` the director's (`room.opening { topic }`), else the brief's first line (past a YAML front matter), else the first agenda item; `dir` the folder's **true path** (`fs.realpathSync.native`: one key for `/tmp` and `/private/tmp`, a symlink, or a folder named in another case) and `log` its record (`transcript.md`; `events.jsonl` beside it).
- `director_session`: the Claude Code session directing the call. `$CONN_LIVE_DIRECTOR_SESSION`, else `$CLAUDE_CODE_SESSION_ID` of the process that started the server, else a `director.ping { session }` (`conn-live watch` sends it) or `room.opening { director_session }`. It becomes the call's only once it directs a live call (at the host's join, or while a call runs): a server started on an ended room from another Claude session does not rewrite who directed it.
- `minutes` count only while a host is joined: a stretch starts when the host is minted (`onHostJoin`, also a resumed call after a restart) and closes at the end or when the server stops; `since` is the running stretch's start (null when none), `acc_min` the minutes before it. The line is written at the join, every minute while a call runs (a crash loses a minute at most), on every lifecycle change (the `room` push: end, reopen), when the director's session or the topic changes, and when the server stops. A stretch left open by a server that died (older than this server's start) is dropped and its last written minutes kept. Nothing else moves the minutes: an imported line keeps its own, and a reopened room that ends without a join adds nothing.
- `status`: `live` (a call is on, or its server died), `ended`, `stopped` (the server stopped mid-call; a restart carries on and the join makes it live again), `reopened` (ended, then reopened, not joined again). `conn-live reopen <folder>` offline updates the line too. A room the human never joined writes nothing.
- **Writes.** Every write is one read-modify-write under a lock shared by every room server and the CLI: `history.jsonl.lock`, created exclusively (`O_EXCL`), released by its owner; a lock whose process is dead, or older than 10 s, is taken over; a writer waits at most 5 s, then the write fails with an `ERROR` line and the room goes on. The file is replaced by a temp file and a rename. Only a missing file reads as empty: any other read error is reported and the file is never replaced.
- **Earlier calls:** `conn-live history --import <dir> [<dir>...] [--dry-run] [--json]` (`importHistory`, `entryFromFolder`): each root is a session folder (it has `config.json` and `events.jsonl`) or holds them. From the folder's own files: the room from config.json's title; the topic from state.json's, the brief or the first agenda item; `director_session` from state.json, else null; `started` the first human join (a `CONNECT` with a participant, or a controlling tab); `minutes` only the stretches with a human connected (from a join, counting gaps of under 5 minutes between the call's own events, the last one before `END` too; a server restart or `END` closes the stretch); `ended` the last `END` not followed by `REOPEN`, and `status` `ended` or `stopped`. Such a line carries `imported: true`. A folder nobody joined is skipped; a folder already in the history is never added again or replaced. `--dry-run` prints the lines and writes nothing; the decision and the write happen under the lock.
- `conn-live history --migrate` (`migrateHistory`) brings an older file to v 2 once: true-path keys (two lines of one folder become one), the old bookkeeping (`call_at`, `base_min`) becomes `acc_min`, nothing left running; the old file is kept beside it as `history.jsonl.bak-<time>`.
- Read it: `conn-live history [--last N] [--json]` (straight from the file, no room needed); `history.list { last? }` (the director, the human).

**The opening (B115, B116).** The host's first words open the call as people open one, never from the middle: hello and who is here; what we are working on and why (the topic and the big picture before any detail); then the agenda, which the host shows in its drawer (`show_agenda({ open: true })`), names in one sentence (short names, never the items' questions), checks with the human and changes as asked, and closes (`show_agenda({ open: false })`) once the human agrees; then the first item. Its first line is never a question from the agenda, the brief or the playbook (persona rule 19 and `# Opening and closing`).
- **First call** (no call before on this machine, or the director's plan `first`): after the hello, a guided tour of three to five minutes the human can skip: what Conn Live is, what the agents do on screen (views, Markdown docs, web pages, Marver canvases for specs, wireframes, designs and slide decks, the whiteboard), and talking to anyone by name; one thing at a time, each something the human tries. **Returning:** "has used Conn Live before: no tour, go straight in", and nothing more about the earlier calls.
- The host runs it, not the director (10:19: faster, and it is what the user sees). The director prepares it before the human joins: `room.opening { plan?: first | returning, note?, topic?, director_session? }` (agents; `conn-live opening [first|returning] ["note"] [--topic t]`). The plan is kept in state.json (`opening`) and goes into the host's instructions as `# Your opening`, with the note, which wins where it differs. The note goes to the provider as written. Without a plan the history decides. With no arguments it answers `{ opening: { plan, note, by: director | history, calls_before }, topic }`.
- **Frozen at the join.** The section is built when the host is first minted for the call (`ctx.openingFrozen`) and every later refresh sends that same text. Once the call has started, a plan or note is refused (`refused: true`, nothing saved; steer instead); the topic and the director's session are still taken.
- `# Your opening` is a stable part of the conversational host's instructions, only while the call has not started: a host minted with the resume block (a rejoin, a renewal) carries on and has none. Not in router mode, not for the thin host or a panel voice.

**The agenda drawer (B116).** `view.agenda` (boolean, default false) is the dropdown under the agenda row. `agenda.show { open, reason? }` (anyone; the host's tool `show_agenda({ open })`) sets it at once, like the captions: never a proposal, also right after the human moved the view. With no agenda items, `open: true` sets nothing and answers `applied: false` ("no agenda yet"). `LAYOUT` says `agenda drawer open|closed`. A restart closes an open drawer as a new revision (so a tab that saw it open takes the change). The app opens or closes the popover when it changes, without taking the keyboard unless the human opened it; the human's own click is a view action (`humanView`: applied at once, sent in order, reconciled with the answers), so a late push never reopens what he just closed. An observing tab opens its own popover only. (The phone's agenda sheet does not follow it yet.)

**No read-back (B82, B115).** Persona rule 3: a reflection is a few words folded into the question, never a sentence that restates or summarises the human's turn. The filler guard (B14) also mutes a reply that opens by restating the turn it answers (`hostGuard` gives `"readback"`): a summarising lead ("You want...", "You're aiming for...", "What I'm hearing...", "It sounds like you...", "To recap...", "You said...") or five words in a row of that turn in its first twelve. The turn is the one judged for this reply (its captions' words, then its final transcript when it lands), never an earlier one. The outcome read-back the room asks for is exempt: `close_item`'s `read_back`, and the quoted line of an `[OUTCOME]` note, when the reply's first four words are that line's. Same limits and the same redo as the filler, once per human turn; the redo reads `READBACK_STEER`. The app reports `conn.preempt { why: "readback" }`, logged as `PREEMPT ... opened by restating <human>'s turn`.

## B119 a coding agent speaks the gist; B120 an unnamed question goes to whoever he was talking to (binding; 12 Dec test call)

The human, 10:19: "you also have to improve when coding agents speak. We need to make sure we be pre-wired." On the call Claude waited 13 s before its first sound, then spoke for 49 s; and his "What do you think?", after three minutes of talking with Claude, was answered by Conn (with the half-time notice woven in) while Claude's answer, sent the same second, was dropped as "waited too long". The minimal build (a larger one, with thread state that gated the host and a multipart opener, was reviewed twice by Codex and dropped): Code: `server/speech.mjs` (`capSpoken`, `spokenMs`, `SPOKEN`), `server/actions.mjs` (`room.say`, `issueLine`, `humanChat`), `server/floor.mjs` (`turnTarget`, `noteTurnTarget`, `recentAddressee`, `steerToAddressee`, `toRoom`, `asksSomething`, `ADDRESSEE_MS`), `server/realtime.mjs`, `server/session.mjs` (`route`), `server/tasks.mjs` (`since`), `server/meeting.mjs` (`LINE_GATE_MS`), `app/src/lib/voice/logic.ts` (`behindHost`, `ADDRESSED_WAIT_MS`), `scheduler.ts`, `index.ts`; `scripts/say-latency.mjs`. Tests: `test/speech-routing.test.mjs` (with the call's event order and timing replayed from `test/fixtures/b120-replay.json`, its words made up), the B119 and B120 tests at the end of `test/handover.test.mjs`.

**About 20 s spoken (B119).** A coding agent's spoken answer (any `room.say`: the director, a named agent, a stand-in) is at most `meeting.spoken_cap_s` (default 20; 0 turns it off) at the measured rate (`SPOKEN.chars_per_s`, 17 characters a second: 874 characters took 49.3 s). Longer: whole sentences up to the cap are said (`capSpoken`, always at least the first sentence; a single sentence longer than the cap is said whole, never cut in its middle). The cap is applied to what is said (a list's spoken version too) before anything reports it: the result's `said`, the `CHAT` event's `said` and the `VOICE` line are the capped words. The whole answer goes to the chat as written (`CHAT data { capped: true }`), unless the chat already holds those words from the same agent (a list the B58 guard posted, a delivered answer's card that has them; a card with a shorter summary does not, and the line is posted). `SPEECH` logs `data { capped, said_ms, written_ms, cap_s }`. Nothing is said about it: no "the rest is in the chat" (B58). The result carries `capped: true` and a note telling the agent to say the gist next time. `whole: true` (`conn-live say --whole`, asked to hear it read) is never capped. Each `room.say` is capped on its own.

**A first line at once, then the rest (B119).** No new machinery: two `room.say` calls in a row queue and play back to back, in order (only `replace: true` withdraws a line nobody has heard yet), under the one floor hold the first took while the second is sent before the first ends. The skills teach it: say one short line the moment you are asked, then send the rest as a second line as soon as it is written; the director keeps a running spoken summary of decisions and backlog (about 50 words) ready all call (skill/director/room.md).
- **Measured** (`node scripts/say-latency.mjs <session-dir>...`, from the sessions' own events, no API call; the render is the call to its clip's `VOICE`, and a line's length is what was rendered): since B66, from `room.say` to the first audio bytes a median of 0.92 s (0.45 to 1.47 s, 28 lines on 11 and 12 Dec; lines up to 170 characters 0.81 s), whatever the length; to the first sound in the app with the floor free a median of 1.46 s (1.11 to 1.94 s, 13 lines). So the 13 s of 12 Dec was the director writing its answer, not speech: a first line sent at once is heard in about 1.5 s.

**The recent addressee (B120 (a)).** No floor state, no gate. Every human turn (spoken, or typed in the chat) records who it was for: `to` on its `ctx.humanTurns` entry (`noteTurnTarget`): from its own words (`turnTarget`: the recipients already resolved for it win, a direct address with the director's STT aliases or typed `@mentions` in any written form, else the names in it; one agent that can hold the floor gives its id; the host, a call to the room, several agents, or an agent with no voice of its own give null), and a turn that names nobody takes what it inherited (below), else null. A call to the room is a call, not a mention (`toRoom`): "everyone", "team", "anyone" and the like as a vocative ("Okay everyone, ...", "..., team?", "Thanks, team."), "does anyone...", "what does everyone think", a hearing check ("can you hear me?"), "let's move on", "next item"; "what does the team plan cost?" is not. A turn that names nobody inherits the `to` of the last turn before it that has one, if that turn came within `ADDRESSEE_MS` (120 s) (`recentAddressee`; an exchange of any length keeps its agent, whatever the history's eight-turn bound). When that is an agent, before the host replies the room sends it a private steer (`steerToAddressee`; an inject marked `steer` and `route`, respond `no`, `STEER` in the feed with `data { auto: true, addressee, hand }`):
- a question or a request (`asksSomething`, the app's own request detection, app/src/lib/voice/handover.ts, in any sentence of the turn: a question, "can you", "I need you to", "I'd like", an imperative such as "add", "check", "read", "make"): `[DIRECTOR] This is for <Name>: hand_floor to <Name>, say nothing yourself.`;
- anything else: `[DIRECTOR] This was for <Name>, not you: say nothing.`
The app's steer rule carries it: a host reply nobody has heard yet is replaced and made again with the steer in its context (on the call the reply began 0.4 s before the transcript); one already heard is not cut, and the steer shapes the next. Being `route`, it never ends a director's `room.hold`: that still waits for the director's steer. Turns are steered by speech order, not transcript order: a transcript whose speech began before the last steered turn's (`ctx.turns.starts`; on the call a remark's transcript landed 0.5 s after the question's) sends no steer. The hand-off is the host's own `hand_floor` and runs through the floor's usual rules (an away director's stand-in, an offline session); the floor task it makes for a named agent is that turn's own (`since`: an earlier task of the agent within the twin window is not its twin, B57), so a follow-up question is never folded into the question before it. The agent is marked addressed (it may speak aloud, B120 (b)). No steer when that agent already holds the floor (the host is gated), when another agent holds a held floor or a walkthrough runs (his words are that presenter's), in quiet mode, or when the agent is paused or at its model limit (the host answers, as ever). A spoken turn that goes on with an open ask of that same agent (B59) joins it and gets no steer. The thin host is not steered.

**Its line is waited for (B120 (b)).** The SSE `say` of a line carries `addressed: true` when its speaker is being addressed (named or steered to in the last minute, holding the floor, or owing him an answer: `addressedRecently`). In the app, the time such a line waits behind the host's own voice does not count toward `STALE_CLIP_MS` (15 s), up to `ADDRESSED_WAIT_MS` (45 s) in all (`behindHost`). The host's playing is counted from its first start without a stop between (several starts count as one stretch) and credited however it ends: its audio stopped or cleared, the session lost, the floor's timeout. Any other line ages as before. So Claude's answer queued while Conn speaks is said after it, not dropped as "waited too long".

**TIME never rides in an answer (B120 (c)).** A due TIME nudge waits while an agent or the director holds the floor or presents (as before), and now also while a line of theirs is queued for the floor, being rendered, or sent and not yet played (`meeting.gated`; a sent line whose fate never came, a tab gone, stops counting after `LINE_GATE_MS`, 2 min; at most `NUDGE_WAIT_MS`, then context only). Its inject says: say ONE line on its own, "Never inside an answer to a question, yours or anyone's". The host's clock line: "never inside an answer to a question".

## B127 canvas tours are instant and obedient; B128 what is on screen goes with the ask (binding; the website room, 12 Dec, 15:39 to 15:50 UTC)

**Navigation is the tour's own control (B127).** "Please go back to the previous screen" became a question task (about 10 s) and nothing moved. `parseControl` (server/walkthrough.mjs) now strips the courtesy and the presenter's name at either end ("please", "can you", "let's", "could we", "..., Maple") and takes the long forms: back ("go back one page", "previous", "the page before", "go back to the previous screen", "go back to the last page"), next ("next page", "show me the next one", "go to the next page"), goto (`{n}`: "show me step 3", "take me back to the first slide"; `{name}`: "go to the lodge page", "show me the transfer screen"), pause ("stay on this page") and device ("fill window", "full window", "switch to laptop view": `{op: "device", device}`, "fill" or a viewport name). A turn is a control as a whole (at most eight words once the courtesy is gone) or as the one control sentence of a turn whose other sentences (at most three, 40 words) go with it: the control is done at once, and what else he said goes to the presenter as a task of its own (`remark`, title `Said with "<op>" at step k`, `said` his words, the tour's context; a request in it is marked as one), never dropped ("Go back. I'm still stuck here", "Next. Show me the price"). A control inside one sentence with a request ("go back and make the price bigger") stays the presenter's task. A `name` goto is a control only when the tour has that page: the first non-inserted step whose frame, address or title has every word of the name (plural and possessive forms folded), else the first whose line has them; an unknown name falls through to the presenter. Measured with a mock canvas answering in 40 ms: 43 to 44 ms from his words to the page on screen.

**Back and goto put the page on screen, and say so (B127).** "Back" is the previous screen: the nearest earlier step with a page of its own (`drive` or `show`) that differs from the page on screen; a step with none (an answer inserted as a line) and one that shows the same page again are skipped (15:42:24: Maple's back landed on its own inserted line, and nothing was sent). A move onto a step with no page of its own shows the page it belongs to (the last step before it with one). `back`, `goto` and `device` send the step's command again even when the tour put that page there itself (the agent's own `canvas.drive` may have moved it), unless the step clicks or types. Every move (`next`, `back`, `repeat`, `goto`, `resume`, `device`) is done once its page is on screen: a driven step that answers ok, or a frame shown by its address (done the moment it is shown, before the line's paint wait); a step with nothing to show is done as it is. A move that did not land is never narrated: the tour goes back to the step it was on (where the canvas really is), pauses and holds, so the same words retry the same move. A replay for back, goto and device is absolute: the step's own command when it names its page (a `play`, `go` or `open`, with no `next`, `back`, `pan`, `click`, `type`, `scroll by` in it), else a `play` of the frame the canvas said that step showed (its answer's `state.frame` and mode); a page reached by a relative command whose frame the canvas never named is not guessed (`did not land`, "no frame the room knows"). "Back" compares pages by what the canvas said it showed (frame and slide), else by the absolute command, so `play(A), next, next` goes back to the second screen. A goto's page (by number or name) is checked before anything changes: an out-of-range one is refused with the pace, the line and the position untouched. A pause while a move is on its way settles it (`paused before it landed`). WALK `<op> on screen (step k of n[, by its address]), <ms> ms (<who>)`, `data { op, landed: true, ms, how }`, or `<op> did not land (<why>): the canvas did not move`, `data { op, landed: false, why, code }`; a pause before the page landed is not landed either. The human's own move that did not land also posts one chat line ("The canvas did not move (...)"). `walkthrough.control` from an agent waits for that answer, the player's own and only outcome (at most `LANDING_MS`, 45.5 s: two command timeouts with the room's second, his typing held up to 20 s, the paint), and returns `{ ok, landed, ms, walkthrough }`, or `{ ok: false, landed: false, why, note }` ("Do not tell <human> it is done"), or past the bound `{ ok: true, landed: null, pending: true, note }` (still on its way, never called a failure); the human's stage buttons do not wait. New fields: `name` (goto by name), `device` (op `device`). `ctx.walk.landing(ms)` is the same answer for the server.

**The page he holds stays (B127).** 15:43:44 to 15:43:51: after the human asked to go back, the answer played and the tour moved on 6 s later by itself. After any pause (his voice, the stage button, his hand on the canvas, his typing, his cut-in, an agent's pause), back, goto, device, or his question (a task, a hand-off to another agent, a turn to the host), the tour is held (`held`, kept apart from the pace: a tour started at `wait` is held too, and a continuation of the same deck keeps the hold and the wait) and the pace becomes `wait`: the tour plays what is asked on that page, then waits. WALK `pace wait: stays on this page until <human> says next or continue (<why>)`, `data { op: "pace", pace: "wait" }`; the walkthrough state carries `held: true`. His "next" plays one page and waits again; his "continue" (`resume` by the human) gives the pace back as it was (`pace auto again`), as does "continue on your own" (B42). An agent's `resume` never gives the pace back, and while the tour waits on a held page it moves nothing (WALK `resume (<agent>): stays on this page ...`); an answer inserted at `now` plays on the held page and the tour waits after it. The question's ask says so ("never go on past it yourself (no next, no resume)") and names `walkthrough.control` for the moves he asks for.

**A move he asked for goes through the hold (B127).** 15:40:40 to 15:40:58: the human asked Maple for Fill Window, touched the device menu while it worked, and its three `canvas.drive` moves were refused (`hand`). The 20 s hold after his own move on a canvas (`HAND_WINS_MS`) still refuses an agent's unasked moves, but: an open task of his to that agent from the last 3 minutes (`ASKED_MS`; from him, or passed on by the host with his words, or a floor hand-off) whose words ask for a change of view (`asksForMove`: Fill Window or full screen named, a verb of moving such as go, back, show, open, switch, jump, zoom, scroll then a view word such as page, screen, slide, window, layout, device, size in the same clause, or a verb of wanting or changing such as want, need, prefer, change, set, make then a word that is only about the view: view, window, layout, device, mode, a device name, full screen; "what do you think of this page" and "change the price on this page" lift nothing) lifts it for that agent (CANVAS `<human> asked <agent> for this (tN): the hold after their own move is lifted`, `data.lifted`); any other open ask of his to it makes the move wait the hold out and then run (CANVAS `... the move waits N s for the hold to end`, at most three times), instead of failing. A waiting move is tracked: the room's close ends it, and when its time comes it is sent only if that ask is still open, the room live and its caller alive, else `cancelled`. With no ask of his, `hand` as before. His words are the task's `said`, the host's `words`, his own addressed ask, or the turns a floor hand-off quotes (never the room's text around them).

**The device (B127).** A tour step's `play` with no `device` gets one by the frame's size: the canvas's folder comes from Marver's registry (`~/.marver/running/*.json`, `MARVER_HOME`, by the tab's port), the frame's `meta.viewport` from `design/scenes/<scene>/<frame>.tsx` (or `.jsx`, `.html`), its width from `design/config.ts` `viewports` (else Marver's usual names). A desktop frame (1000 px or wider) plays at `device: "fill"` (Marver's Fill Window); a phone or tablet frame (narrower), and a slide (`meta.slide: true`), keep their own size. Files not readable: the frame's name decides (`mobile`, `phone`, `tablet`, `ipad` ... keep their size; a numbered `NN-name` is a slide), else Marver's own choice unless the step plays `as: "prototype"` or `"focus"` (then `fill`). A device named during the tour sticks for the later pages that name none: a step's own `device`, the presenter's own successful `canvas.drive` with a `play` device (`walk.noteDevice`), and `walkthrough.control device` (his "fill window" by voice), which also applies to the page on screen over what its step named. A device the canvas does not have (Marver answers `bad`, "no device ...") is dropped and the page played at its own size; that second answer goes through the same rules as any (his typing waits, his hand pauses, nothing is shown by address over his move). A device change replays the frame on screen (its `play`, or the frame the canvas said it showed) at the new device, never the step's relative commands. The walkthrough state carries `device`. skill/agent/marver.md documents `device: "fill"`.

**What is on screen goes with the ask (B128).** Review r1: the line is kept apart from the ask, in the task's `screen` (`line`, `tab`, `frame`, `title`, `viewport`, `shot`, `shot_url`, `file`), so what reads his intent (`askedToSee`, `deckAsked`) only ever sees his words; it is added where an agent is given the task (a named job's prompt, the stand-in's, a remote agent's `promptOf`), and the TASK line says `[on screen: <frame>, screenshot <path>; the task's screen says more]`. The task is reserved before the screenshot is awaited, so the same words a second time (the floor hand-off and the direct address of one utterance) join it. Judged on his words only: a tour question's `said`, never the room's prompt around it. A question said to the presenter by name while its tour runs is a tour question too (no wait, the tour's context added). The canvas read is the one the driver moves: on the stage, or beside a document. The screenshot is copied into the session folder, `shots/<scene>--<frame>.png`, which every engine's job may read (it is in their read roots), and the room serves it at `/shots/<name>`; a remote agent is given that address. 15:49:48: "Could Codex please analyze the entire slide?": Codex guessed the wrong page and asked for a screenshot. A task from the human, the host or a floor hand-off whose human words are about the screen (screen, slide, page, frame, canvas, view, layout, design, "this page", "look at this", "analyze" ...), and every question asked during a walkthrough, gets one more line in its ask, and `screen` on the task (`server/canvas-frames.mjs`, `screenContext`): for a Marver canvas on the stage, its state read fresh (`{do:"state"}`, about 1 s at most, else the last known: board, mode, frame, title, slide, the frame's viewport), its folder, and a screenshot of that frame: `marver shot <frame> --json` with the canvas's own CLI in its folder (about 2 s on a running canvas; the same frame within a minute is shot once), its absolute path (`design/.local/shots/<scene>--<frame>--light.png`), with "Open it before you answer; never guess which page it is". An ask about the screen waits for the shot up to `SHOT_WAIT_MS` (2.5 s); a tour question never waits: it names the path the shot lands at, as on its way. A board in canvas mode has no frame and no shot. A room page: its file path (the session's `artifacts/`), and the part he is pointed at. The stage closed: the canvas or page last on it, said so.

## B136 Marver 0.47.1 in the room (binding; Marver 0.47.1, published 15 Dec, its docs/agent-drive.md "The messages"; a 0.47.0 canvas is driven as before)

- **Feature-tested, never by version.** The app keeps `ready.events` per canvas and reports it (`canvas.report {..., events}`); the server keeps it with the canvas's status (`canvas.state` lists it) and the walkthrough asks `canvas.info(tab).events.includes(<event>)` before using any of the below. A canvas with no `events` (0.47.0) sends none of these messages and gets the B107/B127 behaviour.
- **What the canvas says by itself** reaches the room as `canvas.report {tab, client, event, ...}` (app: `lib/canvas-messages.ts`, `reportOf`): `event: "reloading"`; `event: "visibility", visible`; `event: "held", held: "words" | "capture" | "none"`; `event: "ui", by: "person"`; each with the canvas `state` (now including `device`). `hand` gains `kind: "esc"`. Each is one `CANVAS` line.
- **reloading.** The canvas is about to load again: its pending commands end at once as `no-page` ("is loading again"), its status becomes `connecting`, the app greets it again (and again on the iframe's `load`, as for any new document), and the walkthrough forgets what it had landed (a step is sent again). Before the first move after any reload (this event, or `connecting` after `ready`), the server reads `{do:"state"}` first (CANVAS `loaded again: reading where it is before moving it`).
- **visibility.** A driven step answered `visible: false` on a canvas that sends `visibility` waits for `visibility {visible: true}` before its line, at most `VISIBLE_WAIT_MS` (15 s; then the line plays as before): WALK `step k: on the canvas, not in sight: the line waits until it is`, then `in sight again` or `still not in sight after 15 s`. The server's `until(tab, "visible" | "free", ms)` resolves on the event, false after `ms`.
- **held.** A step answered `held` on a canvas that sends `held` waits for `held {held: null}` (`until(tab, "free")`, at most `HELD_MS`), then sends once more; no `state` polling. A 0.47.0 canvas is still read about once a second.
- **Escape.** `hand {kind: "esc"}` on a canvas the tour drove stops the tour (`stopped (<human> pressed Escape on the canvas)`); Marver has given the UI back itself, so nothing is restored over it.
- **ui {by: "person"}.** He brought back what was hidden, or picked a device himself. For the rest of that tour (a continuation of the same deck included) the walkthrough never sends `ui all:false` and never sends a `device` (its Fill Window default, a step's own device, an agent's sticky device) unless he asks (`walkthrough.control device`, his "fill window"); WALK `<human> brought the UI back or chose a device (<device>): the tour keeps both for the rest of it`. The inference from an answer's `state.ui.all` stays only for a canvas without the `ui` event.
- **prepare warm.** The first page's `prepare` (alone in its command) answers `warm: true` once its frame is loaded, or `warm: false` at once (an unknown frame, not up yet). The answer carries `warm` (`canvas.drive` returns it too); the tour waits for it, at most `WARM_WAIT_MS` (4 s), before its first move, and logs WALK `first page warm (<frame>, <ms> ms)` or `first page could not be warmed (<frame>): it loads as it plays`.
- **The device in use is kept.** On a canvas that sends `ui`, a `play` whose device equals `state.device` while the canvas is in play (`state.mode` not `canvas`) is sent without `device` (Marver keeps it); from the canvas, or on 0.47.0, the device is sent as before.
- **Review (Codex, 15 Dec).** After a reload, one `state` read is shared per new document: the moves that come meanwhile wait behind it and go in their order once it answered; a read that fails moves nothing (`not-read`) and the next move reads again. A reload while a step is still on its way to its line (driving, or waiting for sight) wakes that step and sends its page to the new document before the line; a line already playing goes on. A step paused and resumed while it waited for sight waits again before its line. A command's own answer that changes `visible` or `held` frees the waits too. Events count only from the browser tab that executes this canvas's commands (another tab's reload only changes that tab's status). On a canvas that keeps the device, a phone or tablet frame is played at its own `meta.viewport` (`device: "<viewport>"`), and a slide or a frame whose viewport is not known starts from the canvas (`exit` first); the device in use is followed through the command (`exit`, `open`, `reset` leave play), so a device is left out only when the canvas is in play at that very device at that step. A device picked with a digit key while the UI is hidden leaves the UI to be given back when the tour ends. `findMarver({ appRoots })`: this repo's own Marver is looked at last, and tests pass `[]`.
- **In a real browser** (opt-in, `npm run test:marver`, `test/marver-events.e2e.mjs`): a real 0.47.1 canvas on the stage over raw CDP, with visibility (a blank tab over the room, then closed), held (an input in the canvas) and Vite's full reload fired as the Marver team's own test does; the room hears each.
- **The grant.** `conn-live start` keeps granting `marver drive allow <origin> --hands --for 12h` when that CLI's `drive --help` lists `--for` (0.47.1 prints `allow <origin> [--hands] [--for 12h]`), else plain (B107).
- The app's own Marver (`app/` devDependency, the design board) is `^0.47.1`. Canvases in other repos are upgraded only after a call, with the human's go for the website canvas.

## B124 to B126, minimal: agents stop when he speaks, a pure "stop" stops everyone, a request to one named agent is its task, a paused tour gives way to named turns (binding; website room, 12 Dec; supersedes anything above that conflicts)

The human, at the end of the call: "especially when they would be talking over me, which is very annoying. It didn't cut as expected." Built minimal after two Codex reviews of a larger build (stop sentences taken out of mixed turns, server-consumed stops, late-stop cutoffs, the room handing paused-tour turns over, an idle-floor give-way): those are dropped. Code: `app/src/lib/voice/handover.ts` (`stopIn`, `stopCommand`, `bargesIn`), `turn.ts` (`SILENT_CAPTIONS_MS`, `VOICED_MS`), `scheduler.ts` (`spokenStop`), `logic.ts` (`staleMuted`, `MUTED_STEER`, openers), `session.ts`, `index.ts`; `server/floor.mjs` (`stopCommand`, `onHumanTurn`, `steerToAddressee`, `asksSomething`, `presenterPaused`), `server/tasks.mjs` (`requestOf`), `server/walkthrough.mjs` (`onHuman`, `remark`), `server/holding.mjs`, `server/index.mjs`, `server/realtime.mjs`, `server/actions.mjs` (`room.say`, `floor.release`, `humanChat`). Tests: `test/wedding-room.test.mjs`, `test/wedding-room-server.test.mjs`, the B124 tests at the end of `test/voice-room.test.mjs`, the call's order and timing in `test/fixtures/b124-replay.json` (its words made up).

- **An agent's clip stops when he speaks (B124).** On the call Codex's 16.7 s clip played 12 s over him: the live captions wrote no word of his first sentence for 5.7 s while the detector held his turn open, and "This is a problem" did not count. Over a clip now: a clean sentence cuts it (nothing heard is the agent's own line, and three words of his, one more than a small word); and when the captions write words as he speaks (client commits) and have none of this open turn, a voice the detector and the mic's level both hear cuts it once the turn is `SILENT_CAPTIONS_MS` (1.5 s) old with `VOICED_MS` (1 s) of voiced level samples (silences between bursts count nothing). Words cut at once as before; captions that write only after a pause prove nothing by their silence.
- **A pure stop stops everyone (B124).** A turn that is only stops, with greetings and names around them ("Stop.", "Hey, stop it please.", "Codex, stop", "quiet", "be quiet", "enough", "hold on", "hang on", "silence"), decided on its final transcript, stops all speech: in the app (`spokenStop`: `interrupt("stop")`, so the clip playing, every queued clip and the host's reply end, nobody answers it, the orb stops thinking; `conn.turn` `verdict: "stop"`), and on the server (`onHumanTurn`: `stopSpeaking` with "<human> said stop", which ends the clips out by url, drops the waiting lines to the chat marked not said and lines being made, and cancels a holding line armed or being rendered; a playing tour pauses; the turn is consumed: no task, no tour question, no steer). Typed, the server tells the tab (`ui { stop: true, by: "system" }`) and the host gets the chat line as context only, as it does a typed walkthrough control (whose words for another agent make that agent's task once, never a second time from its @mention). Over a clip, a caption "Stop" cuts that clip at once, as any decisive word does; queued lines wait for the final (it may be "Stop the timer."), and a turn whose captions say only "stop" asks the host nothing and plays nothing queued until its final lands (at most 4 s, or its transcription fails: then its caption words decide), then is a stop or is answered as ever. A short stop whose final is empty ("Be quiet.", "Hang on.") keeps its caption words, over a clip too. A stop may repeat ("Stop, stop, stop!"). Work begun before a stop (a tool batch, a muted filler's redo) asks no reply when it lands, and a thin host's decision for an earlier turn says nothing (`supersede`). **A late turn changes nothing new:** the app acts only on the last turn whose speech began; the server knows that turn by identity (`ctx.turns.latest`, not milliseconds), and an older turn's stop, "say nothing" steer or joined fragment drops no reply, changes no quiet and steers nothing (an older question still hands its agent the floor). **A stop with other words in the turn is an ordinary turn:** the barge-in already cut the speech, and the words are routed as ever (during a tour, a control's remaining words that ask another agent are that agent's task, `remark`).
- **The host says nothing when told to (B124).** The B120 "say nothing" steer also drops the host's reply to that turn (`dropReply`; his speaking again or his next turn, typed included, lifts it). The filler guard mutes "I'm staying out of this one" and its kind; the read-back guard mutes "That sounds really frustrating...". A reply that tells him he is muted now while he is not ("While you're muted...", "You're on mute"; not "If you're muted, press M") is muted and asked again with `MUTED_STEER` (PREEMPT `why: "muted"`).
- **No holding line after the agent's own line (B124):** a clip of anyone's that started or played since his turn counts as said. **An inject is never created twice:** a retry of an item the session has seen is settled without being sent; the provider's `item_create_duplicate_item_id` for the item in flight settles it as delivered and reports a `conversation.item.added` for that id, so the server's pending list lets it go; the server logs the error as a benign RT line.
- **A request to one named agent is its task (B125).** The named-turn path (`requestOf`, spoken, typed, and the walkthrough's own check) takes, besides "<Agent>, ..." at the start of a turn, a clause (wherever it starts in the sentence, comma or not) that asks one agent, by its own name, as the one to act, for work: "can / could / would / will <agent> ...", "I'd like / I want / I need <agent> to ...", "ask / tell / get / have <agent> to ...", "<agent> should / can / must / please ...", "<agent>, please / can you / I want you ...", or a sentence that wants something ("I want", "we need", "I'd like", "I'd love") made by, from or for <agent>. The whole turn is the ask. Mid-sentence vocatives count ("Before we move on, Codex, could you read the draft?"). Not a request: a request said no to in its own clause or its first words ("don't ask Codex to", "Codex can't", "Codex should definitely not", "can Codex please not"; "why the page does not load" is no refusal), a preference ("I'd prefer Codex"), praise ("I love the design by Codex"), a possessive ("Codex's page", "can Codex's changes be reverted?"), talk about an agent ("while Codex was speaking"), and aliases or the director's mishearings ("cloud") anywhere but at the start of the turn. Two or more agents asked as the ones to act, together ("Can Codex and Maple compare?") or in separate clauses or sentences: nobody's task, the host coordinates it. Agents named as what is compared or worked on ("Codex, please compare Maple and Claude") are not asked. `asksSomething` counts a want as a request, so the B120 steer hands the floor over for it.
- **A paused tour gives way to named turns (B126).** While a walkthrough is paused or waiting, a turn that names the host or another agent goes through the normal named-turn path (B57's hand-off, or the agent's task when it asks one agent for work, even if it mentions the presenter); a call to the whole room (`toRoom`) is not the presenter's question, and the host answers it (the presenter's held floor goes back, the host is let in; the tour stays paused and takes the floor again when it resumes); a stop stops. A turn that names nobody is still the presenter's. **The presenter's lines play:** the presenter of a paused or waiting tour counts as addressed (`addressedRecently`), so its `room.say` is never diverted to the chat, and it takes back a floor whose holder has spoken and has no line playing or being made. `floor.release` from an agent that does not hold the floor keeps its waiting lines (`{ released: false, withdrawn: false, kept: n, note }`); a request with no lines is withdrawn as before.

## B143 Conn says nothing to turns for others; B144's group address (binding; website room 3, 15 Dec: 14 meta or coaching lines heard, 17 host replies cut after they began; supersedes anything above that conflicts)

- **A turn for another agent gets no host reply (B143).** A turn that names one agent the room can route to (an agent, not another voice, that can hold the floor: the director, or one with its own voice; name or alias, whole word), names no other participant and not the host, and does not call the room ("everyone", "guys", "all of you"), is not the host's: the app asks for no reply at all (`quietTurn`, app/src/lib/voice/logic.ts; `conn.quiet` with `why: "others"`). Two agents named ("Can Codex and Claude compare their notes?") or another voice stays the host's to coordinate. Not a name: a common noun after an article ("the maple page"; an alias such as "the maple agent" still is), a product or topic named after it ("Claude Code", "Scout Academy"), its work ("Codex's page"), or what a sentence is about or by ("talking about Alpha"). "Not you, Conn" does not name the host. Praise, thanks or a go-along word only ("Well done, buddy.", "Sweet.", "Yeah.") gets no reply either (`why: "ack"`), except a bare yes after the host's own last line asked something. A late final transcript (a turn given up on as no words) is judged the same way. Such a turn is excused from the stall watch and from the floor coming back, ends the orb's thinking, and a steer's pre-emption on it stops the reply and asks nothing again, unless the steer asks for a reply now and is not a routing steer. A typed turn is a new turn: the silence does not carry over to it. A final transcript that takes the name back makes the turn the host's again, owed an answer now or when its gate opens.
- **The room routes it, silently (B143).** A turn that asks the one agent it names something, and is not a direct request (`requestOf`), a summons (B145 `summoned`) or a reply the room handed to the last speaker (B145 `repliesTo`), is handed to it by the room through B145's `roomHand` (`namedAsk`, server/floor.mjs), also when that agent is saying a one-line answer (an automatic floor), never over someone else's floor or a tour. When the room routes the human's latest turn (a direct task to another agent, `roomHand`, the B120 "say nothing" steer), the `floor` push `{ kind: "not_yours", why, item }` names that turn (`ctx.turnItem`, set while the realtime logger routes it): before the app's verdict on it, the verdict asks for nothing; while it is being answered, an unheard host reply (no audio, or audio begun at most 300 ms ago) is muted and cancelled and never asked again (`conn.preempt` with `why: "others"`); for an older turn nothing changes. The final transcript does the same when it names an agent the captions missed.
- **The opener hold (B143).** The host's audio is held in the WebRTC jitter buffer (`RTCRtpReceiver.jitterBufferTarget`, `OPENER_HOLD_MS` 400) while the host is idle, and let go once the reply's opener is settled (`openerSettled`: eight words past the lead-in, or 90 characters) with no guard fired, or its item is all said, or its response is done (`conn.opener`, with `after_audio_ms`). A muted reply is never let go, and its mute lifts only `LOCAL_DRAIN_MS` (350) after the server stopped or cleared its audio: what was sent before still plays out here, unheard. Measured (scripts/hold-probe.mjs, Chromium loopback): the first sound plays 110 to 250 ms later; once let go the delay drains over about 4 s of speech. The guard's decision on room 3's meta lines came 16 to 272 ms after their audio began.
- **More meta and coaching openers (B143).** Muted like B132's, never asked again: "I'm here and listening", "If you want me (specifically)...", "just say Conn", "just ask it directly", "If you want Codex to respond", "I'll stay out of its way", "I'll leave this to Claude", "If you'd like, I can (also) help you phrase", "let me think about how to respond", after "no worries", "happy to help", "I hear you" as lead-ins. A second "let me think about how to explain..." on the turn's one filler redo is muted for good. A reply item that is only an acknowledgement ("Understood.", "Got it, happy to help.") is muted when it is all said (`why: "ack"`), once per turn: never asked again, unless the reply went on in another item, and then once (the redo plays). A yes or no after his question is the answer, never muted. "Let me switch the view", "let's adjust", "I can handle that window" are fillers.
- **A screen change is its own answer (B143).** A tool batch of only `set_view` or `set_ui` that applied (no `ok: false`, no `error`, no `applied: false`) asks for no continuation (`conn.quiet` with `why: "view"`); `show_agenda` and any other tool still get one (the opening names the items after it).
- **A call to the group addresses every agent (B144, its kept part).** "Guys", "everyone", "all of you" (`groupCall`, server/floor.mjs) mark every agent addressed, so its `room.say` is spoken, not posted to chat. The round of turns ("take turns", "introduce yourselves") is not built (B144, open).

## B132 Conn says less, B133 the director's tasks close themselves (binding; website room 2, 15 Dec: "Conn is repeating itself too much", "Are you still thinking?"; supersedes the holding-line wording of B44/B55, the bench of v1.6/B41 and anything above that conflicts)

- **Holding lines say the doing note or nothing (B132).** 13 in 17 minutes on the call, several back to back, every one "<Agent> is looking into it." The line now waits `HOLDING_MS` (5 s: an agent that answers within about 5 s needs none) and says only the owning agent's own doing note, from its own busy status (never one the room set, `via: holding`), spoken: "Maple is auditing the site, about two minutes." (`doingLine`, `spokenNote`: "~2 min" becomes "about two minutes"; a note that is not an -ing phrase reads "<Agent> is on <note>"). No note of its own, or a stock one ("looking into it", "working", "thinking"), and nothing is said: the room waits up to `NOTE_WAIT_MS` (15 s) for one, then lets go with a silent `HOLDING` event (`data { silent: true, why: "no_note" }`). At most one line per request (per task, as before), and never two for the same agent within `HOLDING_GAP_MS` (60 s; `data.why: "gap"`); an answer to his own "what's going on?" (B129's progress path) is exempt. The orb's doing state is still set once per turn (`holdingState`: reading, writing or thinking from his words) and taken back as before. `ctx.holdingNoteMs` and `ctx.holdingGapMs` override the waits (tests).
- **The host's meta lines are muted (B132).** A reply that opens by talking about its own silence or role, or another voice's silence ("I'm holding while Claude leads the walkthrough", "Okay, I'll hold here while...", "I should stay quiet while Maple is presenting", "If you want me to jump in, just say my name", "I'm here and I'll hold steady", "Claude isn't responding right now", "I'll let Maple take it") is muted like a filler (`metaOpener`, `hostGuard` returns `"meta"`), with the filler's limits (its first 90 characters, before a tool call, at most a syllable heard). Unlike a filler it is never asked again (no steer, no redo: `conn.filler` outcome `"meta"`), and it is checked on every reply, a filler's redo included (on the call "Let me check the current state..." was muted and its redo said "I should stay quiet..."). A muted meta reply does not use up the turn's one guarded redo. `PREEMPT` says "talked about its own silence or role ... never asked again (B132)".
- **The opening follows the mic check (B132).** On the call "Can you hear me all right?" got "Yes, I can hear you clearly..." and the opening waited for "What's the topic?". The host's opening section says: a first turn that only checks the line is answered in a few words and the opening goes straight on in the same reply (who is here, context, agenda). And the room steers it once (`openingAfterCheck`, server/opening.mjs): a hearing check (`hearingCheck`: "can you hear me", "is my mic working", "testing one two", ...) among his first two turns, with an opening in the host's instructions (`ctx.openingFrozen`, not a thin host) and no real opening line said yet (a host `SAY` of 15 words or more), sends one `[DIRECTOR]` steer with `respond: "now"` (`steer`, `route`): a reply nobody heard yet is redone with it, one already heard is followed by the opening as its next reply. `STEER` event `data.opening: true`.
- **The bench is on by default (B141, which reverses B132's default).** `config.bench.enabled` (default `true`; `false` turns it off). Any walkthrough invites it (a floor grant never does); a room may set `bench.min_steps` to require a long one (that many steps, or about four minutes of speech, `BENCH_MIN_WORDS` 552). Never the director's own recap (a director walkthrough titled recap, summary, where we are, status, progress, update...); `benchSkip` says why not, as a `CHAT` feed line. The invite tells agents never a build, a deploy, a publish or anything that changes the code or what is live, and a proposal that is one (`BENCH_BUILD`) is dropped, never shown or started. With `auto_accept: true` (off by default since B278) the work starts on arrival (`bench.offer_s`, default 0) with a quiet `Stop <Agent>`; with `offer_s` > 0 it first shows as an offer with `Not now <Agent>` (`bench.stop` declines it: `declined`, never started) and starts after that wait if the presenter's walkthrough still runs (else `lapsed`). A declined or lapsed offer does not block the next invite; "Accept all" leaves declined ones alone.
- **A line he moved on from is never said later (B132).** A clip dropped as `overtaken` ("the human has moved on since") settles its owed answer: it goes to the chat, marked "not said aloud: the conversation moved on", and is never rendered and said again (on the call Codex's headlines came back 20 s later over Maple's answer). Stale and cut lines keep B88's say-again.
- **A director task closes itself (B133).** On the call t1, t2 and t20 stayed accepted after they were done and Claude's orb said "could y... 2:33" for minutes. When the director, holding an open task (to it, owned by it, accepted or working, not private or bench), starts a walkthrough (`walkthrough.start`), answers inside one (`walkthrough.insert`), posts an artifact (`artifact.write`, or `artifact.append` with `done: true`) or says its answer (`room.say` that is not only a promise: "On it", "give me a second", "working on it, about two minutes" and the like, 12 words or fewer, keep it open), the task it answers is closed (`tasks.closeHeld`; which one: see the review bullet below): status `delivered`, `closed_by_room: "<what it did>"`, a `TASK` line "tN closed: Claude started the walkthrough (B133)", and nothing else (no chat card, no `[TASK delivered]` for the host: the act was the answer). With no other task held, a busy director status (reading, thinking, writing) goes back to `idle`. A later `task.deliver` of that task by the director is taken once, in full (its artifact, summary, card and host note, as an ordinary delivery), instead of "already delivered"; a second one is refused (409) as before. The skill (director/speed.md, "Deliver in the same breath"; director/room.md, "Offer it by name"): act and answer together, close older held tasks with `task.deliver`, and offer another agent's work by its name ("Want Maple to start the tour?") or hand his yes on at once.
- **The review of B132/B133 (Codex, 15 Dec: 3 P1, 12 P2, 2 P3), folded in.**
  - A muted meta reply stays muted until its audio buffer has stopped or been cleared (the clear is asked for again every 1.5 s while it plays); a reply made meanwhile does not lift it, and the voice never shows as speaking.
  - A meta opener is judged only on words the reply has finished: "I'll hold" or "Standing by" with no sentence end yet is not one ("I'll hold that thought" plays). "<Name> isn't responding" counts only for a name or alias of someone in the room (`metaOpener(text, names)`; the scheduler passes the roster): "Gmail isn't responding" is an answer.
  - The task an act closes is fixed before the act runs (`tasks.answering`): the one `room.say` names (`task`), else the only task the director holds; with two or more held and none named, nothing closes. A task taken while the line renders is never closed by it. `walkthrough.insert` closes only at `"now"` and only when it landed (a `{ ok: false }` result answers nothing), and any act closes only when it did not return `ok: false`.
  - A line only promises when every clause of it does ("On it", "give me a second", "about two minutes", "I'll take a look", a bare "Okay."); "On item two, the date is Friday." and "Friday." are answers.
  - A rejected `task.deliver` of a room-closed task (a missing artifact) leaves its one delivery unused.
  - Bench: a delayed offer starts only while its own walkthrough (`round.id`) still runs, and only for an agent still free (`idleAgents`); a proposal arriving after its tour ended is never offered; `bench.yieldTo` (his ask to that agent) withdraws its pending offer ("not started: the human needed Neon"); "Not now" pressed while the work task is being made stops it the moment it exists; anything that throws while starting (a full inject queue) settles the offer as "could not start" and never escapes the timer.
  - Opening: only a turn that checks the line and nothing else ("Can you hear me? Please start the tour." and "Am I on track?" are not), spoken to nobody else (no other participant named, no recipient); only for a host whose current instructions carry the opening (`ctx.openingLive`: a conversational host minted with no resume block; never a router, a thin or a rejoined host); a host line the app muted (its response preempted) does not count as an opening already given.
  - Holding: a turn that asks how it is going and for more work uses the status path only with a real doing note (a stock one says nothing); the progress-only turn keeps its exception.
  - `scripts/holding-replay.mjs` rebuilds a `room.say` render from its action's span (start = the ACTION time less its duration) to its VOICE line. Replay of the 15 Dec call: 13 lines with main's code (the call's own 13, same times), 0 with this branch; the 12 Dec room: 10 and 0.

## B213 Gemini Live 1 as the host voice (binding; 17 Dec: a second voice host, OpenAI stays the default; design and probes in the design notes)

- **Turns.** The voice's `turns`: `"hybrid"` (the default since B215, 17 Dec: native turns dropped the opening and three replies on false speech starts in Test 4) or `"gemini"` (native, opt-in; a room with no OpenAI key and no `turns` runs native, the only mode it can). Native's light detector (B215): a floor from the quiet end of the last 4 s, never under -75 dBFS; a start needs the level over max(floor + 12, -50 dBFS) for 120 ms, 6 dB more while the host's line plays; each start and stop carries `vad: { db, floor, threshold }` to the feed. Native: Gemini's automatic activity detection ends the human's turns after `silence_ms` of silence (default 350, 200 to 2000) and answers them; `START_OF_ACTIVITY_INTERRUPTS`, so his speech cuts the host's line (its `interrupted` flushes the audio here); its input transcript is the record of what he said (and the captions when there is no OpenAI key); no OpenAI key is needed. The app keeps control by its verdict, not by the mic (second review, 17 Dec: the first build stopped the mic while another held the floor, so Gemini, the only source of his words, never heard "Conn, you can talk again" or a walkthrough control). Gemini hears every turn (a muted mic sends nothing); its answer is held, unannounced, unplayed and with its calls not run, until the app decides: the app's reply request for that turn plays it from its start; a quiet verdict (B143, a stop, a noise) or another's floor (the gate, closed until the app says on open that the floor is the host's) drops it, Gemini is told its calls did not run, and the next reply is told it was never heard. So B143, the floor and the eagerness wait apply to Gemini as to OpenAI; the cost is that a reply plays only once the turn keeper asks for it (at once for a clear ask with his words in). When Gemini ends his turn, the app hears it at once (its stop and his words), so the keeper judges without waiting for the light detector. Room facts reach Gemini as soon as they change (not only with a reply request); an answer made before newer facts landed is made again when it is asked for, and facts alone never count as a request for speech. A light energy detector in the browser gives the scheduler its speech start and stop (the duck, the orb, the turn keeper) and nothing else; it learns nothing from a muted mic. "<no speech>" (Gemini's transcript of a turn it chose not to voice) is neither words nor a reply. Steers, tool continuations, the filler guard's redo (B14) and the greeting are plain turns, as before; B143 and B14 apply to Gemini's output unchanged. Hybrid: the turns come from the ears (below), as for an OpenAI host.
- **Config.** The host voice's `model` picks its provider: `"gemini-live-1"` runs the host on Gemini Live 1 (sample: docs/samples/gemini-host.config.json); anything else stays on OpenAI Realtime, default `gpt-realtime-2.1`. `voice` names a Gemini prebuilt voice (an OpenAI voice name, as the default `marin`, falls back to Gemini's default) and `language` (BCP-47, new participant field) its speech language. `eagerness`, `patience_ms`, `mic_filter` and `context_tokens` keep their meaning. Refused by validation: `gemini-live-duplex-1` (no text turns mid-session: the director could not steer it) and a Gemini voice that is not the host. `host.mode: "thin"` wins over the model (no realtime voice).
- **Keys.** The Gemini key is found as the OpenAI one: env `GEMINI_API_KEY` (or `GOOGLE_API_KEY`), then the keychain (`GEMINI_API_KEY` or `gemini-api-key`). It never leaves the server; `conn-live doctor` shows it, required when the running room's host is on Gemini. The OpenAI key is still needed (the ears, below).
- **`POST /api/session` for a Gemini host** answers `{ client_secret, model, voice, participant, host: true, live, mode, provider: "gemini", gemini: { token, url, model, instructions, eagerness, uses, turns, transcribe, max_output_tokens }, max_output_tokens, expires_at, patience_ms? }`. In native turns `client_secret` is null and nothing of OpenAI is minted. In hybrid turns `client_secret` is the ears' key: an OpenAI transcription session on the mic (the thin host's mint: `gpt-transcribe`, the room's noise filter and vocabulary) whose turns end on 600 ms of silence (`server_vad`, B216; the app's turn keeper judges the words, and Settings > Turn taking switches the ears to `semantic_vad` at the eagerness chosen). `gemini.token` is an ephemeral Gemini token (`auth_tokens/...`) for the Bidi WebSocket at `gemini.url`, locking the whole setup (model, the same instructions and voice tools as an OpenAI host, manual activity detection with `START_OF_ACTIVITY_INTERRUPTS`, NON_BLOCKING tools, output transcription, sliding-window context compression at 32k tokens down to 16k, session resumption), good for `uses` (4) sessions within 65 minutes. One `CONNECT` line names the model, the ears and the context bound.
- **The app** connects the ears (WebRTC, the mic track) and Gemini (WebSocket, 16 kHz PCM from the mic in 40 ms chunks; its 24 kHz voice through a loopback peer connection into the voice's `<audio>`, so echo cancellation, mute, duck, output device and the opener hold behave as with OpenAI). `app/src/lib/voice/gemini.ts` translates: the voice session and the scheduler send and receive the OpenAI realtime events of this contract, and `/api/rt` records the same events (Gemini's usage in the OpenAI usage shape). Mapping: the ears' turn events are the host's; human audio reaches Gemini only inside an activity opened at the ears' speech start (held, not sent, while the host's line plays, until words cut it) and closed by `activityEnd` on `response.create`; a reply with no human audio is a plain client turn; injected items are silent client turns (`turnComplete: false`), queued while Gemini makes a live reply; `response.cancel` closes the reply locally (its later messages are dropped; the next speech or trigger interrupts it at Gemini); `conversation.item.delete` and the prune do nothing (compression bounds the talk); an instructions refresh goes in as an `[INSTRUCTIONS UPDATE]` note of the changed sections; tool results go back `SILENT`, so only the app's `response.create` continues; identical calls repeated within a turn chain are dropped. Every `[ROOM NOW]` note restates the whole room (it always did: the newest replaces every earlier one). A GoAway or a dropped connection resumes in a new connection at a quiet moment; past the token's uses, the session is renewed as at OpenAI's 60-minute cap.
- **Opening (B213 fix, both providers).** A greeting whose reply only changed the screen and said nothing (Gemini calls `show_agenda` first and speaks after its result) is continued once; any other screen-only reply stays the whole answer (B143).
- **Cost.** Priced at Gemini Live 1 list rates (`server/prices.mjs` `gemini-live`): audio $3 in, $12 out; text $0.75 in, $4.50 out per 1M tokens, thinking as text out, cache reads 95% off each modality's rate. Each reply carries the model that made it (`response.model`, kept on its `RT` event), so a room that changes provider keeps its past replies' prices; a reply cut before Gemini's usage came is billed on its own id when it comes (`conn.usage`). The ledger names the provider `google`; the app's live cost view prices by the host's model.
- **Review round (17 Dec).** Transcription off: no word of his leaves the bridge (the ears or Gemini still find the turns). Hybrid: the mic stops reaching Gemini 0.4 s after his speech ends; a turn the app leaves unanswered (a noise, a stop, words for another agent) is retired, and the next reply is told so. Ids carry a per-session prefix. A cut reply keeps its place until Gemini's boundary for it. Nothing is sent before the socket's setupComplete, in order. A reply not begun when the connection dropped is asked again on the new one. Notes are acknowledged once sent (a reply still unheard takes them at once). A new reply cap renews the session at a quiet moment. Words held over the host's line are dropped only on the app's own echo verdict, and their audio is kept for the whole replay window.

## B131 the paused-tour presenter gets the narrowest claim (binding; website room 2, 15 Dec, 08:04 to 08:17 UTC; supersedes B126's "a turn that names nobody is still the presenter's", B127's remark task, and anything above that conflicts)

S10: the paused-tour claim came back in a new form after each of three fixes (B126, B127, B129). On the call "And FYI, Claude, ..." and the sentence after it, "this was a Claude feedback, not for Maple", "What's going on right now? ... the actual status?", "Stop. I'm eating.", "Very well done. I like it." all became tasks for Maple, and "move to the next slide then, to the next section of the website" became a task (3.4 s) instead of the room's next. Code: `server/walkthrough.mjs` (`onHuman`, `route`, `ask`, `alongside`, `parseControl`, `asksAboutPage`, `ABOUT_CALL`, `onCanvasHand`, `driveStep`, `addressee`), `server/floor.mjs` (`onHumanTurn`, `giveFloor`, `holdFloor`, `yieldRetry`, `replaceLines`), `server/realtime.mjs`, `server/actions.mjs` (`room.say`, `walkthrough.insert`, `task.decline`, `humanChat`), `server/tasks.mjs` (`decline`), `server/directives.mjs` (`playDirectives` `standin`), `server/index.mjs` (`playAnswer`), `server/canvas.mjs` (`WHEEL_MS`), `server/holding.mjs` (`STATUS_ASK`). Tests: `test/b131-tour-claim.test.mjs`, with the call's turn order and spacing in `test/fixtures/b131-replay.json` (its words made up; both replays fail on the code before this change).

**Who a turn is for while a tour runs.** The tour keeps `w.to`: whom the human last addressed during it (the presenter when it starts, and again after each of his controls). Each turn, in this order:
1. "Continue on your own" (B42): the tour plays through.
2. **Progress first (B129).** A turn that only asks how the work is going ("what's going on", "what's the status", "what's the actual status", "any update", "is it done") about the agent it names, else the one he was talking to, else the presenter, while that agent is at work: the room answers from its status (the holding line, or the chat), no task, the tour as it is.
3. **A control** (`parseControl`) is the room's, at once, unless the turn names the host or another agent (then it is said to them, and routed whole below: "Claude, can you repeat that?", "Claude, go ahead", "Pause. Mango, check the dates."). What else he said with it: a question or a request about the page is the presenter's task (`Said with "<op>"`, the move already made); anything else is context: WALK `<human> also said: "...": context, nobody's task`, `data { rest, context: true }`. Every control of his, spoken, typed or a stage button, makes the presenter his addressee.
4. **The host named** (`callsHost`): the host's (it takes the floor back, floor.mjs); `w.to` is the host.
5. **A name anywhere in the turn**, after a lead-in too ("And FYI, Claude, ..."), other than the presenter: one agent is that agent's (a request to it: its one task, by the named-turn path, and a floor the paused presenter holds goes back so its answer plays; only named, with a voice of its own: the floor is handed to it, B57; neither: the host); two or more: the host coordinates (B125). A request to one agent wins over the names in it ("I'd like Mango to compare it with what Orchard did" is Mango's). The tour is held while they answer.
6. **The presenter named** (or asked by name for something): the presenter's task (b).
7. **Names nobody:** a call to the room (`toRoom`), or a question or request about the call itself (`ABOUT_CALL`: the call, the meeting, the app, the agenda, the timer, the captions, the chat, the orbs, the test list or checklist, "my laptop", "my mic") is the host's: the tour is held, the presenter's held floor goes back for now, the host is let in (`permitVoice`); it takes the floor again when the tour resumes.
8. **He was last talking to the presenter:** a question or a request about the page on screen (`asksAboutPage`) is the presenter's task (c); anything else (a remark, thanks, praise, feedback for the room) is context: nobody's task, the tour as it is (paused stays paused, playing plays on), the host stays gated by the presenter's floor.
9. **He was last talking to another agent:** words that go on with that agent's own open ask join it (`tasks.continues` finds its task: the tour answers `joins`, and only then does realtime's `goOn` run during a tour: "From this call so far." joined Claude's ask; a room call, praise or a remark never joins anything); a question or request hands it the floor (as B120's steer would); anything else is context. Last talking to the host: a question or request is the host's.

Handing a turn to the host releases whoever holds the floor (the presenter's held floor, or the agent he spoke to before), as naming the host does. His spoken words merged into the floor task the host made for them (B57, B125) are that task's `said`, so the rest of his ask finds it.

`onHumanTurn` returns what the tour made of the turn (`tour`: `task`, `routed`, `joins` or null; `control` as before) and whom he is talking to now (`tourTo`); the spoken and typed paths record that as the turn's `to` in `ctx.humanTurns` (B120), and a consumed control is recorded there too, so the addressee after the tour is the one the tour knew. `ctx.walk.addressee()` gives `w.to`.

**About the page (`asksAboutPage`).** Any sentence, its courtesy words dropped (okay, so, and, nice, sweet, thanks, please, ...), of two words or more and not about the call itself, that is a question (a "?" or a question word first: "What did we forget here?", "Do you have a state for ...?") or says what should be ("should", "needs to", "has to", "must", "we need to", "I want(ed) / I'd like / we need ...": "needs to have at least one more picture", "I wanted the fill window view"), or is a request by the room's own detection (`asksSomething`: "Tell me what happens next.", "Can you make it wider?", "..., please") unless it is about himself ("I'm ...", "I was ...", "I need to think", "I think", "I like", "let me"). Not: "I need to actually think about that.", "I'm eating.", "Nice, that was quick.", "Very well done. I like it.", "Thank you, please.", "Like it's very slow right now, the animations".

**Controls with trailing words (`parseControl`).** Besides a whole turn (at most eight words once the courtesy is gone) and a control sentence among remarks (B127), a control may be one clause between commas of a sentence: "Okay, Maple, move to the next slide then, to the next section of the website from there" is `next` (the trailing clause is context); "I just scrolled up, but you can continue, Maple." is `resume`. Several controls in one turn: the last is his word ("Now back, now move back up to the next slide" is `next`; "back up to the next" and "up to the next" are next). Clauses that are only courtesy or a name are nothing. A "wait" or "hold on" clause leading a question about the page in the same sentence ("Wait, who decides here?", "Hold on, Claude, what do you think?") is how he asks: the whole turn is routed as one. The rest is at most three sentences and 40 words, else the turn is not a control.

**A declined task goes to the host (`task.decline`).** 08:07:27: Maple's live session declined t14, "meant for Claude, not Maple", and a stand-in job of Maple's took it. Now a named agent's decline (whoever made the task: his own words, or the host's floor task they merged into) is `cancelled`, note `<agent> declined: <reason>; the host has it`; its accept window is disarmed before anything else, its answer is no longer owed (`withdrawAnswer`), a floor the decliner holds goes back (a paused tour stays paused and takes it again when it resumes), and the host is told in one line: `[TASK tN declined by <agent>: <reason>] <human> had said: "...". It is yours now: if it was meant for someone else, hand it to them; if it asks for an answer, give it in one line; otherwise say nothing.` Never a stand-in job of the same agent. The director's decline keeps the background job (contract v1.1). (Review: a redirect to the agent named in the reason was built first and cut back: it left the floor, the debt and the accept timer behind.)

**A stand-in never moves a tour held for him.** A job's answer for an agent whose own live session is here (`tasks.attached`; `playAnswer` passes `standin`) that lands while that agent's tour is paused or waiting is said as one line of its own (its says joined, no page, no `then_say`, never inserted in the tour): the tour stays on his page, in its state. It never releases the tour's floor (no `release`, no floor hold of its own). (08:07:30: j6's `then_say` moved Maple's paused tour on.)

**The presenter's own line plays at once.** 08:16:22 to 08:16:37: Maple's answer, said while its tour was paused, waited 15 s behind Codex saying again a line the human had moved on from. A floor taken only to say again what nobody heard (B88's retry: its waiting lines all `again`) is marked `retry`; the presenter of a paused tour saying a line takes it at once (`yieldRetry`; a fresh line the holder issues itself clears `retry`): the retry's clip is cancelled (its words go to the chat, "stopped before it was heard"), its answer is no longer owed, FLOOR `released` "<presenter> answers <human> first: it was only saying again what nobody heard". The B126 rule (an idle holder gives way) stands; a holder saying a fresh line is not cut.

**An answer inside the tour replaces its unheard lines.** 08:16:37: Maple's two `room.say` lines for an ask, then its `walkthrough.insert` answering the same: the summary twice. `walkthrough.insert` at `now` in the agent's own running tour takes `task` (the ask it answers): once the insert is in (a refused insert, past `MAX_STEPS`, drops nothing), its lines for that ask nobody has started hearing (waiting for the floor, still being rendered, or sent and not started) are dropped and no longer owed (`replaceLines`; without `task`, all of its lines not heard yet); FLOOR `replaced`; the result carries `replaced: n`. A floor request someone waits on (the tour's own, `holdFloor`) is kept. A job's room block played inside its agent's tour (B45) does the same for its task.

**A scroll is reading.** 08:11:56, 08:14:17: a wheel paused the tour and cut its line ("I just scrolled up, but you can continue, Maple. I didn't mean to interrupt you"). A `wheel` on the canvas neither pauses the tour nor cuts the voice, and is not the 20 s hand hold: after it every move on that canvas (an agent's, the tour's own steps) waits `WHEEL_MS` (1.5 s) and then runs (never refused for it). A move the canvas answers `interrupted` by a wheel: once the wheel settles, the steps it had not applied (past its `done`) are sent again only when they name their page (a `play`, `go` or `open` of a frame, and `ui`); a step already applied is never sent twice, and a relative one (`next`, a click, typing) is not guessed at: the tour pauses, as for his hand. A press, a key, Esc and his voice still pause the tour and cut the line (`hand`, B107, B127).

**Second review (Codex, 15 Dec).** The room's own pause, when it holds the tour for someone else, keeps the new addressee (only his control makes the presenter his addressee). The hand-off for an unnamed follow-up question to the agent he was talking to is that turn's own task (`ctx.steeredTurn`, as B120's steer): never merged into an older ask, delivered or not; only words that ask nothing join an open ask. A turn the director's speech aliases resolve to it ("Cloud, can you repeat that?"), and a joint request asking several agents to act, the presenter among them ("Can Orchard and Mango compare notes?", `askedAll`), are never the tour's: the first is the director's, the second the host's. A device name in a comma list ("compare mobile, tablet, and desktop") is no move: a device is a control only as a sentence. A control is never a progress turn ("Stop. What's going on?" stops; its rest, a progress question, is answered from the status); a progress question naming one agent makes it his addressee. A consumed control records the presenter even when it ends the tour. A move his scroll interrupted resends only its unapplied absolute steps, and that answer goes through his typing (`held`) and his hand like any, never shown by its address over his input. A question with a move holds the page it lands on. A floor task keeps the words that triggered it (`heard`), quoted when it is declined; declined bench work is cancelled quietly and its card settled, nothing for the host. A stand-in's block with no line (`release` only) leaves a held tour's floor as it is. Left for B139: a stand-in's page focus over a held tour, the continuation check's speech timing, a presenter's line behind a retry still rendering.

**Special cases removed:** the redirect of a declined task to the agent its reason names (review: cut back to the host); the paused presenter's default claim on every unnamed turn (B126); the remark after a control as an automatic presenter task (B127, review r1); "fewer than three words and no question: nobody's" (now one rule, about the page or not); the room call honoured only while paused (now in any state); the first voiced agent among several named (now: one named is theirs, several are the host's); realtime's blanket "a running tour routes its own turns" (only the turns the tour took); a wheel as a hand on the canvas.

## B226 agent voices on Gemini TTS and ElevenLabs (binding; OpenAI shuts down gpt-4o-mini-tts, tts-1 and tts-1-hd on 6 Jan 2027; the maintainers' blind test 17 Dec; supersedes every "gpt-4o-mini-tts" default above)

- **Models.** An agent's `tts_model` picks the provider (`server/prices.mjs` `ttsProvider`): `gemini-*-tts` Google, `eleven_*` ElevenLabs, anything else OpenAI. The default (no `tts_model`, and the director's default) is `gemini-3.8-flash-lite-tts`, first in the maintainers' blind test (4.75 of 5). `eleven_v4_turbo` is the fast option (about 0.15 to 0.25 s to first audio through the room against Gemini's 1.5 to 2 s). Without a Gemini key a Gemini model falls back to `eleven_v4_turbo` when an ElevenLabs key exists, else to OpenAI.
- **The clip path is unchanged.** Every provider's clip is mp3 at 128 kbps, so clip names, Content-Type and durations stay as they were.
  - ElevenLabs: `POST /v1/text-to-speech/{voice}/stream?output_format=mp3_44100_128`, streamed straight into the clip.
  - Gemini: `POST v1beta/interactions` with `stream: true`. Its 24 kHz PCM is piped into ffmpeg (libmp3lame, 128 kbps) piece by piece as it arrives, and each mp3 piece goes into the clip at once. The encoder starts before the request, so it adds about 50 ms to first audio.
  - Measured through `room.say`, 17 Dec: Flash-Lite first audio median 1.73 s (1.66 to 2.03), Gemini's own first byte about 1.65 s; ElevenLabs v4 Turbo 0.32 s.
  - ffmpeg is needed for Gemini voices (`CONN_LIVE_FFMPEG` overrides the binary).
  - `onChunk`, the 30 s first-audio and 10 s stall timers, and `fakeSpeech` are as before.
- **Keys.**
  - Gemini: as the host voice (`GEMINI_API_KEY`, `GOOGLE_API_KEY`, the keychain).
  - ElevenLabs: `ELEVENLABS_API_KEY` from the env, then the keychain items `ELEVENLABS_API_KEY` or `elevenlabs-api-key`, then `XI_API_KEY`. The key needs the text_to_speech permission.
  - `conn-live doctor` has an ElevenLabs row and an ffmpeg row, each required when the running room uses that provider.
- **Voices.** `voice` holds the provider's own kind of voice: a Gemini voice name (its library, `GET v1beta/voices`, including the extended `en-gb-storyteller-2` kind), an ElevenLabs voice ID, or an OpenAI name. A voice of another provider's kind is replaced by the agent's cast voice (`server/providers.mjs` `AGENT_VOICES`, by participant id then name; the thin host has one too). Samples: `docs/samples/gemini-voices.config.json` (the default), `docs/samples/elevenlabs-voices.config.json`. `scripts/voice-casting.mjs` renders three candidates per role per model and builds the picking page.
- **One format for agents** (`server/speech.mjs` `speechFor`; taught in skill/agent/voice.md "Sounding like a person" and the named-agent prompt `TAGS_GUIDE`):
  - Inline lowercase `[tags]`. A delivery tag (`[warmly]`, `[reading softly, slower]`) holds until the next one; a sound tag (`[laughs]`, `[chuckles]`, `[sighs]`, `[gasps]`, `[exhales]`, `[pause]`, `[long pause]`) happens at its place.
  - Plain punctuation for rhythm: ellipses for a beat, CAPS for one stressed word.
  - ElevenLabs gets the tags as written, with pauses as ellipses.
  - Gemini gets one text item per delivery, each with `annotations: [{ type: "speech_metadata", style }]`, and sounds as its inline events (`<laugh>`, `<sigh>`, `<short pause>` ...).
  - OpenAI gets the line without tags, the deliveries appended to its instructions.
  - `tts_tag` on a participant is its default delivery, used when a line starts without one. `tts_instructions` goes to Gemini's style only when it is 100 characters or less (a long persona drifts the voice).
- **Tags are never shown.** `stripTags()` (square tags and Gemini events; never markdown links, checkboxes or the room's uppercase markers) applies to the `VOICE` event, the `say` push (the captions), the `[X said aloud]` context copy, every chat copy (diverted, capped, not said aloud, unsaid directive and walkthrough lines, floor drops), the delivery summary, the walkthrough state, the transcript and `spokenMs`. Only the TTS input keeps them.
- **Names.** Room config `tts_pronounce` (`["Nguyen=Win"]`, settable now) respells words in the TTS input only. Gemini has no pronunciation feature: Flash-Lite once misread a short first name, and with a respelling every casting clip said it right.
- **Metering.** `server/prices.mjs` rows:
  - `eleven_v4_turbo` and `eleven_flash_v2_5`: $0.04 per 1k characters; `eleven_v4`: $0.08 (tags count).
  - `gemini-3.8-flash-tts`: $0.50 per 1M text in, $9 per 1M audio out, at 25 audio tokens a second. `gemini-3.8-flash-lite-tts`: $0.50 and $6. Both double on 1 Jan 2027 (`from`).
  - `ttsCost(model, { chars, seconds, at })` prices one line.
- **Settings.** The director's speech model (Gemini Flash-Lite, Flash, ElevenLabs v4 Turbo, v4, OpenAI until 6 Jan), a voice list for that provider, and a free voice ID field.
- **Review (Codex, 17 Dec, 15 items).**
  - Job environments never get `ELEVENLABS_API_KEY` or `XI_API_KEY`.
  - Whether a line answers a task is judged on its words, not its tags.
  - `stripTags` never touches code (fenced blocks, code spans) or Markdown: an indexing expression (`prices[model]`), a reference link (`[text][ref]`, `[ref]: url`, a label defined in the text), an inline link. A tag must stand on its own.
  - Gemini: the encoder must start before the request is sent, and its failure cancels the stream. A stream with no audio is a failed line, and the encoder's header is held until audio arrives. SSE events are parsed across any chunking.
  - Acknowledgements are keyed by the resolved model, the cast voice, the tag and the respellings.
  - `conn-live doctor` resolves providers as the room does (`speechProviders`).
  - The record strips tags from job results.
  - The README privacy table lists Gemini TTS and ElevenLabs.
  - The benchmarks turn acknowledgements off, need their keys, and refuse a take that rendered with another model or voice.
  - The samples allow Antigravity.
  - The default delivery holds until the first tag on every model.
- **Voice casting for any agent** (`server/voice-match.mjs`, catalog `server/voices.json`).
  - The catalog has 43 Gemini voices (prebuilt and extended `en-*` personas) and 33 ElevenLabs voices (the defaults and shared-library voices used by ID).
  - Each voice is tagged with gender, accent, age, pitch, energy, warmth, pace, register and best-fit roles. The maintainers' casting picks (17 Dec) are `favorite`. `cast` maps the usual agents to his picks:
    - Gemini: Claude en-us-elio, Alpha en-gb-storyteller-2, Codex en-us-techagent-4, Neon autonoe, host erinome.
    - ElevenLabs: Chris, Alice, Bill, Liam, River.
  - **Who is cast.** Every speaker (an agent with a `voice` or a `voice_hint`, and a thin host) whose `voice` does not fit its provider is cast. `voice_hint` without `voice` means `voice: "auto"`.
  - **Scoring.** Keyword rules turn the agent's words into wanted tags, with these weights:
    - `voice_hint` 3, `tts_tag` 2, `tts_instructions`, role, role file and instructions 1.5, name 1.
    - The room's title, playbook and brief.md count half.
  - **Adjustments.** A favorite adds 1.5, and an agent's own cast pick adds 8. A stated gender or age that does not match is penalized. Each pick is pushed away from the gender, accent and pitch already in the room. Ties break on a hash, so scoring is deterministic.
  - **Rules.**
    - Voices are distinct within a room.
    - An explicit fitting `voice` always wins and is never given to another agent.
    - An agent keeps its voice across rooms of one project (`config.project`, else the room folder's parent; stored in `CONN_LIVE_HOME/voice-cast.json`) unless that voice is taken.
  - **When.** Casting runs at room start, on every reload (an agent joining), and on reopen (through `acks.warm`), and lazily on a first line. Each new assignment is one `CAST` feed line: `voice: Codex -> en-us-techagent-4, technical, favorite`.
  - **Setting a hint.** `agent.add` and `conn-live agents add` take `voice_hint`, `voice`, `tts_model` and `tts_tag`.
  - **CLI.** `conn-live voices` lists the catalog; `conn-live voices match "<hint>"` previews the top three per provider.
  - **No model call.** Keywords and tags are enough; a typed judgment would only help with persona text that uses none of the vocabulary, and `voice_hint` covers that.
- **Word drops.** A recheck on 17 Dec covered erinome and autonoe, 3 lines each, through `tts()` and gpt-4o-transcribe. No words were dropped; the only misses were a contraction ("agenda's") and "floor" transcribed as "chlor". So there is no re-render guard: it would need a transcription of every line before it plays.
- **Tests.** `test/tts-providers.test.mjs`: conversion per model, mocked ElevenLabs, Gemini and OpenAI calls, keys, voices, prices and the ledger, and a room in which no tag reaches VOICE, the say push, the voices' copy, the chat, chat.md or the transcript. Live: `node scripts/tts-smoke.mjs` (about $0.01).

## S20 the room's two dials, staging, no unasked work (binding; Tests 8 and 9, 17 Dec: Alpha presents; supersedes the single B273 mode, B141's bench default and anything above that conflicts)

Code: `server/room-mode.mjs`, `server/floor.mjs` (`heldByRecording`, `onHumanTurn`), `server/panel.mjs`, `server/walkthrough.mjs`, `server/bench.mjs`, `server/actions.mjs` (`room.mode`, `room.chat`, `walkthrough.start`, `walkthrough.insert`), `app/src/lib/room-mode.ts`, `app/src/components/topbar.tsx`. Tests: `test/s20-present.test.mjs`.

- **Two dials (B286).** `floor`: `presentation` (the presenter alone; every other agent's line waits for the end unless the human asked that agent, which answers, then the presenter goes on; no panel, no votes), `panel` (the B273 panel protocol at the seams) or `working` (an open session, no seams). `recording`: on, nothing interrupts the presenter: other agents' lines wait, the host is told to stay silent, the room's "Shall I continue?" is never said; only the human stops or redirects. Off: as the floor says. The panel runs only on floor panel with recording off.
- **Where they start.** config.json `floor` and `recording`; else the old `mode` (`working`: panel, off; `recording`: presentation, on); else the room's purpose: a brief or agenda that says an agent presents (`purposeFloor`) starts on presentation, anything else on working; recording off. There is no default `mode` any more.
- **Who sets them.** `room.mode { floor?, recording?, mode? }` (the human, the director, the host voice; 403 for another agent), either dial at any time; state.json keeps both and the old `mode` beside them. `room-mode` pushes and `room_mode` in the snapshot carry `{ mode, floor, recording, by, since }`; the top bar shows both ("Presentation · ● Rec"), a click on the floor goes to the next, a click on Rec toggles it. The human's own turn sets them before anything else reads it (`roomOnWords`): "I'm recording", "we're recording this" turn recording on; "no panel", "this is a presentation", "I'm going to introduce the presentation to my colleagues" set the floor to presentation (never a question or a no). Conn's `set_room_mode` has both dials and carries the same instruction in its description (the persona is at its token budget; rule 18 adds only "Never create work nobody asked for.").
- **Stage (B282).** `walkthrough.start { stage: true }`: step 1's page on screen with no line, pace wait, no floor held, no nudge, nobody's addressee. The human's resume ("start", "start the presentation", "go ahead") or the presenter's `walkthrough.control resume` presents step 1 with its line at the pace given; any other move ends the stage. "Set up", "get it ready", "a starting screen", "stand by" (`asksStage`) never take an offered deck as a start (it is staged), and a floor hand-off task made from them asks for `stage: true`.
- **No unasked work (B283).** The bench invite is opt-in (`bench.enabled: true`), never while the presenter is alone (floor presentation, or recording), and sent by the director (by the host only in a room with no director).
- **The director's private note (B284; S23 B309 supersedes the task).** `room.chat { to: [one agent] }` from the director: a line in that agent's private thread, off the feed, never to the voice; context for the agent, never a task (no task, no job, no busy state). A live session gets a `NOTE` event (`data.to`, no words) on its watch and reads the words once with `note.read`; a job agent's next job carries them in its prompt; a remote agent's next claimed work carries them in its prompt (`delivered: "next_claim"`; a revoked one is refused). `note.read` consumes the notes, so it is a change, not a read: a call stamped for another session is refused (B292), and its result is never logged. Notes wait for one agent, not an id: removing or revoking it drops them, and a new agent under the same id starts with none. Two recipients, or any other agent or the voice, are refused. Work or an answer from an agent is `task.create`.
- **Asks to every agent, screen requests, web addresses (S23 B308, B314, B315 and their review).** A turn is one task per agent only when it addresses the group (`floor.mjs groupAsks`): at a sentence's head before a comma or what they are to do ("All agents, please test this", "all of you review it"), as a question's subject ("What does everyone think?"), as the ones asked or wanted to do it ("I asked all agents to give feedback"), or as a closing vocative; never a group named as an object ("Alpha, can you tell everyone ...", "Thanks everyone for the review"). It narrows to the agents only when two or more are addressed by name ("so please Codex and Alpha also contribute"), never to agents the ask is about. Spoken, it is made under an agent's ordinary floor too (never over a tour). A website, the clock and the room's status are room questions, never inherited by the last addressee. Screen-only is judged clause by clause: an explicit agenda change ("add a new item for pricing") or any other ask makes the turn more than a screen request. The host's `screenGuard` waits for the triggering turn's transcript and covers every work handoff (`handoff` with or without `to`, `ask_director`, `ask_agent`, a remote agent) and `hand_floor`. `page.open` from the host prefers the latest address the human's transcript spells near the host's, uses the vocabulary only when he spelled none, keeps the host's spelling when it is a room word, drops the query, fragment and any token-like path on a changed origin, and asks him aloud to confirm (`confirm: true`; the host is told to say it when the view change itself would be quiet). Unreachable pages are explained from the error's code first (DNS, TLS, refused, timeout), never from words in a hostname.
- **A panel of one (B285).** No vote: `soloCheck` passes the point when it has a line, a point of 4+ words, a line of 6 to 45 words, and at least half its content words are new to the slides since the last seam.
- **Keep going (B287).** A control that goes on (resume, next) with words that ask something: the presenter's task says do it silently, no acknowledgement, no insert at now; the room never holds the page for it. Within 60 s of it (`GO_ON_MS`), an insert at now over a playing line is dropped when it is only an acknowledgement (`ackOnly`) and played after the line otherwise. Words about the dials with it are the room's, no task. Any insert at now that cuts a line is followed by that line again, its own clip, in the same insert.
- **Numbered titles (B289).** The human's goto ("slide five", "restart from five", a slide number inside a longer turn) first matches numbered titles (a step's `title`, else its line's lead: "Swing five", "Part 2"; never "Slide 3") when the page on screen is one or within two pages of one; several: the nearest. Elsewhere the number is the deck's slide. The presenter's own `walkthrough.control goto n` is never remapped.
- **Review of fix/s20-present (Codex, 17 Dec).**
  - *Private notes* (the director's notes are no tasks since S23 B309; this holds for a private task, as the human's private thread to a remote agent). The public task reads "Answering privately". Its words reach only its recipient: a local job's prompt (its job private), and an attached session's `task.accept` and `task.list`. The answer is kept in the private thread alone: the task, `tasks.jsonl`, the feed (the `task.deliver` ACTION line has `summary: "(private)"`) and the pushes say only `(answered privately)`. A private chat message reaches the human's app, the director's watch (a CLI stream that names no agent), its writer and its recipients. It never reaches another agent's stream, live or in a reconnect snapshot.
  - *Staging and presenters.* A floor hand-off made from a stage request carries `floor.stage`. The job is told to answer with `{"steps": [...], "stage": true}`; room blocks accept `stage`; a staged deck or plan plays staged. Stage intent comes from this hand-off's own request only. It is about the deck, and "don't set it up" and "don't start" both count.
  - *The go.* A go while the page is landing is kept until the page lands. A go after a pause presents the staged step. An answer given before the go is never said again. A page that did not land pauses with that reason and is tried again on resume.
  - *Handoffs.* The human's turn marks whom it names before the tour routes it, so "Over to you, Codex" during a presentation hands Codex the floor.
  - *Mode words.* "Turn the recording off" turns it off. Mode words are taken out clause by clause: a turn with nothing else is nobody's task, and a request beside them is kept.
  - *Inserts.* Only whole acknowledgement phrases are dropped. A cut line said again first puts its page back (an absolute address or frame), counts toward `MAX_STEPS`, and is the same utterance (`again`, `retry_of`, old clip retired) when it was never heard. With the B288 resend that makes one utterance, never two.
  - *Titles and the floor.* Step `title`s survive validation and generated decks, and the nearest-title rule uses page distance. The purpose needs an affirmative presentation, not an incidental "present" or a sentence that negates one. An agenda change that moves the floor is pushed (`setPurposeFloor`). An explicit floor or recording is stored even when it changes nothing.
  - *Tests.* The server test runs under its own `CONN_LIVE_HOME` with fake providers.

## S21 the presenter's canvas, a cut line on the go, the attached agent's first sign, promises, no-ops, the floor beside a paused tour (binding; the family showcase, 19 Dec: Claude explains the room, Codex introduces itself, Alpha builds a deck live; supersedes anything above that conflicts)

No new UI in this round. Code: `server/actions.mjs` (`knownCanvas`, `openKnownCanvas`, `stageTourCanvas`, `onlyPromises`, `viewChange`, `agenda.show`), `server/view.mjs` (`change` `noop`), `server/ui.mjs` (`setUi`), `server/tasks.mjs` (`askedIn`), `server/walkthrough.mjs` (`quietAt`, `full`, `control` resume, `owns`), `server/holding.mjs` (`attachedAck`, `ATTACHED_ACK_MS`), `server/floor.mjs` (`armFollow`, `tourHolds`), `server/config.mjs` (participant `canvas`), `app/src/lib/voice/turn.ts` (`CLIP_HOLD_RUN_MS`, `Over.step`, `holdRun`), `app/src/lib/voice/scheduler.ts` (`overNow`, `holdClip`), `skill/SKILL.md` (setup step 8), `skill/agent/SKILL.md` and `skill/agent/voice.md` (accept first). Tests: `test/s21-showcase.test.mjs`, `test/s21-audio.test.mjs`.

- **The presenter's canvas (B293).** `walkthrough.start` whose steps drive a canvas, with no step naming a tab and no local canvas tab in the room, opens the presenter's known canvas first, then puts it on the stage alone and step 1 waits for its ready (B148, `CANVAS_READY_MS`). Known, in order: a local canvas tab of the presenter's the room archived (its writer, or its id or title names the presenter: it comes back); the presenter's own `canvas` address (config.json, participants); a local address in the room's brief or agenda, the one whose own words or nearest words (within 240 characters) name the board the tour opens, the deck it plays (`na-deck/01-cover` is deck `na-deck`) or the presenter, else the only local address there. Nothing known: nothing is opened (no guess between two). A `CANVAS` line says what was opened and from where. The director's setup (SKILL.md step 8) opens it before handing over.
- **A cut line on the go (B294).** A back or goto that lands in silence (B156) on a page whose line he never heard to its end (it was cut, or never played to its end) remembers it (`quietAt`; the WALK line says "continue says its line, which was cut; next goes on"). A resume on that page, his ("continue", "go for it", a stage button) or the presenter's, presents it with its line; next goes on. A page whose line was played in full is as B156 says: continue goes on to the next page. The presenter's resume of a page he holds still never moves past it (B127): saying its cut line on it is not moving.
- **The attached agent's first sign (B295).** A task the human's turn made for an attached agent (a live session, not the director, not a job), still queued (never the room's auto-accept), with nothing from that agent since his last words (no `VOICE`, `CLIP`, `CHAT`, `LAYOUT`, `CANVAS`, `WALK`, `FILE`, `DRAW` or `PAGE` line, no status of its own) `ATTACHED_ACK_MS` (4 s) after them, gets one host line, "<Agent>'s on it.", said as a holding line (`HOLDING` with `data.attached`), once per task. Never over speech (his, the host's, a clip playing: it waits up to about 4 s more, then lets go), never in quiet mode, never at the agent's model limit. It counts as that agent's holding line for B132's 60 s gap. It is said even while the agent's own tour is paused (B157's quiet reasons are for the doing-note line). The agent guide: accept first, then work.
- **Promises keep the task open (B296).** B133's promise test also takes, in a line of 12 words or fewer, a clause about what it is doing now or about to do: an -ing clause ending in "now", "right now", "next", "shortly", "in a second" ("Drawing how the room works now", "I'm pulling it up now"; never a noun in -ing: "Nothing now"), and "I'll / let me / I'm going to <verb> ..." ("I'll draw how the room works"; not "I'll be", "I'll have", "I'll say"). "On it. Drawing how the room works now." keeps t1 open; "Showing the costs now: twelve thousand a month." is an answer.
- **An ask to a named agent (B297).** `requestOf` also takes "please <agent> <does something>" anywhere in a sentence ("And then, in the meantime, please Alpha get ready for presentation later on.") and the vocative inside a request ("Can you please, Alpha, make a new slide deck?"). Not: "please <agent> is ...", the agent's work ("please Alpha's deck"), two agents (the host coordinates, B125 unchanged: also when they are asked in separate sentences of one turn).
- **The agent's clip goes silent on his voice (B298).** His first sound ducks an agent's clip at once (B223). A clip that is no presentation step (a line the walkthrough itself issued carries `step: true` in its `say`, `Over.step`) is held, its audio paused where it stands, once `CLIP_HOLD_RUN_MS` (250 ms) of unbroken voice is in the mic's level, about 0.3 s after his first sound, on any mic, unless the captions already hold words that do not cut it. A hold is not a cut: his words, B235's run (near mic) or the B173 fallbacks still cut it, as before; a sound that turns out to be no speech (a "yeah", a cough, or its own echo on a laptop mic, which stops with it) lets it go on from where it stood when his sound ends, as a lifted duck does (B93, B173). Once per clip (an echo never stutters it). The app reports it (`conn.duck` `state: "hold"`), the feed says "<Agent> held, silent where it stood", and the scorecard's talk-over ends a clip's audible time at its hold. A presentation step keeps B235 and the B173 fallbacks; Conn's voice is unchanged. Code: `app/src/lib/voice/turn.ts` (`holdRun`, `Hands.hold`), `scheduler.ts` (`holdClip`, `resumeHeld`), `server/realtime.mjs` (`conn.duck`), `scripts/scorecard.mjs` (`talkOver`); tests also in `test/s21-audio.test.mjs`.
- **No-ops say so (B299).** A host voice `set_view` that changes nothing (the stage already shows it, the panel already shut; not a new highlight or zoom) is not written (no "no change" LAYOUT line) and returns `{ applied: false, unchanged: true, already: true, note }`; `set_ui` that changes nothing (the theme already dark) and `show_agenda` on a drawer already open or closed return the same. The note: nothing changed, if the human asked say so in a few words ("It's already closed."), never "Done"; if nobody asked, say nothing. `applied: false` asks the host for its line (B143's quiet screen change is for a change that applied). Any other caller (an agent, a tour showing the page it is on) is as before. Evidence correction: on the call Conn's show_agenda close at 16:43:28 did close the drawer (it acted on his audio before his words landed), so its "Done" was true; the keeper read the state after it. Built anyway as the safeguard the row asks for.
- **The floor beside a paused tour (B300).** B255's release (the floor goes back `FOLLOW_MS`, 3 s, after a line of its when no line of its follows) covers an attached agent as it does the director. For an attached agent, a line said beside its own paused or waiting tour (not one of the tour's own lines, `walkthrough.owns(url)`) gives the floor back the same way; the task stays its own, and the tour takes the floor again when it plays on. A playing tour, and the tour's own lines between its pages, hold it as before; the director's own tour holds it whatever its state (B255 as built).
- **Review of fix/s21-showcase (Codex, 19 Dec: 2 P1, 16 P2, 2 P3), folded in.**
  - *Held is not heard (P1).* The time a clip stood held moves its clock on (`settleHeld`): its cut or end reports only what played, so B178's 1.5 s "delivered" never counts a hold.
  - *Loopback only (P1).* A known canvas is only ever a loopback address (`isLocalUrl`: localhost, 127.0.0.1, [::1]), from the brief, the agenda or the settings; "https://localhost.example.com/" is never opened.
  - *Presence (P2).* No "on it" for a task still `checking` its session, an offline one, or an agent whose session is not live (`sessionLive`): the presence check (B38) speaks for it.
  - *Its own signs (P2).* A sign is the agent's own line, chat, file or board, or an action it called (`ACTION`, logged only for actions that change something, not refused). A `WALK`, `CANVAS` or `LAYOUT` line alone is not one: the room writes those in the presenter's name when it routes his question or plays the tour.
  - *Its own lifecycle (P2).* The "on it" timer and its retries end only with a newer turn or `stop()`, never with the doing-note line's settle (B157), and a task it let go is never tried again.
  - *Cooldown (P2).* B132's 60 s gap per agent holds for it.
  - *Pause (P2).* Not while the room is paused (B266, `roomPaused`).
  - *Refusals (P2).* "please <agent>" looks at the words after the name without taking them, so "Please Alpha don't do that." stays a refusal.
  - *Where a request starts (P2).* "please <agent>" counts only where a request begins (a sentence, or a clause after a comma, "and", "then"): "The goal is to please Scout customers." asks no one, and a capitalised word after the name ("please Scout Academy parents") is a product, not an address.
  - *Said in full, by the step (P2).* What was said to its end belongs to the step and its line (`saidFull`), not to a position: an insert or a removal moves it with the step, a new line (`setSay`) is not said in full, and a B287 copy said in full marks its original too. The silent landing remembers the step (`quietStep`), not an index.
  - *A tour line after (P2).* A tour line issued or ended after a line beside the paused tour cancels the release that line armed.
  - *Renewal (P2).* A voice renewed while a clip is held lets it go on (`reset({ keepClips: true })`).
  - *Ownership (P2).* A presentation step is a line the walkthrough issued (`step: true` on its `say`), not any line of the presenter's while its tour is on: a `room.say` beside a paused tour is held like any agent line.
  - *Factual -ing (P2).* An -ing word followed by a finite verb is a fact, not a promise ("Pricing is final now.", "Training starts now."): the task closes.
  - *Ties (P2).* The known canvas is the one the most specific name fits (the board, then the deck, then the presenter); two different addresses fitting equally well open nothing.
  - *Short rooms (P2).* An unchanged agenda open before agreement keeps the short room's script (never read the items out, B184).
  - *Watchdog (P2).* The 45 s floor watchdog takes a held clip for what it is (`heldNow`) and looks again later instead of cutting it as stuck.
  - *A refused play (P3).* A held clip whose play the browser refuses ends as a failed play (identity-checked), never a silent hang.
  - *Agenda details (P3).* The search reads each agenda item's title, text, detail and outcome, not only `agenda.text()`.
  - *Callers (P3).* The `already` result of `agenda.show` is the host voice's only; an agent or the human gets what it got before (an unchanged drawer reads `applied: true`, `no_reply` after agreement).

## S23 the clock: every participant opens it, and it says less (binding; the S22 test room and its review, 21 Dec; supersedes the S20 "top bar shows both" and anything above that conflicts)

Code: `server/ui.mjs` (`clock`), `server/room-mode.mjs` (`roomLine`, `statusLine`), `server/memory.mjs`, `app/src/components/topbar.tsx` (`Elapsed`, `Segments`, `RoomRows`), `app/src/components/settings-ui.tsx` (`OnOff`), `app/src/lib/room-mode.ts` (`floorLine`, `changeLine`), `app/src/lib/live.ts` and `app/src/components/call.tsx` (`useDialChange`, `DialStatus`). Tests: `test/s23-clock.test.mjs`.

- **The clock's pop-up is the room's (B306).** `ui.set { clock: true | false }` (anyone) opens or closes it; `state.json` `ui.clock`, cleared when the server starts; `ui.get` and the snapshot's `ui` carry `clock`; SSE `ui { clock }` and every tab follows (an observing tab keeps its own click until the room moves it again). The human's own open and close report through `ui.set`. Opened by someone else it never takes the human's focus. The answer of any `ui.set` with `clock` carries `room`: the dials and the time in words; the host's `set_ui { clock }` note says it in one sentence when the human asked about the room or the time. Floor and recording stay `room.mode` (the human, the director, the host); the budget is `meeting.budget` (anyone).
- **The host knows the room's status.** Its Right now ends with one byte-stable line: `- The room: <floor> floor (<what it means>), recording | not recording. The clock pop-up shows it (set_ui clock).`, refreshed when a dial changes; last, so a busy room's cap drops it before the artifacts.
- **The pop-up (B307).** One detail line that never wraps ("2:44 of 30 min · Room status 2 of 6"; a long item name is cut, never the time). Floor: three segments and one line on what it means; while recording, the line says the agents wait. Recording: a switch. Then, with a budget, Add (+5, +15), and Budget (None, 15, 30, 45, 60, 90), the current one selected. Floor and Budget are radio groups: one tab stop, arrow keys, a focus ring only from the keyboard; a click on the choice already made still submits it. The switch is disabled for an observing tab; its off state is plain in dark (a light thumb on a stronger track), for every switch.
- **The line under Conn.** Said only for a real `room-mode` push (a reconnect's snapshot sets the dials silently); gone the moment the call is not live, never said late. A floor and recording changed together are both said; while recording no line promises the agents' points ("Panel now · recording, so the agents wait"). A persistent `role="status"` region carries it for a screen reader.
