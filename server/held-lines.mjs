// B243 (17 Dec, Test 5, 13:53:07 to 13:53:21): the director's line "So I just sent it a new task, and it should speak in
// about ten seconds" waited 12 s for the floor while Codex spoke, then played as written, after Codex had already said
// its piece. The human (13:54:21): "if you've been held by the floor ... review what you were supposed to say ... and see if you
// want to cancel that and change what you're saying". A line held for more than HELD_RECHECK_MS while someone else talked
// is re-checked before it plays, against what was said since: kept, dropped, or rewritten. Cheap: a few rules first (he
// said never mind or stop; the speaker already said it), then the thin model when there is a key, with a short timeout
// (it keeps the line when it does not answer in time). Every decision is logged as a HELD line.
import './legacy-env.mjs';
import { openaiKey } from './config.mjs';
import { OPENAI_PRICES } from './prices.mjs';
import { oneLine } from './bus.mjs';
import { stripTags } from './speech.mjs';
import { callsOff, namesHost, roomQuestion, screenOnly, asksSomething } from './floor.mjs';
import { reasoningFor, learnRefusal } from './reasoning.mjs';

export const HELD_RECHECK_MS = 4000; // a line held longer than this is re-checked before it plays
export const HELD_JUDGE_MS = 1500; // the model gets this long; past it the line is kept as it is
export const DEFAULT_HELD_MODEL = 'gpt-6-luna';
// B276 (Test 7, 18:13:24): the check failed and a line held 63 s played as written. A line held longer than this whose
// check fails (an error, or no answer in time) is dropped, not kept: past it, the room has very likely moved on. Its words
// go to the chat, marked, so nothing is lost.
export const HELD_DROP_MS = 30_000;
const PRIORITY_X = 2; // thin-host.mjs PRIORITY_PRICE_X (not imported: thin-host imports the floor, which imports this)
const fake = () => process.env.CONN_LIVE_FAKE_PROVIDERS === '1';
const words = (t) => new Set((String(t || '').toLowerCase().replace(/\[[^\]]*\]/g, ' ').match(/[\p{L}\p{N}]{4,}/gu) || []));

/** What was said in the room since `since` (ms), oldest first: [{ who, text, human }] (his speech and typed chat, every
 *  spoken line of the agents and the host). `who`: never the line's own speaker's queued line itself. */
export function saidSince(ctx, since) {
  const out = [];
  // (review P2) a clip already playing when the line began to wait counts too: its start (with its words) is matched to
  // its end by url, and it is in when it was still playing after `since`
  const ends = new Map();
  for (const e of ctx.bus?.recent || []) if (e.tag === 'CLIP' && e.data?.url && (e.data.status || e.text) !== 'started') ends.set(e.data.url, Date.parse(e.ts) || 0);
  for (const e of ctx.bus?.recent || []) {
    const at = Date.parse(e.ts) || 0;
    const d = e.data || {};
    if (e.tag === 'CLIP' && (d.status || e.text) === 'started' && d.text) {
      const end = d.url ? ends.get(d.url) : undefined;
      if (at > since || end === undefined || end > since) out.push({ who: ctx.nameOf?.(e.src) || e.src, text: oneLine(d.text, 400), at, src: e.src });
      continue;
    }
    if (at <= since) continue;
    if (e.tag === 'STT' && e.src === ctx.humanId && !d.unsure) out.push({ who: ctx.nameOf?.(e.src) || e.src, text: oneLine(d.text ?? e.text, 400), human: true, at });
    else if (e.tag === 'CHAT' && e.src === ctx.humanId && d.msg?.text && !d.msg.private) out.push({ who: ctx.nameOf?.(e.src) || e.src, text: oneLine(d.msg.text, 400), human: true, at });
    else if (e.tag === 'SAY' && d.text) out.push({ who: ctx.nameOf?.(e.src) || e.src, text: oneLine(d.text, 400), at, src: e.src });
  }
  return out;
}

// S24 B321 (21 Dec, 13:10:59): the director's "Try once more: switch the theme to dark" was held 6 s, kept by the check
// ("still-relevant dark theme retry") though Conn had applied dark at 13:10:51, before the line was even made; it then
// played 10 s, and Conn never answered "open up the SpaceX website" until the human repeated it. The check now sees what the
// room did lately (its state now), and a held line gives way to a newer ask of the human's to the host.
export const ROOM_DONE_MS = 60_000;
const DONE_TAGS = new Set(['UI', 'MODE', 'PAGE', 'AGENDA', 'FILE']);
/** What changed in the room lately, newest last, whoever did it: [{ who, text, at }] (the screen, the theme, the dials,
 *  the agenda, a page or file opened). Before `since` too: a line can be made from facts already out of date. */
export function roomDone(ctx, now = Date.now(), ms = ROOM_DONE_MS) {
  const out = [];
  for (const e of ctx.bus?.recent || []) {
    const at = Date.parse(e.ts) || 0;
    if (at < now - ms || at > now) continue;
    const layout = e.tag === 'LAYOUT' && !/^proposed/.test(e.text || '');
    if (!layout && !DONE_TAGS.has(e.tag)) continue;
    out.push({ who: ctx.nameOf?.(e.src) || e.src, text: oneLine(e.text || '', 160), at });
  }
  return out.slice(-12);
}
/** a newer turn of the human's that asks the host (names it and asks, or asks for the screen, the room's controls or
 *  status, which are the host's), and does not name the held line's speaker */
function hostAsk(ctx, s, who) {
  if (!s.human || !ctx) return false;
  const t = s.text;
  const speaker = String(ctx.nameOf?.(who) || who || '').toLowerCase();
  if (speaker && new RegExp(`\\b${speaker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(t)) return false;
  try { return (namesHost(ctx, t) && asksSomething(t)) || roomQuestion(ctx, t) || screenOnly(ctx, t); } catch { return false; }
}

/** S24 review 16: the newest turn of the human's since `since` that asks the host something (hostAsk), or null. Checked
 *  before any shortcut on how long a line was held: a line held 2 s while he asked the host to open a website gives way
 *  as one held 6 s does. */
export function newerHostAsk(ctx, who, since) {
  if (!ctx) return null;
  return saidSince(ctx, since).filter((s) => s.text && hostAsk(ctx, s, who)).at(-1) || null;
}
const gaveWay = (ctx, who, text, ask, log) => ({ ...log({ action: 'drop', text: '', why: `${ask.who} asked ${ctx.names?.voice || 'the host'} something newer ("${oneLine(ask.text, 60)}"): the host answers first`, by: 'rule' }),
  post: { who, via: 'chat', text: `${stripTags(text)}\n\n_(not said aloud: ${ctx.names?.human || 'the human'} asked ${ctx.names?.voice || 'the host'} something newer)_` } });
/** The rules: { action, why } or null (no rule decides) */
export function heldRule(line, said, who, ctx = null) {
  if (!said.length) return { action: 'keep', why: 'nothing was said meanwhile' };
  // S24 B321: he asked the host for something since: the host answers it, and this line does not stand in its way
  const ask = ctx ? said.filter((s) => hostAsk(ctx, s, who)) : [];
  if (ask.length) return { action: 'drop', why: `${ask.at(-1).who} asked ${ctx.names?.voice || 'the host'} something newer ("${oneLine(ask.at(-1).text, 60)}"): the host answers first` };
  // (review P2) only a real call-off of THIS speaker's line, read as the room reads one (floor.mjs callsOff: said to it by
  // name, or a short "never mind" to nobody); "how do I stop a recording?" or "don't stop" is for the judge
  const off = ctx ? said.filter((s) => s.human && callsOff(ctx, s.text, who)) : [];
  if (off.length) return { action: 'drop', why: `${off.at(-1).who} called it off since` };
  const mine = words(line);
  const own = said.filter((s) => s.src === who);
  if (mine.size >= 3 && own.some((s) => { const w = words(s.text); const n = [...mine].filter((x) => w.has(x)).length; return n / mine.size >= 0.7; })) return { action: 'drop', why: 'already said' };
  return null;
}

const PROMPT = `You check one line an agent in a live voice room was about to say. It waited for the floor while others spoke. Decide from what was said since:
- keep: it still fits as written.
- drop: it is stale: what it announces already happened, it answers something already answered, or the talk moved on so it would confuse.
- rewrite: part of it still matters; give the line again, shorter, in the same voice and person, true now. Keep any [tags]. Never add facts.
Answer with the tool.`;
const TOOL = { type: 'function', name: 'held_line', strict: true, description: 'The decision on the held line',
  parameters: { type: 'object', additionalProperties: false, required: ['action', 'text', 'why'], properties: {
    action: { type: 'string', enum: ['keep', 'drop', 'rewrite'] }, text: { type: 'string', description: 'The rewritten line (rewrite only), else empty' }, why: { type: 'string', description: 'A few words' } } } };

/** The thin model's judgment: { action, text, why, cost_usd } (throws on no key or an error). B276: the reasoning effort
 *  is one the model accepts (reasoning.mjs); one it refuses anyway is learnt and the call made once more with another.
 *  tier "priority" (the thin host's own default, B13): no 5 s stalls on the default tier */
export async function heldModel(model, { who, line, said, done = [], human = 'the human' }, { signal, tier = 'priority', fetchImpl = fetch } = {}) {
  const key = openaiKey();
  if (!key) throw new Error('no OpenAI key');
  const input = heldInput({ who, line, said, done, human });
  const call = async () => {
    const body = { model, instructions: PROMPT, input, tools: [TOOL], tool_choice: { type: 'function', name: TOOL.name }, parallel_tool_calls: false, max_output_tokens: 400, store: false, ...reasoningFor(model, 'minimal'), ...(tier === 'priority' ? { service_tier: 'priority' } : {}) };
    const r = await fetchImpl('https://api.openai.com/v1/responses', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
    return { r, j: await r.json() };
  };
  let { r, j } = await call();
  if (!r.ok && r.status === 400 && learnRefusal(model, j.error?.message)) ({ r, j } = await call());
  if (!r.ok) throw new Error(`openai ${r.status}: ${j.error?.message || ''}`.slice(0, 200));
  let d = {};
  for (const o of j.output || []) if (o.type === 'function_call' && o.name === TOOL.name) { try { d = JSON.parse(o.arguments || '{}'); } catch { /* none */ } }
  const u = j.usage || {}; const cached = u.input_tokens_details?.cached_tokens || 0; const [pi, pc, po] = OPENAI_PRICES[model] || [0, 0, 0];
  const x = j.service_tier && !['default', 'auto'].includes(j.service_tier) ? PRIORITY_X : 1; // (review P3) the tier served bills at a multiple (thin-host PRIORITY_PRICE_X)
  return { action: ['keep', 'drop', 'rewrite'].includes(d.action) ? d.action : 'keep', text: String(d.text || '').trim(), why: oneLine(d.why || '', 120), cost_usd: x * (((u.input_tokens || 0) - cached) * pi + cached * pc + (u.output_tokens || 0) * po) / 1e6 };
}

/** The judge's input: the line, what was said since, and (S24 B321) what the room did lately: its state now */
export function heldInput({ who, line, said, done = [], human = 'the human' }) {
  return `Speaker: ${who}\nThe held line: "${line}"\nSaid since it was made, oldest first:\n${said.map((s) => `- ${s.human ? `${human}` : s.who}: ${s.text}`).join('\n')}`
    + (done.length ? `\nDone in the room in the last minute (its state now; oldest first; a line that asks for or reports something already done here is stale):\n${done.map((d) => `- ${d.who}: ${d.text}`).join('\n')}` : '');
}

/**
 * Re-check a line held since `since` before it plays. -> { action: 'keep'|'drop'|'rewrite', text, why, by }
 * Lines held under HELD_RECHECK_MS, or with nothing said meanwhile, are kept with no check. `ctx.heldJudge` (tests) stands
 * in for the model.
 */
export async function recheckHeld(ctx, who, text, since, { now = Date.now() } = {}) {
  const held = now - since;
  const off = ctx.config?.meeting?.held_recheck === false;
  const said = saidSince(ctx, since).filter((s) => s.text);
  const name = ctx.nameOf?.(who) || who;
  const log = (r) => {
    const verb = r.action === 'keep' ? 'kept' : r.action === 'drop' ? 'dropped' : 'rewritten';
    ctx.bus?.emit?.(who, 'HELD', `${name}'s line, held ${(held / 1000).toFixed(1)} s, re-checked: ${verb} (${r.by}${r.why ? `: ${r.why}` : ''}): "${oneLine(text, 120)}"${r.action === 'rewrite' ? ` -> "${oneLine(r.text, 120)}"` : ''} (B243)`,
      { data: { held_ms: held, action: r.action, by: r.by, why: r.why, line: oneLine(text, 600), ...(r.action === 'rewrite' ? { text: oneLine(r.text, 600) } : {}), said: said.length, ...(r.cost_usd ? { cost_usd: r.cost_usd } : {}) } });
    return r;
  };
  // S24 review 16 (held-lines.mjs:139): the newer ask of the host's comes first, however short the hold (the duration
  // shortcuts below are for the model's review only)
  const ask = off ? null : said.filter((s) => hostAsk(ctx, s, who)).at(-1);
  if (ask) return gaveWay(ctx, who, text, ask, log);
  if (!(held > (ctx.heldRecheckMs ?? HELD_RECHECK_MS)) || off) return { action: 'keep', text, why: 'not held long', by: 'none' };
  // B276: a check that failed keeps a line held a little while, and drops one held past HELD_DROP_MS. Its words go to the
  // chat, but only by the caller (review P2), once it has checked nothing ended the line meanwhile (a cancel, a Stop)
  const failed = (why, by) => {
    if (held <= (ctx.heldDropMs ?? HELD_DROP_MS)) return log({ action: 'keep', text, why, by });
    return { ...log({ action: 'drop', text: '', why: `${why}; held over ${Math.round((ctx.heldDropMs ?? HELD_DROP_MS) / 1000)} s, so dropped`, by }),
      post: { who, via: 'chat', text: `${stripTags(text)}\n\n_(not said aloud: it waited ${Math.round(held / 1000)} s for the floor and could not be checked)_` } };
  };
  const rule = heldRule(text, said, who, ctx);
  if (rule) return log({ ...rule, text: rule.action === 'drop' ? '' : text, by: 'rule' });
  // (a room with no OpenAI key has no model to ask: that is no check, not a failed one)
  const judge = ctx.heldJudge || (fake() || !openaiKey() ? null : (input, o) => heldModel(ctx.config?.meeting?.held_model || DEFAULT_HELD_MODEL, input, { ...o, tier: ctx.config?.host?.thin_tier || 'priority' }));
  if (!judge) return log({ action: 'keep', text, why: 'no model', by: 'rule' });
  const ac = new AbortController();
  let timer;
  try {
    const r = await Promise.race([
      judge({ who: name, line: text, said, done: roomDone(ctx, now), human: ctx.names?.human || 'the human' }, { signal: ac.signal }),
      new Promise((resolve) => { timer = setTimeout(() => { ac.abort(); resolve(null); }, ctx.heldJudgeMs ?? HELD_JUDGE_MS); }), // (not unref: short, and the line waits on it)
    ]);
    if (!r) return failed('the model did not answer in time', 'timeout');
    if (r.action === 'rewrite' && !r.text) return log({ action: 'keep', text, why: r.why, by: 'model', cost_usd: r.cost_usd });
    return log({ action: r.action, text: r.action === 'rewrite' ? r.text : r.action === 'drop' ? '' : text, why: r.why, by: 'model', cost_usd: r.cost_usd });
  } catch (e) {
    return failed(`the check failed (${oneLine(e.message, 80)})`, 'error');
  } finally { clearTimeout(timer); }
}
