# Rooms

A room is one folder on your machine. You write three files before it starts (`config.json`, `brief.md`,
`agenda.md`); the server writes everything else while it runs. This page covers creating rooms, what goes in each
file, adding agents, and what a room leaves behind.

## Create a room

```sh
conn-live new <dir> --purpose "<what this room is for>" [--title "<title>"] [--playbook <name>]
```

| Flag | What it does |
|---|---|
| `--purpose` | The first line of `brief.md`. The cast and the agenda are chosen from it, so write it first. Without it, `new` reminds you to fill in the Purpose line |
| `--title` | Shown in the UI and the host's instructions. Default: the folder name |
| `--playbook` | The host's method: `interview`, `brainstorm`, `think`, `justify`, `learn`, or a path to your own `.md`. Default: `interview` |

`new` never overwrites: files that exist are kept. Then:

```sh
conn-live start <dir> [--port 4477] [--open]
```

| Command | What it does |
|---|---|
| `conn-live start <dir> --open` | Runs the server in the foreground and opens the room in the browser |
| `conn-live open` | Opens the running room in the browser |
| `conn-live status` | Lifecycle, agenda, jobs, last events (JSON) |
| `conn-live reopen <dir>` | Reopens an ended room, keeping its history |
| `conn-live use [<dir\|port>]` | Shows or sets which room commands from this folder reach |

With several rooms running, commands go to `--port`, else `--dir`, else the room folder you are in, else the room
this folder was bound to by `start`, else the only room running. A named room that is not running is an error; it
never falls back to another one.

## The session folder

```
<room>/
  config.json  brief.md  agenda.md           you write these before the room starts
  transcript.md  chat.md  notes.md           the conversation and what was recorded
  view.json                                  what is on screen
  artifacts/   *.md *.html *.excalidraw *.png ...   documents, pages, boards: shown as tabs, live
  research/    r1.json ... index.md          the room's research memory
  attachments/ audio/ jobs/                  dropped files, voice clips, job streams
  events.jsonl feed.log state.json           the event log, a readable feed, lifecycle and counters
```

Every file is plain text or JSON. The UI is a view of this folder: if the server stops, nothing is lost, and
`conn-live reopen` picks it up again.

## brief.md

The brief is what the host knows going in. It is sent to the voice on every connect, so keep it under about 3,000
words and put long material in a folder the agents can search instead (`search_roots`, below).

```markdown
# Pricing review

Purpose: decide the annual-plan discount, and leave with a one-page memo for the team.

Cast (chosen for this purpose and the agenda: each agent, its part, and why it is here):
- Claude (director): keeps the memo current, checks numbers against the research folder
- Red (Codex, skeptic): argues against each option before we pick
- Scout (Gemini): finds what three competitors charge

Context: we sell to teams of 5 to 50. Monthly is $12 a seat. Churn is highest in month 2.
Keep out: anything about the Q3 hiring plan.
```

- **Purpose** comes first: what the room is for and what it should leave behind.
- **Cast**: pick each agent for a part in this room (who generates, who checks, who presents, who is the outside eye).
  Do not copy another room's roster.
- Then dense facts: names, dates, numbers, what to keep out, and the carry-forward from an earlier session.

## agenda.md

Optional. One numbered line per topic, written before the room starts:

```markdown
1. Where churn comes from
2. Three discount options
3. Pick one and write the memo
```

Once the room runs, the server owns the agenda: the host and the agenda keeper reword, add, start and park items as
the room agrees, and the top bar shows them. Change it from then on by voice, in the UI, or with
`conn-live do agenda.add_item '{"text":"Annual plan discount"}'`, never by editing the file.

## config.json

Every key is optional. Precedence: built-in defaults, then the playbook's front matter, then `config.json`, then
command-line flags. The essentials:

```json
{
  "schema": 1,
  "title": "Pricing review",
  "playbook": "think",
  "participants": [
    { "id": "human", "kind": "human", "name": "You" },
    { "id": "voice", "kind": "voice", "name": "Conn", "role": "host", "model": "gpt-realtime-2.1", "voice": "marin", "eagerness": "low" },
    { "id": "director", "kind": "agent", "name": "Claude", "mode": "director", "runtime": "claude-code", "speak_aloud": true },
    { "id": "red", "kind": "agent", "name": "Red", "mode": "job", "runtime": "codex", "role": "skeptic", "voice_hint": "dry, precise" }
  ],
  "transcription": { "vocab": ["Globex", "ARR"] },
  "search_roots": ["~/work/pricing"],
  "meeting": { "budget_min": 30 },
  "floor": "working",
  "recording": false
}
```

| Key | Default | What it does |
|---|---|---|
| `title` | folder name | Shown in the UI and the host's instructions |
| `playbook` | `interview` | A name in `playbooks/` or a path to a `.md` |
| `participants` | You, Conn, Claude | The roster (next section) |
| `transcription.vocab` | `[]` | Names and terms the transcriber should recognise: people, products, places |
| `transcription.live_captions` | `true` | Live captions while you talk (an extra OpenAI transcription session, about $0.017 a minute). Off: your words show once you stop |
| `tts_pronounce` | `[]` | Respellings for agent voices only, such as `["Nguyen=Win"]` |
| `search_roots` | `[]` | Folders agents may search and read, read-only. Include earlier rooms' `research/` folders so work compounds |
| `memory_roots` | `[]` | Earlier room folders: searchable, and their research answers repeat questions |
| `meeting.budget_min` | none | The time budget in minutes. The host says one line at half time, ten minutes left and the end |
| `meeting.agenda_follow` | `true` | The agenda keeper keeps the agenda in step with the conversation |
| `floor` | from the brief | `working` (an open session), `presentation` (one presenter, the others wait unless asked) or `panel` (a presentation with short agent points at its seams). Unset: a brief that says an agent presents starts on `presentation`, anything else on `working` |
| `recording` | `false` | On: nothing interrupts the presenter, the host stays silent. Both dials can be switched during the room, from the top bar or by saying "I'm recording" |
| `brain.runtime` | `claude-code` | Engine for the director's background jobs and deep research (`claude-code` or `codex`) |
| `brain.model` | `opus` | Model for those jobs |
| `brain.allowed_tools` | `Read Grep Glob WebSearch WebFetch` | Read-only tools jobs may use; write tools are refused |
| `brain.mcp_servers` | `[]` | MCP servers for Claude Code jobs, by name from your Claude Code config or as a full object |
| `runtimes_allowed` | `["claude-code", "codex"]` | Engines this room may start; adding a named agent adds its engine |
| `research.provider` | `openai` | Quick search: `openai` or `exa` (needs an Exa key) |
| `images.provider` | `auto` | Image generation: Gemini when its key exists, else OpenAI |
| `layout` | `talk` | The starting layout: `talk`, `work`, `focus` or `review` |
| `port` | `4477` | Server port |
| `scope` | `work` | `work` or `personal`. A work room never connects to Grok or xAI |
| `remote` | listener off | Remote agents (below) |

The full schema and every other key are in [contract.md](contract.md). Settings changed in the UI (Settings) are
validated, written to `config.json`, and say whether they apply now or next session.

### Participants

Exactly one `human` and one host `voice`; any number of agents.

| Field | What it does |
|---|---|
| `id` | Stable id carried by events, chat and tasks |
| `name`, `aliases` | Display name, and other names the transcriber may hear for it |
| `kind` | `human`, `voice` or `agent` |
| `mode` | For agents: `director` (one at most) or `job` (runs once per request) |
| `runtime` | `claude-code`, `codex`, `antigravity`, `hermes` |
| `model` | The engine's model; for the host, `gpt-realtime-2.1` (default) or `gemini-live-1` |
| `role` | A stance from `roles/`: `skeptic`, `researcher`, `synthesizer`, `expert`, `coach`, or a path |
| `voice`, `voice_hint`, `tts_model` | The agent's voice: a voice id, or a hint the room casts from ("calm older British narrator"); `conn-live voices` lists them |
| `speak_aloud` | `false`: the agent only writes |
| `attached` | `true`: a live session is this agent (below) |

The host model decides which keys you need: `gpt-realtime-2.1` uses OpenAI; `gemini-live-1` uses Gemini, with
OpenAI still finding the end of your turns and showing captions. Sample configs:
[samples/gemini-host.config.json](samples/gemini-host.config.json),
[samples/gemini-voices.config.json](samples/gemini-voices.config.json),
[samples/elevenlabs-voices.config.json](samples/elevenlabs-voices.config.json).

## The director

The director is the coding agent you start the room from, normally Claude Code with the `conn-live` skill. It reads
the brief, prepares the opening, watches the room through `conn-live watch --quiet`, steers the host privately, runs
background research, and keeps the notes and the deliverable current. It can speak in its own voice.

From Claude Code, ask for a room ("start a live room to think through the pricing decision") and the skill runs the
steps on this page. By hand, from any terminal:

```sh
conn-live watch --quiet                         # what to act on, one line per event
conn-live whisper "Ask about the budget next"   # silent guidance for the host
conn-live say "Quick correction: the launch was in March."
conn-live ask "Find last quarter's churn numbers in the notes"
conn-live chat "Decision: annual plans get 15% off"
conn-live transcript --last 40                  # catch up on the record
```

`conn-live help` lists every command; `conn-live actions` lists every action.

## Adding agents

### A named agent on Claude Code or Codex

Add it to `participants` before the room starts, or while it runs:

```sh
conn-live agents add red --name Red --runtime codex --voice-hint "dry, precise"
conn-live agents add scout --name Scout --runtime claude-code --voice-hint "warm, curious"
conn-live agents list                            # agents, and each engine: installed, signed in, allowed here
```

A named agent runs as a read-only background job each time it is asked: by voice ("Red, what is wrong with option
two?"), in the chat (`@Red ...`), or by the host handing it the floor. It answers in the chat, out loud, or with a
document on the stage. `conn-live agents remove <id>` takes it out; `conn-live agents forget <id>` starts its
conversation over.

### A Gemini or Hermes agent

```sh
conn-live agents add gemini                      # Gemini on Antigravity (agy), signed in
conn-live agents add hermes                      # Hermes Agent
```

Adding one adds its engine to `runtimes_allowed`. Antigravity jobs run through a bridge that allows only reads inside
the room's folders; see [SECURITY.md](../SECURITY.md).

### An attached live session

An agent can be a live coding session you already have open (a Claude Code session working on a repo, for example)
instead of a job. Give it `"attached": true` in `participants`, then in that session:

```sh
conn-live agent skill --install claude-code      # once: the agent guide (also codex, antigravity, hermes)
conn-live watch --as <id> --port 4477            # keep this running: the room's tasks for this agent
```

The session acts in the room with `conn-live do <action> '<json>' --as <id>`. Its tasks wait for it; `conn-live
status` lists it as `here` or `not yet`.

### A remote agent

An agent on another machine joins with a token. In the room, open Settings > Agents, add the agent (name, engine,
colour, grants) and copy the token: it is shown once. On the other machine:

```sh
umask 077; cat > ~/.config/conn-live/agent.token   # paste the token, then Ctrl-D
conn-live agent join http://<room-host>:4478 --token-file ~/.config/conn-live/agent.token --runtime claude-code
```

Start the room with `--agents-listen tailscale` (or a local IP) so the other machine can reach it; the agent listener
serves agent calls only and should stay on your tailnet. The agent connects outbound, waits for tasks addressed to it
(`@Scout ...`), runs them with a local read-only engine and posts the answer back. Settings > Agents shows who is
connected, with Pause and Revoke. Protocol: [design/remote-agents.md](design/remote-agents.md).

### Through MCP

Every agent action is also an MCP server over stdio, for a coding agent that prefers tools to the CLI:

```sh
claude mcp add conn-live -- conn-live mcp
```

For Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.conn-live]
command = "conn-live"
args = ["mcp"]
```

`conn-live mcp --as <id>` acts as a roster agent.

## Ending a room

Say "let's end here", press End in the UI, or run `conn-live do room.end '{"summary":"..."}'`. The room waits for you
to finish your sentence, then:

- writes `artifacts/outcomes.md`: decisions, next steps with owners, artifacts made, open questions, time against plan
- writes `artifacts/usage-report.md`: what the call cost, by provider, agent and agenda item
- cancels queued jobs and stops speech; late results are logged, never spoken

What stays in the folder: the transcript, the chat, the notes, every artifact and research record, and the event
log. `conn-live transcript <dir> --md` rebuilds a readable record from the event log at any time. `conn-live history`
lists every call on this machine. Reopen a room with `conn-live reopen <dir>`.

Room folders can hold anything that was said: keep them out of public repositories.
