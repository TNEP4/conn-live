# The living notes

Nothing important lives only in speech. The notes are the room's memory while it runs and the bridge to the next session. Everyone reads and writes them: the human, the voice agent, background agents and you.

## Three layers

```
 1. TOPIC MAP     the agenda: Now / Next / Parked / Done, one-line outcome per topic
        |         (highest level; the app shows it as the progress row)
 2. NOTES FILE    one section per topic: the depth, in the human's words
        |         (config.outputs.notes: answers.md, ideas.md, thinking.md, ...)
 3. ARTIFACTS     the deep work: the board, the memo, the case, the ladder, research files
```

Each layer stays at its own altitude. The topic map is readable in ten seconds. The notes file is readable in two minutes. Artifacts hold everything else and are linked from the notes, never pasted into them.

## Layer 1: the topic map

- Every topic is an agenda item with a status: `now`, `next`, `parked`, `done`. Exactly one is `now`.
- A topic is `done` only with an **outcome**: one line, in the human's words, that answers the topic. "Pricing: stay monthly, test annual with the next ten customers." Not "discussed pricing".
- New threads become items the moment they appear (`add_agenda_item`), `next` or `parked`. Nothing is silently dropped.
- Parked items are reviewed at close: keep, drop, or carry to next session.
- If the voice agent closes a topic without an outcome, or the outcome is in agent-speak, `steer` a fix.

## Layer 2: the notes file

- One section per topic (the agenda item number, or a short heading the playbook names). Written with `record_note`.
- **Rewrite, don't append.** A section is the current best statement, not a log. History lives in `transcript.md` and `events.jsonl`.
- The human's words beat yours. Quote loaded words exactly.
- Short: a few lines or a first-person draft as the playbook specifies; bullets for key points; an **Open gaps** line when something is thin.
- Link depth instead of copying it: "Full case: `artifacts/case.md`", "Evidence: `research/r3.json`" (or the report artifact).
- Decisions, open questions and parked items are written the moment they occur, not reconstructed at the end.

## Layer 3: artifacts

- One artifact per kind of depth: the playbook's main artifact (memo, case, ladder), the board, research files. Not one file per thought.
- Rewrite in place after each section; the server versions every change.
- Read before you write: the human or another agent may have edited it.

## The carry-forward (closing)

At close, write a `Carry forward` section in the notes file (via the voice agent's `record_note`, or edit it yourself):

```markdown
## Carry forward
- Landed: three outcomes, one line each
- Shifted: what changed in the human's thinking, in their words
- Next action: what, who, by when
- Open questions: the ones that matter
- Parked: items kept for next time
- Research pending: ids still running or worth a follow-up
```

Next session, put this into `brief.md` (and keep the old session folder in `search_roots`), so the voice agent can open from memory: "Last time you landed on X. Still true?"

## Your job as keeper

- Watch every `record_note` and agenda change in the feed. Fix drift quietly: a missing outcome, a paraphrase that changed the meaning, a section that grew into a log.
- Keep the three layers in sync: an outcome on the map, the depth in the notes, the evidence in artifacts.
- After the session, the deliverable is built from these layers: a few visuals and a short note, verified against sources. Never a long report unless the human asks for one.
