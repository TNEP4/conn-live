// Pure voice bookkeeping (no DOM, no imports), unit-tested under node:test in test/unit.test.mjs.

/** How an injected item ended: only `ok` (the realtime server acknowledged it) counts as delivered. */
export type Outcome = "ok" | "rejected" | "timeout";
export type RoomGate = { room: string; paused: boolean; held?: boolean };
/** End was pressed (or the room is over): nothing new starts but the goodbye. */
export const roomOver = (room: string) => room === "ending" || room === "ended";
export type SessionGate = { open: boolean; injecting: boolean; tools: boolean };

/** May this request start a response now (decision 10)? Never while the session's items or tool batch are in flight. */
export function mayRespond(kind: string, unsolicited: boolean, s: SessionGate | undefined, r: RoomGate): boolean {
  if (!s?.open || s.injecting || s.tools) return false;
  if (r.room === "ended" || (r.room === "ending" && kind !== "goodbye")) return false;
  if (r.held && kind !== "goodbye") return false; // on hold nothing starts but a goodbye
  return !(unsolicited && r.paused);
}

/** The human's last turn ended after the host's last reply began, and they are not talking now: it still needs an
 *  answer (a gate that opened after the turn ended, so no auto-response ever started). */
export const owesAnswer = (turnEndAt: number, lastResponseAt: number, humanTalking: boolean) => turnEndAt > 0 && !humanTalking && turnEndAt > lastResponseAt;

/** Director clips are unsolicited speech: never during a pause or once End has started (decisions 5, 10). */
export const mayPlayClip = (r: RoomGate) => !roomOver(r.room) && !r.paused && !r.held;

export type Inject = { id: string; item: Record<string, unknown>; respond?: "now" | "when_idle" | "no"; to?: string; waiting?: string[]; solicited?: boolean; steer?: boolean; route?: boolean };
type Entry = { msg: Inject; left: Set<string> | null; done: Set<string>; tries: Map<string, number> };

const MAX_TRIES = 3;
const MAX_KEPT = 200;

/**
 * Server injects, tracked per message and recipient until that recipient's session acknowledges them. The server's
 * pending list (snapshot `pending_injects`) is the truth after a reconnect. An explicit recipient that is not
 * connected keeps its message waiting: the host never stands in for it.
 */
export class Inbox {
  private pending = new Map<string, Entry>();

  announce(msg: Inject) {
    if (!msg?.id || this.pending.has(msg.id)) return;
    this.pending.set(msg.id, { msg, left: msg.waiting ? new Set(msg.waiting) : null, done: new Set(), tries: new Map() });
    while (this.pending.size > MAX_KEPT) this.pending.delete(this.pending.keys().next().value!);
  }

  /** A snapshot: anything the server no longer lists was acknowledged; the rest is retried from scratch. */
  reconcile(list: Inject[]) {
    const ids = new Set(list.map((m) => m.id));
    for (const id of this.pending.keys()) if (!ids.has(id)) this.pending.delete(id);
    for (const m of list) {
      const e = this.pending.get(m.id);
      if (!e) this.announce(m);
      else {
        if (m.waiting) e.left = new Set(m.waiting);
        e.tries.clear();
      }
    }
  }

  /** A session (re)opened: its failed deliveries get fresh tries. */
  opened(voice: string) {
    for (const e of this.pending.values()) e.tries.delete(voice);
  }

  /** The voice that answers a message: its explicit target, else the host. */
  static responder(msg: Inject, host: string | undefined) {
    return msg.to && msg.to !== "all" ? msg.to : host;
  }

  /** (message, recipient) pairs to send now, given the connected voices. */
  due(voices: string[], host: string | undefined): { msg: Inject; to: string }[] {
    const out: { msg: Inject; to: string }[] = [];
    for (const e of this.pending.values()) {
      const targets = e.left ? [...e.left] : e.msg.to === "all" ? voices : [e.msg.to ?? host];
      for (const t of targets) if (t && voices.includes(t) && !e.done.has(t) && (e.tries.get(t) ?? 0) < MAX_TRIES) out.push({ msg: e.msg, to: t });
    }
    return out;
  }

  /** Record an outcome. `first` = first acknowledgement from this recipient; `retry` / `gave_up` after a failure. */
  settle(id: string, voice: string, outcome: Outcome): { msg: Inject; result: "first" | "dup" | "retry" | "gave_up" } | null {
    const e = this.pending.get(id);
    if (!e) return null;
    if (outcome === "ok") {
      if (e.done.has(voice)) return { msg: e.msg, result: "dup" };
      e.done.add(voice);
      e.left?.delete(voice);
      if (e.left?.size === 0 || (!e.left && e.msg.to !== "all")) this.pending.delete(id);
      return { msg: e.msg, result: "first" };
    }
    if (e.done.has(voice)) return { msg: e.msg, result: "dup" };
    const n = (e.tries.get(voice) ?? 0) + 1;
    e.tries.set(voice, n);
    return { msg: e.msg, result: n >= MAX_TRIES ? "gave_up" : "retry" };
  }

  get size() {
    return this.pending.size;
  }
}

/* ------------------------------------------------------------------ the active response (contract v1.2, dogfood #2) */

export type RtOut = { type: string; [k: string]: unknown };
export type Resp = { id: string; at: number; audio: boolean; tool: boolean; cancelled: boolean; audioAt?: number };

/**
 * One voice session's response, as the realtime server sees it: `pending` from our response.create until
 * response.created (or an error naming it), `active` from response.created until response.done. A cancel is sent only
 * for an active response, once; a cancel asked for while a create is pending is sent the moment the response exists.
 * Nothing is ever cancelled after its response.done, so "no active response" cannot come from us.
 */
export class ResponseTrack {
  active: Resp | null = null;
  pending: string | null = null;
  /** when a cancel was asked for a create still pending (0 = none); it only applies to a response that follows soon,
   *  so it can never hit a later, unrelated response (the server's own answer to the human's next turn) */
  private cancelOnCreate = 0;
  static CANCEL_PENDING_MS = 2000;

  requested(eventId: string) {
    this.pending = eventId;
    this.cancelOnCreate = 0;
  }
  /** response.created; returns the cancel to send when one was asked for before the response existed */
  created(id: string, at: number): RtOut | null {
    this.pending = null;
    this.active = { id, at, audio: false, tool: false, cancelled: false };
    const asked = this.cancelOnCreate;
    this.cancelOnCreate = 0;
    if (!asked || at - asked > ResponseTrack.CANCEL_PENDING_MS) return null;
    return this.cancel();
  }
  output(kind: "audio" | "tool", at = Date.now()) {
    if (!this.active) return;
    if (kind === "audio" && !this.active.audio) this.active.audioAt = at;
    this.active[kind] = true;
  }
  done(id?: string) {
    if (!id || this.active?.id === id) this.active = null;
  }
  /** an error naming our response.create: nothing is pending any more */
  failed(eventId?: string) {
    if (!eventId || eventId !== this.pending) return false;
    this.pending = null;
    this.cancelOnCreate = 0;
    return true;
  }
  /** the cancel to send now, or null (none active, already cancelled; a pending create is cancelled once it exists) */
  cancel(now = Date.now()): RtOut | null {
    if (this.active && !this.active.cancelled) {
      this.active.cancelled = true;
      return { type: "response.cancel", response_id: this.active.id };
    }
    if (!this.active && this.pending) this.cancelOnCreate = now;
    return null;
  }
  get busy() {
    return !!this.active || !!this.pending;
  }
  /** a pre-emption asked for while our create is pending (a hold or steer landed between create and created) */
  private deferred: { why: string; at: number } | null = null;
  defer(why: string, now: number) {
    if (this.pending && !this.active) this.deferred = { why, at: now };
    return !!this.deferred;
  }
  /** on response.created: the deferred pre-emption, if it is still fresh */
  takeDeferred(at: number): string | null {
    const d = this.deferred;
    this.deferred = null;
    return d && at - d.at <= ResponseTrack.CANCEL_PENDING_MS ? d.why : null;
  }
  reset() {
    this.deferred = null;
    this.active = null;
    this.pending = null;
    this.cancelOnCreate = 0;
  }
}

/** A steer that lands may replace a response nobody has heard yet: created recently, no audio, no tool call. */
export const PREEMPT_MS = 2500;
export const preemptable = (r: Resp | null, now: number, windowMs = PREEMPT_MS) => !!r && !r.audio && !r.tool && !r.cancelled && now - r.at < windowMs;

/* ------------------------------------------------------------------ B14: the host's filler guard */

// 10 Dec: 10 of Conn's 17 spoken turns opened with an announcement that commits to nothing ("Okay, let me think through
// how to...", "let me lock that in", "I'll check with Claude"). The realtime model says it as its own first output item,
// before the answer or the tool call. Persona rules against it came back twice (docs/iterations.md), so this is a
// structural guard: a reply whose first words are such an opener is muted before anyone hears it. B81 (11 Dec): it is not
// cancelled there and then, because the announcement is often the front of the very tool call the human asked for ("Sure,
// I'll bring that" was cut, and the list never opened). A tool call runs; only a reply of words alone is asked again.
const FILLER_LEAD = String.raw`(?:(?:okay|ok|alright|all right|sure|got it|right|yes|yeah|great|perfect|understood|absolutely|of course|mm hm|so|well|good|cool)\s+)*`;
// B143 (15 Dec): "Let me switch the view to a focused layout", "let's adjust the view", "Sure, I can handle that window"
// B190 (16 Dec, Test 2): "I'll finish those remaining changes", "I'll make those changes in sequence", "I'll keep this
// simple": finish, make, keep, do
const FILLER_VERB = String.raw`(?:think|lock|bring|finish|make|keep|do|route|pass|hand|check|look|connect|map|figure|pull|get|see|work|sort|make sure|take|set|line|loop|find|go ahead|open|put|note|jot|capture|record|confirm|unpack|walk|queue|flag|ping|ask|reach out|grab|dig|jump|switch|adjust|close|handle|send|prompt|message)`;
const FILLER_CORE = [
  String.raw`let me (?:just |quickly |now |first |go ahead and |try to )?${FILLER_VERB}`,
  String.raw`let s (?:just |quickly )?${FILLER_VERB}`,
  String.raw`i(?: ll| will| m going to| m gonna| am going to) (?:just |quickly |now |go ahead and |first )?${FILLER_VERB}`,
  String.raw`i can (?:quickly |just )?(?:unpack|look into|check|help with|take care of|route|pass|bring|loop|ping|ask|handle|switch|close)`,
  String.raw`(?:give me |just )?(?:a|one) (?:sec|second|moment)`,
  String.raw`(?:hang|hold) on`,
  // B190: the narration of a change as it happens: "Got it, switching that over for you now", "Alright, pulling that up
  // in the panel", "Opening the chat now". A change verb in -ing with its object or particle right after it ("looking at
  // the numbers, ..." and "making the case..." are answers, so those verbs need a pronoun or a particle)
  String.raw`(?:i m |i am )?(?:now |just )?(?:switching|pulling|bringing|opening|closing|turning|putting|moving|changing|loading|flipping|setting|lining|finishing|updating|adding) (?:that|this|it|those|these|them|everything|things|up|over|back|on|off|to|the|your)\b`,
  String.raw`(?:i m |i am )?(?:now |just )?(?:getting|making|taking|sending|grabbing|checking|looking|handing|passing|queuing|jumping|heading) (?:that|this|it|those|these|them|everything|up|over|back|into|on|off)\b`,
  // B124 (12 Dec 15:52:10): "Got it, I'm staying out of this one so Codex can handle it." after a "say nothing" steer
  String.raw`i(?: ll| will| m| am)(?: just)? (?:stay|staying|keep|keeping|step|stepping) (?:out|quiet|back|aside)`,
];
const FILLER_RE = new RegExp(`^${FILLER_LEAD}(?:${FILLER_CORE.join("|")})\\b`);
const norm = (t: string) => t.toLowerCase().replace(/[’']/g, " ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
/** The reply so far opens with an announcement that commits to nothing (decided on its first words). */
export const fillerOpener = (text: string) => FILLER_RE.test(norm(text));
/** Past this many characters of a reply, its opener is settled: the guard stops looking. */
export const FILLER_LOOK_CHARS = 90;
/** Its audio may have started this long ago at most (the text and the first audio arrive together: probe 10 Dec,
 *  scripts/filler-timing-probe.mjs, lead 0 ms in 6 of 6); the app mutes the host at once, so at most a syllable plays. */
export const FILLER_AUDIO_MS = 300;
/** A muted reply that has said this much and called no tool is words only: it is cancelled and asked again. */
export const FILLER_WORDS_CHARS = 160;
/**
 * Mute the host's reply now? Only on its opening words, before it calls a tool, while it is young, while at most the
 * first FILLER_AUDIO_MS of it could have played (never over an earlier reply's audio still draining: `playing` with no
 * audio of its own), and at most once per human turn (`used`): a redo that opens the same way plays, so the guard can
 * never silence the host or loop.
 */
export function fillerGuard(o: { transcript: string; resp: Resp | null; now: number; used: boolean; host: boolean; playing: boolean }): boolean {
  const r = o.resp;
  if (!o.host || o.used || !r || r.tool || r.cancelled || o.now - r.at >= PREEMPT_MS || o.transcript.length > FILLER_LOOK_CHARS) return false;
  if (r.audio ? o.now - (r.audioAt ?? 0) > FILLER_AUDIO_MS : o.playing) return false;
  return fillerOpener(o.transcript);
}
/**
 * B118: the voice the human hears. A muted filler's audio goes on playing into a muted element: the scheduler still
 * counts it as playing (its floor drains, its buffer is cleared), but nobody is speaking, so the orb, the tab icon and
 * the "is speaking" line never show it.
 */
export function heardVoice<T extends { id: string; playing: boolean }>(sessions: Iterable<T>, muted: string | null): T | undefined {
  for (const s of sessions) if (s.playing && s.id !== muted) return s;
  return undefined;
}
/**
 * B118: what the orb's "thinking" becomes on a voice event (`false`: cleared, undefined: unchanged). `heard`: the voice
 * is not a muted filler. Audio the human hears ends thinking; a reply done with nothing playing ends it too. A muted
 * filler's audio or end changes nothing: its tool's continuation or its redo is still coming.
 */
export function thinkingAfter(type: string, o: { heard: boolean; voiceTalking: boolean }): false | undefined {
  if (!o.heard) return undefined;
  if (type === "output_audio_buffer.started") return false;
  if (type === "response.done" && !o.voiceTalking) return false;
  return undefined;
}
/**
 * B118 review: the level of the voice the human hears, for the orb's movement and tint. A muted filler's stream is still
 * analysed (its element is muted, the stream is not), so it is left out: the orb neither moves with it nor holds its tint.
 */
export function heardLevel(levels: Record<string, number>, voices: string[], speakingId: string | null, muted: (id: string) => boolean): { level: number; id: string | null } {
  if (speakingId && speakingId !== "director" && levels[speakingId] !== undefined && !muted(speakingId)) return { level: levels[speakingId], id: speakingId };
  return { level: Math.max(0, ...voices.filter((k) => !muted(k)).map((k) => levels[k] || 0)), id: null };
}
/**
 * B118 review: nothing more will be heard for a muted reply, so the orb stops thinking. `replying`: the next response is
 * being made; `responding`, `tools`: this one or its tool calls are still running. A floor that went to someone else
 * (go_quiet, a hand-off) or a tool result that never reached the voice ends it at once: no continuation is coming.
 */
export function mutedReplyOver(o: { replying?: boolean; responding?: boolean; tools?: number; floorAway?: boolean; ackFailed?: boolean }): boolean {
  if (o.floorAway || o.ackFailed) return true;
  return !o.replying && !o.responding && !o.tools;
}
/* B82, B115: the read-back. 11 Dec: Conn said the human's question again before answering it ("What's on the agenda?
   First, ..."); 12 Dec: twice it answered by summarising their whole turn back ("Got it. You want a smoother start that adapts to
   experience, with...", "You are aiming for a lightweight, local record..."). The persona rule against it did not hold,
   so the same guard as the filler mutes a reply that opens by restating the turn: a summarising lead, or five words of
   the human's last turn in a row. Once per human turn, like the filler: the redo plays whatever it says. */
const READBACK_CORE = [
  String.raw`(?:so )?you (?:re |are )?(?:want|wanna|aiming|looking to|looking for|trying to|hoping|saying|describing|asking for|after|proposing|suggesting|thinking about|leaning)`,
  String.raw`(?:so )?you d like`,
  // B143 (15 Dec 12:04:56): "Got it, you're pointing to the agenda; let me think through how to respond."
  String.raw`(?:so )?you (?:re |are )?(?:pointing|referring) (?:to|at)`,
  String.raw`(?:so )?you would like`,
  String.raw`(?:so )?what i (?:m |am )?hearing`,
  String.raw`(?:so )?what i hear`,
  String.raw`(?:so )?it sounds like you`,
  String.raw`sounds like you`,
  String.raw`(?:so )?if i understand`,
  String.raw`(?:so )?to (?:recap|sum up|summari[sz]e)`,
  String.raw`(?:so )?in short you`,
  String.raw`(?:so )?your point is`,
  String.raw`you said`,
  // B124 (12 Dec 15:50:13): "That sounds really frustrating. You had to..." says his complaint back to him
  String.raw`(?:that|this|it) (?:sounds|must be|must have been|is|seems|looks) (?:really |so |very |super |pretty |incredibly )?(?:frustrating|annoying|irritating|tough|rough|hard|painful|difficult|maddening)`,
];
const READBACK_RE = new RegExp(`^${FILLER_LEAD}(?:${READBACK_CORE.join("|")})\\b`);
/** Five words in a row of `heard` (the human's last turn) in the reply's first twelve words. */
const ECHO_RUN = 5;
function echoesTurn(text: string, heard: string): boolean {
  const said = norm(heard).split(" ").filter(Boolean);
  const mine = norm(text).split(" ").filter(Boolean).slice(0, 12);
  if (said.length < ECHO_RUN || mine.length < ECHO_RUN) return false;
  const runs = new Set<string>();
  for (let i = 0; i + ECHO_RUN <= said.length; i++) runs.add(said.slice(i, i + ECHO_RUN).join(" "));
  for (let i = 0; i + ECHO_RUN <= mine.length; i++) if (runs.has(mine.slice(i, i + ECHO_RUN).join(" "))) return true;
  return false;
}
/** The reply so far opens by restating what the human just said (decided on its first words). */
export const readBackOpener = (text: string, heard = "") => READBACK_RE.test(norm(text)) || echoesTurn(text, heard);

/** The outcome line the room asked the host to read back (close_item's `read_back`, or an [OUTCOME] note's quote). */
export function readBackOf(text: string): string | null {
  const m = String(text || "").match(/\("([^"]+\bRight\?)"\)/);
  return m ? m[1] : null;
}
/** The reply so far is (the start of) that required read-back: its first four words match. */
export function isOwedReadBack(transcript: string, owed: string | null | undefined): boolean {
  if (!owed) return false;
  const a = norm(transcript).split(" ").filter(Boolean).slice(0, 4);
  const b = norm(owed).split(" ").filter(Boolean).slice(0, a.length);
  return a.length > 0 && a.join(" ") === b.join(" ");
}

/**
 * Which guard mutes the host's reply now, if any: "filler" (an announcement), "readback" (it restates the turn),
 * "muted" (B124: it tells the human he is muted while he is not; `muted` is his state now) or "meta" (B132: it talks
 * about its own silence or role, or another voice's silence; never asked again, and not bound by `used`). The
 * same limits for both (see fillerGuard): young, before a tool call, at most a syllable heard, once per human turn.
 * `heard`: the words of the turn this reply answers. `owed`: an outcome read-back the room asked for (close_item, B82):
 * it says his words again on purpose, so it is never a read-back.
 */
export function hostGuard(o: { transcript: string; resp: Resp | null; now: number; used: boolean; host: boolean; playing: boolean; heard?: string; owed?: string | null; muted?: boolean; names?: string[]; done?: boolean; director?: boolean; grace?: number }): "filler" | "readback" | "muted" | "meta" | "ack" | "cant" | null {
  const r = o.resp;
  if (!o.host || !r || r.tool || r.cancelled || o.now - r.at >= PREEMPT_MS || o.transcript.length > FILLER_LOOK_CHARS) return null;
  // B163: `grace`, how long after its first audio a mute is still unheard (unheardFor): later, the reply plays whole
  if (r.audio ? o.now - (r.audioAt ?? 0) > (o.grace ?? FILLER_AUDIO_MS) : o.playing) return null;
  // B132: a line about itself is muted every time, a redo included: it is never asked again, so it cannot loop
  if (metaOpener(o.transcript, o.names)) return "meta";
  // B157: "I can't change your Mac's audio device from here" (and a checklist): muted, and asked again to hand it to the
  // director silently; a redo that says it again is muted and not asked a third time. With no director in the room
  // (human and voice only) there is nobody to hand it to: the line stands (B157 review)
  if (o.director !== false && cantOpener(o.transcript)) return o.used ? "meta" : "cant";
  // B143: the turn's one redo opened with "let me think about how to explain..." again: muted, and not asked a third time
  if (o.used) return thinkingAloud(o.transcript) ? "meta" : null;
  // B143: a reply item that is only an acknowledgement ("Understood.", "Happy to help."), judged once it is all said;
  // once per turn (B143 review: it went on with the answer every time, and was asked again every time), and never the
  // answer to his question ("Is the venue booked?" "Yes.")
  if (o.done && bareAck(o.transcript) && !(AFFIRM_ANSWER.test(norm(o.transcript)) && /\?["'”’)\]]*\s*$/.test(String(o.heard || "").trim()))) return "ack";
  if (o.muted === false && staleMuted(o.transcript)) return "muted";
  if (fillerOpener(o.transcript)) return "filler";
  return readBackOpener(o.transcript, o.heard) && !isOwedReadBack(o.transcript, o.owed) ? "readback" : null;
}
/* B157 (15 Dec 16:25:04, the Alpha room): the human, "I can't hear you, Con... my AirPods, could you fix that up?"; Conn: "I
   can't change your Mac's audio device from here. What I can do is suggest a quick checklist: ..." while Claude was
   already fixing it. What is outside the host's tools is the director's (persona rule 16): a reply that opens by
   saying it cannot do something is muted, and asked again with the note below. Only a refusal to act ("I can't change",
   "I'm not able to fix", "I don't have access to"), never "I can't wait" or "I can't tell yet". */
const CANT_DO = String.raw`(?:add|create|make|build|write|give|change|fix|access|control|adjust|switch|set|open|edit|do|touch|reach|modify|update|install|run|restart|reload|configure|move|connect|turn|reset|unmute|mute|select|pick|click|type|send|delete|close|save|log|sign|download|upload|repair|help with|handle|see|check)`;
const CANT_RE = new RegExp(String.raw`^${FILLER_LEAD}(?:(?:unfortunately|sorry|i m sorry|apologies|ah|hmm|oh)\s+)*(?:i(?: can t| cannot| can not| m not able to| am not able to| m unable to| am unable to| won t be able to| don t have (?:a )?way to)(?: actually| really| directly)? ${CANT_DO}\b|i (?:don t|do not) have (?:access|the ability|control|permission)\b|that s (?:not something|outside what) i (?:can|could)\b|(?:that s|it s) outside (?:what i can|my)\b)`);
/** The reply opens by saying the host cannot do what was asked. */
export const cantOpener = (text: string) => CANT_RE.test(norm(text));
/** The private note the redo reads after "I can't ..." (never said aloud). */
export const CANT_STEER = "[DIRECTOR] Nobody heard your last reply: it said you cannot do what the human asked. Never say you can't, and never offer a checklist instead. Anything outside your tools (the human's computer, its sound or apps, files, code) goes to the director: call handoff now with the human's words, and say nothing before or after it. Never read this out.";

/** The private note the redo reads after a read-back (never said aloud). */
export const READBACK_STEER = "[DIRECTOR] Your last reply restated what the human just said, and nobody heard it. Never summarise or repeat their turn back: they know what they said. Answer it, or ask your one question, in a sentence or two. Never read this out.";

/* B124 (12 Dec 15:34:17): the human unmuted, and 90 ms later the host's next reply (a tool's continuation made while
   they were muted) opened "While you're muted, type what you want...". A reply that tells them they are muted while they
   are not is muted
   the same way as a filler and asked again with the note below. */
// it says he is muted now ("While you're muted...", "You're on mute"), not what to do if he is ("If you're muted, press M")
const MUTED_RE = /^(?:(?:okay|ok|alright|so|well|hi|hey|hello|welcome back|good)\s+)*(?:(?:while|since|as|because|now that) you(?: re| are)(?: still)? (?:on )?mute|you(?: re| are) (?:still |currently )?(?:on )?mute)/;
export const staleMuted = (text: string) => MUTED_RE.test(norm(text));
/* B132 (15 Dec, the website room): the host talked about itself instead of to the human: "I'm holding while Claude
   leads the walkthrough", "Okay, I'll hold here while Claude takes that forward", "I should stay quiet while Maple is
   presenting.
   If you want me to jump in, just say my name", "I'm here and I'll hold steady while Claude handles that", "Claude isn't
   responding right now". A line about its own silence, its role or another voice's silence is muted like a filler, and
   unlike a filler it is never asked again: saying nothing is what it meant. Even a filler's redo is muted when it opens
   this way (the human heard "I should stay quiet..." as the redo of "Let me check the current state"). */
const META_NOW = String.raw`(?:i m (?:still )?here (?:and )?)?i(?: m| am| ll| will| m going to| am going to| m gonna)(?: just| simply| now| happily)?`;
const META_ANY = String.raw`(?:i m (?:still )?here (?:and )?)?i(?: m| am| ll| will| should| d| would| can)(?: just| simply| now| happily)?`;
// B132 review: a streamed reply is judged on its first words, so the end of the text so far is not the end of the line
// ("I'll hold" may go on "that thought"): only a sentence end the reply has said (ZEND, from "." "!" "?") closes it
const ZEND = "zzend";
const META_CORE = [
  // holding, standing by, staying out of it, waiting, letting someone else lead: about its own silence
  String.raw`${META_NOW} (?:hold|holding)(?: (?:here|there|steady|back|off|tight|for now|while|until|and|so|now)\b| ${ZEND})`,
  String.raw`${META_ANY} (?:be|stay|staying|keep|keeping|remain|remaining|go|going) (?:quiet|silent|out of (?:it|this|the way)|on the sidelines|in the background)\b`,
  String.raw`${META_NOW} (?:stand|standing) by\b`,
  String.raw`${META_NOW} (?:wait|waiting) (?:for|while|until|here)\b`,
  String.raw`${META_NOW} (?:let|letting) (?:[a-z]+ ){1,3}(?:lead|handle|take|answer|present|finish|speak|talk|continue)\b`,
  String.raw`${META_NOW} (?:step|stepping|hang|hanging|sit|sitting) (?:back|aside|out)\b`,
  String.raw`(?:holding|standing by|staying quiet|going quiet)(?: (?:here|now|while|until|for)\b| ${ZEND})`,
  // its role, offered: "if you want me to jump in, just say my name"
  String.raw`if you (?:want|need) me to (?:jump|chime|step|weigh|come) in\b`,
  String.raw`if you (?:want|need) my (?:take|input|view|help)\b`,
  String.raw`(?:just )?(?:say|call) my name\b`,
  String.raw`i m (?:just )?(?:the|your) (?:host|moderator|facilitator)\b`,
  // B143 (15 Dec, room 3): "I'm here and listening. If you want me specifically, just say Conn", "I'll stay out of its
  // way", "Got it. I'll stay quiet and leave this to Claude", "If you want Codex to respond, just ask it directly",
  // "If you'd like, I can also help you phrase the next check", "let me think about how to respond"
  String.raw`i m (?:still )?(?:here and )?listening\b`,
  String.raw`i m (?:right |still )?here (?:if|whenever|when)\b`,
  String.raw`${META_ANY} (?:be|stay|staying|keep|keeping) out of (?:its|his|her|their|your) way\b`,
  String.raw`${META_NOW} (?:leave|leaving) (?:this|that|it)(?: one)? (?:to|with|for)\b`,
  String.raw`if you (?:want|need|d like|would like) me\b`,
  String.raw`if you (?:d like|would like) i can\b`,
  String.raw`i can (?:also )?help you (?:phrase|word|frame|ask|put|figure out how)\b`,
  String.raw`(?:let me|i ll|i need to) (?:just )?think (?:about |through )?(?:how|the best way) to (?:respond|reply|answer)\b`,
];
/** a yes or no: after his question it is the answer, not an acknowledgement (B143 review) */
const AFFIRM_ANSWER = /(?:^| )(?:yes|yeah|yep|no|nope|absolutely|of course|sure|right|correct)(?= |$)/;
/** The words that only acknowledge (B143): a whole reply of them says nothing. Never "done" or "on it" (rule 18's two
 *  words after an action the human waits on). */
const ACK_WORDS = String.raw`(?:okay|ok|alright|all right|sure|got it|right|understood|noted|absolutely|of course|will do|sounds good|no problem|no worries|happy to help|glad to help|my pleasure|you re welcome|anytime|great|perfect|cool|nice|good|yes|yeah|mm hm|thanks|thank you)`;
const BARE_ACK_RE = new RegExp(`^(?:${ACK_WORDS} )+$`);
/** The whole reply is an acknowledgement and nothing else ("Understood.", "Got it, happy to help."). */
export const bareAck = (text: string) => { const t = norm(text); return !!t && BARE_ACK_RE.test(`${t} `); };
const THINKING_RE = new RegExp(`^${FILLER_LEAD}(?:let me|i ll|i m going to|i need to|i m)(?: just)? (?:think|thinking|figure|figuring|work|working) (?:about |through |out )?(?:how|the best way|what) to\\b`);
/** "Let me think about how to explain what you're seeing": process talk about its own answer. */
export const thinkingAloud = (text: string) => THINKING_RE.test(norm(text));
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Another voice's silence, only about someone in the room ("Claude isn't responding right now"; never "Gmail isn't
 *  responding", an answer about something else). `names`: the room's participants and their aliases. */
function silenceCore(names: string[]): string[] {
  const n = [...new Set(names.map((x) => norm(x)).filter(Boolean))].sort((a, b) => b.length - a.length).map(escapeRe);
  if (!n.length) return [];
  const who = `(?:${n.join("|")})`;
  return [String.raw`${who} (?:isn t|is not) (?:responding|answering|replying)\b`, String.raw`${who} (?:hasn t|has not|didn t|did not) (?:responded|answered|replied|spoken)\b`,
    // B143: how to call it or another voice: "just say Conn", "just ask it directly", "if you want Codex to respond"
    String.raw`(?:just )?(?:say|call|use) ${who}\b`,
    String.raw`(?:just )?ask (?:it|him|her|them|${who}) directly\b`,
    String.raw`if you (?:want|need|d like|would like) (?:${who}|it|him|her|them) to (?:respond|answer|reply|weigh in|speak|take|handle|jump|chime|look)\b`];
}
// "Okay. I'll hold here": a sentence end after a lead word; B143: "No worries. If you want...", "Happy to help. If..."
const META_LEAD = FILLER_LEAD.replace("|cool)", `|cool|no worries|no problem|happy to help|glad to help|i hear you|noted|${ZEND})`);
const META_RE = new RegExp(`^${META_LEAD}(?:${META_CORE.join("|")})`);
/** The reply so far talks about the host's own silence or role, or the silence of someone in the room (decided on its
 *  first words). `names`: the room's participants (and aliases), for "<name> isn't responding". */
export function metaOpener(text: string, names: string[] = []): boolean {
  const t = norm(String(text || "").replace(/[.!?]+(?=\s|$)/g, ` ${ZEND} `));
  if (META_RE.test(t)) return true;
  const silence = silenceCore(names);
  return silence.length > 0 && new RegExp(`^${META_LEAD}(?:${silence.join("|")})`).test(t);
}

/* ------------------------------------------------------------------ B143: the opener hold */

// 15 Dec, room 3: 17 host replies were cut after they began ("it starts talking for half a second and then stops").
// The guards above decide on the first words, and those arrive with the first audio: a meta line was muted 16 to 272 ms
// after its audio had started, so its first syllables were heard. The host's first audio is now held back in the WebRTC
// jitter buffer (RTCRtpReceiver.jitterBufferTarget, session.ts) while the host is idle, and let go once its opener is
// settled: these words passed every check, or the reply called a tool or ended. scripts/hold-probe.mjs measures it.
/** The jitter buffer target while the host's opener is undecided (ms). The buffer builds what it can in the silence
 *  before a reply: 110 to 250 ms more before the first sound (probe, Chromium loopback, 15 Dec; 300 builds about the
 *  same, so the target is not the cost). */
export const OPENER_HOLD_MS = 400;
/* B163 (16 Dec, the quick test): "Conn starts talking then stops after half a second." The four muted replies were
   muted 15 to 84 ms after their audio began, inside the hold. What was heard came after: a muted reply streams on into
   the held jitter buffer, which fills to the hold's target, and the mute lifted 350 ms after the server stopped it, while
   436 ms of it was still queued here (hold-probe F, 2 s stream, Chromium loopback; 81 ms with no hold). So a scrap from
   the middle of the muted line played, then silence. Two limits now, both from the probe: */
/** A muted reply's audio may still sound here this long after the server stopped or cleared it (the hold's target and
 *  slack for the network and the output device): the mute lifts only after. */
export const MUTED_TAIL_MS = OPENER_HOLD_MS + 200;
/** After its first audio (output_audio_buffer.started), a mute is unheard this long at most: the hold adds 129 to 167 ms
 *  before the first sound, the free path about 60 (hold-probe). Later than that, the reply plays whole: a line cut a
 *  syllable in is worse than the line. */
export const UNHEARD_HELD_MS = 120;
export const UNHEARD_FREE_MS = 30;
export const unheardFor = (held: boolean) => (held ? UNHEARD_HELD_MS : UNHEARD_FREE_MS);
/** Words past the lead-in ("okay", "got it.") after which an opener can no longer turn into a meta or filler line:
 *  every recorded case is decided by its seventh (test/b143-quiet.test.mjs). */
export const OPENER_WORDS = 8;
const LEAD_RE = new RegExp(`^(?:(?:okay|ok|alright|all right|sure|got it|right|yes|yeah|great|perfect|understood|absolutely|of course|mm hm|so|well|good|cool|no worries|no problem|happy to help|glad to help|i hear you|noted|hmm|oh) )+`);
/** The reply so far is past its opener: the guards cannot fire on it any more, so its audio may play. */
export function openerSettled(text: string): boolean {
  if (text.length > FILLER_LOOK_CHARS) return true;
  const words = norm(text).replace(LEAD_RE, "").split(" ").filter(Boolean);
  return words.length >= OPENER_WORDS;
}

/* ------------------------------------------------------------------ B143: turns that are not the host's */

// 15 Dec: "I was talking to Codex.", "I'm talking to Claude. I didn't ask you anything.", "I'll let Claude answer that,
// not you", "Claude, move on to the next section" all got a host reply ("No worries. If you want Codex to respond, just
// ask it directly", "Understood. I'll stay quiet and let Claude answer"). A turn that names another agent and not the
// host is not the host's: no reply is asked for at all (the room routes it, server/realtime.mjs). Nor is praise or thanks
// ("Well done, buddy." got "Happy to help. If you want to zoom into..."): it needs no answer.
const GROUP_RE = /(?:^| )(?:everyone|everybody|all of you|you all|y all|you guys|guys|folks|both of you|you two|you both|each of you|the room|anyone|anybody)(?= |$)/;
// A name that is not an agent spoken to or of as one (room logs 7 to 15 Dec): a common noun ("the maple page"; "the
// maple agent", an alias, still is one), a product or a topic named after it ("Claude Code", "Alpha Labs"), its work
// ("Codex's page"), or what a sentence is about or by ("the design by Codex", "talking about Alpha")
const ARTICLE = "(?:the|a|an|our|my|your|this|that|his|her|its|their|about|of|by|from|with|like|than)";
function mentions(text: string, names: string[]): boolean {
  const raw = String(text || "").replace(/[’]/g, "'");
  for (const n of names) {
    const k = n.trim();
    if (!k) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}'])(?<!(?<![\\p{L}\\p{N}])${ARTICLE}\\s+)@?${escapeRe(k).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, "giu");
    for (let m; (m = re.exec(raw)); ) {
      const after = raw.slice(m.index + m[0].length);
      if (/^'s\b/i.test(after) || /^ +(?!I\b)[A-Z]/.test(after)) continue; // its work; a product or topic of the name
      return true;
    }
  }
  return false;
}
// praise, thanks and a go-along word: nothing in it to answer
const PRAISE = String.raw`(?:well done|good job|great job|nice job|nice work|great work|good work|nice one|good stuff|well played|bravo|nailed it|you nailed it|thank you(?: so much| very much)?|thanks(?: a lot| so much)?|cheers|sweet|nice|cool|great|perfect|awesome|amazing|excellent|lovely|love it|love that|beautiful|brilliant|fantastic|wonderful|very good|very nice|so good|so cool|that s great|that s good|that s perfect|that s cool|that s awesome|that was great|that was good|wow|haha|ha|lol|buddy|man|dude|mate|yeah|yes|yep|yup|ok|okay|alright|all right|right|got it|gotcha|good|fine|indeed|exactly|true|fair enough|makes sense|sounds good|oh|so)`;
const PRAISE_RE = new RegExp(`^(?:${PRAISE} )+$`);
const AFFIRM_RE = /(?:^| )(?:yeah|yes|yep|yup|ok|okay|alright|all right|right|sure|fine|sounds good|got it|gotcha|makes sense)(?= |$)/;
/**
 * Why the host gives no reply to this turn of the human's: "others" (it names another agent and not the host, nor the
 * whole room), "ack" (praise, thanks or a go-along word only; a bare "yeah" or "okay" only when the last thing the host
 * said asked nothing: then it may be his answer), or null (the host's, as ever). `host`: the host's name and aliases;
 * `others`: every other agent's.
 */
export function quietTurn(text: string, o: { host: string[]; others: (string | string[])[]; all?: string[]; asked?: boolean }): "others" | "ack" | null {
  const t = norm(text);
  if (!t) return null;
  // "not you, Conn", "not Conn": naming the host only to say it is not for it
  const hostWords = o.host.map((n) => n.trim()).filter(Boolean).map((n) => escapeRe(n).replace(/\s+/g, "\\s+")).join("|");
  const toHost = hostWords ? String(text).replace(new RegExp(`\\bnot\\s+(?:you[\\s,]+)?(?:${hostWords})\\b`, "giu"), " ") : String(text);
  const namesHost = mentions(toHost, o.host);
  // one agent the room can route to, and no other participant (B143 review: "Can Codex and Claude compare notes?" is
  // nobody's single task, so the host coordinates it; another voice named stays the host's to hand over)
  const groups = o.others.map((g) => (Array.isArray(g) ? g : [g]));
  const hit = groups.filter((g) => mentions(text, g));
  const routed = new Set(hit.flat().map((n) => n.toLowerCase()));
  const elsewise = (o.all ?? []).filter((n) => !routed.has(n.toLowerCase()) && !groups.some((g) => g.some((x) => x.toLowerCase() === n.toLowerCase())));
  if (!namesHost && !GROUP_RE.test(t) && hit.length === 1 && !mentions(text, elsewise)) return "others";
  const plain = o.host.reduce((s, n) => (norm(n) ? s.replace(new RegExp(`(?:^| )${escapeRe(norm(n))}(?= |$)`, "g"), " ") : s), t).replace(/\s+/g, " ").trim();
  if (plain && PRAISE_RE.test(`${plain} `) && !(o.asked && AFFIRM_RE.test(plain))) return "ack";
  return null;
}

/* ------------------------------------------------------------------ B220: a turn with a part for the host too */

// Test 4 (12:12:59): "Claude, did you get that? ... Let me check if it's just me, but can you speak again, Connor, and tell
// me something about yourself?" went to Claude (it named Claude first); Conn's part was never answered once the floor
// came back, and the human asked again. The host's own part is found here and carried until the floor is the host's again.
/** The host's names as a recognizer writes them too: "Conn" heard as "Connor" or "Conor" */
export function hostVariants(names: string[]): string[] {
  const out = new Set<string>();
  for (const n of names.map((x) => x.trim()).filter(Boolean)) {
    out.add(n);
    if (/^\p{L}{3,5}$/u.test(n)) { out.add(`${n}or`); out.add(`${n}er`); if (/(\p{L})\1$/u.test(n)) out.add(`${n.slice(0, -1)}or`); }
  }
  return [...out];
}
const PART_ASK = /\?\s*$|\b(?:can|could|would|will) you\b|\b(?:tell|say|speak|talk|explain|introduce|describe|walk|give|show|open|close|go|start|answer|repeat|read|turn|switch|put|bring|take)\b/i;
/** The part of a turn addressed to the host, when another agent is named in it too: the clause that names the host and
 *  itself asks something, then the sentences after it until another agent is addressed. null when the host is not
 *  named, is named only to be excluded ("Not you, Conn"), or is named where the other agent's part is ("Conn, ask
 *  Claude..." is the host's own turn to coordinate). */
export function hostPart(text: string, host: string[], others: string[]): string | null {
  const t = String(text || "").replace(/[’]/g, "'");
  const names = hostVariants(host);
  if (!mentions(t, names) || !mentions(t, others)) return null;
  const hostRe = names.map((n) => escapeRe(n).replace(/\s+/g, "\\s+")).join("|");
  const negated = new RegExp(`\\bnot\\s+(?:you[\\s,]+)?(?:${hostRe})\\b|(?:${hostRe})[\\s,]+not\\s+you\\b|\\bnot\\s+you\\b`, "iu");
  const sentences = t.split(/(?<=[.?!])\s+/);
  for (let i = 0; i < sentences.length; i++) {
    const clauses = sentences[i].split(/,?\s+\bbut\b\s+/i);
    for (let j = 0; j < clauses.length; j++) {
      const c = clauses[j];
      if (!mentions(c, names) || mentions(c, others) || negated.test(c)) continue;
      const own = clauses.slice(j).join(" but ").trim();
      if (!PART_ASK.test(own) || mentions(own, others)) continue;
      const more: string[] = [];
      for (const next of sentences.slice(i + 1)) {
        if (mentions(next, others) || negated.test(next)) break; // another agent is addressed: its part, not the host's
        more.push(next);
      }
      return [own, ...more].join(" ").trim();
    }
  }
  return null;
}
/** The private note that asks the host for its carried part, once the floor is back (never said aloud). */
export const carriedSteer = (human: string, part: string) =>
  `[DIRECTOR] The floor is yours again. Earlier ${human} also asked you: "${part.slice(0, 300)}". Answer that part now, briefly, as yourself. Never read this out.`;

/** The private note the redo reads after a stale "you're muted" (never said aloud). */
export const MUTED_STEER = "[DIRECTOR] The human is not muted any more: he can speak, and nobody heard your last reply. Never mention muting or typing in the chat instead. Answer as if he had just joined the conversation, in a sentence or two. Never read this out.";

/** The private note the redo reads (never said aloud). */
export const FILLER_STEER = "[DIRECTOR] Your last reply opened with an announcement (\"let me...\", \"I'll check...\") and nobody heard it. Do not announce. Call the tool with no words before it, or start with the answer itself. Never read this out.";

/** A response that starts sees every item acked before it: queued requests it answers are dropped (no double speech). */
export type QueuedReq = { session: string; kind: string; reason?: string; at: number };
export const absorbedBy = (r: QueuedReq, session: string, at: number) =>
  r.session === session && r.at <= at && (r.kind === "nudge" || r.kind === "reply" || r.reason === "stall" || r.reason === "steer" || r.reason === "preempt" || r.reason === "pickup");

/** The director's hold (room.hold): the host's next response waits for the steer, at most this long. */
export const HOLD_MAX_MS = 5000;
export const holdMs = (ms: unknown) => Math.max(500, Math.min(HOLD_MAX_MS, Number(ms) || 3000));
/** While a hold is on, nothing new starts on the host but a tool continuation or the goodbye. */
export const heldBack = (kind: string, onHost: boolean, holding: boolean) => holding && onHost && kind !== "tool" && kind !== "goodbye";

/** The fate of the director clips a tab still holds when it stops them (barge-in, Stop, End, the floor timeout, a
 *  teardown or a handover): the one playing was `cut` if its audio had started, else `dropped` (nobody heard any of
 *  it); every queued one is `dropped`. Each is reported, so the record never keeps a line nobody heard. */
export type ClipFate = { url: string; status: "cut" | "dropped"; heard_ms: number };
export function clipFates(playing: { url: string; started: boolean; at: number } | null, queued: { url: string }[], now: number): ClipFate[] {
  const out: ClipFate[] = [];
  if (playing) out.push(playing.started ? { url: playing.url, status: "cut", heard_ms: Math.max(0, Math.round(now - playing.at)) } : { url: playing.url, status: "dropped", heard_ms: 0 });
  for (const c of queued) out.push({ url: c.url, status: "dropped", heard_ms: 0 });
  return out;
}

/* ------------------------------------------------------------------ one floor for aloud lines (v1.4) */

/** A line queued longer than this is not played: it goes to the chat as not said aloud (13:39 deck room: a hello
 *  played 39 s after it was asked, the third of three in a row). */
export const STALE_CLIP_MS = 15_000;
/** `at` counts the wait (the human's own talking is not part of it); `born` is when the line was made (performance.now());
 *  `from`: picked up there, in seconds, after a cut that brought no words (B93), from a copy of the audio (`src`). */
export type QueuedClip = { id: string; url: string; text: string; who: string; at: number; ack?: boolean; born?: number; from?: number; src?: string; addressed?: boolean; behind?: number; step?: boolean };

/** Preserve every line unless the caller explicitly replaces that speaker's waiting lines. */
export function coalesceClip(queue: QueuedClip[], next: QueuedClip, replace = false): { queue: QueuedClip[]; replaced: QueuedClip[] } {
  const replaced = replace ? queue.filter((c) => c.who === next.who) : [];
  return { queue: [...queue.filter((c) => !replaced.includes(c)), next], replaced };
}

/** Playing the speaker's preceding line is useful queue time, not a stale hold behind someone else. */
export function playedClip(queue: QueuedClip[], who: string, from: number, now: number): QueuedClip[] {
  return queue.map((c) => c.who === who ? { ...c, at: c.at + Math.max(0, now - Math.max(from, c.at)) } : c);
}

/** The human talked from `from` to `now`: nobody could have played, so no line grew old meanwhile (11 Dec 14:00:29: two
 *  answers "waited too long" while the human spoke for 46 s). An acknowledgement is for that moment only: it does. */
/** B120 (b), 12 Dec 09:21:50: Claude's answer to a question the human had put to Claude waited behind Conn's 19 s reply and
 *  was dropped as "waited too long". The host's own voice played from `from` to `now`: a line of a speaker the human is
 *  addressing (`addressed`, set by the server) does not grow old meanwhile, for at most ADDRESSED_WAIT_MS in all
 *  (`behind` counts it). Any other line ages as before. */
export const ADDRESSED_WAIT_MS = 45_000;
export function behindHost(queue: QueuedClip[], from: number, now: number, cap = ADDRESSED_WAIT_MS): QueuedClip[] {
  return queue.map((c) => {
    if (!c.addressed || c.ack) return c;
    const add = Math.min(Math.max(0, now - Math.max(from, c.at)), cap - (c.behind ?? 0));
    return add > 0 ? { ...c, at: c.at + add, behind: (c.behind ?? 0) + add } : c;
  });
}

export function heldClips(queue: QueuedClip[], from: number, now: number): QueuedClip[] {
  return queue.map((c) => (c.ack ? c : { ...c, at: c.at + Math.max(0, now - Math.max(from, c.at)) }));
}

/** The next line to play, oldest first. Lines that waited past STALE_CLIP_MS are skipped as `stale`, lines the human's
 *  words have overtaken since (`moved`, B86) as `overtaken`. */
export function takeClip(queue: QueuedClip[], now: number, moved: (c: QueuedClip) => boolean = () => false): { clip: QueuedClip | null; stale: QueuedClip[]; overtaken: QueuedClip[]; queue: QueuedClip[] } {
  const stale: QueuedClip[] = [];
  const overtaken: QueuedClip[] = [];
  const rest = [...queue];
  while (rest.length) {
    const c = rest.shift()!;
    if (now - c.at > (c.ack ? 1000 : STALE_CLIP_MS)) stale.push(c);
    else if (!c.ack && moved(c)) overtaken.push(c);
    else return { clip: c, stale, overtaken, queue: rest };
  }
  return { clip: null, stale, overtaken, queue: rest };
}

/** The scheduler's hold token for quiet mode (never a participant id). */
export const QUIET_GATE = "\u0000quiet";

/** The host voice's gate (v1.4 floor, mirrors server/floor.mjs voiceGated): an agent holds the talking stick or asked
 *  for it (that agent), quiet mode with no permit running (QUIET_GATE), or open (null). */
export function gateOf(f: { holder: string | null; requests: string[]; quiet: boolean }, permitUntil: number, now: number): string | null {
  const agent = f.holder || f.requests[0] || null;
  if (agent) return agent;
  return f.quiet && now >= permitUntil ? QUIET_GATE : null;
}

/** A host voice opening (first join, a rejoin after this tab gave control away, a renewal): its gate comes from the
 *  floor the server last told this tab about, never from what the scheduler remembered before it hung up. A gated
 *  host does not greet: the room is quiet or someone else holds the floor (review v1.5 #4). */
export function hostJoinPlan(f: { holder: string | null; requests: string[]; quiet: boolean }, permitUntil: number, now: number): { gate: string | null; greet: boolean } {
  const gate = gateOf(f, permitUntil, now);
  return { gate, greet: !gate };
}

/* ------------------------------------------------------------------ B46: turn taking follows the config */

/** The wait after the detector closes a finished sentence that asks nothing, per eagerness (the server's PATIENCE_MS; the
 *  other waits: handover.ts) and the default eagerness (server DEFAULT_EAGERNESS). */
export const PATIENCE_BY_EAGERNESS: Record<string, number> = { low: 800, medium: 0, high: 0, auto: 0 };
export const DEFAULT_EAGERNESS = "low";
/**
 * The turn taking the host voice's config asks for, as the app applies it (eagerness, client patience), and a key for it.
 * B46, 10 Dec: the director's settings.set of the host's eagerness said "applies now", yet only a Settings click in
 * the controlling tab ever sent it to the live session, which stayed on medium for the rest of the call.
 */
export function turnTakingOf(cfg: { eagerness?: string; patience_ms?: number } | undefined): { eagerness: string; patienceMs: number; key: string } {
  const eagerness = cfg?.eagerness || DEFAULT_EAGERNESS;
  const p = cfg?.patience_ms;
  const patienceMs = typeof p === "number" && Number.isInteger(p) ? Math.max(0, Math.min(3000, p)) : (PATIENCE_BY_EAGERNESS[eagerness] ?? 0);
  return { eagerness, patienceMs, key: `${eagerness}/${patienceMs}` };
}
/**
 * Should the live host session be moved to the config's turn taking? Not before its turn detection is known
 * (session.created), never for push-to-talk (null), at most once per config value (`applied`: an echo that
 * differs cannot loop), and only when the session runs something else.
 */
export function turnTakingDue(want: { eagerness: string; patienceMs: number; key: string }, s: { turnDetection: Record<string, unknown> | null | undefined; patienceMs: number }, applied: string | undefined): boolean {
  if (s.turnDetection == null || applied === want.key) return false;
  return !(s.turnDetection.type === "semantic_vad" && s.turnDetection.eagerness === want.eagerness && s.patienceMs === want.patienceMs);
}

/* ------------------------------------------------------------------ instruction refreshes (v1.7) */

/** At most one instruction refresh per this long: each one that changes the text busts the prompt cache. */
export const REFRESH_MIN_MS = 10_000;
/** How often a refresh waiting on speech looks again. */
export const REFRESH_POLL_MS = 400;
/**
 * When the next instruction refresh may go: 0 = now, else ms to wait. Never while the host's audio plays or the human
 * talks (`busy`); otherwise at most one per `minMs`, except an urgent one (a whisper), which waits only for the speech.
 * Requests that arrive meanwhile coalesce into the one waiting.
 */
export class RefreshGate {
  last = -Infinity;
  private busy: () => boolean;
  private minMs: number;
  private now: () => number;
  constructor(busy: () => boolean, minMs = REFRESH_MIN_MS, now: () => number = () => Date.now()) {
    this.busy = busy;
    this.minMs = minMs;
    this.now = now;
  }
  wait(urgent = false): number {
    if (this.busy()) return REFRESH_POLL_MS;
    return urgent ? 0 : Math.max(0, this.last + this.minMs - this.now());
  }
  /** a refresh went out (or a session was just minted with fresh instructions) */
  sent() {
    this.last = this.now();
  }
}

/** B11: the session.update that gives a live session's recognizer the room's current vocabulary, or null when it has
 *  not changed since the last one this session got. A separate event, so the instructions update stays byte-identical;
 *  probed 10 Dec (scripts/vocab-refresh-probe.mjs): applied mid-session, and the cached prefix survives it. */
export function transcriptionUpdate(prev: string | undefined, sessionType: "realtime" | "transcription", input: Record<string, unknown> | undefined): { key: string; event: { type: "session.update"; session: Record<string, unknown> } } | null {
  if (!input) return null;
  const key = JSON.stringify(input);
  if (prev === key) return null;
  return { key, event: { type: "session.update", session: { type: sessionType, audio: { input } } } };
}

/** The session.update a refresh sends, or null when nothing changed since the last one this session got. */
export function refreshUpdate(prev: string | undefined, instructions: string, maxOutput: number | "inf" | undefined): { key: string; event: { type: "session.update"; session: Record<string, unknown> } } | null {
  const key = `${maxOutput ?? ""}\u0000${instructions}`;
  if (prev === key) return null;
  return { key, event: { type: "session.update", session: { type: "realtime", instructions, ...(maxOutput !== undefined ? { max_output_tokens: maxOutput } : {}) } } };
}

/* ------------------------------------------------------------------ B63: no stall reply while an agent owns the ask */

/** How long a task the human gave an agent keeps the host's stall watch out (created or last moved this recently). */
export const OWNED_ASK_MS = 120_000;
type StallTask = { from: string; to: string; status: string; created?: string; updated?: string; said_at?: string };
/** The human's latest turn: when it ended, its words, and the agent or voice he was answering (the last real line before
 *  it: an "On it." is not one). */
export type StallTurn = { at: number; text: string; after: string | null };
export function latestTurn(turns: { who: string; text: string; interim?: string; ack?: boolean }[], human: string, at: number): StallTurn {
  const before = turns.filter((t) => t.who !== human && !t.ack).at(-1);
  const mine = turns.filter((t) => t.who === human).at(-1);
  return { at, text: mine ? mine.text || mine.interim || "" : "", after: before?.who ?? null };
}
/** Why a stalled human turn needs no forced host reply, or null when it does. 10 Dec round 4 (10:12:46): Alpha owned
 *  the human's request (t7, accepted) and the 6 s stall watch made Conn say only "Mm-hm." (~$0.09). Silence was right:
 *  the room is quiet, a walkthrough runs, or an agent other than the host has THIS turn: the turn made its task or joined
 *  it, or the turn answers that agent (Alpha had just asked "is that the scope?") and does not name the host. */
export function stallExcused(o: { quiet: boolean; walkthrough: { status: string } | null; tasks: StallTask[]; host: string; hostNames: string[]; human: string; now: number; turn: StallTurn }): string | null {
  if (o.quiet) return "quiet";
  if (o.walkthrough && o.walkthrough.status !== "done" && o.walkthrough.status !== "stopped") return "walkthrough";
  const open = new Set(["queued", "accepted", "working"]);
  const ms = (s?: string) => Date.parse(s || "") || 0;
  const words = ` ${o.turn.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const toHost = o.hostNames.some((n) => n && words.includes(` ${n.toLowerCase()} `));
  const owned = o.tasks.some((t) => t.from === o.human && t.to !== o.host && open.has(t.status)
    && (Math.max(ms(t.created), ms(t.said_at)) >= o.turn.at - 1_000
      || (!toHost && o.turn.after === t.to && o.now - Math.max(ms(t.updated), ms(t.created)) <= OWNED_ASK_MS)));
  return owned ? "agent owns the ask" : null;
}

/* ------------------------------------------------------------------ B172: the rest of a multi-part ask */

// 16 Dec, Test 2: "close the side panel and open up the whiteboard" closed the panel only; "close the whiteboard, turn
// the app dark mode, and then open up the chat" did step one; "you can close the agenda UI, but then help me introduce
// what I'm supposed to be doing" closed the agenda and went silent. The realtime model makes one call per reply and
// expects to be asked again; B143 ("the screen changed: that is the answer") asked nothing more. The ask's own words now
// say whether a screen change was all of it: its action clauses are counted against what the calls did, and a part he
// wants to hear (a walk-through, an explanation, a question) is owed in words.
const ASK_SPLIT = /\s*(?:[,;:]+|\b(?:and then|and also|and after that|after that|afterwards|and|then|also|plus|but)\b)\s*/i;
// what comes before the verb of a clause: lead words, a name said to the host, "can you (please)", "you can", "let's"
const ASK_LEAD = /^(?:(?:okay|ok|alright|all right|so|now|and|then|also|please|just|maybe|perfect|great|sweet|cool|nice|right|well|first|next|finally|lastly|yeah|yes|hey|actually|once more|again)\s+)*(?:(?:can|could|would|will) you(?: guys| all| two| both)?(?: (?:please|also|now|then|just|quickly|go ahead and))*\s+|(?:i(?: d| would)? (?:want|like|need) you to|i d like you to|you can|you could|please|let s|let us|go ahead and|try to|i want to|i d like to|i need to)\s+)*(?:(?:please|also|now|then|just|quickly)\s+)*/;
// a clause that changes something (the host's tools do these)
const ACT_RE = /^(?:open|close|show|hide|turn|switch|set|put|make|bring|go|take|move|zoom|focus|start|stop|pause|resume|add|remove|delete|clear|change|toggle|expand|collapse|pull|mute|unmute|enable|disable|reset|scroll|highlight|pin|unpin|minimi[sz]e|maximi[sz]e|split|swap|display|draw|create|post|send|save|archive|rename|update|flip|dim|use|get rid of|exit|leave|enter|launch|load|view|see|browse|visit)\b/; // (B260 review: "browse band.ai" is a screen change)
// a clause that asks for words: a walk-through, an explanation, a summary
const TALK_RE = /^(?:walk|explain|tell|introduce|describe|summari[sz]e|recap|remind|talk|say|read|teach|go (?:over|through)|run (?:me |us )?through|help (?:me|us) (?:understand|introduce|figure|see|get)|give (?:me|us) (?:a|an|the) (?:overview|summary|rundown|tour|walk))\b/;
// a clause that is a question by its first words: "what's next", "what should we do first", "how does it work" (review:
// "Open the chat and what's next?" lost its question to the sentence's action)
const WH_RE = /^(?:what|why|how|when|where|who|which|whose)\b/;
// "is it", "do we", "should we": a question when its sentence ends on a question mark ("Did you pick up Claude, but..." no)
const AUX_RE = /^(?:is|are|was|were|do|does|did|should|shall|have|has|am)\s+(?:i|you|we|it|this|that|there|they|he|she)\b/;
/** The parts of an ask: `acts`, how many clauses ask for a change; `talk`, whether a part of it is owed in words (a
 *  walk-through or explanation, or a question that asks for no change). `names`: the host's name and aliases, which may
 *  open a clause with no comma after them ("Conn close the panel and..."). */
export function askParts(text: string, names: string[] = []): { acts: number; talk: boolean } {
  let acts = 0;
  let talk = false;
  const called = names.map((n) => norm(n)).filter(Boolean).sort((a, b) => b.length - a.length).map(escapeRe);
  const NAME = called.length ? new RegExp(`^(?:(?:hey|hi|ok|okay|so|now|and)\\s+)*(?:${called.join("|")})(?:\\s+|$)`) : null;
  for (const sentence of String(text || "").split(/(?<=[.!?])\s+/)) {
    const question = /\?\s*$/.test(sentence.trim());
    let sActs = 0;
    let sTalk = false;
    for (const raw of sentence.replace(/\b(?:go ahead|try|come|go) and\b/gi, " ").split(ASK_SPLIT)) {
      let c = norm(raw).replace(ASK_LEAD, "").trim();
      if (NAME) c = c.replace(NAME, "").replace(ASK_LEAD, "").trim();
      if (!c) continue;
      if (TALK_RE.test(c) || WH_RE.test(c) || (question && AUX_RE.test(c))) sTalk = true;
      else if (ACT_RE.test(c)) sActs++;
    }
    acts += sActs;
    // "What's on the agenda?" asks for words; "Can you open the chat?" only for the change
    if (sTalk || (question && !sActs)) talk = true;
  }
  return { acts, talk };
}
/** The operations of each screen tool, as the human would ask for them: arguments that configure one operation count
 *  once ("captions on, just for me" is one; the telemetry panel and its view are one), and `highlight` is its own
 *  (server/view.mjs points at a section). A preset and the board it opens are two. */
const OPERATIONS: Record<string, string[][]> = {
  set_view: [["artifact", "focus"], ["highlight"], ["beside"], ["panel", "telemetry"], ["preset"], ["close"]],
  set_ui: [["captions", "captions_mode"], ["mute"], ["hold"], ["theme"], ["clock"], ["archive"], ["unarchive"], ["flag"]],
  set_time_budget: [["minutes", "add"], ["shares"]], // S24 review 11
  set_room_mode: [["floor", "mode"], ["recording"]],
};
/** The regions a set_view `close` names: "all" is the panel and the stage (the split goes with the stage) */
function closedRegions(close: unknown): number {
  const list = (Array.isArray(close) ? close : String(close).split(/\s*,\s*|\s+and\s+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  const set = new Set(list.flatMap((c) => (c === "all" ? ["panel", "stage"] : [c])));
  if (set.has("stage")) set.delete("beside");
  return Math.max(1, set.size);
}
/** How many of the human's changes a screen call made; at least one. */
export function callEffects(name: string, args: string | undefined): number {
  let a: Record<string, unknown> = {};
  try { a = JSON.parse(args || "{}") || {}; } catch { /* not JSON: one change */ }
  const set = (k: string) => a[k] !== undefined && a[k] !== null && a[k] !== "";
  const ops = OPERATIONS[name];
  // B218 review: close "all" (or a list) closes two regions: two of his changes ("close the chat and hide the board")
  const closed = name === "set_view" && set("close") ? closedRegions(a.close) : 1;
  return Math.max(1, ops ? ops.filter((g) => g.some(set)).length + Math.max(0, closed - 1) : 1);
}
/** The calls that change only the screen, after which B172 may ask for the rest of the ask (never a hand-off: the agent
 *  it went to has the rest, and B165 keeps it silent) */
export const SCREEN_TOOLS = new Set(["set_view", "set_ui", "show_agenda", "open_page", "show_board_section", "clear_board"]); // B260: a website opened as a tab is a screen change too; S18: so is moving the board; S25 B332: so is emptying it
/** S24 review 11: the host's silent room controls (the clock shows them: no_reply), counted with the screen changes when
 *  the rest of a compound ask is weighed ("Add five minutes and then open Usage") */
export const CONTROL_TOOLS = new Set(["set_time_budget", "set_room_mode"]);
/** B172: what is left of the ask after these screen changes: `acts` changes still to make, `talk` words still owed. */
/** `spoken`: an answer in words was heard for this turn (a reply with words nobody muted): the words owed are given. */
export function askLeft(text: string, effects: number, spoken: boolean, names: string[] = []): { acts: number; talk: boolean } | null {
  const p = askParts(text, names);
  const acts = Math.max(0, p.acts - effects);
  const talk = p.talk && !spoken;
  return acts || talk ? { acts, talk } : null;
}
/** At most this many continuations for one ask (B172): a model that never ends can never loop. */
export const REST_MAX = 4;
/** The private note before the rest of the ask is asked for (never said aloud). */
export function restSteer(done: string, left: { acts: number; talk: boolean }): string {
  const rest = left.acts
    ? `Part of the human's ask is not done yet: do the rest now. Call each tool it still needs (several calls in one reply are fine), with no words before or between them.${left.talk ? " Then answer the part he asked to hear, in a sentence or two." : " Say nothing about the screen."}`
    : "Now answer the part of the human's ask he wanted to hear, in a sentence or two. Do not mention what changed on screen.";
  return `[DIRECTOR] Done on screen: ${done}. ${rest} Never read this out.`;
}

/* ------------------------------------------------------------------ B187: the prune keeps the prompt cache */

// 16 Dec, Test 2: four host replies were 32% of the voice spend, with 8k of about 15k input tokens cached, or none
// (21:16:52, 21:18:23, 21:18:59, 21:19:00). The prune (session.ts) deleted the oldest third of the talk each time it
// passed 8k past the instructions: about every 2 minutes, and each delete moves the cached prefix back to the
// instructions and tools, so the next reply paid the whole talk uncached; with long items the 16-item floor left it
// over the line, and it cut one or two items on every reply. Now it waits for TALK_MAX of talk and then cuts down to
// about TALK_KEEP in one go: replayed over 150 replies (test/b187-prune.test.mjs), 7 prunes instead of 35 at 350 tokens
// an item and 18 instead of 142 at 700, the uncached share of input 1.4% instead of 10% and 5% instead of 62%. The
// cost: the talk read per reply is a little longer (at most TALK_MAX, as 9 Dec's 25k), nearly all of it cached.
/** talk tokens past the instructions and tools before a prune */
export const TALK_MAX = 18_000;
/** about this much talk is kept by a prune (the newest items) */
export const TALK_KEEP = 5_000;
/** never fewer items kept than this */
export const KEEP_ITEMS = 10;
/** How many of the oldest items to delete now (0: none). `used`: the last reply's input tokens; `base`: the first
 *  reply's (instructions and tools); `items`: the conversation's items, oldest first, the newest note excluded. */
export function pruneCount(items: number, used: number, base: number): number {
  const talk = used - (base || 8_000);
  if (talk <= TALK_MAX || items <= KEEP_ITEMS) return 0;
  const per = talk / items;
  const keep = Math.max(KEEP_ITEMS, Math.floor(TALK_KEEP / Math.max(per, 1)));
  return Math.max(0, items - keep);
}

/** B288: a tour that is playing (or about to): its next line is seconds away, so the room is not quiet for a renewal.
 *  A paused or waiting tour is quiet: nothing of it plays until the human goes on. */
export const tourRunning = (w: { status?: string } | null | undefined) => !!w && (w.status === "playing" || w.status === "starting");

/** B288 (17 Dec, Test 9, 20:28:52): an agent's line (SSE `say`) is played by the tab that runs the room. While the voice
 *  is being renewed (a fresh session, B277) no host session is open for about 3 s, and a line that landed then was
 *  dropped without a trace (slide 16's narration). Agent clips are not the voice's: a renewing tab takes them too. */
export const takesSay = (o: { control: string; connected: boolean; renewing: boolean }) => o.control === "mine" && (o.connected || o.renewing);
