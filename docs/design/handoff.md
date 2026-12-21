# Handoff: the human asks, the right agent does it, everyone sees it

Status: BUILT in v1.1 (branch conn/united-front); originally a design from the H2 dogfood room (7 Dec 2026, log items #7, #14, #19, #28). Priority P0 for Conn.

## The problem today

- The voice cannot write artifacts, so a request to "write it down" lands in chat or as a promise ("Claude can take it").
- `ask_director` starts a background job, not the live director session, so two agents answer the same ask differently (#19).
- The human addresses "the Claude Code session" and the voice paraphrases it, sometimes wrongly ("cloud session").
- Nobody can see who owns an ask, whether it was picked up, or when it will land.

## The model: an ask is a task with one owner

Every handoff creates a **task** in the session (`tasks.jsonl`, an action-registry noun like agenda and artifacts):

```
task { id, from, to, ask (verbatim human words), context: {artifacts[], agenda_item, transcript_span},
       expects: {kind: draft|edit|research|decision, artifact?}, status, owner_note, created, updated }
status: queued -> accepted -> working -> delivered -> reviewed  (or declined / failed)
```

One owner per task. Whoever delivers writes the artifact; the voice never re-answers it.

## Routing

1. **Direct address wins.** "Claude, ...", "Codex, ...", "<persona name>, ..." in the human's turn routes the ask verbatim to that participant, with no paraphrase. STT aliases per participant in config (`claude: ["cloud", "Claude Code", "the code session"]`).
2. **The voice hands off** with a `handoff` tool: `{to, ask, context, expects}`. It says one short line ("Claude has it") and drops the topic until delivery.
3. **Target resolution:**
   - a live attached session (the director's `conn-live watch`, or any harness attached over MCP) gets a `TASK` event and must `task.accept` within 10 s;
   - no accept: fall back to a background job on an allowed runtime (`claude -p`, `codex exec`; never Grok in work rooms), and say so in the task card;
   - personas are participants (`kind: agent`, `runtime`, `persona` file); `to` is their id.

## Agent side (CLI, MCP, REST, like every action)

`task.accept`, `task.update {note, progress}`, `task.deliver {artifact, summary}`, `task.decline {reason}`. The director's watch stream shows new tasks first.

## Human side (UI)

- A task chip under the call pill or in the panel: owner avatar, the ask, status, elapsed time; click opens the delivered artifact.
- On delivery the artifact opens as a suggestion (human-wins rule), and the voice gets one context item. It speaks only if the human is not reading (respects the quiet state, #26).

## Out of scope

An external tracker: a task can be *proposed* as an issue in the human's own tracker (the human confirms), never created by the room. No agent starts another agent; delegation stays the human's act or the voice's `handoff` on the human's request.

## Tests

- e2e: human says "Claude, write X" -> a TASK event, accepted by a stub director, artifact delivered, exactly one SAY announcing it.
- No accept in 10 s -> job fallback, task card shows the runtime.
- Two asks in a row -> two tasks, no cross-answers.
