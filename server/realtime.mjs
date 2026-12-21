// OpenAI Realtime: instructions per voice participant, tools generated from the action registry, ephemeral key
// minting, and logging of the realtime events the app forwards (deduplicated by event_id).
import './legacy-env.mjs';
import crypto from 'node:crypto';
import path from 'node:path';
import { SERVER_DIR, readOpt, host, loadRole, member, openaiKey } from './config.mjs';
import { voiceTools, askedToShow } from './actions.mjs';
import { mintRealtime, mintGeminiToken } from './providers.mjs';
import { GEMINI_TOKEN_USES, GEMINI_WS_URL, geminiEars, geminiSetup, geminiTurns, isGeminiVoice } from './gemini-live.mjs';
import { err } from './store.mjs';
import { oneLine } from './bus.mjs';
import { requestOf, askedEach } from './tasks.mjs';
import { writeRoots } from './named-agents.mjs';
import { pauseIntent, pauseRoom, everyAgentAsk, fanOut, recentAddressee, objectAddressee, dictationAsk, agentTarget, noteHeard, steerToAddressee, summoned, roomHand, namedAsk, notYours, lateTurn, turnTarget, noteTurnTarget, onHumanTurn, onHumanSpeech, onVoiceResponse, onVoiceAudio, onClipFate, answerFate, answerHeard, lineResumed } from './floor.mjs';
import { brokenClip } from './clips.mjs';
import { parseCast } from './memory.mjs';
import { castWanted, openingAfterCheck, openingSection, openingShortOf } from './opening.mjs';
import { ROOM_LINE, FLOOR_WORDS } from './room-mode.mjs';

const sub = (s, ctx, voice) => String(s || '')
  .replaceAll('{{VOICE}}', voice.name).replaceAll('{{HUMAN}}', ctx.names.human)
  .replaceAll('{{DIRECTOR}}', ctx.names.director).replaceAll('{{TITLE}}', ctx.config.title);

// ---------- the instruction budget (v1.7; from the 9 Dec evening room) ----------
// The instructions are rebuilt and re-sent (session.update) on every room change. Any change busts the realtime
// prompt cache from the first changed token on, including the whole conversation after it. So: stable sections
// first (persona, participants, playbook, brief), volatile ones last, most volatile at the very end (agenda, tasks,
// right now), byte-identical text when nothing changed, and every growing list capped. The app coalesces refreshes.
export const HOST_BUDGET = 6000; // tokens (about 4 chars each), host and panel voices; tool definitions come on top
export const LIMITS = { brief: 4000, resume: 2400, agenda: 1200, attachments: 8, attachmentsFull: 3, attachmentFull: 400, attachmentShort: 100 };
// router mode: a reply is a tool call and at most one short sentence (about 6 audio tokens a word, plus its transcript)
export const ROUTER_MAX_OUTPUT = 400;
export const hostMode = (config) => (['router', 'thin'].includes(config?.host?.mode) ? config.host.mode : 'conversational');
/** Realtime `max_output_tokens` for this voice: a number in router mode (host only), else "inf" */
export const maxOutputOf = (config, v) => (v && host(config)?.id === v.id && hostMode(config) === 'router'
  ? (Number.isInteger(config.host?.max_output_tokens) ? config.host.max_output_tokens : ROUTER_MAX_OUTPUT) : 'inf');

const clipText = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };
// the head of a text, cut at a line break, with a note of what was left out
// (the result, note included, is at most n characters)
const headOf = (s, n, note) => {
  const t = String(s || ''); if (t.length <= n) return t;
  const room = Math.max(0, n - note(t.length).length - 4);
  const nl = t.lastIndexOf('\n', room); const keep = nl > room / 2 ? nl : room;
  return `${t.slice(0, keep).trimEnd()}\n\n(${note(t.length - keep)})`;
};

const ROUTER_SECTION = (ctx, cap) => `# Router mode (overrides the rules above where they conflict)

You are the room's router, not a thinker in it. The agents think, write and speak; you send each turn to the right one.
- Route by tool calls: ask_agent, handoff, ask_director or hand_floor for anything of substance; set_agenda_item, record_note and set_view for the room's bookkeeping, silently.
- Speak at most one short sentence a turn (under 15 words), and only when ${ctx.names.human} asks you directly or is plainly waiting on you. Silence is the default.
- Never narrate: no "let me pass that along", no preview of what an agent will do, no recap or summary of what one said or delivered.
- Never answer for an agent: facts, opinions, design and research go to an agent with a tool call, even when you think you know.
- When ${ctx.names.human} names an agent, the room has already routed it: say nothing.
- Your reply is capped at ${cap} tokens: anything longer is cut off mid-word.`;

// the persona, minus what router mode replaces (the talk-running loop and the spoken openings and closings)
function personaOf(ctx, voice, router) {
  let p = sub(readOpt(path.join(SERVER_DIR, 'persona.md')), ctx, voice).trim();
  if (router) p = p.replace(/^# The loop, for every topic\n[\s\S]*?(?=^# )/m, '').replace(/^# Opening and closing\n[\s\S]*$/m, '').trim();
  return p;
}

// the agenda, one line an item; when it is long, the earliest done items fold into a count
function agendaOf(ctx, max = LIMITS.agenda) {
  const head = '# Agenda (status in brackets)\n\n';
  const items = ctx.agenda.list?.() || [];
  if (!items.length) return `${head}${headOf(ctx.agenda.text(), max - head.length, (n) => `${n} more characters in agenda.md`)}`;
  const line = (it) => (it.status === 'done'
    ? `${it.id}. [done] ${clipText(it.text, 60)}${it.outcome ? ` -> ${clipText(it.outcome, 80)}` : ''}`
    : `${it.id}. [${it.status}] ${clipText(it.text, 160)}${it.outcome ? ` -> ${clipText(it.outcome, 80)}` : ''}`);
  const lines = items.map(line);
  let folded = 0;
  const text = () => `${folded ? `(${folded} earlier items done)\n` : ''}${lines.join('\n')}`;
  while (head.length + text().length > max) { // the earliest done items fold first; what is now and next stays
    const i = items.findIndex((it) => it.status === 'done');
    if (i < 0) break;
    items.splice(i, 1); lines.splice(i, 1); folded += 1;
  }
  // still long: the items not on now get shorter, then the last ones are counted
  if (head.length + text().length > max) items.forEach((it, i) => { if (it.status !== 'now') lines[i] = `${it.id}. [${it.status}] ${clipText(it.text, 70)}`; });
  let dropped = 0;
  while (head.length + text().length + 30 > max && lines.length > 1 && items.at(-1).status !== 'now') { items.pop(); lines.pop(); dropped += 1; }
  return `${head}${text()}${dropped ? `\n(${dropped} more items in agenda.md)` : ''}`;
}

// attachments, newest first: the newest few with their reading (summary and questions), then names, the rest counted
async function attachmentsOf(ctx, max = CEILINGS.attachments) {
  const names = (await ctx.store.list('attachments')).filter((f) => !f.startsWith('.'));
  if (!names.length) return '';
  const at = new Map(await Promise.all(names.map(async (f) => [f, (await ctx.store.stat?.(`attachments/${f}`).catch(() => null))?.mtimeMs || 0])));
  const order = [...names].sort((a, b) => at.get(b) - at.get(a) || a.localeCompare(b));
  let listed = Math.min(LIMITS.attachments, order.length); let full = Math.min(LIMITS.attachmentsFull, listed);
  const build = () => {
    const lines = order.slice(0, listed).map((f, i) => { const l = ctx.reader?.line?.(f); return `- ${f}${l ? `: ${clipText(l, i < full ? LIMITS.attachmentFull : LIMITS.attachmentShort)}` : ''}`; });
    const older = order.length - listed;
    return `# Attachments already shared (open with read_file("attachments/<name>"); newest first)\n\n${lines.join('\n')}${older ? `\n(${older} older not listed)` : ''}`;
  };
  while (build().length > max && listed > 1) { if (full > 0) full -= 1; else listed -= 1; }
  return build();
}

/**
 * The instructions in order, as parts: [{ name, text, volatile }]. Stable parts first, so the cached prefix
 * survives a refresh; the resume block is frozen per realtime session (opts.resume at mint, ctx.resumeOf after).
 */
export async function instructionParts(ctx, voice, { resume, budget = HOST_BUDGET, split = false } = {}) {
  const { config } = ctx;
  const isHost = voice.id === host(config).id;
  const router = isHost && hostMode(config) === 'router';
  const brief = (await ctx.store.readText('brief.md')).trim();
  const others = config.participants.filter((p) => p.id !== voice.id && p.kind !== 'human' && p.remote?.status !== 'revoked');
  const role = !isHost && voice.role ? loadRole(voice.role, ctx.dir) : '';
  const memText = ctx.memory?.read ? await ctx.memory.read() : '';
  const cast = parseCast(memText, config.participants);
  const partOf = (id) => (!split && cast.byId.get(id) ? `, part: ${cast.byId.get(id)}` : ''); // split: the parts are in the room memory, in the note
  const named = others.filter((p) => p.kind === 'agent' && p.mode !== 'director');
  // split: the same words all call long, so the instructions stay; and away from the question, where the cue was asked
  // four turns in a row instead of an answer (replay, 11 Dec)
  // B168: no roles question in a short call or once the agenda is agreed (opening.mjs castWanted). Review: the rule in
  // the cached instructions stays the same all call; whether it applies now rides in the [ROOM NOW] note ("Roles: do not
  // ask"). And "on the roster", not "here": who is here is the opening's to say (opening.mjs castOf)
  const roster = named.map((p) => p.name).join(', ');
  const castRule = split && isHost && named.length
    ? `# Cast the room\n\nNamed agents are on the roster (${roster}). If the newest [ROOM NOW] note has no "## Cast" and does not say "Roles: do not ask": answer ${ctx.names.human} first, then ask once, in one short line, who plays what (presenter, critic, researcher, builder, and ${ctx.names.human}'s own part), and record it with set_cast. Never ask it instead of answering, and never twice: if ${ctx.names.human} does not take it up, drop it. Re-cast whenever ${ctx.names.human} asks.`
    : '';
  const castNow = isHost && named.length && !cast.hasCast ? castWanted(ctx) : null; // null: nothing to say
  const castSkip = split && castNow === false ? 'Roles: do not ask who plays what in this call (a short call, or the agenda is agreed); only if they ask to cast the room.' : '';
  const castCue = !split && castNow
    ? `\n# Cast the room\n\nNamed agents are on the roster (${roster}) and no parts are recorded in room memory yet. In the first minute, ask ${ctx.names.human} in one short line who plays what (presenter, critic, researcher, builder, and ${ctx.names.human}'s own part), then record it with set_cast. One question, never a speech; re-cast whenever ${ctx.names.human} asks.`
    : '';
  const myPart = !isHost && cast.byId.get(voice.id) ? `\nYour part in this room: ${cast.byId.get(voice.id)}.` : '';
  const mem = ctx.memory?.parts ? await ctx.memory.parts() : { memory: ctx.memory ? await ctx.memory.block() : '', tasks: '', now: '' };
  const frozen = resume ?? ctx.resumeOf?.get?.(voice.id) ?? '';
  // B115, B116: how the host opens the call; only before it is under way (a renewed or rejoined host has the resume block)
  // frozen when the host is minted (ctx.openingFrozen): a later change of plan never reaches a live host's instructions
  const opening = isHost && !router && !frozen.trim() ? (ctx.openingFrozen ?? openingSection(ctx, { brief })) : '';
  const parts = [
    ['persona', personaOf(ctx, voice, router)],
    ['router', router ? ROUTER_SECTION(ctx, maxOutputOf(config, voice)) : ''],
    ['participants', `# Participants\n\n- ${ctx.names.human} (id ${ctx.humanId}): the human in the room${partOf(ctx.humanId)}.\n- ${voice.name} (id ${voice.id}): you${isHost ? ', the host: you own the floor' : ', a panel voice: you speak only when given the floor'}${partOf(voice.id)}.\n${others.map((p) => `- ${p.name} (id ${p.id}): ${p.kind === 'voice' ? 'another voice' : p.mode === 'director' ? 'the director, backing you up (Right now says when it is away)' : p.remote ? `a remote agent on another machine${p.remote.status === 'paused' ? ' (paused: do not hand it work)' : ''}; hand it work with ask_agent({ agent: "${p.id}" })` : `a named agent${p.runtime === 'antigravity' ? ' (Gemini models via Antigravity)' : p.runtime === 'hermes' ? ' (Hermes Agent)' : ''}${p.role ? `, role ${p.role}` : ''}: it looks things up and answers as itself${writeRoots(ctx, p).length ? `; it can edit files in ${writeRoots(ctx, p).map((r) => ctx.leases?.shown?.(r) || r).join(', ')} (one writer per file)` : ''}; hand it work with ask_agent({ agent: "${p.id}" }) or handoff({ to: "${p.id}" })`}${partOf(p.id)}`).join('\n')}${myPart}`],
    ['role', role && `# Your role\n\n${role}`],
    ['playbook', ctx.playbook.body && isHost ? `# Playbook: ${config.playbook}\n\n${sub(ctx.playbook.body.split(/^## For the director\b/im)[0].trim(), ctx, voice)}` : ''],
    ['brief', `# Brief\n\n${brief ? `(Keep-out rules here limit what you raise unprompted; ${ctx.names.human}'s own framing overrides them.)\n\n${headOf(brief, LIMITS.brief, (n) => `${n} more characters in brief.md`)}` : '(no brief)'}`],
    ['cast_rule', castRule],
    ['opening', opening],
    ['room', [
      config.search_roots.length ? '' : 'No folders are configured for search_files; use ask_director for anything you need looked up.',
      config.transcription.enabled ? '' : `Transcription is off: other agents cannot read what ${ctx.names.human} says, so pass anything important on with message_director.`,
      `Notes are saved to ${config.outputs.notes}. Current date: ${new Date(ctx.now?.() ?? Date.now()).toDateString()}. Session started ${ctx.state.started}.`,
      isHost ? spellingLine(ctx) : '', // S23 B315
    ].filter(Boolean).join('\n')],
  ].filter(([, t]) => t).map(([name, text]) => ({ name, text, volatile: false }));
  const lim = limitsOf(parts, budget);
  // volatile from here on, least volatile first
  const vol = [
    ['resume', frozen.trim()],
    ['cast', (castSkip || castCue).trim()],
    ['attachments', await attachmentsOf(ctx, lim.attachments)],
    ['memory', mem.memory],
    ['agenda', agendaOf(ctx, lim.agenda)],
    ['tasks', mem.tasks],
    ['now', mem.now],
  ];
  return [...parts, ...vol.filter(([, t]) => t).map(([name, text]) => ({ name, text, volatile: true }))];
}

// Each volatile part has a ceiling (characters). When the stable parts leave less room than the ceilings add up to
// (a big brief, many agents), every ceiling scales down by the same factor. The factor depends on the stable parts
// only, never on the volatile ones: a new whisper never re-trims the resume or the memory above it (the cache holds).
export const CEILINGS = { resume: 2400, cast: 600, attachments: 1800, memory: 3400, agenda: 1300, tasks: 1400, now: 1800 };
const WHERE = { memory: 'in room.md', agenda: 'in agenda.md', attachments: 'of the list left out (the files are in attachments/)' };
// the volatile parts' limits for this voice: from the stable parts and the budget only
function limitsOf(stableParts, budget) {
  const sep = 2 * (stableParts.length + Object.keys(CEILINGS).length);
  const stable = stableParts.reduce((n, p) => n + p.text.length, 0);
  const sum = Object.values(CEILINGS).reduce((a, b) => a + b, 0);
  const factor = Math.max(0.25, Math.min(1, (budget * 4 - stable - sep) / sum));
  return Object.fromEntries(Object.entries(CEILINGS).map(([k, v]) => [k, Math.floor(v * factor)]));
}
function fit(parts, budget) {
  const lim = limitsOf(parts.filter((p) => !p.volatile), budget);
  for (const p of parts) {
    const cap = p.volatile && lim[p.name];
    if (!cap || p.text.length <= cap) continue;
    // S23 B306: the room's status line goes first in a busy room (it ends Right now; the clock pop-up's answer says it)
    if (p.name === 'now') { const i = p.text.lastIndexOf(`\n${ROOM_LINE}`); if (i > 0) p.text = p.text.slice(0, i); if (p.text.length <= cap) continue; }
    const at = p.name === 'resume' ? p.text.indexOf(TURNS) : -1;
    if (at >= 0 && at + TURNS.length < cap - 200) { // the newest turns stay: cut from the oldest, at a line break
      const head = p.text.slice(0, at + TURNS.length);
      const turns = p.text.slice(at + TURNS.length).slice(-(cap - head.length));
      p.text = `${head}${turns.slice(turns.indexOf('\n') + 1)}`;
    } else p.text = headOf(p.text, cap, (n) => `${n} more characters ${WHERE[p.name] || 'left out to keep the instructions short'}`);
  }
  return parts;
}

/** The parts as sent: within the budget (opts.budget tokens, default HOST_BUDGET) */
export const fittedParts = async (ctx, voice, opts = {}) => fit(await instructionParts(ctx, voice, opts), opts.budget ?? HOST_BUDGET);
export async function instructions(ctx, voice, opts = {}) {
  return (await fittedParts(ctx, voice, opts)).map((p) => p.text).join('\n\n');
}
// B104 (11 Dec: two thirds of what the host's voice cost was lost cache, $2.46 of $3.71 in 31 min): the instructions sit
// before the conversation, so rewriting them makes the model read the whole talk again at full price, audio above all.
// So what stays (`base`) is the session's instructions for the whole call, and what moves (memory, agenda, tasks, right
// now) is `live`: one system note the app keeps at the end of the conversation, replaced just before a reply when it has
// changed (app session.ts, setNow). The newest facts then also stand closest to the question.
export const NOW_HEAD = '[ROOM NOW] What is true at this moment. Private: never read it out. The newest of these notes replaces every earlier one.';
const NOW_RULE = '# What is true now\n\nThe room memory, the agenda, the tasks and what is on screen reach you as a private note that begins with [ROOM NOW]. Trust the newest one over anything said or seen before it.';
export async function splitInstructions(ctx, voice, opts = {}) {
  const parts = await fittedParts(ctx, voice, { ...opts, split: true });
  const text = (on) => parts.filter(on).map((p) => p.text).join('\n\n');
  const moves = (p) => p.volatile && p.name !== 'resume'; // the resume block is frozen for the session
  const live = text(moves);
  return { base: `${text((p) => !moves(p))}\n\n${NOW_RULE}`, live: live && `${NOW_HEAD}\n\n${live}` };
}

// The instruction budget (scripts/instructions-budget.mjs, test/host-diet.test.mjs): about 4 characters per token.
export const tokensOf = (s) => Math.ceil(String(s || '').length / 4);
// Sections that change while the room runs; everything before the first of them is the cached prefix.
export const VOLATILE = /^(agenda|attachments|room memory|right now|tasks|resuming|cast the room)/i;
/** The instructions split on their top-level "# " headings -> [{ name, chars, tokens, volatile }] */
export function sectionsOf(text) {
  const out = [];
  let cur = { name: '(preamble)', body: [] };
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^# (.+)$/);
    if (m) { if (cur.body.join('\n').trim()) out.push(cur); cur = { name: m[1].replace(/\s*\(.*$/, '').replace(/:.*$/, '').trim(), body: [] }; }
    cur.body.push(line);
  }
  if (cur.body.join('\n').trim()) out.push(cur);
  return out.map(({ name, body }) => { const t = body.join('\n'); return { name, chars: t.length, tokens: tokensOf(t), volatile: VOLATILE.test(name) }; });
}

// What the speech recognizers should expect: everyone's names first ("Niamh", not "Neve"), then the session's own vocabulary.
export const cleanVocab = (list) => {
  const all = list.map((v) => String(v).trim()).filter((v) => v && v.length < 60 && !/[<>\r\n]/.test(v));
  const seen = new Set();
  return all.filter((v) => !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase())).slice(0, 100); // the first spelling wins: names come first
};
export const vocabOf = (ctx, extra = []) => cleanVocab([...ctx.config.participants.map((p) => p.name), ...(ctx.config.transcription.vocab || []), ...extra]); // names, never aliases (misspellings)
export const VOCAB_PROMPT_MAX = 1000;
/** "Vocabulary: a, b, c" within `max` characters, whole entries only (the list is ordered most important first) */
export function vocabPrompt(list, max = VOCAB_PROMPT_MAX) {
  let out = '';
  for (const v of list) { const next = out ? `${out}, ${v}` : `Vocabulary: ${v}`; if (next.length > max) break; out = next; }
  return out;
}
// S23 B315 (21 Dec, 11:38:45 to 11:38:58): the human said "marver.design" (the transcript had it right: Marver is in the
// vocabulary), and Conn, hearing the audio itself, opened marvel.design, then tried marva.design. The host spells names,
// and web addresses made from them, as the room writes them. Its own names are spelled under # Participants already;
// transcription.vocab is added here, in the stable part (a room without one costs nothing). page.open respells too.
export const SPELLING_MAX = 240;
export function spellingLine(ctx) {
  const names = new Set((ctx.config.participants || []).map((p) => String(p.name || '').toLowerCase()));
  const list = cleanVocab(ctx.config.transcription?.vocab || []).filter((v) => /\p{L}/u.test(v) && !names.has(v.toLowerCase()));
  let out = '';
  for (const v of list) { const next = out ? `${out}, ${v}` : v; if (next.length > SPELLING_MAX) break; out = next; }
  return out ? `Spelling: besides the names above, words spoken here are written ${out}. A web address made from a name is spelled the same, never as a word that sounds like it.` : '';
}
// "test-list-round-3.md" -> "test list round 3"
const humanName = (name) => String(name || '').replace(/\.[a-z0-9]{1,6}$/i, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
export const VOCAB_ARTIFACTS = 20;
/** The room's own words for every recognizer (B11, 10 Dec: "contest list run free" for "test list round 3", "FinOst"
 *  for "thin host"): names first, then transcription.vocab, the floor's words (S24 B322), the newest artifacts' titles and names in words, agenda
 *  items, cast parts, then the proper nouns of the title, brief and agenda. At most 100 entries (cleanVocab). */
export async function roomVocab(ctx) {
  const brief = await ctx.store.readText('brief.md').catch(() => '');
  const arts = [...(ctx.artifacts?.list?.() || [])].sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, VOCAB_ARTIFACTS);
  const agenda = (ctx.agenda?.list?.() || []).map((it) => it.text);
  let cast = [];
  try { cast = ((await ctx.memory?.cast?.())?.entries || []).flatMap((e) => String(e.part || '').split(/\s*,\s*/)); } catch { /* no room memory yet */ }
  return vocabOf(ctx, [...FLOOR_WORDS, ...arts.flatMap((a) => [a.title, humanName(a.name)]), ...agenda, ...cast, // S24 B322: "panel", not "paddle"
    ...roomTerms(ctx.config.title, `${brief}\n${ctx.agenda?.text?.() || ''}`)].filter(Boolean));
}
/** What a live session's recognizers should now expect (voice.instructions, the app's refresh; probed 10 Dec, see
 *  B11): the host's input transcription, and the live-captions session's input (format left out). */
export async function vocabFor(ctx, v) {
  const tr = ctx.config.transcription;
  if (!tr?.enabled || !v || v.id !== host(ctx.config).id) return {};
  const vocab = await roomVocab(ctx);
  const prompt = vocabPrompt(vocab);
  // B213: a Gemini host's ears keep the model they were minted with (one that takes turn detection); native turns have none
  const out = ctx.hostThin || ctx.hostEars === null ? {} : { transcription: { model: ctx.hostEars || tr.model || 'gpt-transcribe', ...(prompt ? { prompt } : {}) } };
  if (tr.live_captions !== false) { const { format, ...input } = captionsSession(tr, vocab, noiseFilter(v, ctx.mic)).session.audio.input; out.captions_input = input; }
  return out;
}

// Proper nouns the room itself uses (title, brief, agenda), so the recognizer hears "Marver", not "Marvel" (9 Dec):
// a capitalised word or pair that is not a sentence opener, seen twice or in the title. Common words are dropped.
const COMMON = new Set('The A An And Or But If When While Where What Who Why How This That These Those It Its We Our You Your I My He She They Their Today Tomorrow Yesterday No Not Yes Open Owed Ask Output Spec Sources Keep Note Notes Done Next Now Then Also Only Each Every Some Any All Last First New Old For From With Without To Of In On At By As Is Are Was Were Be Do Does Did Has Have Had Can Could Should Would Will May Might Must Here There Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September October November December Mon Tue Wed Thu Fri Sat Sun Jan Feb Mar Apr Jun Jul Aug Sep Sept Oct Nov Dec V1 V2 AI UI'.split(' '));
export function roomTerms(title = '', text = '', max = 30) {
  const seen = new Map();
  const add = (t, w = 1) => seen.set(t, (seen.get(t) || 0) + w);
  const scan = (s, w) => {
    for (const line of String(s).split(/\n+/)) {
      const words = line.replace(/[`*_#>\[\]()"]/g, ' ').split(/\s+/).filter(Boolean);
      for (let i = 0; i < words.length; i++) {
        const raw = words[i]; const wd = raw.replace(/[^\p{L}\p{N}'-]+$/u, '').replace(/^[^\p{L}\p{N}]+/u, '').replace(/'s$/, '');
        const opener = i === 0 || /[.!?:]$/.test(words[i - 1]);
        if (!/^\p{Lu}[\p{L}\p{N}-]{2,}$/u.test(wd) || COMMON.has(wd) || (opener && w < 5)) continue;
        add(wd, w);
        const nx = (words[i + 1] || '').replace(/[^\p{L}\p{N}-]+$/u, '');
        if (!/[.!?:,;]$/.test(raw) && /^\p{Lu}[\p{L}\p{N}-]{2,}$/u.test(nx) && !COMMON.has(nx)) add(`${wd} ${nx}`, w);
      }
    }
  };
  scan(title, 5); scan(text, 1);
  return [...seen].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, max);
}

// A voice joining a room that already started (a rejoin, or the silent renewal before the 60-minute cap) gets the
// recent conversation and the doc on screen, so it carries on where the talk was instead of starting over.
export async function resumeContext(ctx) {
  if (!ctx.state.started_at) return '';
  // what was said (and the agenda chapters), not old steering: a stale "stay quiet" must not come back as an order
  const said = ctx.record ? ctx.record.list().filter((e) => e.kind !== 'note' && !e.unsure).map(ctx.record.line).join('\n')
    : await ctx.store.readText('transcript.md');
  // the newest turns, one line each, within LIMITS.resume (v1.7: was 6,000 characters, rebuilt on every refresh)
  const lines = said.split('\n').filter((l) => l.trim()).map((l) => (l.length > 280 ? `${l.slice(0, 277)}...` : l));
  const all = lines.join('\n');
  const tail = all.slice(-LIMITS.resume);
  if (!tail.trim()) return '';
  const cut = all.length > LIMITS.resume ? tail.indexOf('\n') : -1;
  const v = ctx.view?.get?.();
  // B114: a tab kept behind a closed stage is not on screen (a room opens in Talk with the last artifact kept)
  const on = !v?.stage?.tab ? '' : v.layout?.stage === 'hidden' ? `nothing on the stage (it is closed; ${v.stage.tab} was last on it)` : `${v.stage.tab}${v.stage.highlight ? ` (highlighted: "${v.stage.highlight}")` : ''}`;
  return [
    '# Resuming: the conversation so far',
    'This session is already under way: your connection was renewed. Do not greet, introduce yourself or recap. Carry on from the last turn below, on the current agenda item; if the human was mid-thought, wait for them.',
    on ? `On screen when you joined: ${on}.` : '',
    `${TURNS}${cut >= 0 ? tail.slice(cut + 1) : tail}`,
  ].filter(Boolean).join('\n\n');
}
const TURNS = 'Last turns (oldest first):\n\n';
/** B215: what a native Gemini host's speech detector judged a start or stop on (level, floor, threshold in dBFS), kept small */
const vadOf = (ev) => { const v = ev?.vad; if (!v || typeof v !== 'object') return null; const n = (x) => (Number.isFinite(Number(x)) ? Math.round(Number(x) * 10) / 10 : undefined); return { db: n(v.db), floor: n(v.floor), threshold: n(v.threshold), ...(v.playing ? { playing: true } : {}) }; };

// The provider's noise filter (B93): near_field for a mic at the mouth (a headset), far_field for a laptop's own or any
// other mic across a desk. It was near_field for everyone. Bench of 11 Dec (B96): the two are
// equal until the fan is louder than the voice; there far_field hears 80% of the words where near_field hears 67%, and
// closes the turn in 0.9 s instead of 3.7 s. No filter at all keeps turns open up to 8 s. `mic_filter` on the host voice:
// auto (the app says which mic it opened), near_field, far_field or off.
export const MIC_FILTERS = ['auto', 'near_field', 'far_field', 'off'];
export function noiseFilter(v, mic) {
  const want = MIC_FILTERS.includes(v?.mic_filter) ? v.mic_filter : 'auto';
  if (want === 'off') return null;
  return { type: want === 'auto' ? (['near_field', 'far_field'].includes(mic) ? mic : 'near_field') : want };
}

// { participant?, mic? } -> { client_secret, model, voice, participant, host }; `mic`: near_field or far_field, what the app opened
export async function mintSession(ctx, { participant, mic } = {}) {
  ctx.requireLive();
  const v = participant ? member(ctx.config, participant) : host(ctx.config);
  if (!v || v.kind !== 'voice') throw err(400, `"${participant}" is not a voice participant`);
  const isHost = v.id === host(ctx.config).id;
  if (isHost) ctx.mic = mic;
  if (isHost && hostMode(ctx.config) === 'thin') return mintThin(ctx, v);
  if (isHost) { ctx.hostThin = false; ctx.hostEars = undefined; }
  if (isHost && isGeminiVoice(v)) return mintGemini(ctx, v);
  const tr = ctx.config.transcription;
  // the resume block is frozen for this realtime session: refreshes repeat it byte for byte (the cached prefix holds)
  const resume = await resumeContext(ctx);
  if (isHost && !resume.trim()) {
    ctx.openingShort ??= openingShortOf(ctx); // B184: its length, frozen with it (the agenda's tool result follows it too)
    ctx.openingFrozen ??= openingSection(ctx, { brief: (await ctx.store.readText('brief.md')).trim() }); // B116: the opening this host was given, kept
  }
  if (isHost) ctx.openingLive = !resume.trim() && hostMode(ctx.config) !== 'router'; // B132 review: this host's instructions carry the opening
  const { base: instr, live } = await splitInstructions(ctx, v, { resume });
  const maxOut = maxOutputOf(ctx.config, v);
  const patience = isHost ? patienceOf(v) : 0;
  const input = {
    // the app starts every reply of the host itself, once it has judged the turn by its words (B96, app handover.ts)
    // B173: interrupt_response off: the provider cleared the host's audio on any sound (an echo, a cough) and the turn
    // came back empty; the app ducks the voice and cuts it only on words (scheduler.ts, turn.ts)
    turn_detection: { type: 'semantic_vad', eagerness: v.eagerness || DEFAULT_EAGERNESS, create_response: false, interrupt_response: false },
    noise_reduction: noiseFilter(v, mic),
  };
  const vocab = await roomVocab(ctx);
  if (tr.enabled) input.transcription = { model: tr.model || 'gpt-transcribe', ...(vocab.length ? { prompt: vocabPrompt(vocab) } : {}) };
  let d;
  try {
    d = await mintRealtime({ type: 'realtime', model: v.model, instructions: instr, tools: voiceTools(ctx, v.id), tool_choice: 'auto', audio: { input, output: { voice: v.voice } },
      truncation: truncationOf(v), max_output_tokens: maxOut });
  } catch (e) { ctx.bus.emit('system', 'ERROR', `realtime key mint failed: ${e.message}`); throw e; }
  ctx.joined.add(v.id);
  (ctx.resumeOf ||= new Map()).set(v.id, resume);
  if (isHost) { await ctx.markStarted(); ctx.onHostJoin?.(); } // B117: the history counts the minutes from here
  ctx.bus.emit('system', 'CONNECT', `${v.name}: ${v.model} / ${v.voice}, instructions ~${tokensOf(instr + live)} tokens${maxOut === 'inf' ? '' : `, router (replies capped at ${maxOut} tokens)`}, transcription ${tr.enabled ? 'on' : 'off'}${isHost ? `, mic filter ${input.noise_reduction?.type || 'off'}` : ''}`,
    { data: { participant: v.id, model: v.model, voice: v.voice, ...(isHost ? { mic_filter: input.noise_reduction?.type || 'off' } : {}), instructions_chars: instr.length, mode: isHost ? hostMode(ctx.config) : undefined, max_output_tokens: maxOut, expires_at: d.expires_at } });
  return { client_secret: d.value, model: v.model, voice: v.voice, participant: v.id, host: isHost, live, ...(isHost ? { mode: hostMode(ctx.config) } : {}), max_output_tokens: maxOut, expires_at: d.expires_at, ...(patience ? { patience_ms: patience } : {}) };
}

// Thin host (contract v1.8, host.mode "thin"): no realtime voice. The host's "session" is a transcription-only one on
// the mic with its own turn detection (semantic_vad by default, eagerness from the host voice; host.thin_vad
// "server_vad" for plain silence-based turns). Probed 10 Dec: gpt-transcribe and gpt-4o-mini-transcribe accept both;
// gpt-live-transcribe refuses turn detection, so a room transcribing with it uses gpt-transcribe for its turns.
export const thinTurnModel = (config) => { const m = config.transcription?.model || 'gpt-transcribe'; return CLIENT_COMMIT.includes(m) ? 'gpt-transcribe' : m; };
export function thinTurnSession(config, v, vocab = [], mic) {
  const td = config.host?.thin_vad === 'server_vad' ? { type: 'server_vad', silence_duration_ms: 600, prefix_padding_ms: 300 }
    : { type: 'semantic_vad', eagerness: v?.eagerness || 'medium' };
  const transcription = { model: thinTurnModel(config), ...(vocab.length ? { prompt: vocabPrompt(vocab) } : {}) };
  return { type: 'transcription', audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, transcription, turn_detection: td, noise_reduction: noiseFilter(v, mic) } } };
}
async function mintThin(ctx, v) {
  const session = thinTurnSession(ctx.config, v, await roomVocab(ctx), ctx.mic);
  const model = session.audio.input.transcription.model; const td = session.audio.input.turn_detection;
  let d;
  try { d = await mintRealtime(session); } catch (e) { ctx.bus.emit('system', 'ERROR', `thin host key mint failed: ${e.message}`); throw e; }
  ctx.hostThin = true; // the host's injects have no reader now (session.mjs), and the thin brain acts (server/thin-room.mjs)
  ctx.thinHost?.prerender?.(); // the hearing check's line is ready before anyone asks
  await ctx.markStarted();
  ctx.onHostJoin?.();
  const brain = ctx.thinHost?.brainName?.() || null;
  ctx.bus.emit('system', 'CONNECT', `${v.name}: thin host (no realtime voice): turns from ${model} with ${td.type}${td.eagerness ? ` (${td.eagerness})` : ''}, decisions by ${brain || 'the thin brain'}, lines in ${v.voice || 'its'} TTS voice`,
    { data: { participant: v.id, mode: 'thin', model, turn_detection: td, brain, expires_at: d.expires_at } });
  return { client_secret: d.value, model, participant: v.id, host: true, mode: 'thin', thin: { model, turn_detection: td.type, brain }, expires_at: d.expires_at };
}

// B213: the host on Gemini Live 1 (voice participant model "gemini-live-1"). Two keys go to the browser, neither long-lived:
// the ears, an OpenAI transcription session on the mic with the host's turn detection (Gemini transcribes a turn only
// once it has ended, so the app's handover cannot read it while the human talks), and a Gemini token that locks the whole
// Bidi setup: the same instructions and tools as an OpenAI host, manual activity detection (the app owns every turn),
// sliding-window context compression and session resumption. app/src/lib/voice/gemini.ts speaks to both.
async function mintGemini(ctx, v) {
  const resume = await resumeContext(ctx);
  if (!resume.trim()) {
    ctx.openingShort ??= openingShortOf(ctx); // B184, as an OpenAI host
    ctx.openingFrozen ??= openingSection(ctx, { brief: (await ctx.store.readText('brief.md')).trim() }); // B116
  }
  ctx.openingLive = !resume.trim() && hostMode(ctx.config) !== 'router';
  const { base: instr, live } = await splitInstructions(ctx, v, { resume });
  const maxOut = maxOutputOf(ctx.config, v);
  const patience = patienceOf(v);
  const eagerness = v.eagerness || DEFAULT_EAGERNESS;
  const turns = geminiTurns(v, { openai: !!openaiKey() || process.env.CONN_LIVE_FAKE_PROVIDERS === '1' }); // B215: hybrid unless asked, or no OpenAI key
  const transcribe = ctx.config.transcription?.enabled !== false;
  // hybrid turns only: the ears, an OpenAI transcription session on the mic that finds the turns
  const ears = turns === 'hybrid' ? geminiEars(thinTurnSession(ctx.config, { ...v, eagerness }, await roomVocab(ctx), ctx.mic)) : null; // B216: silence ends its turns
  const setup = geminiSetup({ model: v.model, instructions: instr, tools: voiceTools(ctx, v.id), voice: v.voice, language: v.language, maxOutput: maxOut === 'inf' ? undefined : maxOut, v, turns, transcribe });
  let e = null; let t;
  try { [e, t] = await Promise.all([ears ? mintRealtime(ears) : null, mintGeminiToken(setup, { uses: GEMINI_TOKEN_USES })]); } catch (x) { ctx.bus.emit('system', 'ERROR', `Gemini Live host mint failed: ${x.message}`); throw x; }
  ctx.joined.add(v.id);
  (ctx.resumeOf ||= new Map()).set(v.id, resume);
  ctx.hostEars = ears ? ears.audio.input.transcription.model : null; // B213 review: refreshes and the STT cost use the ears' own model
  await ctx.markStarted(); ctx.onHostJoin?.();
  const td = ears?.audio.input.turn_detection;
  const aad = setup.realtimeInputConfig.automaticActivityDetection;
  const turnLine = ears ? `turns from ${ctx.hostEars} with ${td.type}${td.eagerness ? ` (${td.eagerness})` : ''}${td.silence_duration_ms ? ` (${td.silence_duration_ms} ms of silence)` : ''} (hybrid)` : `Gemini's own turns (${aad.silenceDurationMs} ms of silence ends one)`;
  const expires = Math.min(e?.expires_at ?? Infinity, t.expires_at);
  ctx.bus.emit('system', 'CONNECT', `${v.name}: ${v.model} (Gemini Live, Bidi WebSocket)${setup.generationConfig.speechConfig?.voiceConfig ? ` / ${setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName}` : ''}, instructions ~${tokensOf(instr + live)} tokens, ${turnLine}${isFinite(maxOut) ? `, router (replies capped at ${maxOut} tokens)` : ''}`,
    { data: { participant: v.id, provider: 'gemini', model: v.model, voice: v.voice, turns, ...(ears ? { ears: { model: ctx.hostEars, turn_detection: td } } : { silence_ms: aad.silenceDurationMs }), instructions_chars: instr.length, mode: hostMode(ctx.config), max_output_tokens: maxOut, context: setup.contextWindowCompression, expires_at: expires } });
  return { client_secret: e?.value ?? null, model: v.model, voice: v.voice, participant: v.id, host: true, live, mode: hostMode(ctx.config), provider: 'gemini',
    gemini: { token: t.value, url: GEMINI_WS_URL, model: v.model, instructions: instr, eagerness, uses: GEMINI_TOKEN_USES, turns, transcribe, max_output_tokens: maxOut, ears_turn_detection: td ?? null },
    max_output_tokens: maxOut, expires_at: expires, ...(patience ? { patience_ms: patience } : {}) };
}

// Default eagerness is low (B46, 10 Dec): semantic_vad's patient setting plus an 800 ms client wait after it on a
// finished sentence that asks nothing. Low alone waits up to 8 s when it doubts, so since B96 (11 Dec) the app ends the
// turn by its words, before the detector when they are clear (app/src/lib/voice/handover.ts holds every wait). 636fa68 made
// medium (no client wait) the default overnight 9 to 10 Dec for speed, ~1.2-1.5 s from speech end to first audio
// instead of ~2.5 s. S6 sounded fine on it because the human spoke in crisp instructions; the next room, where they
// thought aloud over a deck, cut 16 of their 29 turns into fragments of 6 words or fewer and the host answered several of them
// (B46). Being cut off costs more than a second of latency. `patience_ms` sets the wait outright.
export const DEFAULT_EAGERNESS = 'low';
export const PATIENCE_MS = { low: 800, medium: 0, high: 0, auto: 0 };
export const patienceOf = (v) => (Number.isInteger(v?.patience_ms) ? Math.max(0, Math.min(3000, v.patience_ms)) : PATIENCE_MS[v?.eagerness || DEFAULT_EAGERNESS] ?? 0);

// A bounded conversation (9 Dec: replies grew from ~7k to ~22k input tokens in 20 minutes). The realtime server drops
// the oldest turns once what follows the instructions passes the limit, keeping 80% so the cache survives between
// cuts. The instructions are never truncated (they hold their own budget, HOST_BUDGET; tool definitions count with them);
// `context_tokens` on the voice sets the limit. Whether the server applies it is logged on session.created (v1.7).
// 10 Dec: it does NOT. scripts/truncation-probe.mjs on gpt-realtime-2.1: the setting is stored and echoed, yet a 2,000
// cap ran past 6,000 with no item deleted, for text and audio alike. Still sent (harmless, and it may start working);
// the bound that holds is the app's own prune (app/src/lib/voice/session.ts, TALK_TOKENS). Rerun the probe after a model change.
export const CONTEXT_TOKENS = 8000;
export const truncationOf = (v) => ({ type: 'retention_ratio', retention_ratio: 0.8,
  token_limits: { post_instructions: Number.isInteger(v?.context_tokens) ? Math.max(2000, v.context_tokens) : CONTEXT_TOKENS } });

// Live captions (contract "Live captions"): a transcription-only session on the same mic, display only. Models that
// stream as speech arrives refuse turn detection, so the app commits; others commit on short server-VAD pauses.
export const CLIENT_COMMIT = ['gpt-live-transcribe', 'gpt-realtime-whisper'];
export function captionsSession(tr, names = [], filter = { type: 'near_field' }) {
  const model = tr.captions_model || 'gpt-live-transcribe';
  const client = CLIENT_COMMIT.includes(model);
  const vocab = cleanVocab([...names, ...(tr.vocab || [])]);
  const transcription = { model };
  if (model === 'gpt-realtime-whisper') transcription.delay = 'low';
  else if (vocab.length) transcription.prompt = vocabPrompt(vocab);
  if (model === 'gpt-live-transcribe' && vocab.length) transcription.keywords = vocab;
  return {
    commit: client ? 'client' : 'server',
    session: { type: 'transcription', audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, transcription,
      turn_detection: client ? null : { type: 'server_vad', silence_duration_ms: 400, prefix_padding_ms: 200 }, noise_reduction: filter } } },
  };
}

// -> { client_secret, model, commit: 'client'|'server', expires_at }
export async function mintCaptions(ctx) {
  ctx.requireLive();
  const tr = ctx.config.transcription;
  if (!tr.enabled || tr.live_captions === false) throw err(409, 'live captions are off (transcription.enabled and transcription.live_captions)');
  const { session, commit } = captionsSession(tr, await roomVocab(ctx), noiseFilter(host(ctx.config), ctx.mic)); // names first, then the room's words (B11)
  const model = session.audio.input.transcription.model;
  let d;
  try { d = await mintRealtime(session); } catch (e) { ctx.bus.emit('system', 'ERROR', `live captions key mint failed: ${e.message}`); throw e; }
  const meter = ctx.captionsMeter?.open(model); // the id the app's usage reports name
  ctx.bus.emit('system', 'CONNECT', `live captions: ${model} (${commit} commits)`, { data: { captions: true, model, commit, expires_at: d.expires_at, session: meter } });
  return { client_secret: d.value, model, commit, expires_at: d.expires_at, ...(meter ? { session: meter } : {}) };
}

// Speech-to-text list prices (developers.openai.com/api/docs/pricing, checked 2026-12-07): USD per minute of audio,
// and per 1M tokens for the models that report token usage. Matched by name prefix (dated snapshots included).
export { TRANSCRIBE_PRICES } from './prices.mjs'; // the one price table (contract v1.9)
import { TRANSCRIBE_PRICES } from './prices.mjs';
const TRANSCRIBE_FALLBACK = { per_min: 0.017, in: 2.5, out: 10 }; // the dearest: an estimate never undercounts
export const transcribePrice = (model = '') => {
  const m = String(model).toLowerCase();
  const k = Object.keys(TRANSCRIBE_PRICES).sort((a, b) => b.length - a.length).find((x) => m === x || m.startsWith(`${x}-`));
  return k ? TRANSCRIBE_PRICES[k] : TRANSCRIBE_FALLBACK;
};
const num = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : 0);
// transcribeCost(model, usage) -> { seconds, tokens, cost }: usage { type: 'duration', seconds } or
// { type: 'tokens', input_tokens, output_tokens }
export function transcribeCost(model, usage) {
  const p = transcribePrice(model);
  if (!usage || typeof usage !== 'object') return { seconds: 0, tokens: 0, cost: 0 };
  if (usage.type === 'tokens' || (usage.seconds === undefined && (usage.input_tokens !== undefined || usage.output_tokens !== undefined))) {
    const inT = num(usage.input_tokens); const outT = num(usage.output_tokens);
    return { seconds: 0, tokens: inT + outT, cost: (inT * (p.in ?? TRANSCRIBE_FALLBACK.in) + outT * (p.out ?? TRANSCRIBE_FALLBACK.out)) / 1e6 };
  }
  const seconds = Math.min(num(usage.seconds), 3600);
  return { seconds, tokens: 0, cost: (seconds / 60) * p.per_min };
}
const round = (x, d = 1e6) => Math.round(x * d) / d;
const addCost = (c, kind, { seconds, cost }) => {
  c[`${kind}_seconds`] = round((c[`${kind}_seconds`] || 0) + seconds, 1e3);
  c[`${kind}_usd`] = round((c[`${kind}_usd`] || 0) + cost);
  c.cost_usd = round(c.cost_usd + cost, 1e5);
};

// The live-captions meter (contract v1.2 gaps, 2): the app reports the usage of each caption item (deduplicated by
// item_id) and, when the session closes, how long it streamed; for a model billed by duration the audio no item
// reported (after the last commit) is added, so the total is the time streamed. Never sees transcript text.
export function createCaptionsMeter(ctx) {
  // session id -> { model, at, reported (item seconds), closed, tokens (billed by tokens), tail (close-time seconds not
  // yet matched by an item: an item report that arrives after the close is offset against it, never billed twice) }
  const sessions = new Map();
  const seen = new Set(); // item ids already counted
  let n = 0;
  const open = (model) => {
    const id = `cs${++n}-${crypto.randomBytes(9).toString('hex')}`;
    sessions.set(id, { model, at: ctx.now(), reported: 0, closed: false, tokens: false, tail: 0 });
    if (sessions.size > 200) sessions.delete(sessions.keys().next().value);
    return id;
  };
  function report(b = {}) {
    const s = sessions.get(String(b.session || ''));
    const model = s?.model || (typeof b.model === 'string' && /^[\w.-]{1,60}$/.test(b.model) ? b.model : ctx.config.transcription.captions_model || 'gpt-live-transcribe');
    let seconds = 0; let tokens = 0; let cost = 0; let items = 0;
    for (const it of Array.isArray(b.items) ? b.items.slice(0, 200) : []) {
      const id = String(it?.item_id || '').slice(0, 100);
      if (!id || seen.has(id)) continue;
      seen.add(id); if (seen.size > 20000) seen.delete(seen.values().next().value);
      let u = transcribeCost(model, it.usage);
      if (s && u.tokens) s.tokens = true;
      if (s && u.seconds) {
        s.reported += u.seconds;
        const covered = Math.min(s.tail, u.seconds); // the close already billed this audio
        if (covered) { s.tail -= covered; u = { ...transcribeCost(model, { type: 'duration', seconds: u.seconds - covered }), tokens: u.tokens }; }
      }
      seconds += u.seconds; tokens += u.tokens; cost += u.cost; items += 1;
    }
    // the session closed: the streamed time no item covered (duration-billed models only), at most the time since mint
    if (s && !s.closed && b.streamed_s !== undefined) {
      s.closed = true;
      if (!s.tokens) { // a session billed by tokens has no per-second remainder
        const streamed = Math.min(num(b.streamed_s), (ctx.now() - s.at) / 1000 + 5);
        const rest = transcribeCost(model, { type: 'duration', seconds: Math.max(0, streamed - s.reported) });
        seconds += rest.seconds; cost += rest.cost; s.tail = rest.seconds;
      }
    }
    if (!seconds && !tokens) return { counted: 0 };
    const c = ctx.state.counters;
    addCost(c, 'captions', { seconds, cost }); ctx.saveState();
    const totals = { captions_seconds: c.captions_seconds, captions_usd: c.captions_usd, cost_usd: c.cost_usd };
    ctx.bus.emit('system', 'RT', `captions ${seconds.toFixed(1)}s${tokens ? ` ${tokens} tok` : ''} ~$${cost.toFixed(4)} (total ~$${c.cost_usd.toFixed(3)})`,
      { data: { captions: true, model, seconds: round(seconds, 1e3), tokens, items, cost_usd: round(cost), totals } });
    return { counted: items, seconds: round(seconds, 1e3), cost_usd: round(cost), totals };
  }
  // a session this meter minted: its usage is accepted after the lease moved on (the outgoing tab's final report)
  const known = (id) => sessions.has(String(id || ''));
  return { open, report, known };
}

// USD per 1M tokens (list prices, an estimate); the mini tier is matched by name
export { REALTIME_PRICES as PRICES } from './prices.mjs';
import { realtimePrices } from './prices.mjs';
export function costOf(u, model = '') {
  const p = realtimePrices(model); // B213: a Gemini Live host bills at its own rates
  const inD = u.input_token_details || {}; const outD = u.output_token_details || {};
  const cached = inD.cached_tokens || 0;
  const audioIn = inD.audio_tokens || 0; const textIn = inD.text_tokens ?? Math.max(0, (u.input_tokens || 0) - audioIn);
  const audioOut = outD.audio_tokens || 0; const textOut = outD.text_tokens ?? Math.max(0, (u.output_tokens || 0) - audioOut);
  const cachedAudio = inD.cached_tokens_details?.audio_tokens ?? Math.min(cached, audioIn);
  const cachedText = Math.max(0, cached - cachedAudio);
  // B213: a cache read is a share of its own modality's rate where the provider prices them apart (Gemini: 5% of each)
  const cost = Math.max(0, ((textIn - cachedText) * p.text_in + (audioIn - cachedAudio) * p.audio_in + cachedText * p.cached + cachedAudio * (p.cached_audio ?? p.cached) + textOut * p.text_out + audioOut * p.audio_out) / 1e6);
  return { cost, audioIn, audioOut, textIn, textOut, cached };
}

// Realtime errors that mean nothing went wrong (contract v1.2): a cancel that raced the server's own end of the
// response. Logged quietly (RT), never as ERROR.
export const BENIGN_ERRORS = new Set(['response_cancel_not_active']);
export const benignError = (e) => !!e && (BENIGN_ERRORS.has(e.code) || /^Cancellation failed: no active response/i.test(e.message || ''));

// Director clips (room.say): one VOICE when issued, then CLIP started and one final fate (played | cut | dropped).
export const CLIP_STATUS = ['started', 'played', 'cut', 'dropped'];
const CLIP_FINAL = ['played', 'cut', 'dropped'];
/** the VOICE line that issued this clip url, and its final CLIP if any (from the recent events); a line picked up after a
 *  noise cut it (`resumed`, once) has its fate still to come */
export function clipOf(bus, url) {
  let said = null; let final = null; let resumed = false;
  for (let i = bus.recent.length - 1; i >= 0 && !said; i--) {
    const e = bus.recent[i];
    if (e.data?.url !== url) continue;
    if (e.tag === 'VOICE') said = e;
    else if (e.tag === 'CLIP' && e.data.resumed) resumed = true;
    else if (e.tag === 'CLIP' && !resumed && CLIP_FINAL.includes(e.data.status)) final ??= e;
  }
  return { said, final, resumed };
}
/** A turn that called something off (onHumanTurn): the work behind it stops too, a job killed, a later delivery refused */
export function stopCalledOff(ctx, turn) {
  for (const id of [...(turn.cancelled || []), ...(turn.stopped || [])]) if (ctx.tasks?.get(id)) ctx.tasks.stop(id, { note: `${ctx.names.human} called it off` }, ctx.humanId).catch((e) => ctx.bus.emit('system', 'ERROR', `stopping ${id}: ${e.message}`));
}
/** A batch a tab that just lost control may still send: only final fates of clips the server issued and that have
 *  none yet (the outgoing controller's teardown), like the captions usage report. */
export const lateClipReport = (bus, events) => Array.isArray(events) && events.length > 0 && events.length <= 50
  && events.every((ev) => ev?.type === 'conn.clip' && CLIP_FINAL.includes(ev.status) && typeof ev.url === 'string' && (() => { const c = clipOf(bus, ev.url); return !!c.said && !c.final; })());

// The input turn detection a realtime session reports (GA shape, then beta), and its type and eagerness as one key
const turnDetectionOf = (session) => session?.audio?.input?.turn_detection ?? session?.turn_detection;
const vadKey = (session) => { const td = turnDetectionOf(session); return td === undefined ? undefined : td === null ? 'off' : `${td.type}${td.eagerness ? ` (${td.eagerness})` : ''}`; };
export function createRealtimeLogger(ctx) {
  const { bus } = ctx;
  const rt = { speaking: false, responding: false, lastEventAt: 0, connected: false, respStart: 0, respId: null };
  ctx.rtState = rt; // the floor reads it: a stick does not move while the voice's audio plays (v1.4)
  const preempted = new Set(); // response ids the app replaced before anyone heard them
  rt.preempted = preempted; // the floor adds the replies it stops (v1.4)
  const seen = new Set(); // event_ids already processed (replayed deliveries must not double usage)
  function onEvent(ev, participant) {
    if (!ev || typeof ev.type !== 'string') return;
    if (ev.event_id) { if (seen.has(ev.event_id)) return; seen.add(ev.event_id); if (seen.size > 5000) seen.delete(seen.values().next().value); }
    rt.lastEventAt = Date.now();
    const vid = participant && member(ctx.config, participant)?.kind === 'voice' ? participant : host(ctx.config).id;
    const human = ctx.humanId;
    switch (ev.type) {
      case 'session.created': rt.connected = true; rt.vad = { ...rt.vad, [vid]: vadKey(ev.session) }; if (ev.session?.model) rt.models = { ...rt.models, [vid]: ev.session.model }; /* B213: the session's own model prices its replies */ bus.emit('system', 'RT', `session.created ${ev.session?.model || ''}`.trim(), { data: { id: ev.session?.id, participant: vid, truncation: ev.session?.truncation, max_output_tokens: ev.session?.max_output_tokens, turn_detection: turnDetectionOf(ev.session) } }); break;
      case 'session.updated': { // B46: the turn detection in force is on the record whenever its type or eagerness changes
        const k = vadKey(ev.session);
        if (k && k !== rt.vad?.[vid]) { rt.vad = { ...rt.vad, [vid]: k }; bus.emit('system', 'RT', `turn detection now ${k}`, { data: { participant: vid, turn_detection: turnDetectionOf(ev.session) } }); }
        break;
      }
      case 'conversation.item.created': case 'conversation.item.added': case 'conversation.item.done':
        if (ev.item?.id) ctx.ackInject(ev.item.id, vid); break; // each recipient voice acknowledges for itself
      case 'input_audio_buffer.speech_started':
        // a cut-in is the human talking over audio they hear; a reply still being made is only dropped unheard
        if (rt.speaking) bus.emit(human, 'BARGE', `${ctx.names.human} cut in`, { span: bus.span('barge', bus.turn.id) });
        else if (rt.responding) bus.emit(human, 'RT', `${ctx.names.human} went on talking: the reply being made is dropped unheard`, { data: { response_id: rt.respId } });
        // how soon the human spoke again, per turn: the transcript lands seconds later, so a join is timed from here
        (ctx.turns.starts ||= new Map()).set(ev.item_id, { at: Date.now(), gap: ctx.turns.speechStoppedAt ? Date.now() - ctx.turns.speechStoppedAt : Infinity });
        if (ctx.turns.starts.size > 20) ctx.turns.starts.delete(ctx.turns.starts.keys().next().value);
        ctx.turns.latest = ev.item_id; // B124: which turn is the newest, by identity (two starts can share a millisecond)
        bus.newTurn();
        bus.emit(human, 'VAD', 'speech started', { span: { id: `${bus.turn.id}-vad`, parent: bus.turn.id, start: 0 }, data: { item_id: ev.item_id, ...(vadOf(ev) ? { vad: vadOf(ev) } : {}) } });
        if (ctx.view.get().pause) ctx.view.setPause(null, human, 'the human spoke').catch(() => {});
        onHumanSpeech(ctx, true);
        break;
      case 'input_audio_buffer.speech_stopped':
        ctx.turns.speechStoppedAt = Date.now(); // its transcript is on the way (a voice tool may wait for it)
        ctx.turns.speechStoppedItem = ev.item_id || null; // S24 review 15: which turn's transcript that is
        onHumanSpeech(ctx, false);
        bus.emit(human, 'VAD', 'speech stopped', { span: bus.span(`${bus.turn.id}-vad-end`), data: { item_id: ev.item_id, ...(ev.by === 'app' || ev.by === 'gemini' ? { by: ev.by } : {}), ...(vadOf(ev) ? { vad: vadOf(ev) } : {}) } }); break;
      case 'conversation.item.input_audio_transcription.failed': // B46: a turn the transcript lost, on the record
        bus.emit(human, 'RT', `transcription failed for a turn: ${oneLine(String(ev.error?.message || ev.error?.code || 'no reason given'), 160)}`, { data: { item_id: ev.item_id, transcription_failed: true, error: ev.error || null } });
        break;
      case 'conversation.item.input_audio_transcription.completed': {
        let stt = null; // the voice session's input transcription is billed on its own (contract v1.2 gaps, 2)
        const sttModel = ev.usage ? (ctx.hostThin ? thinTurnModel(ctx.config) : ctx.hostEars || ctx.config.transcription.model || 'gpt-transcribe') : null;
        if (ev.usage) { stt = transcribeCost(sttModel, ev.usage); if (stt.cost || stt.seconds) { addCost(ctx.state.counters, 'transcription', stt); ctx.saveState(); } }
        const t = String(ev.transcript || '').trim();
        // S23 review: a billed turn with no words is on the ledger too (usage only)
        const billed = !t && stt && (stt.cost || stt.seconds) ? { stt: true, usage: ev.usage, cost_usd: round(stt.cost), model: sttModel } : {};
        // B46: 10 of 59 turns in the 10 Dec V1 room left no transcript and no trace; an empty one is now on the record
        if (!t && ev.stray) { if (billed.stt) bus.emit('system', 'RT', 'transcription billed for a stray turn', { data: { item_id: ev.item_id, ...billed } }); break; } // the silence after a turn the app had closed itself (B96): billed, nobody's turn
        if (!t) {
          // S24 B328: a voice tool waiting for this turn's words stops waiting. S24 review 15: only for the turn it waits for
          // (an older turn's empty transcript, landing after a newer turn stopped, settles nothing of the newer one)
          if (ctx.turns && (!ev.item_id || !ctx.turns.speechStoppedItem || ev.item_id === ctx.turns.speechStoppedItem)) { ctx.turns.emptyAt = Date.now(); ctx.turns.emptyItem = ev.item_id || null; }
          bus.emit(human, 'RT', 'a turn was transcribed as nothing: its words are not in the transcript', { data: { item_id: ev.item_id, empty_transcript: true, ...billed } }); break;
        }
        const rec = ctx.transcribe(ctx.names.human, t, ev.item_id);
        // the app takes it for an agent's line heard back through the speakers, misheard here and there: on the record as
        // it is, in case it was the human, but nobody is asked to act on it (review of round 5, finding 5)
        if (ev.unsure === true) { bus.emit(human, 'STT', `(most likely an agent's own line heard back through the speakers, not a request) ${t}`, { span: bus.span(`${bus.turn.id}-stt`), data: { item_id: ev.item_id, text: t, time: rec.time, name: rec.name, usage: ev.usage, unsure: true, ...(stt ? { cost_usd: round(stt.cost) } : {}) } }); break; }
        ctx.lastHuman = { text: t, at: Date.now(), ref: `stt:${ev.item_id || bus.turn.id}` }; // ref: tasks link back to the turn (scorecard)
        // B234: the host acted on his audio before these words were final: an ask to see something applies what it proposed
        if (ctx.view?.applyAsked && askedToShow(ctx) && ctx.view.proposals?.().some((p) => p.by === host(ctx.config).id)) ctx.view.applyAsked(host(ctx.config).id, ev.item_id || null).catch((e) => bus.emit('system', 'ERROR', `applying the asked view: ${e.message}`));
        // B120: who his last turns spoke to (read before this turn joins them); a direct address, the director's STT aliases
        // included, names its recipient
        const directTo = requestOf(ctx, t)?.to || null; // B125: "I'd like Codex to ..." names its recipient as "Codex, ..." does
        const addressee = recentAddressee(ctx, t, Date.now(), directTo ? [directTo] : null);
        // B154: "send the full transcript to Alpha", right after asking Claude: Claude's ask, Alpha only its object
        const objectTo = directTo ? null : objectAddressee(ctx, t);
        ctx.turnItem = ev.item_id || null; // B143: a not_yours sent while this turn is routed names it (cleared below)
        // B266: "pause for a second", "give me a second": the room goes quiet until he speaks again; the turn is nobody's
        // to answer (no task, no steer, no hand-off, no holding line). S18 review (P1): recognised BEFORE the turn's routing,
        // whose stop words ("hold on") and moved-on rule would otherwise drop the lines waiting to be said; a tour's own
        // "pause" stays the tour's, and a late transcript pauses nothing
        const pausing = ctx.live() && !lateTurn(ctx, ev.item_id) && !ctx.walk?.running?.() && pauseIntent(t);
        if (pausing) pauseRoom(ctx, t);
        const turn = pausing ? { control: 'pause' } : onHumanTurn(ctx, t, { item: ev.item_id, to: objectTo }); // who it names, quiet on or off, the floor back to the voice (v1.4)
        // (B154: a turn naming several agents, one of them as the one it asks, is that one's: "It looks like Alpha missed
        // something. Maybe Claude, could you please sort it?")
        // (B154 review: "the Alpha Academy session" names no agent: the turn keeps whom his last turns spoke to)
        const target = directTo ? turnTarget(ctx, t, [directTo]) : agentTarget(ctx, t, turnTarget(ctx, t));
        noteTurnTarget(ctx, t, 'tourTo' in turn ? turn.tourTo : objectTo ?? addressee ?? (target === null ? namedAsk(ctx, t) : target));
        stopCalledOff(ctx, turn);
        ctx.turns.human(t);
        // a walkthrough control ("Alpha, next") is the room's to play, never a task
        // "Claude, ..." or "Gemini, ..." (contract v1.3), or a sentence asking one named agent for work (B125)
        // B145 (12:10:20): a bare name ("Codex.", "Codex, you there?") is a summons, before any direct request: the room hands
        // that agent the floor with his last turns. Only for his newest turn (review P1: an older one's late transcript
        // never stops the reply to the newer one)
        const summons = !turn.control && !turn.cancelled && !('tour' in turn) && ctx.live() && !lateTurn(ctx, ev.item_id) ? summoned(ctx, t) : null;
        const direct = ctx.tasks && ctx.live() && !turn.control && !turn.cancelled && !summons ? requestOf(ctx, t) || (objectTo && !('tour' in turn) ? { to: objectTo, ask: t } : null) : null;
        // B120: no name in it, and his last turns spoke to one agent: the host is steered to hand it the floor and say
        // nothing itself (not when the words go on with an ask that agent already has: that joins it, below)
        // B129: "what's going on?" about an agent at work is answered from its status by the room (the holding line), and
        // becomes no task queued behind the work; the host still says nothing
        const about = direct?.to || turnTarget(ctx, t, directTo ? [directTo] : null) || addressee;
        const progress = !summons && !!about && !turn.control && !turn.cancelled && ctx.live() && !!ctx.holding?.progress?.(t, about);
        // (a live thin host routes for itself; an older turn transcribed after a newer one began routes nothing new)
        const latest = !lateTurn(ctx, ev.item_id);
        const routed = latest && !summons && !progress && !turn.control && !turn.cancelled && ctx.live() && !ctx.hostThin && !('tour' in turn);
        if (progress) { if (addressee && !direct) steerToAddressee(ctx, addressee, '', { start: ctx.turns.starts?.get(ev.item_id)?.at, item: ev.item_id }); }
        let steered = null;
        if (!progress && addressee && !direct && !turn.control && !turn.cancelled && ctx.live() && ctx.tasks?.continues?.(t, ctx.turns.starts?.get(ev.item_id))?.to !== addressee) steered = steerToAddressee(ctx, addressee, t, { start: ctx.turns.starts?.get(ev.item_id)?.at, item: ev.item_id });
        if (summons) roomHand(ctx, summons, `${ctx.names.human} called ${ctx.nameOf(summons)}`, { summons: true });
        // B143: the app asks the host for nothing on a turn that names another agent: a turn that asks the one agent it
        // names something, and makes no task of its own (no direct address, no summons, no reply the room handed on), is
        // handed to it by the room (roomHand: the host told to say nothing, the app told not_yours); not over someone who
        // holds the floor or a tour
        // B153: a dictation that ends by asking one agent is that agent's, whatever the brief said on the way
        // (a late transcript routes nothing, as before: the review of this round)
        // S23 B308: "all of you review it", "please all agents analyze this": one task per agent, on the first ask (a direct
        // address to one agent in it is one of them); never over a tour (its controls are the tour's) or a newer turn.
        // S23 review P2 (realtime.mjs:750): with Alpha holding an ordinary floor, the B308 request made no task (typed, it
        // did). An agent's floor is no tour: the asks are made, and each answer waits its turn for the floor (requestFloor
        // queues it behind the holder), so speech keeps its order.
        const group = ctx.tasks && latest && !summons && !progress && !turn.control && !turn.cancelled && ctx.live() && !('tour' in turn) && !ctx.walk?.running?.() ? everyAgentAsk(ctx, t) : null;
        // S25 B333: several agents, each asked for its own part in its own clause: a task each (also while a tour is held
        // for it: the walkthrough routes such a turn away from the presenter, 'routed')
        const each = !group && ctx.tasks && latest && !summons && !progress && !turn.control && !turn.cancelled && ctx.live() && (!('tour' in turn) || turn.tour === 'routed') ? askedEach(ctx, t) : null;
        const handable = routed && !direct && !group && !each && !steered?.room && !ctx.walk?.running?.() && !(ctx.floor && !ctx.floor.auto);
        const namedTo = handable ? namedAsk(ctx, t) : null;
        const handTo = handable ? namedTo || dictationAsk(ctx, t) : null;
        if (handTo) noteTurnTarget(ctx, t, handTo);
        // (an agent saying a one-line answer still gets the new question: its automatic floor covered that line only)
        // (a dictation's ask is at its end: the reason quotes that)
        if (handTo) roomHand(ctx, handTo, `${ctx.names.human} asked ${ctx.nameOf(handTo)}: "${namedTo || t.length <= 240 ? oneLine(t, 240) : `...${oneLine(t.slice(-236), 240)}`}"`, { named: true });
        if (progress || summons || steered?.room || handTo) { /* answered from status, summoned, a reply the room handed on (B145) or a named ask (B143): no task of its own, no joining */ }
        else if (group) fanOut(ctx, group, t, `stt:${ev.item_id || bus.turn.id}`);
        else if (each) fanOut(ctx, each.map((x) => x.to), t, `stt:${ev.item_id || bus.turn.id}`, { parts: Object.fromEntries(each.map((x) => [x.to, x.part])) });
        else if (direct) {
          if (latest && direct.to !== host(ctx.config).id) notYours(ctx, `${ctx.names.human} asked ${ctx.nameOf(direct.to)}`); // B143
          ctx.tasks.create({ ask: direct.ask, to: direct.to, expects: { kind: 'other' }, addressedTurn: `stt:${ev.item_id || bus.turn.id}` }, human).catch((e) => bus.emit('system', 'ERROR', `direct handoff: ${e.message}`));
        }
        // the rest of an ask to an agent, after a pause, with no name in it: it joins that task (B131: during a tour, only
        // the rest of the ask of the agent he was talking to, other than the presenter: the tour says so, 'joins')
        else if (ctx.tasks && ctx.live() && !turn.control && !turn.cancelled && (!('tour' in turn) || turn.tour === 'joins')) ctx.tasks.goOn(t, ctx.turns.starts?.get(ev.item_id), { late: !!ctx.turns.latest && ev.item_id !== ctx.turns.latest }).catch((e) => bus.emit('system', 'ERROR', `joining the last ask: ${e.message}`));
        ctx.turnItem = null;
        if (!turn.control && !turn.cancelled && !progress) ctx.holding?.onTurn(t); // B44, B55, B132: an agent owns it and nobody speaks for 5 s: its doing note
        if (!turn.control && !turn.cancelled && ctx.live()) openingAfterCheck(ctx, t, { addressed: directTo || addressee || null }); // B132: the opening follows the mic check unprompted
        const state = !turn.control && !turn.cancelled ? ctx.thinHost?.snapshot() : null; // the room as the thin brain sees it, before this turn joins it
        const sttEv = bus.emit(human, 'STT', t, { span: bus.span(`${bus.turn.id}-stt`), data: { item_id: ev.item_id, text: t, time: rec.time, name: rec.name, usage: ev.usage, ...(stt ? { cost_usd: round(stt.cost) } : {}) } });
        // v1.8: the thin host decides (shadow beside Conn, or live as the host); never awaited, never in the way
        if (state) ctx.thinHost.onTurn({ text: t, item_id: ev.item_id, seq: sttEv.seq, state });
        else if (turn.stop && !turn.late) ctx.thinHost?.supersede?.(sttEv.seq); // B124: nothing decided before the stop is said
        // v1.15 (B37): the agenda keeper reads the same turn (its own word filter first; never awaited)
        if (state) ctx.agendaKeeper?.onTurn({ text: t, item_id: ev.item_id, seq: sttEv.seq, lines: state.last_lines });
        break;
      }
      case 'response.output_audio_transcript.done': case 'response.audio_transcript.done': {
        const t = String(ev.transcript || '').trim(); if (!t) break;
        const name = ctx.nameOf(vid);
        const rec = ctx.transcribe(name, t, ev.item_id);
        ctx.lastSay = { text: t, at: Date.now() };
        // B153: a host reply he heard ends a dictation (from its first sound); one muted or stopped unheard does not
        if (!(ev.response_id && preempted.has(ev.response_id))) noteHeard(ctx, rt.audioAt && Date.now() - rt.audioAt < 120_000 ? rt.audioAt : Date.now());
        bus.emit(vid, 'SAY', t, { span: bus.span(`${bus.turn.id}-say-${ev.item_id || ''}`), data: { item_id: ev.item_id, response_id: ev.response_id, text: t, time: rec.time, name } });
        break;
      }
      case 'response.created':
        rt.responding = true; rt.respStart = Date.now(); rt.respId = ev.response?.id || null; rt.heard = false;
        bus.emit(vid, 'RT', 'response.created', { span: bus.span(`${bus.turn.id}-resp`), data: { response_id: ev.response?.id } });
        if (vid === host(ctx.config).id) onVoiceResponse(ctx, rt.respId); // gated: an agent holds the floor, a request waits, or quiet (v1.4)
        break;
      case 'response.done': {
        rt.responding = false;
        if (!rt.speaking) onVoiceAudio(ctx); // a text-only or cancelled reply: the floor may be free now
        const r = ev.response || {}; const c = ctx.state.counters;
        let cost = 0;
        const model = r.model || rt.models?.[vid] || member(ctx.config, vid)?.model; // B213: the model that made it, not today's config
        if (r.usage) {
          const u = costOf(r.usage, model); cost = u.cost;
          c.responses += 1; c.input_tokens += r.usage.input_tokens || 0; c.output_tokens += r.usage.output_tokens || 0;
          c.audio_in_tokens += u.audioIn; c.audio_out_tokens += u.audioOut; c.text_in_tokens += u.textIn; c.text_out_tokens += u.textOut;
          c.cached_tokens += u.cached; c.cost_usd = Math.round((c.cost_usd + cost) * 1e5) / 1e5; ctx.saveState();
        }
        const ms = rt.respStart ? Date.now() - rt.respStart : 0;
        if (r.status === 'cancelled' && !preempted.has(r.id)) {
          if (rt.heard || r.id !== rt.respId) bus.emit(vid, 'BARGE', 'response cancelled', { data: { response_id: r.id, status_details: r.status_details } });
          else bus.emit(vid, 'RT', 'response dropped before a word played', { data: { response_id: r.id, unheard: true, status_details: r.status_details } });
        }
        bus.emit(vid, 'RT', `response.done ${r.status || ''} ${r.usage?.total_tokens ?? 0} tok ~$${cost.toFixed(4)} (total ~$${c.cost_usd.toFixed(3)})`,
          { dur: ms ? `${ms}ms` : undefined, span: { ...bus.span(`${bus.turn.id}-resp`), end: Date.now() - bus.turn.t0 }, data: { response_id: r.id, status: r.status, usage: r.usage, cost_usd: cost, ...(model ? { model } : {}), totals: { ...c } } });
        break;
      }
      case 'conn.stt': { // B213: what the ears cost while transcription is off (no transcript, still billed)
        if (!ev.usage) break;
        const model = ctx.hostEars || thinTurnModel(ctx.config); const stt = transcribeCost(model, ev.usage);
        if (stt.cost || stt.seconds) { // S23 review: on the ledger as usage only (no transcript), so the paid total has it
          addCost(ctx.state.counters, 'transcription', stt); ctx.saveState();
          bus.emit('system', 'RT', 'transcription billed (the ears, transcription off)', { data: { item_id: ev.item_id, stt: true, usage: ev.usage, cost_usd: round(stt.cost), model } });
        }
        break;
      }
      case 'conn.usage': { // B213: what a cut Gemini reply cost, reported once Gemini says, on its own response id
        const u0 = ev.usage; if (!u0) break;
        const c = ctx.state.counters; const model = ev.model || rt.models?.[vid] || member(ctx.config, vid)?.model;
        const u = costOf(u0, model);
        c.input_tokens += u0.input_tokens || 0; c.output_tokens += u0.output_tokens || 0;
        c.audio_in_tokens += u.audioIn; c.audio_out_tokens += u.audioOut; c.text_in_tokens += u.textIn; c.text_out_tokens += u.textOut;
        c.cached_tokens += u.cached; c.cost_usd = Math.round((c.cost_usd + u.cost) * 1e5) / 1e5; ctx.saveState();
        bus.emit(vid, 'RT', `usage of a cut reply ${u0.total_tokens ?? 0} tok ~$${u.cost.toFixed(4)} (total ~$${c.cost_usd.toFixed(3)})`, { data: { response_id: ev.response_id, status: 'cancelled', usage: u0, cost_usd: u.cost, model, late_usage: true, totals: { ...c } } });
        break;
      }
      case 'output_audio_buffer.started': rt.speaking = true; rt.heard = true; rt.audioAt = Date.now(); bus.emit(vid, 'RT', 'audio started', ev.response_id ? { data: { response_id: ev.response_id } } : {}); break; // (B191 review: which reply, for the scorecard)
      case 'output_audio_buffer.stopped': rt.speaking = false; bus.emit(vid, 'RT', 'audio stopped'); onVoiceAudio(ctx); break;
      case 'output_audio_buffer.cleared': rt.speaking = false; bus.emit(vid, 'BARGE', 'audio cleared'); onVoiceAudio(ctx); break;
      case 'error':
        if (benignError(ev.error)) { rt.benign = (rt.benign || 0) + 1; bus.emit(vid, 'RT', 'cancel not needed: the response had already ended', { data: { benign: true, code: ev.error.code } }); break; }
        // B124: a retried inject whose first create had landed (the app counts it delivered, and says so): nothing went wrong
        if (ev.error?.code === 'item_create_duplicate_item_id') { bus.emit(vid, 'RT', 'an injected item was sent twice; the first had landed, so it counts as delivered', { data: { benign: true, code: ev.error.code } }); break; }
        bus.emit('system', 'ERROR', `realtime: ${ev.error?.message || JSON.stringify(ev).slice(0, 300)}`, { data: ev.error || ev }); break;
      case 'conn.quiet': // B143: a turn the host gives no reply (for another agent, praise only), or a screen change that is its own answer
        bus.emit(vid, 'RT', ev.why === 'view' ? `the screen changed (${oneLine(String(ev.said || ''), 60)}): that is the answer, ${ctx.nameOf(vid)} says nothing more (B143)`
          : `${ctx.nameOf(vid)} says nothing to ${ctx.names.human}'s turn: ${ev.why === 'ack' ? 'praise or thanks, nothing to answer' : ev.why === 'server' ? `the room routed it (${oneLine(String(ev.said || ''), 60)})` : 'it names another agent, not the host'} (B143)`,
        { data: { quiet: ev.why, item_id: ev.item_id, said: String(ev.said || '').slice(0, 120) } });
        break;
      case 'conn.duck': { // B173: a sound began over the host's voice (B223: or an agent's clip, `who`): ducked, then cut by words or let go
        const whom = ctx.nameOf(ev.who || vid); const b = ev.who ? 'B223' : 'B173';
        bus.emit(vid, 'RT', ev.state === 'on' ? `${ctx.names.human}'s sound began over ${whom}: ducked, cut once it is words or a run of voice (${b}, B235)`
          : ev.state === 'hold' ? `${whom} held, silent where it stood: ${ctx.names.human}'s voice went on ${ev.after_ms ?? '?'} ms (S21 B298); words cut it, no words let it go on` // S21 B298
          : ev.state === 'cut' ? `${whom} cut: ${ctx.names.human}'s sound was speech (${ev.why || 'words'}), ${ev.after_ms ?? '?'} ms after it began${ev.fade_ms ? `, faded out over ${ev.fade_ms} ms` : ev.fade_ms === 0 ? ', cleared at once' : ''} (${b})`
          : `no words in ${ctx.names.human}'s sound: ${whom} went on at full volume (${b})`, { data: { duck: ev.state, item_id: ev.item_id, after_ms: ev.after_ms, why: ev.why, ...(Number.isFinite(ev.run_ms) ? { run_ms: ev.run_ms } : {}), ...(Number.isFinite(ev.voiced_ms) ? { voiced_ms: ev.voiced_ms } : {}), ...(ev.who ? { who: ev.who, fade_ms: ev.fade_ms } : {}) } });
        break;
      }
      case 'conn.renew': // B277: a Gemini Live session renewed whole before its maximum duration (about 9 to 12 min), at a quiet moment
        bus.emit(vid, 'RT', `${ctx.nameOf(vid)}: Gemini Live session renewed before its maximum duration (${oneLine(String(ev.why || ''), 120)}) (B277)`, { data: { renew: true, why: String(ev.why || '').slice(0, 200) } });
        break;
      case 'conn.carried': // B220: the host's own part of a turn that went to another agent first, asked for now the floor is back
        bus.emit(vid, 'RT', `the floor is back: ${ctx.nameOf(vid)} answers its part of ${ctx.names.human}'s turn ("${oneLine(String(ev.said || ''), 80)}") (B220)`,
          { data: { carried: true, item_id: ev.item_id, said: String(ev.said || '').slice(0, 120) } });
        break;
      case 'conn.rest': // B172: a screen change that was only part of the ask: the rest is asked for
        bus.emit(vid, 'RT', `the screen changed (${oneLine(String(ev.said || ''), 60)}), and ${ctx.names.human}'s ask has more: ${[ev.acts ? `${ev.acts} more change${ev.acts > 1 ? 's' : ''}` : '', ev.talk ? 'words owed' : ''].filter(Boolean).join(' and ')}; ${ctx.nameOf(vid)} is asked for the rest (B172)`,
          { data: { rest: true, acts: ev.acts, talk: !!ev.talk } });
        break;
      case 'conn.opener': // B143: the opener hold let go; after_audio_ms: how long after its first audio was sent (null: before)
        bus.emit(vid, 'RT', `opener let go (${ev.why})${ev.after_audio_ms == null ? ' before its audio' : ` ${ev.after_audio_ms} ms after its audio began`}`, { data: { opener: true, response_id: ev.response_id, why: ev.why, after_audio_ms: ev.after_audio_ms ?? null } });
        break;
      case 'conn.stall': bus.emit(vid, 'STALL', `no response ${ev.after_ms || ''}ms after ${ctx.names.human}'s turn; the app asked for one`); break;
      // S24 B319: a reply to his clear ask that came out empty, or that a noise cut unheard, made again once
      case 'conn.retry': bus.emit(vid, 'RT', `${ctx.nameOf(vid)}'s reply ${ev.why === 'empty' ? 'came out empty' : 'was cut by a sound with no words before anyone heard it'}: asked once more, with ${ctx.names.human}'s words (S24 B319)`, { data: { retry: ev.why === 'empty' ? 'empty' : 'cut', kind: ev.kind || null, item_id: ev.item_id || null } }); break;
      // the app's own telemetry (contract v1.2)
      case 'conn.preempt': // a reply nobody heard yet was replaced so it can use a steer or whisper that just landed
        if (!ev.response_id) break;
        preempted.add(ev.response_id); if (preempted.size > 500) preempted.delete(preempted.values().next().value);
        bus.emit(vid, 'PREEMPT', ev.why === 'filler' ? `${ctx.nameOf(vid)}'s reply opened with filler${ev.said ? ` ("${oneLine(String(ev.said), 80)}")` : ''}: muted; a tool it calls still runs, words alone are asked again (B14)`
          : ev.why === 'readback' ? `${ctx.nameOf(vid)}'s reply opened by restating ${ctx.names.human}'s turn${ev.said ? ` ("${oneLine(String(ev.said), 80)}")` : ''}: muted; a tool it calls still runs, words alone are asked again (B82, B115)`
          : ev.why === 'meta' ? `${ctx.nameOf(vid)}'s reply talked about its own silence or role${ev.said ? ` ("${oneLine(String(ev.said), 80)}")` : ''}: muted, and never asked again (B132)`
          : ev.why === 'cant' ? `${ctx.nameOf(vid)}'s reply said it cannot do it${ev.said ? ` ("${oneLine(String(ev.said), 80)}")` : ''}: muted; asked again to hand it to ${ctx.names.director} silently (B157)`
          : ev.why === 'muted' ? `${ctx.nameOf(vid)}'s reply said ${ctx.names.human} is muted while he is not${ev.said ? ` ("${oneLine(String(ev.said), 80)}")` : ''}: muted; asked again (B124)`
          : ev.why === 'ack' ? `${ctx.nameOf(vid)}'s reply was only an acknowledgement${ev.said ? ` ("${oneLine(String(ev.said), 80)}")` : ''}: muted; asked again only if it went on (B143)`
          : ev.why === 'rest' ? `${ctx.nameOf(vid)}'s words while it does the rest of ${ctx.names.human}'s ask${ev.said ? ` ("${oneLine(String(ev.said), 80)}")` : ''}: not said, its tool calls run (B172)`
          : ev.why === 'others' ? `${ctx.nameOf(vid)}'s reply was stopped before anyone heard it${ev.said ? ` ("${oneLine(String(ev.said), 80)}")` : ''}: ${ctx.names.human}'s turn was for another agent, so it says nothing (B143)`
          : `${ctx.nameOf(vid)}'s reply was stopped before anyone heard it, ${ev.why === 'hold' ? 'to wait for the steer' : `to use the ${ev.why === 'whisper' ? 'whisper' : 'steer'}`}`, { data: { response_id: ev.response_id, why: ev.why, inject: ev.inject, ...(ev.said ? { said: String(ev.said).slice(0, 120) } : {}) } });
        break;
      case 'conn.filler': bus.emit(vid, 'RT', `the muted reply ended: ${ev.outcome === 'tool' ? 'its tool call runs' : ev.outcome === 'human' ? `${ctx.names.human} is talking, the next reply answers` : ev.outcome === 'meta' ? 'a line about itself, so nothing is said (B132)' : 'words alone, so it is asked again'}`, { data: { filler: true, outcome: ev.outcome } }); break;
      case 'conn.turn': { // B96: how each human turn ended, so the waits can be tuned from the log
        const secs = (ms) => `${Math.round((Number(ms) || 0) / 100) / 10} s`;
        const d = { item_id: ev.item_id, verdict: ev.verdict, why: ev.why, words: ev.words, by: ev.by, turn_ms: ev.turn_ms, judged_ms: ev.judged_ms, ...(ev.said ? { said: String(ev.said).slice(0, 2000) } : {}) };
        if (ev.verdict === 'stop') { bus.emit(human, 'RT', `${ctx.names.human} said stop: every voice stopped at once, the queued lines dropped (B124)`, { data: { turn_stop: true, item_id: ev.item_id } }); break; }
        if (ev.verdict === 'cut') { bus.emit(human, 'RT', `the agent speaking is cut by: "${oneLine(String(ev.said || ''), 120) || 'a voice (no captions)'}"`, { data: { turn_cut: true, item_id: ev.item_id, said: String(ev.said || '').slice(0, 600), line: String(ev.line || '').slice(0, 600) } }); break; }
        // B263: a short turn that was a line just said, misheard (the guard in the app's scheduler): its own ECHO line
        if (ev.verdict === 'echo' && ev.why === 'short') { bus.emit(human, 'ECHO', `not ${ctx.names.human}: "${oneLine(String(ev.said || ''), 80)}" is the line just said ("${oneLine(String(ev.line || ''), 80)}") coming back through the speakers, ${secs(ev.gap_ms)} after it ended: dropped (B263)`, { data: { echo: true, short: true, ...d, line: String(ev.line || '').slice(0, 600), gap_ms: ev.gap_ms ?? null } }); break; }
        bus.emit(human, 'RT', ev.verdict === 'echo' ? `not ${ctx.names.human}: an agent's own line came back through the speakers ("${oneLine(String(ev.said || ''), 80)}")`
          : `turn ${ev.verdict === 'reply' ? 'taken' : 'dropped, nobody spoke'}: ${oneLine(String(ev.why || ''), 60)}, closed by the ${ev.by === 'app' ? 'app' : 'detector'} after ${secs(ev.turn_ms)}, judged in ${secs(ev.judged_ms)}`, { data: { turn_end: true, ...d } });
        break;
      }
      case 'conn.preempt_audio': bus.emit(vid, 'PREEMPT', 'audio of the stopped reply had started: cleared', { data: { audio: true } }); break;
      // B186: a steer with respond "no" that did not replace a reply is silent context, parked until the voice's next
      // reply: it says so ("parked"), never "landed" as if acted on
      case 'conn.steer': { const parked = !ev.whisper && (ev.respond || 'no') === 'no' && ev.how !== 'preempted'; bus.emit(vid, 'RT', `${ev.whisper ? 'whisper' : 'steer'} ${parked ? 'parked' : 'landed'}: ${ev.how}${parked ? ' (silent context until the next reply)' : ''}`, { data: { steer: true, inject: ev.inject, how: ev.how, whisper: !!ev.whisper, respond: ev.respond, ...(parked ? { parked: true } : {}) } }); break; }
      case 'conn.hold': bus.emit(vid, 'HOLD', ev.state === 'late' ? `too late to hold: ${ctx.nameOf(vid)} is already speaking; the steer shapes the next reply` : ev.state === 'on' ? `${ctx.nameOf(vid)}'s next reply waits for a steer (up to ${Math.round((ev.ms || 0) / 100) / 10} s)` : `hold over (${ev.why === 'steer' ? 'the steer landed' : 'no steer came'}) after ${ev.waited_ms ?? '?'} ms`, { data: { state: ev.state, ms: ev.ms, why: ev.why, waited_ms: ev.waited_ms } }); break;
      case 'conn.partial': { // a long turn, its words so far (live captions): for the director's eyes only, never a transcript
        const t = oneLine(String(ev.text || ''), 1500);
        if (!t || !ctx.humanTalkingAt) break; // the turn is over: its final transcript says it better
        const s = Math.round((Number(ev.ms) || Date.now() - ctx.humanTalkingAt) / 1000);
        bus.emit(human, 'PARTIAL', `(partial, ${ctx.names.human} is still talking, ${s} s so far) ... ${t} ...`, { data: { partial: true, item_id: ev.item_id, text: t, ms: ev.ms } });
        break;
      }
      case 'conn.clip': { // an aloud line: its audio started, played out, was cut off, or never played
        if (!ev.url || !CLIP_STATUS.includes(ev.status)) break;
        const c = clipOf(bus, ev.url);
        const resumed = ev.status === 'started' && ev.resumed === true && !c.resumed; // B93: a noise cut it, it goes on
        if (c.final && !(resumed && c.final.data.status === 'cut')) break; // a clip has one fate (a tab that lost control may report it again)
        const who = c.said?.src || ctx.directorId || 'system'; // the speaker: whoever's room.say made the clip
        const reason = ev.status === 'dropped' && ['replaced', 'stale', 'overtaken'].includes(ev.reason) ? ev.reason : null;
        const text = resumed ? 'picked up again: the cut brought no words' : ev.status === 'started' ? 'started' : ev.status === 'played' ? 'played' : ev.status === 'cut' ? `cut off after ${Math.round((ev.heard_ms || 0) / 100) / 10} s` : reason === 'replaced' ? 'not played: replaced by a newer line' : reason === 'stale' ? 'not played: waited too long'
          : reason === 'overtaken' ? `not played: ${ctx.names.human} has moved on since (it is in the chat; say it again if it still matters)` : 'not played';
        // started carries the line itself: observer tabs caption it then, never on VOICE alone (the clip may not play)
        bus.emit(who, 'CLIP', text, { data: { url: ev.url, status: ev.status, heard_ms: ev.heard_ms, ...(reason ? { reason } : {}), ...(resumed ? { resumed: true } : {}), ...(ev.status === 'started' && c.said ? { text: String(c.said.text || '') } : {}) } });
        // B88: an answer he asked for is done once he heard it; one nobody heard is said again when the room is free, and
        // one he stopped is over. Told apart by the id on the line (floor.mjs). A tour's lines are the tour's to play again.
        const line0 = c.said && !c.said.data?.ack ? String(c.said.text || '') : '';
        const touring = !!ctx.walk?.running?.() && ctx.walk.state()?.by === who;
        if (resumed) { if (c.said && !c.said.data?.ack) ctx.liveClips?.set(ev.url, { who, id: c.said.data?.answers || null, at: Date.now() }); lineResumed(ctx, c.said?.data?.answers, ev.url); }
        if (ev.status === 'started' && ctx.liveClips?.has(ev.url)) ctx.liveClips.get(ev.url).started = true;
        const broke = brokenClip(ctx, ev.url); // its audio failed partway: the whole line is in the chat (actions.mjs, brokeOff)
        if (broke) answerHeard(ctx, c.said?.data?.answers);
        const end = broke || ev.status === 'started' || (touring && ev.status !== 'played') ? null : answerFate(ctx, { id: c.said?.data?.answers, url: ev.url, status: ev.status, heard_ms: Number(ev.heard_ms ?? 0), reason, text: line0 });
        if (end === 'again') { (ctx.clipAgain ??= new Set()).add(ev.url); if (ctx.clipAgain.size > 100) ctx.clipAgain.delete(ctx.clipAgain.values().next().value); } // whoever waits on it knows (directives.mjs)
        if (ev.status !== 'started') onClipFate(ctx, ev.url, ev.status, Number(ev.heard_ms ?? 0)); // a one-line stick goes back when its line is done (v1.4)
        if (end === 'stopped' && line0) { ctx.chatPost?.({ who, text: `${line0}\n\n_(stopped before it was heard)_`, via: 'chat' }); break; }
        if (end === 'again' || end === 'other') break; // still coming: no "not said" in the chat
        // v1.4: a line the floor never reached is not lost. Stale: it goes to the chat, marked; either way the voices,
        // told at issue time that it was said aloud, learn it was not
        if (reason && c.said?.text) {
          const line = String(c.said.text);
          const ack = c.said.data?.ack;
          if (reason !== 'replaced' && !ack && ctx.chatPost) ctx.chatPost({ who, text: `${line}\n\n_(not said aloud: ${reason === 'stale' ? 'it waited too long for the floor' : 'the conversation moved on'})_`, via: 'chat' });
          if (ctx.inject && ctx.sysItem) ctx.inject(ctx.sysItem(`[NOT SAID ALOUD] ${ctx.nameOf(who)}'s line was never played (${reason === 'replaced' ? 'a newer line replaced it' : `${reason === 'stale' ? 'it waited too long' : 'the conversation had moved on'}${ack ? '' : '; it is in the chat'}`}): ${line}`), 'no', { to: 'all' });
        }
        break;
      }
      case 'rate_limits.updated': ctx.state.rate_limits = ev.rate_limits; ctx.saveState(); break;
      default: break;
    }
  }
  return { onEvent, rt };
}
