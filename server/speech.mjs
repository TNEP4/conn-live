// Speak versus chat (meeting discipline, point 4; retuned by B58, contract "B58 talk to the human").
// The human, 10 Dec round 4: "I don't want you to tell me to look at the chat. I want you to talk to me. I'm not looking at
// the chat." So a spoken answer up to about 150 words (about 900 characters) is spoken whole, numbers and all. Only
// what cannot be heard well goes to the chat: a list, a table, a link, code. Then the chat keeps the original and the
// room says it in full sentences (the agent's own `spoken` words, else `speakable()` below), never "see the chat".
//
// speechShape(text) classifies one line. The guard (room.say, server/actions.mjs) uses it. scripts/speech-shape.mjs runs
// the same check over a session's recorded lines.
import { oneLine } from './bus.mjs';

export const SPEECH_LIMITS = Object.freeze({
  chars: 900, // about 150 words, about a minute of speech: spoken whole
  rows: 6, // table rows or list items said aloud; past this, a count of the rest
});

const BULLET = /^\s*(?:[-*•]|\d{1,2}[.)])\s+\S/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/m;
const FENCE = /^\s*(```|~~~)/m;
const LINK = /\bhttps?:\/\/\S+|\bwww\.\S+\.\w{2,}/i;
const CODE = /(=>|\(\)\s*[;{]|[{};]\s*$|\b(?:const|let|function|import|export|return)\s+\w+\s*[=(]|<\/?[a-z][\w-]*>|\w+\.\w+\()/m;

/** The sentences of a line: decimals ("2.4 s") and file names ("notes.md") do not split it. */
export function sentences(text) {
  const t = oneLine(text, 20000);
  return t ? t.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s)) : [];
}

/**
 * -> { ok, reasons: [...], sentences, chars, spoken }
 *    reasons (ok: false): list | table | link | code | long (over SPEECH_LIMITS.chars)
 *    spoken: what the room says aloud for it (speakable(text)); '' when nothing in it can be said
 */
export function speechShape(text, limits = SPEECH_LIMITS) {
  const raw = String(text ?? '');
  const flat = oneLine(raw, 20000);
  const reasons = [];
  const lines = raw.split(/\r?\n/);
  if (TABLE_RULE.test(raw)) reasons.push('table');
  else if (lines.filter((l) => BULLET.test(l)).length >= 2) reasons.push('list');
  if (LINK.test(raw)) reasons.push('link');
  if (FENCE.test(raw) || CODE.test(raw.replace(/`[^`\n]*`/g, ''))) reasons.push('code');
  if (flat.length > limits.chars) reasons.push('long');
  return { ok: !reasons.length, reasons, sentences: sentences(raw).length, chars: flat.length, spoken: speakable(raw, limits) };
}

const host = (u) => { try { return new URL(/^www\./i.test(u) ? `https://${u}` : u).hostname.replace(/^www\./, ''); } catch { return 'the link'; } };
const end = (s) => (/[.!?:]$/.test(s) ? s : `${s}.`);

/**
 * A line as full spoken sentences: markdown marks out, a list's items and a table's rows as sentences (the first few,
 * then "And N more."), a link as its site's name, code blocks dropped, at most about 150 words (whole sentences).
 */
export function speakable(text, limits = SPEECH_LIMITS) {
  const out = [];
  let rows = 0; let more = 0; let header = null;
  let fenced = false;
  for (let line of String(text ?? '').split(/\r?\n/)) {
    if (!fenced && /^\s*(?:\*\*)?sources?\s*:/i.test(line)) break; // B49: the Sources list is read, never spoken
    if (FENCE.test(line)) { fenced = !fenced; continue; } // code is not said
    if (fenced || !line.trim()) continue;
    if (TABLE_RULE.test(line)) continue;
    const cells = /^\s*\|.*\|\s*$/.test(line) ? line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()) : null;
    if (cells && !header) { header = cells; continue; }
    const item = cells || BULLET.test(line);
    if (item && rows >= limits.rows) { more += 1; continue; }
    if (item) rows += 1;
    if (cells) line = cells.filter(Boolean).join(', ');
    line = line.replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, '').replace(/^\s*#{1,6}\s+/, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\bhttps?:\/\/\S+|\bwww\.\S+\.\w{2,}\S*/gi, (u) => { const tail = u.match(/[.,;:!?)]+$/)?.[0] || ''; return host(u.slice(0, u.length - tail.length)) + tail; })
      .replace(/`([^`]*)`/g, '$1').replace(/\*\*|__|~~|(?<!\w)[*_](?=\S)|(?<=\S)[*_](?!\w)/g, '').replace(/\s+/g, ' ').trim();
    if (line) out.push(item ? end(line) : line);
  }
  if (more) out.push(`And ${more} more.`);
  let said = '';
  for (const s of sentences(out.join(' '))) {
    if (said && said.length + 1 + s.length > limits.chars) break;
    said = said ? `${said} ${s}` : s;
  }
  said = said.replace(/[:;,]$/, '.'); // a lead-in to code nobody hears ("Here is the fix:") ends as a sentence
  return said.length > limits.chars ? `${said.slice(0, said.lastIndexOf(' ', limits.chars))}.` : said;
}

// B119 (12 Dec, test call: Claude spoke for 49 s in one go). A coding agent's spoken answer is about 20 s at most:
// the gist aloud, cut at the last sentence before the cap, the whole answer in the chat, never a word about the cut (B58).
export const SPOKEN = Object.freeze({
  chars_per_s: 17, // gpt-4o-mini-tts, measured on 12 Dec: 874 characters took 49.3 s, 338 took 19.7 s
  cap_s: 20, // meeting.spoken_cap_s; 0 turns it off
});
/** About how long a line takes to say, in ms (its audio tags are not said, B226). */
export const spokenMs = (text) => Math.round((stripTags(String(text || '')).replace(/\s+/g, ' ').trim().length / SPOKEN.chars_per_s) * 1000);
/** The part of a line said within `ms`, cut at a sentence boundary (always at least its first sentence, so a single long
 *  sentence is said whole, never cut in its middle), and whether anything was left out. -> { said, cut } */
export function capSpoken(text, ms) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!ms || spokenMs(flat) <= ms) return { said: flat, cut: false };
  let said = '';
  for (const s of sentences(flat)) {
    const next = said ? `${said} ${s}` : s;
    if (said && spokenMs(next) > ms) break;
    said = next;
  }
  return { said, cut: said.length < flat.length };
}

// B267 (17 Dec, Test 6, 15:51:53 to 15:52:16): the director walked the human through the shortlist and was cut at 20 s,
// mid-list. A director's line past the cap is not cut: it is split at sentence boundaries into clips of about the cap
// each, queued in order (each still a whole sentence or more). -> the parts, in order (one part when it fits)
export function splitSpoken(text, ms) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!ms || spokenMs(flat) <= ms) return flat ? [flat] : [];
  const parts = [];
  let rest = flat;
  while (rest) {
    const { said } = capSpoken(rest, ms);
    if (!said || !rest.startsWith(said)) break; // (never a word lost: what is left goes as it is)
    parts.push(said);
    rest = rest.slice(said.length).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

// ---------------------------------------------------------------- audio tags (B226)
// ONE format for agents, whatever voice model renders them: lowercase words in square brackets, inline, right before the
// words they colour ("[warmly] Got it. [laughs] Fair point."), with plain punctuation for rhythm (ellipses for a beat,
// CAPITALS for one stressed word). A tag is 2 to 50 characters of letters, spaces, commas, hyphens, apostrophes; never a
// markdown link ("[text](url)") and never the room's own uppercase markers ("[DIRECTOR]", "[TASK t3 ...]").
// Two kinds: a SOUND ([laughs], [sighs], [pause] ...) happens at that point; any other tag is a DELIVERY that holds
// until the next one. speechFor() turns the line into each model's own syntax:
//   ElevenLabs v4: tags as written (its native syntax); [pause] / [long pause] become ellipses (v4 has no break tags).
//   Gemini TTS: each DELIVERY starts a segment whose `style` is its words; SOUNDS become its inline events
//     (<chuckle>, <sigh>, <short pause> ...); the transcript is verbatim, so nothing else is added to it.
//   OpenAI: tags removed; the line's deliveries go to its instructions.
// Only the TTS input ever carries tags or events: the VOICE event, the say push, the "[X said aloud]" copy, the chat,
// the captions, the transcript and spokenMs all get stripTags().
const T = String.raw`[a-z][a-z ,'\u2019-]{0,48}[a-z]`;
// Gemini's inline events (aistudio.google.com/docs/speech-generation, read 17 Dec 2026): an agent may write one of
// these by hand too; it is stripped from every copy like a tag
const GEMINI_EVENTS = ['argh', 'breath', 'heavy breath', 'exhales', 'cackle', 'cheer', 'chuckle', 'chuckles', 'cough', 'cry', 'gasp', 'giggle', 'groan',
  'growl', 'grunt', 'grr', 'hiss', 'laugh', 'laughter', 'moan', 'pant', 'pff', 'phew', 'scream', 'shout', 'shriek', 'sigh', 'sighs', 'sneeze', 'snicker',
  'snort', 'sob', 'throat-clearing', 'tsk', 'whimper', 'whispers', 'whispering', 'yawn', 'short pause', 'long pause', 'medium pause'];
const EVENT = String.raw`<(?:${GEMINI_EVENTS.join('|')})>`;
// A tag stands on its own: never right after a word or a bracket (`prices[model]`, `a[i][j]`, the `[ref]` of
// `[text][ref]`), never before "(" or "[" (a link: `[text](url)`, `[text][ref]`) or ":" (a reference definition)
const OPEN = String.raw`(?<![\w\])}>])\[`; const SHUT = String.raw`\](?![(\[:])`;
const ANY = String.raw`(?:${OPEN}${T}${SHUT}|${EVENT})`;
const TAG_RE = new RegExp(String.raw`${OPEN}${T}${SHUT}`);
const TOKENS = new RegExp(String.raw`${OPEN}(${T})${SHUT}|<(${GEMINI_EVENTS.join('|')})>`, 'g');
const TAGS_SPACED = new RegExp(String.raw`([^\S\n]*)${ANY}[^\S\n]*`, 'g');
// code is never touched: fenced blocks, inline code spans
const CODE_SPANS = /(```|~~~)[\s\S]*?(?:\1|$)|`[^`\n]*`/g;
const LEADING = new RegExp(String.raw`^\s*\[(${T})${SHUT}`);
/** True when the line carries an audio tag (or a Gemini event). */
export const hasTag = (text) => TAG_RE.test(String(text ?? '')) || new RegExp(EVENT).test(String(text ?? ''));
/** The words of a tag at the very start of a line ("warmly"), or ''. */
export const leadingTag = (text) => String(text ?? '').match(LEADING)?.[1] || '';
/** A config tag ("warm narration" or "[warm narration]") as a tag, or '' when it is not one. */
export const asTag = (tag) => { const t = String(tag ?? '').trim().replace(/^\[|\]$/g, '').trim().toLowerCase(); return t && TAG_RE.test(`[${t}]`) ? `[${t}]` : ''; };
/** A line without its audio tags and events: a tag between words leaves one space, one at the start or end of a line or
 *  before punctuation leaves none; line breaks and indentation are kept (a written chat copy stays markdown). */
export function stripTags(text) {
  const s = String(text ?? '');
  if (!s.includes('[') && !s.includes('<')) return s;
  // a label defined as a reference link ("[the docs]: https://...") is a link wherever it appears, never a tag
  const defined = new Set([...s.matchAll(/^[ \t]{0,3}\[([^\]\n]+)\]:/gm)].map((m) => m[1].trim().toLowerCase()));
  const strip = (part) => part.replace(TAGS_SPACED, (m, pre, off, all) => {
    const label = m.trim().match(/^\[(.*)\]$/)?.[1];
    if (label && defined.has(label.toLowerCase())) return m;
    const before = all[off - 1]; const after = all[off + m.length];
    if (before === undefined || before === '\n') return pre; // the start of a line keeps its indentation
    if (!pre && /["\u201c(]/.test(before)) return ''; // glued to an opening quote: '"[warmly] Hi' -> '"Hi'
    if (!/\s$/.test(m) && /["\u201d]/.test(after)) return ''; // glued to a closing quote
    if (after === undefined || after === '\n' || /[.,;:!?)\]”]/.test(after)) return '';
    return ' ';
  });
  let out = ''; let at = 0;
  for (const m of s.matchAll(CODE_SPANS)) { out += strip(s.slice(at, m.index)) + m[0]; at = m.index + m[0].length; }
  return out + strip(s.slice(at));
}

// The sounds: the agent's word -> Gemini's event and ElevenLabs' tag ('...' = a beat said as an ellipsis)
const SOUNDS = {
  laughs: ['<laugh>', '[laughs]'], laugh: ['<laugh>', '[laughs]'], laughing: ['<laugh>', '[laughs]'],
  chuckles: ['<chuckle>', '[chuckles]'], chuckle: ['<chuckle>', '[chuckles]'], 'soft chuckle': ['<chuckle>', '[soft chuckle]'],
  sighs: ['<sigh>', '[sighs]'], sigh: ['<sigh>', '[sighs]'], gasps: ['<gasp>', '[gasps]'], gasp: ['<gasp>', '[gasps]'],
  exhales: ['<exhales>', '[exhales]'], breath: ['<breath>', '[exhales]'], 'clears throat': ['<throat-clearing>', '[clears throat]'],
  pause: ['<short pause>', '...'], 'short pause': ['<short pause>', '...'], beat: ['<short pause>', '...'], 'long pause': ['<long pause>', '...'],
};
const EVENT_OF = Object.fromEntries(GEMINI_EVENTS.map((e) => [e, `<${e}>`]));
/** Respell names the voices get wrong ("Siobhan=Shivawn"; config `tts_pronounce`): the TTS input only, never what is shown. */
export function respell(text, pronounce = []) {
  let out = String(text ?? '');
  for (const rule of Array.isArray(pronounce) ? pronounce : []) {
    const [from, to] = String(rule).split('=').map((x) => x.trim());
    if (from && to) out = out.replace(new RegExp(String.raw`(?<![\w-])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\w-])`, 'g'), to);
  }
  return out;
}
const tidy = (x) => x.replace(/[^\S\n]+/g, ' ').replace(/ ([.,;:!?])/g, '$1').replace(/([.!?])(?:\s*\.\.\.)+/g, (m, p) => (p === '.' ? '...' : p)).replace(/(?:\.\.\.\s*){2,}/g, '... ').trim();
/** A line (in the agents' one format) as a voice model takes it. provider: 'elevenlabs' | 'google' | 'openai'.
 *  `tag`: the agent's default delivery (tts_tag), used when the line starts without one; `instructions`: its
 *  tts_instructions. -> ElevenLabs { text }; Gemini { text, segments: [{ text, style? }] }; OpenAI { text, instructions? } */
export function speechFor(provider, line, { tag = '', instructions = '', pronounce = [] } = {}) {
  const src = respell(String(line ?? '').trim(), pronounce);
  const def = asTag(tag).slice(1, -1);
  // split into text runs, deliveries and sounds, in order
  const parts = []; let at = 0;
  for (const m of src.matchAll(TOKENS)) {
    if (m.index > at) parts.push({ text: src.slice(at, m.index) });
    const w = (m[1] || m[2]).toLowerCase();
    if (m[2]) parts.push({ sound: w, event: EVENT_OF[w] });
    else if (SOUNDS[w]) parts.push({ sound: w, event: SOUNDS[w][0], eleven: SOUNDS[w][1] });
    else parts.push({ delivery: w });
    at = m.index + m[0].length;
  }
  if (at < src.length) parts.push({ text: src.slice(at) });
  const leads = parts.find((p) => p.text?.trim() || p.delivery || p.sound)?.delivery;
  if (provider === 'elevenlabs') {
    const body = tidy(parts.map((p) => p.text ?? (p.delivery ? `[${p.delivery}]` : p.eleven ? ` ${p.eleven} ` : p.event === '<short pause>' || p.event === '<long pause>' ? '...' : p.event ? `[${p.sound}]` : '')).join(''));
    return { text: def && !leads ? `[${def}] ${body}` : body }; // the default delivery holds until the line's first tag
  }
  if (provider === 'google') {
    // Gemini: a long persona in `style` drifts the voice (its prompting guide); tts_instructions serves only when short
    const base = def || (String(instructions).length <= 100 ? String(instructions).trim() : '');
    const segs = []; let cur = { text: '', style: leads ? '' : base };
    for (const p of parts) {
      if (p.delivery) { if (tidy(cur.text)) segs.push(cur); cur = { text: '', style: p.delivery }; continue; }
      cur.text += p.text ?? ` ${p.event} `;
    }
    if (tidy(cur.text)) segs.push(cur);
    const segments = segs.map((g) => ({ text: tidy(g.text), ...(g.style ? { style: g.style } : {}) }));
    return { text: segments.map((g) => g.text).join(' '), segments };
  }
  const deliveries = [...(def && !leads ? [def] : []), ...parts.filter((p) => p.delivery).map((p) => p.delivery)];
  const text = tidy(parts.map((p) => p.text ?? (p.event === '<short pause>' || p.event === '<long pause>' ? '...' : ' ')).join(''));
  const say = deliveries.length ? `This line: ${deliveries.join(', then ')}.` : '';
  return { text, ...(instructions || say ? { instructions: [instructions, say].filter(Boolean).join(' ') } : {}) };
}
