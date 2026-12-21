# API keys

Conn Live needs up to three provider keys: OpenAI (the voice, captions, quick search), Gemini (agent voices, the Gemini
Live host voice, images) and ElevenLabs (agent voices on `eleven_*` models). This page says how they get in, where they
live, and what a coding agent setting Conn Live up will and will not do with them.

Keys are stored in the macOS keychain; Conn Live runs on macOS only at launch.

| Key | Needed for | Get one |
|---|---|---|
| OpenAI | Required: the host voice, captions, quick search | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) |
| Gemini | Agent voices (default), the Gemini host voice, images | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) |
| ElevenLabs | Fast agent voices (the key needs the `text_to_speech` permission) | [elevenlabs.io/app/settings/api-keys](https://elevenlabs.io/app/settings/api-keys) |

Use a key made for Conn Live, with a spending limit set at the provider, so you can revoke it without touching
anything else.

**The rule: a key never passes through a coding agent's chat or context.** Whatever an agent runs or reads, including
a Claude Code `!` command, goes into the model's context and the transcript. So the tool takes the key from you
directly, stores it, and tells the agent only where it lives, its last 4 characters and whether it works.

## Adding or changing keys

```sh
conn-live keys
```

This opens a one-time form in your browser:

- It is served on `127.0.0.1` at a random port, with a random one-time token in the URL. Only this machine can reach
  it; a request with any other `Host` (DNS rebinding) or another page's `Origin` is refused. The page's referrer
  policy is `strict-origin` (only the origin, never the path with the token), so the browser's own form post carries
  its `Origin` and passes that check.
- One save at a time: a second post with the same link while one is being checked is refused, and once every key is
  saved the link is spent. A refused key leaves the link usable for another try.
- The fields are password fields. The page never shows a key back; its answers and the command's output carry only
  "saved / not saved", "valid / invalid / no permission" and the last 4 characters.
- Each key is checked with one read-only call to its provider before it is stored. A key the provider refuses is not
  stored, and the form stays open to fix it. A key that is recognisably another provider's (an OpenAI `sk-...` in the
  Gemini field, a Gemini `AIza...` or an ElevenLabs `sk_...` / 32-hex key elsewhere) is refused on the spot and never
  sent anywhere.
- The form closes once the keys are saved, or after 10 minutes (`--timeout <minutes>`). When it expires, a check
  still running is cancelled and nothing more is written; a keychain write already under way finishes and is reported
  as it ended. `--no-open` prints the link without opening the browser.

Fill in only the keys you want to add or replace; empty fields keep the current key.

**No browser?** In your own Terminal window (not an agent's chat):

```sh
conn-live keys set openai        # or gemini, elevenlabs
```

It reads the key from the terminal with echo off. It never takes a key from the command line: `conn-live keys set
openai sk-...` is refused, because the key would already be in your shell history and the process list (rotate it).
In an agent's shell there is no terminal, so it says to open one.

Other commands:

| Command | What it does |
|---|---|
| `conn-live keys status` | Where each key comes from and its last 4 characters. `--check` (or `conn-live keys check`) adds the live check. |
| `conn-live keys remove <provider>` | Deletes the `conn-live` keychain item and looks again to confirm it is gone. No item is not an error; a locked keychain, a denied prompt or a timeout is (exit 1). Env variables and legacy items are never touched; it says if one is still found. |
| `conn-live keys migrate` | Copies keys found in legacy keychain items into the `conn-live` items, inside the process. The legacy items stay. |
| `conn-live doctor [--check]` | Everything else, plus each key's source and last 4, a warning for exported keys, and the agent guardrails below. |

## Where keys live

The macOS login keychain, one generic password per provider:

| Field | Value |
|---|---|
| service | `conn-live` |
| account | `openai`, `gemini` or `elevenlabs` |
| label | `Conn Live: OpenAI API key` (and so on) |

Writes update the item in place (`-U`) and never use `-A` (allow any application). The key is not passed on a command
line: Conn Live runs `/usr/bin/security -i` and writes the `add-generic-password` command to its stdin, so `ps` shows
only `security -i`. Because `security -i` exits 0 even when a command fails, the write is confirmed by reading the
item back and comparing in memory. The login keychain does not sync to iCloud.

**Lookup order** for each provider, first hit wins:

1. Environment variables: `OPENAI_API_KEY`; `GEMINI_API_KEY`, then `GOOGLE_API_KEY`; `ELEVENLABS_API_KEY`, then
   `XI_API_KEY`.
2. The `conn-live` keychain item.
3. Legacy keychain items, from earlier versions: `openai-api-key`, `OPENAI_API_KEY`; `gemini-api-key`,
   `GEMINI_API_KEY`, `GOOGLE_API_KEY`; `elevenlabs-api-key`, `ELEVENLABS_API_KEY`, `XI_API_KEY`. They keep working.

A running room finds a key saved after it started within a minute (a missing key is looked up again after 60 s).

**Prefer the keychain to exported variables.** A key exported in your shell profile reaches every process started from
that shell, including the shells your coding agents run: Claude Code's Bash tool inherits your environment, and Codex
passes `*KEY*`, `*SECRET*` and `*TOKEN*` variables to its shells unless `shell_environment_policy` strips them.
`doctor` and `keys status` warn about every exported variable, each alias on its own (`GEMINI_API_KEY` and
`GOOGLE_API_KEY`, `ELEVENLABS_API_KEY` and `XI_API_KEY`): one shadowed by another is exposed all the same and is used
once the other goes. A variable that holds another provider's key is flagged and never sent to the wrong provider. Conn Live itself never passes provider keys to the background
jobs it starts.

**What the keychain does not do.** An item written by `security` trusts `/usr/bin/security`, so any process running as
you can read it with `security find-generic-password -w`, an agent included. The keychain keeps keys out of files,
shell profiles and the environment; the guardrails below are what keep an agent from reading one.

## Checks

One read-only `GET` per provider, the key in a header, never in a URL:

| Provider | Call | Header |
|---|---|---|
| OpenAI | `https://api.openai.com/v1/models` | `Authorization: Bearer` |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/models` | `x-goog-api-key` (never `?key=`: query strings end up in logs) |
| ElevenLabs | `https://api.elevenlabs.io/v1/models` | `xi-api-key` |

The answer becomes one word: **valid** (2xx), **invalid** (401, or Gemini's `API_KEY_INVALID`), **no permission**
(403, or ElevenLabs' `missing_permissions`: the key is real but scoped; an ElevenLabs key only needs
`text_to_speech`) or **unchecked** (rate limited, a server error, no network). Nothing else from the response is kept.

## Logs

Everything the room writes down passes through `server/keys-redact.mjs`: the event log (`events.jsonl`), `feed.log`,
the app's event stream, reconnect snapshots and replays, the chat (`chat.md`, the chat list) and the usage telemetry
built from them. Key shapes (`sk-...`, `sk_...`, `AIza...`, `xi-...`) and the value after `Authorization`,
`x-goog-api-key`, `xi-api-key`, `password`, `secret` or a `*_API_KEY` / `*_SECRET` / `*_TOKEN` name (as `NAME=value`,
`NAME: value` or `NAME="value"`, from 16 characters, ordinary words excepted) become `[redacted]`. Each string inside
an event is redacted on its own, and a field named like a credential is replaced whole. Request headers are never
logged.

**A key pasted into the room's chat** is taken out before the message is kept, shown, routed to an agent or read by
the voice: everyone sees `[redacted]`, and the chat tells you to rotate the key (below).

## What a coding agent will never do

The skill and every key command tell the agent the same thing. It will never:

- ask you to paste a key into the chat;
- run a command that prints a key: `security find-generic-password -w`, `security dump-keychain -d`, `printenv`,
  `env`, `echo $OPENAI_API_KEY`, `cat` of a secrets file;
- put a key on a command line (`keys set openai sk-...`, `export KEY=...`, `security ... -w sk-...`);
- write a key into the repo, a `.env`, CLAUDE.md, AGENTS.md or its memory.

It tells you to run `conn-live keys` (or open the form link it printed), waits, and reads the status.

## Agent guardrails (yours to apply)

`conn-live doctor` checks for these and prints the snippet when they are missing. It never edits these files.

**Claude Code**, `~/.claude/settings.json`, merged into `permissions.deny`:

```json
{ "permissions": { "deny": ["Bash(security find-generic-password*)", "Bash(security dump-keychain*)", "Bash(printenv*)"] } }
```

**Codex**, `~/.codex/config.toml`:

```toml
[shell_environment_policy]
ignore_default_excludes = false   # strip *KEY*, *SECRET*, *TOKEN* variables from agent shells
```

(`inherit = "core"` plus include filters does the same; Codex `.rules` with `decision = "forbidden"` can mirror the
deny list.)

These rules match the command text an agent types, so they are best effort: a deny does not match the same program by
another path or inside `sh -c`, and a script can still read files. For OS-level enforcement use the harness sandbox.
They do not affect Conn Live, whose own process reads the keychain.

## If a key was ever pasted into a chat

Rotate it. Moving it into the keychain afterwards does not undo the exposure: it is in the conversation transcript,
possibly in the agent's memory or logs, and in whatever the provider of that chat keeps.

1. Revoke the key at the provider ([OpenAI](https://platform.openai.com/api-keys),
   [Google AI Studio](https://aistudio.google.com/apikey),
   [ElevenLabs](https://elevenlabs.io/app/settings/api-keys)) and create a new one.
2. Run `conn-live keys` and enter the new key in the form.
3. Remove the old key from anywhere else it went: a shell profile export, a `.env`, notes.
4. `conn-live doctor --check` should show the new last 4 and `valid`.

The same goes for a key typed on a command line (shell history) or shown in a screen recording.
