// B174 (16 Dec test 2): a caption that restructures itself and changes a line by itself reads as weird. A caption
// used to be one paragraph the browser wrapped again with every new word, so a word could jump back to the line above
// and a line already read could change. Here the caption breaks its own lines, and a line once shown stays as it is: new
// words go on the end of the last line, and when one does not fit a new line starts under it (the full one moves up
// whole). Only words that change (a transcript revising itself) re-lay what follows them. Pure, so the tests import it.

import { segmentsOf } from "./caption-pace.ts";

/** the pieces (each a word with the space after it, or a piece of a script without spaces: tokensOf), and where each
 *  line starts (an index into them). A line is its pieces joined as they are. */
export type Lines = { words: string[]; starts: number[] };

/** a caption's pieces: joined, they are the text again (from its first word) */
export function tokensOf(text: string): string[] {
  const seg = segmentsOf(text);
  return seg.map((x, i) => text.slice(x.start, i + 1 < seg.length ? seg[i + 1].start : text.length));
}
const join = (ws: string[]) => ws.join("").trimEnd();
const sameWord = (a: string | undefined, b: string | undefined) => a?.trimEnd() === b?.trimEnd();

/** Lay `words` into lines no wider than `fits` allows, keeping every line of `prev` that is still the same words. A line
 *  that ended because the next word did not fit stays ended, even if a shorter word comes in its place later. A word too
 *  long for any line has a line to itself. */
export function layLines(prev: Lines | null, words: string[], fits: (line: string) => boolean): Lines {
  if (!words.length) return { words: [], starts: [0] };
  let starts: number[] = [0];
  let from = 0;
  if (prev && prev.words.length) {
    // how many words are as they were
    let k = 0;
    while (k < words.length && k < prev.words.length && sameWord(words[k], prev.words[k])) k++;
    // every line that starts at or before them stays where it starts (its words before k are unchanged): the last one is
    // the open line the rest of the words continue
    // (one that starts right at the first changed word too: the line before it is whole and stays closed)
    starts = prev.starts.filter((s) => s === 0 || (s <= k && s < words.length));
    from = k;
  }
  let line = starts[starts.length - 1];
  for (let i = Math.max(from, line + 1); i < words.length; i++) {
    if (fits(join(words.slice(line, i + 1)))) continue;
    starts.push(i);
    line = i;
  }
  return { words, starts };
}

/** the lines as text, each with the character it starts at in `words.join("")` */
export function lineTexts(l: Lines): { text: string; from: number; start: number }[] {
  let from = 0;
  return l.starts.map((s, n) => {
    const end = n + 1 < l.starts.length ? l.starts[n + 1] : l.words.length;
    const raw = l.words.slice(s, end).join("");
    const out = { text: raw.trimEnd(), from, start: s };
    from += raw.length;
    return out;
  });
}

/** Review S14: the "(cut off)" after a line goes on that line only if the line still fits with it; else on its own. */
export const tailFits = (last: string, tail: string, fits: (line: string) => boolean) => fits(last + tail);
