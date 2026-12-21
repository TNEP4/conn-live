# Conn Live - technical research (multi-agent voice, quick search, runtimes, illustration, images)

Researched 2026-12-07 against official docs and changelogs. Prices are list prices in USD on that date. Anything marked **(inference)** or **(to test)** is not stated by a vendor and should be verified before it becomes a contract decision.

---

## Recommendations

**1. Multi-agent voice: one Realtime session per foreground voice agent, host-led, with a server-side floor manager on the sideband.** A single Realtime session cannot speak in several voices: the voice is locked once the session has emitted audio, and Agents SDK handoffs keep the same live session, model and voice, so both are out for "distinct voices". Run one `gpt-realtime-2.1` session for the host (it keeps the mic, semantic VAD with auto-response and barge-in, and stays the default responder) plus one session per extra foreground agent (each with its own voice, avatar and instructions, `turn_detection.create_response: false`). The server attaches to every session through the Realtime sideband WebSocket (`wss://api.openai.com/v1/realtime?call_id=...`, with the call id taken from the `Location` header of the WebRTC answer). From there it gives the floor (`response.create` on the chosen session) when the host calls a `give_floor(agent, reason)` tool, when the human names an agent, or when the director asks. It cancels whichever session is speaking when the human barges in, and it injects what each agent said into the others as text items (`[Ada said] ...`), so nobody pays audio-in twice. Route the mic per session with `RTCRtpSender.replaceTrack()`: the host always hears it, and a panelist hears it only while it holds the floor. The rest of the time panelists get the human's transcript as text. That one move removes most of the echo risk (agent B's speech leaking into agent A's mic) and saves the most money. Cap it at 3 voices. Realtime bills per response, not per connected minute, so extra sessions cost almost nothing while they wait: **a 60-minute room costs about $4.60 with 1 agent, $5.60 with 2 and $6.40 with 3 on gpt-realtime-2.1** (about $1.70 / $1.90 / $2.10 on gpt-realtime-2.1-mini), as long as prompt caching holds (worked math in section 1). Keep GPT-Live-1.1 (Sept 2026, $0.05 per active minute, full duplex, prompt-generated custom voices, client delegation that fits a Claude or Codex backend) on a spike branch as a candidate *host*. It has no `response.create` or `create_response` switch, so it cannot be floor-managed, and its tools run through a backend hop, which makes it the wrong primitive for panelists.

**2. Quick search: Exa `/search` with `type: "lite"`, top 3 to 5 results, `contents.highlights`, called from the Node server as a voice tool, with the existing `claude -p` job verifying in the background.** Exa documents Lite at about 200 ms and $4 per 1k requests. Independent benchmarks put Exa's fast tiers at 0.47 to 0.50 s p50 and 0.70 to 0.72 s p95 with the best accuracy among sub-second options (AIMultiple, Nov 2026). The voice agent gets a result within one breath and says it with a hedge ("first look says X, checking"). The tool then starts a verify job (the current `ask_director` path, or Exa `deep-lite` at about 4 s) whose result arrives as `[DIRECTOR RESULT jN]` and confirms or corrects the first answer. Streaming doesn't help at this latency (Exa streams only `outputSchema` synthesis and `/answer`). **Privacy:** the query text goes to Exa (a new vendor). Without the Growth plan ($1k/month) there is no zero data retention, so queries may be retained. The no-new-vendor alternative is the OpenAI Responses `web_search` tool ($10 per 1k calls plus model tokens; OpenAI already hears the room). It is a model call wrapped around a search, so expect seconds, not hundreds of milliseconds. OpenAI publishes no figure **(to test)**. Make the provider a config key (`search.quick: "exa" | "openai"`) and default to Exa.

**3. Background runtimes: a `runtime` adapter with three implementations, Claude (today), Codex and Gemini, all spawned with streamed JSONL and read-only sandboxes.** Codex: `codex exec --json --sandbox read-only --skip-git-repo-check --ephemeral -C <cwd> -c approval_policy="never" [-m <model>] [-c web_search="live"] "<prompt>"`. Stdout becomes JSONL (`thread.started`, `turn.started`, `item.started/completed` carrying `command_execution`, `agent_message`, `reasoning`, `file_change`, `mcp_tool_call`, `web_search`, plan items, then `turn.completed` with usage, or `turn.failed` / `error`). `-o <file>` writes the final message, and `--output-schema` forces a JSON result. Add `--ignore-user-config` for a hermetic run, because MCP servers defined in user or project config "can run commands outside the sandbox". Gemini CLI: `gemini -p "<prompt>" --output-format stream-json --approval-mode plan` (plan is its read-only mode). Events are `init`, `message`, `tool_use`, `tool_result`, `error`, `result`, with exit codes 0/1/42/53. It is not installed on this machine, and Google moved unpaid users to "Antigravity CLI" in June 2026, so it comes second. Each adapter maps its events onto the existing tags (READ, GREP, WEB, BASH, MCP, JOB+/=/!). Each session config carries `runtimes_allowed`; a Grok adapter can exist in code but must never appear in a work session's allow-list.

**4. Live illustration: Mermaid converted to Excalidraw for diagrams, Quiver Arrow 2 for real illustrations (as a streamed background job), gpt-image only for photographic stills.** Quiver AI is real and you guessed right: Arrow is its text-to-SVG model family. The current models are `arrow-2` and `arrow-2-telos` (GA since Sept 2026, with Arrow 2.5 in preview). It has a public bearer-key API (`POST https://api.quiver.ai/v1/svgs/generations`), a Node SDK (`@quiverai/sdk` 0.9.6, or the OpenAI SDK pointed at the Quiver base URL) and SSE streaming of `reasoning`, `draft` and `content` events, so the board can show a draft while it renders. Pricing is $4 in / $20 out per 1M tokens (Telos $6 / $30). Quiver's own example usage (1.2k in, 3k to 7.8k out) works out to roughly **$0.07 to $0.16 per SVG** on Arrow 2. Latency is unpublished. A third-party gateway measures about 12 s median and 26 s p99 for Arrow 2, and Telos took a 117 s median on hard benchmark prompts. So it can never sit on the voice turn: the voice agent says "drawing it", and the SVG lands on the board when done. Paid tiers assign you the output. **Training on your inputs and outputs is ON by default ("Improve QuiverAI"); turn it off before any work session, and note that content storage itself is only switchable by contract.** For boxes and arrows, an LLM writing Mermaid takes 1 to 3 s, renders locally for free, and `@excalidraw/mermaid-to-excalidraw` (3.6.0) turns it into native, editable board elements. That is the default "draw this" path.

**5. Reference images: Openverse first, Wikimedia Commons for named things, Unsplash or Pexels for generic photos. Never general web image search for display.** Openverse returns CC-licensed images with `license`, `license_url`, `creator` and a ready-made `attribution` string, and supports a `license_type=commercial` filter. Anonymous use is allowed at 100 requests/min and 1,000/day (verified live). Wikimedia Commons gives license metadata through `prop=imageinfo&iiprop=url|extmetadata`. Unsplash requires hotlinking, attribution and a download-tracking call, and Pexels allows 200 requests/hour and 20k/month with attribution. OpenAI `web_search` image results, Brave image search and Exa `imageLinks` return URLs with **no license metadata**. Bing's image API was retired on 11 Aug 2025. Show every image with its attribution caption, and store a sidecar `.json` with the license next to the artifact.

---

## 1. OpenAI voice: multiple voice agents in one room

### 1.1 What the platform allows (Dec 2026)

| Fact | Evidence |
|---|---|
| `gpt-realtime-2.1` (released 2026-07-06): reasoning speech-to-speech model with tools; 128k context, 32k max output; text $4 / $0.40 cached / $24 out, audio $32 / $0.40 cached / $64 out per 1M tokens | model page, community announcement, pricing page |
| `gpt-realtime-2.1-mini`: text $0.60 / $0.06 / $2.40, audio $10 / $0.30 / $20 | same |
| Audio tokens: user audio is 1 token per 100 ms, assistant audio 1 token per 50 ms. "The entire conversation is sent to the model for each Response," so later turns cost more; caching is best-effort and is broken by changing instructions or tools mid-session | realtime-costs guide |
| Max Realtime session: **60 minutes** | realtime-conversations guide |
| Voice: "Once the model has emitted audio in a session, the `voice` cannot be modified for that session" (it can be set on `response.create` only before the first audio) | realtime-conversations guide |
| Keep VAD but decide when to answer: `turn_detection.create_response: false` and `interrupt_response: false`, then send `response.create` yourself | realtime-conversations / VAD guides |
| Out-of-band responses: `response.create` with `conversation: "none"`, `metadata` to match `response.done`, and an optional custom `input` array (reference items by id, or `[]` for no context) | realtime-conversations guide |
| Inject text: `conversation.item.create` (a message item), optionally followed by `response.create` | realtime-conversations guide |
| Sideband: the WebRTC answer's `Location: /v1/realtime/calls/rtc_...` gives a call id, and the server connects to `wss://api.openai.com/v1/realtime?call_id=...` to observe events and send commands on the same session | voice-server-controls guide |
| Agents SDK handoffs: "the ongoing session is updated with the new agent configuration in place ... the model for that session does not change during a handoff. Voice changes ... only work before the session has produced audio output" | openai-agents-js voice guide |
| Default Realtime rate limits are RPM/TPM based (Build tier 400 RPM / 200k TPM), with no concurrent-session cap documented | model page |

**GPT-Live (new since Sept 2026; relevant, but a different shape):**

| Fact | Evidence |
|---|---|
| `gpt-live-1.1` (`gpt-live-1` deprecated, shuts down 2027-06-01): full-duplex voice model that "separates the voice conversation from the backend that reasons and runs tools". **$0.05/min active, $0.02/min standby, billed per second**; backend model and tools billed separately; rate limit is concurrent sessions (Build tier 50 on gpt-live-1) | pricing page, model pages, launch post |
| OpenAI claims GPT-Live-1 scores 30 percentage points above GPT-Realtime-2.1 on Full Duplex Bench | launch post |
| Delegation: `client` (your own agent receives `session.delegation.created`, which carries **no task text**, so you infer the task from transcripts, then answer with `session.commentary.append` / `session.thinking.append`, at most 500 tokens each) or `responses` (OpenAI runs a Responses model with hosted tools; your function tools come back as `response.event` items). The mode is fixed per session | live-delegation guide |
| Context injection: `session.thinking.append` (silent), `session.commentary.append` (may be said aloud), `session.instructions.append`, all with `delegation_id: null` for session-wide context | live-conversations guide |
| No `response.create` and no turn-detection switch. Exact silence is enforced by "application-controlled playback": "A sideband alone does not control playback". `session.input_audio.mute` mutes the caller's mic, not model output, and "Muting the microphone keeps the session active" (still billed active) | voice-server-controls, realtime-costs guides |
| Voice fixed per session; about 30 built-in voices plus **prompt-to-voice custom voices (free to create, GPT-Live only)** | live-conversations, custom-voices guides |
| Browser connection: the server posts the SDP offer to `POST /v1/live/sessions` with the project key, so there is no ephemeral-key step. A WebRTC session bills 15 s at initialization, credited against duration | voice-webrtc guide |

### 1.2 Several Realtime sessions in one tab

- **WebRTC limits.** Several `RTCPeerConnection`s per page is routine, and each session needs its own ephemeral key from `/v1/realtime/client_secrets` (the existing `mintSession` per agent). The limiting factors are API rate limits and your floor logic, not the browser.
- **Audio mixing.** Each session delivers one remote audio track. Give each its own `<audio>` element (simplest, and the documented path), and tap it with a Web Audio `AnalyserNode` to drive that agent's avatar or orb level. Chromium has a long-standing quirk where a remote WebRTC stream routed *only* through Web Audio can stay silent, so keep the media element attached **(to test)**.
- **Echo: will agent B's TTS reach agent A's mic?** Possibly. Browser echo cancellation reliably references remote WebRTC playout. Chromium's own tracker notes that echo from non-WebRTC output (other render frames, HTMLAudioElement clips, other devices) "will not be canceled", although users report Chrome-wide AEC across tabs since Chrome 106 (Chromium issues 40445233 and 40871060, both secondhand). With laptop speakers, assume leakage is possible. Mitigations, in order:
  1. **Do not send mic audio to sessions that don't hold the floor** (`sender.replaceTrack(null)`, which is instant and needs no renegotiation). The host keeps the mic for barge-in detection.
  2. When the floor manager sees `speech_started` on the host while an agent is speaking, treat it as human only if it is not explained by the agent's own playout (its `output_audio_buffer.started/stopped` window). Optionally require the host's transcript to be non-empty before cancelling.
  3. Headphones remove the problem entirely. Recommend them in the UI.
  4. **Existing risk today:** the director's `say` clips play through an HTMLAudioElement, which is exactly the non-WebRTC case that may not be cancelled, so the realtime mic can hear the director **(to test with speakers)**.
- **Floor and turn control.** Panelists run with `create_response: false`. The floor manager issues `response.create` (optionally with per-response `instructions`, e.g. "Respond as the skeptic, 2 sentences"). Barge-in: on human speech, send `response.cancel` plus `output_audio_buffer.clear` to whichever session is speaking (WebRTC) and truncate its last item. Drive this from the **server sideband**, not the current `/api/rt` relay, which batches events at 250 ms (too slow for floor control) **(inference from server/realtime.mjs and contract)**.
- **Each agent "hears" the room without paying audio-in twice.** After agent X finishes (`response.output_audio_transcript.done`), inject into every other session a `conversation.item.create` text message `[X said] ...`, and the human's final transcript into panelists that didn't get the mic. Text input costs $4 per 1M versus $32 for audio. Injected items aren't billed until that session next responds, and appending at the end preserves the cache prefix.
- **Out-of-band responses** (`conversation: "none"`, `output_modalities: ["text"]`) are useful for "does agent X want the floor?" polls, but each poll re-reads that session's context. A cheap text model on the server (or the host's `give_floor` tool) is a better floor router than N polls per turn **(inference)**.
- **One session, many voices: not possible.** The voice is locked after the first audio. The only single-session variant is "one realtime voice + others spoken by TTS": the server generates a panelist's line with any text model and voices it with `gpt-4o-mini-tts` ($12 per 1M audio tokens, about $0.014/min if TTS audio tokenizes at 20/s like Realtime output **(inference)**). That is cheapest and runtime-agnostic, but adds 1 to 2 s per panelist turn, and the voice isn't speech-to-speech. It is the existing director-`say` pattern generalised, and a good fallback for a 4th+ voice.
- **Agents SDK handoff pattern:** good for switching *roles* in one voice (e.g. interviewer to note-taker), useless for distinct voices.

### 1.3 Architecture options

| Option | Distinct voices | Turn control | Latency per agent turn | Cost scaling | Verdict |
|---|---|---|---|---|---|
| **A. One Realtime session per foreground agent + server floor manager (host-led)** | yes | full (`response.create`, cancel) | native (about 0.5 to 1 s) | per response; idle sessions nearly free | **Recommended** |
| B. One Realtime host + panelists as text LLMs voiced by TTS | yes (TTS voices) | full (server owns playback) | +1 to 2 s for panelists | cheapest | Fallback, and the path for a 4th+ voice |
| C. One session, switch voice mid-session | no (locked after first audio) | - | - | - | Not possible |
| D. Agents SDK handoffs | no | SDK-managed | native | one session | Roles only |
| E. One GPT-Live session per agent | yes (incl. custom voices) | instructions and playback muting only | native, best turn-taking | $3/h per active session | Spike it as the *host* only |

### 1.4 Cost math, 60-minute room

**Realtime model assumptions** (cost tracks talk time and number of responses, not number of sessions): the human speaks 25 min, agents speak 20 min in total, 120 responses, 4k tokens of instructions and tools, 15k tokens of injected text and tool output over the hour, 10k text output tokens (transcripts plus light reasoning). Context grows linearly. Each new token is billed uncached once and then read from cache on later turns. Busier rooms are modeled too, because more agents mean more talking: 2 agents means 28 min of agent speech and 180 responses, 3 agents means 34 min and 220 responses. Script: one session model per agent, with the host hearing audio and panelists getting transcripts.

| Agents | gpt-realtime-2.1, same talk time | gpt-realtime-2.1, busier room | gpt-realtime-2.1-mini, busier room |
|---|---|---|---|
| 1 | **$4.58** | $4.58 | $1.68 |
| 2 | $4.08 | **$5.60** | $1.90 |
| 3 | $3.95 | **$6.41** | $2.08 |

For 1 agent the breakdown is: audio out $1.54, audio in (uncached) $1.25, cached audio re-reads $0.93, cached text re-reads $0.55, text out $0.24, uncached text $0.08. Sending the mic to all sessions instead of the host only adds about $0.5 to $0.8/h at 2 to 3 agents. **Caching is the whole game:** the same single-agent hour with zero cache hits is about **$83**, so never change instructions or tools mid-session (inject context as items instead), and keep the history append-only. Captions add `gpt-transcribe` at $0.0045/min (about $0.27/h). Note: `server/realtime.mjs` PRICES uses `text_out: 16` for the full tier, but gpt-realtime-2.1 bills $24 (16 was gpt-realtime and 1.5), so the in-app cost estimate runs slightly low.

**GPT-Live comparison** (voice only; backend extra): 1 agent $3.00; 2 agents $6.00 if both stay active, or $4.20 if the idle one sits in standby; 3 agents $9.00 or $5.40. Whether a mic-muted session reliably drops to standby and can be woken by a `commentary.append` is undocumented **(to test)**.

**Option B add-on:** each 10 min of TTS panelist speech is about $0.15 of TTS plus the text model's tokens.

---

## 2. Quick search for the voice agent

| Option | Latency (evidence) | Price | Streaming | Query goes to |
|---|---|---|---|---|
| **Exa `/search` `type: "lite"`** | about 200 ms (Exa docs). Benchmarks of Exa Instant/Fast: 0.47 to 0.50 s p50, 0.70 to 0.72 s p95, 79 to 83% accuracy (AIMultiple, Nov 2026); 361 to 398 ms p50 (Parallel-run benchmarks, competitor-published) | $4 / 1k requests (up to 10 results); contents $1 / 1k pages per type (Exa's voice guide says highlights add no cost; check the bill) | not for plain search (`stream` only with `outputSchema`) | Exa; ZDR only on Growth ($1k/mo) or Enterprise |
| Exa `/answer` (`model: exa-fast`) | not published | $5 / 1k | yes (SSE) | Exa |
| Exa `deep-lite` (for verification) | about 4 s | $12 / 1k | via outputSchema | Exa |
| OpenAI Responses + `web_search` (small model, `search_context_size: "low"`, `reasoning.effort: "low"`) | not published; a model call plus search, so seconds **(inference)**. Parallel's benchmark excluded it because "single search-call latency wasn't available" | $10 / 1k calls + search content tokens at model rates (e.g. gpt-6-luna $0.10 / $0.50 per 1M) | yes (Responses streaming) | OpenAI (already in the loop) |
| Perplexity Search API (fast) | 0.18 s p50 (AIMultiple) but 71.6% accuracy | $1 / 1k (fast), $5 / 1k standard | - | Perplexity; no retention statement on the pricing page |
| Brave Search / LLM Context | about 0.95 to 0.99 s p50 (AIMultiple); 430 to 630 ms elsewhere | $5 / 1k; Answers $4 / 1k + $5 / 1M tokens | Answers: yes | Brave; "architectural ZDR, queries never leave Brave" |
| Parallel Search | 216 to 348 ms p50 (Parallel's own benchmarks) | from $1 / 1k | - | Parallel; ZDR needs a signed Scale agreement |

**Design.** Add the voice tool `quick_search(query)`: Exa lite, `numResults: 5`, `contents: { highlights: { maxCharacters: 600 } }`, timeout 1.5 s. It returns `{results:[{title,url,highlight,published}], verify_job}` and starts a background verify job automatically. The voice prompt says: speak the quick answer as provisional, and when `[DIRECTOR RESULT jN]` arrives, confirm or correct in one line. Log the query as `WEB` with `src: voice`.

**Privacy.** Quick search sends whatever the voice agent puts in the query string to the search vendor. For work rooms, (a) keep queries to public facts by instruction, (b) prefer OpenAI `web_search` when the session config sets `search.no_new_vendors: true`, and (c) Exa without ZDR may retain query text.

---

## 3. Background agent runtimes

### 3.1 Claude Code (current)

`claude -p <prompt> --output-format stream-json --verbose --permission-mode dontAsk --allowedTools ... --disallowedTools Write Edit ... --add-dir ...` (see `server/jobs.mjs`). The local CLI (2.1.337) also offers `--input-format stream-json` (a long-lived job you can feed follow-ups), `--include-partial-messages`, `--resume`, and `--bare`.

### 3.2 Codex CLI (installed: codex-cli 0.174.0)

- **Invocation:** `codex exec [OPTIONS] [PROMPT]`, or `-` / stdin for the prompt. Without `--json`, progress goes to stderr and only the final message to stdout.
- **Streamed events:** `--json` turns stdout into JSONL. Event types are `thread.started`, `turn.started`, `turn.completed` (with `usage`: input, cached input, output and reasoning tokens), `turn.failed`, `item.*` and `error`. Item types are agent messages, reasoning, command executions, file changes, MCP tool calls, web searches and plan updates.
- **Final result:** `-o/--output-last-message <file>`. `--output-schema <schema.json>` forces structured JSON.
- **Read-only:** "By default, `codex exec` runs in a read-only sandbox". Pass `--sandbox read-only` explicitly anyway. Modes are `read-only`, `workspace-write` and `danger-full-access`. `--full-auto` is gone. Set `-c approval_policy="never"` so a job never stalls on a prompt.
- **Web search:** the config key `web_search` is `disabled | cached | indexed | live`, default `cached` (an OpenAI-maintained index, no external access). Use `-c web_search="live"` for live retrieval.
- **Hermetic runs:** `--ephemeral` (no rollout files), `--ignore-user-config` (skip `~/.codex/config.toml`, so no personal MCP servers), `--ignore-rules`, `--skip-git-repo-check` (Codex otherwise refuses to run outside a git repo), `-C <dir>`. Caveat from the docs: project-defined MCP servers load only for trusted projects and "can run commands outside the sandbox", so never pass `--trust` for jobs.
- **Auth:** reuses the saved CLI login, or `CODEX_API_KEY` set inline per invocation.
- **Alternative:** `@openai/codex-sdk` (0.174.0) with `startThread()/run()` and streamed runs. The server is zero-deps, so spawning the CLI matches the current design.

Event mapping: `command_execution` to BASH (or GREP/READ by command prefix), `web_search` to WEB, `mcp_tool_call` to MCP, `agent_message` (last) to the result, `file_change` to `JOB!` (it should never happen in read-only; abort), `turn.failed`/`error` to `JOB!`.

### 3.3 Gemini CLI (not installed)

`gemini -p "<prompt>" --output-format stream-json` (JSONL events: `init`, `message`, `tool_use`, `tool_result`, `error`, `result`; exit codes 0 success, 1 error, 42 input error, 53 turn limit). Read-only is `--approval-mode plan` ("a read-only setting that limits the agent to a subset of its tools"; it can write only its own plan files). Caveat on the docs site: unpaid tier and Google One users were moved to Antigravity CLI on 2026-06-18, and Gemini CLI is "not optimized for Gemini 4 Neon". Worth an adapter, not a priority.

### 3.4 Adapter shape

```
runtime = { id, available(): bool, spawn({prompt, cwd, readDirs, model, web}) -> child,
            parse(line) -> {kind: "step"|"text"|"result"|"usage"|"error", tool?, label?, text?} }
session config: brain.runtime (default "claude"), brain.runtimes_allowed: ["claude","codex","gemini"]
```

Each background agent gets `{runtime, role, angle, model}`. Grok can be implemented as an adapter for personal use, but the server should refuse any runtime that isn't in `runtimes_allowed`, and work-session templates should never list it.

---

## 4. Live illustration

### 4.1 Quiver AI (Arrow)

- **What it is:** QuiverAI's Arrow models generate, vectorize, edit and animate **SVG** ("vectors should be intentionally crafted through code"). Current GA models are `arrow-2` ("our fastest model") and `arrow-2-telos` (higher fidelity, 1.05M context), released 2026-09-07. Arrow 2.5 appears in preview for eligible organizations. Arrow 1.1 is still listed on Replicate and Vercel AI Gateway.
- **API:** base `https://api.quiver.ai/v1`, bearer project key. Endpoints: `POST /v1/svgs/generations` (text to SVG, up to 14 reference images, `n` 1 to 16, `instructions`, `temperature` etc. for Arrow 2 only), `/vectorizations`, `/edits`, `/animations`, plus an Open Responses-compatible `/v1/responses` for tool loops. `stream: true` emits SSE `reasoning`, `draft` and `content` events (show the draft on the board, but persist only `content`). There is also a remote MCP server and a CLI.
- **Node:** `npm i @quiverai/sdk`, then `new QuiverAI({ bearerAuth: process.env.QUIVERAI_API_KEY }).createSVGs.generateSVG({ generateSVGRequest: { model: "arrow-2", prompt } })`. Or skip the SDK and `fetch` with SSE parsing, which fits the zero-deps server.
- **Pricing:** prepaid, minimum $10, with a $1 hold per request. Arrow 2 costs $4 in / $0.40 cached / $5 cache write / $20 out per 1M tokens; Telos is 1.5x. Example usage from Quiver's docs is 1,200 in and 3,000 to 7,800 out, about $0.07 to $0.16 per SVG on Arrow 2 **(inference from their example)**. One benchmark measured Telos at $0.33 per rendered SVG on complex prompts.
- **Latency:** not published (the launch post's "massive leap in speed" section has no numbers). Third-party figures: Arrow 2 completes in 12.0 to 12.6 s median and 26 s p99 on the Moduck gateway; Telos took a 117 s median on Datapoint's 400-prompt benchmark. Treat it as a 10 to 30 s background job.
- **Output and quality:** clean SVG (`image/svg+xml`). Quiver models top Rapidata's human-preference SVG leaderboard (Elo about 1508 / 1495 versus GPT-6 Astra at 1409, Sept 2026), but sit mid-pack on Datapoint's benchmark.
- **License and data:** Quiver "disclaims ownership of your Generated User Content" and assigns its rights to you. The free tier is limited to personal, non-commercial use. Quiver takes a broad license to User Content (prompts and uploads) to "develop, and improve the Service". **The API's "Improve QuiverAI" setting (training on inference inputs and outputs) starts ON for new organizations**: an Owner can turn it off, but customer-content storage can only be disabled by contract.

### 4.2 Alternatives

| Path | Latency | Cost | Output | Fit |
|---|---|---|---|---|
| **LLM writes Mermaid, rendered locally (`mermaid` 12.4.1), optionally converted to Excalidraw (`@excalidraw/mermaid-to-excalidraw` 3.6.0)** | LLM 1 to 3 s; render in ms | text tokens only | native, editable board elements | **Default for diagrams, flows, mind maps** |
| LLM writes Excalidraw element JSON directly | 3 to 15 s (verbose JSON) | text tokens | native elements | Free-form layouts; more error-prone than Mermaid |
| **Quiver Arrow 2** (streamed) | about 12 s median | about $0.07 to $0.16 | SVG | **Real illustrations, icons, logos** |
| General LLM writes SVG | Claude Opus 5.5: 21 s median, $0.051 per SVG; GPT-6 Luna: 49 s, $0.003 (Datapoint benchmark) | tokens | SVG | Cheap fallback; worse taste |
| `gpt-image-2.6` Flare / Sunburst with `output_format: "svg"` (Image API) | not published | image model reference image + authoring tokens | static SVG | Alternative SVG source; needs project access |
| `gpt-image-2` / 2.5 / 2.6 raster | not published; `partial_images` streams 0 to 3 previews (+100 tokens each); `jpeg` is faster than `png` | gpt-image-2 1024x1024: low $0.006, medium $0.053, high $0.211 | PNG/JPEG/WebP | Photographic or painterly stills only |

Flow: the voice tool `draw(kind, brief)`. `kind=diagram` takes the Mermaid path inline. `kind=illustration` starts a background illustration job (Quiver), shows a placeholder card on the board, swaps in `draft`s as they stream, and announces "it's up" when `content` lands.

---

## 5. Real reference images on screen

| Source | License data | Access | Limits |
|---|---|---|---|
| **Openverse API** (`GET https://api.openverse.org/v1/images/?q=...&license_type=commercial`) | `license`, `license_version`, `license_url`, `creator`, `foreign_landing_url`, ready-made `attribution` sentence; CC and public-domain only | anonymous OK; register for more | anonymous 100/min burst, 1,000/day (response headers, verified 2026-12-07) |
| **Wikimedia Commons** (`action=query&prop=imageinfo&iiprop=url\|extmetadata&iiurlwidth=800&iiextmetadatafilter=LicenseShortName\|Artist\|LicenseUrl`) | per-file license and artist | anonymous; send a descriptive User-Agent (API etiquette) | extmetadata is expensive; request a few at a time |
| **Unsplash API** | Unsplash license (free use) | key | must hotlink `photo.urls`, hit `download_location` on use, credit photographer + Unsplash |
| **Pexels API** | Pexels license | key | 200/hour, 20k/month; link back + credit |
| OpenAI `web_search` with `search_content_types: ["image"]` | none (`image_url`, `source_website_url`, `thumbnail_url`) | already in stack | good for "find what X looks like"; show as a link, not an asset |
| Brave image search / Exa `imageLinks` | none | key | same caveat |
| Bing Image Search API | - | **retired 2025-08-11** | - |

Recommendation: the voice tool `show_image(query, purpose)` tries Openverse (commercial filter), then Wikimedia for proper nouns, then Unsplash/Pexels for generic photos. It writes `artifacts/<slug>.url` plus `<slug>.license.json` and renders a caption with the attribution. Unlicensed web results may appear only as a link card to the source page.

---

## Sources

**OpenAI**
- gpt-realtime-2.1 model page: https://developers.openai.com/api/docs/models/gpt-realtime-2.1
- gpt-realtime-2.1-mini model page: https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini
- Announcement thread (2026-07-06): https://community.openai.com/t/new-realtime-models-on-the-api-gpt-realtime-2-1-and-gpt-realtime-2-1-mini/1385896
- Pricing: https://developers.openai.com/api/docs/pricing
- Realtime costs: https://developers.openai.com/api/docs/guides/realtime-costs
- Voice cost optimization: https://developers.openai.com/api/docs/guides/voice-latency-cost
- Realtime conversations (voice lock, 60 min cap, create_response, out-of-band): https://developers.openai.com/api/docs/guides/realtime-conversations
- VAD: https://developers.openai.com/api/docs/guides/realtime-vad
- Server-side controls / sideband: https://developers.openai.com/api/docs/guides/voice-server-controls
- WebRTC (GPT-Live and Realtime): https://developers.openai.com/api/docs/guides/voice-webrtc
- Voice agents architecture: https://developers.openai.com/api/docs/guides/voice-agents
- GPT-Live getting started: https://developers.openai.com/api/docs/guides/live
- Managing GPT-Live sessions: https://developers.openai.com/api/docs/guides/live-conversations
- GPT-Live delegation: https://developers.openai.com/api/docs/guides/live-delegation
- GPT-Live prompting: https://developers.openai.com/api/docs/guides/live-prompting
- GPT-Live client delegation lesson: https://developers.openai.com/api/training/gpt-live/7-client-delegation
- gpt-live-1 model page: https://developers.openai.com/api/docs/models/gpt-live-1
- gpt-live-1.1 model page: https://developers.openai.com/api/docs/models/gpt-live-1.1
- Introducing GPT-Live-1 in the API: https://openai.com/index/introducing-gpt-live-1-in-the-api/
- Custom voices: https://developers.openai.com/api/docs/guides/custom-voices
- Text to speech: https://developers.openai.com/api/docs/guides/text-to-speech
- Agents SDK voice agents (handoffs): https://openai.github.io/openai-agents-js/guides/voice-agents/build/ (source: https://github.com/openai/openai-agents-js/blob/main/docs/src/content/docs/guides/voice-agents/build.mdx)
- Web search tool: https://developers.openai.com/api/docs/guides/tools-web-search
- Image generation (SVG output, costs): https://developers.openai.com/api/docs/guides/image-generation

**Browser echo cancellation**
- Chromium: Cancel echo from non-WebRTC output streams: https://issues.chromium.org/issues/40445233
- Chromium: Chrome-wide echoCancellation constraint request: https://issues.chromium.org/issues/40871060

**Search**
- Exa pricing: https://exa.ai/pricing
- Exa search reference: https://docs.exa.ai/reference/search
- Exa answer reference: https://docs.exa.ai/reference/answer
- Exa voice agent example: https://exa.ai/docs/examples/voice-agent
- Exa fastest search API post: https://exa.ai/blog/fastest-search-api
- Exa ZDR: https://exa.ai/docs/admin/security/zero-data-retention
- AIMultiple agentic search benchmark (Nov 2026): https://aimultiple.com/ai-web-search
- Parallel search benchmarks (competitor-published): https://parallel.ai/articles/best-web-search-api
- Parallel pricing: https://parallel.ai/pricing
- Brave Search API: https://brave.com/search/api/
- Perplexity pricing: https://docs.perplexity.ai/getting-started/pricing

**Agent runtimes**
- Codex non-interactive mode: https://learn.chatgpt.com/docs/non-interactive-mode
- Codex sandboxing: https://learn.chatgpt.com/docs/sandboxing
- Codex config reference (web_search modes): https://learn.chatgpt.com/docs/config-file/config-reference
- Codex SDK: https://learn.chatgpt.com/docs/codex-sdk
- Local: `codex exec --help` (codex-cli 0.174.0), `claude --help` (2.1.337)
- Gemini CLI headless: https://geminicli.com/docs/cli/headless/
- Gemini CLI plan mode: https://geminicli.com/docs/cli/plan-mode/ and https://developers.googleblog.com/en/plan-mode-now-available-in-gemini-cli/

**Illustration**
- QuiverAI API reference / full docs: https://docs.quiver.ai/llms-full.txt
- QuiverAI text to SVG: https://docs.quiver.ai/developers/models/text-to-svg
- QuiverAI models: https://docs.quiver.ai/developers/models
- QuiverAI pricing: https://docs.quiver.ai/developers/pricing
- QuiverAI data controls: https://docs.quiver.ai/developers/platform/data-controls
- QuiverAI terms: https://quiver.ai/terms
- Introducing Arrow 2: https://quiver.ai/blog/introducing-arrow-2-0
- Moduck Arrow 2 latency: https://moduck.ai/models/c/quiverai/arrow-2
- Datapoint SVG benchmark (cost, latency per model): https://huggingface.co/datasets/datapointai/text-to-svg-human-preferences-352k
- Rapidata leaderboard as reported: https://openclips.ai/blog/what-is-quiver-arrow-2/
- Vercel AI Gateway QuiverAI: https://vercel.com/ai-gateway/models/providers/quiverai
- npm: @quiverai/sdk, @excalidraw/mermaid-to-excalidraw, mermaid (registry.npmjs.org, checked 2026-12-07)

**Images**
- Openverse API: https://api.openverse.org/v1/
- MediaWiki imageinfo: https://www.mediawiki.org/wiki/API:Imageinfo
- Unsplash API guidelines: https://help.unsplash.com/en/articles/2511245-unsplash-api-guidelines
- Pexels API: https://www.pexels.com/api/documentation/
- Bing Search API retirement: https://learn.microsoft.com/en-us/lifecycle/announcements/bing-search-api-retirement
