// One OpenAI Realtime session over WebRTC, for one voice participant. The host carries the mic; other voices are
// recvonly. Each session owns an ordered dispatcher (decision 9): every injected item has an id, is deduplicated,
// is sent one at a time, and settles as ok (conversation.item.added/created), rejected (an error naming its event)
// or timeout. Only ok counts: a failed key can be injected again, and every outcome is reported as `fermi.settled`.
import { analyseStream, voiceAudio } from "../audio";
import { pruneCount, ResponseTrack, TALK_MAX, KEEP_ITEMS, type Outcome } from "./logic";
import type { GeminiStart } from "./gemini-link";

export type RtEvent = { type: string; [k: string]: any };
const CORRECTION = "\n\nNewer than all of the above, which is out of date about the floor: ";
type Pending = { id: string; key: string; item: Record<string, unknown>; resolve: (o: Outcome) => void };

const ACK_TIMEOUT = 4000;
let seq = 0;
const hash = (s: string) => Math.abs([...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)).toString(36);
/** realtime item ids: at most 32 chars */
const itemId = (key: string) => `fl_${hash(key)}_${(++seq).toString(36)}`.slice(0, 32);

/** the largest message the data channel takes (the negotiated SCTP limit; Chrome's default otherwise) */
const maxMessage = (pc: RTCPeerConnection | null) => (pc?.sctp?.maxMessageSize && Number.isFinite(pc.sctp.maxMessageSize) ? pc.sctp.maxMessageSize : 262144);
/**
 * An injected item that would not fit one data-channel message (a large picture) loses its image parts: a text note
 * takes their place, so the item still lands (v1.2; the text reading of the image follows separately).
 */
export function fitItem(item: Record<string, unknown>, max: number, eventId = "evt_x"): Record<string, unknown> {
  const size = (x: unknown) => new TextEncoder().encode(JSON.stringify({ type: "conversation.item.create", event_id: eventId, item: x })).length;
  if (size(item) <= max - 1024) return item;
  const content = Array.isArray(item.content) ? (item.content as { type: string }[]) : [];
  if (!content.some((c) => c.type === "input_image")) return item;
  return { ...item, content: [...content.filter((c) => c.type !== "input_image"), { type: "input_text", text: "(The picture was too large to send on this call; its text reading follows.)" }] };
}

export class VoiceSession {
  pc: RTCPeerConnection | null = null;
  dc: RTCDataChannel | null = null;
  open = false;
  /** a response is being generated */
  responding = false;
  /** its audio is playing (output_audio_buffer.started .. stopped/cleared) */
  playing = false;
  /** what the current response has said so far (transcript deltas), for barge-in */
  transcript = "";
  interrupted = false;
  /** from session.created/updated, so toggling create_response keeps the rest (eagerness etc.) */
  turnDetection: Record<string, unknown> | null | undefined;
  autoResponse = true;
  /** host: the wait after the detector closes a finished sentence that asks nothing. The app starts every reply itself,
   *  once the turn is judged (handover.ts); the realtime server never auto-responds (B96) */
  patienceMs = 0;
  model = "";
  /** the response the realtime server is generating (contract v1.2): cancels only ever name it */
  readonly resp = new ResponseTrack();
  /** tool batches (calls + output acknowledgements) running: no response may start meanwhile */
  toolBatches = 0;
  get tools() {
    return this.toolBatches > 0;
  }

  private queue: Pending[] = [];
  private inflight: (Pending & { eventId: string; timer: ReturnType<typeof setTimeout> }) | null = null;
  /** keys queued, in flight or acknowledged (a failed key is removed so it can be retried) */
  private seen = new Set<string>();
  // 9 Dec: input tokens per host reply reached 25k although the server stored truncation at 8k after the instructions.
  // 10 Dec probe (gpt-realtime-2.1): OpenAI stores token_limits.post_instructions and never enforces it, for text or audio
  // (a 2,000 cap ran to 6,000+ with no item deleted), while conversation.item.delete does cut the next reply's input.
  // So this prune is the bound, not a backstop: past the first reply's input (instructions and tools) plus TALK_TOKENS,
  // it deletes the oldest conversation items. B187: rarely and in one large cut (logic.ts pruneCount), since every
  // prune drops the prompt cache back to the instructions and tools.
  private items: string[] = [];
  private base = 0;
  static TALK_TOKENS = TALK_MAX;
  static KEEP_ITEMS = KEEP_ITEMS;
  /** acknowledged keys, and item ids that timed out (a late ack still counts) */
  private acked = new Set<string>();
  private late = new Map<string, string>();
  private abort = new AbortController();

  /** v1.8 thin host: a transcription-only session (the turn source, no voice). The server decides and speaks through
   *  clips; this session only sends the mic and relays its turn events. Nothing else is ever sent on it. */
  readonly thin: boolean;

  constructor(
    readonly id: string,
    readonly host: boolean,
    private handler: (s: VoiceSession, ev: RtEvent) => void,
    opts: { thin?: boolean } = {},
  ) {
    this.thin = !!opts.thin;
    if (this.thin) this.autoResponse = false; // it never answers: the server's thin host does
  }

  /** B213: the host on Gemini Live 1 (gemini-link.ts): the same events, another provider underneath */
  gemini = false;

  async start(key: string, model: string, mic?: MediaStream, gemini?: GeminiStart): Promise<void> {
    this.model = model;
    if (gemini) {
      if (!mic || !this.host) throw new Error("Gemini Live runs as the host voice only (it carries the mic)");
      this.gemini = true;
      this.geminiNative = gemini.turns === "gemini"; // B215: hybrid is the default
      // the ears' connection (key: their transcription session) carries the mic: it is the call's health, as OpenAI's is.
      // Loaded only for a Gemini host (an OpenAI room, and the tests that load this file, never touch it)
      const { startGemini } = await import("./gemini-link");
      const link = await startGemini({ earsKey: key || null, mic, gemini, onTrack: (r, s) => this.track(r, s), signal: this.abort.signal });
      this.pc = link.pc;
      this.watch(link.pc);
      this.wire(link.channel as unknown as RTCDataChannel);
      return;
    }
    const pc = (this.pc = new RTCPeerConnection());
    pc.ontrack = (e) => this.track(e.receiver, e.streams[0]);
    if (mic) {
      const track = mic.getAudioTracks()[0];
      pc.addTrack(track, mic);
    } else pc.addTransceiver("audio", { direction: "recvonly" });
    this.wire(pc.createDataChannel("oai-events"));
    this.watch(pc);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    // a transcription session's key carries the session: no model parameter (as the live captions session)
    const url = this.thin ? "https://api.openai.com/v1/realtime/calls" : `https://api.openai.com/v1/realtime/calls?model=${encodeURIComponent(model)}`;
    const res = await fetch(url, {
      method: "POST",
      body: offer.sdp,
      signal: this.abort.signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/sdp" },
    });
    if (!res.ok) throw new Error(await res.text());
    await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
  }

  /** this voice's audio arrived: it plays in its own element, and its receiver takes the opener hold (B143) */
  private track(receiver: RTCRtpReceiver, stream: MediaStream) {
    this.receiver = receiver;
    if (this.heldMs !== null) this.hold(this.heldMs); // a hold asked for before the track arrived
    const el = voiceAudio(this.id);
    el.srcObject = stream;
    void el.play().catch(() => {});
    analyseStream(this.id, stream);
  }
  private wire(dc: RTCDataChannel) {
    this.dc = dc;
    dc.onmessage = (e) => {
      try {
        this.receive(JSON.parse(e.data));
      } catch (err) {
        console.warn(err);
      }
    };
    dc.onopen = () => {
      this.open = true;
      if (this.geminiNative) this.placeNow(); // B213: the room's facts before Gemini can answer anything
      this.pump();
      this.handler(this, { type: "fermi.open" });
    };
    dc.onclose = () => {
      this.open = false;
      this.handler(this, { type: "fermi.closed" });
    };
  }
  private watch(pc: RTCPeerConnection) {
    pc.onconnectionstatechange = () => {
      if (["failed", "disconnected"].includes(pc.connectionState)) this.handler(this, { type: "fermi.lost" });
    };
  }

  send(ev: RtEvent) {
    // thin: only the input buffer (a manual commit); responses, items and session updates have nothing to act on
    if (this.thin && !String(ev.type).startsWith("input_audio_buffer.")) return;
    if (this.dc?.readyState === "open") this.dc.send(JSON.stringify(ev));
  }

  // B104: what is true in the room right now, as one system note at the end of the conversation. Rewriting the
  // instructions instead made the model read the whole talk again at full price on every change (server splitInstructions).
  // The note counts as told only once the provider has it (`ok`): refused, dropped, or not confirmed within NOW_ACK_MS, it
  // goes out again with the next reply (review 2.7).
  private now = { want: "", sent: "", id: "", n: 0, at: 0, ok: false };
  static NOW_ACK_MS = 2000;
  /** the room's newest facts; they go out with the next reply, the only moment they are read */
  setNow(text: string | undefined) {
    if (!this.thin && text !== undefined) this.now.want = text;
    // B213: a Gemini host in native turns answers by itself, before any reply request: its facts go in at once (silent)
    if (this.geminiNative && this.open) this.placeNow();
  }
  geminiNative = false;
  /** The room's answer is late, and this much the app knows by itself: it stands last in the note until the facts come. */
  correctNow(line: string) {
    if (this.thin) return;
    const facts = this.now.want.split(CORRECTION)[0] || "[ROOM NOW]";
    this.now.want = `${facts}${CORRECTION}${line}`;
  }
  private placeNow() {
    const { now } = this;
    if (now.id && !now.ok && Date.now() - now.at > VoiceSession.NOW_ACK_MS) now.sent = "";
    if (!now.want || now.want === now.sent || this.dc?.readyState !== "open") return;
    // the old note stood just before the last reply: only what came after it is read again
    if (now.id) this.dropNote(now.id);
    now.id = `now_${(++now.n).toString(36)}_${Date.now().toString(36)}`.slice(0, 32);
    now.sent = now.want;
    now.at = Date.now();
    now.ok = false;
    this.send({ type: "conversation.item.create", event_id: now.id, item: { id: now.id, type: "message", role: "system", content: [{ type: "input_text", text: now.want }] } });
  }

  private dropNote(id: string) {
    this.send({ type: "conversation.item.delete", event_id: `now_x${id.slice(4)}`.slice(0, 32), item_id: id });
  }
  /** The provider has the note, or has not: refused and dropped ones are forgotten, so the next reply brings it again. */
  private noteFate(id: string, has: boolean) {
    const { now } = this;
    if (id === now.id) {
      now.ok = has;
      if (!has) now.id = now.sent = "";
    } else if (has) this.dropNote(id); // given up on and replaced, it landed after all: one note, not two
  }

  /** Start a response; the event id lets an error name it (then nothing is pending). */
  createResponse() {
    if (this.thin) return;
    this.placeNow();
    const eventId = `rc_${(++seq).toString(36)}_${Date.now().toString(36)}`.slice(0, 32);
    this.resp.requested(eventId);
    this.send({ type: "response.create", event_id: eventId });
  }

  /** Cancel the active response, once. Never sent without one: a pending create is cancelled when it exists. */
  cancelResponse(): boolean {
    const ev = this.resp.cancel();
    if (ev) this.send(ev);
    return !!ev || !!this.resp.pending;
  }

  /** Ordered and deduplicated by `key`; resolves with the outcome (a duplicate of a delivered key is ok). */
  inject(key: string, item: Record<string, unknown>): Promise<Outcome> {
    if (this.thin) {
      // nothing reads context on a transcription session: settled at once, so the inbox does not retry it
      if (!this.seen.has(key)) {
        this.seen.add(key);
        this.acked.add(key);
        queueMicrotask(() => this.handler(this, { type: "fermi.settled", key, outcome: "ok" }));
      }
      return Promise.resolve("ok");
    }
    if (this.seen.has(key)) return Promise.resolve(this.acked.has(key) ? "ok" : "rejected");
    this.seen.add(key);
    return new Promise((resolve) => {
      this.queue.push({ id: typeof item.id === "string" ? item.id : itemId(key), key, item, resolve });
      this.pump();
    });
  }

  /** items still waiting for their ack: no response may start on this session meanwhile */
  get injecting() {
    return !!this.inflight || this.queue.length > 0;
  }

  private pump(): void {
    if (this.inflight || !this.queue.length || !this.open) return;
    const next = this.queue.shift()!;
    // B124 (12 Dec 15:40:24): a retry of an item whose first create did land (its ack came after the timeout, or never):
    // the conversation already holds it, so it is delivered, and creating it again only earns a duplicate-id error
    if (this.items.includes(next.id)) {
      this.acked.add(next.key);
      next.resolve("ok");
      this.handler(this, { type: "fermi.settled", key: next.key, outcome: "ok" });
      this.pump();
      return;
    }
    const eventId = `evt_${hash(next.key)}_${(++seq).toString(36)}`.slice(0, 32);
    const item = fitItem({ ...next.item, id: next.id }, maxMessage(this.pc), eventId);
    this.inflight = { ...next, eventId, timer: setTimeout(() => this.settle(next.id, "timeout"), ACK_TIMEOUT) };
    try {
      this.send({ type: "conversation.item.create", event_id: eventId, item });
    } catch (e) {
      // a message the data channel refuses (too large, closing) fails this item, not the dispatcher
      console.warn("realtime: could not send an injected item", e);
      this.settle(next.id, "rejected");
    }
  }

  private settle(id: string, outcome: Outcome) {
    const p = this.inflight;
    if (!p || p.id !== id) {
      // an ack that arrives after its timeout still delivered the item
      const key = this.late.get(id);
      if (outcome !== "ok" || !key) return;
      this.late.delete(id);
      this.seen.add(key);
      this.acked.add(key);
      return this.handler(this, { type: "fermi.settled", key, outcome });
    }
    clearTimeout(p.timer);
    this.inflight = null;
    if (outcome === "ok") this.acked.add(p.key);
    else {
      console.warn(`realtime: injected item ${outcome}`, p.key);
      this.seen.delete(p.key);
      if (outcome === "timeout") this.late.set(p.id, p.key);
    }
    p.resolve(outcome);
    this.pump();
    this.handler(this, { type: "fermi.settled", key: p.key, outcome });
  }

  private receive(ev: RtEvent) {
    switch (ev.type) {
      case "conversation.item.added":
      case "conversation.item.created":
      case "conversation.item.done":
        if (ev.item?.id) {
          if (ev.item.id.startsWith("now_") && ev.type !== "conversation.item.done") this.noteFate(ev.item.id, true);
          this.settle(ev.item.id, "ok");
          if (!this.items.includes(ev.item.id) && !ev.item.id.startsWith("now_")) this.items.push(ev.item.id); // never pruned: the note is always the newest
        }
        break;
      case "conversation.item.deleted":
      case "conversation.item.truncated": {
        const id = (ev as { item_id?: string }).item_id;
        if (ev.type === "conversation.item.deleted" && id?.startsWith("now_")) this.noteFate(id, false);
        if (ev.type === "conversation.item.deleted" && id) this.items = this.items.filter((x) => x !== id);
        break;
      }
      case "error":
        if (String(ev.error?.event_id || "").startsWith("now_")) { // the note's own: mended with the next reply
          this.noteFate(ev.error.event_id, false);
          return;
        }
        // an item already in the conversation was sent again (a retry after a slow ack): it is there, so it is delivered
        if (this.inflight && ev.error?.event_id === this.inflight.eventId) {
          const dup = ev.error?.code === "item_create_duplicate_item_id";
          // the server's pending list learns it landed the way it learns of any item: an item event for this voice
          if (dup) this.handler(this, { type: "conversation.item.added", item: { id: this.inflight.id }, duplicate: true });
          this.settle(this.inflight.id, dup ? "ok" : "rejected");
        }
        if (this.resp.failed(ev.error?.event_id)) this.handler(this, { type: "fermi.create_failed", error: ev.error });
        break;
      case "response.created": {
        const cancel = this.resp.created(ev.response?.id || "", Date.now());
        if (cancel) this.send(cancel);
        break;
      }
      case "response.output_item.added":
        if (ev.item?.type === "function_call") this.resp.output("tool");
        break;
      case "output_audio_buffer.started": // the human starts hearing it (text deltas run ahead of the audio)
        this.resp.output("audio");
        break;
      case "response.done": {
        this.resp.done(ev.response?.id);
        const used = (ev.response as { usage?: { input_tokens?: number } } | undefined)?.usage?.input_tokens || 0;
        if (this.host && used > 0 && !this.base) this.base = used; // the first reply reads little beyond instructions and tools
        if (this.host && used > (this.base || 8_000) + VoiceSession.TALK_TOKENS) this.prune(used);
        break;
      }
      case "session.created":
      case "session.updated": {
        const td = ev.session?.audio?.input?.turn_detection ?? ev.session?.turn_detection;
        if (td !== undefined) this.turnDetection = td;
        break;
      }
    }
    this.handler(this, ev);
  }

  /** Drop the oldest of the conversation in one cut, down to about TALK_KEEP tokens (never the newest KEEP_ITEMS, B187). */
  private prune(used: number) {
    const n = pruneCount(this.items.length, used, this.base);
    if (!n) return;
    const old = this.items.splice(0, n);
    for (const item_id of old) {
      try { this.send({ type: "conversation.item.delete", item_id }); } catch { /* a closing channel: the session is ending */ }
    }
  }

  /** B143: the receiver of this voice's audio, for the opener hold */
  private receiver: RTCRtpReceiver | null = null;
  /** the jitter buffer target asked for (ms), null: the browser's own */
  heldMs: number | null = null;
  /** B143: hold this voice's audio back in the jitter buffer (`ms`), or let it play as soon as it can (null). Native and
   *  inaudible: the buffer stretches the silence before a reply, and speeds the speech up a little to drain it once let
   *  go. Where jitterBufferTarget is missing (older browsers) it does nothing. */
  hold(ms: number | null) {
    this.heldMs = ms;
    this.holdApplied = false;
    const r = this.receiver as (RTCRtpReceiver & { jitterBufferTarget?: number | null }) | null;
    if (!r || !("jitterBufferTarget" in r)) return;
    try { r.jitterBufferTarget = ms; this.holdApplied = ms !== null; } catch { /* out of range: the browser's own */ }
  }
  /** B163 review: the receiver took the last hold asked for (false where jitterBufferTarget is missing or refused, or
   *  before the track arrived): the scheduler's held grace applies only then */
  holdApplied = false;

  /** Host only: may a finished human turn be answered? The app asks for every reply, so this is a flag; the server is
   *  only told when it was left to answer by itself. */
  setAutoResponse(on: boolean) {
    if (!this.host || this.thin || this.autoResponse === on) return;
    this.autoResponse = on;
    // B213: a Gemini host in native turns answers by itself: while the floor is another's, its mic is gated instead
    if (this.gemini) return this.send({ type: "conn.gate", open: on });
    if (!this.turnDetection || this.turnDetection.create_response === false) return; // ours already, or push-to-talk
    const td = { ...this.turnDetection, create_response: false };
    this.turnDetection = td;
    this.send({ type: "session.update", session: { type: "realtime", audio: { input: { turn_detection: td } } } });
  }

  /** Host only: update semantic_vad eagerness and client patience live (Settings > Turn taking). */
  setTurnDetection(eagerness: string, patienceMs = 0) {
    if (!this.host || this.thin) return; // thin: the server set the turn detection when it minted the session
    this.patienceMs = Math.max(0, Math.min(3000, Math.round(patienceMs || 0)));
    if (this.turnDetection === null) return; // push-to-talk sessions never use VAD
    const td = { ...(this.turnDetection || { type: "semantic_vad" }), type: "semantic_vad", eagerness, create_response: false, interrupt_response: false }; // B173: the app cuts on words
    this.turnDetection = td;
    this.send({ type: "session.update", session: { type: "realtime", audio: { input: { turn_detection: td } } } });
  }

  /** Host only: the provider's noise filter (B93), null for none. */
  setNoiseFilter(type: string | null) {
    if (!this.host) return;
    if (this.dc?.readyState === "open") this.dc.send(JSON.stringify({ type: "session.update", session: { type: this.thin ? "transcription" : "realtime", audio: { input: { noise_reduction: type ? { type } : null } } } }));
  }

  /** Final: no further events reach the handler, pending items resolve as rejected, a pending SDP exchange aborts. */
  close() {
    this.handler = () => {};
    this.abort.abort();
    if (this.dc) this.dc.onmessage = this.dc.onopen = this.dc.onclose = null;
    if (this.pc) this.pc.ontrack = this.pc.onconnectionstatechange = null;
    try {
      this.dc?.close();
      this.pc?.close();
    } catch {
      /* already closed */
    }
    if (this.inflight) clearTimeout(this.inflight.timer);
    this.queue.forEach((p) => p.resolve("rejected"));
    this.inflight?.resolve("rejected");
    this.queue = [];
    this.inflight = null;
    this.dc = null;
    this.pc = null;
    this.open = false;
    this.responding = false;
    this.playing = false;
    this.resp.reset();
    this.toolBatches = 0;
    this.receiver = null;
    const el = voiceAudio(this.id);
    el.srcObject = null;
  }
}
