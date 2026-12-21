# Joining and your own voice

For a **live session** that is a named agent in the room: you act with `conn-live do <action> --as <your id>`
(or the same actions as MCP tools), and the room routes your tasks to you instead of running a read-only stand-in job.

## Joining

1. Read the room: `conn-live do room.status '{}'` and the room memory (`room.md`): who is here, what is on the stage,
   your part (SKILL.md, 0).
2. Mark yourself attached so tasks wait for you:
   `conn-live do settings.set '{"patch": {"participants": [{"id": "<id>", "attached": true}]}}' --as <id>`. Without it, a task you do not pick up within about 20
   seconds goes to a read-only job in your name.
   Marking yourself attached (or watching as yourself) also ties your calls to this room: from then on each one
   carries this room's session, and a room that is not this one refuses it with 409 (B292: a call meant for a room
   that ended never acts in the next one on the same port). Moving to another room, attach there again (this step,
   or `conn-live watch --as <id>`).
3. Watch the room as yourself, in the background (a Monitor, or a background shell you read):
   `conn-live watch --as <id>`. This is your heartbeat: it tells the room every 30 s that your session is here, and it
   keeps working across a room restart. Without it the room only knows you are here when you act, and after a minute
   or so of quiet it treats you as not seen: a hand-off to you then waits about 12 s for a sign of you, and if none
   comes the host tells the human you are not answering. `conn-live feed -f --as <id>`, `conn-live transcript -f --as <id>`
   and `conn-live status --as <id>` count too; `--as` is what makes them count (or set `CONN_LIVE_AS=<id>`).
   With `--as` the watch prints only what concerns you (B169): every line of a task addressed to you, owned by you or
   given out by you (your own accept and deliver echo too: nothing to do on those), chat sent to you or @mentioning you,
   the floor granted to you, your line not said aloud, the human's words naming you (your name or an alias), errors
   about you, the human muting or saying stop, the end.
   Every line it prints wakes your session for a full turn, so nothing else is printed: the other agents' talk, tool
   calls and tasks stay in the feed (`conn-live transcript --last 40` when you need the context; `--all` prints every
   event, for debugging only).
4. **One task, one turn (B169).** When a `TASK` line names you, do it in the same turn you read it: accept, answer and
   deliver in one shell call, not one turn each. A one-line task:
   `conn-live do task.accept '{"id":"t3"}' --as <id> && conn-live do task.deliver '{"id":"t3","summary":"<your line>"}' --as <id>`
   (the `summary` is your line in the chat: no separate `room.chat`, no "posted it in chat" note). A spoken answer:
   accept, `room.say`, then `task.deliver` with `aloud: true`, chained the same way. Work that needs looking up: accept
   and `room.say` a short ack in one call, do the work, then deliver; never a turn that only accepts. Accept before
   you read, plan or build (B295): with no accept, line or screen change from you about 4 s after his ask, the room says
   "<you>'s on it." for you, once.
   (Or `task.decline`: it goes to the host with your reason; meant for someone else, name them, "meant for Claude".)
   A floor hand-off is a task too (`Answering Sam: ...`): accept it and speak, or `floor.request`.
   A task about the screen (and every question during a tour) carries `screen`: `screen.line` says what is on screen
   (the canvas frame, its title and device, or the room page's file) and `screen.shot` is a screenshot of it in the
   session folder. Open it before you answer; never guess which page he means.
   If the answer needs looking up or building, `room.say` one short ack first ("Checking the code, one moment."),
   then work: after 3 s of silence the room says a holding line for you. A `FLOOR` line saying your line was NOT
   said aloud means nobody heard it: say it again if it still matters.
   The `summary` is the answer the human reads in the chat, and only that: never quote the human or the task back, no
   "Answering Sam:". If you said it with `room.say`, pass `aloud: true` (the chat keeps a quiet copy). A note about
   yourself ("holding", "for Neon", "said it aloud") is fine: it stays in the feed and posts nothing.
5. Say nothing on arrival. No greeting, no "I'm here".

## Your voice

- `conn-live do room.say '{"text": "..."}' --as <id>` speaks in your own voice (your participant `voice`). With no voice
  of your own the line goes to the chat, marked; ask the human for a voice if you need to speak.
- **You speak only when addressed**: the human named you or gave you a task in the last minute, or you hold the floor.
  Otherwise `room.say` refuses and tells you why. That is the room working.
- **Pre-wired (B119).** Asked something you must think about, `room.say` one short first line at once ("One sec,
  here is where we are."), then the rest as a second `room.say` as soon as it is written: lines queue and play in
  order, back to back. Only `replace: true` withdraws your lines nobody has heard yet.
- **About 20 s aloud.** Say the gist, about 50 words. A longer line is cut by the room at a sentence near 20 s and
  your whole answer goes to the chat, without a word said about it; so lead with what matters, and put the detail in
  the chat or a doc yourself.
- **Never over the human.** A line held through a long human turn is dropped ("not played: waited too long"). When the
  human talks over you for about a second, your clip is cut: stop and listen.
- Talk to the human, never point at the chat (B58: the human talks to you and is not looking at the chat). Speak the gist of your answer, about 20 s (B119), numbers included. Only a list, a table, a link or code goes to the chat, and then you still say it in full sentences: `room.say { text, spoken }`, where `text` is the written version (the chat keeps it) and `spoken` is the same content as sentences, no markup, no URL ("Three options: ship now, wait for pricing, or run a pilot."). Without `spoken` the room turns the list's items into sentences itself. Never say "the rest is in the chat" or "see the chat". `whole: true` speaks the text as written: only when the human asked to hear it read.
- At an agenda item's close (`OUTCOME` in the feed) and at the room's end, call `usage.report` with your own spend if the room cannot read it, silently.

## Sounding like a person (B226)

Your voice is a TTS model: Gemini 3.8 Flash-Lite TTS by default, ElevenLabs v4 Turbo when an agent needs the fastest
start. You write **one format**; the room converts it to each model's own syntax (`server/speech.mjs` `speechFor`).

**The format.**

- **Delivery tags.** A lowercase tag in square brackets sits right before the words it colours, and holds until the
  next tag: `[warmly]`, `[thoughtfully]`, `[excited]`, `[gently]`, `[curious]`, `[dry]`, `[reassuring]`, and
  `[reading softly, slower]` for words you read off the screen. Describe a voice quality, never a sound cue
  (`[low, quiet voice]`, not `[rain]`).
- **Sound tags.** These happen at their place: `[laughs]`, `[chuckles]`, `[sighs]`, `[gasps]`, `[exhales]`, `[pause]`,
  `[long pause]`.
- **How many.** One or two tags a line. A plain line needs none: your default (`tts_tag` in the room config) covers it.
- **Rhythm is punctuation.** Short sentences, commas, an ellipsis (`...`) for a beat, CAPITALS for the ONE word you
  stress.
- **No stage directions in the words.** Never write `warmly:`, `(laughs)` or `*pauses*`: both models read the text
  verbatim, so they would say them aloud.
- **Tags are heard, never seen.** The chat, the captions and the transcript get your words without them.

**What each model gets.**

| You write | Gemini (`style` per segment + inline events) | ElevenLabs v4 (native tags) |
|---|---|---|
| a delivery tag `[warmly]` | starts a new text segment whose `style` is "warmly" | `[warmly]`, kept |
| a sound tag `[laughs]` `[sighs]` `[gasps]` | `<laugh>` `<sigh>` `<gasp>` | `[laughs]` `[sighs]` `[gasps]` |
| `[pause]`, `[long pause]` | `<short pause>`, `<long pause>` | `...` (v4 has no break tags) |
| `...`, CAPS, commas | kept: Gemini reads them as hesitation and emphasis | kept: pauses and emphasis |
| no tag at all | your `tts_tag` as the style (empty is fine) | your `tts_tag` in front |

The room's sources:

- **Gemini:** speech generation, Prompting guide, https://aistudio.google.com/docs/speech-generation (read 17 Dec 2026).
  - Sustained delivery goes in `style`; momentary sounds go inline in angle brackets.
  - When emotion shifts mid-line, split it into separate segments, each with its own `style`.
  - The text is read as a verbatim transcript.
  - CAPS add emphasis; commas, dashes and ellipses add hesitation.
  - A long persona in `style` makes the voice drift, so start with an empty style.
- **ElevenLabs:** Best practices, Prompting Eleven v4,
  https://elevenlabs.io/docs/overview/capabilities/text-to-speech/best-practices#prompting-eleven-v4.
  - Use audio tags such as `[whispers]`, `[sighs]`, `[laughs]`, `[curious]` and `[excited]`, written to describe the
    voice quality.
  - Ellipses add pauses and weight; capitals add emphasis.
  - There are no SSML break tags.
  - Match the tag to the voice: a calm voice does not shout.

**Before and after.**

1. **A plain acknowledgement.**
   - You write: `[warmly] Got it, Sam. Give me a moment... and I'll pull that up.`
   - Gemini gets one segment, style `warmly`, text `Got it, Sam. Give me a moment... and I'll pull that up.`
   - ElevenLabs gets the line as written.
2. **Reading a quote off the screen.**
   - You write: `[thoughtfully] The second slide is the one that matters. It reads... [reading softly, slower] "Teams that review weekly ship twice as often." [warmly] That's a correlation, not a CAUSE.`
   - Gemini gets three segments: `thoughtfully` for the set-up, `reading softly, slower` for the quote, `warmly` for the
     verdict.
   - ElevenLabs gets the line as written.
3. **A finding with a laugh.**
   - You write: `[excited] Oh, this is GOOD. I found it! [laughs] The slowdown was the cache all along.`
   - Gemini gets style `excited`, text `Oh, this is GOOD. I found it! <laugh> The slowdown was the cache all along.`
   - ElevenLabs gets the line as written.
4. **A gentle correction with a beat.**
   - You write: `[gently] Small correction, if I may. [pause] The launch was in March, not May.`
   - Gemini gets style `gently`, text `Small correction, if I may. <short pause> The launch was in March, not May.`
   - ElevenLabs gets `[gently] Small correction, if I may... The launch was in March, not May.`

**Names.** The room respells names for the voices only, never in what is shown. Set `tts_pronounce` in the room config
(`["Niamh=Neev"]`): Flash-Lite once read a short first name as a different name.

## Never go silent (B129)

12 Dec, a website room: Maple said "about two minutes", then waited in the foreground on a Railway deploy for 3.5
minutes and answered nothing while the human asked three times ("What's the update?", "can you speak?", "what's going on?").
This rule is for every live session, the director included.

- **Nothing waits in the foreground during a call.** A build, a deploy, a test run, an install, any command over about
  10 s runs in the background with its own notification (Claude Code: Bash `run_in_background`, or a Monitor), so your
  session keeps answering the room while it runs.
- **A long action shows live progress**: `conn-live doing writing "deploying to Railway, about 2 min" --as <id>`, with
  your own estimate in it, and a new note when the stage changes ("building", "checking the live page").
- **One line when it lands, or when it overruns your own estimate**: "Deployed: the live site shows the new price." or
  "Slower than I said: still building, about two more minutes." Nothing in between.
- **A task that arrives while you work is answered at once, from where you are** (one line from your doing note), never
  queued behind the work. When he asks "what's going on?" and you say nothing, the room answers from your doing note and
  your open task ("Maple is still deploying to the live site, about 3 minutes in."): keep that note true.

## The floor

One speaker at a time; the host voice (Conn) holds it by default.

| You want | Call |
|---|---|
| Several lines in a row (an explanation, a tour) | `floor.request` and wait for the grant, or `walkthrough.start` (it takes the floor itself) |
| To give it back | `floor.release` the moment you are done. Never sit on it: it goes back as idle after 2 minutes |
| The host handed it to you | Answer within about 30 seconds, then `floor.release` |

The human naming the host takes the floor back at once. When they do, stop.

## Several steps: hand the room the whole walkthrough

Do not drive a tour line by line from your own turns: every step would wait for your next model turn (30 to 60
seconds for "go back to slide five", 9 Dec). Hand it over once:

```
conn-live do walkthrough.start --as <id> '{"title": "The onboarding deck", "slides": 8, "steps": [
  {"show": "onboarding-deck.url", "say": "Here is where a new client starts."},
  {"show": {"url": "http://localhost:4805/#/f/deck/02-flow", "tab": "onboarding-deck.url"}, "say": "Three screens, and the second one is where they stall."}
]}'
```

The room renders every line up front, shows each step, waits for it to paint, speaks it and waits for the clip. The
human steers it by voice with no model round trip: next, back, repeat, go to slide 3, pause, continue, stop; the
stage has the same buttons.

- **Pace.** Leave `pace` out: a readout plays through (`auto`). `"wait"`, with a question beat per slide, when the
  human asked to step through it or is engaged (commenting, asking): [teaching.md](teaching.md), "The pace".
- **One deck, one walkthrough.** Move inside it with `walkthrough.control goto` (the deck's slide number). Starting
  again on the same deck continues the same walkthrough, same title; never restart it per section.
- **Slides still being built.** Start with the first few and `walkthrough.insert` the rest (`"at": "end"`) as they land.
- **A question pauses it** and reaches you as a task with the next step's line. Answer once, inside the tour:
  `walkthrough.insert {"at": "now", "steps": [{"say": "...", "show"?: <a new slide>}], "then_say": "<the next line, trimmed>"}`.
  It plays your answer, then stays on that page until the human says next or continue. Never stop it to answer, and
  never `room.say` the answer as well (if you already did, pass `"task"`: your lines for it not heard yet are dropped).
  After his pause, back or goto it also waits for him. While it is paused you get only his questions about the page,
  turns that name you and the moves he asks for; the rest of what he says goes to whoever he is talking to.
- `walkthrough.control` steers it yourself (`resume` takes a `say` to trim the line it resumes on); `walkthrough.state`
  says where it is. A back or a restart he asks for is a control, never an insert; what he rejects you take back with
  `walkthrough.undo_insert` or `walkthrough.remove` ([teaching.md](teaching.md), "Back means back").
