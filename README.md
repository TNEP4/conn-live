# Conn Live

[![npm](https://img.shields.io/npm/v/conn-live)](https://www.npmjs.com/package/conn-live)
[![CI](https://github.com/TNEP4/conn-live/actions/workflows/ci.yml/badge.svg)](https://github.com/TNEP4/conn-live/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

A local voice room where you talk with a voice host and your coding agents.

You speak. A realtime voice host (Conn) runs the conversation, keeps the agenda and changes what is on screen. Your
coding agents (Claude Code, Codex, Antigravity) join as named participants: they research, read your files, draw on a
whiteboard, write documents and decks, and can answer in their own voices. The coding agent you start the room from
is the director: it watches the room, steers the host privately and keeps the notes.

Everything for one room lives in one folder on your machine. The server binds to `127.0.0.1`; there are no accounts
and no backend.

**macOS only at launch.** Keys are stored in the macOS keychain and the setup is tested on macOS. Linux and Windows
are not supported yet.

## Set it up with your coding agent

Paste this into Claude Code or Codex:

> Run npm i -g conn-live, then conn-live install, and follow its instructions to set up and open a room.

The agent installs the package, links the skill, checks your machine with `conn-live doctor`, and opens a form in
your browser for your API keys. You type the keys into that form, not into the chat.

## Requirements

- macOS
- Node.js 22.18 or later
- A browser with microphone access
- [Claude Code](https://code.claude.com/docs) or [Codex](https://github.com/openai/codex) signed in,
  for the director and background agents. Optional: Antigravity (`agy`) for Gemini agents
- API keys:

| Key | Required | What it is for | Get one |
|---|---|---|---|
| OpenAI | Yes | The host voice, your captions, quick web search | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) |
| Gemini | One of these two, for agent voices | Agent voices (the default), the Gemini host voice, images | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) |
| ElevenLabs | One of these two, for agent voices | Fast agent voices | [elevenlabs.io/app/settings/api-keys](https://elevenlabs.io/app/settings/api-keys) |

Without a Gemini or ElevenLabs key your agents still work, but they only write. Gemini voices also need `ffmpeg`
(`brew install ffmpeg`). Optional: [ripgrep](https://github.com/BurntSushi/ripgrep) (`brew install ripgrep`) so the
host can search the folders you allow.

What to pick and what a call costs: [docs/recommended-stack.md](docs/recommended-stack.md).

## What setup does with your keys

- **Your key never passes through the agent's chat.** `conn-live keys` opens a one-time form on `127.0.0.1` in your
  browser; you type the keys there. Without a browser, you run `conn-live keys set openai` in your own Terminal
  window, which reads the key with echo off.
- Keys are stored in your macOS login keychain (service `conn-live`), never in a file, a shell profile or the repo.
- Each key is checked with one read-only call to its provider. Only "valid", "invalid" or "no permission" and the
  last 4 characters are ever printed.
- The browser never receives a key, only short-lived session tokens. Background jobs never inherit your keys.
- The agent will never ask you to paste a key, never run a command that prints one, and never write one anywhere.
  If a key ever lands in a chat, rotate it.

Details, guardrails for Claude Code and Codex, and rotation: [docs/keys.md](docs/keys.md).

## What leaves your machine

Your room folder stays local. Audio, text and prompts go only to the providers the room uses (OpenAI, Gemini,
ElevenLabs, and the coding agents you run), and only for the features you turn on. The full table, provider by
provider: [SECURITY.md](SECURITY.md#what-leaves-your-machine).

## Install by hand

```sh
npm i -g conn-live
conn-live install          # links the director skill into Claude Code; reports which keys are found
conn-live keys             # opens the one-time key form in your browser
conn-live doctor --check   # checks Node, keys (with a live read-only call), engines, the UI build
```

## Your first room

```sh
conn-live new ~/rooms/first --purpose "Try Conn Live: plan my week" --playbook brainstorm
conn-live start ~/rooms/first --open
```

The room opens at `http://localhost:4477`. Press the orb, allow the microphone, and talk. From Claude Code you can
also just ask: "start a live room to brainstorm pricing". Step by step: [docs/getting-started.md](docs/getting-started.md).

## Check your setup

```sh
conn-live doctor           # every row reads ok, or says why it is optional
conn-live doctor --check   # also verifies each key with one read-only call
conn-live keys status      # where each key comes from and its last 4 characters
```

`doctor` exits 1 when something required is missing, and prints the agent guardrails it suggests for your harness.
It never edits your settings.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `conn-live: command not found` | Your npm global bin is not on `PATH`: run `npm prefix -g` and add its `bin` folder |
| `doctor` says a key is missing | Run `conn-live keys` in your own terminal and fill in the form |
| A key shows `invalid` | Create a new key at the provider and enter it with `conn-live keys` |
| An ElevenLabs key shows `no permission` | The key is scoped: give it the `text_to_speech` permission |
| The orb does nothing / no microphone | Open the room at `http://localhost:4477` (not an IP address) and allow the microphone for that page |
| Agents write but never speak | Add a Gemini or ElevenLabs key; for Gemini voices install `ffmpeg` |
| `engine claude-code NOT signed in` | Run `claude` once and sign in (or `codex login` for Codex) |
| Port 4477 is taken | `conn-live start <dir> --port 4480` |

More in [docs/getting-started.md](docs/getting-started.md#when-something-fails).

## Uninstall

```sh
conn-live keys remove openai          # and gemini, elevenlabs: deletes the conn-live keychain items
npm rm -g conn-live
rm -f ~/.claude/skills/conn-live ~/.claude/skills/conn-live-agent   # the skill links
rm -rf ~/.conn-live                   # local state: the running-room file, call history, voice cast
```

Your room folders are yours: delete them when you no longer want the transcripts and artifacts.

## Docs

| Doc | What is in it |
|---|---|
| [Getting started](docs/getting-started.md) | The first run, step by step |
| [Rooms](docs/rooms.md) | Session folders, `config.json`, the brief, the agenda, adding agents, ending a room |
| [Keys](docs/keys.md) | How keys get in, where they live, what an agent will never do |
| [Recommended stack](docs/recommended-stack.md) | Which models and voices to use, and what a call costs |
| [Actions](docs/actions.md) | Every action the room exposes (REST, CLI, MCP, voice tools) |
| [Contract](docs/contract.md) | The wire contract between the server, the app, the CLI and the skills |
| [Extending](docs/extending.md) | Adding a runtime, an action, a provider or a bridge |
| [Remote agents](docs/design/remote-agents.md) | Agents on other machines joining a room with a token |
| [Security](SECURITY.md) | The local security model and how to report a vulnerability |
| [Contributing](CONTRIBUTING.md) | Building, testing and the ground rules |

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Copyright 2026 Nic Touron.
