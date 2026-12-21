// The room's voices. One realtime session per voice participant in the roster (decision 13: more than one is
// experimental; one voice is the default and behaves exactly as v1): the host has the mic and auto-responds,
// the others are recvonly and speak only on a floor grant. Everything that starts speech goes through the
// scheduler; everything injected goes through each session's ordered dispatcher.
// One connection generation per voice session: teardown bumps it, connect re-checks it after every await, and
// events from sessions that are no longer registered are ignored.
import { api, doAction, HttpError, setLease } from "../api";
import { audioCtx, routeDirectorAudio, setSink, analyseStream } from "../audio";
import { claim, onTakeoverRequest, relinquish, TAB_ID } from "../control";
import { micError, refusedFor, setOnVisible, unlockAudio } from "../mobile";
import { getIds, nameOf, participantConfig } from "../roster";
import { captionTurn, getState, setState, subscribe, type CaptionTurn } from "../store";
import { learnRate, rateOf, revealed } from "../caption-pace.ts";
import type { FloorMsg, FloorState, InjectMsg, RoomStatus } from "../types";
import { showToast } from "../toast";
import { micKind } from "./handover";
import { Inbox, PATIENCE_BY_EAGERNESS, RefreshGate, gateOf, hostJoinPlan, readBackOf, refreshUpdate, takesSay, thinkingAfter, transcriptionUpdate, turnTakingDue, turnTakingOf } from "./logic";
import * as scheduler from "./scheduler";
import { VoiceSession, type RtEvent } from "./session";
import * as liveCaptions from "./captions";
import { muteByHuman } from "../ui";
import { replyUsd } from "./gemini";
import { UNMUTE_FLOOR_MS, unmuteSettled } from "../mic-status.ts";
import { setRoomQuiet } from "./gemini-conn";

// B277 review: a Gemini session is renewed whole only when the whole room is quiet (its deadline aside)
setRoomQuiet(() => scheduler.roomQuiet());

let mic: MediaStream | null = null;
let gen = 0;
let endTimer: ReturnType<typeof setTimeout> | undefined;
// The realtime API ends a session after 60 minutes. The room renews it silently before then (at a quiet moment), and
// if the cap hits anyway it reconnects on its own; a renewed voice gets the recent conversation from the server.
const RENEW_MS = Number(globalThis.localStorage?.getItem("fermi.renewMs")) || 54 * 60_000;
const RENEW_HARD_MS = RENEW_MS + 4 * 60_000; // past this, renew even mid-turn rather than hit the cap
let renewTimer: ReturnType<typeof setTimeout> | undefined;
let liveSince = 0;
let renewing = false;
const FLUSH_MAX_MS = 1000;
let untold: string[] = []; // what the human said just before it, not yet on the record the new one read
let carry: ReturnType<typeof scheduler.owedTurn> = null; // an answer the session before this one still owed
let owedAtLoss: ReturnType<typeof scheduler.unheardReply> = null; // B277: the session ended with a reply asked for and not heard: the new one owes it (with the question's words)
let autoResume = false;
let speechStoppedAt = 0;
let speechStartedAt = 0;
let awaitingFirstAudio = false;
/** B174: when each reply's audio started playing (its caption's clock), by response id, until it stops. Keyed by the
 *  reply, not the voice: a new reply's words can come while the last one's audio still drains (review S14) */
const audioFrom = new Map<string, number>();
/** B174 review: the reply an audio buffer event is about (the provider names it; else the voice's reply in flight) */
const respOf = (s: VoiceSession, ev: RtEvent): string | undefined => ev.response_id || (s as { resp?: { active?: { id?: string } | null } }).resp?.active?.id || undefined;
/** a paced line that belongs to this reply (or, when the reply is not known, to this voice) */
const ofReply = (t: CaptionTurn, who: string, resp: string | undefined) => t.who === who && !!t.pace && (resp === undefined || t.pace.resp === undefined || t.pace.resp === resp);
/** B174 review: playback can no longer happen (a reply cancelled before its audio, the connection gone): its line keeps
 *  the words already heard, the rest never shows, and the clocks go. `resp`: only that reply's line. `keepClips`
 *  (B288): a renewal of the voice: agent clips (their captions are `say-...`) play on, so their lines stay as they are */
function retireCaptions(who?: string, resp?: string, keepClips = false) {
  const now = Date.now();
  if (resp) audioFrom.delete(resp);
  else audioFrom.clear();
  setState((st) => ({
    turns: st.turns.map((t) => {
      if (!t.pace || t.pace.over || (who && !ofReply(t, who, resp)) || (keepClips && t.id.startsWith("say-"))) return t;
      const heard = t.pace.at === undefined && !t.pace.pos ? "" : t.text.slice(0, revealed(t.text, t.pace, now, rateOf(t.who))).trimEnd();
      return { ...t, text: heard, done: true, pace: { ...t.pace, over: true, cut: true } };
    }),
  }));
}
/** Audio the human hears began: the turn's round trip (once), and the orb stops thinking. */
function firstAudio() {
  if (awaitingFirstAudio && speechStoppedAt) {
    const ms = performance.now() - speechStoppedAt;
    setState((st) => ({ rtt: [...st.rtt.slice(-30), ms] }));
  }
  awaitingFirstAudio = false;
  setState({ thinking: false });
}

export const connected = () => !!scheduler.hostId() && [...scheduler.sessions.values()].some((s) => s.host && s.open);
export const transcriptionEnabled = () => getState().config.transcription?.enabled !== false;

/* ------------------------------------------------------------------ forwarding to /api/rt */

// Skip the firehose; send floor-relevant events at once, the rest batched (max one POST per 250 ms per session).
// A batch stays queued until the server accepts it (it dedupes by event_id, so a retry is safe); a 409 means
// another tab holds the lease: this tab hangs up and watches.
const SKIP = /\.delta$|^rate_limits|^input_audio_buffer\.(append|cleared|committed)|^conversation\.item\.done$|^response\.(output_item|content_part|output_text|function_call_arguments)/;
/** item.created / item.added go to the server slimmed: it only needs the item id to mark an inject delivered */
const ITEM_ACK = /^conversation\.item\.(added|created)$/;
// response.created and audio start too: the feed's timings (steer to speech) are then true to within a POST
const URGENT = /^(response\.(done|created)|input_audio_buffer\.speech_started|output_audio_buffer\.(started|stopped)|conn\.)/;
const outbox = new Map<string, { evs: RtEvent[]; busy: boolean }>();
async function flush(id: string) {
  const box = outbox.get(id);
  if (!box || box.busy || !box.evs.length) return;
  const batch = box.evs.slice(0, 200);
  box.busy = true;
  try {
    await api.rt(batch, id);
    box.evs.splice(0, batch.length);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 0;
    if (status === 409) {
      outbox.clear();
      return leaseLost();
    }
    if (status >= 400 && status < 500) box.evs.splice(0, batch.length); // refused for good: retrying cannot help
    else if (box.evs.length > 5000) box.evs.splice(0, box.evs.length - 5000);
  } finally {
    box.busy = false;
  }
}
setInterval(() => outbox.forEach((_, id) => void flush(id)), 250);
/** Everything this session forwarded so far reaches the server before what comes next (a tool call reads the human's
 *  last words: their transcript must not trail behind it in the 250 ms batch). */
async function flushNow(id: string) {
  for (let i = 0; i < 8 && outbox.get(id)?.busy; i++) await new Promise((r) => setTimeout(r, 40));
  await flush(id);
}
async function flushAll(id: string) {
  for (let i = 0; i < 10 && outbox.get(id)?.evs.length; i++) await flushNow(id); // a batch is 200 at most
}
scheduler.setBeforeTool((s) => flushNow(s.id));
scheduler.setSynth((s, ev) => onEvent(s, ev));
scheduler.onHeard(() => firstAudio()); // B118: a muted reply unmuted while it plays is its first audio
// B124: a stop nobody answers: no round trip to measure, and nothing to think about
// (after the event being handled, which may be the speech_stopped that sets thinking: the scheduler sees it first)
scheduler.onSpokenStop(() => queueMicrotask(() => { awaitingFirstAudio = false; setState({ thinking: false }); }));
// the scheduler's own telemetry (pre-emptions, steers landing, holds, director clips) rides in order with the session's
scheduler.setReporter((s, ev) => {
  const id = s?.id ?? scheduler.hostId();
  if (id) forward(id, ev as RtEvent);
  // B213: a Gemini host learns what the app decided about a turn (an unanswered one stops taking the mic)
  const h = id ? scheduler.sessions.get(id) : undefined;
  if (h?.gemini && /^conn\.(turn|quiet)$/.test((ev as RtEvent).type)) h.send(ev as RtEvent);
});
// a long turn's words so far, for the director's feed (captions-plan.ts)
liveCaptions.setPartialSink((p) => {
  const id = scheduler.hostId();
  if (id) forward(id, { type: "conn.partial", event_id: `partial_${p.item_id}_${p.ms}`, ...p } as RtEvent);
});
// director clip fates: sent at once and on their own (a tab that just lost the lease still reports clips it cut or
// dropped; the server accepts that for clips it issued), in order, retried briefly on a network error
let clipChain: Promise<unknown> = Promise.resolve();
scheduler.setClipSink((ev, participant) => {
  const who = participant ?? getIds().host;
  clipChain = clipChain.then(async () => {
    for (let i = 0; i < 3; i++) {
      try {
        return await api.rt([ev], who);
      } catch (e) {
        if (e instanceof HttpError && e.status >= 400 && e.status < 500) return; // refused for good
        await new Promise((r) => setTimeout(r, 300 * (i + 1)));
      }
    }
  });
});
function forward(id: string, ev: RtEvent) {
  if (SKIP.test(ev.type) || ev.type.startsWith("fermi.")) return;
  const box = outbox.get(id) ?? outbox.set(id, { evs: [], busy: false }).get(id)!;
  if (ITEM_ACK.test(ev.type)) {
    const item = (ev as { item?: { id?: string; type?: string; role?: string } }).item;
    box.evs.push({ type: ev.type, event_id: (ev as { event_id?: string }).event_id, item: { id: item?.id, type: item?.type, role: item?.role } } as RtEvent);
  } else box.evs.push(ev);
  if (URGENT.test(ev.type)) void flush(id);
}

/* ------------------------------------------------------------------ events -> captions, usage, state */

const TURN_EVENT = /^(input_audio_buffer\.(speech_stopped|committed)|conversation\.item\.input_audio_transcription\.)/;
const strays = new Set<string>(); // provider items that closed only the silence after a turn we had taken
function onEvent(s: VoiceSession, ev: RtEvent) {
  if (scheduler.sessions.get(s.id) !== s) return; // an obsolete session
  // B96: the app closes turns itself. The provider refusing our commit because it had just closed the turn too changes
  // nothing; its events carry the id of the turn we know (one we opened ourselves has ours), and its late end of a turn we
  // had taken is nobody's, unless words turn up in it after all
  if (ev.type === "error" && String(ev.error?.event_id || "").startsWith("take_")) return scheduler.commitRefused(String(ev.error.event_id));
  if (s.host && !s.thin && ev.by !== "app" && TURN_EVENT.test(ev.type)) {
    if (ev.type === "input_audio_buffer.speech_stopped" && scheduler.tookTurn(ev.item_id)) return;
    const id = scheduler.turnIdOf(ev.type, ev.item_id);
    if (ev.type === "input_audio_buffer.speech_stopped" && id && scheduler.tookTurn(id)) return; // crossed our own end of it
    if (id === null) return void strays.add(ev.item_id);
    if (id !== ev.item_id) ev = { ...ev, item_id: id };
    else if (strays.has(id) && ev.type.endsWith(".completed")) {
      strays.delete(id);
      if (!String(ev.transcript || "").trim()) return forward(s.id, { ...ev, stray: true }); // billed, and nothing else
      // words after all: the human's, on the record as they are. The microphone's events are not played again for them:
      // that would cut the answer now playing, or a turn they have begun since; hearFinal sees to their answer
    } else if (strays.has(id)) return;
  }
  // an empty transcript of a turn the live captions did hear: their words go on the record instead of nothing
  if (s.host && ev.type === "conversation.item.input_audio_transcription.completed" && !String(ev.transcript || "").trim()) {
    const words = scheduler.wordsFor(ev.item_id);
    if (words) ev = { ...ev, transcript: words, from_captions: true };
  }
  // B124: a turn whose transcription failed may be a stop the captions heard: it is decided on their words
  if (s.host && ev.type === "conversation.item.input_audio_transcription.failed") scheduler.transcriptFailed(ev.item_id);
  // an agent's own line heard back through the speakers is not a human turn: it never reaches the record (B93)
  if (s.host && ev.type === "conversation.item.input_audio_transcription.completed") {
    const heard = scheduler.hearFinal(ev.item_id, ev.transcript);
    if (s.gemini && (heard === "echo" || heard === "unsure")) s.send({ type: "conn.heard", item_id: ev.item_id, verdict: heard }); // B213: never sent as his
    if (heard === "echo") {
      forward(s.id, { ...ev, transcript: "" }); // its cost is real, its words are not a turn
      return liveCaptions.turnDone(ev.item_id);
    }
    if (heard === "unsure") ev = { ...ev, unsure: true }; // on the record, but no agent is given it as a task
  }
  forward(s.id, ev);
  // the host's gate is the server's floor as this tab last heard it (pushes and snapshots reach observers too),
  // set before the scheduler pumps and before any greeting
  const join = s.host && ev.type === "fermi.open" ? hostJoinPlan(floorNow, permitUntil, Date.now()) : null;
  if (join) scheduler.syncFloor(join.gate);
  scheduler.onEvent(s, ev);
  const humanId = getIds().human;
  switch (ev.type) {
    case "fermi.open":
      inbox.opened(s.id);
      // B213: a native Gemini host learns whose floor it is before it answers anything (replies are dropped until then)
      if (s.gemini) s.send({ type: "conn.gate", open: s.autoResponse });
      // anything injected while this voice was away goes in first (the greet waits for the acks)
      deliver();
      if (s.host) {
        const renewed = renewing;
        renewing = false;
        setState((st) => ({ conn: "live", connError: undefined, startedAt: st.startedAt ?? Date.now() }));
        // a renewal carries on without a greeting; a gated host (quiet, or another holds the floor) does not greet
        if (!renewed && join?.greet) scheduler.request(s.id, "greet", { unsolicited: false });
        if (renewed && untold.length) void s.inject("untold", { type: "message", role: "system", content: [{ type: "input_text", text: `[ROOM] ${nameOf(humanId)} said just before the connection was renewed: ${untold.join(" ")}` }] });
        untold = [];
        if (renewed && carry) scheduler.carryOwed(carry.open);
        carry = null;
        void refreshInstructions(); // anything that changed between the mint and now
        liveSince = Date.now();
        clearTimeout(renewTimer);
        renewTimer = setTimeout(tryRenew, RENEW_MS);
        liveCaptions.attach(mic); // the captions session follows the host's mic (and its renewals)
      }
      break;
    case "fermi.settled":
      if (ev.key.startsWith("inj:")) onSettled(s, ev.key.slice(4), ev.outcome);
      break;
    case "fermi.closed":
    case "fermi.lost":
      // the host's connection is the room's: hang up everything (mic included) and offer a resume
      if (s.host) {
        const renewal = (autoResume || renewing) && !getState().ended;
        retireCaptions(undefined, undefined, renewal); // B174 review: whatever was playing on it stopped with it (B288: agent clips play on)
        if (renewal) {
          autoResume = false;
          void renew();
          break;
        }
        teardown();
        setState({ conn: getState().ended ? "ended" : "paused", connError: ev.type === "fermi.lost" ? "Connection lost. Press the mic to resume: everything so far is kept." : undefined });
      }
      break;
    case "input_audio_buffer.speech_started":
      if (!s.host) break;
      speechStartedAt = performance.now();
      setState({ thinking: false });
      if (transcriptionEnabled() && ev.item_id) {
        captionTurn(ev.item_id, humanId, () => ({ text: "", done: false }));
        liveCaptions.turnStarted(ev.item_id);
      }
      break;
    case "input_audio_buffer.speech_stopped":
      if (!s.host) break;
      speechStoppedAt = performance.now();
      awaitingFirstAudio = true;
      liveCaptions.turnStopped();
      // B173: the host's ducked line still playing (his sound was no words): it is not thinking, it is speaking
      setState((st) => ({ thinking: !s.thin && !s.playing, speechMs: st.speechMs + (speechStartedAt ? speechStoppedAt - speechStartedAt : 0) }));
      break;
    case "conversation.item.input_audio_transcription.delta":
      if (s.host) captionTurn(ev.item_id, humanId, (t) => ({ text: t.text + (ev.delta || "") }));
      break;
    case "conversation.item.input_audio_transcription.completed": {
      if (!s.host) break;
      const text = String(ev.transcript || "").trim();
      if (speechStoppedAt) setState((st) => ({ captionLag: [...st.captionLag.slice(-30), performance.now() - speechStoppedAt] }));
      captionTurn(ev.item_id, humanId, () => ({ text: text || "(inaudible)", done: true, empty: !text }));
      liveCaptions.turnDone(ev.item_id);
      // the other voices hear the human as text
      if (text && !ev.unsure && scheduler.sessions.size > 1) scheduler.broadcast(s.id, `[${nameOf(humanId)}] ${text}`, `stt:${ev.item_id}`);
      break;
    }
    case "output_audio_buffer.started": {
      // B174: the reply's clock: its line shows its words from now on, at the voice's pace
      const resp = respOf(s, ev), now = Date.now();
      if (resp) audioFrom.set(resp, now);
      setState((st) => ({ turns: st.turns.map((t) => (ofReply(t, s.id, resp) && t.pace!.at === undefined && !t.pace!.over ? { ...t, pace: { ...t.pace!, at: now } } : t)) }));
      // B118: a muted filler's audio is not heard: no round trip measured, still thinking (the unmute ends it)
      if (thinkingAfter(ev.type, { heard: scheduler.heard(s.id), voiceTalking: getState().voiceTalking }) === undefined) break;
      firstAudio();
      break;
    }
    // a reply a steer pre-empted was never heard: its late transcript is not a caption (the record leaves it out too)
    case "response.output_audio_transcript.delta":
      // B174: the words come ahead of the voice: the caption shows them as the voice gets to them, from its audio's start
      // (a line cut off stays at the words heard: a late delta does not add to it)
      if (!scheduler.wasPreempted(ev.response_id))
        captionTurn(ev.item_id, s.id, (t) => (t.pace?.over ? {} : { text: t.text + (ev.delta || ""), ...(t.pace ? {} : { pace: { born: Date.now(), ...(ev.response_id ? { resp: ev.response_id } : {}), ...(audioFrom.has(ev.response_id) ? { at: audioFrom.get(ev.response_id) } : {}) } }) }));
      break;
    case "response.output_audio_transcript.done":
      // (a line the human cut keeps the words the voice had reached, B174)
      if (!scheduler.wasPreempted(ev.response_id)) captionTurn(ev.item_id, s.id, (t) => (t.pace?.cut ? { done: true } : { text: ev.transcript || "", done: true }));
      break;
    case "output_audio_buffer.stopped":
    case "output_audio_buffer.cleared": {
      // cleared = barge-in: close the agent's caption where it stopped (B174: at the words the voice had reached, not the
      // ones its transcript had run ahead to). stopped: its audio played out, every word was said; the rate it spoke at
      // is learned for its next line
      const resp = respOf(s, ev);
      if (resp) audioFrom.delete(resp);
      const now = Date.now(), cleared = ev.type === "output_audio_buffer.cleared";
      setState((st) => ({
        turns: st.turns.map((t) => {
          if (t.who !== s.id || (t.done && (!t.pace || t.pace.over))) return t;
          // another reply's line (its audio has not started, or still plays) is not this one's to close
          if (t.pace && !ofReply(t, s.id, resp)) return t;
          if (t.pace && !t.pace.over && !cleared && t.done) learnRate(s.id, t.text, t.pace, now);
          const text = t.pace && !t.pace.over && cleared ? t.text.slice(0, revealed(t.text, t.pace, now, rateOf(s.id))).trimEnd() : t.text;
          return { ...t, text, done: true, ...(t.pace ? { pace: { ...t.pace, over: true, ...(cleared ? { cut: true } : {}) } } : {}) };
        }),
      }));
      if (getState().ended) scheduleHangup(1500);
      break;
    }
    case "conn.usage": // B213: what a cut Gemini reply cost, reported on its own once Gemini says
      if (ev.usage)
        setState((st) => ({ rtUsage: { ...st.rtUsage, responses: st.rtUsage.responses + 1, usd: (st.rtUsage.usd ?? 0) + replyUsd(ev.usage, ev.model || s.model), input: st.rtUsage.input + (ev.usage.input_tokens || 0), output: st.rtUsage.output + (ev.usage.output_tokens || 0), cachedIn: st.rtUsage.cachedIn + (ev.usage.input_token_details?.cached_tokens || 0), audioIn: st.rtUsage.audioIn + (ev.usage.input_token_details?.audio_tokens || 0), textIn: st.rtUsage.textIn + (ev.usage.input_token_details?.text_tokens || 0), audioOut: st.rtUsage.audioOut + (ev.usage.output_token_details?.audio_tokens || 0), textOut: st.rtUsage.textOut + (ev.usage.output_token_details?.text_tokens || 0) } }));
      break;
    case "response.done": {
      // B174 review: a reply cancelled before its audio started is never heard: its caption goes
      const done = ev.response as { id?: string; status?: string } | undefined;
      if (done?.id && done.status === "cancelled" && !audioFrom.has(done.id)) retireCaptions(s.id, done.id);
      const u = ev.response?.usage;
      if (u)
        setState((st) => ({
          rtUsage: {
            input: st.rtUsage.input + (u.input_tokens || 0),
            output: st.rtUsage.output + (u.output_tokens || 0),
            cachedIn: st.rtUsage.cachedIn + (u.input_token_details?.cached_tokens || 0),
            audioIn: st.rtUsage.audioIn + (u.input_token_details?.audio_tokens || 0),
            textIn: st.rtUsage.textIn + (u.input_token_details?.text_tokens || 0),
            audioOut: st.rtUsage.audioOut + (u.output_token_details?.audio_tokens || 0),
            textOut: st.rtUsage.textOut + (u.output_token_details?.text_tokens || 0),
            lastInput: s.host ? u.input_tokens || st.rtUsage.lastInput : st.rtUsage.lastInput,
            responses: st.rtUsage.responses + 1,
            usd: (st.rtUsage.usd ?? 0) + replyUsd(u, (ev.response as { model?: string } | undefined)?.model || s.model), // B213: each reply at its own model's rates
          },
        }));
      if (thinkingAfter(ev.type, { heard: scheduler.heard(s.id), voiceTalking: getState().voiceTalking }) === false) setState({ thinking: false });
      break;
    }
    case "conn.renew": // B277: a Gemini session renewed before its maximum duration, at a quiet moment
    case "error":
      if (s.host && (ev.type === "conn.renew" || /maximum duration/i.test(ev.error?.message || ""))) {
        // B277: a reply asked for and not heard yet dies with this session: the new one is asked for it
        owedAtLoss = scheduler.unheardReply() ?? owedAtLoss;
        autoResume = true; // the close that follows reconnects instead of pausing; if no close comes, renew anyway
        setTimeout(() => { if (autoResume) { autoResume = false; void renew(); } }, 1500);
      }
      if (ev.type === "conn.renew") break;
      if (!/active response|no active response|not active|buffer.*empty/i.test(ev.error?.message || "")) console.warn("realtime error", s.id, ev.error);
      break;
  }
}

/* ------------------------------------------------------------------ join / leave */

const keyOf = (sess: { client_secret: string | { value: string } }) => (typeof sess.client_secret === "string" ? sess.client_secret : sess.client_secret?.value);

export async function connect(opts: { renew?: boolean } = {}) {
  const st = getState();
  if (st.ended || st.control === "other") return;
  unlockAudio(); // first, while this is still the tap's turn (iOS and Android Chrome allow audio only from a gesture)
  if (!opts.renew && (st.conn === "connecting" || st.conn === "live")) return;
  teardown(opts.renew === true); // a lost or paused connection never lingers: its mic, peer connections and events go first (B288: a renewal leaves agent clips playing)
  const g = gen;
  const stale = () => g !== gen;
  if (!opts.renew) setState({ conn: "connecting", connError: undefined });
  const claimed = await claim();
  if (stale()) return void relinquish(getState().ended ? "free" : "other");
  if (!claimed) {
    setState({ conn: "ready" });
    showToast({ text: "Another tab is running this room. This one is watching." });
    return;
  }
  const ids = getIds();
  const voices = ids.voices.length ? ids.voices.map((v) => v.id) : [ids.host];
  const hostId = voices.includes(ids.host) ? ids.host : voices[0];
  const order = [hostId, ...voices.filter((v) => v !== hostId)];
  const v2 = Array.isArray(st.config.participants);
  try {
    audioCtx();
    routeDirectorAudio();
    const m = await navigator.mediaDevices
      .getUserMedia({
        audio: { echoCancellation: audioPrefs.echoCancellation, noiseSuppression: true, autoGainControl: true, ...(audioPrefs.input ? { deviceId: { exact: audioPrefs.input } } : {}) },
      })
      .catch((e) => {
        throw Object.assign(e, { fromMic: true }); // its message is the microphone's, in plain words (micError)
      });
    if (stale()) return m.getTracks().forEach((t) => t.stop());
    mic = m;
    m.getAudioTracks()[0].enabled = !getState().muted;
    // B235: a mic at the mouth (AirPods, a headset; or the host's mic filter set to Headset) hears no agent's line back:
    // a run of voice cuts an agent at once there; on a laptop's own mic the words still decide (B173's echo)
    scheduler.setNearMic(nearMic(participantConfig(getState().config, hostId, "voice").mic_filter || "auto", m.getAudioTracks()[0]?.label));
    analyseStream("mic", m);
    for (const id of order) {
      const isHost = id === hostId;
      try {
        const sess = await api.session({ captions: getState().view.captions, transcription: transcriptionEnabled(), participant: v2 || order.length > 1 ? id : undefined, host: isHost, tab: TAB_ID, mic: micKind(m.getAudioTracks()[0]?.label) });
        if (stale()) return;
        if (sess.lease) setLease(sess.lease);
        if (isHost) liveCaptions.attach(m); // captions connect alongside the host, not after it
        const key = keyOf(sess);
        if (!key && !sess.gemini) throw new Error("No realtime key from /api/session"); // B213: a native Gemini host needs no OpenAI key
        const thin = isHost && sess.mode === "thin"; // v1.8: the host is the thin host (transcription only)
        if (isHost) setState({ model: thin ? `thin host${sess.thin?.brain ? ` · ${sess.thin.brain}` : ""} · ${sess.model}` : sess.model, hostMode: sess.mode ?? "conversational" });
        if (sess.gemini && !isHost) throw new Error(`${nameOf(id)} is on Gemini Live, which runs as the host voice only`);
        const s = new VoiceSession(id, isHost, onEvent, { thin });
        if (isHost && sess.patience_ms) s.patienceMs = sess.patience_ms;
        s.setNow(sess.live); // with the first reply, the greeting included (B104)
        scheduler.register(s); // registered first, so a teardown meanwhile closes it
        await s.start(key, sess.model, isHost ? m : undefined, sess.gemini); // B213: a Gemini host speaks Bidi under the same events
        if (stale()) return;
        // B216 review: a Gemini room's ears were minted with their own end of turn (server_vad): the room's eagerness as it
        // is now counts as applied, so only a later Settings change switches them to semantic_vad
        if (isHost && sess.gemini && sess.gemini.turns !== "gemini") turnTakingApplied.set(s, turnTakingOf(participantConfig(getState().config, id, "voice")).key);
      } catch (e) {
        if (stale()) return;
        if (isHost) throw e;
        console.warn(`voice ${id} could not join (multi-voice is experimental)`, e);
        showToast({ who: id, text: `${nameOf(id)} could not join: carrying on with ${nameOf(hostId)}` });
      }
    }
  } catch (e) {
    if (stale()) return;
    console.warn("connect failed", e);
    teardown();
    if (e instanceof HttpError && e.status === 409) {
      relinquish("other");
      setState({ conn: "ready", connError: undefined });
      showToast({ text: "Another tab is running this room. This one is watching." });
      return;
    }
    relinquish("free");
    setState({ conn: "ready", connError: micError(e) || refusedFor(e) || `Could not connect: ${String((e as Error).message || e).slice(0, 200)}` });
  }
}

/** Renew at a quiet moment: nobody speaking, no response in flight. Past the hard limit, renew regardless. */
function tryRenew() {
  const st = getState();
  if (st.conn !== "live" || st.ended) return;
  // B288: a clip playing or queued, or a tour between its pages, is not a quiet moment either (scheduler.roomQuiet)
  const busy = st.voiceTalking || st.directorTalking || st.humanTalking || st.responding || scheduler.turnPending() || !!scheduler.owedTurn() || !scheduler.roomQuiet();
  if (busy && Date.now() - liveSince < RENEW_HARD_MS) {
    renewTimer = setTimeout(tryRenew, 1500);
    return;
  }
  void renew();
}

let renewalGen = -1; // the connection being replaced: a second loss of it starts no second renewal
async function renew() {
  if (getState().ended || renewalGen === gen) return;
  const g = (renewalGen = gen);
  renewing = true;
  // the cap does not wait for the human: what they were saying goes on the record the new session reads (its final
  // transcript dies with the old one), and the answer they are owed is asked of the new one
  // B277: a reply the app asked for and never heard (the session ended under it) is owed too, so the new one answers
  const owed = scheduler.owedTurn() ?? owedAtLoss;
  owedAtLoss = null;
  const h = scheduler.hostId();
  if (h && owed?.words) {
    forward(h, { type: "conversation.item.input_audio_transcription.completed", event_id: `app_words_${owed.id}`, item_id: owed.id, transcript: owed.words });
    captionTurn(owed.id!, getIds().human, () => ({ text: owed.words!, done: true }));
  }
  // everything this tab heard reaches the record first: the new session reads it once, when it is minted
  if ([...outbox.values()].some((box) => box.evs.length)) {
    await Promise.race([Promise.all([...outbox.keys()].map(flushAll)), new Promise((r) => setTimeout(r, FLUSH_MAX_MS))]);
    if (g !== gen) return void (renewing = false); // left, or another tab took over meanwhile
    // too slow: these reach the record after the new session has read it, so it is told them itself
    untold = [...outbox.values()].flatMap((box) => box.evs).filter((e) => e.type.endsWith("input_audio_transcription.completed") && e.transcript && !e.unsure).map((e) => String(e.transcript));
  }
  carry = owed; // asked for once the new session is open
  await connect({ renew: true });
  if (getState().conn !== "live" && !getState().ended) {
    renewing = false;
    carry = null; // could not renew: fall back to the normal paused state with a reason
    if (scheduler.keepingClips()) teardown(); // B288: the clips kept for the renewal stop with the voice that did not come back
    setState({ conn: "paused", connError: "The voice session expired and could not renew. Press the mic to resume: everything so far is kept." });
  }
}

/** `renewal` (B288): the voice is renewed whole. Agent clips are not the voice's: the one playing plays on, the queue
 *  keeps its place, and a line that lands before the new session opens is taken (sayFromServer). */
function teardown(renewal = false) {
  gen++;
  retireCaptions(undefined, undefined, renewal);
  clearTimeout(renewTimer);
  liveCaptions.attach(null);
  scheduler.reset({ keepClips: renewal });
  mic?.getTracks().forEach((t) => t.stop());
  mic = null;
  setState(renewal ? { voiceTalking: false, humanTalking: false, responding: false, thinking: false } : { voiceTalking: false, humanTalking: false, responding: false, thinking: false, speakingId: null, agentBusy: false, unmuting: false });
}

export function disconnect(final = false) {
  teardown();
  const ended = final || getState().ended;
  setState((st) => ({ conn: ended ? "ended" : "paused", endedAt: ended ? (st.endedAt ?? Date.now()) : st.endedAt }));
  if (ended) relinquish("free");
}

function scheduleHangup(ms: number) {
  clearTimeout(endTimer);
  endTimer = setTimeout(() => {
    const s = getState();
    if (s.voiceTalking || s.responding) return scheduleHangup(1200);
    disconnect(true);
  }, ms);
}

/** Reopening clears the old goodbye timer and makes Join available again. */
export function onReopened() {
  clearTimeout(endTimer);
  setState((s) => ({ ended: false, endedAt: undefined, room: "active", ...(s.conn === "ended" ? { conn: "ready" as const } : {}) }));
}

/** `end` from the server: let the agent finish its goodbye, then hang up. */
export function onEnded(status: RoomStatus = "ended") {
  setState((st) => ({ ended: true, room: status === "ending" ? "ending" : "ended", endedAt: st.endedAt ?? Date.now() }));
  if (connected()) scheduleHangup(4000);
  else setState({ conn: "ended" });
}

/** The End button: the host says a one-line goodbye and calls end_session; hang up regardless after 15 s. */
export function requestEnd() {
  const st = getState();
  if (st.conn === "ready" || st.control === "other") return;
  const h = scheduler.hostId();
  if (!h || !connected() || scheduler.sessions.get(h)?.thin) {
    // nobody to say goodbye (still connecting, or a thin host): end the room and hang up here whatever the request does
    void doAction("room.end", {}).catch(() => {});
    setState({ ended: true });
    disconnect(true);
    return;
  }
  setState({ room: "ending" });
  void doAction("room.end_intent", {}).catch(() => {}); // lets the voice's end_session through after its goodbye
  scheduler.interrupt("stop");
  const s = scheduler.sessions.get(h)!;
  void s.inject(`end:${Date.now()}`, { type: "message", role: "system", content: [{ type: "input_text", text: `[DIRECTOR] ${nameOf(getIds().human)} pressed End. Say a one-line goodbye, then call end_session with a short summary.` }] });
  scheduler.request(h, "goodbye", { unsolicited: false });
  clearTimeout(endTimer);
  endTimer = setTimeout(() => {
    // the voice never called end_session: end the room as the human (a no-op if it already ended)
    void doAction("room.end", {}).catch(() => {});
    disconnect(true);
  }, 15000);
}

/** Give the room back (the phone hands it to the laptop, contract v1.3): this tab hangs up, the server frees the room
 *  and offers it to the tab that had it before. Jobs and the director never notice. */
export async function giveBack() {
  if (getState().control !== "mine") return;
  teardown(); // clip fates and the last forwarded events go first, with the lease
  await doAction("room.release_control", {}).catch((e) => console.warn("release failed", e));
  setLease(undefined);
  relinquish("free");
  setState({ conn: getState().ended ? "ended" : "ready", connError: undefined });
  showToast({ text: "You gave the room back. Press the mic to take it again." });
}

/** SSE `control { tab: null, offer }` naming this tab: the phone gave the room back. Rejoin here (this tab had the
 *  microphone before, so the browser usually lets it start again); if it cannot, offer a button. */
export async function offeredBack() {
  const st = getState();
  if (st.ended || st.control === "mine" || st.conn === "live" || st.conn === "connecting") return;
  showToast({ text: "Your phone gave the room back. Rejoining here." });
  await connect();
  if (getState().conn !== "live") showToast({ text: "Your phone gave the room back.", action: { label: "Join here", kind: "show", run: () => void connect() }, duration: 30000 });
}

/** Back from the background (contract v1.3): a call the browser killed meanwhile (iOS stops the microphone of a hidden
 *  page) is paused with a reason; one that survived carries on. */
function afterBackground() {
  const st = getState();
  if (st.control !== "mine" || st.conn !== "live") return;
  const h = scheduler.hostId();
  const s = h ? scheduler.sessions.get(h) : undefined;
  const track = mic?.getAudioTracks()[0];
  const dead = !s || !s.open || !s.pc || ["failed", "closed", "disconnected"].includes(s.pc.connectionState) || s.dc?.readyState !== "open" || !track || track.readyState === "ended";
  if (!dead) return;
  teardown();
  setState({ conn: "paused", connError: "The call paused while the phone was in the background. Tap the mic to rejoin: everything so far is kept." });
}
setOnVisible(afterBackground);

// another tab took over (asked here, or the server revoked our lease): hang up and become an observer
function leaseLost() {
  if (getState().control !== "mine") return;
  setLease(undefined);
  teardown();
  setState({ conn: getState().ended ? "ended" : "ready" });
  relinquish("other");
}
onTakeoverRequest(leaseLost);

/** The dock's Stop: cut whoever is speaking, drop everything queued. */
export const stopSpeech = () => scheduler.interrupt("stop");

export function setMuted(muted: boolean) {
  const was = getState().muted;
  mic?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  // S23 (B310): the host hears him at once (the track), the live-caption transcriber only once it has reconnected
  const unmuting = !muted && was && !!mic && getState().conn === "live";
  setState({ muted, unmuting });
  if (unmuting) watchUnmute(Date.now());
}
/** "Unmuting" until the transcriber hears the mic (lib/mic-status.ts: a floor, so it never flickers, and a cap) */
let unmuteTimer: ReturnType<typeof setTimeout> | undefined;
function watchUnmute(since: number) {
  clearTimeout(unmuteTimer);
  const look = () => {
    const st = getState();
    if (!st.unmuting) return;
    const elapsed = Date.now() - since;
    if (st.muted || st.conn !== "live" || unmuteSettled(elapsed, liveCaptions.ready())) return setState({ unmuting: false });
    unmuteTimer = setTimeout(look, elapsed < UNMUTE_FLOOR_MS ? UNMUTE_FLOOR_MS - elapsed : 100);
  };
  look();
}

// M mutes or unmutes the human (9 Dec: "the mute button should be for me, so I don't interrupt the agents"), unless
// the key is going into a text field or the board
if (typeof window !== "undefined")
  window.addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() !== "m" || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest?.(".excalidraw, [data-no-hotkeys]"))) return;
    if (getState().conn !== "live" || getState().control === "other") return;
    e.preventDefault();
    muteByHuman(!getState().muted); // v1.10: reported, so the agents know
  });

/** Transcription on/off (Settings, decision 11): live on the host session; caption visibility is separate. */
export function applyTranscription(on: boolean) {
  const h = scheduler.hostId();
  const s = h ? scheduler.sessions.get(h) : undefined;
  const t = getState().config.transcription;
  // the room's vocabulary as the last refresh had it (B11), else the configured list
  const tr = lastTranscription ?? { model: t?.model || "gpt-transcribe", ...(t?.vocab?.length ? { prompt: `Vocabulary: ${t.vocab.join(", ")}` } : {}) };
  s?.send({ type: "session.update", session: { type: "realtime", audio: { input: { transcription: on ? tr : null } } } });
  if (s) lastVocab.delete(s);
}

/** Turn-taking eagerness / patience (Settings): applied live to the host session without reconnecting. */
export function applyTurnTaking(eagerness: string, patienceMs?: number) {
  const h = scheduler.hostId();
  const s = h ? scheduler.sessions.get(h) : undefined;
  const p = typeof patienceMs === "number" && Number.isFinite(patienceMs) ? patienceMs : (PATIENCE_BY_EAGERNESS[eagerness] ?? 0);
  s?.setTurnDetection(eagerness, p);
  if (s) turnTakingApplied.set(s, `${eagerness}/${Math.max(0, Math.min(3000, Math.round(p || 0)))}`);
}
// B46: any change to the host's eagerness or patience_ms in the config (a director's settings.set, another tab's
// Settings) reaches the live session too, not only this tab's own Settings click. Once per value per session.
const turnTakingApplied = new WeakMap<VoiceSession, string>();
subscribe(() => {
  const h = scheduler.hostId();
  const s = h ? scheduler.sessions.get(h) : undefined;
  if (!h || !s?.open || s.thin || getState().control !== "mine") return;
  const want = turnTakingOf(participantConfig(getState().config, h, "voice"));
  if (!turnTakingDue(want, s, turnTakingApplied.get(s))) return;
  turnTakingApplied.set(s, want.key);
  s.setTurnDetection(want.eagerness, want.patienceMs);
});
// B93: the same for the noise filter: a change of `mic_filter` reaches the live host at once; the captions get it with
// the next refresh of their settings (voice.instructions, captions_input), which any settings change asks for
/** B235: the mic is at the mouth: the Headset filter, or "auto" with a mic whose name says so; a laptop filter or off: not */
const nearMic = (want: string, label: string | undefined) => want === "near_field" || (want === "auto" && micKind(label) === "near_field");
let filterApplied: { s: VoiceSession; want: string } | null = null;
subscribe(() => {
  const h = scheduler.hostId();
  const s = h ? scheduler.sessions.get(h) : undefined;
  if (!h || !s?.open || getState().control !== "mine") return;
  const want = participantConfig(getState().config, h, "voice").mic_filter || "auto";
  const first = filterApplied?.s !== s; // minted with it
  if (!first && filterApplied?.want === want) return;
  filterApplied = { s, want };
  if (first) return;
  s.setNoiseFilter(want === "off" ? null : want === "auto" ? micKind(mic?.getAudioTracks()[0]?.label) : want);
  // B235 review: the fast barge follows the filter too (Headset on: at the mouth; laptop or off: the echo guard holds)
  scheduler.setNearMic(nearMic(want, mic?.getAudioTracks()[0]?.label));
  void refreshInstructions();
});

/* ------------------------------------------------------------------ from the server (controlling tab only) */

const mine = () => getState().control === "mine" && connected();
const keyFor = (prefix: string, id: string | undefined, body: unknown) => `${prefix}:${id ?? JSON.stringify(body).slice(0, 400)}`;

// Server injects, tracked per message and recipient (logic.ts). Every tab keeps the list; the controlling tab
// delivers to each connected recipient, and the snapshot's pending_injects reconciles it after an SSE reconnect.
const inbox = new Inbox();
let retry: ReturnType<typeof setTimeout> | undefined;

function deliver() {
  if (getState().control !== "mine") return;
  const voices = [...scheduler.sessions.values()].filter((s) => s.open).map((s) => s.id);
  for (const { msg, to } of inbox.due(voices, scheduler.hostId())) {
    // an [OUTCOME] note asks the host to read a line back: the read-back guard lets that line through (B82)
    const text = (msg.item as { content?: { text?: string }[] }).content?.[0]?.text || "";
    if (to === scheduler.hostId() && text.startsWith("[OUTCOME]")) scheduler.expectReadBack(readBackOf(text));
    void scheduler.sessions.get(to)!.inject(`inj:${msg.id}`, msg.item);
  }
}

function onSettled(s: VoiceSession, id: string, outcome: "ok" | "rejected" | "timeout") {
  const r = inbox.settle(id, s.id, outcome);
  if (!r) return;
  if (r.result === "first" && s.id === Inbox.responder(r.msg, scheduler.hostId())) {
    // the response is asked for only once its context has landed
    // a director steer: it may replace a reply nobody heard yet, ends a hold, and never adds a second answer
    if (r.msg.steer) scheduler.steerLanded(s.id, { respond: r.msg.respond, inject: r.msg.id, route: !!r.msg.route });
    else if (r.msg.respond === "now") scheduler.request(s.id, "now", { unsolicited: false });
    // something the human typed or picked is a human turn: it resets the unprompted budget and is answered as such
    else if (r.msg.respond === "when_idle" && (r.msg.item as { role?: string }).role === "user") {
      scheduler.humanTurn();
      scheduler.request(s.id, "reply", { unsolicited: false });
    } else if (r.msg.respond === "when_idle" && r.msg.solicited) scheduler.request(s.id, "reply", { unsolicited: false }); // a result the human is waiting on
    else if (r.msg.respond === "when_idle") scheduler.request(s.id, "nudge", { unsolicited: true });
  } else if (r.result === "retry") {
    clearTimeout(retry);
    retry = setTimeout(deliver, 1500);
  } else if (r.result === "gave_up") showToast({ who: s.id, tone: "error", text: `A message could not be delivered to ${nameOf(s.id)}. It is retried when the voice reconnects.` });
}

/** SSE `inject`: to a voice id, "all" (every voice) or the host; an explicit target that is not connected waits for it. */
/** The room's context changed (memory, director status, a delivery): each live voice gets fresh instructions through
 *  session.update. Context only: it never asks for a response. Only the tab holding the room does it. */
let refreshSeq = 0;
let factsAfter = 0;
scheduler.setFactsLate(() => {
  const h = scheduler.hostId();
  const { holder } = floorNow;
  if (h) scheduler.sessions.get(h)?.correctNow(holder ? `${nameOf(holder)} holds the floor now. Stay silent unless ${nameOf(getIds().human)} calls you by name.` : `Nobody holds the floor now. Answer ${nameOf(getIds().human)}.`);
});
// voices owed a whisper landing: kept until a session.update (from this refresh or one that superseded it) reaches them
const whisperOwed = new Set<string>();
// v1.7: every refresh that changes the instructions busts the realtime prompt cache (instructions and the whole
// conversation after them). So refreshes coalesce: at most one per REFRESH_MIN_MS, never while the host's audio
// plays or the human talks; a whisper skips the interval but still waits for the speech. An unchanged text is not sent.
// B104: that is only for what stays (`base`). What moves (`live`) is fetched at once and goes out as a note with the next
// reply, so the host also knows what is on screen now, not ten seconds ago (B80).
const refreshGate = new RefreshGate(() => getState().humanTalking || [...scheduler.sessions.values()].some((s) => s.open && s.playing));
const lastUpdate = new WeakMap<VoiceSession, string>();
// B11: the recognizer vocabulary each session last got, and the host's latest transcription settings from the server
const lastVocab = new WeakMap<VoiceSession, string>();
let lastTranscription: Record<string, unknown> | undefined;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let refreshUrgent = false;
let refreshWanted = false;
export function refreshInstructions(why?: string) {
  if (getState().control !== "mine") return;
  if (why === "whisper") {
    for (const s of scheduler.sessions.values()) if (s.open) whisperOwed.add(s.id);
    refreshUrgent = true;
  }
  refreshWanted = true;
  clearTimeout(fetchTimer);
  fetchTimer = setTimeout(() => void runRefresh(), why === "whisper" || why === "floor" ? 0 : FETCH_MS);
}
const FETCH_MS = 120; // a burst of changes is one fetch
let fetchTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  if (!refreshWanted || getState().control !== "mine") return;
  const ms = refreshGate.wait(refreshUrgent);
  if (ms > 0) refreshTimer = setTimeout(scheduleRefresh, ms);
  else {
    refreshWanted = refreshUrgent = false;
    void runRefresh(true);
  }
}
async function runRefresh(due = false) {
  if (getState().control !== "mine") return;
  const n = ++refreshSeq;
  let later = false;
  let told = false; // the host has the facts this run asked for
  for (const s of scheduler.sessions.values()) {
    if (!s.open || s.thin) continue; // a thin host has no instructions
    try {
      type Instr = { base?: string; live?: string; max_output_tokens?: number | "inf"; transcription?: Record<string, unknown>; captions_input?: Record<string, unknown> };
      const raw = (await doAction("voice.instructions", { participant: s.id })) as unknown as Instr & { result?: Instr };
      const r = raw.result ?? raw;
      const text = r.base;
      const maxOut = r.max_output_tokens;
      if (n !== refreshSeq || !text || scheduler.sessions.get(s.id) !== s || !s.open) continue;
      s.setNow(r.live); // what moves: a note with the next reply (B104)
      told ||= s.host;
      const up = refreshUpdate(lastUpdate.get(s), text, maxOut); // what stays: rewritten only when it really changed
      if (up && !due && refreshGate.wait(refreshUrgent) > 0) later = true; // the rare one that costs: at a quiet moment
      else if (up) {
        s.send(up.event);
        lastUpdate.set(s, up.key);
        refreshGate.sent();
      }
      // the room's words for the recognizers (B11): the host's input transcription, and the live captions
      if (r.transcription) lastTranscription = r.transcription;
      const tu = transcriptionEnabled() ? transcriptionUpdate(lastVocab.get(s), "realtime", r.transcription ? { transcription: r.transcription } : undefined) : null;
      if (tu) {
        s.send(tu.event);
        lastVocab.set(s, tu.key);
      }
      if (r.captions_input) liveCaptions.setVocab(r.captions_input);
      // a whisper is a steer in the instructions: a reply nobody heard yet is redone with it (the session.update goes
      // first on the same channel, so the new response.create sees it)
      if (whisperOwed.delete(s.id)) scheduler.steerLanded(s.id, { whisper: true });
    } catch (e) {
      console.warn("instructions refresh failed", e);
    }
  }
  if (n !== refreshSeq) return; // a newer one is on its way
  if (told && n > factsAfter) scheduler.factsLanded();
  if (later) scheduleRefresh();
  else refreshWanted = refreshUrgent = false;
}

export function injectFromServer(msg: InjectMsg) {
  if (!msg.id) return;
  inbox.announce({ ...msg, id: msg.id });
  deliver();
}

/** The snapshot's pending_injects (boot or SSE reconnect): the server's truth, delivered at once if connected. */
export function pendingFromServer(list: InjectMsg[]) {
  inbox.reconcile(list.filter((m) => m?.id) as Parameters<Inbox["reconcile"]>[0]);
  deliver();
}

/** SSE `say`: the director's clip, played only in the controlling tab. */
export function sayFromServer(msg: { id?: string; url: string; text: string; by?: string; replace?: boolean; ack?: boolean; addressed?: boolean; step?: boolean }) {
  // B288 (Test 9, 20:28:52): slide 16's line landed while the voice was being renewed (no host session open for 3 s)
  // and was dropped here without a trace. A renewing tab plays agent lines all the same.
  if (!takesSay({ control: getState().control, connected: connected(), renewing: renewing || scheduler.keepingClips() })) return;
  scheduler.enqueueClip(keyFor("say", msg.id, msg.url), msg.url, msg.text, msg.by || undefined, msg);
}

/** SSE `hold { ms }` (room.hold): the director has a steer coming for the host's next reply. */
export function holdFromServer(msg: { ms?: number }) {
  if (!mine()) return;
  scheduler.holdNext(Number(msg.ms) || 3000);
}

/** SSE `floor { to }`: a grant to another voice, or (v1.4) the floor held by the director or an agent with its own
 *  voice (`agent`), or given back to the host (`release`). Observer tabs only show the holder. */
// v1.4 floor: the server is the authority (server/floor.mjs). The host voice is gated while an agent holds the stick,
// while a request waits, and in quiet mode unless a permit (named, or a result the human asked for) is running.
let floorNow: FloorState = { holder: null, requests: [], quiet: false };
let permitUntil = 0;
let permitTimer: ReturnType<typeof setTimeout> | undefined;

function applyGate(o: { fresh?: boolean; answer?: boolean } = {}) {
  setState({ floorHolder: floorNow.holder, floorRequests: floorNow.requests, quiet: floorNow.quiet });
  if (!mine()) return;
  const gate = gateOf(floorNow, permitUntil, Date.now());
  if (gate) scheduler.agentFloor(gate, { quiet: !o.fresh });
  else scheduler.floorBack({ quiet: !o.answer });
}

export function floorFromServer(msg: FloorMsg) {
  if (!msg.kind) { if (mine() && msg.to) scheduler.grant(msg.to, msg.reason ?? undefined); return; } // voice to voice
  // B143: the room routed the human's last turn to an agent: the host says nothing to it, and a reply nobody heard stops
  if (msg.kind === "not_yours") { if (mine()) scheduler.notYours(msg.why || "", msg.item); return; }
  // the room note with Conn's next reply says who holds the floor: one written while Claude spoke told it to stay silent
  // on the very question that had stopped him ("I'll wait until you call me by name", test room 11 Dec; B104)
  // and the reply the change lets in waits for that note (released and permit arrive together; review 2.2)
  if (mine() && ((msg.state && (msg.state.holder !== floorNow.holder || msg.state.quiet !== floorNow.quiet)) || (msg.kind === "permit" && msg.answer))) {
    factsAfter = refreshSeq; // an answer asked for before this moment is not the one to wait for
    scheduler.awaitFacts();
    refreshInstructions("floor");
  }
  if (msg.state) floorNow = msg.state;
  if (msg.kind === "permit") {
    permitUntil = Date.now() + (msg.ms || 30_000);
    clearTimeout(permitTimer);
    permitTimer = setTimeout(() => applyGate(), (msg.ms || 30_000) + 50);
  }
  if (msg.kind === "quiet" || msg.kind === "permit_end") permitUntil = 0; // a permit is for one answer
  if (msg.kind === "preempted" && mine()) scheduler.cancelHost(msg.cancel); // started while gated: nobody hears it
  applyGate({ fresh: msg.kind === "granted" || msg.kind === "requested" || msg.kind === "quiet", answer: msg.kind === "permit" && !!msg.answer });
}

/** The snapshot's floor (boot, reconnect, a tab taking control): the host stays quiet while it is gated. */
export function floorFromSnapshot(f: FloorState | null) {
  floorNow = f ? { holder: f.holder ?? null, requests: f.requests ?? [], quiet: !!f.quiet } : { holder: null, requests: [], quiet: false };
  applyGate();
}

/* ------------------------------------------------------------------ devices */

const stored = (() => {
  try {
    return JSON.parse(localStorage.getItem("conn-live:audio") || "{}") as { input?: string; output?: string; echoCancellation?: boolean };
  } catch {
    return {};
  }
})();
export const audioPrefs = {
  input: stored.input,
  output: stored.output,
  echoCancellation: stored.echoCancellation ?? true,
  persist() {
    try {
      localStorage.setItem("conn-live:audio", JSON.stringify({ input: this.input, output: this.output, echoCancellation: this.echoCancellation }));
    } catch {
      /* private mode */
    }
  },
};
export function setAudioInput(id: string | undefined) {
  audioPrefs.input = id || undefined;
  audioPrefs.persist();
}
if (audioPrefs.output) void setSink(audioPrefs.output);
export async function setAudioOutput(id: string) {
  audioPrefs.output = id === "default" ? undefined : id;
  audioPrefs.persist();
  await setSink(audioPrefs.output);
}

const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
export const p50 = (xs: number[]) => (xs.length ? Math.round(median(xs.slice(-10))) : null);
