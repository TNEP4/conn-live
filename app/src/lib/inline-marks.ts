// A chat message as words (B72, 10 Dec): the transcript is a reading column, not a document, so its lines show the words
// and keep bold, code and links; the formatting marks themselves never show. Pure (no DOM): unit-tested directly.
export type Piece = { text: string; href?: string; bold?: boolean; code?: boolean };

const INLINE = /\[([^\]\n]+)\]\(([^()\s]+)\)|\*\*([^*\n]+)\*\*|`([^`\n]+)`|(?<![\w*])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![\w*])/g;
/** headings lose their #, list lines get a bullet */
const lines = (text: string) => text.replace(/^[ \t]*#{1,6}[ \t]+/gm, "").replace(/^([ \t]*)[-*+][ \t]+/gm, "$1• ");

export function pieces(text: string): Piece[] {
  const s = lines(text);
  const out: Piece[] = [];
  let i = 0;
  for (const m of s.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > i) out.push({ text: s.slice(i, at) });
    if (m[1] !== undefined) out.push({ text: m[1].replace(/[*`]/g, ""), href: m[2] });
    else if (m[3] !== undefined) out.push(...pieces(m[3]).map((p) => ({ ...p, bold: true })));
    else if (m[4] !== undefined) out.push({ text: m[4], code: true });
    else out.push({ text: m[5] });
    i = at + m[0].length;
  }
  if (i < s.length) out.push({ text: s.slice(i) });
  return out;
}
/** the same, as one plain string (copying the transcript) */
export const plainText = (text: string) => pieces(text).map((p) => p.text).join("");
