# Docs you can work in: versions, editing, highlights, comments

Status: design, from the H2 dogfood room (7 Dec 2026, log #30-31). Priority P1 for Conn.

## Why

In the H2 room the human worked from a 1,300-word doc the director rewrote live. Three gaps:
- no history: every write replaced the file; "what did v2 say?" had no answer (the director kept copies by hand);
- the human could only talk about the doc, not touch it: no edit, no highlight, no comment;
- feedback had to be spoken, then re-located by the director ("the Q6 credit line").

## 1. Versions

- Every `artifact.write` keeps the previous bytes: `artifacts/.versions/<name>/v<n>` (hidden from the artifact list), with writer, time and a one-line reason.
- `artifact.history {name}` and `artifact.read {name, version}` over every surface (CLI, MCP, REST, voice read-only).
- UI: a version pill on the doc header ("v4 · Claude · 2 min ago"), a history drawer, and a diff view (changed paragraphs highlighted) for any two versions. Restore = a new write of an old version, never a rewrite of history.
- Agent writes after a human edit must pass `base_version` (409 otherwise), so nobody silently overwrites the human.

## 2. Human editing

- Markdown docs open in an editor on demand (toggle "Edit"), same rendering as read mode. Saves are writes by the human with `base_version`.
- While the human edits, agent writes to the same doc queue as suggestions (shown as a banner: "Claude has a v5: view diff, accept").

## 3. Highlights and comments (Google Docs style)

- Select text, then: highlight, comment, or "ask" (a comment addressed to an agent, which becomes a task: see handoff.md).
- Stored beside the doc: `artifacts/.comments/<name>.jsonl` `{id, anchor: {quote, prefix, suffix, version}, by, text, to?, status: open|resolved, replies[]}`. Quote anchors survive rewrites; an anchor that no longer matches shows as "outdated" with its original quote.
- Agents get comments as events; the director answers by editing the doc and resolving, or by replying.
- Voice: "comment on the Q6 credit line: say it was Simon's standards" creates the same comment.

## Tests

- 3 writes, read v1 and v2, diff, restore v1 creates v4.
- Human edit at v3, agent write with base v2: 409 and a suggestion banner.
- Comment anchored on a sentence survives a rewrite elsewhere in the doc; goes "outdated" when the sentence changes.
