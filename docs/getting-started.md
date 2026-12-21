# Getting started

From nothing to your first room in about ten minutes. Conn Live runs on macOS only at launch.

Before you start, have:

- Node.js 22.18 or later (`node -v`)
- Claude Code or Codex installed and signed in
- An OpenAI API key, and a Gemini or ElevenLabs key if you want your agents to speak (links in the
  [README](../README.md#requirements))

There are two paths. Both end in the same place.

## Path A: let your coding agent do it

1. Open Claude Code or Codex in any folder.
2. Paste this prompt:

   > Run npm i -g conn-live, then conn-live install, and follow its instructions to set up and open a room.

3. The agent runs the install. `conn-live install` prints where each key is found (or `missing`) and what to do next.
4. **When the agent says a key form opened in your browser, fill it in there.** Do not paste a key into the chat. If
   the agent ever asks you to, say no: it should not, and a pasted key has to be rotated (see
   [keys.md](keys.md#if-a-key-was-ever-pasted-into-a-chat)).
5. The agent runs `conn-live doctor --check` and tells you what is ready. If it shows a guardrail snippet for Claude
   Code or Codex, the agent shows it to you; applying it is your call (it stops agents from running commands that print
   keys). See [keys.md](keys.md#agent-guardrails-yours-to-apply).
6. The agent creates a room, starts it, and opens it in your browser. Continue at [Join the room](#join-the-room).

## Path B: by hand

### 1. Install

```sh
npm i -g conn-live
conn-live install
```

`install` links the director skill into `~/.claude/skills/conn-live`, so Claude Code knows how to run a room. It then
lists your keys: where each one comes from and its last 4 characters. It never prints a key.

### 2. Add your keys

```sh
conn-live keys
```

A form opens in your browser at `http://127.0.0.1:<port>/...` with a one-time token in the link.

- Paste each key into its field. Fill in only the ones you have; empty fields are left alone.
- Each key is checked with one read-only call to its provider before it is stored. A key the provider refuses is not
  stored, and the form tells you which one.
- Keys go to your macOS login keychain. The form closes when you are done, or after 10 minutes.

No browser (an SSH session, for example)? In your own Terminal window, not inside an agent's chat:

```sh
conn-live keys set openai       # then gemini, elevenlabs
```

It asks for the key with echo off. It refuses a key given on the command line, because that would put it in your
shell history.

### 3. Check

```sh
conn-live doctor --check
```

Every row should read `ok`, or say why it is optional. Rows marked `MISSING` (in capitals) block a room:

| Row | What it needs |
|---|---|
| `node >= 22.18` | A newer Node.js |
| `OpenAI key` | `conn-live keys` |
| `UI build` | Reinstall the package (`npm i -g conn-live`) |
| `engine claude-code` / `engine codex` | Install and sign in to at least one, for the director and background jobs |
| `ffmpeg` | `brew install ffmpeg`, needed for Gemini agent voices |

`doctor` also warns when a key is exported in your shell (it then reaches every agent shell too) and prints
suggested guardrails for Claude Code and Codex. It never edits your settings.

### 4. Create a room

```sh
conn-live new ~/rooms/first --purpose "Plan my week: three priorities and what to drop" --playbook brainstorm
```

This writes three files into `~/rooms/first`:

- `config.json`: who is in the room and how it runs
- `brief.md`: the purpose, the cast, and what the host should know
- `agenda.md`: empty; add one `1. ...` line per topic if you want an agenda

Open `brief.md` and add a few lines of context: names, numbers, what you want to leave with. Keep it short; the host
reads it on every connect. More in [rooms.md](rooms.md).

Playbooks: `interview`, `brainstorm`, `think` (a decision), `justify` (build the case), `learn` (a topic).

### 5. Start it

```sh
conn-live start ~/rooms/first --open
```

The server runs in the foreground in this terminal and prints `ready`. `--open` opens the room in your browser at
`http://localhost:4477`. Stop it with Ctrl-C.

To direct it from Claude Code, open Claude Code in the same folder and say "you are the director of the room running
in ~/rooms/first". The skill takes over from there: it watches the room, steers the host and keeps the notes.

## Join the room

1. The room opens at `http://localhost:4477`. Use `localhost`: browsers only allow the microphone on `localhost` or
   HTTPS.
2. Press the orb in the middle. Allow the microphone when the browser asks.
3. Conn, the host, says hello, names who is in the room, and starts on the brief.
4. Talk. Interrupt whenever you like; the host stops when you speak.

The top bar shows the agenda and the time. The chat sits beside the call. Whatever the agents make (documents,
pages, a whiteboard, a deck) opens as tabs on the stage.

## The first five minutes

Try these, out loud:

- "What's on the agenda?" Then: "Add an item: what to drop this week."
- "Claude, find the three things I said matter most so far." The director answers in the chat or out loud.
- "Put that on the whiteboard as a diagram."
- "Show me two options side by side." The host puts choices on screen; pick one by voice or click.
- Drop a file or an image onto the room. The host reads it.
- "Let's end here." The room writes `artifacts/outcomes.md` (decisions, next steps, open questions, time against
  plan) and ends the call.

Type in the chat when speaking is not convenient. `@Claude ...` addresses an agent directly.

## When something fails

| What you see | What to do |
|---|---|
| The orb does nothing | Check the page is `http://localhost:4477` and the microphone is allowed for it (the address bar's site settings) |
| "No OpenAI key" in the room | Run `conn-live keys`; a running room finds a new key within a minute |
| The host answers but agents never speak | Add a Gemini or ElevenLabs key (`conn-live keys`); for Gemini voices install `ffmpeg` |
| An agent says it is offline or not signed in | Run `conn-live doctor`; sign in to that engine (`claude`, `codex login`) |
| The port is in use | Another room is running. `conn-live start <dir> --port 4480`, or stop the other one |
| The room shows "ended" | `conn-live reopen <dir>` reopens it with its history |
| Something else | `conn-live diagnose` lists known failure shapes found in the room's event log |

Before you file a bug, run `conn-live doctor` and include its output (it holds no key) and the steps that led there.
See [CONTRIBUTING.md](../CONTRIBUTING.md). Security issues go through a private report: [SECURITY.md](../SECURITY.md).

## Next

- [rooms.md](rooms.md): set up rooms for real work, cast agents, add Codex or Gemini agents
- [recommended-stack.md](recommended-stack.md): the host voice and agent voices to use, and what a call costs
- [keys.md](keys.md): how keys are handled, guardrails, rotation
