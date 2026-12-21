// B174 (16 Dec test 2): the caption moved too fast; pace it to what the agent is actually saying. An
// agent's words reach the page long before its voice says them (the transcript runs ahead of the audio, and an aloud clip
// has all its words at once). Here the caption follows the voice instead: a word shows when the voice gets to it, never
// before. Pure, so the tests import it.
//
// The clock is the audio's own: a realtime voice's starts when its audio starts playing (output_audio_buffer.started),
// an aloud clip's when its <audio> starts and runs over its known length. Without word timings the line is paced by
// how fast the voice speaks: a "beat" is a character, a sentence's stop and a comma's breath count a few more, and the
// rate is learned from each line the voice finishes (its beats over how long its audio played).

/** a voice says about this many beats a second (about 160 words a minute), until it has been measured */
export const BEATS_PER_S = 15;
/** what a full stop, a question or an exclamation adds (the pause after it), and a comma, a colon or a dash */
const STOP_BEATS = 6, BREATH_BEATS = 2;
/** the audio reaches the ear this long after it starts (the jitter buffer) */
export const EAR_MS = 150;
/** no audio clock came at all (an observer, a lost event): the words go at the voice's pace from this long after the first */
export const NO_AUDIO_MS = 2500;
/** a measured rate is believed between these */
const RATE_MIN = 8, RATE_MAX = 26;

/** `born`: the first words came (ms, Date.now). `at`: the audio started. `ms`: its whole length, when known (a clip).
 *  `over`: the audio ended (all the words have been said, or the line was cut where the voice stopped) */
export type Pace = {
  born: number; at?: number; ms?: number; over?: boolean;
  /** it ended early: the words are the ones the voice reached */ cut?: boolean;
  /** the realtime reply it belongs to: its own audio is its clock, never another reply's (review S14) */ resp?: string;
  /** an aloud clip: where its audio is now (ms into the line), null until it plays. The media's own position, so a slow
   *  start or a stall never runs the words ahead of it (review S14) */ pos?: () => number | null;
};

const STOP = /[.!?…。！？]["'”’」』)\]]*$/, BREATH = /[,;:—–\-、，；：]["'”’」』)\]]*$/;
/** scripts written without spaces (Chinese, Japanese) and full-width forms: a character there is a syllable or more */
const DENSE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;
const DENSE_ALL = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/g;
/** what one character of such a script counts, against one letter of a spaced one */
const DENSE_BEATS = 3;
let segmenter: Intl.Segmenter | null | undefined;
/** The pieces a caption may break between and reveal one at a time: words, where words have spaces; in a script without
 *  them (review S14: a Chinese or Japanese sentence was one "word" wider than the screen, shown all at once), the
 *  words Intl.Segmenter finds (one character at a time where it is missing), punctuation kept on the piece before. */
export function segmentsOf(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (const m of text.matchAll(/\S+/g)) {
    const w = m[0], at = m.index!;
    if (!DENSE.test(w)) { out.push({ start: at, end: at + w.length }); continue; }
    if (segmenter === undefined) segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;
    const parts = segmenter ? [...segmenter.segment(w)].map((x) => ({ i: x.index, s: x.segment, word: !!x.isWordLike })) : [...w].reduce<{ i: number; s: string; word: boolean }[]>((a, c) => (a.push({ i: a.length ? a[a.length - 1].i + a[a.length - 1].s.length : 0, s: c, word: /[\p{L}\p{N}]/u.test(c) }), a), []);
    let cur: { start: number; end: number } | null = null;
    for (const x of parts) {
      const a = at + x.i, b = a + x.s.length;
      if (cur && !x.word) { cur.end = b; continue; }
      if (cur) out.push(cur);
      cur = { start: a, end: b };
    }
    if (cur) out.push(cur);
  }
  return out;
}

/** each word of the text: where it starts and ends (characters) and the beat the voice reaches it at */
export function beatsOf(text: string): { words: { start: number; end: number; beat: number }[]; total: number } {
  const words: { start: number; end: number; beat: number }[] = [];
  let beat = 0;
  for (const { start, end } of segmentsOf(text)) {
    const w = text.slice(start, end);
    words.push({ start, end, beat });
    const dense = w.match(DENSE_ALL)?.length ?? 0;
    beat += w.length + dense * (DENSE_BEATS - 1) + (dense ? 0 : 1) + (STOP.test(w) ? STOP_BEATS : BREATH.test(w) ? BREATH_BEATS : 0);
  }
  return { words, total: beat };
}

/** How many characters of `text` the voice has reached at `now`: always the end of a whole word (or 0). */
export function revealed(text: string, pace: Pace | undefined, now: number, rate = BEATS_PER_S): number {
  if (!pace || pace.over) return text.length;
  let ms: number;
  if (pace.pos) {
    // a clip: its media's own position, nothing before it plays
    const p = pace.pos();
    if (p === null) return 0;
    ms = p;
  } else ms = now - (pace.at ?? pace.born + NO_AUDIO_MS) - EAR_MS;
  if (ms < 0) return 0;
  const { words, total } = beatsOf(text);
  // a clip's length is known: its words spread over it; else the voice's rate
  const at = pace.ms && pace.ms > 0 ? (ms / pace.ms) * total : (ms / 1000) * rate;
  let n = 0;
  for (const w of words) {
    if (w.beat >= at) break; // (at the very start nothing is heard yet)
    n = w.end;
  }
  return n;
}

/** The rate learned so far, per voice: what one finished line measured, blended into what the earlier ones did. */
const rates = new Map<string, number>();
export const rateOf = (who: string) => rates.get(who) ?? BEATS_PER_S;
/** A line's audio played to its end: its beats over how long it played (from its start, less the ear's delay). Lines too
 *  short to tell and rates nobody speaks at are left out. */
export function learnRate(who: string, text: string, pace: Pace | undefined, endedAt: number): number {
  if (pace?.at === undefined || pace.ms || pace.pos) return rateOf(who);
  const ms = endedAt - pace.at - EAR_MS;
  const { total } = beatsOf(text);
  if (ms < 1500 || total < 20) return rateOf(who);
  const r = (total / ms) * 1000;
  if (r < RATE_MIN || r > RATE_MAX) return rateOf(who);
  const next = rates.has(who) ? 0.6 * rates.get(who)! + 0.4 * r : r;
  rates.set(who, next);
  return next;
}

/** What of a caption line shows now: the words its voice has reached while it is being said (a paced line), else all of
 *  it. Every place a line is drawn uses this (review S14: the line above the newest one showed the whole transcript). */
export function heardSoFar(t: { who: string; text: string; pace?: Pace }, now: number): { text: string; pacing: boolean } {
  if (!t.pace || t.pace.over) return { text: t.text, pacing: false };
  return { text: t.text.slice(0, revealed(t.text, t.pace, now, rateOf(t.who))), pacing: true };
}
