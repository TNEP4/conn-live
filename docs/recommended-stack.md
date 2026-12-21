# Recommended stack

Conn Live runs on many models and engines, and almost every piece can be swapped. This page is the opinionated
version: what the maintainers run every day, what it costs, and what to get before your first room. Every figure
here comes from one of three measured test calls (17 Dec 2026, called test calls 1 to 3 below) or the agent voice
bake-off of the same day, and the prices are the list prices in `server/prices.mjs`. Prices move: check the
provider's page before you budget.

## The short version

| Part | Use | Why |
|---|---|---|
| The host voice | **Gemini Live 1 in hybrid turns**, or **OpenAI `gpt-realtime-2.1`** (the built-in default) | Gemini sounds more human and costs less than half; OpenAI is the no-surprises default |
| Agent voices | **Gemini 3.8 Flash-Lite TTS** (default), **ElevenLabs v4 Turbo** when speed matters | Flash-Lite won the blind test; v4 Turbo starts speaking about ten times sooner |
| Your words and captions | **OpenAI** `gpt-transcribe` and `gpt-live-transcribe` | The only built-in option today; a Gemini option is planned |
| The director | **Claude Code**, on a subscription plan | It watches and steers the room; it is the biggest cost of a long call |
| Background agents | Claude Code and Codex, signed in | Read-only research, files, reviews |
| The canvas | **[Marver](https://marver.design)** | Specs, wireframes, designs, decks and presentations, all driven by agents |
| The whiteboard | Built in (Excalidraw) | Diagrams drawn live; see `skill/agent/whiteboard.md` |

## The host voice

The host (called Conn by default) runs the conversation: it hears you, answers in a second or so, and changes the
screen. Pick one of two.

**Gemini Live 1, hybrid turns (our pick).** Set the host's `model` to `gemini-live-1`
(sample: `docs/samples/gemini-host.config.json`). In hybrid turns, an OpenAI transcription session decides when you
have finished speaking and Gemini answers. Gemini rooms use hybrid by default whenever an OpenAI key exists.

- Sound: noticeably more human than the OpenAI host, in the first Gemini test call (test call 2).
- Speed: host reply median 1.54 s, p90 5.35 s (test call 3).
- Cost: the live voice was $0.28 for a 24-minute call (test call 3), against $0.57 for 10 minutes on OpenAI (test call 1).
- Needs both keys: Gemini for the voice, OpenAI for the turn detection and captions.
- **Your microphone goes to OpenAI too.** In hybrid turns an OpenAI transcription session (the "ears") hears your
  microphone for the whole call to find your turns; Gemini gets your audio only while you speak to it.
- Native turns (`"turns": "gemini"`) drop the OpenAI ears, but are experimental: in one test, false speech starts
  dropped the opening and three replies. Use hybrid until native is re-tested. Native turns alone do
  not keep your audio away from OpenAI: with an OpenAI key and live captions on (the default), the captions session
  still hears your microphone (next section). Only native turns with captions off, or no OpenAI key, keep it on
  Gemini alone.

**OpenAI `gpt-realtime-2.1` (the default).** Nothing to configure, one key. Steadier and more tested, but about twice
the price of the live voice above: the whole 10-minute test call 1 cost $0.84 ($4.93 an hour).

## Agent voices

The director and every named agent (Claude, Codex, Gemini, your own) speak in their own voice through a
text-to-speech model. The room converts each agent's inline tags (`[warmly]`, `[laughs]`, `[pause]`) to each
model's own syntax; see `skill/agent/voice.md`.

| Model | First audio | Price | Notes |
|---|---|---|---|
| **Gemini 3.8 Flash-Lite TTS** (default) | about 1.7 s | about $0.012 per 1,000 characters, doubling on 1 Jan 2027 | Best in the blind test (4.75 of 5). Needs `ffmpeg` to encode its audio |
| **ElevenLabs v4 Turbo** (`eleven_v4_turbo`) | about 0.15 s (0.32 s through the room) | about $0.04 to $0.05 per 1,000 characters | The fast option. Most expressive in the bake-off. The key needs the text_to_speech permission |
| Gemini 3.8 Flash TTS | about 2 s | about $0.017 per 1,000 characters, doubling on 1 Jan 2027 | A fallback with slightly richer delivery |
| ElevenLabs v4 | about 0.75 s | about $0.08 to $0.10 per 1,000 characters | For pre-recorded voice-overs |
| OpenAI `gpt-4o-mini-tts` | about 0.6 s | about $0.017 per 1,000 characters | **Shuts down on 6 Jan 2027**, with `tts-1` and `tts-1-hd` |

Agent speech is a small line in practice: $0.06 in the 24-minute test call 3. Each agent's model is its `tts_model`;
the default is Flash-Lite. Without a Gemini key the room falls back to ElevenLabs, then to OpenAI. After 6 Jan 2027
the OpenAI fallback is gone, so **get a Gemini or an ElevenLabs key** or your agents will only write.

Voices are cast for you: give an agent a `voice_hint` ("calm older British narrator") and the room picks a distinct
voice from `server/voices.json` (`conn-live voices` lists them, `conn-live voices match "<hint>"` previews a pick).

## Transcription and captions

- **Your turns** are transcribed by OpenAI `gpt-transcribe` (about $0.0045 a minute). Add names it should know to
  `transcription.vocab`.
- **Live captions** run their own OpenAI session on your microphone, `gpt-live-transcribe` (about $0.017 a minute
  while the call is live), in every room with an OpenAI key and captions on, whatever the host. In a Gemini hybrid
  room the OpenAI ears that find the end of your turns are a further session on the microphone (above).
- Captions were the largest paid line of test call 3: $0.43 of $0.93. To save money, turn them off
  (`transcription.live_captions: false`); your words then appear once you stop speaking.
- **Planned:** a Gemini live transcription option, so a Gemini room needs no OpenAI key at all. Not built yet.

## The director and background agents

The director is the coding agent you start the room from, normally Claude Code. It watches the feed, steers the host,
researches, keeps the board and the notes, and can speak. It is a long session, and it is the real cost of a call:
Test call 3's director read 88.9 million cached tokens, $19.64 at list price, for a call whose paid API lines came to $0.93.
Run it on a subscription plan (Claude Max or similar), not on pay-as-you-go API credits.

Background jobs run on Claude Code or Codex (`brain.runtime`), read-only. Named agents can also run on Antigravity
(Gemini) or Hermes (`conn-live agents add gemini`). Sign in to the engines you want; `conn-live doctor` shows which
are installed, signed in and allowed.

## Keys to get

Add keys with `conn-live keys` (a one-time form in your browser; they go to the macOS keychain). The room never writes
a key to disk, never sends one to the browser (the page gets a short-lived token), and strips them all from background
jobs. `conn-live doctor --check` verifies each one. How keys are handled: [keys.md](keys.md).

| Key | Needed for | Required? |
|---|---|---|
| `OPENAI_API_KEY` (Realtime access) | The OpenAI host; the turn detection and captions of a Gemini room; quick search; reading shared images | Yes, for every recommended setup today |
| `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | The Gemini host; the default agent voices; image generation | Yes, for the recommended setup |
| `ELEVENLABS_API_KEY` (or `XI_API_KEY`) | Agent voices on `eleven_*` models | Optional, for fast voices |
| `EXA_API_KEY` | Quick search through Exa (`research.provider: "exa"`) | Optional |
| `QUIVERAI_API_KEY` | `illustrate`: text to SVG with Quiver Arrow | Optional, off by default |

Plus: Node 22 or later, `ffmpeg` (for Gemini voices), `ripgrep` (so the voice can search your folders), and Claude
Code or Codex on your PATH.

## What a call costs

| Call | Setup | Paid API total | Per hour | Largest lines |
|---|---|---|---|---|
| Test call 1, 10 min | OpenAI host | $0.84 | $4.93 | the live voice $0.57 |
| Test call 2, 8 min | Gemini host (native, then hybrid) | $0.46 | $3.31 | the live voice $0.25 |
| Test call 3, 24 min | Gemini host, hybrid; Gemini Flash-Lite agent voices | $0.93 | $2.29 | captions $0.43, live voice $0.28, agent speech $0.06 |

Not included: the director and background agents on Claude Code or Codex plans (see above), images, and research.
Telemetry shows the running cost of a call as it happens, per provider.

## The canvas: Marver

[Marver](https://marver.design) (`@marver-design/marver`, Apache-2.0) is the canvas we recommend for agents, and the
one the room is built to drive. It is a `design/` folder in your repo and one command (`npx marver dev`). Every
frame is a real file that your coding agent writes, built from your app's own components; Marver itself ships no AI.
Everything on it can be done by an agent: write frames, pin them to boards, check they render, take screenshots,
and drive the canvas the human is looking at.

| You need | What Marver gives you |
|---|---|
| **Specs** | Content frames (`Doc`, `Md`, `Diagram` for Mermaid, `Chart`) next to the screens, read in focus view. A feature board starts with spec, lo-fi and hi-fi bands |
| **Low-fi wireframes, with a full prototype walkthrough** | Grayscale frames wired with `data-goto` links, walkable end to end in play mode; Marver's own wireframe method ships with it |
| **Hi-fi designs on every device** | Each frame is a real iframe at a real width: mobile, tablet, laptop, big monitor (and TV), switched with the keys 1 to 5. Devices are named in `design/config.ts` |
| **Social media assets (statics, images)** | A frame at the post's own size (add a viewport such as 1080 by 1080), rendered to PNG with `npx marver shot --scale 2` or copied as an image. There is no dedicated social template |
| **Illustrations and icons** | Icons from a real icon set, Phosphor by default. Illustrations as SVG via Quiver AI: the room's `illustrate` action calls Quiver Arrow and the SVG goes into a frame. Marver has no Quiver integration of its own (integration notes: TODO) |
| **Slide decks with divider frames** | A slide is a frame with `slide: true`; a scene is a deck, played in slides mode and exported with `npx marver pdf`. Dividers are slides of their own (Marver's "bookend" layout: cover, section turn, closing) |
| **Full presentations, deck and live prototype together** | The room drives the canvas step by step: a slide, then the real prototype on a phone or a laptop, a click on it, back to the deck. Each line is spoken once the frame is on screen |

Marver 0.48 or later is recommended (0.47 for driving, 0.48 for `check` and slides that settle before the voice
speaks). Marver is young: its own README names the weak spot (boards with many heavy frames can strain the canvas).
How agents make and present each kind of artifact: [skill/agent/making.md](../skill/agent/making.md). How to drive
a canvas live: [skill/agent/marver.md](../skill/agent/marver.md).

## First run

```sh
npm i -g conn-live
conn-live install
conn-live keys                                    # OpenAI, plus Gemini (or ElevenLabs) for agent voices
conn-live doctor --check                          # every row should read ok, or say why it is optional
conn-live new ~/rooms/first --purpose "A first look at Conn Live" --playbook brainstorm
```

Then switch the host to Gemini (copy the `participants` of `docs/samples/gemini-host.config.json`, and put your own
name on the human), start the room and press the orb.
