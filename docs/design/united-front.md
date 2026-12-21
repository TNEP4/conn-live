# United front: one mind, two speeds

Status: BUILT in v1.1 (branch conn/united-front); originally a design from the H2 dogfood room (7 Dec 2026, log #33). Priority P0 for the next Conn version, alongside handoff.md.

## What went wrong in the H2 room

The human met two agents that did not share a head:
- the voice invented material the director had never given it ("the client follow-up that slipped");
- it re-asked what the human had already answered, or answered half-sentences, while the director was already rewriting;
- it opened the wrong doc (h2-review instead of h2-final-copy), and told the human "I can't rewrite the artifact myself";
- the director reached the voice only through steers, which are one-shot, easy to stack and sometimes trigger speech (#25, #26);
- the human had to say "I want the Claude Code session to do it" three times.

## The model

One agent the human talks to, **Fermi**, with two speeds:
- **the voice** (realtime model): ears and mouth. It listens, keeps turns short, moves the agenda, shows things. It never makes up content.
- **the director** (Claude Code or any harness): the mind. It reads the sources, writes every artifact and decides what is true.

The human never has to say who does what. "Write it" is understood as the director's job; "go on" is the voice's.

## 1. Shared room memory (not steers)

A single `room.md`, maintained by the director, that the server injects into the voice's context on every turn. It is a context update, never a prompt to speak:

```
Now: Q4 Relationship. Done: Q1-Q3 (h2-final-copy v10).
Facts you may use: [the sourced list, each with its source]
Do not say: [claims retracted, e.g. brokerage-first; anything not in the list]
Open with the human: [the one question the director needs answered]
Director is working on: [what is about to change on screen]
```

The voice may only state facts from this list. If something is missing, it says "Claude will check" and asks the director (see handoff.md), never fills the gap.

## 2. Whisper, distinct from steer

- `whisper`: updates the voice's context silently. It never produces speech. This is the default.
- `steer now`: the only route that makes the voice speak, used when the human is waiting.
- Stacked whispers merge; the newest wins (this also fixes #26).

## 3. The voice knows what the director is doing

The director publishes its state (`idle`, `reading`, `writing <artifact>`, `delivered v10`) on the room bus. The voice says "Claude's rewriting question 3" instead of re-asking, and lets the human finish while the director writes. The UI shows the same state next to the director's avatar.

## 4. One voice for documents

- The voice opens docs only by name from `room.md` ("the copy-paste doc" means h2-final-copy), never by guessing.
- It never says "I can't edit that"; it says "Claude's on it" and files a handoff.
- Delivered versions are announced once, by the voice, from the director's `delivered` event.

## 5. Turn contract

- The voice waits for a finished thought before answering (VAD end of turn plus a semantic "complete sentence" check, #5, #11).
- While the human is reading (doc focused, no speech for a while), the voice stays quiet unless asked (#26).

## Tests

- The director adds a fact to `room.md`; the voice uses it in the next turn without being steered.
- A retracted claim in "Do not say" is never spoken, even when the human asks for it indirectly.
- Ten whispers in a row produce zero speech.
- The human says "write that up": a handoff to the director, one "Claude's on it", no chat answer.
