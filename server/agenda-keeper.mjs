// The agenda keeper (contract v1.15 and "B92 the agenda keeps itself"; B37 in the design notes): the agenda
// follows what the room says AND does, on its own. On each completed human turn that could touch the agenda (a cheap
// word filter first), and a few seconds after work the human asked for lands, one small text model call reads the
// agenda, the room's log since a few minutes back (what was said, and what was done: work asked for and delivered, a
// highlight, an interruption) and answers with at most KEEPER_MAX_CHANGES changes: start, close (with a one-line
// outcome), reopen, reword, add, park. Most answers are no change.
// Code then holds the rules the model may not break: never a duplicate, at most meeting.agenda_max open items, the
// human's own wording wins, an outcome may only use words and numbers the room really said (ungrounded()), an item just
// left is not started again at once, unasked changes at least KEEPER_GAP_MS apart, and the host acts first (the keeper
// commits KEEPER_SETTLE_MS after the turn, against the agenda rev it decided on: anyone's change in between wins and
// the keeper's is dropped; it sees the same stretch again at the next turn, so nothing is lost).
//
// A change is one AGENDA event (src "system", data.via "keeper", data.reason, data.asked, data.turn); one decision is
// one quiet chat line, and a context-only line to the voices ("do not announce it"). Every model call is one KEEP line
// on the feed (decision, reason, ms, cost, what code did with it), which the usage ledger prices (component "keeper").
//
//   brain.decide({ text }, input) -> { changes: [{ op, item, text, title, status, outcome, asked, reason }], usage?, cost_usd? }
//   (one bare { op, ... } is read as a single change)
//   input = { human, agenda: [{ id, status, text, outcome, human }], max, lines: ['Sam: ...', '[done] ...'] }
//   turn.text '' : nothing new was said, work just landed
//
// Brains: openai:<model> (the Responses API, one forced agenda_decision function; default openai:gpt-6.1-terra on
// the default tier: gpt-6-luna put the outcome of one item on another, B37), fake (offline, for tests: a few phrasing rules), or one passed in (tests).
import './legacy-env.mjs';
import { reasoningFor } from './reasoning.mjs';
import { openaiKey } from './config.mjs';
import { OPENAI_PRICES } from './prices.mjs';
import { sameQuestion } from './attachments.mjs';

/** B179: who the keeper's chat rows name as the actor (the app shows it as "Agenda keeper") */
export const KEEPER_BY = 'keeper';
export const KEEPER_OPS = ['none', 'start', 'close', 'reopen', 'reword', 'add', 'park'];
// what an add is, in the model's own word; the last two are never items (an ask to an agent is a task, an idea belongs to
// the item it is about), whatever the model wanted to do with them
export const KEEPER_WHY_NEW = ['asked', 'goal', 'agreed', 'topic', 'request', 'idea'];
export const KEEPER_MAX_CHANGES = 3; // in one decision: catching up may close an item and start the next
export const KEEPER_SETTLE_MS = 3000; // after the turn: the host's own tool call (B36) lands first
export const KEEPER_GAP_MS = 30_000; // unasked moves (start) at least this far apart, and unasked wordings (reword, add, park) too
export const KEEPER_RETURN_MS = 60_000; // an item the keeper just left is not started again this soon (no flip-flop)
export const KEEPER_LANDED_MS = 6000; // after work the human asked for lands, when no turn came to judge it by
export const KEEPER_LOG = 24; // room log lines the model reads
export const KEEPER_OUTCOME_MAX = 240;
export const KEEPER_HUMAN_HOLD_MS = 60_000; // after the human edits the agenda by hand, no unasked change for this long
export const KEEPER_TIMEOUT_MS = 12_000;
export const KEEPER_MAX_OPEN = 5; // now + next items (meeting.agenda_max)
export const KEEPER_TEXT_MAX = 140; // characters in an item the keeper writes
export const DEFAULT_KEEPER_MODEL = 'gpt-6.1-terra';
export const KEEPER_PRAISE_MS = 20_000; // B202: praise this soon after the asked change landed is a reaction to it

const short = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };
const round = (x, d = 1e6) => Math.round(x * d) / d;
const wordCount = (s) => String(s || '').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
const fake = () => process.env.CONN_LIVE_FAKE_PROVIDERS === '1';

// ---------- which turns are worth a model call ----------
export const AGENDA_CUE = /\b(agenda|goals?|topics?|focus|first|then|next|priorit\w*|park|drop|skip|later|move on|instead|start with|add|come back|let'?s|we (need|should|have|want) to|the (point|question|aim|objective)|outcomes?|today)\b/i;
// S25 B329 (21 Dec, 15:40:29): "Sounds about right." to the opening plan was no yes here, so the opening guard never saw
// one and Conn's set_agenda_item marked item 1 done and started item 2. A plan's yes in its common spoken forms.
export const AGREE = /^\W*(yes|yeah|yep|yup|ok(ay)?|sure|agreed|exactly|right|correct|perfect|good|great|fine|sounds (?:about |pretty |very |really )?(?:good|great|right|fine|ok(?:ay)?|perfect)|looks (?:about |pretty )?(?:good|great|right|fine)|makes sense|all good|that'?s (?:right|fine|good|great|it)|let'?s do (it|that)|let'?s go|do it|go ahead|that works)\b/i;
// S25 review P2 (agenda-keeper.mjs:59, actions.mjs:413): with AGREE widened, "Let's go back and change that decision"
// (let's go) confirmed a read-back. Confirming a recorded decision takes a plain yes to it: an affirmative first word, and
// nothing in the turn that takes it back, changes or doubts it.
export const CONFIRM_YES = /^\W*(?:yes|yeah|yep|yup|ok(?:ay)?|sure|agreed|exactly|right|correct|perfect|good|great|confirmed|that'?s (?:right|correct|it|good|fine|perfect)|sounds (?:good|right|great|perfect)|looks (?:good|right))\b/i;
const CONFIRM_NOT = /\b(?:no|not|nope|don'?t|never|wait|hold on|but|however|change|changed|fix|wrong|instead|actually|go back|undo|rather|except|edit|redo|reopen|scratch|hmm|unless|though|almost|mostly)\b|\?/i;
/** his turn confirms the read-back of a decision: a plain yes, nothing taken back or changed in it */
export const confirmsReadBack = (text) => { const t = String(text || '').replace(/[‘’]/g, "'"); return CONFIRM_YES.test(t) && !CONFIRM_NOT.test(t); };
// B202 (17 Dec, Test 3, 08:50:40): "Sweet." right after Conn opened the agenda, turned light mode on and opened the chat
// (the three asked actions of item 1) was never judged: one word, no agenda cue. Praise right after work the human asked
// for landed (on screen or delivered) is his reaction to it, and may close the item whose work that was.
export const PRAISE = /^\W*(?:sweet|nice|cool|great|perfect|awesome|amazing|excellent|lovely|beautiful|brilliant|fantastic|wonderful|neat|nailed it|love (?:it|that)|well done|good job|nice (?:one|work|job)|great (?:job|work)|that'?s (?:it|great|good|perfect|nice|cool|awesome|right)|that works|works|good|wow|yes+|yay)\b/i;
/** B202: a turn of praise, while the room's last [done] line (work he asked for, or a screen change made for him) is
 *  under KEEPER_PRAISE_MS old. doneAt: when that line landed (ms) */
export const praiseAfterWork = (text, doneAt, now = Date.now()) => PRAISE.test(String(text || '')) && Number.isFinite(doneAt) && now - doneAt >= 0 && now - doneAt <= KEEPER_PRAISE_MS;
/** A cheap filter ahead of the model: a turn of six words or more, an agenda word, or a yes to someone else's line. */
export function worthAsking(text, lines = [], human = '') {
  const t = String(text || '').trim();
  if (!t) return false;
  if (wordCount(t) >= 6 || AGENDA_CUE.test(t) || REOPEN_ASK.test(t)) return true; // (B202 review: "Reopen item three.")
  const prev = lines.at(-1) || '';
  return AGREE.test(t) && !!prev && !(human && prev.startsWith(`${human}:`));
}

// ---------- the room's log: what was said and what was done, folded from the events (live: the bus; replay: events.jsonl) ----------
const FILLER_WORDS = 4; // "On it.", "Give me a second.": nothing for the agenda
// B202: what an agent changed on the human's screen for him (the host's tools, an agent's view action); the human's own
// clicks are his, not work landing
const SCREEN = /^(?:view\.(?:set|focus|preset|telemetry|undo|accept)|ui\.set|agenda\.show|canvas\.drive|artifact\.(?:open|open_url|set_url|highlight))$/;
/** B202 review: the change really happened: not a suggestion, a refusal, a failed drive or a control already so */
const applied = (r) => !r || typeof r !== 'object' || !(r.applied === false || r.ok === false || r.suggested === true || r.refused === true || (Array.isArray(r.changed) && !r.changed.length && !r.archived?.length));
const SCREEN_MERGE_MS = 3000; // one reply's several tool calls are one line
export function roomLog({ nameOf = (id) => id, kindOf = () => null, max = KEEPER_LOG } = {}) {
  const lines = []; // { at, text, done?, screen? }
  let doneAt = -Infinity;
  const add = (e, text) => {
    const at = Date.parse(e.ts) || Date.now();
    lines.push({ at, text }); if (lines.length > max * 2) lines.splice(0, lines.length - max * 2);
    if (/^\[done\]/.test(text)) doneAt = at;
  };
  function screen(e, who, what) {
    const at = Date.parse(e.ts) || Date.now(); const last = lines.at(-1);
    if (last?.screen === who && at - last.at <= SCREEN_MERGE_MS) { last.text = `${last.text}; ${what}`; last.at = at; doneAt = at; return; }
    add(e, `[done] ${who} changed the screen: ${what}`); lines.at(-1).screen = who;
  }
  function apply(e) {
    const d = e.data || {};
    const who = nameOf(e.src);
    switch (e.tag) {
      case 'STT': if (kindOf(e.src) === 'human' && !d.unsure) add(e, `${who}: ${short(d.text || e.text, 420)}`); break;
      case 'SAY': if (wordCount(e.text) >= FILLER_WORDS) add(e, `${who}: ${short(e.text, 160)}`); break;
      case 'CLIP':
        if (d.status === 'started' && wordCount(d.text) >= FILLER_WORDS) add(e, `${who}: ${short(d.text, 220)}`);
        if (d.status === 'cut') add(e, `[done] ${who} was interrupted while speaking and stopped`);
        break;
      case 'TASK': { // work the human (or the host for him) asked for: asked, then landed. Never bench or private work
        const t = d.task;
        if (!t || t.private || t.bench || t.context?.bench || d.merged) break;
        if (t.status === 'queued' && !t.owner && /->/.test(e.text || '') && kindOf(t.from) !== 'human') add(e, `[asked] ${nameOf(t.from)} -> ${nameOf(t.to)}: ${short(t.ask, 140)}`);
        if (t.status === 'delivered') add(e, `[done] ${nameOf(t.to)} answered "${short(t.ask, 90)}"${t.artifact ? ` with ${t.artifact.id}` : ''}: ${short(t.result, 200)}`);
        if (t.status === 'failed') add(e, `[failed] ${nameOf(t.to)}, "${short(t.ask, 90)}": ${short(t.note, 100)}`);
        break;
      }
      case 'COMMENT': add(e, `[done] ${short(e.text, 140)}`); break;
      case 'WALK': if (d.status === 'done' || d.op === 'start') add(e, `[done] ${short(e.text, 140)}`); break;
      case 'AGENDA': add(e, `[agenda] ${short(e.text, 120)}`); break;
      case 'CHAT': if (kindOf(e.src) === 'human' && d.msg?.text && !d.msg.private) add(e, `${who} (typed): ${short(d.msg.text, 300)}`); break;
      case 'TOOL': case 'ACTION': // B202: the screen changed for him (never his own clicks, never a refused call)
        if (d.ok !== false && SCREEN.test(d.action || '') && applied(d.result) && kindOf(e.src) !== 'human' && (e.tag === 'TOOL' || kindOf(e.src) === 'agent')) screen(e, who, short(e.text, 120));
        break;
      default: break;
    }
  }
  /** the last lines, oldest first, with a "(3 min ago)" mark where the time moves */
  function tail(now = Date.now(), n = max) {
    const out = []; let mark = null;
    for (const l of lines.slice(-n)) {
      const m = Math.max(0, Math.round((now - l.at) / 60_000));
      if (m !== mark) { out.push(m ? `(${m} min ago)` : '(just now)'); mark = m; }
      out.push(l.text);
    }
    return out;
  }
  return { apply, tail, get size() { return lines.length; }, get doneAt() { return doneAt; } };
}

// ---------- the prompt ----------
export function keeperPrompt({ human = 'the human', max = KEEPER_MAX_OPEN } = {}) {
  return `You keep the agenda of a live meeting: ${human} talks with AI agents, who also do work while they talk. Nobody else touches the agenda, so it must be right at every moment: a few items, each a goal or topic in a few words, with a status: now (what the room is on), next, parked (set aside), done (closed with a one-line outcome).

Each message gives you the agenda, the room's log (who said what; [asked], [done] and [failed] lines are work; the oldest first) and what is new: one turn from ${human} (a live transcript, sometimes misheard), or work that just landed. Read the whole log, then make the agenda match what has really been said and done. Most of the time it already does: then no changes.

What the room is on
- start: the room is on an item that is not now: ${human} talks about it, tries it, or asks for the very thing it names (not for something near it). If no item is now, start the item the room is on as soon as that is clear. If another item is now, move only when the room has really moved on: ${human} says so, asks for the other item's work, or spends more than a passing remark on it. A mention, a side question, a joke or a technical hiccup is not a move. A topic named as what comes later ("and then", "after that") is not a move.
- close: an item's question has its answer, or its work is done and ${human} has seen or heard it and reacted, or ${human} says it is done or moves on from it after real progress. An item that was never now is closed only when ${human} says so in so many words (asked: true). Close every item this is true of, not only the one on now: if ${human} lists things that are done, close them all. Work an agent says is finished but ${human} has not seen yet is not closed. A first remark on an item does not close it while the talk on it goes on.
- A closing item (a wrap, feedback, next steps, a recap; usually the last) starts only once the other items have been on, or when ${human} asks for it: a remark or feedback during an earlier item belongs to that item, not to the wrap.
- A confirmation that an item's goal is met closes it, whoever ${human} said it to: an agent (the director included) asked him to check something and he says it matches, works or is good ("the two numbers are the same, which is good"). That is his reaction to the item's work, even when the host was told to stay silent; close it even if it is not marked now, when the room was on it.
- Praise right after work ${human} asked for landed ("Sweet", "Nice", "Perfect" just after the asked change shows on screen, a "[done] ... changed the screen" line, or the asked answer arrives) is his reaction to it: close the item whose work that was, when that work was all the item asked for.
- reopen: only when ${human} asks for it in so many words: he says the item is not done, or asks to go back to it. An item someone else closed (the director, the host, ${human}) stays closed while the talk goes on about it: a follow-up remark, a question or a check on it is not a reopen. close on a done item corrects its outcome: only when ${human} says the outcome is wrong or incomplete.
- park: ${human} drops or postpones an item ("skip that", "later", "not today").

What the agenda says
- reword: ${human} states or restates what the meeting or the item is for ("the goal here is to X", "first we need to X, then Y", "the agenda for today is X"): reword the item it sharpens (usually the now item) in ${human}'s words; add only when no item covers it. What he puts first is now: reword the now item, or add it with status "now".
- add, rarely: a whole new topic for this meeting that no item covers. why_new says which it is: "asked" (${human} asks for it to be on the agenda), "goal" (${human} states what the meeting is for), "agreed" (${human} says yes to a topic someone proposed in the last lines), "topic" (${human} opens a new subject and the room spends several turns on it). These are never items: "request" (something ${human} asks an agent to do, look up, make or fix: it is a task, not a topic) and "idea" (a wish, a complaint, feedback, a thing to fix or build later: it belongs to the item it is about, or to the item that collects such things, which is then what the room is on).
- ${human} asks for an agenda change in any words ("update the agenda", "someone needs to put X on the agenda", "let's drop X"): do it, never ask back. asked: true. If ${human} says the agenda was not kept, bring it up to date now from the log.

Everything else changes nothing: thinking aloud, a half-sentence, an idea being explored, a question, an example, a detail inside the current topic, a remark or a request to an agent inside the current item, an agent's proposal ${human} has not agreed to.

Rules
- At most ${KEEPER_MAX_CHANGES} changes, in the order they happened (close the old item, then start the new one). Never two changes to one item. If the agenda already says it, no change.
- outcome (close): one plain line, at most 25 words, that says only what ${human} said or what was done, in the log's own words. It answers THIS item's own question: what ${human} found, said or got on it, not on something else. Never a decision, a number, a cause or an agreement nobody stated. Say what was left undone if something was. If you cannot write such a line, the item is not ready to close.
- Prefer reword to add. Never add an item already on the agenda in other words. At most ${max} open items (now and next): when full, reword or nothing.
- title: for reword and add, the item's name in two to five words ("Build split", "Pilot pricing"); the dropdown shows it on one line. text is the full wording.
- text: short (at most 16 words), ${human}'s own words without fillers; fix an obvious mishearing from context ("clarified the understanding" -> "clarify the understanding"). When rewording, keep what the item says that ${human} did not drop: if his goal comes before the item's topic ("first X, then <the item>"), add X with status "now" instead, so the item stays.
- Never reword an item marked (${human}'s wording) unless ${human} asks for it now.
- add: status "now" when ${human} wants to start on it at once, else "next".
- reason: a few words on why, quoting ${human} or naming the work ("${human}: I like the orbs", "Claude delivered the deck").`;
}

export function keeperMessage(turn, input) {
  const { human = 'the human', agenda = [], max = KEEPER_MAX_OPEN, lines = [] } = input;
  const open = agenda.filter((x) => x.status === 'now' || x.status === 'next').length;
  return [
    `Agenda (${open} of ${max} open items${agenda.length && !agenda.some((x) => x.status === 'now') ? '; none is now' : ''}):`,
    ...(agenda.length ? agenda.map((x) => `${x.id}. [${x.status}] ${x.text}${x.outcome ? ` -> ${x.outcome}` : ''}${x.human ? ` (${human}'s wording)` : ''}`) : ['(empty)']),
    '',
    'The room\'s log:',
    ...(lines.length ? lines.map((l) => `  ${l}`) : ['  (nothing yet)']),
    '',
    turn.text ? `New turn from ${human}: "${turn.text}"` : `${human} said nothing new. The last [done] line in the log just landed.`,
  ].join('\n');
}

// one forced function: the whole decision
export const KEEPER_TOOL = { type: 'function', name: 'agenda_decision', strict: true,
  description: 'What the agenda does now. changes [] (the usual answer) changes nothing.',
  parameters: { type: 'object', additionalProperties: false, required: ['room_is_on', 'changes', 'reason'], properties: {
    room_is_on: { type: ['integer', 'null'], description: 'First decide: the id of the item the room is on right now (talking about it or working on it), or null when it is none of them' },
    changes: { type: 'array', maxItems: KEEPER_MAX_CHANGES, items: { type: 'object', additionalProperties: false, required: ['op', 'item', 'why_new', 'text', 'title', 'status', 'outcome', 'asked', 'reason'], properties: {
      op: { type: 'string', enum: KEEPER_OPS.filter((o) => o !== 'none') },
      item: { type: ['integer', 'null'], description: 'The item id (null for add)' },
      why_new: { type: ['string', 'null'], enum: [...KEEPER_WHY_NEW, null], description: 'For add: what this is' },
      text: { type: ['string', 'null'], description: 'The new wording, for reword and add' },
      title: { type: ['string', 'null'], description: 'For reword and add: the item in two to five words' },
      status: { type: ['string', 'null'], enum: ['now', 'next', null], description: 'For add: now or next' },
      outcome: { type: ['string', 'null'], description: 'For close: one line, only what was said or done' },
      asked: { type: 'boolean', description: 'The human asked for this agenda change in so many words' },
      reason: { type: 'string', description: 'A few words on why, quoting the human or naming the work' } } } },
    reason: { type: 'string', description: 'A few words on why, also when nothing changes' } } } };

function openaiKeeper(model, { tier = 'default' } = {}) {
  let key = null;
  return {
    model,
    async decide(turn, input, { signal } = {}) {
      key ??= openaiKey();
      if (!key) throw new Error('no OpenAI key');
      const body = { model, instructions: keeperPrompt(input), input: keeperMessage(turn, input), tools: [KEEPER_TOOL],
        tool_choice: { type: 'function', name: KEEPER_TOOL.name }, parallel_tool_calls: false, max_output_tokens: 2500, store: false, ...reasoningFor(model, 'low') }; // B276: an effort the model accepts
      if (tier === 'priority') body.service_tier = 'priority';
      const r = await fetch('https://api.openai.com/v1/responses', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
      const j = await r.json();
      if (!r.ok) throw new Error(`openai ${r.status}: ${j.error?.message || ''}`.slice(0, 200));
      let d = {};
      for (const o of j.output || []) if (o.type === 'function_call' && o.name === KEEPER_TOOL.name) { try { d = JSON.parse(o.arguments || '{}'); } catch { /* none */ } }
      const u = j.usage || {}; const cached = u.input_tokens_details?.cached_tokens || 0;
      const [pi, pc, po] = OPENAI_PRICES[model] || [0, 0, 0];
      const x = j.service_tier && !['default', 'auto'].includes(j.service_tier) ? 2 : 1; // priority bills at a multiple (thin-host PRIORITY_PRICE_X)
      const cost = (((u.input_tokens - cached) * pi + cached * pc + u.output_tokens * po) / 1e6) * x;
      return { ...decisionOf(d), cost_usd: cost, usage: { input: u.input_tokens, cached, output: u.output_tokens, server_ms: Number(r.headers.get('openai-processing-ms')) || null } };
    },
  };
}

export const normalise = (d = {}) => ({
  op: KEEPER_OPS.includes(d.op) ? d.op : 'none',
  item: Number.isInteger(d.item) ? d.item : null,
  text: typeof d.text === 'string' && d.text.trim() ? d.text.replace(/\s+/g, ' ').trim() : null,
  why_new: KEEPER_WHY_NEW.includes(d.why_new) ? d.why_new : null,
  title: typeof d.title === 'string' && d.title.trim() ? short(d.title, 60) : null,
  status: d.status === 'now' ? 'now' : d.status === 'next' ? 'next' : null,
  outcome: typeof d.outcome === 'string' && d.outcome.trim() ? short(d.outcome, KEEPER_OUTCOME_MAX) : null,
  asked: d.asked === true,
  reason: short(d.reason, 160),
});

/** A brain's answer, either shape ({ changes: [...] } or one bare change) -> { changes (none dropped), reason } */
export function decisionOf(d = {}) {
  const seen = new Set();
  const changes = (Array.isArray(d.changes) ? d.changes : [d]).map(normalise).filter((c) => c.op !== 'none')
    .filter((c) => !c.item || (!seen.has(c.item) && seen.add(c.item))).slice(0, KEEPER_MAX_CHANGES);
  return { changes, reason: short(d.reason, 160) || changes[0]?.reason || '', ...(Number.isInteger(d.room_is_on) ? { on: d.room_is_on } : {}) };
}

// Offline (tests, CONN_LIVE_FAKE_PROVIDERS=1): a few phrasings, enough to drive the pipeline; never the real judgment
export const FAKE_KEEPER_COST = 0.00001;
const cap = (s) => { const t = String(s).replace(/^[\s,:;-]+|[\s.!?]+$/g, '').replace(/\bclarified\b/i, 'clarify'); return t.charAt(0).toUpperCase() + t.slice(1); };
function fakeKeeper() {
  const pick = (agenda, words) => {
    const open = agenda.filter((x) => x.status !== 'done');
    const same = open.find((x) => sameQuestion(x.text, words)); if (same) return same;
    const ws = String(words).toLowerCase().split(/\W+/).filter((w) => w.length > 3);
    const score = (x) => ws.filter((w) => x.text.toLowerCase().includes(w)).length;
    return open.map((x) => [score(x), x]).filter(([n]) => n > 0).sort((a, b) => b[0] - a[0])[0]?.[1] || null;
  };
  return {
    model: 'fake',
    async decide(turn, input) {
      if (/\bkeeper-fake-fail\b/i.test(turn.text)) throw new Error('fake keeper failure');
      const t = turn.text; const agenda = input.agenda || [];
      const now = agenda.find((x) => x.status === 'now') || agenda.find((x) => x.status === 'next');
      const out = (d) => ({ ...normalise(d), cost_usd: FAKE_KEEPER_COST, usage: { input: 900, cached: 0, output: 30 } });
      let m = t.match(/\b(?:update|change|fix|reword)\s+the\s+agenda\b(?:\s+for\s+today)?\s*(?:,?\s*(?:which is|to say|to|so it says|with)\s+|:\s*)(.+)$/i);
      if (m && now) return out({ op: 'reword', item: now.id, text: cap(m[1]), asked: true, reason: `${input.human}: ${short(t, 80)}` });
      m = t.match(/\b(?:add|put)\s+(.+?)\s+(?:to|on)\s+the\s+agenda\b/i);
      if (m) return out({ op: 'add', text: cap(m[1]), status: 'next', asked: true, reason: `${input.human}: ${short(t, 80)}` });
      m = t.match(/\b(?:park|drop|skip)\s+(?:the\s+)?(.+?)(?:\s+(?:item|topic|for now|for later|for today))?[.!]?$/i);
      if (m) { const it = pick(agenda, m[1]); if (it) return out({ op: 'park', item: it.id, asked: true, reason: `${input.human}: ${short(t, 80)}` }); }
      m = t.match(/\blet'?s\s+(?:move on to|go to|switch to|do)\s+(?:the\s+)?(.+?)(?:\s+now)?[.!]?$/i);
      if (m) { const it = pick(agenda, m[1]); if (it && it.status !== 'now') return out({ op: 'start', item: it.id, reason: `${input.human}: ${short(t, 80)}` }); }
      m = t.match(/\bwe(?:'re| are) done with\s+(?:the\s+)?([^:,.]+)(?:[:,.]\s*(.+?))?[.!]?$/i);
      if (m) { const it = pick(agenda, m[1]); if (it) return out({ op: 'close', item: it.id, outcome: cap(m[2] || t), reason: `${input.human}: ${short(t, 80)}` }); }
      m = t.match(/\b(?:the\s+)?(.+?)\s+(?:is|are)(?:n't| not) done\b/i);
      if (m) { const ws = m[1].toLowerCase(); const it = agenda.findLast((x) => x.status === 'done' && ws.split(/\W+/).some((w) => w.length > 3 && x.text.toLowerCase().includes(w))); if (it) return out({ op: 'reopen', item: it.id, asked: true, reason: `${input.human}: ${short(t, 80)}` }); }
      m = t.match(/\b(?:the|our)\s+goal\s+(?:here\s+|today\s+)?is\s+(?:to\s+)?([^.!?]+)/i);
      if (m && now) return out({ op: 'reword', item: now.id, text: cap(m[1]), reason: `${input.human}: ${short(t, 80)}` });
      return out({ op: 'none', reason: 'no agenda change' });
    },
  };
}

/** A keeper brain by name: fake, openai:<model>, or a bare OpenAI model name */
export function makeKeeper(name) {
  if (name === 'fake') return fakeKeeper();
  const model = String(name || DEFAULT_KEEPER_MODEL).replace(/^openai\d*:/, '');
  return openaiKeeper(model);
}
export const keeperNameOf = (config) => (fake() ? 'fake' : config.meeting?.agenda_model || DEFAULT_KEEPER_MODEL);
export const keeperOn = (config) => config.meeting?.agenda_follow !== false;

// ---------- the rules code holds, whatever the model said ----------
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const tokensOf = (t) => (String(t || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").match(/\d+(?:[.,]\d+)*|[\p{L}][\p{L}']*/gu) || [])
  .map((w) => (NUMBER_WORDS.includes(w) ? String(NUMBER_WORDS.indexOf(w)) : w.replace(/'(?:s|re|ve|ll|d|t|m)$/, '').replace(/(?<=\d),(?=\d{3})/g, '')));
// words an outcome may use without the room having said them: they report, they do not claim
const REPORTING = new Set('about after again also asked been before both could does done during each every from have here into its itself more much next only other room said says some still than that their them then there they this those today were what when where which while will with without would work working works yet'.split(' '));
// words that claim a decision: never in an outcome unless the room used one
const DECIDED = /\b(?:decid\w*|decision\w*|agreed|agreement|approv\w*|chose|chosen|confirm\w*|will (?:be|ship|launch)|commit(?:s|ted)?)\b/i;
/** What an outcome claims that nobody said and nothing shows: the numbers and most of the words must come from the
 *  sources (the log, the turn, the agenda). [] when it holds. The agenda is the room's record: never an invented one. */
export function ungrounded(outcome, sources) {
  const text = (sources || []).join('\n');
  const said = tokensOf(text); const all = new Set(said); const stems = new Set(said.filter((w) => w.length >= 4).map((w) => w.slice(0, 4)));
  const mine = [...new Set(tokensOf(outcome))];
  const numbers = mine.filter((w) => /^\d/.test(w) && Number(w) !== 1 && !all.has(w));
  if (numbers.length) return numbers;
  const claim = String(outcome || '').match(DECIDED);
  if (claim && !DECIDED.test(text)) return [claim[0]];
  const words = mine.filter((w) => /^\p{L}/u.test(w) && w.length >= 4 && !REPORTING.has(w));
  const missing = words.filter((w) => !stems.has(w.slice(0, 4)));
  return missing.length > Math.max(1, Math.floor(words.length / 3)) ? missing : [];
}

/** B179: an item that closes the meeting (a wrap, feedback, next steps, a recap, the outcomes). */
export const CLOSING_ITEM = /\b(wrap(?:[- ]?up)?|wrapping up|recap|debrief|retro(?:spective)?|next steps|feedback|outcomes?|close|closing|summary|sum up|what felt)\b/i;
export const closingItem = (it) => CLOSING_ITEM.test(`${it?.title || ''} ${it?.text || ''}`);

// B202 (17 Dec, Test 3, 08:58:47): the director closed "3. Bubbles"; seven seconds later the keeper reopened it on "Does it
// check out, Claude? Is that correct?" (talk about the topic weighed over an explicit close). A close someone else made
// is undone only by the human's own words: the model must say he asked, and his turn must ask to go back
// (review: typographic apostrophes, "open again" and "mark it as open" count; the turn filter lets these through too)
const REOPEN_RE = /\b(?:re-?open\w*|go(?:ing)? back to|come back to|back to|return to|revisit|(?:is|are|was|were|it'?s|that'?s)?\s*not (?:done|finished|closed|over|settled)(?: yet)?|isn'?t (?:done|finished|closed|over|settled)|aren'?t (?:done|finished|closed|over|settled)|wasn'?t (?:done|finished)|still (?:open|to (?:do|settle))|undo|un-?close|not yet|open (?:it |that |this )?(?:up )?again|(?:mark|set|put|make)\b[^.!?]{0,40}\b(?:open|not done|undone|back on)\b)/i;
const plainQuotes = (t) => String(t || '').replace(/[\u2018\u2019\u02bc]/g, "'");
export const REOPEN_ASK = { test: (t) => REOPEN_RE.test(plainQuotes(t)) };
/** null when the change may go ahead, else why not. left: item -> ms since it stopped being now; mine: the done items
 *  whose outcome is the keeper's own; sources: what an outcome may draw on; closedBy: item -> who closed it ('keeper' or
 *  an id; no record: the old rule); turn: the human's words being judged ('' when work landed) */
export function refusal(d, { agenda, max = KEEPER_MAX_OPEN, locked = new Set(), sinceChange = Infinity, sinceStart = sinceChange, sinceHuman = Infinity, left = new Map(), mine = new Set(), sources = null, been = null, closedBy = null, turn = null, started = null }) {
  if (d.op === 'none') return null;
  if (!d.asked && sinceHuman < KEEPER_HUMAN_HOLD_MS) return 'the human edited the agenda just now';
  // what was done is done: a close or a reopen follows it at once; moving on and wording wait their turn
  const since = d.op === 'start' ? sinceStart : ['close', 'reopen'].includes(d.op) ? Infinity : sinceChange;
  if (!d.asked && since < KEEPER_GAP_MS) return `an unasked change ${Math.round(since / 1000)} s ago`;
  const it = d.item ? agenda.find((x) => x.id === d.item) : null;
  if (d.op === 'add') {
    if (!d.text) return 'no text';
    if (!d.asked && ['request', 'idea'].includes(d.why_new)) return d.why_new === 'request' ? 'a task for an agent is not an agenda item' : 'an idea belongs to the item it is about';
    if (d.text.length > KEEPER_TEXT_MAX) return `text over ${KEEPER_TEXT_MAX} characters`;
    const dup = agenda.find((x) => x.status !== 'done' && sameQuestion(x.text, d.text));
    if (dup) return `already on the agenda as ${dup.id}`;
    const open = agenda.filter((x) => x.status === 'now' || x.status === 'next').length;
    if (open >= max) return `the agenda is full (${open} of ${max} open)`;
    return null;
  }
  if (!it) return `no item ${d.item ?? '(none given)'}`;
  if (d.op === 'close') {
    if (!d.outcome) return 'no outcome';
    if (it.status === 'done') { // a correction of the outcome
      if (d.outcome === it.outcome) return 'same outcome';
      if (!d.asked && !mine.has(it.id)) return `item ${it.id} was closed by someone else`;
    } else if (been && !d.asked && it.status !== 'now' && !been.has(it.id)) {
      // B179 (16 Dec 22:12): the keeper closed "3. Wrap" with the human's caption feedback before item 1 began. An item the room
      // never was on closes only when the human says so
      return `item ${it.id} was never on: only the human closes it`;
    }
    // B249 (17 Dec, Test 5, 13:48:49, 13:51:24, 13:55:35): the keeper started items 2 and 3 itself, then closed them, while
    // item 1 had never started. An item it put on itself, unasked, it closes in order: not while an item before it is
    // still next and never was on (an item the human or the host put on is the room's choice, closed as before)
    if (been && started?.has(it.id) && !d.asked && it.status !== 'done') {
      const before = agenda.slice(0, Math.max(0, agenda.findIndex((x) => x.id === it.id))).filter((x) => x.status === 'next' && !been.has(x.id));
      if (before.length) return `item ${it.id} would close out of order: ${before.map((x) => x.id).join(', ')} never started (only the human closes it now)`;
    }
    const made = sources ? ungrounded(d.outcome, [...sources, ...agenda.map((x) => `${x.text} ${x.outcome || ''}`)]) : [];
    return made.length ? `the outcome says what nobody said (${made.slice(0, 5).join(', ')})` : null;
  }
  if (d.op === 'reopen' || d.op === 'start') {
    if (it.status === 'now') return `item ${it.id} is already on`;
    if (d.op === 'reopen' && it.status !== 'done') return `item ${it.id} is not done`;
    if (d.op === 'reopen' && closedBy?.has(it.id) && closedBy.get(it.id) !== 'keeper' && !(d.asked && REOPEN_ASK.test(turn || ''))) {
      return `item ${it.id} was closed by ${closedBy.get(it.id)}: only the human reopens it, in so many words`;
    }
    if (d.op === 'start' && it.status === 'done') return `item ${it.id} is done`; // reopen is the word for that
    // (S24 B327, 21 Dec 13:20:19: with no item on, "start 5" for the item the room was plainly on was refused as "left 48 s
    // ago". The rule stops a flip-flop between two items; with none on there is nothing to flip back from)
    if (d.op === 'start' && !d.asked && agenda.some((x) => x.status === 'now') && (left.get(it.id) ?? Infinity) < KEEPER_RETURN_MS) return `item ${it.id} was left ${Math.round(left.get(it.id) / 1000)} s ago`;
    if (d.op === 'start' && !d.asked && been && closingItem(it)) { // B179: the wrap waits for the items before it
      // (review: only the items before it: "Review customer feedback" then "Wrap" are both closing words, and each must not
      // wait for the other)
      const waiting = agenda.slice(0, Math.max(0, agenda.findIndex((x) => x.id === it.id))).filter((x) => x.status === 'next' && !been.has(x.id));
      if (waiting.length) return `item ${it.id} closes the meeting: ${waiting.map((x) => x.id).join(', ')} not on yet`;
    }
    return null;
  }
  if (it.status === 'done') return `item ${it.id} is done`;
  if (d.op === 'reword') {
    if (!d.text) return 'no text';
    if (d.text.length > KEEPER_TEXT_MAX) return `text over ${KEEPER_TEXT_MAX} characters`;
    if (d.text === it.text) return 'same wording';
    if (locked.has(it.id) && !d.asked) return `item ${it.id} is in the human's own wording`;
    const dup = agenda.find((x) => x.id !== it.id && x.status !== 'done' && sameQuestion(x.text, d.text));
    if (dup) return `that is item ${dup.id}`;
    return null;
  }
  if (d.op === 'park') return it.status === 'parked' ? `item ${it.id} is already parked` : null;
  return `unknown op ${d.op}`;
}

// ---------- the keeper, live ----------
export function createAgendaKeeper(ctx, { brain: given = null, settleMs = null, landedMs = null, now = () => Date.now() } = {}) {
  let brain = given; let brainName = given ? 'given' : null;
  const settleOf = () => settleMs ?? ctx.keeperSettleMs ?? (ctx.hostThin ? 0 : KEEPER_SETTLE_MS); // a thin host has no agenda tools: nothing to wait for
  let chain = Promise.resolve(); // one decision at a time: each sees the agenda the last one left
  const running = new Set();
  const locked = new Set(); // items the human worded (added or reworded by hand): human edits win
  const mine = new Set(); // done items whose outcome the keeper wrote (it may correct those unasked)
  const started = new Set(); // B249: items the keeper put on now itself, unasked
  const theirs = new Set(); // open items somebody else already gave an outcome: closing them keeps it
  const left = new Map(); // item -> when it stopped being now
  const been = new Set(); // B179: items that were ever the one on now (only the human closes another unasked)
  const closedBy = new Map(); // B202: done item -> who closed it ('keeper', or the closer's id)
  const was = new Map(); // item -> its status at the last agenda event
  const kindOf = (id) => ctx.config.participants.find((p) => p.id === id)?.kind || null;
  // who closed what: the keeper's own close is its to undo; anyone else's (a director, the host, the human, an agent) is not
  const noteClosers = (e) => {
    const d = e.data || {};
    for (const x of d.items || []) {
      if (x.status !== 'done') closedBy.delete(x.id);
      else if (was.get(x.id) !== 'done' || (d.item?.id === x.id && !closedBy.has(x.id))) closedBy.set(x.id, d.via === 'keeper' ? 'keeper' : ctx.nameOf?.(e.src) || e.src);
    }
  };
  // B249 review: who put an item on now, from its real transitions into now (not a text edit of the current item), in
  // the replay of a restarted room as live
  const noteStarted = (e) => { const d = e.data || {}; for (const x of d.items || []) if (x.status === 'now' && was.get(x.id) !== 'now') { if (d.via === 'keeper' && !d.asked) started.add(x.id); else started.delete(x.id); } };
  for (const x of ctx.agenda?.list?.() || []) if (x.status === 'now') been.add(x.id);
  for (const e of ctx.bus.recent || []) if (e.tag === 'AGENDA') { // a restarted room
    noteClosers(e);
    noteStarted(e);
    for (const x of e.data?.items || []) { was.set(x.id, x.status); if (x.status === 'now') been.add(x.id); }
  }
  // an item done before the keeper began, with no event to say who closed it: no record (the old rule holds for it)
  for (const x of ctx.agenda?.list?.() || []) if (!was.has(x.id)) was.set(x.id, x.status);
  let nowItem = null;
  let lastHuman = -Infinity; let lastChange = -Infinity; let lastStart = -Infinity; let judged = 0; let landed = null;
  const humanId = () => ctx.humanId || ctx.config.participants.find((p) => p.kind === 'human')?.id;
  const log = roomLog({ nameOf: (id) => ctx.nameOf?.(id) || id, kindOf });
  for (const e of ctx.bus.recent || []) log.apply(e); // a restarted room keeps what was said and done
  ctx.bus.onEmit((e) => {
    log.apply(e);
    const d = e.data || {};
    if (e.tag === 'TASK') onLanded(e, d.task);
    if (e.tag !== 'AGENDA') return;
    const on = (d.items || []).find((x) => x.status === 'now')?.id ?? null;
    if (nowItem && on !== nowItem) left.set(nowItem, now());
    nowItem = on;
    noteClosers(e);
    if (d.item?.id) {
      const { id, status, outcome } = d.item; const before = was.get(id);
      if (d.via !== 'keeper') mine.delete(id);
      if (status === 'done' || before === 'done') theirs.delete(id); // closed, or reopened: a new outcome is due
      else if (d.via !== 'keeper' && outcome) theirs.add(id);
    }
    noteStarted(e); // B249
    for (const x of d.items || []) { was.set(x.id, x.status); if (x.status === 'now') been.add(x.id); }
    if (e.src !== humanId()) return;
    lastHuman = now();
    if (d.item?.id && (typeof d.reworded === 'string' || /^added /.test(e.text || ''))) locked.add(d.item.id);
    for (const x of d.added || []) locked.add(x.id);
  });
  // work the human asked for has landed (by name, or through the host): the agenda may have moved with no word said.
  // Judged KEEPER_LANDED_MS later, unless a turn of his is judged first (that one reads the same log).
  function onLanded(e, t) {
    if (t?.status !== 'delivered' || t.private || t.bench || t.context?.bench || ![humanId(), ...ctx.config.participants.filter((p) => p.kind === 'voice').map((p) => p.id)].includes(t.from)) return;
    const n = judged;
    clearTimeout(landed);
    landed = setTimeout(() => { landed = null; if (judged === n) enqueue({ text: '', landed: t.id, seq: e.seq }); }, landedMs ?? ctx.keeperLandedMs ?? KEEPER_LANDED_MS);
    landed.unref?.();
  }
  const maxOpen = () => (Number.isInteger(ctx.config.meeting?.agenda_max) && ctx.config.meeting.agenda_max > 0 ? ctx.config.meeting.agenda_max : KEEPER_MAX_OPEN);
  const current = () => {
    if (given) return brain;
    const name = keeperNameOf(ctx.config);
    if (name !== brainName) { brain = makeKeeper(name); brainName = name; }
    if (name !== 'fake' && !openaiKey()) return null;
    return brain;
  };
  const human = () => ctx.names?.human || ctx.nameOf?.(humanId()) || 'the human';

  // last: the last change of the decision carries the voices' one line (the others change the agenda silently)
  // S24 B317 (21 Dec, 13:20:40, and the human at 13:20:44: "It simply edited the agenda, which is good, but then didn't say
  // anything ... suggest the next step"): a close is said aloud. When the decision closed an item and the host is free to
  // speak (no floor held, not quiet, not paused, not recording), the host is asked for one line: what the item came to,
  // and the next step. Other changes (a start, a reword, an add, a park) stay silent.
  // S24 review 14 (agenda-keeper.mjs:552-564): the line rode on the last planned change, so a batch whose last change was
  // skipped (a full agenda) told the voices nothing. Every change now goes in silently, and the line goes once after the
  // batch, from what applied (announce)
  async function apply(d, turn, rev) {
    const meta = { via: 'keeper', reason: d.reason, asked: d.asked, turn: { item_id: turn.item_id || null, seq: turn.seq ?? null, text: short(turn.text, 300), ...(turn.landed ? { landed: turn.landed } : {}) }, inject: false };
    const by = 'system';
    const title = d.title ? { title: d.title } : {}; // B53: the dropdown's one-line title
    if (d.op === 'reword') return ctx.agenda.setItem({ item: d.item, text: d.text, ...title, expected_rev: rev }, by, meta);
    if (d.op === 'start' || d.op === 'reopen') return ctx.agenda.setItem({ item: d.item, status: 'now', expected_rev: rev }, by, meta);
    if (d.op === 'park') return ctx.agenda.setItem({ item: d.item, status: 'parked', expected_rev: rev }, by, meta);
    if (d.op === 'close') {
      // an outcome somebody else already wrote on an open item stays: theirs is the record, this only closes it
      const it = ctx.agenda.find(d.item);
      const outcome = theirs.has(it.id) && it.outcome && !d.asked ? it.outcome : d.outcome;
      const r = await ctx.agenda.setItem({ item: d.item, status: 'done', outcome, expected_rev: rev }, by, meta);
      mine.add(it.id);
      ctx.meeting?.noteOutcome?.(it.id, outcome, by);
      return r;
    }
    if (d.op === 'add') return ctx.agenda.addItem({ text: d.text, ...title, status: d.status || 'next', expected_rev: rev, fresh: true }, by, meta);
    return null;
  }

  const name = (it) => `${it.id}. ${it.title || it.text}`;
  const chatLine = (d, r, was) => {
    const it = r?.item; if (!it) return null;
    if (d.op === 'reword') return `Agenda ${it.id} now reads "${it.text}" (was "${short(was.text, 80)}").`;
    if (d.op === 'add') return `Agenda: added ${it.id}. ${it.text}${it.status === 'now' ? ' (now)' : ''}.`;
    if (d.op === 'start') return `Agenda: on ${name(it)} now.`.replace(/([.?!]) now\.$/, '$1');
    if (d.op === 'reopen') return `Agenda: back on ${name(it)}`;
    if (d.op === 'park') return `Agenda: parked ${name(it)}.`;
    if (d.op === 'close') return was.status === 'done' ? `Agenda ${it.id}, outcome corrected: ${it.outcome}` : `Agenda: closed ${name(it)} ${it.outcome}`;
    return null;
  };

  async function run(turn, at) {
    if (!keeperOn(ctx.config) || !ctx.live()) return null;
    const b = current();
    if (!b) return null; // no key: the keeper is off (the host's own tools still work)
    const rev0 = ctx.agenda.rev();
    const agenda = ctx.agenda.list().map(({ id, status, text, title, outcome }) => ({ id, status, text, ...(title ? { title } : {}), outcome, human: locked.has(id) }));
    const input = { human: human(), agenda, max: maxOpen(), lines: turn.log?.length ? turn.log : turn.lines || [] };
    const t0 = performance.now();
    let d; let error = null;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ctx.keeperTimeoutMs ?? KEEPER_TIMEOUT_MS); timer.unref?.();
    try {
      d = await Promise.race([b.decide({ text: turn.text }, input, { signal: ac.signal }),
        new Promise((_, reject) => ac.signal.addEventListener('abort', () => reject(new Error(`no decision in ${(ctx.keeperTimeoutMs ?? KEEPER_TIMEOUT_MS) / 1000} s`)), { once: true }))]);
      d = { ...decisionOf(d), cost_usd: d.cost_usd, usage: d.usage };
    } catch (e) { error = short(e.message || e, 200); d = { changes: [], reason: '', cost_usd: 0 }; } finally { clearTimeout(timer); }
    const ms = Math.round(performance.now() - t0);
    const cost = Number(d.cost_usd) || 0;
    const c = ctx.state.counters;
    c.keeper_turns = (c.keeper_turns || 0) + 1;
    if (cost) { c.keeper_usd = round((c.keeper_usd || 0) + cost); c.cost_usd = round((c.cost_usd || 0) + cost, 1e5); }
    ctx.saveState();

    // the rules first, for every change, on the agenda the model saw; then the host's window, then the changes in order
    const rules = { max: input.max, locked, mine, been, started, sinceChange: now() - lastChange, sinceStart: now() - lastStart, sinceHuman: now() - lastHuman, left: new Map([...left].map(([k, v]) => [k, now() - v])), sources: [...input.lines, turn.text], closedBy, turn: turn.text || '' };
    // (whether there is room for an add is judged when its turn comes: what is closed before it makes some)
    const results = d.changes.map((x, i) => { const why = refusal(x, { ...rules, agenda, ...(i ? { max: Infinity } : {}) }); return why ? `skipped: ${why}` : null; });
    const todo = d.changes.map((x, i) => i).filter((i) => !results[i]);
    const said = [];
    if (todo.length) {
      const wait = at + settleOf() - now(); // the host acts first on an explicit ask
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      let rev = rev0;
      for (const i of todo) {
        const x = d.changes[i]; const was = agenda.find((a) => a.id === x.item) || { text: '' };
        // a full agenda is checked again here: closing one item first makes room for the next
        const why = i ? refusal(x, { ...rules, agenda: ctx.agenda.list() }) : null;
        if (why) { results[i] = `skipped: ${why}`; continue; }
        try {
          if (!ctx.live()) { results[i] = 'skipped: the room ended'; continue; }
          const r = await apply(x, turn, rev);
          if (r?.duplicate) results[i] = `skipped: already on the agenda as ${r.duplicate}`;
          else if (!r?.item || r.rev === rev) results[i] = 'skipped: nothing to change';
          else { results[i] = 'done'; rev = r.rev; if (x.op === 'close' && was.status === 'done') x.correction = true; if (x.op === 'start') lastStart = now(); else if (!['close', 'reopen'].includes(x.op)) lastChange = now(); said.push(chatLine(x, r, was)); }
        } catch (e) {
          results[i] = e.status === 409 ? 'skipped: the agenda changed since the turn (someone else acted on it)' : `error: ${short(e.message, 120)}`;
          if (e.status === 409) { for (const k of todo) results[k] ??= results[i]; break; }
        }
      }
    }
    // S24 review 14: one line to the voices about what applied, after the batch (B317: said aloud when it closed an item,
    // not an outcome correction, and the host is free to speak)
    const applied = d.changes.filter((x, i) => results[i] === 'done');
    if (applied.length) await announce(applied, turn).catch((e) => ctx.bus.emit('system', 'ERROR', `agenda keeper's line: ${e.message}`));
    const changed = said.filter(Boolean);
    // one quiet message per decision. B152: it is a room event, not a message: `event` says what kind and `by` who made
    // the change. B179: that is the keeper ("the agenda keeper closed 3. ..."), never the host voice, which did nothing
    const msg = changed.length ? ctx.chatPost({ who: 'system', via: 'chat', event: 'agenda', by: KEEPER_BY, text: changed.join('\n\n') }) : null;
    if (changed.length && ctx.hostThin && d.changes.some((x, i) => x.asked && results[i] === 'done')) await sayDone().catch(() => {}); // a thin host: the few words the human waits for
    const result = error ? 'error' : !d.changes.length ? 'none' : results.includes('done') ? 'done' : results[0];
    const one = (x) => `${x.op}${x.item ? ` ${x.item}` : ''}${x.text ? ` "${short(x.text, 100)}"` : ''}${x.op === 'close' && x.outcome ? ` "${short(x.outcome, 120)}"` : ''}${x.asked ? ' (asked)' : ''}`;
    const what = error ? `error: ${error}` : d.changes.map((x, i) => `${one(x)} -> ${results[i]}`).join('; ') || 'none -> none';
    const first = d.changes[0] || normalise({});
    const shown = ({ op, item, text, title, status, outcome, asked }) => ({ op, item, text, title, status, outcome, asked });
    ctx.bus.emit('system', 'KEEP', `agenda keeper${turn.landed ? ` (${turn.landed} landed)` : ''}: ${error ? `${what} -> error` : what}${d.reason ? ` | ${short(d.reason, 120)}` : ''} | ${ms} ms${cost ? ` ~$${cost.toFixed(5)}` : ''}`, {
      dur: `${ms}ms`,
      data: { turn: { item_id: turn.item_id || null, seq: turn.seq ?? null, text: short(turn.text, 300), ...(turn.landed ? { landed: turn.landed } : {}) }, model: b.model || brainName, decision: shown(first),
        ...(d.changes.length > 1 ? { changes: d.changes.map((x, i) => ({ ...shown(x), reason: x.reason, result: results[i] })) } : {}),
        reason: first.reason || d.reason || null, result, ms, cost_usd: round(cost), usage: d.usage || null, error, ...(msg ? { msg } : {}),
        totals: { keeper_usd: c.keeper_usd || 0, keeper_turns: c.keeper_turns, cost_usd: c.cost_usd } },
    });
    return { decision: first, changes: d.changes, results, result, ms, error };
  }

  async function announce(applied, turn) {
    const h = human();
    const last = applied.at(-1);
    const why = last.reason || applied.find((x) => x.reason)?.reason;
    const asked = applied.some((x) => x.asked);
    const closes = applied.some((x) => x.op === 'close' && !x.correction);
    const spoken = closes && !ctx.hostThin && await hostFree().catch(() => false);
    const line = spoken
      ? `[AGENDA] The agenda followed ${turn.landed ? 'the work' : h} (${why || 'the room'}): an item is closed. Say one short line now: what it came to, in a few words, then the next step (the item now on, or ask ${h} what is next). Never read the agenda out. The agenda now:`
      : `[AGENDA] The agenda followed ${turn.landed ? 'the work' : h} (${why || 'the room'}). It is on screen: do not announce it, read it out or ask about it${asked ? `. ${h} asked for it: if you have not answered yet, at most "Done."` : ''}. The agenda now:`;
    const respond = spoken ? 'now' : 'no';
    ctx.inject?.(ctx.sysItem(`${line}\n${ctx.agenda.text()}`), respond, respond === 'no' ? { to: 'all' } : {});
  }

  async function hostFree() {
    const { voiceGated } = await import('./floor.mjs');
    const { recordingOn } = await import('./room-mode.mjs');
    return !voiceGated(ctx) && !recordingOn(ctx);
  }

  async function sayDone() {
    const { hostSay } = await import('./actions.mjs');
    const { voiceGated } = await import('./floor.mjs');
    if (!voiceGated(ctx)) await hostSay(ctx, 'Done.');
  }

  function enqueue(turn) {
    if (!keeperOn(ctx.config) || !ctx.live()) return null;
    judged += 1;
    const at = now();
    // the log as it is now, without the turn itself (its STT line is already in it)
    const lines = log.tail(Date.now());
    if (turn.text && lines.at(-1)?.endsWith(short(turn.text, 420))) lines.pop();
    const p = chain.then(() => run({ ...turn, log: lines }, at)).catch((e) => { ctx.bus.emit('system', 'ERROR', `agenda keeper: ${e.message}`); return null; });
    chain = p.catch(() => {});
    running.add(p); p.finally(() => running.delete(p));
    return p;
  }

  return {
    /** a completed human turn: { text, item_id, seq, lines }. Fire and forget; resolves with the decision (or null). */
    // B202: praise right after the asked change landed is worth a look too (it may close the item)
    onTurn(turn) { return worthAsking(turn.text, turn.lines, ctx.names?.human) || praiseAfterWork(turn.text, log.doneAt, Date.now()) ? enqueue(turn) : null; },
    idle: () => Promise.all([...running]),
    stop: () => { clearTimeout(landed); landed = null; },
    locked: () => [...locked],
    started: () => [...started], // B249: the items it put on now itself (tests, the record)
    on: () => keeperOn(ctx.config) && !!current(),
  };
}
