// B277: the Gemini Live connection's life, apart from the DOM so it is tested with a mocked socket
// (test/s19-runtime.test.mjs). gemini-link.ts gives it the real WebSocket; the bridge (gemini.ts) is the translator.
//
// Test 7 (17 Dec): Live 1 ended the connection twice, 11.4 and 10.6 minutes in (17:57:00, 18:07:35), with no GoAway
// the app saw, and the resumption after the end was refused ("1008: BidiGenerateContent session not found or
// expired"), so the whole voice was renewed, about 4 s, the second time exactly on the human's "Conn, please focus us back on
// the canvas". Probed the same day (scratchpad probes, sessions kept open on silent keepalives, no GoAway seen in any):
// one ended at 8.7 minutes ("1011 Deadline expired") and its resumption was refused the same way; one resumed by the
// client at 9.0 minutes carried on at once with everything said so far, then ended 12.3 minutes after the session
// began, and that resumption was refused too; a third, resumed at 4.0 minutes, also ended at 12.3. The limit is the SESSION's (about 9 to 12 minutes; a resumption carries
// the session on, it does not restart the clock), and an ended session cannot be resumed. So:
// - the session is renewed whole BEFORE its end, at a quiet moment: from RENEW_AFTER_MS (7.5 min after it began) the
//   link waits until nothing is in flight or playing and the human is not speaking (bridge.quiet()), and by
//   HARD_AFTER_MS (8.5 min) it renews anyway. Renewed whole (renew: a fresh token and session, index.ts), which reads
//   the recent conversation from the room and is asked for any answer still owed;
// - a GoAway, if Gemini sends one, or a dropped connection, is carried into a new connection of the same session (the
//   handle), at a quiet moment within the GoAway's time; a turn caught in that gap is replayed into the new connection
//   by the bridge (reconnecting / reconnected). A refused resumption renews the voice whole (giveUp).
import type { SetupGate } from "./gemini";

/** the WebSocket as this file uses it (the browser's, or a test's) */
export type Sock = {
  readyState: number;
  binaryType?: string;
  send: (s: string) => void;
  close: (code?: number) => void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
};
/** what the connection asks of the translator */
export type ConnBridge = {
  serverMessage: (m: Record<string, any>) => void;
  reconnecting: () => void;
  reconnected: () => void;
  quiet: () => boolean;
};
export type ConnOpts = {
  /** the Bidi URL with its token */
  url: string;
  model: string;
  /** sessions the token may start: the first, and resumptions */
  uses: number;
  socket: (url: string) => Sock;
  gate: SetupGate;
  bridge: ConnBridge;
  /** the resumption failed or the token is used up: the link renews the whole voice */
  giveUp: (why: string) => void;
  /** the session is near its maximum duration and this is a quiet moment: the link renews the whole voice now */
  renew: (why: string) => void;
  /** B277 review: the whole room is quiet too (no clip playing or queued, no tool batch running, no turn being judged:
   *  a whole renewal resets the scheduler). Default: the hook index.ts sets (setRoomQuiet) */
  roomQuiet?: () => boolean;
  /** a feed line about the connection (renewed, resumed) */
  log?: (line: string) => void;
  now?: () => number;
  renewAfterMs?: number;
  hardAfterMs?: number;
  connectMs?: number;
  tickMs?: number;
};

const ls = (k: string) => Number((globalThis as { localStorage?: Storage }).localStorage?.getItem(k)) || 0;
/** from this age a session is renewed at the first quiet moment (fermi.geminiRenewMs overrides it, to test) */
export const RENEW_AFTER_MS = ls("fermi.geminiRenewMs") || 7.5 * 60_000;
/** past this age it is renewed whatever is going on: its end, which cannot be resumed, would cost more */
export const HARD_AFTER_MS = ls("fermi.geminiHardMs") || 8.5 * 60_000;
export const CONNECT_MS = 15_000; // a connection (or a resumption) that has not answered its setup by then has failed
const GOAWAY_MARGIN_MS = 3000;
let roomQuietHook: () => boolean = () => true;
/** index.ts: what the room's scheduler says about quiet (scheduler.roomQuiet) */
export const setRoomQuiet = (fn: () => boolean) => { roomQuietHook = fn; };

export class GeminiConn {
  ws: Sock | null = null;
  handle: string | null = null;
  resumes = 0;
  closing = false;
  /** when the session began (its first connection answered its setup) */
  since = 0;
  private o: ConnOpts;
  private now: () => number;
  private resuming: Promise<void> | null = null;
  private due: { by: number; why: string; whole: boolean } | null = null;
  private tick: ReturnType<typeof setInterval> | undefined;
  private age: ReturnType<typeof setTimeout> | undefined;
  constructor(o: ConnOpts) {
    this.o = o;
    this.now = o.now ?? (() => Date.now());
  }

  /** the first connection: resolves on its setupComplete */
  start() {
    return this.connect(false);
  }
  close() {
    if (this.closing) return;
    this.closing = true;
    this.stopWatch();
    clearTimeout(this.age);
    try { this.ws?.close(1000); } catch { /* closed */ }
    this.ws = null;
  }

  private decode(data: unknown): Record<string, any> | null {
    try { return JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer)); } catch { return null; }
  }

  /** connect (or resume): resolves on setupComplete, fails after connectMs */
  connect(resume: boolean): Promise<void> {
    const { gate, bridge } = this.o;
    return new Promise<void>((resolve, reject) => {
      gate.hold();
      const sock = this.o.socket(this.o.url);
      sock.binaryType = "arraybuffer";
      this.ws = sock;
      let ready = false;
      const timer = setTimeout(() => { if (!ready) { try { sock.close(1000); } catch { /* closed */ } reject(new Error("Gemini Live did not answer its setup in 15 s")); } }, this.o.connectMs ?? CONNECT_MS);
      sock.onopen = () => sock.send(JSON.stringify({ setup: { model: this.o.model.startsWith("models/") ? this.o.model : `models/${this.o.model}`, ...(resume && this.handle ? { sessionResumption: { handle: this.handle } } : {}) } }));
      sock.onmessage = (ev) => {
        const m = this.decode(ev.data);
        if (!m || this.ws !== sock) return;
        if (m.setupComplete && !ready) {
          ready = true;
          clearTimeout(timer);
          gate.ready((s) => sock.send(s));
          if (!resume) { this.since = this.now(); this.armAge(); } // the session's clock: a resumption does not restart it
          resolve();
        }
        if (m.sessionResumptionUpdate?.resumable !== false && m.sessionResumptionUpdate?.newHandle) this.handle = m.sessionResumptionUpdate.newHandle;
        // the connection ends soon: carry on in a new one with everything said so far, at a quiet moment within its time
        if (m.goAway) this.renewWithin(Math.max(0, (parseFloat(String(m.goAway.timeLeft || "10")) || 10) * 1000 - GOAWAY_MARGIN_MS), "the connection's time ran out (GoAway)", false);
        bridge.serverMessage(m);
      };
      sock.onerror = () => { if (!ready) { clearTimeout(timer); reject(new Error("the Gemini Live connection failed")); } };
      sock.onclose = (ev) => {
        clearTimeout(timer);
        if (!ready) return reject(new Error(`Gemini Live refused the session (${ev.code}${ev.reason ? `: ${ev.reason.slice(0, 160)}` : ""})`));
        if (this.ws === sock && !this.closing) { gate.hold(); void this.resumeNow(ev.reason || `closed ${ev.code}`); }
      };
    });
  }

  /** the session's age: renewed whole from renewAfterMs at a quiet moment, by hardAfterMs at the latest */
  private armAge() {
    clearTimeout(this.age);
    const after = this.o.renewAfterMs ?? RENEW_AFTER_MS;
    const hard = Math.max(after, this.o.hardAfterMs ?? HARD_AFTER_MS);
    // B277 review: the deadline counts from the session's start, so a timer the browser ran late renews at once if overdue
    this.age = setTimeout(() => this.renewWithin(Math.max(0, this.since + hard - this.now()), "the session nears its maximum duration", true), after);
  }

  /** at the first quiet moment within `ms`: renew the whole voice (`whole`), or resume this session on a new connection.
   *  A whole renewal wins over a resumption; a later deadline never pushes back an earlier one. */
  renewWithin(ms: number, why: string, whole: boolean) {
    if (this.closing) return;
    const by = this.now() + ms;
    if (this.due) {
      this.due = { by: Math.min(by, this.due.by), why: whole || !this.due.whole ? why : this.due.why, whole: whole || this.due.whole };
      return;
    }
    this.due = { by, why, whole };
    const check = () => {
      if (this.closing || !this.due) return this.stopWatch();
      if (this.resuming) return; // one already under way (the old socket closed meanwhile)
      const late = this.now() >= this.due.by;
      const quiet = this.o.bridge.quiet() && (!this.due.whole || (this.o.roomQuiet ?? roomQuietHook)());
      if (!quiet && !late) return;
      const { why: w, whole: all } = this.due;
      this.stopWatch();
      const at = `${(Math.round((this.now() - this.since) / 6000) / 10).toFixed(1)} min into the session`;
      if (all) { clearTimeout(this.age); this.o.renew(`${w}, ${at}: renewed ${late ? 'at its deadline' : 'at a quiet moment'}`); return; }
      this.o.log?.(`Gemini Live: ${w}, ${at}: resuming ${late ? 'at its deadline' : 'at a quiet moment'}`);
      void this.resumeNow(w);
    };
    this.tick = setInterval(check, this.o.tickMs ?? 250);
    check();
  }
  private stopWatch() {
    clearInterval(this.tick);
    this.tick = undefined;
    this.due = null;
  }

  /** a new connection for the same session (its handle); refused or used up: the whole voice is renewed */
  resumeNow(why?: string): Promise<void> {
    return (this.resuming ??= (async () => {
      // a whole renewal still due stays due (the session's clock runs on); a resumption that was due is this one
      const due = this.due?.whole ? this.due : null;
      this.stopWatch();
      if (!this.handle || this.resumes + 1 >= this.o.uses) return this.o.giveUp(why || "the connection ended");
      this.resumes++;
      const old = this.ws;
      this.ws = null; // what is sent meanwhile waits behind the gate
      this.o.gate.hold();
      try { old?.close(1000); } catch { /* closed */ }
      this.o.bridge.reconnecting(); // a reply in flight on the old connection is over; a turn not answered is heard again
      try {
        await this.connect(true);
        this.o.bridge.reconnected();
      } catch (err) {
        this.o.giveUp(String((err as Error).message));
      } finally {
        this.resuming = null;
      }
      if (due && !this.closing) this.renewWithin(Math.max(0, due.by - this.now()), due.why, true);
    })());
  }
}
