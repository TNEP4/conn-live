# Security

## Supported versions

Conn Live is young and released from one line. Security fixes go into the latest release on npm (`conn-live`); there
are no backports. Run `npm i -g conn-live` to update, and `conn-live doctor` after.

| Version | Supported |
|---|---|
| Latest release | Yes |
| Anything older | No: update |

## Reporting a vulnerability

Please report it privately, not in a public issue: open
[a private security advisory](https://github.com/TNEP4/conn-live/security/advisories/new) ("Report a vulnerability"
on the repository's Security tab). Include:

- what an attacker can do, and from where (another local process, a web page, the network, a remote agent);
- the steps to reproduce, and the version (`npm ls -g conn-live`, or `package.json`);
- `conn-live doctor` output if relevant (it never contains a key).

Never include a real API key, a session token or room content in a report. We aim to acknowledge a report within a
week and to agree a disclosure date with you once a fix is ready.

## How Conn Live handles your keys

- Keys are entered only by you: in a one-time, write-only form on `127.0.0.1` (`conn-live keys`) or at a hidden
  prompt in your own terminal (`conn-live keys set <provider>`). Never on a command line, never through an agent's
  chat.
- They are stored in the macOS login keychain (service `conn-live`), or read from environment variables if you export
  them. Conn Live never writes a key to a file.
- Each key is checked with one read-only call to its provider; only valid / invalid / no permission and the last 4
  characters are printed.
- The browser receives only short-lived session tokens. Background jobs never inherit provider keys. Key-shaped strings
  are redacted from the room's logs.
- Any process running as you can read a keychain item written this way, an agent included. `conn-live doctor` prints
  deny rules for Claude Code and a `shell_environment_policy` for Codex that stop agents from running the commands that
  would print one. Full details: [docs/keys.md](docs/keys.md).

## The local security model

Conn Live is a local tool: one server per session folder, bound to `127.0.0.1`, driven by a browser tab on the same machine and by agents you run yourself.


- **Network boundary.** The server listens on 127.0.0.1 only. It rejects any request whose `Host` is not `localhost:<port>` or `127.0.0.1:<port>` (DNS rebinding) and any request carrying an `Origin` other than its own (other local web pages).
- **Session token.** Every mutating request needs the per-run token (a request header). It is random, written to the runtime files in `~/.conn-live/` (`current.json`, `port-<port>.json`, mode 0600) and injected into the served page. The CLI and the MCP server read it from that file.
- **Capabilities come from the channel.** The browser acts for the human or a voice agent; the CLI and MCP act for agents. The `by` field is trusted only for display and only within its channel. Voice tools (`/api/tool`) act only for voice participants, never the human or an agent.
- **One controlling tab.** The tab that mints the realtime session gets a lease (a second header); while that tab is connected, other tabs are observers: their realtime events, voice tools and room changes are refused until a human takes control (`room.take_control`).
- **Untrusted files.** Everything served from a session (artifacts, attachments, audio) carries `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; ...`, so HTML or SVG written by an agent or dropped by you runs in an opaque origin and cannot call the room API. The app renders HTML artifacts in a sandboxed iframe without `allow-same-origin`.
- **File containment.** Session data and research memory are read and written through one store that refuses `..`, absolute keys and symlinks at every level below the root, opens without following links and rechecks the opened file, and caps JSON records at 4 MB. File tools are checked against the real (symlink-resolved) path of the session folder or a configured search/memory root. Uploads are capped at 25 MB, `read_file` returns at most 64 KB.
- **Background jobs are read-only.** Claude Code jobs get only read-only built-ins through `--tools`, `Write`/`Edit`/`Bash` are denied, and they ignore your own setup: no user or project settings (`--setting-sources ''`), hooks disabled, no slash commands, no session persistence. MCP servers load only from `brain.mcp_servers` (`--strict-mcp-config` with a private 0600 temp `--mcp-config`, deleted when the job ends); MCP tools are allowed by full name, and a whole server only when `brain.read_only_servers` lists it, which is your assertion that every tool on it is read-only. Codex jobs run `--sandbox workspace-write --ignore-user-config --ignore-rules --ephemeral` with `approval_policy="never"`, in a private scratch folder per job (deleted when it ends) that is the only place they may write; `$TMPDIR` and `/tmp` stay read-only. A Marver canvas among the search roots also gets its gitignored `design/.local` writable and the network on, so `marver shot` can reach `marver dev` on localhost. Codex reads through its shell, and its sandbox does not confine reads to the room's folders: the prompt does. Jobs never inherit `CLAUDECODE*`, `OPENAI_API_KEY` or other provider keys. At most 3 run and 10 queue; timeouts escalate SIGTERM to SIGKILL; every child is killed on shutdown. Named agents on other engines are allowed in a room only once you add one (adding the agent adds its runtime to `runtimes_allowed`):
  - **Antigravity (Gemini, `agy`)** has no read-only flag, so a bridge (`server/engines/agy-acp.mjs`) drives it over the Agent Client Protocol and answers every permission request itself: only read, search and fetch calls on paths inside the session folder and the configured roots are allowed; writes, edits, deletes, commands, MCP and browser tools are refused. It runs on a private engine folder per room (`<session>/.engines/antigravity`, `--gemini-dir`), so your own `~/.gemini` hooks, MCP servers and plugins never load, from an empty temp folder with no workspace folder added (a workspace `.agents/hooks.json` would run commands). An edit or command that ever completes kills the job. Settings deny rules are also written, but ACP mode does not apply them before asking, so the bridge is the gate. Prompts and whatever the job reads go to Google under your Antigravity sign-in.
  - **Hermes Agent** runs with `--safe-mode --ignore-rules` (no user config, rules, plugins or MCP), which is not a sandbox: read-only comes from `-t web` (web search and extract only; no file or terminal tools), and any other tool call kills the job. It cannot read local files: the room memory, agenda and recent record go into its prompt. Data goes to whatever provider your Hermes uses. A Grok or xAI model is refused.
  - `npm run test:engines` proves both on the real CLIs: a job told to write a file, run a command and read outside its folders leaves nothing behind.
- **Keys stay server-side.** The browser only ever receives a short-lived realtime client secret.
- **Keys never pass through an agent.** `conn-live keys` takes them in a one-time, write-only form on `127.0.0.1` (random port, one-time token, `Host` and `Origin` checked, password fields, never echoed) or at a hidden prompt in your own terminal (`conn-live keys set <provider>`, never from argv). They go to the macOS login keychain (service `conn-live`, account = provider) through `security -i` on stdin, so no key is ever on a command line. Checks are one read-only call per provider that prints only valid / invalid / no permission and the last 4 characters. Every key command's output says the agent must not ask for keys in chat or run commands that print them. Key-shaped strings are redacted from the event log, `feed.log` and the event stream. Details: [docs/keys.md](docs/keys.md).
- **Remote agents (v1.3) have their own door.** An agent on another machine joins with a per-agent token the human mints in Settings > Agents: shown once, stored only as a SHA-256 in `agents.json` (mode 0600), never logged or pushed, revocable and pausable at once. Its token opens `/api/agents/*` and nothing else: it is not the session token, so every room endpoint answers 401, and a request with an `Origin` is refused (no browser can use it). Its verbs are hello, wait, claim, renew, steps, result, fail and release: it cannot speak, steer, approve, change the view, create tasks, ask other agents or act as the human or the director, and no other channel can act as it (`by` naming a remote agent is refused). Work items carry the prompt and, with the `context` grant, the room memory, agenda, record tail and the doc in question; never the session token, the OpenAI key or the director binding. Docs it delivers (`docs` grant) are plain `.md/.txt/.mmd/.csv` names written through the store, never over a doc the human wrote last. Claims live in memory only, every transition re-checks the claim in the task's serial section, and a lost lease re-queues the task (three losses fail it), so nothing is delivered twice. Bodies are capped at 256 KB, results, docs and steps have their own caps, and calls are rate-limited per agent and per address.
- **Agents reach the room only where you opt in.** The main listener stays on 127.0.0.1. `remote.listen` (`"tailscale"` or a local IP, refused if it is a wildcard) or `conn-live start --agents-listen` adds a second listener that serves `/api/agents/*` only: no UI, no page carrying the session token.
- **Work rooms never connect to Grok.** A room's `scope` is `"work"` (default) or `"personal"`, read from config.json and not changeable at runtime. A work room refuses any runtime, model, vendor or name matching Grok or xAI at mint, hello and claim, in config, in `runtimes_allowed` and in `brain`; remote runtimes must be listed in `remote.runtimes_allowed`. The `grok` job adapter loads only in personal rooms.

## What it does not protect against

Other processes running as your user can read the runtime file and drive the room, exactly as they could read your files. The same goes for keys: a keychain item written by `security` trusts `/usr/bin/security`, so any process running as you, a coding agent included, can read it with `security find-generic-password -w`, and a key exported in your shell reaches every agent shell started from it. `conn-live doctor` warns about exported keys and prints Claude Code deny rules and a Codex `shell_environment_policy` for you to apply ([docs/keys.md](docs/keys.md), "Agent guardrails"); they are best effort, matching the command text an agent types. If a key was ever pasted into a chat, rotate it. (The room's own chat takes a key-looking string out of a message before it is kept, shown or sent to an agent, and tells you to rotate it; a coding agent's chat does no such thing.) The director (the coding agent you start the room from) is trusted: it can write artifacts directly.

A remote agent is trusted with what you grant it: the prompt, and with `context` the room's memory, agenda and recent record. What it does with them on its own machine, and which model it sends them to, is outside the room's control beyond the scope guard (which checks what the agent reports). The agent listener speaks plain HTTP: keep it on the tailnet (WireGuard-encrypted) or behind `tailscale serve` for HTTPS, never on a public interface.

## What leaves your machine

The room folder stays on your machine. These are the only calls out, and each provider's own data policy applies to
what it receives:

| Provider | Used for | What is sent | When |
|---|---|---|---|
| OpenAI Realtime | the host voice (default) | your microphone audio, the transcript so far, the room's instructions (playbook, brief, agenda), tool results | while the room is open; from the browser with a short-lived secret minted locally |
| Google Gemini Live | the host voice, when its model is `gemini-live-1` | your microphone audio (native turns: whenever the mic is open and no agent holds the floor; hybrid turns: while you speak to it), the transcript, the room's instructions and tools, the director's notes, tool results, pictures and text you put into the conversation | while the room is open; from the browser with a short-lived token minted locally |
| OpenAI Realtime transcription | live captions; with a Gemini host in hybrid turns, also finding the end of your turns | your microphone audio and the `vocab` list | while the call is live, the mic is open and captions are on (with a Gemini host: whenever the call is live) |
| Google Gemini TTS | agents' voices (default) | each spoken line, its delivery directions, the voice name | each line an agent speaks aloud |
| ElevenLabs | agents' voices on an `eleven_*` model, or as the fallback without a Gemini key | each spoken line with its audio tags, the voice ID, the model | each line such an agent speaks aloud |
| OpenAI Speech | agents' voices on an OpenAI speech model, the last fallback (shut down by OpenAI on 6 Jan 2027) | the text, its instructions | each line such an agent speaks aloud |
| OpenAI Responses | quick web search; reading the text in an image you share | the question; the image | when someone asks a quick question; when you share an image and `attachments.read` is on |
| OpenAI Images, Google Gemini (images) | `image.generate` | the prompt | when an image is generated |
| Exa | quick search, when `research.provider` is `exa` | the question | only with an Exa key and that setting |
| Openverse | `image.find` | the search words | when an openly licensed image is requested |
| Quiver | `illustrate` | the prompt | only when `illustrate.enabled` is on and a key is set |
| Claude Code (Anthropic), Codex (OpenAI), Antigravity (Google), Hermes (its provider) | the director, background jobs, named agents | the job prompt (question, room context, role) and files read under the allowed folders | when a job runs on that engine |
| A remote agent | tasks addressed to it | the task's prompt; with the `context` grant, the room memory, agenda, recent record and the doc in question | when it claims a task; it sends them to whatever model it runs |
