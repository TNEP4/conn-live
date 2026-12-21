// Live captions (contract "Live captions"): a second, transcription-only realtime session on the host's mic track.
// The voice session transcribes the human only once the turn is committed; this one streams words while they talk.
// Nothing from it reaches a voice, and the only event it sends is input_audio_buffer.commit. On a long turn the words so far
// go to the director's feed, marked partial (captions-plan.ts).
// The host's final transcript still replaces the interim text and is the one recorded.
// B96: its words also tell the room that the human stopped, and that a sound over an agent is speech (handover.ts), so it
// runs while the call is live in this tab, the mic is unmuted and the config allows it, whether or not captions are
// shown (B102: hiding and showing them no longer starts a new session each time).
import { api, HttpError } from "../api";
import { TAB_ID } from "../control";
import { getIds } from "../roster";
import { captionTurn, getState, setState, subscribe } from "../store";
import { captionsPlan, LINGER_MS, LONG_TURN_MS, PARTIAL_MS, Partials } from "./captions-plan";
import { Interim } from "./interim";

type RtEvent = { type: string; [k: string]: any };

const RENEW_MS = Number(globalThis.localStorage?.getItem("fermi.captionsRenewMs")) || 54 * 60_000;
const RENEW_HARD_MS = RENEW_MS + 4 * 60_000;
const IDLE_COMMIT_MS = 20_000;
const BACKOFF = [1000, 3000, 10_000];

/** One WebRTC peer connection to a transcription session: sends the mic, receives text events, no speech. */
class CaptionSession {
  pc: RTCPeerConnection | null = null;
  dc: RTCDataChannel | null = null;
  open = false;
  /** for the usage reports: the server's id for this session, its model, when audio started to stream */
  meter: { session?: string; model: string; since: number } | null = null;
  private abort = new AbortController();
  private on: (ev: RtEvent) => void;
  constructor(on: (ev: RtEvent) => void) {
    this.on = on;
  }

  async start(key: string, mic: MediaStream) {
    const pc = (this.pc = new RTCPeerConnection());
    pc.addTrack(mic.getAudioTracks()[0], mic);
    const dc = (this.dc = pc.createDataChannel("oai-events"));
    dc.onmessage = (e) => {
      try {
        this.on(JSON.parse(e.data));
      } catch (err) {
        console.warn(err);
      }
    };
    dc.onopen = () => {
      this.open = true;
      this.on({ type: "fermi.open" });
    };
    dc.onclose = () => this.on({ type: "fermi.closed" });
    pc.onconnectionstatechange = () => {
      if (["failed", "disconnected"].includes(pc.connectionState)) this.on({ type: "fermi.lost" });
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    // the ephemeral key carries the transcription session: no model parameter
    const res = await fetch("https://api.openai.com/v1/realtime/calls", {
      method: "POST",
      body: offer.sdp,
      signal: this.abort.signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/sdp" },
    });
    if (!res.ok) throw new Error(await res.text());
    await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
  }

  commit() {
    if (this.dc?.readyState === "open") this.dc.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
  }

  /** the room's vocabulary changed (B11): the same input settings it was minted with, new prompt and keywords */
  applied: string | null = null;
  vocab(input: Record<string, unknown>) {
    const key = JSON.stringify(input);
    if (this.dc?.readyState !== "open" || key === this.applied) return;
    this.dc.send(JSON.stringify({ type: "session.update", session: { type: "transcription", audio: { input } } }));
    this.applied = key;
  }

  close() {
    this.on = () => {};
    this.abort.abort();
    if (this.dc) this.dc.onmessage = this.dc.onopen = this.dc.onclose = null;
    if (this.pc) this.pc.onconnectionstatechange = null;
    try {
      this.dc?.close();
      this.pc?.close();
    } catch {
      /* already closed */
    }
    this.dc = null;
    this.pc = null;
    this.open = false;
  }
}

let mic: MediaStream | null = null;
let sess: CaptionSession | null = null;
let commitMode: "client" | "server" = "client";
const interim = new Interim();
/** every word heard lately with its time, across turns: what was said since a held line was made (B86) */
const log: { at: number; text: string }[] = [];
let failures = 0;
/** gave up after repeated failures or a refusal: off until the next connection or a transcription settings change
 * (holds the transcription config it gave up under) */
let gaveUp: unknown = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let renewTimer: ReturnType<typeof setTimeout> | undefined;
let idleTimer: ReturnType<typeof setInterval> | undefined;
let liveSince = 0;
let lingerTimer: ReturnType<typeof setTimeout> | undefined;
let longTimer: ReturnType<typeof setTimeout> | undefined;
let partialTimer: ReturnType<typeof setInterval> | undefined;
let longTurn = false;
const partials = new Partials();
let partialSink: (p: { item_id: string; text: string; ms: number }) => void = () => {};
/** Where a long turn's words go (index.ts: the room's server, for the director) */
export const setPartialSink = (fn: typeof partialSink) => void (partialSink = fn);

/* ------------------------------------------------------------------ usage (contract v1.2 gaps, 2) */

/** completed items' usage waiting to be reported (batched); never their text */
let usageBuf: { item_id: string; usage: unknown }[] = [];
let usageTimer: ReturnType<typeof setTimeout> | undefined;
function report(s: CaptionSession, final = false) {
  clearTimeout(usageTimer);
  usageTimer = undefined;
  const m = s.meter;
  if (!m) return;
  const items = usageBuf;
  usageBuf = [];
  // the session closed: how long the mic streamed to it (the server adds what no item reported)
  const streamed_s = final && m.since ? Math.round((Date.now() - m.since) / 100) / 10 : undefined;
  if (final) s.meter = null;
  if (!items.length && streamed_s === undefined) return;
  api.captionsUsage({ session: m.session, model: m.model, items, ...(streamed_s !== undefined ? { streamed_s } : {}) }).catch((e) => console.warn("live captions usage not reported", e));
}
function onUsage(s: CaptionSession, itemId: string, usage: unknown) {
  if (!usage) return;
  usageBuf.push({ item_id: itemId, usage });
  usageTimer ??= setTimeout(() => report(s), 2000);
}

function plan() {
  const s = getState();
  const t = s.config.transcription;
  const can = !!mic && gaveUp !== (t ?? "none") && (s.conn === "live" || s.conn === "connecting") && s.control === "mine" && !s.ended && !s.muted && t?.enabled !== false && t?.live_captions !== false;
  return captionsPlan({ can, shown: true, longTurn }); // needed all call long, shown or not (B96): their words end the turn
}

/** Open or close to match the room; called on every store change (cheap when nothing changes). */
function sync() {
  const p = plan();
  if (p !== "linger") {
    clearTimeout(lingerTimer);
    lingerTimer = undefined;
  }
  if (p === "open" && !sess && !retryTimer) void open();
  else if (p === "close" && (sess || retryTimer)) close();
  // hidden: the session stays a while, so showing them again (or the next long turn) does not start a new one (B102)
  else if (p === "linger" && (sess || retryTimer) && !lingerTimer)
    lingerTimer = setTimeout(() => {
      lingerTimer = undefined;
      if (plan() === "linger") close();
    }, LINGER_MS);
}
subscribe(sync);

/** The host's mic (the host session went live), or null (teardown: pause, end, renewal, lease lost). */
export function attach(stream: MediaStream | null) {
  if (stream === mic) return;
  turnOver();
  mic = null; // first, so the close below cannot reopen on the old track
  close();
  interim.reset(true);
  failures = 0;
  gaveUp = null;
  mic = stream;
  sync();
}

function close() {
  clearTimeout(lingerTimer);
  lingerTimer = undefined;
  clearTimeout(retryTimer);
  clearTimeout(renewTimer);
  clearInterval(idleTimer);
  retryTimer = renewTimer = idleTimer = undefined;
  if (sess) report(sess, true);
  sess?.close();
  sess = null;
  interim.reset();
  if (getState().liveCaptions !== "off") setState({ liveCaptions: "off" });
}

async function open() {
  const s = new CaptionSession((ev) => onEvent(s, ev));
  sess = s;
  setState({ liveCaptions: "connecting" });
  try {
    const r = await api.captionsSession({ tab: TAB_ID });
    if (sess !== s) return;
    commitMode = r.commit === "server" ? "server" : "client";
    s.meter = { session: r.session, model: r.model, since: 0 };
    interim.grace = commitMode === "server" ? 1500 : 0; // the same instance: a turn may have opened meanwhile
    if (!mic) throw new Error("no mic");
    await s.start(typeof r.client_secret === "string" ? r.client_secret : r.client_secret?.value, mic);
  } catch (e) {
    if (sess !== s) return;
    console.warn("live captions could not start", e);
    // refused by the server (captions off, no lease, room ended): do not retry this connection
    lost(e instanceof HttpError && e.status >= 400 && e.status < 500);
  }
}

/** The session failed or dropped: retry with backoff, then stay off (the caption shows "listening..."). */
function lost(final = false) {
  if (sess) report(sess, true);
  sess?.close();
  sess = null;
  clearTimeout(renewTimer);
  clearInterval(idleTimer);
  interim.reset();
  if (final || failures >= BACKOFF.length) {
    gaveUp = getState().config.transcription ?? "none";
    setState({ liveCaptions: "failed" });
    return;
  }
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    sync();
  }, BACKOFF[failures++]);
  setState({ liveCaptions: "connecting" }); // after the timer is set, so this store change does not reopen at once
}

/** Renew before the transcription session's own 60-minute cap, while nobody is mid-turn. */
function tryRenew() {
  if (!sess) return;
  if (interim.turnId && Date.now() - liveSince < RENEW_HARD_MS) {
    renewTimer = setTimeout(tryRenew, 1500);
    return;
  }
  renewNow();
}
function renewNow() {
  close();
  sync();
}

function onEvent(s: CaptionSession, ev: RtEvent) {
  if (sess !== s) return;
  const now = performance.now();
  switch (ev.type) {
    case "fermi.open":
      failures = 0;
      liveSince = Date.now();
      if (s.meter) s.meter.since = liveSince;
      setState({ liveCaptions: "live" });
      clearTimeout(renewTimer);
      renewTimer = setTimeout(tryRenew, RENEW_MS);
      // keep client-committed items short while nobody talks (silence is billed either way)
      if (commitMode === "client") idleTimer = setInterval(() => interim.idle(performance.now()) && s.commit(), IDLE_COMMIT_MS);
      break;
    case "fermi.closed":
    case "fermi.lost":
      lost();
      break;
    case "conversation.item.input_audio_transcription.delta":
      if (ev.delta) {
        log.push({ at: now, text: String(ev.delta) });
        if (log.length > 600) log.splice(0, 200);
      }
      if (ev.item_id && ev.delta) paint(interim.delta(ev.item_id, String(ev.delta), now));
      break;
    case "conversation.item.input_audio_transcription.completed":
      if (ev.item_id) onUsage(s, ev.item_id, ev.usage); // a committed silence is billed too
      if (ev.item_id) paint(interim.completed(ev.item_id, String(ev.transcript || ""), now));
      break;
    case "error":
      if (/maximum duration|expired/i.test(ev.error?.message || "")) renewNow();
      else if (!/buffer.*(empty|too small)|small/i.test(ev.error?.message || "")) console.warn("live captions error", ev.error);
      break;
  }
}

function paint(p: { turn: string; text: string } | null) {
  if (!p) return;
  const human = getIds().human;
  captionTurn(p.turn, human, (t) => (t.done ? {} : { interim: p.text }));
}

/* ------------------------------------------------------------------ the host session's turn signals */

/** The host heard the human start: open the turn and show what the captions session heard just before. */
export function turnStarted(itemId: string) {
  paint(interim.start(itemId, performance.now()));
  turnOver();
  partials.start(itemId, performance.now());
  longTimer = setTimeout(() => {
    longTurn = true;
    sync();
  }, LONG_TURN_MS);
  partialTimer = setInterval(() => {
    const p = partials.next(interim.text(), performance.now());
    if (p) partialSink(p);
  }, PARTIAL_MS);
}
/** The turn ended: no more partials, and a session opened only for it may go. */
function turnOver() {
  clearTimeout(longTimer);
  clearInterval(partialTimer);
  partials.end();
  if (!longTurn) return;
  longTurn = false;
  sync();
}

/** The host heard the human stop: close the captions item so its last words land quickly. */
export function turnStopped() {
  interim.stop(performance.now());
  if (commitMode === "client") sess?.commit();
  turnOver();
}

/** The host's final transcript landed: it replaces the interim text. */
export function turnDone(itemId: string) {
  interim.done(itemId);
}

/** The room's vocabulary changed (B11, from the host's refresh): a live captions session gets it at once; a session
 *  opened later is minted with it. Probed 10 Dec: gpt-live-transcribe applies new keywords mid-session. */
export function setVocab(input: Record<string, unknown>) {
  sess?.vocab(input);
}

/* ------------------------------------------------------------------ the words as a witness (B96) */

/** The captions write words as they are spoken, so no new word means nobody speaks. Not the models the server commits for:
 *  they write a batch after a pause of their own, and are silent in the middle of a long sentence (review of round 5). */
export const listening = () => commitMode === "client" && connected();
/** A captions session of any kind is connected: spoken words will show in it, at the latest after a pause. */
export const connected = () => !!sess?.open && getState().liveCaptions === "live";
/** S23 (B310): the transcriber hears the mic now: connected, or not meant to run (muted, transcription or live captions
 *  off, given up), so nothing is waited for. Closed while muted (plan: never billed then), it reconnects on unmute. */
export const ready = () => plan() !== "open" || connected();
/** The open turn's words so far; times are performance.now(). */
export const heard = () => ({ text: interim.text(), lastWordAt: interim.lastWordAt, finished: interim.finishedText() });
/** A silence: have the recognizer finish its sentence, so a full stop (or none) tells a point from an open thought. */
export function finishSentence() {
  if (commitMode === "client") sess?.commit();
}
/** The words that landed after `at`, or null when no captions ran. */
export const saidSince = (at: number): string | null => (listening() ? log.filter((w) => w.at > at).map((w) => w.text).join("").trim() : null);
