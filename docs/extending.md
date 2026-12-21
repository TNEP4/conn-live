# Extending Conn Live

Four extension points, each a small, local change. Every one keeps the same rules: network calls live in `server/providers.mjs`, session data goes through `server/store.mjs`, and anything a participant can do is an action in `server/actions.mjs`.

## Add a runtime adapter

A runtime (an engine) is a CLI that runs one background job and streams JSON lines (Claude Code, Codex, Antigravity for Gemini, Hermes today). Adapters live in `server/runtimes.mjs`:

```js
const myRuntime = {
  id: 'my-runtime',
  bin: () => process.env.CONN_LIVE_MY_RUNTIME || 'my-runtime',
  // one read-only invocation; prompt is self-contained, cwd is brain.cwd or the session folder,
  // dirs = session + search_roots + memory_roots, tools = brain.allowed_tools
  args({ prompt, cwd, dirs, model, tools, mcpConfig, permissionMode, web }) {
    return ['run', '--json', '--read-only', '--cwd', cwd, ...(model ? ['--model', model] : []), '--', prompt];
  },
  // one parsed JSON line -> zero or more outputs
  parse(msg) {
    if (msg.type === 'tool') return [{ kind: 'step', tool: msg.name, label: `${msg.name}: ${msg.target}` }];
    if (msg.type === 'text') return [{ kind: 'text', text: msg.text }];
    if (msg.type === 'done') return [{ kind: 'result', text: msg.answer, ok: true }];
    if (msg.type === 'error') return [{ kind: 'error', text: msg.message }];
    return [];
  },
};
export const ADAPTERS = { 'claude-code': claudeCode, codex, hermes, 'my-runtime': myRuntime };
```

`ADAPTERS` is the one registry: config validation derives the known runtime ids from it, so there is nothing else to register. A room uses the adapter only when it is listed in `runtimes_allowed` (the default is `["claude-code", "codex"]`). Set `mcp: true` on the adapter if it takes an `--mcp-config` file: the job runner then resolves `brain.mcp_servers` at admission and passes a private temp file (`mcpConfig`) that is deleted when the job ends.

What the job runner (`server/jobs.mjs`) already gives you: a scrubbed environment (`jobEnv()` drops launch markers and provider keys), a detached process group, UTF-8-safe line parsing, at most 3 running and 10 queued jobs (image generation shares the same slots), a timeout (`brain.timeout_s`) that escalates SIGTERM to SIGKILL, and shutdown that stops admission, waits for jobs about to spawn and kills the rest. What you must guarantee: **the invocation is read-only and ignores the user's own customisation** (hooks, rules, settings files, plugins), the way `claude-code` passes `--setting-sources '' --settings '{"disableAllHooks":true}'` and `codex` passes `--ignore-user-config --ignore-rules`. If the CLI cannot enforce that (a sandbox flag, an explicit tool list), do not add it to the default `runtimes_allowed`, and say so in `SECURITY.md`.

`grok` is deliberately not registered, and no adapter may route room data to Grok or xAI (`GROK` in `server/runtimes.mjs`; the hermes adapter refuses such a model).

Add a fake for it under `test/fixtures/` (an env override like `CONN_LIVE_AGY` or `CONN_LIVE_HERMES` points the adapter at it) and a case in `test/unit.test.mjs` that checks the arguments. Add a case to `test/engines.test.mjs` (`npm run test:engines`) that proves on the real CLI that a job told to write cannot.

### Optional adapter fields (contract v1.3)

- `probe()` -> `{ installed, version, signed_in: true|false|null, model?, note?, blocked? }`. Used by `conn-live doctor`, `conn-live agents` and the Settings Agents section. Run the CLI with a timeout and no stdin (a signed-out CLI may wait for a login), and never return keys or account names.
- `memory: true`: the engine keeps a conversation per named agent per room. `args()` gets `resume` (the stored id or null) and `state` (`<session>/.engines/<adapter id>/`, a private folder for the engine's own data); `parse()` returns `{ kind: 'session', id }` for the id to store in `engines.json`. An error output with `stale: true` (the stored conversation is gone) makes the job runner retry once, fresh. One job per agent runs at a time.
- `reads: false`: the engine cannot read local files; the agent's prompt then carries the room memory, the agenda and the end of the record.
- `parse()` may also return `{ kind: 'delta', text }` (streamed text, concatenated), `{ kind: 'usage', usage: { input, output, thinking?, cached? } }` (tokens, summed per engine in the counters; no price is claimed), a step with `failed: true` (a refused tool call) and an error with `kill: true` (a read-only violation: the job is SIGKILLed and fails).

### An engine that can only be made read-only by its client

`antigravity` is the worked example: `agy` has no read-only flag, so the adapter spawns a small bridge (`server/engines/agy-acp.mjs`) that drives `agy acp` over the Agent Client Protocol and answers every permission request itself (reads inside the room's folders only), runs it on a private `--gemini-dir` from an empty temp folder (none of the user's hooks, MCP servers or plugins load, and no workspace folder whose `.agents/hooks.json` could run), and kills the job if an edit or command ever completes. A refused request ends the engine's turn without an answer, so the bridge tells it which calls were refused and asks for the answer without them.

Allowlisted MCP servers (contract v1.13): a named agent on `antigravity` may opt in with `"mcp": ["exa"]`. The adapter passes `--mcp exa` and the key in the job env (`CONN_LIVE_MCP_EXA_KEY`); the bridge adds the server to ACP `mcpServers` and allows a `call_mcp_tool` only when agy names an opted-in server as its `ServerName`. To add a server, add it to `AGENT_MCP` in `server/runtimes.mjs` and `MCP_ALLOW` in the bridge, and only if every one of its tools is read-only.

## Add a named agent

A named agent is a roster participant on any engine: `{ "id": "gemini", "kind": "agent", "name": "Gemini", "mode": "job", "runtime": "antigravity", "model": "gemini-4-neon-high", "avatar": "logo:gemini", "color": "oklch(0.62 0.17 258)", "aliases": ["Jemini"] }`. Add `"mcp": ["exa"]` to let it search with Exa (antigravity only, v1.13; `--mcp exa` on `agents add`). Add it with `conn-live agents add gemini` (presets in `server/agents.mjs`: `gemini`, `hermes`), `conn-live do agent.add '{"id":"scout","name":"Scout","runtime":"codex"}'`, or Settings > Agents. Adding it allows its runtime in the room; removing it revokes that again. A new mark goes in `app/src/assets/` and the `LOGOS` map in `app/src/components/primitives.tsx` (use the real logo; it is drawn as a mask in the agent's colour).

## Add an action

One entry in `ACTIONS` in `server/actions.mjs` makes it reachable over REST (`POST /api/do/<name>`), the CLI (`conn-live do <name>`), MCP (agent actions) and, if you give it a voice name, as a realtime tool:

```js
{ name: 'timer.start', description: 'Start a visible countdown.', who: ['human', 'voice', 'agent'], live: true,
  schema: obj({ seconds: int('Length', { minimum: 5, maximum: 600 }), label: str('What it is for') }, ['seconds']),
  voice: [{ name: 'start_timer', description: 'Put a countdown on screen when the human asks for time.' }],
  handler: async (ctx, args, call) => {
    await ctx.store.writeJson('timer.json', { ...args, by: call.by, started: Date.now() });
    ctx.bus.push('timer', { ...args, by: call.by });
    return { ok: true };
  } },
```

- `who` is the kind of participant allowed: `human`, `voice`, `agent`. The server derives the caller from the channel (the app speaks for the human or a voice, the CLI and MCP for agents), so a schema field can never escalate.
- `readonly: true` actions are not logged as events; `live: true` actions are refused once the room is ending.
- The schema helpers (`obj`, `str`, `TEXT`, `int`, `bool`, `oneOf`) cover the subset the validator understands: types, required, enums, string length, integer bounds, array length. Unknown fields are always rejected.
- A voice entry can rename arguments with `map` and narrow them with its own `schema`; `host: true` restricts the tool to the host voice.
- Throw `err(status, message)` from `server/store.mjs` for client errors.

Then add a sample call to `SAMPLES` in `test/server.test.mjs` (the suite fails until every action has one) and run `npm run docs` to regenerate `docs/actions.md`.

## Add a provider

A provider is any outbound network call. Add one function to `server/providers.mjs`:

- use the shared `call()` helper (timeouts, error mapping, the `_setFetch` test hook);
- read keys with `secret('MY_PROVIDER_API_KEY')` (environment first, then a macOS keychain item with that service name);
- return a deterministic result when `fake()` is true, so the offline suite and demos never touch the network;
- add the key to `STRIP` in `server/runtimes.mjs` so background jobs never inherit it;
- add a row to the privacy table in `README.md` (what is sent, to whom, when) and a `doctor` line if it is optional.

Unit-test the response parsing with `_setFetch` (see the Gemini test in `test/unit.test.mjs`), and add at most one tiny call to `test/live.test.mjs`.

## Remote agents (v1.3)

The simplest way to connect an agent that lives elsewhere is no code in the room at all: mint it in Settings > Agents and have it speak the HTTP protocol in [design/remote-agents.md](design/remote-agents.md) (hello, long-poll for work, claim with a lease, steps, result). `conn-live agent join` is the reference client; a hosted OpenClaw, Hermes or Delta agent can implement the same seven calls with curl-level HTTP. Bridges (below) remain the shape for the opposite direction, where the room polls an external system.

## Bridges (interface only in v1)

A bridge connects a roster agent that lives elsewhere (another machine, a hosted agent, a chat bot) instead of a local CLI. In config it is a participant whose runtime starts with `bridge:`:

```json
{ "id": "ops", "kind": "agent", "name": "Ops", "mode": "job", "runtime": "bridge:ops-desk", "role": "researcher" }
```

v1 validates and keeps such participants (they appear in the roster) and answers `agent.ask` for them with `501 bridge runtimes are an interface only in v1`. The contract a bridge implementation will satisfy:

```js
// server/bridges/<name>.mjs (not loaded in v1)
export default {
  id: 'ops-desk',
  // deliver one self-contained request; resolve with the final answer
  async ask({ prompt, agent, room: { title, dir }, signal }) { return { text: '...', sources: [] }; },
  // optional: stream progress as the same outputs adapters produce
  onStep: null, // (out: { kind: 'step' | 'text', ... }) => void
};
```

The job runner will treat a bridge like an adapter without a child process: the same queue, cap, timeout (via `signal`), presence and `[AGENT ...]` delivery. A bridge reaches back into the room only through actions, over the existing REST or MCP surfaces with the room token, so it never needs file access to the session.

Persistence: `server/store.mjs` owns every record the room writes or reads back: `config.json`, `state.json`, `view.json`, `agenda.md`, the transcript, chat and notes, `artifacts/`, `attachments/`, `audio/`, `research/` (and earlier sessions' research through `readOnlyRoot`), `events.jsonl` and the lock. Writes are atomic (exclusive temp file, then rename), symlinks are refused at every level, and every read-modify-write runs inside `store.serial(key)`, writing with `{ held: true }` and changing memory only after the write succeeded. Outside the store only read-only lookups touch the disk: the role and playbook files the config names, `files.search` / `files.read` over `search_roots` (with their own realpath confinement), and the runtime file in `~/.conn-live`. v1 ships and tests the file backend only; another backend would be a new `create...Store()` with the same methods, plus those lookups.
