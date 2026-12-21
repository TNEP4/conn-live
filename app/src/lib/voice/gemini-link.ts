// B213: the browser half of the Gemini Live 1 host. It wires the translator (gemini.ts) to the world:
// - Gemini: a BidiGenerateContent WebSocket opened with the ephemeral token the room server minted (the long-lived key
//   never reaches the browser; the token locks the model and the whole setup, and starts at most a few sessions).
// - The ears: an OpenAI transcription session over WebRTC on the mic (the turn source, as the thin host's).
// - The mic: an AudioWorklet that sends 16 kHz PCM16 in 40 ms chunks.
// - The player: 24 kHz PCM16 scheduled in Web Audio, then through a loopback RTCPeerConnection into the voice's <audio>
//   element. Echo cancellation in Chrome works against audio the page plays from a WebRTC remote track, not against Web
//   Audio output (crbug 687574): through the loopback, the host's voice reaches the speakers the way OpenAI's does, so
//   the mic's AEC (getUserMedia echoCancellation) sees it, and B93's ducking, muting and the B143 opener hold
//   (jitterBufferTarget on the loopback's receiver) work on the same element and receiver as before.
// To the voice session it is a data channel (`GeminiChannel`): JSON OpenAI client events in, OpenAI server events out.
import { audioCtx } from "../audio";
import { GeminiBridge, LevelMatch, SetupGate, type Player, type Turns } from "./gemini";
import { GeminiConn, type Sock } from "./gemini-conn";
import type { RtEvent } from "./session";

/** What /api/session returns for a Gemini host (server/realtime.mjs mintGemini) */
export type GeminiStart = { token: string; url: string; model: string; instructions?: string; eagerness?: string; uses?: number; turns?: Turns; transcribe?: boolean; max_output_tokens?: number | "inf"; ears_turn_detection?: Record<string, unknown> | null };

const KEEPALIVE_MS = 30_000; // Bidi closes a session after 120 s with no client message (probed); a silent chunk outside an activity counts and adds nothing to the context
const SILENT_CHUNK = btoa(String.fromCharCode(...new Uint8Array(1280)));

/** The voice session's view of the link: a data channel that speaks OpenAI. */
export class GeminiChannel {
  readyState: "connecting" | "open" | "closing" | "closed" = "connecting";
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  private _onopen: (() => void) | null = null;
  private early: RtEvent[] = [];
  private onSend: (ev: RtEvent) => void;
  private onClose: () => void;
  constructor(onSend: (ev: RtEvent) => void, onClose: () => void) {
    this.onSend = onSend;
    this.onClose = onClose;
  }
  get onopen() {
    return this._onopen;
  }
  /** the voice session sets its handlers after the link is made: an open that came first is not lost */
  set onopen(fn: (() => void) | null) {
    this._onopen = fn;
    if (fn && this.readyState === "open") queueMicrotask(() => this.flushEarly());
  }
  send(data: string) {
    if (this.readyState !== "open") return;
    this.onSend(JSON.parse(data));
  }
  deliver(ev: RtEvent) {
    if (this.readyState === "closed") return;
    if (!this.onmessage || (this.readyState === "open" && !this._onopen)) return void this.early.push(ev);
    this.onmessage({ data: JSON.stringify(ev) });
  }
  markOpen() {
    if (this.readyState !== "connecting") return;
    this.readyState = "open";
    if (this._onopen) this.flushEarly();
  }
  private flushEarly() {
    const evs = this.early;
    this.early = [];
    for (const ev of evs) this.onmessage?.({ data: JSON.stringify(ev) });
    this._onopen?.();
  }
  /** the far end went away (the voice session reports it closed) */
  lost() {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.onclose?.();
  }
  close() {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.onClose();
  }
}

/* ------------------------------------------------------------------ the player */

const fromB64 = (b64: string) => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const toB64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** 24 kHz PCM16 in order, gapless, into `out`. Reports started (first sound of a reply), stopped (played out after its
 *  end) and cleared (cut here). */
export class PcmPlayer implements Player {
  private endAt = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private cur: string | null = null;
  private ended = new Set<string>();
  private stopTimer: ReturnType<typeof setTimeout> | undefined;
  private ctx: AudioContext;
  private out: AudioNode;
  private report: (state: "started" | "stopped" | "cleared", resp: string) => void;
  /** B221: each reply at the gain that matches the OpenAI voice's loudness (set as it starts, never mid-line) */
  private level = new LevelMatch();
  private gain: GainNode | null;
  constructor(ctx: AudioContext, out: AudioNode, report: (state: "started" | "stopped" | "cleared", resp: string) => void) {
    this.ctx = ctx;
    this.out = out;
    this.gain = out instanceof GainNode ? out : null;
    this.report = report;
  }
  push(resp: string, b64: string) {
    const bytes = fromB64(b64);
    const n = bytes.length >> 1;
    if (!n) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
    const buf = this.ctx.createBuffer(1, n, 24000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) ch[i] = view.getInt16(i * 2, true) / 32768;
    if (this.cur !== resp) {
      if (this.cur !== null) { this.level.done(); this.report("stopped", this.cur); } // a reply that follows straight on: one ends, one starts
      this.cur = resp;
      if (this.gain) this.gain.gain.setValueAtTime(10 ** (this.level.gainDb() / 20), this.ctx.currentTime);
      this.report("started", resp);
    }
    this.level.add(b64);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.out);
    const at = Math.max(this.ctx.currentTime + 0.03, this.endAt);
    src.start(at);
    this.endAt = at + buf.duration;
    this.sources.add(src);
    src.onended = () => this.sources.delete(src);
    this.armStop();
  }
  end(resp: string) {
    this.ended.add(resp);
    if (this.ended.size > 50) this.ended.delete(this.ended.values().next().value!);
    this.armStop();
  }
  private armStop() {
    clearTimeout(this.stopTimer);
    const resp = this.cur;
    if (!resp || !this.ended.has(resp)) return;
    const left = Math.max(0, (this.endAt - this.ctx.currentTime) * 1000);
    this.stopTimer = setTimeout(() => {
      if (this.cur !== resp) return;
      if (this.ctx.currentTime < this.endAt - 0.005) return this.armStop();
      this.cur = null;
      this.level.done();
      this.report("stopped", resp);
    }, left + 20);
  }
  clear() {
    clearTimeout(this.stopTimer);
    for (const s of this.sources) {
      try { s.stop(); } catch { /* not started */ }
    }
    this.sources.clear();
    this.endAt = 0;
    const was = this.cur;
    this.cur = null;
    this.level.reset(); // review P3: a cut reply teaches the loudness nothing
    if (was) this.report("cleared", was);
  }
}

/** Web Audio -> a local RTCPeerConnection pair -> a remote track: what the AEC can see (see the header). */
export async function loopback(ctx: AudioContext, onTrack: (receiver: RTCRtpReceiver, stream: MediaStream) => void) {
  const dest = ctx.createMediaStreamDestination();
  const gain = ctx.createGain();
  // B221: the reply's gain, then a limiter: a boosted peak never clips (as the director's clips, lib/audio.ts)
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.08;
  gain.connect(limiter).connect(dest);
  const a = new RTCPeerConnection();
  const b = new RTCPeerConnection();
  a.onicecandidate = (e) => { if (e.candidate) void b.addIceCandidate(e.candidate).catch(() => {}); };
  b.onicecandidate = (e) => { if (e.candidate) void a.addIceCandidate(e.candidate).catch(() => {}); };
  b.ontrack = (e) => onTrack(e.receiver, e.streams[0] ?? new MediaStream([e.track]));
  const track = dest.stream.getAudioTracks()[0];
  a.addTrack(track, dest.stream);
  const offer = await a.createOffer();
  await a.setLocalDescription(offer);
  await b.setRemoteDescription(offer);
  const answer = await b.createAnswer();
  await b.setLocalDescription(answer);
  await a.setRemoteDescription(answer);
  return { input: gain as AudioNode, pc: b, close: () => { try { a.close(); b.close(); gain.disconnect(); limiter.disconnect(); track.stop(); } catch { /* closed */ } } };
}

/* ------------------------------------------------------------------ the mic */

// 16 kHz PCM16 mono in 40 ms chunks, averaged down from the context's rate (a box filter: enough for speech)
const WORKLET = `class Mic16 extends AudioWorkletProcessor {
  constructor() { super(); this.step = sampleRate / 16000; this.pos = 0; this.sum = 0; this.k = 0; this.out = new Int16Array(640); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.k++; this.pos += 1;
      if (this.pos >= this.step) {
        this.pos -= this.step;
        const v = Math.max(-1, Math.min(1, this.sum / this.k));
        this.sum = 0; this.k = 0;
        this.out[this.n++] = v < 0 ? v * 32768 : v * 32767;
        if (this.n === this.out.length) { this.port.postMessage(this.out.buffer.slice(0)); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('fermi-mic16', Mic16);`;
let workletLoaded: Promise<void> | null = null;
export async function micTap(ctx: AudioContext, mic: MediaStream, onChunk: (b64: string) => void) {
  workletLoaded ??= ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" })));
  await workletLoaded;
  const src = ctx.createMediaStreamSource(mic);
  const node = new AudioWorkletNode(ctx, "fermi-mic16", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
  const sink = ctx.createGain();
  sink.gain.value = 0; // pulled by the graph, heard by nobody
  src.connect(node);
  node.connect(sink);
  sink.connect(ctx.destination);
  node.port.onmessage = (e) => onChunk(toB64(new Uint8Array(e.data as ArrayBuffer)));
  return () => { try { node.port.onmessage = null; src.disconnect(); node.disconnect(); sink.disconnect(); } catch { /* gone */ } };
}

/* ------------------------------------------------------------------ the ears */

async function ears(key: string, mic: MediaStream, onEvent: (ev: RtEvent) => void, signal: AbortSignal, keep: (close: () => void) => void) {
  const pc = new RTCPeerConnection();
  const dc = pc.createDataChannel("oai-events");
  keep(() => { try { dc.onclose = null; dc.close(); pc.close(); } catch { /* closed */ } }); // closed with the link, whatever happens next
  pc.addTrack(mic.getAudioTracks()[0], mic);
  dc.onmessage = (e) => {
    try { onEvent(JSON.parse(e.data)); } catch (err) { console.warn(err); }
  };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  // the ephemeral key carries the transcription session: no model parameter (as the live captions session)
  const res = await fetch("https://api.openai.com/v1/realtime/calls", { method: "POST", body: offer.sdp, signal, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/sdp" } });
  if (!res.ok) throw new Error(`the host's ears (OpenAI transcription) refused: ${(await res.text()).slice(0, 200)}`);
  await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
  // open, or failed: the channel closing first, the peer failing, the call closed, or 15 s
  const opened = dc.readyState === "open" ? Promise.resolve() : new Promise<void>((resolve, reject) => {
    const fail = (why: string) => { clearTimeout(timer); reject(new Error(`the host's ears did not connect: ${why}`)); };
    const timer = setTimeout(() => fail("no answer in 15 s"), 15_000);
    dc.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    dc.addEventListener("close", () => fail("their channel closed"), { once: true });
    pc.addEventListener("connectionstatechange", () => { if (["failed", "closed"].includes(pc.connectionState)) fail(`the connection ${pc.connectionState}`); });
    signal.addEventListener("abort", () => fail("the call closed"), { once: true });
  });
  void opened.catch(() => {}); // awaited by the link; a failure there releases both transports
  return { pc, dc, opened, send: (ev: RtEvent) => { if (dc.readyState === "open") dc.send(JSON.stringify(ev)); } };
}

/* ------------------------------------------------------------------ the link */

/** Connect a Gemini host. `earsKey`: the ears' OpenAI key in hybrid turns (none in native turns). Every resource is
 *  released if startup fails or `signal` aborts (the voice session closed meanwhile). */
export async function startGemini(o: {
  earsKey: string | null;
  mic: MediaStream;
  gemini: GeminiStart;
  onTrack: (receiver: RTCRtpReceiver, stream: MediaStream) => void;
  signal: AbortSignal;
}): Promise<{ pc: RTCPeerConnection; channel: GeminiChannel }> {
  const ctx = audioCtx();
  const hybrid = o.gemini.turns !== "gemini"; // B215: hybrid is the default
  let conn: GeminiConn | null = null; // B277: the connection's life (gemini-conn.ts): resumed before it ends, at a quiet moment
  let closing = false;
  let lastSent = Date.now();
  const gate = new SetupGate(); // nothing reaches Gemini before the current socket's setupComplete, in order
  const cleanups: (() => void)[] = [];
  const keep = (c: () => void) => { if (closing) c(); else cleanups.push(c); };
  const wire = {
    send: (msg: Record<string, unknown>, onSent?: () => void) => {
      if (closing) return;
      lastSent = Date.now();
      gate.send(JSON.stringify(msg), onSent);
    },
  };
  let bridge: GeminiBridge | null = null;
  const channel = new GeminiChannel((ev) => bridge?.clientEvent(ev), () => shut());
  function shut() {
    if (closing) return;
    closing = true;
    gate.hold();
    bridge?.close();
    player?.clear();
    conn?.close();
    for (const c of cleanups.splice(0)) c();
  }
  const aborted = () => { if (o.signal.aborted || closing) throw new DOMException("the voice session closed", "AbortError"); };
  o.signal.addEventListener("abort", shut, { once: true });
  let player: PcmPlayer | null = null;
  // index.ts renews the whole voice on this message (as at OpenAI's 60-minute cap): a fresh token and session
  const giveUp = (why?: string) => {
    if (closing) return;
    channel.deliver({ type: "error", error: { type: "gemini", message: `Gemini Live reached its maximum duration (${why || "connection ended"}): renewing` } });
    shut();
    channel.lost();
  };
  // B277: renewed before the session's maximum duration, at a quiet moment (gemini-conn.ts): renewed the same way, but
  // not an error (a feed RT line, not ERROR)
  const renewNow = (why: string) => {
    if (closing) return;
    channel.deliver({ type: "conn.renew", event_id: `renew_${Date.now()}`, why });
    shut();
    channel.lost();
  };
  try {
    const loop = await loopback(ctx, o.onTrack);
    keep(loop.close);
    aborted();
    player = new PcmPlayer(ctx, loop.input, (state, resp) => bridge?.audio(state, resp));
    let e: Awaited<ReturnType<typeof ears>> | null = null;
    if (hybrid) {
      if (!o.earsKey) throw new Error("hybrid turns need the ears' OpenAI key");
      e = await ears(o.earsKey, o.mic, (ev) => bridge?.earsEvent(ev), o.signal, keep);
      aborted();
      // the ears gone (OpenAI closed their channel): nothing finds the turns any more, so the voice is renewed
      e.dc.onclose = () => giveUp("the ears' connection closed");
    }
    bridge = new GeminiBridge(wire, { send: e ? e.send : () => {} }, player, (ev) => channel.deliver(ev), {
      instructions: o.gemini.instructions, eagerness: o.gemini.eagerness, turns: o.gemini.turns, earsTurnDetection: o.gemini.ears_turn_detection, transcribe: o.gemini.transcribe, model: o.gemini.model,
      maxOutput: o.gemini.max_output_tokens, onRenew: (why) => giveUp(why),
    });
    const b = bridge;
    keep(await micTap(ctx, o.mic, (b64) => b.micChunk(b64)));
    aborted();
    const keepalive = setInterval(() => {
      if (Date.now() - lastSent >= KEEPALIVE_MS - 1000 && conn?.ws?.readyState === WebSocket.OPEN) wire.send({ realtimeInput: { audio: { data: SILENT_CHUNK, mimeType: "audio/pcm;rate=16000" } } });
    }, 5000);
    keep(() => clearInterval(keepalive));

    conn = new GeminiConn({
      url: `${o.gemini.url}?access_token=${encodeURIComponent(o.gemini.token)}`,
      model: o.gemini.model,
      uses: o.gemini.uses ?? 1,
      socket: (url) => new WebSocket(url) as unknown as Sock,
      gate,
      bridge: b,
      giveUp: (why) => giveUp(why),
      renew: (why) => renewNow(why),
      log: (line) => console.info(line),
    });
    await Promise.all([conn.start(), e?.opened]);
    aborted();
    channel.deliver(b.sessionEvent());
    channel.markOpen();
    // the call's health: the ears' connection in hybrid turns (it carries the mic), else the loopback's
    return { pc: e ? e.pc : loop.pc, channel };
  } catch (err) {
    shut();
    throw err;
  }
}
