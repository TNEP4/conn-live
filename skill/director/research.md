# Research: quick, deep, and landing it

Research serves the conversation; it never replaces the human's thinking or takes the floor. A finding is worth landing only if it changes, sharpens or confirms something the human is building on.

## Two speeds

| | Quick | Deep |
|---|---|---|
| Who | The voice agent (`quick_search`, or you with `conn-live do research.quick`), or you answering from context with a `steer` | The verification job every quick search starts automatically, or you with subagents |
| Time | Seconds | Minutes |
| Output | A headline with a source, said in one line | The record's `deep` part with a verdict; your own deep work goes in an artifact |
| Purpose | Keep the conversation moving | Verify, add depth, catch what the quick answer got wrong |

Every quick answer gets a deep check on the same question. The quick answer lets the room move on; the deep one decides whether anything needs to come back.

## The research memory

The server keeps it; you read it. Each question is one record, `research/r<N>.json` (`r1`, `r2`, ...): the question, the quick answer with its sources, the deep verification (`status`: queued | running | done | failed, `verdict`, `delta`, sources) and what was said in the room. `research/index.md` is generated from the records on every change, so never edit either by hand: a hand-written line is lost at the next write and never shows up in the CLI.

```
conn-live research list          id, verdict, question
conn-live research show r3       one record in full
```

Check the list before researching anything twice. Earlier sessions' records are reused only through explicit `memory_roots` in the config.

### Your own deep research

Background jobs are read-only: they return text and the server writes the record. When you research something yourself (subagents, several angles), put the report in an artifact, e.g. `artifacts/gpu-costs.md`, with the shape below, and land it with `steer`. Start from a record when there is one (`research show r3`) and name it in the report.

```markdown
# GPU on-demand hourly cost (r3)

**Verdict:** changes, medium confidence. **Said in the room:** "about two dollars an hour".
**Delta:** on-demand list prices are roughly double that; two dollars is a reserved or spot price.

## Evidence
Three to six bullets, each with its source and date. Mark what is measured vs estimated.

## What it means for the conversation
One or two lines tied to what the human is building.

## Open
What we still do not know, and what would settle it.
```

## Verdicts and what happens

| Verdict | Meaning | What happens |
|---|---|---|
| `confirms` | The quick answer or the human's claim holds | Stored and indexed. Never interrupts. Optionally a green tick on the board |
| `nothing-new` | Nothing worth saying | Stored and indexed. Never interrupts |
| `adds` | Useful depth or a good example, nothing wrong | Offered at the next natural pause: "I've got more on GPU costs when you want it." |
| `changes` | What was said is wrong or incomplete in a way that matters | Landed at the next seam with the one-line delta, a visual if it helps, a link to go deeper. If the human is actively building on the wrong fact, it may cut in now |

Be honest with the verdict. "Changes" is for the build, not for trivia: a wrong number that does not move any conclusion is `adds` at most.

## When to fan out parallel subagents

Use your harness's subagents when a question is **wide**: several independent angles that each need their own search.

- Comparing 3+ options (vendors, approaches, markets): one subagent per option, same template.
- A claim with several load-bearing parts: one per part.
- "What does the field know about X": split by source type (academic, practitioner, data, contrarian).
- Several unknown assumptions surfaced at once (M17): one per unknown.

Rules:
- Give each subagent a self-contained brief: the question, why it matters to the human, what a useful answer looks like (headline, 3-6 sourced bullets, confidence), and what to ignore.
- Ask for falsifiable claims with sources, not essays. Ask at least one subagent to try to refute the leading answer.
- Merge yourself: dedupe, reconcile conflicts, set one verdict, write one report artifact.
- Keep the room informed in one line ("Research is checking three angles on that, keep going") so a silent agent never looks like a stalled room.
- Do not fan out for a lookup one search can answer.

Use whatever leverage the harness offers (web search, MCP servers, code to compute a number, reading local files); the method is the same.

## Landing a finding in 15 seconds

Prepare it, then `steer` it `when_idle` so the voice agent lands it at a seam:

```
conn-live steer "At the next pause, land r3: headline 'on-demand GPU hours run about double what we said', source provider pricing, medium confidence, matters because the budget line assumed two dollars. Ask now or park." when_idle
```

The shape the voice agent says:
1. **Signal**: "Quick one from research."
2. **Headline**: one sentence.
3. **Source and confidence**: "Provider pricing, fairly solid."
4. **Why it matters**: tied to what the human said.
5. **Hand back**: "Want to dig in now, or park it?"

For a correction: "Small correction to what I said earlier: it's X, not Y. Doesn't change your point." or "It does change your point; worth a minute?"

Put the card on the board (violet, with source) or the report artifact on screen only if the human wants to dig in. Never read more than the headline unless asked. One finding per seam; queue the rest and offer them at close.

## Habits

- Every finding carries its source and a confidence. Never present a finding as fact.
- Prefer one source that moves the thread over ten that pad it.
- Primary sources over summaries; dated sources for anything that changes (prices, versions, laws).
- If research cannot settle it, say so and write what would settle it under "Open".
