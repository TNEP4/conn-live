// The handover (B93, B96; docs/specs/b96-handover.md): when the human's turn is over, what may cut an agent that is
// speaking, and what becomes of a line that was cut or held. Pure (no DOM, no imports), unit-tested under node:test and
// driven by the same code in scripts/handover-bench.mjs.
//
// Three witnesses, because each one is wrong alone. The provider's detector (semantic_vad) hears the audio: it never cuts
// a thought on low, but waits up to 8 s when it doubts. The live captions carry the words, about 0.85 s behind the voice;
// asked to finish a sentence at a silence (`wantsFinish`), they put a full stop or a question mark on a complete one and
// none on "I like the second layout because". The microphone's level, against a floor learned from the room, knows at
// once that a voice goes on, before its words arrive.

export type TurnClass = "ask" | "point" | "open" | "none";
/** Every wait, in ms, measured from the last new word in the live captions unless it says otherwise. */
export const HANDOVER = {
  /** a clear request or question: hand over now (the words are already 0.85 s old) */
  askMs: 250,
  /** a finished sentence that asks nothing, while the detector still holds the turn open (it hears a thought going on):
   *  the app closes the turn, and answers `checkMs` later unless the final transcript ends on "and" after all. It lands
   *  0.5 to 1.2 s after the close: waited for, at most `finalWaitMs` */
  pointMs: 2200,
  checkMs: 800,
  finalWaitMs: 1300,
  /** a thought left open ("because", "and", no full stop): room to think, then the turn is taken whatever the detector says */
  openMs: 4000,
  /** the level may hold a turn open past those, never past this, unless it is a voice well out of the room's noise: then
   *  the captions may have stalled, and the detector decides */
  hardMs: 5500,
  /** a silence this long, and the captions are asked to finish the sentence (the answer takes about 0.6 s) */
  finishMs: 500,
  /** the detector closed the turn before the captions finished the sentence: this long for them */
  settleMs: 900,
  /** a turn the detector opened in which no word was ever heard */
  noWordsMs: 2500,
  /** a closed turn with no words waits this long for the final transcript */
  finalMs: 2500,
  /** a voice heard this recently means they are still talking, whatever the captions show so far */
  voiceMs: 250,
  /** the captions trail the voice by at most about this */
  lagMs: 1200,
  /** B235 (17 Dec, Test 5: Claude's clip cut 1555 and 1811 ms after the human's sound, Conn's voice 1241 ms): a ducked agent (the
   *  host's voice or any agent's clip) is cut by a run of voice this long, unbroken, in the mic's level over the room's
   *  floor, without waiting for the captions' words. 0: off (words, or the HOST_* fallbacks, as before) */
  bargeRunMs: 400,
};
export type Tuning = typeof HANDOVER;

const norm = (t: string) => t.toLowerCase().replace(/[’]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim();
export const wordsOf = (t: string) => norm(t).split(" ").filter(Boolean);

// words no finished sentence ends on, full stop or not (the final transcript puts one after anything)
const NEVER_LAST = /(?:,\s*$|(?:\.\.\.|…|-|\b(?:and|but|or|because|cause|um+|uh+|uhm|hmm+|the|a|an|to|of|my|your|our|their|with|for|from|if|when|while|whether|which|i|i'm|we're|let's|maybe))[\s.]*$)/i;
// words that often trail a thought, but may end a sentence when the recognizer closes it ("something like that.")
const TRAILING = /\b(?:so|like|well|that|then|is|are|was|know|mean|think|in|on|at|it's|there's)\s*$/i;
// what the recognizers make of a hum, a cough or a throat, in any script
const HUM = /^(?:m+|h+m+|m+h+m*|u+h*m*|a+h+|o+h+|e+h+|e+r+m*|hu+h|ahem|inaudible|[嗯呃啊アンあんうえお]+)$/iu;
const LEAD = /^(?:(?:okay|ok|alright|all right|right|yes|yeah|yep|no|so|well|and|but|then|now|also|hey|hi|great|perfect|cool|good|sure|thanks|thank you|sorry|actually|please)\b[\s,.!]*)+/i;
// a question by its word order; "What I did not like is..." opens like one and is none, so without a question mark the verb
// must come first
const QUESTION = /^(?:(?:what|why|how|when|where|who|whom|which)(?:'s| \w+)? )?(?:can|could|would|will|should|shall|is|are|was|were|do|does|did|have|has)\s+(?:i|you|we|it|this|that|he|she|they|there)\b/i;
const AUX_ASK = /^(?:can|could|would|will)\s+(?:you|we|i|someone)\b|^(?:i|we)\s*(?:'d| would)? ?(?:want|need|like|love)\s+(?:you|it|that|this|us|everyone)\b.*\bto\b|^(?:i|we)(?:'d| would) like\b|^let(?:'s| us)\b/i;
const VERB = /^(?:open|show|put|make|give|tell|do|go|stop|start|close|bring|take|add|remove|delete|change|move|switch|find|search|check|read|write|draft|create|build|explain|summari[sz]e|list|compare|play|pause|continue|repeat|send|save|archive|scroll|zoom|highlight|focus|present|ask|update|rename|try|run|use|keep|turn|hide|skip|mute|undo|redo)\s+\S/i;
/** "right?" asks; "you know?" is how people think aloud */
const THINKING_TAG = /\b(?:you know|i mean|i guess)\W*$/i;

/** words that mean "stop", on their own and over an agent */
const STOP = new Set(["stop", "wait", "no", "hold", "pause", "sorry", "excuse", "quiet", "shush", "enough"]);

// B124 (12 Dec, website room): "Hello, stop it please." went to the presenter as a question, and Codex talked on. A turn
// that is only a stop, with or without a name or a greeting around it, stops all speech at once (every clip, the host,
// the queued lines) and is nobody's task. Mirrored in server/floor.mjs (stopCommand).
const STOP_LEAD = /^(?:(?:okay|ok|hey|hello|hi|so|and|but|no|now|guys|everyone|everybody|please|just|oh|um+|uh+)\b[\s,.!]*)+/i;
const STOP_SAY = /^(?:stop(?:\s+(?:it|that|this|now|please|talking|speaking|there|everyone|everybody|all of you|right now|right there))*|(?:be\s+)?quiet(?:\s+(?:please|now))*|enough(?:\s+(?:now|please))*|hold on|hang on|silence)(?:[\s,!]+(?:stop(?:\s+(?:it|that|this|now|please|talking|speaking|there|everyone|everybody|all of you|right now|right there))*|(?:be\s+)?quiet(?:\s+(?:please|now))*|enough(?:\s+(?:now|please))*|hold on|hang on|silence))*(?:[\s,]+(?:please|now|thanks|thank you))*$/i // (repeated: "Stop, stop, stop!");
/** The turn's sentences that are only "stop" (stop, stop it, stop please, quiet, enough, hold on, "Codex, stop") taken
 *  out, and those that are only a greeting ("Hello."): null when there is no stop, else what is left of the turn. */
export function stopIn(text: string, names: string[] = []): string | null {
  const named = names.filter(Boolean).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
  const nameRe = named.length ? new RegExp(`(?:^|[\\s,])@?(?:${named.join("|")})(?=[\\s,.!?]|$)`, "giu") : null;
  const isStop = (x: string) => {
    let s = x.trim().replace(/[.?!]+$/, "");
    if (nameRe) s = s.replace(nameRe, " ");
    s = s.replace(/\s+/g, " ").replace(/^[\s,]+|[\s,]+$/g, "").replace(STOP_LEAD, "").replace(/[\s,]+$/, "");
    return !!s && STOP_SAY.test(s);
  };
  const empty = (x: string) => !(nameRe ? x.replace(nameRe, " ") : x).replace(/[^\p{L}\p{N}' ]+/gu, " ").trim().replace(STOP_LEAD, "").trim();
  const parts = String(text || "").replace(/[’]/g, "'").split(/(?<=[.?!])\s+/);
  return parts.some(isStop) ? parts.filter((x) => !isStop(x) && !empty(x)).join(" ").trim() : null;
}
/** The turn is only a stop ("Stop it please.", "Hey, stop. Mango, stop."), by its final transcript: everything stops and
 *  nobody answers. A stop with other words in the turn is an ordinary turn: the barge-in already cut the speech, and the
 *  words are routed as ever. The server applies the same rule (server/floor.mjs stopCommand). */
export const stopCommand = (text: string, names: string[] = []) => stopIn(text, names) === "";

/** The last sentence said, without the words that only lead into it ("Okay, so, Claude, ..."). */
function lastSentence(text: string, names: string[]): string {
  const parts = text.trim().split(/(?<=[.?!])\s+/).filter((p) => /[\p{L}\p{N}]/u.test(p));
  let s = (parts.at(-1) ?? "").trim();
  for (let i = 0; i < 4; i++) {
    const before = s;
    s = s.replace(LEAD, "");
    for (const n of names) if (n && s.toLowerCase().startsWith(n.toLowerCase()) && !/^[\p{L}\p{N}]/u.test(s.slice(n.length))) s = s.slice(n.length).replace(/^[\s,.!:]+/, "");
    if (s === before) break;
  }
  return s;
}
/** A sentence that asks for something: a question, a request, an order. */
function asks(sentence: string, all: string): boolean {
  const s = sentence.trim();
  const n = wordsOf(s).length;
  if (/\?\s*$/.test(s) || (!s && /\?\s*$/.test(all))) return !THINKING_TAG.test(s);
  if (n === 1 && STOP.has(wordsOf(s)[0]) && !/^(?:no|sorry|wait|hold)\b/i.test(s)) return true; // "Stop."
  if (n < 2) return false;
  // "Can you please." is the start of a request, not one: something must be asked for
  const rest = wordsOf(s.replace(/^(?:can|could|would|will)\s+(?:you|we|i|someone)\b/i, "")).filter((w) => !["please", "just", "maybe", "also"].includes(w));
  if (AUX_ASK.test(s)) return rest.length >= 2;
  if (QUESTION.test(s) && n >= 3) return true;
  return (VERB.test(s) && !/^\w+,/.test(s)) || (/\bplease\b/i.test(s) && n >= 4);
}
/**
 * What the words so far are: a clear `ask`, a finished `point`, a thought still `open`, or `none`. `names` are the
 * agents' names and aliases ("Claude, what do you think?"). Rules, not a model: the words are 0.85 s old when they land,
 * and the small text model needs another 0.5 to 1.1 s (THIN events, 11 Dec), which is the delay this is here to remove.
 */
export function classifyTurn(text: string, names: string[] = []): TurnClass {
  const t = text.trim();
  if (wordsOf(t).every((w) => HUM.test(w))) return "none";
  if (NEVER_LAST.test(t)) return "open";
  const closed = /[.?!]["')\]]?\s*$/.test(t);
  const last = lastSentence(t, names);
  if (THINKING_TAG.test(t) && !/\?\s*$/.test(t)) return "open"; // "..., you know."
  if (/^(?:can|could|would|will)\s+(?:you|we|i)(?:\s+(?:please|just|maybe|also))*[.?\s]*$/i.test(last)) return "open";
  if (!closed) return "open"; // no full stop: the recognizer does not hear an end either, or has not said so yet
  return asks(last, t) ? "ask" : "point";
}
/** Unpunctuated: is it unfinished, or only not finished by the captions yet? */
const trails = (text: string) => NEVER_LAST.test(text) || TRAILING.test(text);
/** Any sentence of it asks for something. */
export const asksAnywhere = (text: string, names: string[] = []) => text.split(/(?<=[.?!])\s+/).some((s) => asks(lastSentence(s, names), s));

/* ------------------------------------------------------------------ the end of a turn */

export type TurnView = {
  startedAt: number;
  /** the detector (or the app) closed it; 0 while it is open */
  closedAt: number;
  /** the app closed it, the detector would have waited */
  mine?: boolean;
  /** the live captions of this turn so far, the agent's own words heard back already taken out */
  text: string;
  /** when the newest word landed; 0: none yet */
  lastWordAt: number;
  /** the captions have finished every sentence of it: a full stop missing now is really missing */
  finished: boolean;
  /** the voice session's final transcript, once it lands (null until then) */
  final: string | null;
  /** the live captions write words as they are spoken: silence in them means something */
  witness: boolean;
  /** the last moment the mic's level was a voice's; null when it is not measured */
  voiceAt: number | null;
  /** the voice stands well out of the room's noise, so `voiceAt` can time a silence */
  clear?: boolean;
  names?: string[];
};
export type Verdict = { act: "wait" | "take" | "reply" | "drop"; cls: TurnClass; why: string };
/**
 * What to do with the human's turn now. `take`: close it (the detector still holds it open). `reply`: closed, answer it.
 * `drop`: closed and nobody said anything: no answer (11 Dec 13:33, a noise got "Okay. I'm going to hold there...").
 * `patienceMs`: the wait after the detector closes a finished sentence that asks nothing (per eagerness, B46).
 */
export function judgeTurn(t: TurnView, now: number, patienceMs = 800, w: Tuning = HANDOVER): Verdict {
  const text = t.closedAt && t.final ? t.final : t.text;
  const cls = classifyTurn(text, t.names);
  const wait = (why: string): Verdict => ({ act: "wait", cls, why });
  // a voice now, or one heard since the last word landed: its words are on their way
  const voice = t.voiceAt !== null && (now - t.voiceAt < w.voiceMs || (t.lastWordAt > 0 && t.voiceAt > t.lastWordAt && now - t.voiceAt < w.lagMs));
  if (!t.closedAt) {
    if (!t.witness) {
      // no captions, or a model that writes a batch of words only after a pause of its own: no new words proves nothing,
      // they may be in the middle of a sentence. Only a silence measured on the mic, or the detector, ends the turn
      const quiet = t.voiceAt === null ? 0 : now - Math.max(t.voiceAt, t.lastWordAt, t.startedAt);
      return quiet >= w.openMs ? { act: "take", cls, why: "no voice" } : wait("listening");
    }
    if (cls === "none" || !t.lastWordAt) {
      if (voice && now - t.startedAt < 2 * w.noWordsMs) return wait("a voice");
      // a voice that stands well out of the room, and no words: the captions may have stalled, so it counts from its end
      const from = t.clear && t.voiceAt !== null ? Math.max(t.voiceAt, t.startedAt) : t.startedAt;
      return now - from >= w.noWordsMs ? { act: "take", cls, why: "no words" } : wait("listening");
    }
    const quiet = now - t.lastWordAt;
    if (quiet >= w.hardMs && !(voice && t.clear)) return { act: "take", cls, why: "ceiling" };
    if (voice) return wait("a voice");
    if (cls === "ask" && quiet >= w.askMs) return { act: "take", cls, why: "a clear ask" };
    if (cls === "point" && quiet >= w.pointMs) return { act: "take", cls, why: "a finished point" };
    return quiet >= w.openMs ? { act: "take", cls, why: "ceiling" } : wait(cls);
  }
  const since = now - t.closedAt;
  if (cls === "none") {
    if (t.final !== null) return { act: "drop", cls, why: "no words" };
    if (since < w.finalMs) return wait("its words");
    return t.witness ? { act: "drop", cls, why: "no words" } : { act: "reply", cls, why: "no transcript" };
  }
  if (cls === "ask") return { act: "reply", cls, why: "a clear ask" };
  const patience = !t.mine ? patienceMs : Math.max(patienceMs, t.final === null ? w.finalWaitMs : w.checkMs);
  if (cls === "point") return since >= patience ? { act: "reply", cls, why: "a finished point" } : wait(cls);
  // open, yet the detector heard an end: its last word or full stop may only be late
  if (!trails(text)) {
    if (asks(lastSentence(text, t.names ?? []), text)) return { act: "reply", cls: "ask", why: "a clear ask" };
    if (!t.finished && t.final === null && since < w.settleMs) return wait("its last words");
    return since >= patience ? { act: "reply", cls, why: "the detector" } : wait(cls);
  }
  // its room runs from the last word, or from the stop when no word was timed
  return now - (t.lastWordAt || t.closedAt) >= w.openMs ? { act: "reply", cls, why: "ceiling" } : wait(cls);
}

/** Ask the captions to finish the sentence now? Once per silence, only while what it says would change the wait. */
export function wantsFinish(t: TurnView, now: number, w: Tuning = HANDOVER): boolean {
  if (!t.witness || t.finished || !t.lastWordAt || /[.?!]\s*$/.test(t.text)) return false;
  const silent = t.voiceAt === null ? 0 : now - t.voiceAt;
  // the level heard the voice stop (the words follow) where it can be trusted, else the words themselves have dried up
  return (t.clear && silent >= w.finishMs) || now - t.lastWordAt >= w.finishMs + 200;
}

/* ------------------------------------------------------------------ the room's own level */

/** The mic's level against a floor learned from the room: a steady fan raises the floor and is never a voice. */
export class VoiceLevel {
  private db: number[] = [];
  private hits: number[] = [];
  /** the last moment it was a voice */
  at = 0;
  /** B235: the last moment it was a strong voice: STRONG_DB over the floor and over STRONG_MIN_DB (a breath, a click,
   *  typing or a fan's breathing rarely holds that for 400 ms; speech does) */
  strongAt = 0;
  static STRONG_DB = 10;
  static STRONG_MIN_DB = -50;
  static KEEP = 160; // samples (8 s at 50 ms): long enough to hold the gaps between words, short enough to follow a fan that speeds up
  static OVER_DB = 5;
  static QUIET_DB = -58; // under this nothing is a voice, however quiet the room
  /** One sample (dBFS over about 50 ms). Three of the last five well over the floor are a voice; a click is one. */
  push(db: number, now: number): boolean {
    const v = Number.isFinite(db) ? Math.max(-100, db) : -100;
    this.db.push(v);
    if (this.db.length > VoiceLevel.KEEP) this.db.shift();
    const s = [...this.db].sort((a, b) => a - b);
    const floor = s[Math.floor(s.length * 0.15)];
    // where the voice stands far over the room, a third of the way up to it: Chrome's noise suppression lets what is
    // left of a fan breathe by more than OVER_DB (a real room in the browser, 11 Dec)
    const over = Math.max(VoiceLevel.OVER_DB, (s[Math.floor(s.length * 0.9)] - floor) / 3);
    this.hits.push(v > Math.max(floor + over, VoiceLevel.QUIET_DB) ? 1 : 0);
    if (this.hits.length > 5) this.hits.shift();
    const voice = this.hits[this.hits.length - 1] === 1 && this.hits.reduce((a, b) => a + b, 0) >= 3;
    if (voice) this.at = now;
    if (voice && v >= Math.max(floor + VoiceLevel.STRONG_DB, VoiceLevel.STRONG_MIN_DB)) this.strongAt = now;
    return voice;
  }
  /** the quiet end of what was heard lately (its 15th percentile) */
  floor(): number {
    const s = [...this.db].sort((a, b) => a - b);
    return s[Math.floor(s.length * 0.15)] ?? -100;
  }
  /** The loud parts stand 12 dB or more over the floor: a silence can be timed by the level alone. */
  get clear(): boolean {
    const s = [...this.db].sort((a, b) => a - b);
    return s.length > 20 && s[Math.floor(s.length * 0.9)] - this.floor() >= 12;
  }
  reset() {
    this.db = [];
    this.hits = [];
    this.at = 0;
    this.strongAt = 0;
  }
}

const AT_THE_MOUTH = /airpods|earpods|ear ?buds|\bbuds\b|headset|headphone|hands.?free|\bhfp\b|jabra|plantronics|\bpoly\b|\bbeats\b|\bbose\b|sony w[hf]-|lavalier|\blav\b|wireless go/i;
/** Which of the provider's noise filters fits the microphone in use, from its name: near_field for one at the mouth,
 *  far_field for a laptop's own, a webcam's, a display's or any other across a desk (B93). */
export const micKind = (label: string | undefined): "near_field" | "far_field" => (AT_THE_MOUTH.test(label || "") ? "near_field" : "far_field");

/* ------------------------------------------------------------------ what may cut an agent */

/** said along with someone, not over them: none of these takes the floor */
const ALONG = new Set(["okay", "ok", "yeah", "yep", "yes", "right", "sure", "cool", "great", "nice", "good", "wow", "amen", "exactly", "thanks"]);
/** small words, the ones a recognizer makes of a hum ("And that." 11 Dec, test room): two of them are not yet a sentence */
/** words that turn a sentence round: never taken for a misheard one, and one of them is enough to mean it */
const TURNS = new Set(["not", "never", "nor", "neither", "without", "instead", "except", "minus"]);
const SMALL = new Set(["and", "the", "a", "an", "that", "this", "it", "is", "in", "on", "of", "to", "so", "but", "or", "i", "you", "we", "he", "she", "they", "was", "for", "at", "then", "there", "oh", "bye", "what"]);
/** The part of an agent's line that can be in the room now: what played between two points, with a margin each side. */
export function lineBetween(line: string, fromMs: number, toMs: number, totalMs: number): string {
  const w = line.split(/\s+/).filter(Boolean);
  // a line still being rendered has no length yet (B66): between a slow voice and a fast one
  const known = Number.isFinite(totalMs) && totalMs > 0;
  const at = (ms: number, msPerWord: number) => (known ? (ms / totalMs) * w.length : ms / msPerWord);
  return w.slice(Math.max(0, Math.floor(at(fromMs, 450)) - 8), Math.ceil(at(toMs, 280)) + 5).join(" ");
}
// "shouldn't" is "should not": the word that turns the sentence round must stand on its own
// and what a transcript writes as a mark must stand as the word that is said, or stripping it changes the sense: "-5" is not
// "5", "$5" not "5%", "1.5" not "15", "US" not "us". Commas and full stops are the recognizer's guess, so they are ignored.
const MARKS: [RegExp, string][] = [
  [/[’]/g, "'"], [/\bcan't\b/gi, "can not"], [/\bwon't\b/gi, "will not"], [/n't\b/gi, " not"],
  [/(\d),(?=\d{3}\b)/g, "$1"], [/(^|[\s($€£¥])[-−–]\s?(?=[$€£¥]?\.?\d)/g, "$1 minus "], [/(^|[\s(])\+\s?(?=[$€£¥]?\.?\d)/g, "$1 plus "],
  [/(\d)[.](?=\d)/g, "$1point"], [/(^|[^\w])[.](?=\d)/g, "$1 0point"], [/(\d):(?=\d)/g, "$1h"], [/(\d)\s?[/⁄](?=\d)/g, "$1over"], [/(\d)[-−–](?=\d)/g, "$1 to "],
  [/([$€£¥])\s?([\d]\w*)/g, "$2 $1"], [/\$|\b(?:dollars?|USD)\b/gi, " dollar "], [/€|\b(?:euros?|EUR)\b/gi, " euro "], [/£|\b(?:pounds?|GBP)\b/gi, " pound "], [/¥|\byen\b/gi, " yen "],
  [/%|\bper cent\b/gi, " percent "], [/‰/g, " permille "], [/°/g, " degrees "], [/&/g, " and "], [/\+/g, " plus "], [/<=|≤/g, " at most "], [/>=|≥/g, " at least "], [/≠|!=/g, " not equals "], [/=/g, " equals "], [/[×*]/g, " times "], [/÷/g, " over "], [/</g, " under "], [/>/g, " above "], [/#/g, " hash "], [/@/g, " at "], [/[~≈]/g, " about "],
  [/\bUS\b/g, "usa"], [/\bWHO\b/g, "w h o"], [/\bIT\b/g, "i t"],
];
// "5" and "five" are one word, whichever the recognizer writes
const DIGITS = new Map("zero one two three four five six seven eight nine ten eleven twelve".split(" ").map((w, i) => [w, String(i)]));
const spoken = (t: string) => wordsOf(MARKS.reduce((s, [from, to]) => s.replace(from, to), t)).map((w) => DIGITS.get(w) ?? w);
/** A value that is not the agent's is worth an answer even in a long sentence of its words ("one" is heard in anything). */
const VALUE = /^(?!1$)\d|^(?:percent|permille|dollar|euro|pound|yen)$/;
const NUMBER = /\d|^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|\w+ty|hundred|thousand|million|billion|half|double|twice|first|second|third|plus|percent|permille|degrees|dollar|euro|pound|yen)$/;
/**
 * The words of `heard` that are not the agent's own line coming back through the speakers. An echo keeps the line's
 * order, so a word is taken for one only next to a neighbour that also stands next to it in the line: sharing words is
 * not enough ("What's on the agenda?" over a line about the agenda, test room 11 Dec). It is misheard as often as not
 * (13:42: Claude's "I've just caught it up" came back as "I just called." and cut him), so a word that starts like the
 * line's counts, when its neighbour is exact; never a "not", a number or a name. This only decides who is cut and what is
 * answered: nothing is ever erased on a likeness (see `wholeEcho`).
 */
export const ownWords = (heard: string, line: string, names: string[] = []): string[] => {
  const mine = ownMask(heard, line, names);
  return spoken(heard).filter((_, i) => mine[i]);
};
function ownMask(heard: string, line: string, names: string[]): boolean[] {
  const bareOf = (w: string) => w.split("'")[0];
  const l = spoken(line).map(bareOf);
  const h = spoken(heard);
  const bare = h.map(bareOf);
  const called = new Set(names.map((n) => n.toLowerCase()));
  const strict = (w: string) => w.length <= 2 || TURNS.has(w) || STOP.has(w) || NUMBER.test(w) || called.has(w);
  const exact = bare.map((w) => l.flatMap((x, j) => (x === w || (!strict(w) && !strict(x) && (x.startsWith(w) || w.startsWith(x))) ? [j] : [])));
  const like = bare.map((w, i) => [...exact[i], ...(strict(w) ? [] : l.flatMap((x, j) => (!strict(x) && x.slice(0, 2) === w.slice(0, 2) ? [j] : [])))]);
  const follows = (from: number[] | undefined, to: number[] | undefined) => !!from?.some((a) => to?.some((b) => b > a && b - a <= 2));
  const echo = (i: number) => (h.length === 1 ? exact[i].length > 0 && !STOP.has(h[i])
    : follows(exact[i - 1], like[i]) || follows(like[i - 1], exact[i]) || follows(like[i], exact[i + 1]) || follows(exact[i], like[i + 1]));
  return h.map((w, i) => !HUM.test(w) && !echo(i));
}
/** Words that mean it on their own, over an agent: "stop", "not", a name. */
const decides = (own: string[], names: string[]) => own.some((w) => STOP.has(w) || TURNS.has(w) || names.some((n) => n.toLowerCase() === w));
const runs = (mine: boolean[]) => mine.reduce<number[]>((r, m) => (m ? r.push((r.pop() ?? 0) + 1) : r.push(0), r), [0]);
/** This many of the agent's words heard back, and the speakers leak into the mic in this room. */
const LEAK_WORDS = 5;
/** In such a room the recognizer keeps mishearing two or three words in a row ("fills the screen every time. The", test
 *  room 11 Dec, raw echo): only a run this long is a sentence of the human's. */
const OWN_RUN = 5;
/**
 * Cut the agent now? Two words of the human's own that say something, in what was heard last, or one that means it
 * ("stop", "not", a name). Where the agent's line is heard leaking back, a run of five. A cough, a hum and a fan have no
 * words; an echo has the agent's; "yeah, okay" goes along with the agent. `live`: from the captions as they come, whose
 * recognizer is told the agents' names and hears them in a faint echo ("Claude", test room 11 Dec): there a name needs
 * one more word, or the final transcript.
 */
export function bargesIn(heard: string, line: string, names: string[] = [], live = false): boolean {
  const h = spoken(heard);
  const mine = ownMask(heard, line, names);
  if (decides(h.filter((_, i) => mine[i]), live ? [] : names)) return true;
  if (h.filter((w, i) => !mine[i] && !HUM.test(w)).length >= LEAK_WORDS) return (runs(mine).at(-1) ?? 0) >= OWN_RUN;
  // the newest words decide: a real "what about..." after a while is still a cut-in
  const from = Math.max(0, h.length - 6);
  const real = h.filter((w, i) => i >= from && mine[i] && !ALONG.has(w));
  if (real.filter((w) => !SMALL.has(w)).length >= 2 && real.length * 2 >= h.length - from) return true;
  // B124: nothing heard is the agent's own line, and it is a sentence: three words of theirs, one of them more than a
  // small word ("This is a problem" did not cut Codex, 12 Dec 15:50). An echo shares the line's words; a hum is one or two
  const clean = h.length > 0 && h.every((w, i) => mine[i] || HUM.test(w));
  const said = h.filter((w, i) => mine[i] && !ALONG.has(w));
  return clean && said.length >= 3 && said.some((w) => !SMALL.has(w));
}
/** From this many words on, what was heard over an agent is measured as a whole: a short sentence is the human's on one
 *  word of their own, a long one that is the agent's but for a few words is the agent's, misheard. */
export const LONG_WORDS = 9;
/**
 * Said over an agent: is there something of the human's in it, to be answered? One word of their own in a short sentence
 * is enough ("the monthly plan"), or a question made of the agent's words. One or two words that ask nothing are what a
 * recognizer makes of a hum ("Amen."): on the record, not answered. Asked of the final transcript: the live captions
 * mishear an echo too often.
 */
export function saysSomething(heard: string, line: string, names: string[] = []): boolean {
  const h = spoken(heard);
  const mine = ownMask(heard, line, names);
  const own = h.filter((_, i) => mine[i]);
  const real = own.filter((w) => !ALONG.has(w) && !SMALL.has(w));
  if (decides(own, names) || own.some((w) => VALUE.test(w)) || Math.max(...runs(mine)) >= OWN_RUN) return true;
  if (h.length >= LONG_WORDS) return real.length >= 2 && own.length / h.length >= 0.2;
  if (h.length < 3 && classifyTurn(heard, names) !== "ask") return false;
  return real.length > 0 || (/\?\s*$/.test(heard.trim()) && !spoken(line).join(" ").includes(h.join(" ")));
}
/** It is the agent's line, misheard here and there: long, and nothing in it is the human's. Never erased: kept on the
 *  record, and neither answered nor handed to an agent. */
export const mostlyEcho = (heard: string, line: string, names: string[] = []) => !!line.trim() && spoken(heard).length >= LONG_WORDS && !saysSomething(heard, line, names);
/** At least this many words while the line still plays, or it may be an answer made of the agent's words ("the plain list
 *  with a drop of water"); more when the line was over before the sound was. */
export const ECHO_WORDS = 8;
export const ECHO_WORDS_AFTER = 12;
/**
 * The only echo that may be taken off the record: every word of it, in the line's order, with none missing, none added and
 * none misheard (review of round 5: "We should not renew..." was erased as an echo of "We should renew..."). Anything less
 * stays, as the human's: an echo kept by mistake costs a line in the transcript, a sentence erased costs their trust.
 */
export function wholeEcho(heard: string, line: string, least = ECHO_WORDS): boolean {
  // a question is not the statement it is made of: the mark counts as a word, at its own place
  const exact = (t: string) => ` ${spoken(t.replace(/\?/g, " qmark ")).join(" ")} `;
  return spoken(heard).length >= least && exact(line).includes(exact(heard));
}

/** B263: a turn begun this long after a host's or an agent's line ended may be that line's echo (Test 6: 0 s, final 9 s on) */
export const ECHO_GAP_MS = 8000;
/** B263: the longest turn the short echo guard judges; a longer one is `wholeEcho`'s and `mostlyEcho`'s */
export const SHORT_ECHO_WORDS = 12;
/**
 * B263 (17 Dec, Test 6, 15:39:19 to 15:39:28): Conn's "Understood. I will wait." came back through the speakers as the
 * human's turn "I understand. I wait.": four words, misheard, far under `wholeEcho`'s eight exact ones. A short turn is the line's
 * echo when nearly all of its words are the line's, in the line's order, a word that starts like the line's counting
 * ("understand", "understood"); and none of its own turns or stops the sentence ("not", "no", "stop") or says a number
 * the line does not. `line`: the words of a line that was playing or had just ended when the turn began (the caller
 * keeps the time window, ECHO_GAP_MS). Anything less is the human's: a sentence erased costs his trust.
 */
export function shortEcho(heard: string, line: string): boolean {
  const h = spoken(heard).filter((w) => !HUM.test(w));
  // the line by its sentences: a question in it is matched as a question ("Open it." answers "Open it? I can.", review P2)
  const parts = line.split(/(?<=[.!?])\s+/).map((x) => ({ w: spoken(x), q: /\?\s*$/.test(x.trim()) }));
  const l = parts.flatMap((p) => p.w);
  const lq = parts.flatMap((p) => p.w.map(() => p.q));
  if (h.length < 2 || h.length > SHORT_ECHO_WORDS || !l.length) return false;
  // the words that turn a sentence round, stop it or say an amount agree both ways (review P1): "Stop it." is not the echo
  // of "Do not stop it.", nor "Send fifty dollars." of "Send fifty thousand dollars."
  const key = (w: string) => TURNS.has(w) || STOP.has(w) || NUMBER.test(w) || VALUE.test(w);
  const hk = h.filter(key).sort().join(" "), lk = l.filter(key).sort().join(" ");
  if (hk !== lk) return false;
  const strict = (w: string) => w.length <= 3 || key(w);
  const same = (a: string, b: string) => {
    if (a === b) return true;
    if (strict(a) || strict(b)) return false;
    let k = 0;
    while (k < a.length && k < b.length && a[k] === b[k]) k++;
    return k >= Math.max(4, Math.ceil(0.6 * Math.min(a.length, b.length)));
  };
  // the longest run of the turn's words found in the line in order (gaps allowed: "I will wait" heard as "I wait")
  const dp = Array.from({ length: h.length + 1 }, () => new Array<number>(l.length + 1).fill(0));
  for (let i = 1; i <= h.length; i++)
    for (let j = 1; j <= l.length; j++) dp[i][j] = same(h[i - 1], l[j - 1]) ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  const m = dp[h.length][l.length];
  if (m < 2 || m / h.length < 0.75 || m / l.length < 0.5) return false; // half the line at least: "The annual plan." is an answer
  // every word left over is a small one ("I understand. I wait."): one word of his own ("the monthly plan", "review" for
  // "renew") makes it his (round 5's review: a correction said over an agent is never erased)
  const mine = new Array<boolean>(h.length).fill(false);
  const asked = /\?/.test(heard);
  for (let i = h.length, j = l.length; i > 0 && j > 0; ) {
    if (same(h[i - 1], l[j - 1]) && dp[i][j] === dp[i - 1][j - 1] + 1) {
      if (lq[j - 1] !== asked) return false; // the sentence it echoes is a question and his words are not, or the other way
      mine[i - 1] = true; i--; j--;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) i--;
    else j--;
  }
  return h.every((w, i) => mine[i] || SMALL.has(w));
}

/** Where a cut line picks up (s): the last pause at least `backS` before the cut, so a phrase is heard whole; without a
 *  pause (not measured), that far back. `pauses`: the middles of the line's silences, in seconds. */
export function pickUpAt(cutS: number, pauses: number[], backS = 0.8, maxBackS = 6): number {
  const p = pauses.filter((x) => x <= cutS - backS && x >= cutS - maxBackS).at(-1);
  return Math.max(0, p ?? (cutS <= maxBackS && !pauses.some((x) => x <= cutS - backS) ? 0 : cutS - 2.5));
}
/** The middles (s) of the silences in a clip: `rms` per `stepS`, at least `minS` long, 25 dB under its loud parts. */
export function pausesIn(rms: number[], stepS: number, minS = 0.18): number[] {
  const loud = [...rms].sort((a, b) => a - b)[Math.floor(rms.length * 0.9)] ?? 0;
  const out: number[] = [];
  let from = -1;
  for (let i = 0; i <= rms.length; i++) {
    const low = i < rms.length && rms[i] < loud * 0.056;
    if (low && from < 0) from = i;
    if (!low && from >= 0) {
      if ((i - from) * stepS >= minS) out.push(((from + i) / 2) * stepS);
      from = -1;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ a line that waited */

/** More words than this since a line was made, and the talk has moved on, whatever they were. */
export const MOVED_ON_WORDS = 60;
/**
 * Does a held line still fit what the human said since it was made (B86)? It does not once they asked for something new,
 * turned to another agent, or said a lot. A few words, or the end of the same thought, leave it standing.
 * `others`: the names of every agent but the one speaking.
 */
export function overtaken(said: string, names: string[] = [], others: string[] = []): boolean {
  const n = wordsOf(said).length;
  if (n < 3) return false;
  if (n > MOVED_ON_WORDS || asksAnywhere(said, names)) return true;
  return said.split(/(?<=[.?!])\s+/).some((s) => others.some((o) => o && new RegExp(`^(?:\\W|(?:okay|ok|so|and|hey|now)\\b)*${o.replace(/[^\p{L}\p{N} ]/gu, "")}\\b\\s*,`, "iu").test(s)));
}
