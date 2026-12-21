// B59 (10 Dec, round 4): what a delivered task may put in the chat. Test screenshots: each delivery posted a card
// that quoted the human's own words and the task's instructions ("Sam said, during your walkthrough (step 2 of 4, ...): ...
// Answer in one to three spoke"), then the agent's own bookkeeping ("For Neon (read aloud its work); Alpha holding"),
// and Neon's answer opened "Answering Sam: ...". A card now carries only an answer meant for the human:
// - chatAnswer() strips the echo (a quote of the human, the task's own sentences, an "Answering Sam:" preamble) and
//   returns '' for an internal note (holding, handed over, said aloud, for <agent>), which goes to the feed only;
// - sameWords() tells whether a written answer is just what the agent already said aloud (the card is then a quiet copy).
import { oneLine } from './bus.mjs';

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const QUOTE = String.raw`(?:"[^"\n]*"|“[^”\n]*”|'[^'\n]{0,300}')`;

/** Leading echo, one piece at a time: a task id, "Answering Sam: "..."", "Sam said ...: "..."", "You asked: "..."", a
 *  quoted line, "Re: ...". `human`: the human's name (and "the human", "you" always count). */
function preambles(human) {
  const who = `(?:${[human, 'the human', 'you', 'user'].filter(Boolean).map(esc).join('|')})`;
  return [
    /^\*\*t\d+\*\*\s*/,
    /^t\d+\s*[:.-]\s+/i,
    new RegExp(String.raw`^(?:answering|replying to|in reply to|in answer to|reply to|re)\s*:?\s*(?:${who}\b)?\s*[:,-]?\s*(?:${QUOTE})?\s*[:.,-]*\s*(?:\n|$|\s)`, 'i'),
    new RegExp(String.raw`^${who}\s+(?:said|asked|wrote|says|asks|wants(?: to know)?)\b[^\n"“]{0,240}?:?\s*${QUOTE}\s*[.:,]*\s*`, 'i'),
    new RegExp(String.raw`^(?:you said|you asked|your question)\s*:?\s*${QUOTE}\s*[.:,-]*\s*`, 'i'),
    new RegExp(String.raw`^(?:for|on|about)\s+${QUOTE}\s*[:,-]\s*`, 'i'),
  ];
}

/** Sentences of the task's own text (what the agent was told) found at the start of an answer: dropped. */
function dropAskEcho(text, ask) {
  const a = oneLine(ask, 8000).toLowerCase();
  if (!a) return text;
  let s = text;
  for (let i = 0; i < 6; i++) {
    const m = s.match(/^\s*([^\n]*?[.?!:]["”')\]]*)(?=\s|$)/);
    if (!m) break;
    const sentence = oneLine(m[1]).toLowerCase().replace(/[.?!:"”')\]]+$/, '');
    if (sentence.length < 16 || !a.includes(sentence)) break;
    s = s.slice(m[0].length);
  }
  return s;
}

/** A quoted block on top goes only when it quotes the ask (the human's words ride in it); any other quote is the answer. */
function dropQuotedAsk(text, ask) {
  const m = text.match(/^(?:>[^\n]*(?:\n|$))+/);
  const quote = m && norm(m[0].replace(/^>\s?/gm, ''));
  return quote && norm(ask).includes(quote) ? text.slice(m[0].length) : text;
}

/** Strip the echo from the front of an answer; the rest is untouched. */
export function stripPreamble(text, { human = 'You', ask = '' } = {}) {
  let s = String(text ?? '').trim();
  const res = preambles(human);
  for (let guard = 0; guard < 8; guard++) {
    const before = s;
    for (const re of res) s = s.replace(re, '').trim();
    s = dropAskEcho(dropQuotedAsk(s, ask), ask).trim();
    if (s === before) break;
  }
  return s;
}

/** True when the text is only the agent's bookkeeping (who holds, who it was handed to, that it was said aloud), never
 *  an answer: every clause has a note's shape, and it is short. `names`: the room's agent names. */
export function isInternalNote(text, { names = [] } = {}) {
  const s = oneLine(text, 2000);
  if (!s) return true;
  if (s.length > 220) return false;
  const name = names.length ? `(?:${names.filter(Boolean).map(esc).join('|')})` : '(?:[A-Z][\\w-]+)';
  // Bare bookkeeping only, each shape anchored at both ends: "Done: the deck has 8 slides", "Holding the price at $29
  // ..." and "Alpha has 8 slides" are answers. When unsure the text is kept: a stray note is cheaper than a lost answer.
  const ASIDE = String.raw`(?:\s*\([^)]{0,80}\))?$`;
  const ALOUD = '(?:aloud|out loud|by voice|on the call|in (?:my|its|his|her|their) (?:own )?voice)';
  const NOTE = [
    new RegExp(String.raw`^(?:for|to|over to|addressed to|(?:handed|handing|passed|passing|left|leaving|deferred|deferring|routed|forwarded)(?: it)?(?: over| off)? (?:to|for))\s+${name}${ASIDE}`, 'i'),
    new RegExp(String.raw`^(?:(?:${name}|I|me)\s+)?(?:(?:is|am|I'm)\s+)?(?:holding|on hold|standing by|stood down|standing down|staying quiet|stays quiet|quiet|silent|waiting|yielding|yielded|stepping back|stepped back|holds|hold)(?:\s+(?:now|here|for now|(?:for|to)\s+${name}))?${ASIDE}`, 'i'),
    new RegExp(String.raw`^(?:(?:${name}|I|I've)\s+)?(?:(?:has|have|is|am|already)\s+)*(?:said|spoke|spoken|read|answered|replied|voiced|saying|reading|answering)\s+(?:(?:it|this|that|(?:the|my|its|${name}(?:'s)?)\s+(?:answer|summary|line|work|review|reply))\s+)?${ALOUD}(?:\s+(?:via|with|through)\s+(?:room\.say|the voice|voice))?${ASIDE}`, 'i'),
    new RegExp(String.raw`^(?:answered|replied|responded|said it|spoke)\s+(?:via|with|through)\s+(?:room\.say|the voice|voice)${ASIDE}`, 'i'),
    /^(?:acknowledged|ack(?:ed)?|noted|ok|okay|done|handled|delivered|no-?op|skipped|nothing (?:to add|to say|further)|no (?:answer|reply|response) (?:needed|required|necessary|given))$/i,
    new RegExp(String.raw`^${name}\s+(?:has|took|takes|is on|will take|will answer|answers|answered|is answering)(?:\s+(?:it|this|that|the floor))?(?:\s+now)?$`, 'i'),
  ];
  const clauses = s.split(/\s*(?:;|\.(?=\s|$)|\n|,\s+(?=(?:and\s+)?(?:I|I'm|${name})\b))\s*/i).map((c) => c.replace(/^(?:and|then|so)\s+/i, '').replace(/[.!]+$/, '').trim()).filter(Boolean);
  return clauses.length > 0 && clauses.every((c) => NOTE.some((re) => re.test(c)));
}

/** The text a delivered task may post to the chat: the answer alone, or '' when there is none for the human. */
export function chatAnswer(text, { human = 'You', ask = '', names = [] } = {}) {
  const s = stripPreamble(text, { human, ask });
  if (!s || isInternalNote(s, { names })) return '';
  return s;
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** A written answer that is just what was said aloud (the same words, give or take punctuation and a few words). */
export function sameWords(written, spoken) {
  const a = norm(written); const b = norm(spoken);
  if (!a || !b) return false;
  if (a === b || b.includes(a)) return true;
  return a.includes(b) && b.length >= a.length * 0.8;
}

/** B200 (S15: a Codex chat line carried its job's shell card, "shell: /bin/zsh -lc cat ..."): an ask the human made,
 *  in the chat or aloud through a voice. Its card in the human's chat is an answer, not a trace: it carries
 *  `asked: 'human'` and the app shows no tool rows under it (they stay in the feed and Telemetry). */
export function humanAsk(ctx, from) {
  return !!from && (from === ctx.humanId || ctx.config.participants.find((p) => p.id === from)?.kind === 'voice');
}

/** B201 (S15: a Codex line posted 08:55:43 sat above a director line from 08:55:33). A card is placed where its work
 *  started and updated in place while it runs; the update that turns it into its answer places it again, at its post
 *  time: the chat reads in the order things were said. The answer comes from a card that is still working (queued,
 *  running), or from a task's "Done: ..." placeholder (a named agent's job is done, its task's delivery follows once its
 *  result has landed: `placeholder`; a card from before the flag: a job card without a task, answered by the task's
 *  post). The app does the same (app/src/lib/chat-list.ts), and the replay of the events here too (session.mjs). */
const working = (m) => m?.status === 'queued' || m?.status === 'running';
const waiting = (m) => working(m) || !!m?.placeholder;
export const answerSettles = (prev, m) => !!prev && !waiting(m) && (waiting(prev) || (!!prev.job && !prev.task && !!m.task));
