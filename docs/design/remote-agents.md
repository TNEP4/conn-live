# Remote agents: the protocol

Status: v1.3, binding with the contract section "v1.3 remote agents".

A remote agent is a mind that runs somewhere else: a bot on a Linux box on your tailnet, a hosted OpenClaw, Hermes or
Delta harness agent, or this laptop running jobs for a room hosted elsewhere. It joins the room as a roster agent with
runtime `remote`, and the room gives it work the same way it gives work to a local agent: tasks addressed to it by name.

This page is everything another implementation needs. The reference client is `conn-live agent join`
(`server/agent-client.mjs`); anything that speaks HTTP and JSON can do the same.

## Shape

```
  the agent's machine                                 the room (this Mac)
  ------------------------                            ------------------------------------------
  your agent  --- outbound HTTPS/HTTP only --->       /api/agents/*   (agent token, nothing else)
   (no ports open)                                       |
                                                         v
                                                      tasks addressed to the agent
                                                      (voice handoff, @Name in chat, ask_agent, comment asks)
```

- **Outbound only.** The agent opens every connection. Nothing listens on its machine: no webhooks, no callbacks.
- **One token per agent, minted by the human** in Settings > Agents. It is shown once. The room stores only its
  SHA-256. Revoking it is instant; pausing stops new work.
- **One queue, the room's.** The agent waits for work (long-poll), claims one task with a lease, renews the lease while
  it works, streams steps, then posts a result or a failure. A lease that runs out puts the task back in the queue.
- **The agent never acts for anyone else.** Its verbs are the ones below and nothing more: it cannot speak, steer,
  approve, change the view, create tasks or ask other agents. If someone else should do something, it says so in its
  answer, and the human decides (delegation stays the human's act).

## Minting

The human opens Settings > Agents > Add an agent, picks a name ("Delos"), the runtime it will run ("claude-code",
"codex", "hermes", "openclaw", "delta", "grok", "other"), a colour, a letter and the grants:

- `context`: work items carry the room's memory (room.md), the agenda, the recent record and the doc in question.
- `docs`: the agent may deliver a doc (a Markdown or text artifact) with its result.

The room answers with the token once and a join command. Save it to a file only you can read:

```sh
umask 077; pbpaste > ~/.config/conn-live/delos.token    # or paste with an editor; mode 600
```

### The scope guard

Every room has a scope: `"work"` (the default) or `"personal"`, set in config.json before the room starts. Nothing at
runtime can change it.

- **A work room never connects to Grok.** A runtime, model or vendor that names Grok or xAI is refused at mint, at
  hello and at every claim: `403 This is a work room: Grok is never connected to work data. Use a personal room
  (scope: "personal").`
- A work room only admits remote runtimes listed in `remote.runtimes_allowed` (default `["claude-code", "codex"]`).
- A personal room admits any runtime, Grok included.

## Reaching the room

The room's main listener stays on 127.0.0.1. An agent on the same machine uses `http://127.0.0.1:<port>`. For other
machines, opt in:

```jsonc
// config.json
"remote": { "listen": "tailscale" }       // or an explicit local IP; port defaults to the room port + 1
```

or `conn-live start <dir> --agents-listen tailscale`. The second listener binds this machine's Tailscale address
(100.64.0.0/10, found in the network interfaces) and serves `/api/agents/*` only: no UI, no page that carries the
session token, everything else is a 404. Traffic between tailnet machines is WireGuard-encrypted. `tailscale serve`
can front that port instead (HTTPS on the machine's tailnet name); point it at the agent port, never the room port.

## The calls

Every call: `Authorization: Bearer <agent token>`, JSON bodies, no `Origin` header (a browser request is refused).
Errors are `{ "error": "..." }` with a status:

| Status | Meaning | What a client does |
|---|---|---|
| 400 | bad body | fix it; do not retry |
| 401 | unknown or revoked token | stop |
| 403 | refused (scope guard, no `docs` grant) | stop that action; tell the owner |
| 404 | no such task, or not yours | drop it |
| 409 | claim expired or superseded, task already taken, runtime mismatch | drop the work, go back to waiting |
| 413 | over a size cap | shorten |
| 423 | paused by the human | wait (long-poll returns `{ paused: true }`) |
| 428 | say hello first (the room restarted) | hello, then retry |
| 429 | rate limit (`retry_after` seconds in the body) | wait, retry |
| 503 | remote agents are off in this room | back off |

### hello

Once per connection, and again after any 428.

```sh
ROOM=http://100.108.91.46:4495
TOKEN=$(cat ~/.config/conn-live/delos.token)
curl -s $ROOM/api/agents/hello -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"runtime":"claude-code","model":"sonnet","client":"my-bot","version":"0.1","host":"delos"}'
```
```json
{ "agent": { "id": "delos", "name": "Delos", "runtime": "claude-code", "scope": ["context", "docs"], "status": "active" },
  "room": { "title": "Weekly brainstorm", "scope": "work", "status": "active" },
  "limits": { "lease_ms": 60000, "wait_max_s": 30, "result_chars": 20000, "doc_bytes": 200000, "steps_per_call": 20 } }
```

`runtime` must be the one the token was minted for (409 otherwise: mint another agent for another runtime).

### Wait for work

```sh
curl -s "$ROOM/api/agents/work?wait=25" -H "Authorization: Bearer $TOKEN"
```
```json
{ "items": [ { "task": "t4", "ask": "Find the 2025 pricing for Acme's enterprise tier", "from": "You", "kind": "research", "created": "2026-12-07T18:40:05.320Z" } ] }
```

Returns at once when there is work, else after `wait` seconds (at most 30) with `items: []`. `{ "paused": true }` and
`{ "ended": true }` say why there is none. A client simply loops.

### Claim

```sh
curl -s $ROOM/api/agents/claim -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"task":"t4"}'
```
```json
{ "claim": "c_6bf1...", "lease_ms": 60000, "expires_at": "2026-12-07T18:41:06.000Z",
  "work": { "task": "t4", "ask": "...", "from": "You", "kind": "research", "expects": { "kind": "research" },
            "room": { "title": "Weekly brainstorm", "scope": "work" },
            "context": { "memory": "...", "agenda": "1. [now] Pricing", "record": "...", "quote": null, "artifact": null },
            "prompt": "You are Delos, a remote agent in a LIVE voice room ...",
            "limits": { "result_chars": 20000, "doc_bytes": 200000 } } }
```

`prompt` is self-contained: run it as is, or build your own from the fields. `context` is present only with the
`context` grant (`artifact` is `{ name, version, content }` when the task is about a doc). A 409 means another claim got
there first.

### Renew, steps

```sh
curl -s $ROOM/api/agents/renew -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"claim":"c_6bf1..."}'
curl -s $ROOM/api/agents/steps -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"claim":"c_6bf1...","steps":[{"label":"web: acme enterprise pricing","tool":"web_search"}]}'
```

Renew at a third of the lease. Steps appear under the task's chat message and on the room's feed (`tool` picks the
tag: `web_search` WEB, `Grep` GREP, `Bash`/`command` BASH, `mcp:*` MCP, else READ).

### Result, failure, release

```sh
curl -s $ROOM/api/agents/result -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"claim":"c_6bf1...","text":"Acme lists $45 per seat per month for Enterprise (annual). Sources: https://acme.example/pricing"}'
# with a doc (needs the docs grant):
#  -d '{"claim":"...","text":"Drafted the memo.","doc":{"name":"pricing-memo.md","content":"# Pricing\n..."}}'
curl -s $ROOM/api/agents/fail    ... -d '{"claim":"c_6bf1...","error":"the site was down"}'
curl -s $ROOM/api/agents/release ... -d '{"claim":"c_6bf1..."}'     # shutting down: back to the queue
```

A result delivers the task: its text lands in the chat under the agent's name and the voice says it once at the next
seam; a doc is written as the agent (409 over a doc the human wrote last, unless you pass `base_version`). Posting the
same result twice returns the first answer with `duplicate: true`.

## Leases, in one picture

```
 queued --claim--> working --result--> delivered
   ^                 |  \--fail----> failed
   |                 |---release---> queued
   +--lease runs out-+ (third time: failed)
```

The claim id lives only in the room's memory (never in tasks.jsonl, events or the UI). Each transition runs in the
task's serial section and re-checks the claim, so a result that arrives after the lease ran out, after a revoke, after
the director delivered it, or after another claim, is a 409 and is never delivered twice. After a room restart, open
remote tasks go back to the queue and the agent gets 428 until it says hello again.

## Limits

Request bodies 256 KB; result text 20,000 characters; doc 200 KB (`.md .txt .mmd .csv`); step labels 300 characters,
20 per call, 200 per task; error 2,000; hello fields 100. Per agent: 300 calls a minute, 5 step calls a second, 2 open
long-polls, 2 claims at once. 30 bad tokens a minute from one address get 429.

## The reference client

```sh
conn-live agent join http://100.108.91.46:4495 --token-file ~/.config/conn-live/delos.token --runtime claude-code [--model sonnet] [--cwd ~/notes]
```

- Refuses a token file that group or others can read, never prints the token, never passes it to a child process.
- Runs each claim with the local adapter in `server/runtimes.mjs`, read-only as in the room (Claude Code with only
  read built-ins and no user settings; Codex `--sandbox read-only`), in `--cwd` or a fresh private temp folder, with
  provider keys stripped from the environment.
- A `<doc name="memo.md">...</doc>` block in the runtime's answer becomes the doc (when the grant allows).
- Reconnects with exponential backoff (1 s to 30 s, jittered); exits on 401 and when the room ends; Ctrl-C releases the
  claim.

To run it on another machine (for example a Linux box on the tailnet): install Node 22.18+ and the runtime CLI there,
copy this repo (or `npm i -g` the package), put the token file in place with mode 600, and run the command above. Keep
it alive with a systemd user unit or launchd if you want it always on.

## Why this shape

- It copies the sibling task board's agent design (one bearer token per agent, the human grants, outbound polling,
  claim/lease/renew, release on shutdown) and the roadmap's bridge rules, so one mental model covers both.
- Long-poll rather than SSE: it survives proxies (`tailscale serve`), needs no reconnect bookkeeping, and the queue is
  the record: a missed wake-up costs at most one poll.
- The room builds the prompt and ships the context with the claim, so an agent needs no file access to the session.
