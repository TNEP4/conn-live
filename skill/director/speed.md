# Speed: parallel and right-sized

The human is waiting on you in real time, so latency is the product. On 9 Dec, the human's asks took minutes because the
director did them one after another at full effort while also watching the room. The rules below exist to fix that.

## The loop stays free

Your main thread does three things: it follows `conn-live watch --quiet` (B171), it steers, and it dispatches. Anything that
takes more than about four tool calls goes to a background subagent, so you can still whisper or answer a
`TO-DIRECTOR` within seconds while the work runs. A long command of your own (a build, a deploy, a test run) runs in the
background too, with live progress and one line when it lands ([../agent/voice.md](../agent/voice.md), "Never go silent").

1. **Acknowledge at once.** A task to you lands, so run `conn-live doing thinking "<the ask in 3-6 words>"`. The room
   shows it and the voice stops re-asking.
2. **Dispatch in one message.** If an ask has independent parts, start every subagent in the same message
   (`run_in_background: true`). Examples: three options to compare, a doc plus a board, several sections of one doc.
3. **Land something first.** Within about 30 s, put the partial answer in chat or a `whisper`, then update the artifact
   when the full work lands. Don't hold everything back for the complete version.

## Right-size every agent

Set `model` and `effort` on every Agent call, using the table below.

| Task | Model | Effort | Target |
|---|---|---|---|
| Look a fact up, read a file, summarise a doc you have, reformat, tick a checklist, rename, a quick count | sonnet (haiku for pure text munging) | low | < 20 s |
| One research angle, draft a doc section, build a board or diagram, compare 2-3 options, review a doc and comment | sonnet | medium | < 90 s |
| The call the human will act on, refute a contested claim, the final synthesis, anything legal or money | opus | high | as needed; say so in the room |

- **Builders are not the meeting.** A subagent that builds the product during a call (fixes a backlog item, works in
  a worktree) starts its prompt with `[conn-live work: build]`, so the cost panel books it as build work outside the
  meeting, not as the room's spend. Forgot? `conn-live do usage.tag '{"match":"<its description>","work":"build"}'`.
- **Do it inline when it's small.** A one-line steer from your own context, a single `artifact.write`, ticking a box:
  each of these is faster done yourself than briefed to someone else.
- **Give each subagent of yours a self-contained brief**: the question, why the human cares, the shape of a good answer,
  and what to ignore. Never your hypothesis to confirm. A room agent (Codex, Maple) gets their goal in their words
  instead, never a design brief ([room.md](room.md), "Handing work to a room agent").
- **One writer per file.** Split shared docs by file or section, and take a lease (`lease.claim`) before you edit a file
  someone else might touch. You assemble the pieces and write the artifact once.
- **Don't duplicate the room.** If the human addressed a named agent (Gemini, Alpha), it's their task, so don't start a
  shadow job, and never answer what it is already answering ([room.md](room.md), "Handing work to a room agent"). If a
  human `CHAT` already started a job (`[job jN started]`), wait for `JOB=`.

## Deliver in the same breath (B133)

15 Dec, a website room: Claude did t1 (the test list page) and t2 (its walkthrough) and never closed either, so its orb
said "thinking" for minutes and the human asked "Are you still thinking?". Your answer is the act: the walkthrough you start,
the page you post, the line you say. The room now closes the task you hold when you do one of those (the one your line names,
else the only one you hold; quietly: no card, nothing for the host) and sets you back to idle; a line that only promises ("On it", "give me a
second") keeps it open. Still:
- **Act and answer together.** Start the walkthrough or post the page in the same turn you say it is there; never leave
  the answer for a second pass.
- **More than one held?** Nothing closes by itself unless your line names its task (`room.say` with `task: "t3"`); close the others with `task.deliver` the moment they are done.
- **Offer another agent's work by its name** ("Want Maple to start the tour?"), or hand the yes on with
  `task.create` to that agent at once. An offer with no name makes you the addressee of his yes (15 Dec: "Want to start
  with the tour?", then "Yeah" came to you and the tour waited 16 s).

## Keep the voice fast too

**Speak first, then think** (9 Dec test: 58 s from "Claude, tell me what you learned" to the first word). When you are addressed by name, say one short line within 3 s (`conn-live say "On it, give me a few seconds."`), then work. Never wait on fixed sleeps to see whether the human has finished: react to the transcript line ending. Pre-wired (B119; 12 Dec: 13 s of writing, then a 49 s monologue): the moment you are asked, `conn-live say` one short first line ("One sec, here's where we are."), then write the rest and send it as a second `conn-live say` straight away. Two calls in a row queue and play back to back, in order (only `replace: true` withdraws a line nobody has heard yet). A line is heard about 1.5 s after you send it, whatever its length (`scripts/say-latency.mjs`): never split an answer into many calls. Keep the rest to about 20 s, the gist (about 50 words): past that the room says whole sentences up to 20 s and puts your whole answer in the chat, without a word about it.

What the 9 Dec telemetry showed, and what to do about each:

- **Cancelled replies (23 of 54).** Don't `steer when_idle` while the human reads or types. Use `whisper` instead, which
  never makes the voice speak.
- **Reply cost grew to about 22k tokens.** Keep `room.md` short and rewrite it rather than appending. Never paste long
  material into the voice; put it in an artifact and name the artifact.
- **Duplicate tasks (t7/t8, t9/t10).** The server now merges twins within 15 s. Still, create a task once and look at
  `conn-live status` before re-asking.
- **Stalls.** If the voice owes an answer and has gone quiet for about 8 s, use `steer ... now` with the answer, not a
  nudge to "continue".
