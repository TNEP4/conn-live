// The one action registry. Everything anyone can do in the room is an action here, with a JSON Schema, who may
// call it, its voice tool name(s) if any, and a handler. It is exposed as REST (POST /api/do/:name), the CLI
// (`conn-live do`), MCP (`conn-live mcp`) and realtime voice tools, all generated from this list.
//
//   who: kinds of participant allowed: 'human' | 'voice' | 'agent' (the director and roster agents)
//   voice: [{ name, description?, schema?, map?(voiceArgs) -> args, host? }]   readonly: no state change
//   live: refused once the room is ending or ended    control: false = an observer tab may call it (no lease needed)
//   redact(out): what the event log keeps of the result (a pairing secret never reaches events.jsonl)
import { setRoom, maySetMode } from './room-mode.mjs';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { probeFramable, framableFrom } from './probe.mjs';
import { check } from './schema.mjs';
import { hostReach, safeFetch } from './safe-fetch.mjs';
import { pageAddress, siteIn, siteLabel, knownUnframable, unreachableWhy, respellSite, refusedWhy, framableAlternative, lettersSaid } from './page-open.mjs';
import { parseCast } from './memory.mjs';
import { buildConfig, loadRole, member, host, isObj, migrate, defaults, idOf, listenError } from './config.mjs';
import { STATUSES } from './agenda.mjs';
import { PRESETS, PANEL_TABS, CAPTION_MODES, CLOSABLE, closeList, closesAsked } from './view.mjs';
import { setUi, uiOf, THEMES } from './ui.mjs';
import { setArchived, archivedOf, unarchiveShown, isArchived } from './archive.mjs';
import { searchFiles, readFile } from './files.mjs';
import { slugify, validName, urlLabel, whiteboardFor, makeBlankBoard, isLocalUrl } from './artifacts.mjs';
import { addBoardSection, focusBoard, clearBoard, boardWarnings, SECTION_SCHEMA } from './board-actions.mjs';
import { namedColor } from './orb-colors.mjs';
import * as providers from './providers.mjs';
import { ttsCost, ttsProvider } from './prices.mjs';
import { castVoiceOf } from './voice-match.mjs';
import { startClip, copyClip, clipName, growing, brokenClip } from './clips.mjs';
import { err } from './store.mjs';
import { isPage } from './pages.mjs';
import { outline, annotate, within } from './page-parts.mjs';
import { instructions, splitInstructions, maxOutputOf, vocabFor, vocabOf, clipOf } from './realtime.mjs';
import { TASK_KINDS, requestOf, askedEach, MERGE_MS } from './tasks.mjs';
import { resolveLink, pageTitle, UNRESOLVED } from './links.mjs';
import { AGENT_MCP } from './runtimes.mjs';
import { addNote, takeNotes, PRESETS as AGENT_PRESETS, addAgent, removeAgent, engines, agentJob, landResult, namedAgent, grantWrite, writeRoots, writeBases, WRITE_RUNTIMES, roomNames, SOURCES_RULE } from './named-agents.mjs';
import { cleanVerbatim } from './record.mjs';
import { capabilityFact } from './capability.mjs';
import { reopenRoom } from './reopen.mjs';
import { OPENING_PLANS, openingPlan, openingShortOf } from './opening.mjs';
import { readHistory, historyFile, syncHistory } from './history.mjs';
import { setFlag, flagJobLine } from './flags.mjs';
import { speechShape, capSpoken, splitSpoken, spokenMs, SPOKEN, stripTags } from './speech.mjs';
import { setLimit, clearLimit, limitedNow, cannotAnswer } from './limits.mjs';
import { parseDirectives, noteProblems, answerPlan, playDirectives, askedToSee, spokenLines, validateDirectives, agentGuide } from './directives.mjs';
import { actionSteer } from './diagnose.mjs';
import { directorAway, directorHere, awayFloor, checkPresence, markAgentSeen, onAgentSeen } from './presence.mjs';
import { recheckHeld } from './held-lines.mjs';
import { AGREE, closingItem, ungrounded, confirmsReadBack } from './agenda-keeper.mjs';
import { oneLine } from './bus.mjs';
import { redactSecrets, KEY_REMOVED_NOTE } from './keys-redact.mjs';
import { asksStage } from './walkthrough.mjs';
import { tourFocusWarnings } from './tour-focus.mjs';
import { everyAgentAsk, fanOut, screenOnly, addressesAgent, asksSomething, waitHumanTurn, yieldRetry, replaceLines, onHumanTurn, turnFor, presenterPaused, recentHumanTurns, dictation, addressedRecently, ADDRESSED_MS, REQUEST_STALE_MS, participantOf, canHoldFloor, giveFloor, releaseFloor, finishFloor, requestFloor, withdrawRequest, floorState, onClipIssued, onClipWhole, setQuiet, isQuiet, quietHeld, tellHost, othersThan, sessionOffline, owed, nextAnswer, answerHeard, recentAddressee, steerToAddressee, turnTarget, noteTurnTarget, answeredFloor, roomPaused, waitPause, heldByRecording, tourOf, waitsForTour } from './floor.mjs';

// ---------- schema helpers + a small validator (the subset the registry uses) ----------
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const int = (description, extra = {}) => ({ type: 'integer', description, ...extra });
const bool = (description) => ({ type: 'boolean', description });
const oneOf = (values, description) => ({ type: 'string', enum: values, description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const REASON = str('Short, shown to the human, e.g. "showing the draft"', { maxLength: 200 });
// B99, on a page (.html): the part pointed at fills the screen, and the size of the text
const AIM = { zoom: bool('On a page (.html): true makes the highlighted part fill the screen, false goes back to the whole page'), text: oneOf(['bigger', 'smaller', 'normal'], 'On a page (.html): the text size') };
const REV = int('The rev you based this change on; 409 if the view has moved on (required from the app)');
const AGENDA_REV = int('The agenda rev you based this change on; 409 if it has moved on', { minimum: 0 });
// B53: the dropdown shows an item's title on one line and at most one line of its detail (or outcome)
const AGENDA_TITLE = str('A short title, a few words ("Build split"); the dropdown shows it on one line', { maxLength: 96 });
const AGENDA_DETAIL = str('The rest of the item in one or two sentences, shown under the title on one line ("more" opens it)', { maxLength: 400 });

export { check }; // moved to schema.mjs (S18: the room block checks a section against the same schema)
const TEXT = (d, max = 20000) => str(d, { minLength: 1, maxLength: max });

// ---------- shared helpers ----------
const ALL = ['human', 'voice', 'agent'];
const kindOf = (ctx, id) => member(ctx.config, id)?.kind;
const voiceRespondFor = (ctx, by) => (kindOf(ctx, by) === 'human' ? 'when_idle' : 'no');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** B165 (16 Dec, the quick test): the notes of a voice's hand-off already said "Say nothing (the task shows on screen)",
 *  and the app still asked for a reply after the call, so Conn said "All set. I've asked Alpha and Codex..." and "Watching
 *  for those bubbles now". A hand-off the room took (its task shows on screen) is `no_reply`: the app asks no line after
 *  it (app scheduler.ts quietTool). Never one whose result says `reply_required` (tasks.create: the agent is offline, or
 *  at its model limit): that note is for the human. */
export const QUIET_ROUTES = new Set(['live', 'agent', 'job', 'merged', 'remote', 'checking']);
export const quietRoute = (call, r) => (call?.kind === 'voice' && r && QUIET_ROUTES.has(r.routed) && !r.reply_required ? { ...r, no_reply: true } : r);
const END_INTENT = /\b(?:end (?:the |this )?(?:session|call|room|it)|let'?s end|hang up|we'?re (?:all )?done(?: here| for (?:today|now))?\s*[.!]?\s*$|that'?s all(?: for (?:today|now))?|stop (?:here|now|the (?:session|call))|good ?bye|wrap (?:it|this) up|yes,? end)(?=\W|$)/i;
const SHOW_ASK = /\b(show|open|pull up|bring up|put (it|that|them) up|go (back )?to|switch to|look at|let me see|can i see|close|hide|focus|full ?screen|maximi[sz]e|minimi[sz]e|zoom)\b/i;
const END_NEGATED = /\b(do ?n[o']t|not|never|no need to|without)\b[^.!?]{0,20}\b(end|stop|hang|wrap|done)/i;
const AFFIRM = /^\s*(yes|yeah|yep|yup|sure|ok(ay)?|please( do)?|go ahead|do it|let'?s do that)\b[\s\w,.!]{0,24}$/i;
const ASKED_END = /(\b(end|wrap( it)? up|stop|finish|close)\b[^?]{0,40}\b(call|session|room|here|today|for now|there)\b[^?]*\?|\bcall it a day\b[^?]*\?)/i;
// The voice may end the room only on the human's explicit, current request (dogfood #39): the End button (an intent the
// app records), an unnegated "let's end" in their last turn, or a plain yes right after the voice asked whether to end.
/** B225 (17 Dec, Test 4, 12:20:11): the director's room.end ran while the human was mid-sentence; they heard the room close
 *  on them ("they thought Conn closed the session"). As B208 holds a say: an end from anyone but the human waits for his
 *  turn to end (and the grace after it), at most END_HOLD_MAX_MS, then ends anyway; his own End never waits.
 *  -> null, or { held_ms, held } for the result */
export const END_HOLD_MAX_MS = 6_000;
async function holdEnd(ctx, call) {
  if (call.by === ctx.humanId || ctx.state.status !== 'active') return null;
  // review: his End button with a connected host comes back as the voice's end_session (room.end_intent, then the
  // goodbye): it is his own End, never held
  if (call.channel === 'voice' && ctx.endIntentAt && Date.now() - ctx.endIntentAt < 60_000) return null;
  const h = await waitHumanTurn(ctx, { maxMs: ctx.endHoldMaxMs ?? END_HOLD_MAX_MS });
  if (!(h.held_ms > 0)) return null;
  const held = `held ${(h.held_ms / 1000).toFixed(1)} s: ${ctx.names.human} was talking${h.talking ? ' (still talking at the cap: the room ends)' : ''}`;
  ctx.bus.emit(call.by, 'SPEECH', `the end of the room ${held} (B225)`, { data: { held_ms: h.held_ms, talking: h.talking, end: true } });
  return { held_ms: h.held_ms, held };
}

export function endAllowed(ctx) {
  const now = Date.now();
  if (ctx.endIntentAt && now - ctx.endIntentAt < 60_000) return true;
  const h = ctx.lastHuman;
  if (!h || now - h.at > 90_000) return false;
  if (END_INTENT.test(h.text) && !END_NEGATED.test(h.text)) return true;
  const said = ctx.lastSay;
  return AFFIRM.test(h.text) && !!said && said.at < h.at && h.at - said.at < 120_000 && ASKED_END.test(said.text);
}
// The voice's choices card waits until it has heard the human on this question (dogfood #13, contract v1.2): their own
// ask for options or "I'm stuck" opens it at once; a half-finished thought never does; otherwise two turns on the
// current agenda item, or one that states what they are after.
const OPTIONS_ASK = /\b(options?|choices|alternatives|frames?|framings?|angles|ways? (?:of|to) (?:see|seeing|frame|framing|look|looking|think|thinking|approach|approaching)|pick from|menu)\b/i;
const STUCK = /\b(i'?m stuck|i am stuck|i'?m not sure|i don'?t know|no idea|drawing a blank|help me (?:think|frame|decide|choose)|where (?:do|should) i (?:start|begin))\b/i;
const GOAL = /\b(i want|i'?d like|i need|my goal|the goal|i'?m trying to|i am trying to|what i'?m after|i have to decide|help me)\b/i;
const TRAILING = /(?:,|\.\.\.|…|\b(?:and|but|so|or|like|well|because|um|uh|the|a|to|of|that|then))\s*$/i;
export const CHOICES_MIN_TURNS = 2;
export function choicesAllowed(ctx, now = Date.now()) {
  // without transcription the server never hears the turns: the persona rule is the only guard
  if (ctx.config?.transcription?.enabled === false) return { ok: true, why: 'unheard' };
  const t = ctx.turns; const last = t?.last;
  const recent = !!last && now - last.at < 90_000;
  // an ask opens one card (the next question needs its own ask or its own turns)
  if (recent && last.at !== t.askUsed && (OPTIONS_ASK.test(last.text) || STUCK.test(last.text))) return { ok: true, why: 'asked' };
  if (recent && TRAILING.test(last.text.trim())) return { ok: false, why: 'mid-thought' };
  if ((t?.onTopic || 0) >= CHOICES_MIN_TURNS) return { ok: true, why: 'heard' };
  if ((t?.onTopic || 0) >= 1 && recent && GOAL.test(last.text)) return { ok: true, why: 'goal' };
  return { ok: false, why: 'listen' };
}
// a tool call can race the transcript of the turn that caused it: wait for it briefly (the app also flushes first)
// S24 B328 (21 Dec, 13:09:11): a turn transcribed as nothing never updates turns.last, so close_item waited the full 2 s
// for words that were not coming: an empty transcript settles the wait too (realtime.mjs sets turns.emptyAt)
async function settleTranscript(ctx, ms = 2000) {
  const t = ctx.turns; if (!t?.speechStoppedAt || Date.now() - t.speechStoppedAt > 5000) return;
  const end = Date.now() + ms;
  // (S24 review 15: an empty transcript settles only the turn it is of, by item_id)
  const emptyOf = () => !!t.emptyAt && t.emptyAt >= t.speechStoppedAt && (!t.speechStoppedItem || !t.emptyItem || t.emptyItem === t.speechStoppedItem);
  while (Date.now() < end && !(t.last && t.last.at >= t.speechStoppedAt) && !emptyOf()) await new Promise((r) => setTimeout(r, 50));
}

export const mentions = (text, name) => !!name && new RegExp(`(^|[^\\w@])@${esc(name).replace(/\s+/g, '[\\s_-]?')}(?![\\w])`, 'i').test(text);
const RESEARCH = /\b(look\s?up|find|search|research|check|verify|confirm|dig|pull up|fetch|figure out|what(?:'s| is| are| was| were| did)|who|when|where|how (?:many|much|long|often)|compare|summari[sz]e)\b/i;

// set_view's artifact/panel (dogfood #22) -> view.set's one focus; both: the artifact is focused and the tab opened
// a typed panel is that tab (opened after the artifact, beside it); only the old shape, panel "files" with a doc
// name in highlight, still means the doc
function voiceView({ artifact, panel, ...rest }) {
  const out = { ...rest };
  if (rest.close !== undefined && panel !== undefined) out.loose_close = true; // B218: a voice's "close both" may name a tab to close
  if (artifact) out.focus = artifact;
  if (panel && !artifact && panel === 'files' && rest.highlight) out.focus = panel;
  else if (panel) out.panel = panel;
  return out;
}
function viewArgs(a) { const { reason, expected_rev, ...spec } = a; return { spec, opts: { reason, expected_rev } }; }
// S24 B320 (21 Dec, 13:10:38): "Conn, can you move to dark mode again?" became set_view preset "talk" (a layout that hid
// the board), and the human had to ask again. A host's preset in reply to words that ask for the theme and name no layout is
// the theme: applied as set_ui theme, and the layout is left alone.
const THEME_ASK = /\b(dark|night|light|day)[\s-]*(?:mode|theme)\b|\b(?:go|switch|move|turn|change|make (?:it|the (?:room|app|screen)))\s+(?:back\s+)?(?:to\s+)?(dark|light)\b/i;
export function themeAsked(text) {
  const m = THEME_ASK.exec(String(text || ''));
  if (!m) return null;
  const w = (m[1] || m[2] || '').toLowerCase();
  return w === 'dark' || w === 'night' ? 'dark' : 'light';
}
// S24 review 18 (actions.mjs:166-181): "Don't change dark mode, just make the board full screen" turned a focus preset
// into the dark theme and lost the board. A preset is read as the theme only when his words ask for the theme in so many
// words (a clause with no "don't", "keep", "never" before it) and ask for no layout (full screen, a split, a preset by
// name); the call's other view arguments (an artifact, a panel) still apply.
const THEME_NOT = /\b(?:don'?t|do not|doesn'?t|never|not|no|without|keep|leave|stay)\b/i;
const LAYOUT_ASK = /\b(?:full[\s-]?screen|layout|preset|split(?: screen| view)?|side by side|maximi[sz]e|(?:talk|work|focus|review) (?:mode|layout|view))\b/i;
/** the theme his words ask for, affirmatively and alone (no layout asked): 'dark', 'light' or null */
export function themeOnly(text) {
  const t = String(text || '').replace(/[‘’]/g, "'");
  if (LAYOUT_ASK.test(t)) return null;
  let theme = null;
  for (const c of t.split(/[.,;!?]+|\b(?:but|just|and then|then)\b/i)) {
    const m = THEME_ASK.exec(c);
    if (!m) continue;
    if (THEME_NOT.test(c.slice(0, m.index))) return null; // "don't change dark mode": the theme is not the ask
    theme = themeAsked(c);
  }
  return theme;
}
async function themeInstead(ctx, a, call) {
  if (!a?.preset || call.kind !== 'voice' || call.by !== host(ctx.config).id) return null;
  await settleTranscript(ctx, 1500);
  const words = ctx.lastHuman && Date.now() - ctx.lastHuman.at < 20_000 ? ctx.lastHuman.text : '';
  const theme = themeOnly(words);
  if (!theme || new RegExp(`\\b${a.preset}\\b`, 'i').test(words)) return null;
  const r = await setUi(ctx, { theme }, call);
  ctx.bus.emit(call.by, 'STEER', `set_view preset ${a.preset} read as the theme: ${ctx.names.human} asked for ${theme} mode (S24 B320)`, { data: { preset: a.preset, theme, words: oneLine(words, 160) } });
  // (review 18) the rest of the call is still his ask: an artifact or a panel opened with it applies as asked
  const { preset, reason, expected_rev, ...rest } = a;
  let v = null;
  if (Object.keys(rest).length) { try { v = await viewChange(ctx, rest, call, { reason, expected_rev }); } catch (e) { v = { error: e.message }; } }
  const viewNote = v ? (v.error ? ` The rest of the change failed: ${oneLine(v.error, 120)}.` : v.applied === false ? ` The rest of it: ${v.note || 'a suggestion on his screen'}` : ' The rest of the change is on screen too.') : '';
  return { ...(r && typeof r === 'object' ? r : {}), ...(v && !v.error ? { view: v.view, view_applied: v.applied !== false } : {}), ok: true, applied: true, theme, note: `${ctx.names.human} asked for ${theme} mode, the theme, not a layout: the theme is now ${theme} and the layout is unchanged.${viewNote} That is the answer: say nothing.` };
}
// S25 B332 (21 Dec, 15:54:13): "Nice, now empty the whiteboard." became set_view close stage with the board focused, a
// proposal that hid the board ("Clearing the board by reloading an empty state"). Clearing, emptying, wiping or erasing
// the board is board.clear: the host's view change on such words is read as that, and nothing on screen moves.
// S25 review P1 (actions.mjs:214-223): "Is the whiteboard empty? Open it so I can check" erased the board (the second form
// matched "whiteboard ... empty"), and any view change of the host's in the next 20 s was read as a clear. A clear is his
// affirmative ask: a clearing verb before the board, in a clause that is no question about it ("did you clear", "is it
// empty") and no condition ("if you clear"), or a request ("can you clear the board?"); never a negation.
export const CLEAR_BOARD_ASK = /\b(?:clear|empty|wipe|erase|clean|reset)\b(?:\s+(?:out|off|up))?\s+(?:the\s+|our\s+|this\s+|that\s+)?(?:white ?board|board|drawing|canvas)\b/i;
const CLEAR_NOT = /\b(?:don'?t|do not|never|not|no need to|without|stop)\b/i;
const CLEAR_NOT_ASKED = /\b(?:if|when|whether|once|until|unless|before|after|did|didn'?t|have|has|had|was|were|is|are)\b/i;
const CLEAR_REQUEST = /\b(?:can|could|would|will)\s+(?:you|we|someone|somebody|one of you)\b|\b(?:please|let'?s)\b/i;
export const clearsBoard = (text) => String(text || '').replace(/[‘’]/g, "'").split(/(?<=[.!?])\s+/).some((sentence) => {
  const m = CLEAR_BOARD_ASK.exec(sentence);
  if (!m) return false;
  const clause = sentence.slice(0, m.index).split(/[,;:]|\b(?:and|but|so|then)\b/i).at(-1);
  if (CLEAR_NOT.test(sentence)) return false;
  if (/\?\s*$/.test(sentence.trim()) && !CLEAR_REQUEST.test(clause)) return false; // a question about the board, no request
  return !CLEAR_NOT_ASKED.test(clause) || CLEAR_REQUEST.test(clause);
});
/** (review) the view change a clear may stand for: one about the board (it focuses a board, or closes the stage while a
 *  board is on it), nothing else on screen asked with it */
function boardViewCall(ctx, a) {
  if (!a || a.panel || a.preset || a.telemetry || a.beside !== undefined || a.highlight || a.captions !== undefined || a.captions_mode) return false;
  const isBoard = (x) => typeof x === 'string' && (/\.excalidraw$/i.test(x) || !!whiteboardFor(ctx.artifacts, x));
  const target = a.focus ?? a.artifact ?? a.target;
  let regions = []; try { regions = a.close !== undefined && a.close !== null ? closeList(a.close) : []; } catch { return false; }
  if (regions.includes('panel')) return false;
  if (target !== undefined) return isBoard(target);
  return regions.includes('stage') && isBoard(ctx.view.get?.().stage?.tab);
}
async function clearInstead(ctx, a, call) {
  if (call.kind !== 'voice' || call.by !== host(ctx.config).id || !boardViewCall(ctx, a)) return null;
  await settleTranscript(ctx, 1500);
  const h = ctx.lastHuman && Date.now() - ctx.lastHuman.at < 20_000 ? ctx.lastHuman : null;
  if (!h || !clearsBoard(h.text) || ctx.boardClearFor === h.at) return null; // (review: his ask is read as a clear once)
  ctx.boardClearFor = h.at;
  const words = h.text;
  const focus = a.focus ?? a.artifact ?? a.target;
  let r;
  try { r = await clearBoard(ctx, { name: typeof focus === 'string' && /\.excalidraw$/i.test(focus) ? focus : undefined }, call); } catch (e) { return { ok: false, error: e.message, note: `${ctx.names.human} asked to clear the board, and it could not be cleared: ${oneLine(e.message, 160)}. Say so in one short line. Nothing on screen changed.` }; }
  ctx.bus.emit(call.by, 'STEER', `set_view read as board.clear: ${ctx.names.human} asked to empty the board, not to change the view (S25 B332)`, { data: { cleared: r.cleared || 0, name: r.name, words: oneLine(words, 160) } });
  return { ...r, applied: true, no_reply: true, note: `${ctx.names.human} asked to empty the board, not to change the screen: ${r.name} is cleared${r.already ? ' (it was already empty)' : ''} and stays on screen; the view did not change. ${r.undo ? `Undo: artifact.restore version ${r.undo.args.version}. ` : ''}That is the answer: say nothing.` };
}
// the reason may come in args or as the top-level body `reason`
// the human's last turn (speech or chat, within 30 s) asked to see, hide or rearrange something
// "don't hide the chat" is not a request to rearrange; a view change the human made after saying it wins
const SHOW_NEGATED = /\b(don'?t|do not|never|stop|no need to|leave|keep)\b/i;
export const askedToShow = (ctx) => {
  const h = ctx.lastHuman;
  if (!h || Date.now() - h.at >= 30_000 || !SHOW_ASK.test(h.text) || SHOW_NEGATED.test(h.text)) return false;
  return !(ctx.view.humanAt?.() > h.at);
};
// S25 B337 (21 Dec, 15:48:12 to 15:49:00): Nic asked "you, Claude, could also highlight a few things", then "I'm not seeing
// what you highlighted ..., Claude"; Claude's zoom became a suggestion ("the human moved the view in the last 20 s"), and
// he had to apply it himself. The page frame reports only his own trusted input (wheel, touch, a click, a key: frame.js
// human()), so the move was his, looking for it. A highlight or zoom he asked this very agent for, by name in one of his
// turns of the last minute (or in the turn its floor was handed over for), is his ask: it applies, his scroll meanwhile
// included (view.mjs 'explicit').
export const AIM_ASKED_MS = 60_000;
const AIM_ASK = /\b(?:highlight\w*|zoom\w*|point (?:at|to|out)|show (?:me|us)|focus (?:on|in)|(?:\w*n'?t|not|never|cannot)\s+(?:seeing|see|find)|where is)\b/i;
// S25 review P2 (actions.mjs:252,503): after "Claude, highlight costs. Alpha, check the notes", Alpha's highlight bundled
// with a close of the chat overrode his scroll and closed the chat. The exception is scoped: the aim must be in words said
// to this agent (its own sentence or clause, not another's in the same turn), the change only a highlight or zoom on the
// page on stage (no close, preset, panel, other artifact), and an ask he took back since ("never mind", "cancel that", or
// that agent's task stopped) is none.
const AIM_KEYS = new Set(['focus', 'highlight', 'zoom', 'text', 'still']);
const AIM_CANCEL = /\b(?:never ?mind|cancel(?:led)?|forget (?:it|that|about (?:it|that))|scratch that|stop|don'?t (?:bother|worry about it)|leave it|no,? (?:don'?t|not that))\b/i;
/** The words of a turn said to agent `id`: the sentences naming it alone, and in a sentence naming several, the stretch
 *  from its name to the next agent's name (the words before the first name go with the first). */
function wordsTo(ctx, text, id) {
  const agents = (ctx.config.participants || []).filter((p) => p.kind === 'agent' && p.name);
  const nameRe = (p) => { const ns = [p.name, ...(p.aliases || [])].filter(Boolean).map(esc); if (p.id === ctx.directorId && /^claude$/i.test(p.name)) ns.push('cloud', 'clyde'); return ns.join('|'); };
  const all = new RegExp(`(?<![\\p{L}\\p{N}])(?:${agents.map(nameRe).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  const mine = new RegExp(`^(?:${nameRe(member(ctx.config, id) || { name: id })})$`, 'iu');
  const out = [];
  for (const sentence of String(text || '').split(/(?<=[.!?;])\s+/)) {
    const hits = [...sentence.matchAll(all)];
    if (!hits.length) continue;
    hits.forEach((m, i) => {
      if (!mine.test(m[0])) return;
      const from = i === 0 ? 0 : m.index; const to = i + 1 < hits.length ? hits[i + 1].index : sentence.length;
      out.push(sentence.slice(from, to));
    });
  }
  return out.join(' ');
}
export function aimAsked(ctx, spec, by) {
  if (spec.highlight === undefined && spec.zoom === undefined) return false;
  if (Object.entries(spec).some(([k, v]) => v !== undefined && !AIM_KEYS.has(k))) return false; // a highlight, and nothing bundled with it
  const st = ctx.view.get().stage;
  if (spec.focus != null && (!st?.tab || (ctx.artifacts.find(spec.focus)?.id ?? spec.focus) !== st.tab)) return false; // the page he is on
  const p = member(ctx.config, by);
  if (!p || p.kind !== 'agent') return false;
  const handed = ctx.floor?.to === by && ctx.floor.handed ? ctx.floor.turn?.text : null;
  const turns = recentHumanTurns(ctx, { n: 4, ms: AIM_ASKED_MS });
  // (the turn its floor was handed over for, naming no agent, is said to it whole)
  const namesNobody = (t) => !(ctx.config.participants || []).some((x) => x.kind === 'agent' && x.name && wordsTo(ctx, t, x.id));
  const ask = turns.filter((h) => { const w = h.text === handed && namesNobody(h.text) ? h.text : wordsTo(ctx, h.text, by); return AIM_ASK.test(w) && !SHOW_NEGATED.test(w.replace(/\b(?:\w*n'?t|not|never|cannot)\s+(?:seeing|see|find)\b/gi, ' ')); }).at(-1);
  if (!ask) return false;
  // taken back since: his words calling it off (to this agent, or to nobody by name), or its task stopped
  if (turns.some((h) => h.at > ask.at && AIM_CANCEL.test(h.text) && (wordsTo(ctx, h.text, by) ? AIM_CANCEL.test(wordsTo(ctx, h.text, by)) : namesNobody(h.text)))) return false;
  if ((ctx.tasks?.list?.() || []).some((t) => t.to === by && t.status === 'cancelled' && Date.parse(t.updated || t.created) >= ask.at)) return false;
  return true;
}
// B99: on a page, a highlight or a zoom names a part ("prices/pro", "the Option B card"): the same view state as ever,
// with the part's own name in it, so every screen, the undo and the 20 second rule work as they do for a doc
async function aimAt(ctx, spec) {
  const { zoom, text, highlight } = spec;
  const st = ctx.view.get().stage;
  const name = spec.focus ? (PANEL_TABS.includes(String(spec.focus).toLowerCase()) ? null : ctx.artifacts.find(spec.focus)?.id) : st.tab;
  if (!isPage(name) || (zoom === undefined && text === undefined && !highlight)) {
    if ((zoom || text !== undefined) && !isPage(name)) throw err(400, `zoom and text size work on a page (.html)${name ? `; ${name} is not one` : ''}`);
    return spec;
  }
  return { ...spec, ...(await ctx.pages.aim(name, { highlight, zoom, text }, st.tab === name ? st : { text: st.text })) };
}
// B148 (15 Dec 12:17:30, 12:17:59): "So we stop the split view to focus only on the canvas", "we need to stop the right side
// of the split view": the director's and Planner's close of the split both became proposals (his "stop" read as a
// negation, and the close hides the right pane). An agent's close of the split applies when his own last turn (30 s, no
// view change of his since) asks to close it: a closing verb before the split, in a sentence that is no question and
// says no to nothing. Anything else stays a proposal (review: a mention, "keep the split", an older task never do)
const SPLIT_CLOSE = /\b(?:close|stop|remove|get rid of|drop|exit|end|turn off|kill|hide|lose)\b[^.?!]{0,40}?\b(?:split|side by side|(?:right|left|other|second) (?:side|pane|half))\b/i;
const SPLIT_NO = /\b(?:don'?t|do not|never|no need|not|keep|leave)\b/i;
const closesSplit = (spec) => spec.beside === null || (typeof spec.beside === 'string' && /^\s*(?:none|null|off|no|close|closed)?\s*$/i.test(spec.beside)) || spec.close === 'beside' || (isObj(spec.patch?.stage) && spec.patch.stage.beside === null);
function splitAsked(ctx, spec) {
  let regions = [];
  try { regions = spec.close !== undefined && spec.close !== null ? closeList(spec.close) : []; } catch { return false; }
  // (only the split: never a preset, a region with it, or a voice's ambiguous close that may take the stage too, B218)
  if (!closesSplit(spec) || spec.preset || regions.includes('panel') || regions.includes('stage') || spec.loose_close) return false;
  const h = ctx.lastHuman;
  if (!h || Date.now() - h.at >= 30_000 || ctx.view.humanAt?.() > h.at) return false;
  return String(h.text || '').replace(/[‘’]/g, "'").split(/(?<=[.!?])\s+/).some((x) => SPLIT_CLOSE.test(x) && !SPLIT_NO.test(x) && !/\?\s*$/.test(x.trim()));
}
// B166: the whiteboard asked for by name (to focus, or beside) is the room's board; with none yet, a blank one is made
// by the view change itself, once the request is valid. -> { spec, board? }
export function boardIn(ctx, spec, by) {
  const out = { ...spec }; let make = false;
  for (const k of ['focus', 'target', 'beside']) {
    const b = typeof out[k] === 'string' ? whiteboardFor(ctx.artifacts, out[k]) : null;
    if (b) (out[k] = b.name), (make ||= b.create);
  }
  return { spec: out, ...(make ? { board: { name: 'board.excalidraw', make: () => makeBlankBoard(ctx.artifacts, by) } } : {}) };
}
// B246 (17 Dec, Test 5, 13:49:36): Conn closed "4. Wrap" on its own, never the item on now, with an invented decision
// ("Keep agent voices and speeds as tested") marked confirmed, right after Claude's clip; the human had said nothing of it.
// The host records a decision, and closes the wrap, only from the human's own words: his turns in the last
// CLOSE_WORDS_MS must say it (agenda-keeper ungrounded: the decision's words come from his). "confirmed" is his yes to the
// read-back: his last turn must be one (AGREE). Anything else is refused with a note, and nothing is recorded.
export const CLOSE_WORDS_MS = 120_000;
// S24 B318 (21 Dec, 13:09:13 to 13:09:15): close_item on item 2 was refused three times in 3 s, each refusal's
// continuation trying again in other words while the human was still testing the clock. One refused close per item per turn
// of his: another attempt before he speaks again is refused at once, with a note to stop.
export function closeRepeat(ctx, a) {
  const r = ctx.closeRefusals?.get(String(a.item));
  if (!r || (ctx.lastHuman?.at || 0) > r.turnAt) return null;
  return { refused: true, ok: false, repeat: true, note: `Not closed, and not tried again: closing item ${a.item} was already refused for ${ctx.names.human}'s last turn (${r.why}). Do not call close_item again until he speaks. Say one short line, or nothing.` };
}
// S24 review 13 (actions.mjs:2028-2033, meeting.mjs:469-471): the repeat guard kept refusals only, so a second close of
// item 1 in other words with next: true went through and moved the meeting from item 2 to item 3. A close that went
// through is done for that turn of his: another close of the same item before he speaks again changes nothing (a bare
// confirmation, and a correction in a newer turn of his, still go through).
export const onlyConfirmArgs = (a) => a.confirmed !== undefined && [a.decision, a.next_steps, a.outcome, a.open_question, a.park].every((v) => v === undefined);
export function closeAgain(ctx, a) {
  if (onlyConfirmArgs(a)) return null;
  const d = ctx.closesDone?.get(String(a.item));
  if (!d || (ctx.lastHuman?.at || 0) > d.turnAt) return null;
  return { ok: true, item: String(a.item), already: true, repeat: true, unchanged: true, note: `Nothing changed: item ${a.item} was already closed for ${ctx.names.human}'s last turn (${d.outcome || 'its outcome is recorded'}). Do not call close_item again until he speaks. Say nothing more about it.` };
}
export function noteCloseDone(ctx, a, r) {
  if (!r || typeof r !== 'object' || r.ok === false || r.refused || onlyConfirmArgs(a)) return;
  (ctx.closesDone ??= new Map()).set(String(a.item), { turnAt: ctx.lastHuman?.at || 0, outcome: oneLine(String(r.outcome || ''), 80) });
}
export function noteCloseRefusal(ctx, a, g) {
  if (!g?.refused || g.repeat) return;
  (ctx.closeRefusals ??= new Map()).set(String(a.item), { turnAt: ctx.lastHuman?.at || 0, why: oneLine(String(g.note || '').replace(/^Not \w+:\s*/, ''), 80) });
}
// S24 B318 (21 Dec, 13:07:30): "Sounds good." to the opening plan made Conn mark item 1 done (it was never on) and start
// item 2. An item the room was never on is not closed by the host unless the human says so, and while no item has been
// on yet, his yes to the plan starts the first open item, not a later one (unless his words name it).
export function everOn(ctx, id) {
  const n = Number(id);
  if ((ctx.agenda?.list?.() || []).some((x) => x.id === n && x.status === 'now')) return true;
  return (ctx.bus?.recent || []).some((e) => e.tag === 'AGENDA' && (e.data?.items || []).some((x) => x.id === n && x.status === 'now'));
}
const NUM_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const ORDINALS = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
/** his words name this item: its number ("item 2", "two", "the second one") or a long word of its title */
export function namesItem(text, it) {
  const t = String(text || '').toLowerCase();
  if (!t || !it) return false;
  const n = Number(it.id);
  if (new RegExp(`\\b(?:item|number|point|topic)\\s+(?:${n}|${NUM_WORDS[n] || n})\\b|\\b${n}\\b`).test(t)) return true;
  if (ORDINALS[n] && new RegExp(`\\b${ORDINALS[n]}\\s+(?:item|one|topic|point|thing)\\b`).test(t)) return true; // (S25 B329: "skip the first one")
  const words = String(it.title || it.text || '').toLowerCase().match(/[\p{L}]{5,}/gu) || [];
  return words.some((w) => new RegExp(`\\b${w}`).test(t));
}
const CLOSE_ASK = /\b(?:done|close|closed|skip|skipped|park|parked|tick|check(?:ed)? (?:it )?off|mark|finished|move on|next item|cross|drop)\b/i;
// S25 review P2 (actions.mjs:357-365): "Sounds about right, don't skip the first one" let item 1 be marked done (a close
// word anywhere, the item named anywhere), and "Park the first item" was refused (no park in CLOSE_ASK). His close of an
// item is one clause that asks to close, skip or park that very item, affirmatively: no negation before the verb, and no
// question unless a request ("can we skip the first one?").
const CLOSE_NEG = /\b(?:don'?t|do not|never|not|no need to|without|shouldn'?t|let'?s not|no)\b/i;
const CLOSE_REQ = /\b(?:can|could|would|will|shall)\s+(?:you|we)\b/i;
const CLOSE_NOT_ASKED = /\b(?:if|whether|did|didn'?t|have we|has it|was it|is it|why)\b/i;
export function closesItemAsked(text, it) {
  return String(text || '').replace(/[‘’]/g, "'").split(/(?<=[.!?;])\s+|,\s*|\s+(?:but|and then|then)\s+/i).some((c) => {
    const m = CLOSE_ASK.exec(c);
    if (!m || !namesItem(c, it)) return false;
    const before = c.slice(0, m.index);
    if (CLOSE_NEG.test(before) || CLOSE_NOT_ASKED.test(before)) return false;
    return !/\?\s*$/.test(c.trim()) || CLOSE_REQ.test(before);
  });
}
export function agendaOrderGuard(ctx, a, call) {
  if (call.kind !== 'voice' || call.by !== host(ctx.config).id) return null;
  const list = ctx.agenda?.list?.() || [];
  const it = list.find((x) => x.id === Number(a.item));
  if (!it) return null;
  const words = ctx.lastHuman && Date.now() - ctx.lastHuman.at < CLOSE_WORDS_MS ? ctx.lastHuman.text : '';
  const h = ctx.names.human;
  const closing = a.status === 'done' || a.status === 'parked' || a.decision !== undefined || a.outcome !== undefined || a.next_steps !== undefined || a.park !== undefined || a.open_question !== undefined || (a.next !== undefined && a.next !== false);
  const first = list.find((x) => x.status === 'next' || x.status === 'now');
  const nothingYet = !list.some((x) => x.status === 'done') && !list.some((x) => everOn(ctx, x.id));
  const hisClose = closesItemAsked(words, it);
  // (only his yes to the plan, before any item was on: any other close keeps the B246 and B179 rules it had)
  const yesToPlan = nothingYet && AGREE.test(String(words || '')) && !hisClose;
  // S25 B329 (21 Dec, 15:40:29): on "Sounds about right." Conn's set_agenda_item marked item 1 done (never on) and started
  // item 2: the yes was not read as one (AGREE, widened), and this guard rested on reading it. While no item has been on,
  // the host's set_agenda_item done or parked on an item that was never on is refused whatever his words, unless they ask
  // to close or skip that very item ("skip the first one"): a done the room never worked on is never the host's guess
  const setDone = !!call.setItem && (a.status === 'done' || a.status === 'parked');
  if (nothingYet && setDone && !hisClose && it.status !== 'done' && !everOn(ctx, it.id)) {
    return { refused: true, ok: false, note: `Not ${a.status === 'parked' ? 'parked' : 'done'}: item ${it.id} was never on, and ${h} did not ask to ${a.status === 'parked' ? 'park' : 'close'} it. ${first ? `Nothing has started yet: a yes to the plan starts item ${first.id} with set_agenda_item({ item: ${first.id}, status: "now" }), then introduce it in one short line.` : ''}`.trim() };
  }
  // (S24 review 12: confirmed: false with an outcome and next: true closed item 1 and started item 2 on "Sounds good". Only
  // a bare confirmation (item and confirmed alone, which closes nothing) is exempt: every substantive close is guarded)
  if (yesToPlan && closing && it.status !== 'done' && !everOn(ctx, it.id)) {
    return { refused: true, ok: false, note: `Not closed: item ${it.id} was never on. ${first ? `${h}'s yes agrees to the plan and starts it: call set_agenda_item({ item: ${first.id}, status: "now" }), then introduce item ${first.id} in one short line.` : ''}`.trim() };
  }
  if (yesToPlan && a.status === 'now' && first && first.id !== it.id && !namesItem(words, it)) {
    return { refused: true, ok: false, note: `Not started: no item has been on yet, and ${h} did not ask for item ${it.id}. His yes to the plan starts item ${first.id}: call set_agenda_item({ item: ${first.id}, status: "now" }), then introduce it in one short line.` };
  }
  return null;
}
// S25 B335 (21 Dec, 15:53:08): "Con, can you please open up the agenda again and tell me what's next?": Conn started item 4
// and said what was next, and the agenda stayed closed. His ask to open (show, bring up, pull up) the agenda is done with
// the host's agenda move too: the drawer opens with it. And a show_agenda opening it again is not the whole answer when his
// words also ask to hear something: the line is still said.
export const AGENDA_OPEN_ASK = /\b(?:open|show|pull up|bring up|bring back|put up|reopen|display|see)\b(?:\s+(?:up|back|me|us))*[^.?!]{0,25}?\bagenda\b/i;
const AGENDA_OPEN_NOT = /\b(?:don'?t|do not|never|no need to|close|hide)\b[^.?!]{0,25}?\bagenda\b/i;
const AGENDA_LINE = /\b(?:tell (?:me|us)|what'?s next|what is next|what comes next|what'?s left|what is left|what'?s on|what are we on|where are we|remind (?:me|us)|read|walk (?:me|us) through|go (?:over|through))\b/i;
const hisRecentWords = (ctx, ms = 20_000) => (ctx.lastHuman && Date.now() - ctx.lastHuman.at < ms ? String(ctx.lastHuman.text || '') : '');
export const asksAgendaOpen = (text) => AGENDA_OPEN_ASK.test(String(text || '')) && !AGENDA_OPEN_NOT.test(String(text || ''));
// S25 review P3 (actions.mjs:384): "Can you open the agenda?" got the line said too (any question mark counted). The line
// is said when his words ask a follow-up besides the opening ("and tell me what's next"): judged without the opening ask.
const wantsAgendaLine = (ctx) => { const t = hisRecentWords(ctx); return asksAgendaOpen(t) && AGENDA_LINE.test(t.replace(AGENDA_OPEN_ASK, ' ')); };
function agendaNow(ctx) {
  const list = ctx.agenda?.list?.() || [];
  const now = list.find((x) => x.status === 'now'); const next = list.find((x) => x.status === 'next');
  const name = (x) => `item ${x.id}, ${x.title || x.text}`;
  return now ? `${name(now)} is on${next ? `, then ${name(next)}` : ''}` : next ? `next is ${name(next)}` : 'every item is done';
}
async function openAskedAgenda(ctx, call, r) {
  if (call.kind !== 'voice' || call.by !== host(ctx.config).id || !r || typeof r !== 'object' || r.ok === false || r.refused || r.error) return;
  if (!asksAgendaOpen(hisRecentWords(ctx)) || ctx.view.get?.().agenda) return;
  const v = await ctx.view.setAgenda(true, call.by, 'the agenda, as asked').catch(() => null);
  if (v && v.applied !== false) { r.agenda_opened = true; r.note = `${r.note ? `${r.note} ` : ''}The agenda is open on ${ctx.names.human}'s screen too, as he asked.`; }
}
export function closeGuard(ctx, a) {
  const it = ctx.agenda?.find?.(a.item);
  const since = Date.now() - CLOSE_WORDS_MS;
  const his = (ctx.humanTurns || []).filter((h) => h.at >= since).map((h) => h.text);
  if (ctx.lastHuman?.text && ctx.lastHuman.at >= since && !his.includes(ctx.lastHuman.text)) his.push(ctx.lastHuman.text);
  const h = ctx.names.human;
  const onlyConfirm = a.confirmed !== undefined && [a.decision, a.next_steps, a.outcome, a.open_question, a.park].every((v) => v === undefined);
  // (review P1) "confirmed" is his yes AFTER the read-back of THIS item's outcome (ctx.readBacks, set when the close
  // returned its read_back), once: never on the write itself, never a yes said before the read-back, never one yes for
  // several items
  if (onlyConfirm) {
    if (!a.confirmed) return { args: a };
    const rb = ctx.readBacks?.get(String(a.item));
    const yes = !!rb && !!ctx.lastHuman && ctx.lastHuman.at >= rb.at && Date.now() - ctx.lastHuman.at < 30_000 && confirmsReadBack(ctx.lastHuman.text) && rb.usedBy !== ctx.lastHuman.at; // (S25 review P2: a strict yes, not AGREE)
    if (!yes) return { refused: true, ok: false, note: `Not confirmed: ${h} has not said yes to the read-back of item ${a.item}. Read it back in one line and wait for his yes.` };
    for (const x of ctx.readBacks.values()) if (x.usedBy === undefined) x.usedBy = ctx.lastHuman.at; // one yes confirms one read-back
    ctx.readBacks.delete(String(a.item));
    return { args: a };
  }
  const args = { ...a };
  delete args.confirmed; // read back, then his yes confirms it
  // (review P2) every substantive field is grounded (decision, outcome, next steps, open question), a parked one too;
  // only a bare park is exempt
  const steps = (a.next_steps || []).map((x) => x?.step).filter(Boolean);
  const what = [a.decision, a.outcome, ...steps, a.open_question].filter(Boolean).join(' ');
  const bare = a.park && !what;
  if (!bare && (a.decision || steps.length || (it && closingItem(it)) || (a.park && what))) {
    if (!his.length) return { refused: true, ok: false, note: `Not closed: ${h} has said nothing in the last ${CLOSE_WORDS_MS / 60_000} minutes${it && closingItem(it) ? ` about ${it.text}` : ''}. ${it && closingItem(it) ? 'The wrap is his to close: ask him what he keeps or changes, then close it with his words.' : 'A decision is his: ask, then record it in his words.'}` };
    const off = ungrounded(what, his);
    if (off.length) return { refused: true, ok: false, note: `Not closed: "${oneLine(what, 120)}" is not what ${h} said (${off.slice(0, 4).join(', ')}). Record a decision or next step only in his own words; ask him if he has not said it.` };
  }
  return { args };
}

// S23 B314 (21 Dec, 11:37:15 to 11:37:20): after "And then open up a web artifact of the con.live website." (open_page
// refused), Conn tried to close item 3 twice, started item 4 and asked Alpha and Codex what the homepage should say. A
// screen request asks for the screen only (floor.mjs screenOnly): the host's agenda moves and asks to agents in reply to
// it are refused with a note, while it is his last turn (SCREEN_ONLY_MS, and nothing newer said since).
// S23 review P2 (actions.mjs:1841-1908): Gemini's set_agenda_item came after his speech stopped and before the screen
// request's transcript, so the guard read the turn before it and let the move through. The guard waits for the
// triggering turn's transcript first (settleTranscript, as the handoffs do). (S23 review P2, 2003-2195: every work
// handoff of the host's is guarded, the director's, an untargeted one, a remote agent's and a floor hand-off included.)
export const SCREEN_ONLY_MS = 20_000;
const SCREEN_NEVER = { ask: 'goes to an agent, and his words are never another ask\'s', floor: 'hands the floor to an agent', agenda: 'moves, closes or adds an agenda item' };
export async function screenGuard(ctx, call, what) {
  if (call.kind !== 'voice' || call.by !== host(ctx.config).id) return null;
  await settleTranscript(ctx);
  const h = ctx.lastHuman;
  if (!h?.text || Date.now() - h.at > SCREEN_ONLY_MS) return null;
  if ([...(ctx.turns?.starts?.values?.() || [])].some((s) => s.at > h.at)) return null; // he has spoken since: that turn may be the reason
  if (!screenOnly(ctx, h.text)) return null;
  const who = ctx.names.human;
  ctx.bus.emit(call.by, 'STEER', `${call.tool || what} refused: ${who}'s last words asked for the screen only (S23 B314)`, { data: { refused: true, screen_only: true, what, words: oneLine(h.text, 200) } });
  return { ok: false, refused: true, screen_only: true, note: `Not done: ${who}'s last words ("${oneLine(h.text, 160)}") asked for a change on screen, nothing else. A screen request never ${SCREEN_NEVER[what] || SCREEN_NEVER.agenda}. If the screen change did not work, tell him why in one short line; otherwise say nothing.` };
}

/** B242: the idle job agent a director's line addresses with something to do ("Codex, go ahead", "Alpha, your turn"):
 *  a job agent (never the director, the host or a live session), named as an address (floor.mjs addressesAgent) in a
 *  sentence that asks or hands over, with no open task. null else. */
const HANDS_OVER = /\b(?:go ahead|your turn|over to you|take it away|you'?re up|the floor is yours|floor'?s yours|you can start|start now|off you go|show (?:us|him|her|them)|tell (?:us|him|her|them))\b/i;
// words the director quotes for the human to say ("Please say: Mango, would this work on a phone?") address nobody
const QUOTED = /"[^"]*"|“[^”]*”|\b(?:say|ask|try|repeat)(?: this| it| that)?\s*:\s*[^.?!]*[.?!]?/gi;
export function idleJobAddressed(ctx, text) {
  text = String(text || '').replace(QUOTED, ' ');
  // (review P2) a job agent with a live session here (watch --as, a CLI heartbeat: the same evidence as task routing) hears the room
  const jobs = (ctx.config.participants || []).filter((p) => p.kind === 'agent' && p.id !== ctx.directorId && p.mode !== 'director' && !p.remote && p.attached !== true
    && !ctx.tasks?.attached?.(p.id) && !ctx.tasks?.sessionLive?.(p.id));
  for (const p of jobs) {
    if (!addressesAgent(p, text)) continue;
    const names = [p.name, ...(p.aliases || [])].filter(Boolean).map((n) => n.toLowerCase());
    const sentences = String(text || '').split(/(?<=[.!?])\s+/).filter((x) => names.some((n) => x.toLowerCase().includes(n)));
    const asks = sentences.some((x) => { const rest = names.reduce((y, n) => y.replace(new RegExp(`@?\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[,:]?`, 'gi'), ' '), x).trim(); return HANDS_OVER.test(rest) || asksSomething(rest); });
    if (!asks) continue;
    const open = (ctx.tasks?.list?.({ open: true }) || []).some((t) => t.to === p.id);
    if (!open) return p;
  }
  return null;
}
// B234 (17 Dec, Test 5, 13:43:26 to 13:43:39): the human turned the captions off and the orb to full by hand, then said "Conn,
// turn the room light, then open the whiteboard, then the telemetry usage tab". Gemini called set_view before his
// transcript was final, so the room saw no ask, only his hands 11 s earlier: the whiteboard and the telemetry became a
// proposal, and Conn said "Done.". The host's change in reply to a turn of his that ended after his last move of the
// view answers his words: the 20 s guard is for unsolicited moves only. (When the words land, an ask to see something
// applies the host's proposals made for it: realtime.mjs, view.applyAsked.)
export const ANSWER_TURN_MS = 30_000;
// (review P2) only while that turn's words are not known yet: once its transcript is in, askedToShow decides (a "do not
// open the telemetry" or an unrelated turn keeps the guard)
export function answersTurn(ctx, t = Date.now()) {
  const stopped = ctx.turns?.speechStoppedAt || 0;
  const known = (ctx.lastHuman?.at || 0) >= stopped;
  return !!stopped && !known && t - stopped < ANSWER_TURN_MS && stopped > (ctx.view.humanAt?.() || 0);
}
/** S21 B299 (19 Dec 16:43:29: "Can you please close the agenda?" got "Done."): a host request for a state that is
 *  already true changes nothing, and its result says so in words the host can say. */
const ALREADY_NOTE = (ctx, what) => `Nothing changed: ${what.replace(/^It's/, 'it was').replace(/^The screen already looks/, 'the screen already looked')}. If ${ctx.names.human} asked for it, say so in a few words ("${what}."); never "Done" or "Closed". If nobody asked, say nothing about it.`;
export async function viewChangeFor(ctx, spec, call, opts) { return viewChange(ctx, spec, call, opts); } // S18: board.focus brings the board on stage through the same guards
async function viewChange(ctx, spec, call, { reason, expected_rev } = {}) {
  // an agent doing what the human just asked to see acts on the human's behalf (dogfood #6, #9): "pull up the board"
  // applies at once; otherwise a change that would hide something is only a suggestion
  const human = call.kind === 'human';
  // S24 B323: the host's close or preset ahead of his words (a Gemini host acts on the audio): they are waited for
  // briefly, so a close he asked for applies at once instead of becoming a proposal ("it would hide telemetry")
  if (!human && call.kind === 'voice' && (spec.close != null || spec.preset) && answersTurn(ctx)) await settleTranscript(ctx, 1500);
  const asked = !human && (call.kind === 'agent' && aimAsked(ctx, spec, call.by) ? 'explicit' : call.panel === true || askedToShow(ctx) || splitAsked(ctx, spec)); // (B273: a panel winner shows what it made, at its seam; S25 B337: the aim he asked this agent for)
  // S24 review 17 (actions.mjs:390-397): with the panel and the stage open, "Close the panel" (landed during the wait
  // above) let a close "all" through on askedToShow, and the stage went too. A close his words asked for is held to what
  // they asked to close: the regions he did not name stay (the split goes with the stage)
  let kept = null;
  if (asked && call.panel !== true && spec.close != null && !splitAsked(ctx, spec)) {
    let regions = []; try { regions = closeList(spec.close); } catch { regions = []; }
    const said = closesAsked(ctx.lastHuman?.text);
    const named = (r) => said.includes(r) || (r === 'beside' && said.includes('stage'));
    const keep = regions.filter(named);
    if (said.length && keep.length && keep.length < regions.length) { kept = regions.filter((r) => !named(r) && r !== 'beside'); spec = { ...spec, close: keep }; }
  }
  if (human && call.channel === 'app' && expected_rev === undefined) throw err(400, 'expected_rev is required for view changes from the app');
  const b = boardIn(ctx, spec, call.by);
  const aimed = await aimAt(ctx, b.spec);
  const answering = !human && call.kind === 'voice' && answersTurn(ctx);
  const turn = !human && call.kind === 'voice' ? ctx.turns?.latest || null : null; // B234 review: the turn a proposal answers
  const r = await ctx.view.change(aimed, call.by, { human, asked, answering, turn, expected_rev, reason: reason ?? call.reason, noop: call.kind === 'voice', ...(b.board ? { board: b.board } : {}) });
  // S21 B299: the screen already was as asked: nothing was done, so the host never says "Done"
  if (r.unchanged) return { ...r, already: true, note: ALREADY_NOTE(ctx, spec.close ? "It's already closed" : spec.focus || spec.panel ? "It's already up" : 'The screen already looks like that') };
  if (r.applied !== false) await unarchiveShown(ctx, call.by); // v1.10: opening an archived artifact brings it back
  if (kept?.length && r.applied !== false) return { ...r, closed: spec.close, kept, note: `Closed only the ${spec.close.filter((x) => x !== 'beside').join(' and ')}: ${ctx.names.human} asked to close that, not the ${kept.join(' or the ')}, which stays open. That is the answer: say nothing.` };
  return r;
}

/** B148: the canvas a walkthrough drives, put on the stage alone: the tab its first driven step names (a local canvas app;
 *  archived, it comes back), else the one the room would drive or the newest local canvas app in the tab bar (never an
 *  outside site, never an archived tab). -> its id, or null (no driven step, no such canvas: nothing changes) */
const LOCAL = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])[:/]/i;
const canvasApp = (a) => !!a && /\.url$/i.test(a.id) && (a.kind === 'app' || LOCAL.test(a.url || ''));
async function stageTourCanvas(ctx, plan, by) {
  const s = plan.find((x) => x.drive);
  if (!s) return null;
  const named = typeof s.show === 'string' ? s.show : s.show?.tab || null;
  const list = ctx.artifacts?.list?.() || [];
  let tab = null;
  if (named) tab = canvasApp(list.find((x) => x.id === named)) ? named : null; // (review: a named tab is never swapped for another)
  else {
    const c = ctx.canvas?.candidate?.()?.id; const a = list.find((x) => x.id === c);
    tab = canvasApp(a) && !a.archived ? c : [...list].filter((x) => canvasApp(x) && !x.archived).sort((x, y) => String(y.at || '').localeCompare(String(x.at || ''))).at(0)?.id || null;
  }
  // S21 B293 (19 Dec 16:46:27): Alpha's tour started with no canvas tab in the room at all, step 1 said "no-canvas" and
  // the human had to ask for the URL. A tour that drives a canvas and finds none opens the presenter's known one
  if (!tab && !named) tab = await openKnownCanvas(ctx, plan, by).catch((e) => { ctx.bus.emit('system', 'ERROR', `opening the presenter's canvas: ${e.message}`); return null; });
  if (!tab) return null;
  const v = ctx.view.get();
  if (v.stage.tab === tab && !v.stage.beside && v.layout.stage !== 'hidden') return tab;
  const r = await ctx.view.change({ focus: tab, beside: null }, by, { asked: true, reason: `${ctx.nameOf(by)}'s walkthrough: its canvas alone on the stage` });
  if (r?.applied === false) return null; // (a proposal: not on the stage, so nothing to wait for)
  await unarchiveShown(ctx, by);
  return tab;
}

/** S21 B293: the canvas a presenter's tour drives, when the room has no canvas tab for it: where it is known, in order:
 *  (1) a local canvas tab of the presenter's the room archived (its writer, or its name or title names the presenter);
 *  (2) the presenter's own `canvas` (config.json, participants); (3) a local address in the room's brief or agenda: the
 *  one next to the deck the tour plays ("na-deck/01-cover" -> "na-deck"), the board it opens, or the presenter's name,
 *  else the only local address there. -> { url, archived? } or null */
export async function knownCanvas(ctx, plan, by) {
  const p = member(ctx.config, by) || {};
  const names = [p.name, ...(p.aliases || [])].filter(Boolean).map((n) => String(n).toLowerCase());
  const list = ctx.artifacts?.list?.() || [];
  const mine = (a) => a.writer === by || names.some((n) => `${a.id} ${a.title || ''}`.toLowerCase().includes(n));
  const old = [...list].filter((a) => canvasApp(a) && isLocalUrl(a.url) && a.archived && mine(a)).sort((x, y) => String(y.at || '').localeCompare(String(x.at || ''))).at(0);
  if (old) return { url: old.url, id: old.id, archived: true, from: 'an archived tab' };
  // (review P1) only ever a loopback address (isLocalUrl: localhost, 127.0.0.1, [::1]), never "localhost.example.com"
  if (typeof p.canvas === 'string' && isLocalUrl(p.canvas)) return { url: p.canvas, from: `${p.name || by}'s canvas in the settings` };
  // (review P3) the agenda's titles and details too, not only its text
  const items = (ctx.agenda?.list?.() || []).map((it) => [it.title, it.text, it.detail, it.outcome].filter(Boolean).join(' '));
  const text = [await Promise.resolve(ctx.store?.readText?.('brief.md')).catch(() => '') || '', ctx.agenda?.text?.() || '', ...items].join('\n');
  const urls = [...text.matchAll(/https?:\/\/[^\s)\]>"'`,]+/gi)].map((m) => ({ url: m[0].replace(/[.;:]+$/, ''), at: m.index })).filter((u) => isLocalUrl(u.url));
  if (!urls.length) return null;
  const decks = new Set(); const boards = new Set();
  for (const s of plan) for (const d of s.drive || []) {
    if (typeof d?.frame === 'string' && d.frame.includes('/')) decks.add(d.frame.split('/')[0].toLowerCase());
    if (typeof d?.board === 'string') boards.add(d.board.toLowerCase());
  }
  // (review P2) the most specific name decides: the board the tour opens, then the deck it plays, then the presenter. For
  // each, the address that holds it in its own words, else the one it is nearest to (at most 240 characters away); a tie
  // between two different addresses at that level is no answer, and nothing is guessed
  const lo = text.toLowerCase();
  const dist = (u, k) => {
    if (u.url.toLowerCase().includes(k)) return 0;
    let best = Infinity;
    for (let i = lo.indexOf(k); i >= 0; i = lo.indexOf(k, i + 1)) best = Math.min(best, i < u.at ? u.at - (i + k.length) : i - (u.at + u.url.length));
    return best <= 240 ? best + 1 : Infinity;
  };
  const distinct = (xs) => new Set(xs.map((u) => u.url)).size;
  for (const level of [[...boards], [...decks], names]) {
    if (!level.length) continue;
    const scored = urls.map((u) => ({ ...u, d: Math.min(...level.map((k) => dist(u, k))) })).filter((u) => u.d < Infinity);
    if (!scored.length) continue;
    const best = Math.min(...scored.map((u) => u.d));
    const top = scored.filter((u) => u.d === best);
    if (distinct(top) > 1) return null; // two canvases fit as well as each other: no guess
    return { url: top[0].url, from: 'the room\'s brief' };
  }
  return distinct(urls) === 1 ? { url: urls[0].url, from: 'the room\'s brief' } : null;
}
async function openKnownCanvas(ctx, plan, by) {
  const k = await knownCanvas(ctx, plan, by);
  if (!k) return null;
  const name = ctx.nameOf(by);
  if (k.archived) { ctx.bus.emit('system', 'CANVAS', `${name}'s tour drives a canvas and none is open: ${k.id} comes back (${k.from}) (B293)`, { data: { tab: k.id, url: k.url, known: k.from } }); return k.id; }
  const r = await ctx.artifacts.openUrl(k.url, `${name} canvas`, by);
  ctx.bus.emit('system', 'CANVAS', `${name}'s tour drives a canvas and none is open: opened ${k.url} (${k.from}); step 1 waits for it to be ready (B293)`, { data: { tab: r.artifact.id, url: k.url, known: k.from } });
  return r.artifact.id;
}

// the deliverable is the point when it is written: on the stage (the human asked, or ended the room)
function focusOutcomes(ctx, call) {
  try { ctx.view.change({ focus: 'outcomes.md' }, call.by, { human: call.kind === 'human', asked: true, reason: 'the outcomes' }); } catch (e) { ctx.bus.emit('system', 'ERROR', `outcomes on stage: ${e.message}`); }
}

// the current pick per card (a changed single choice replaces the old one)
function choicesSummary(ctx) {
  const picks = [...ctx.picks.values()].filter((p) => p.options.length);
  return picks.length ? `Choices ${ctx.names.human} has made: ${picks.map((p) => `${p.card} "${p.title}" -> ${p.options.join(', ')}`).join('; ')}.` : '';
}

// jobs answer from the same head as the voice: the room memory outranks older notes and harvests (dogfood #36)
const MEMORY_RULE = 'First read room.md in the session folder if it exists: it is the room memory the director keeps. It outranks every other source here: never state anything its "Do not say" section retracts, and prefer its facts and the latest artifact versions over older notes.';

export { brainPrompt as brainPromptForTest };
function brainPrompt(ctx, task, by, { room = null } = {}) {
  const roots = ctx.config.search_roots.length ? ctx.config.search_roots.join(', ') : '(none configured)';
  let castLine = '';
  try {
    const f = ctx?.dir ? path.join(ctx.dir, 'room.md') : '';
    if (f && fs.lstatSync(f).isFile()) {
      const c = parseCast(fs.readFileSync(f, 'utf8'), ctx.config.participants);
      if (c.hasCast) {
        const mine = c.byId.get(ctx.directorId);
        castLine = `${mine ? `Your part in this room: ${mine}. ` : ''}Room cast: ${c.entries.map((e) => `${e.name}: ${e.part}`).join('; ')}.`;
      }
    }
  } catch { /* no room.md yet */ }
  return [
    `You are the background research brain for ${ctx.names.director}, working during a LIVE voice session "${ctx.config.title}" between ${ctx.names.human} and the voice agent ${ctx.names.voice}.`,
    castLine,
    `Request from ${ctx.nameOf(by)}:\n\n${task}\n`,
    `Session folder: ${ctx.dir} (brief.md, agenda.md, transcript.md is the live record of everything said and done, also via transcript.read, ${ctx.config.outputs.notes}, attachments/ (attachments/.read/<name>.json holds the text already read from each image), artifacts/, research/). Folders you may search: ${roots}.`,
    choicesSummary(ctx),
    flagJobLine(ctx),
    MEMORY_RULE,
    'Work STRICTLY READ-ONLY: never write, edit, move, delete or send anything. Your reply is the deliverable; the server records it.',
    'Be fast: finish within 90 seconds.',
    'Reply in at most 180 words a voice agent can relay aloud: concrete facts, dates, numbers, names; no tables or headers; flag uncertainty plainly.',
    SOURCES_RULE,
    room || '',
    ctx.config.brain.extra_prompt || '',
  ].filter(Boolean).join('\n');
}

// the prompt for a handoff a background job takes over (the live director did not accept, or none is attached).
// B9 (10 Dec): that job is the director's stand-in, and it told the human "Please put test-list-round-3.md on stage" instead
// of doing it. It now gets the room block the named agents have (show, highlight; say when it was handed the floor).
export function taskPrompt(ctx, t) {
  const ctxLines = [t.context?.artifact && `It concerns the artifact artifacts/${t.context.artifact}.`, t.context?.quote && `The passage in question: "${t.context.quote}"`,
    t.context?.agenda_item && `Agenda item ${t.context.agenda_item}.`, t.screen?.line].filter(Boolean).join(' ');
  const d = ctx.names.director; const n = ctx.names.human;
  const room = [
    `You stand in for ${d}, who is not following the room right now; your answer appears in the room as ${d}'s stand-in.`,
    `If the ask is to show, open or focus something, do it with "show" in the room block; never ask ${n} to do what the room can do. Asked to point at passages, use "highlight". Anything you cannot do (write a file), say so and say who can.`,
    t.floor
      ? `${d} was handed the floor and ${n} is waiting in silence: finish within 30 seconds. Your answer is spoken aloud in ${d}'s voice, introduced as ${d}'s stand-in: put the words to say in the room block ("say", one to three sentences).`
      : `Nobody handed you the floor: "say" in the room block is not spoken; the room shows your answer in the chat.`,
    agentGuide(),
    roomNames(ctx),
  ].filter(Boolean).join('\n');
  return brainPrompt(ctx, `${t.ask}${ctxLines ? `\n\n${ctxLines}` : ''}\n\n(A handoff of kind "${t.expects?.kind || 'other'}" from ${ctx.nameOf(t.from)}. You cannot write files: reply with the answer or the proposed text.)`, t.from, { room });
}

/** a private answer never acts in the room: its room block is stripped and ignored (skill/agent/SKILL.md, 8) */
function plainOf(ctx, target, j) {
  const d = parseDirectives(j.result);
  if (d.directives || d.problems.length) noteProblems(ctx, target.id, ['a private answer never acts in the room: its room block was ignored']);
  return String(d.text || '').trim();
}

/** B230 (Test 5, 13:47:29 and 13:47:45): a private ask's answer takes its card's place (the same id, job-<id>), so the
 *  thinking line becomes the answer where it stood: no "Answered privately." left above it. An empty answer withdraws
 *  the card; a room that is over posts nothing, and the card goes. Private: never in chat.md (persist only for a
 *  private answer with no thread, as before). */
export function privateAnswer(ctx, j, { who, where, text }) {
  const card = j?.id ? { id: `job-${j.id}` } : {}; // a job with no id (never in the room) answers as a new line
  if (!text || !ctx.live()) return card.id ? ctx.chatPost({ ...card, who, via: 'chat', private: true, ...(where || {}), text: '', gone: true }, { persist: false }) : null;
  if (where) return ctx.chatPost({ ...card, who, via: 'chat', private: true, ...where, text }, { persist: false });
  return ctx.chatPost({ ...card, who, via: 'chat', private: true, text: `_Private answer_\n\n${text}` });
}

export function askAgent(ctx, { agent, question, deliver, thread, to }, by) {
  const target = agent ? member(ctx.config, agent) : null;
  if (agent && !target) throw err(404, `no participant "${agent}" (agents: ${ctx.config.participants.filter((p) => p.kind === 'agent').map((p) => p.id).join(', ')})`);
  if (target && target.kind !== 'agent') throw err(400, `"${agent}" is a ${target.kind}, not a background agent`);
  const b = ctx.config.brain;
  // a private thread (chat To:, 9 Dec): the answer goes back into that thread, to the human alone, never to the voice
  const where = thread ? { thread, to } : null;
  if ((!target || target.mode === 'director') && where && deliver === 'none' && by === ctx.humanId) {
    const who = target?.id || ctx.directorId;
    const id = ctx.jobs.start({ runtime: b.runtime, model: b.model, tools: b.allowed_tools, by, agent: who, task: question, prompt: brainPrompt(ctx, question, by), private: true, ...where,
      onDone: (j, ok) => { if (ok) privateAnswer(ctx, j, { who, where, text: String(j.result || '').trim() }); } });
    return { status: 'started', job_id: id, agent: who };
  }
  if (!target || target.mode === 'director') {
    const id = ctx.jobs.start({ runtime: b.runtime, model: b.model, tools: b.allowed_tools, by, agent: ctx.directorId, task: question, prompt: brainPrompt(ctx, question, by),
      onDone: (j, ok) => {
        const mode = deliver || 'when_idle';
        if (mode === 'none') return;
        ctx.inject(ctx.sysItem(ok ? `[DIRECTOR RESULT ${j.id}] For "${question.slice(0, 160)}":\n${j.result}\n(Bring this in at the next natural pause, briefly and in your own words.)`
          : `[DIRECTOR RESULT ${j.id}] The background check "${question.slice(0, 160)}" failed. If it matters, say you could not confirm it.`), ok ? mode : 'no');
      } });
    return { status: 'started', job_id: id, note: 'Running in the background. Say nothing about handing it off; the result arrives as a [DIRECTOR RESULT] message.' };
  }
  // a named agent answers as itself, with its own engine, prompt and conversation memory (contract v1.3)
  // the card's Privately (deliver none, from the human): the answer comes back to the human alone, in the chat, with
  // no doc, no stage change and no event the voices or the record pick up (9 Dec: private asks were public)
  const secret = deliver === 'none' && by === ctx.humanId;
  if (by === ctx.humanId || member(ctx.config, by)?.kind === 'voice') ctx.bench?.yieldTo?.(target.id); // its unasked bench work never makes this wait
  const spec = agentJob(ctx, target, { ask: question, by, onDone: (j, ok) => {
    if (secret && ok) { privateAnswer(ctx, j, { who: target.id, where, text: plainOf(ctx, target, j) }); return; }
    if (!ok || !ctx.live()) return;
    // a private answer never acts in the room: its room block is stripped and ignored (skill/agent/SKILL.md, 8)
    landResult(ctx, target, { ask: question, from: by, expects: { kind: 'research' } }, j.result, j.spec.pen).then((x) => {
      const plan = answerPlan(ctx, target.id, x);
      const aloud = !!target.voice && target.speak_aloud !== false && spokenLines(plan).length > 0;
      if (deliver !== 'none') ctx.inject(ctx.sysItem(`[AGENT ${target.name} ${j.id}] ${x.summary}${x.artifact ? `\n${x.shown === false ? 'Kept as' : 'On the stage'}: ${x.artifact}.` : ''}\n${aloud ? `(${target.name} is saying it aloud itself: say nothing about it.)` : `(Land this at the next seam, one line, as ${target.name}'s, then hand back.)`}`), aloud ? 'no' : deliver || 'no');
      if (plan) return playDirectives(ctx, target.id, plan, { asked: askedToSee(ctx, question), why: `${target.name} answers` });
    }).catch((e) => ctx.bus.emit('system', 'ERROR', `${target.name}'s answer: ${e.message}`));
  } });
  if (secret) { delete spec.pen; Object.assign(spec, { private: true }, where || {}); }
  const id = ctx.jobs.start(spec);
  return { status: 'started', job_id: id, agent: target.id, note: `${target.name} is on it. Say nothing about handing it off; the answer arrives at the next seam as [AGENT ${target.name}].` };
}

// B159: a turn that only checks back on what he just said ("Is that right?", "Does that make sense?", "OK?"): no ask
const CHECK_BACK = /^(?:(?:so|and|but|okay|ok|right|yeah|alright|all right)\s+)*(?:is (?:that|this|it) (?:right|ok|okay|correct|clear|fine|good|alright|all right|true)|(?:does |do )?(?:that|this|it) makes? sense|makes sense|(?:do |did )?you (?:get|got) (?:it|that|me|this)|got (?:it|that)|(?:are )?you with me|(?:right|ok|okay|yeah|yes|correct|clear|alright|all right|good|fine|sure)|you know|(?:sounds?|all) good|(?:can|could) you do (?:that|this|it)|(?:is )?that (?:clear|ok|okay|fine|right))$/i;
export function checksBack(text) {
  const clauses = String(text || '').replace(/[‘’]/g, "'").toLowerCase().split(/[.,;:!?]+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return clauses.length > 0 && clauses.every((c) => CHECK_BACK.test(c));
}

/** The task behind a floor hand-off to a named agent: what the human said lately (their last few turns, oldest first,
 *  so a reference back like "do this" resolves), what is on the stage, and why the host handed it over. One sentence is
 *  one task: the human's own "Alpha, ..." a moment ago is the same task. The title stays the last words only. */
async function floorTask(ctx, t, why, by) {
  const n = ctx.names.human;
  const turns = recentHumanTurns(ctx);
  const h = turns.at(-1)?.text || '';
  const ago = (at) => { const s = Math.max(0, Math.round((Date.now() - at) / 1000)); return s < 5 ? 'just now' : `${s} s ago`; };
  // B153: his last pieces with no reply between them are one dictation: when the last turns would leave some of it out,
  // it goes whole, in his words, after the turns before it
  const run = turns.length ? dictation(ctx) : [];
  const whole = run.length > 1 && run.length > turns.filter((x) => x.at >= run[0].at).length;
  const said = !turns.length ? `${n} wants to hear from you now.`
    : whole ? [...(turns.some((x) => x.at < run[0].at) ? [`${n}'s turns before it, oldest first:`, ...turns.filter((x) => x.at < run[0].at).map((x, i) => `${i + 1}. (${ago(x.at)}) "${x.text}"`)] : []),
      `${n}'s last words, in full: one dictation in ${run.length} pieces over ${Math.max(1, Math.round((run.at(-1).at - run[0].at) / 1000))} s with no reply between them (the end is the latest; his ask is in it):`,
      `"${run.map((x) => x.text).join(' ')}"`].join('\n')
    : turns.length === 1 ? `${n} just said: "${h}"`
    : [`${n}'s last ${turns.length} turns, oldest first (the last one may point back at an earlier one: "this", "that", "it"):`,
      ...turns.map((x, i) => `${i + 1}. (${ago(x.at)}) "${x.text}"${i === turns.length - 1 ? '  <- the latest' : ''}`)].join('\n');
  // B282 (Test 8, t1): "get the slide deck set up at the start so we have a good starting screen" is a stage, never a start
  // (S20 review P2: from this hand-off's own request, his latest turn or the one dictation it ends, never an earlier ask)
  const stage = asksStage(whole ? run.map((x) => x.text).join(' ') : h);
  const ask = [said, stageLine(ctx), stage
    ? `${ctx.nameOf(by)} handed you the floor${why ? `: ${why}` : ''}. ${n} asked you to set it up, not to present: walkthrough.start with "stage": true (step 1's page on screen, no narration, pace wait), say nothing, and wait for ${n}'s go.`
    : `${ctx.nameOf(by)} handed you the floor${why ? `: ${why}` : ''}. Answer ${n} aloud, now.`].filter(Boolean).join('\n');
  const title = `Answering ${n}`; // B59: a card never quotes the human back (the ask carries the words)
  // B120: a hand-off the room steered the host to make is for this turn alone: an earlier task of the same agent (its turns
  // are in the ask) is not its twin
  // B159 (15 Dec 14:51:52-55): his long ask to Alpha made t1, then "Is that right?" was steered to Alpha and the host's
  // hand-off made t2 for the same ask (two chat lines from Alpha). A newest turn that only checks back on what he just
  // said adds no ask of its own: the hand-off is that ask's, so the direct task it made is its twin. Only while that ask
  // is still open (review): once it is answered, "Is that right?" is a follow-up of its own and gets its own task
  const pending = checksBack(h) && (ctx.tasks?.list?.({ open: true }) || []).some((x) => x.to === t.id && x.from === ctx.humanId && !x.bench && !x.context?.bench && !x.private && (ctx.now?.() ?? Date.now()) - Date.parse(x.created) < MERGE_MS);
  const steered = ctx.steeredTurn?.to === t.id && ctx.steeredTurn.turnAt === ctx.lastHuman?.at && !pending ? ctx.lastHuman.at - 1 : null;
  // B153: a hand-off the room made for his turn carries his words as his (from its first snapshot, review P1), so the rest
  // of his ask after a pause joins it in full ("the human went on", tasks.continues), as it does a task he addressed himself
  const his = steered && h ? (whole ? run.map((x) => x.text).join(' ') : h) : null;
  try { return (await ctx.tasks.create({ to: t.id, ask, title, expects: { kind: 'other' }, floor: { by, why: why || null, at: new Date(ctx.now()).toISOString(), ...(stage ? { stage: true } : {}) }, ...(steered ? { since: steered } : {}), ...(h ? { heard: h } : {}), ...(his ? { floorSaid: his } : {}) }, by)).task; }
  catch (e) { ctx.bus.emit('system', 'ERROR', `floor task for ${t.name}: ${e.message}`); return null; }
}
/** B7: the floor is not handed to someone who is not there; the host says so in one line and offers someone else. */
function declineFloor(ctx, t, by, why) {
  const others = othersThan(ctx, t.id);
  ctx.bus.emit(by, 'FLOOR', `${why}: the floor stays with ${ctx.nameOf(by)}`, { data: { kind: 'away', to: t.id, by } });
  return { ok: false, to: t.id, away: true, note: `${why}, so it did not get the floor. Tell ${ctx.names.human} that in one short line, once, and offer ${others.length ? `${others.join(', ')} or yourself` : 'to answer yourself'}. Do not wait for ${t.name}.` };
}

/** B38: a floor hand-off to an attached agent whose live session has not been seen lately. Its floor task goes out at
 *  once (a watching session sees the TASK line), the host says one neutral holding line, and the room waits waitMs: the
 *  first sign of the session (it accepts, asks for the floor, or a heartbeat) gives it the floor; none, and the task is
 *  taken back and the host told, only then, that it is not answering. */
async function awaitSession(ctx, t, why, by, waitMs) {
  const s = Math.round(waitMs / 1000);
  const task = await floorTask(ctx, t, why, by);
  if (!task) return declineFloor(ctx, t, by, `${t.name}'s live session is offline`);
  ctx.bus.emit(by, 'FLOOR', `${t.name} not seen lately: its floor task ${task.id} waits up to ${s} s for its live session`, { data: { kind: 'checking', to: t.id, by, task: task.id, wait_s: s } });
  const was = ctx.floor; // who held it at the hand-off (Alpha, its tour paused): still the one it replaces
  let settled = false;
  const settle = (here) => {
    if (settled) return; settled = true;
    clearTimeout(timer); stop();
    if (!ctx.live?.() || ctx.floorClosed) return;
    const cur = ctx.tasks.get(task.id);
    if (here) {
      ctx.bus.emit(t.id, 'FLOOR', `${t.name}'s live session is here: it takes the floor for ${task.id}`, { data: { kind: 'session_here', to: t.id, by, task: task.id } });
      // it may already hold it (floor.request), or someone else may have taken it meanwhile: never snatch it from them
      if (cur && ['queued', 'accepted', 'working'].includes(cur.status) && (!ctx.floor || ctx.floor.to === by || ctx.floor === was)) giveFloor(ctx, t.id, { by, why });
      return;
    }
    ctx.tasks.cancel(task.id, `${t.name}'s live session did not pick up the floor within ${s} s`).catch(() => {});
    const others = othersThan(ctx, t.id);
    ctx.bus.emit(by, 'FLOOR', `${t.name}'s live session did not answer within ${s} s: the floor stays with ${ctx.nameOf(by)}`, { data: { kind: 'away', to: t.id, by, task: task.id, waited_s: s } });
    if (quietHeld(ctx)) ctx.chatPost?.({ who: 'system', via: 'chat', text: `${t.name} is not answering right now.` }); // shown, not said
    try {
      tellHost(ctx, `[FLOOR] ${t.name}'s live session did not pick up the floor within ${s} s. The floor is yours. Tell ${ctx.names.human} in one short line, once, that ${t.name} is not answering right now, and offer ${others.length ? `${others.join(', ')} or yourself` : 'to take it yourself'}. Do not wait for ${t.name}.`, 'now');
    } catch { /* a full inject queue: the cancel still holds */ }
  };
  const stop = onAgentSeen(ctx, t.id, () => settle(true));
  const timer = setTimeout(() => settle(ctx.tasks.sessionLive(t.id)), waitMs);
  timer.unref?.();
  return { ok: true, to: t.id, holder: 'agent', waiting: true, wait_s: s, task: task.id,
    note: `${t.name} has not been seen in the room for a minute or so; the room gives its live session up to ${s} s to pick this up (${task.id}). ${quietHeld(ctx) ? 'Say nothing now (silent unless named); the task shows on screen.' : `Say one short neutral line now (for example "Over to ${t.name}, one moment."), and nothing about ${t.name} being offline or away.`} Then stay quiet: if it picks up, it speaks; if not, you will be told.` };
}

/** B7: a floor hand-off to a director that is away. Never a silent floor: the host is told to say so in one line. */
async function awayHandoff(ctx, t, why, by) {
  const n = ctx.names.human;
  const seen = ctx.directorSeen ? `last acted at ${new Date(ctx.directorSeen).toTimeString().slice(0, 5)}` : 'it has not acted in this room yet';
  const others = othersThan(ctx, t.id);
  const offer = others.length ? `${others.join(', ')} or yourself` : 'to answer yourself';
  if (awayFloor(ctx) === 'decline' || !ctx.tasks) return declineFloor(ctx, t, by, `${t.name} is away (${seen}): it is not following the room`);
  const task = await floorTask(ctx, t, why, by);
  if (!task) return { ok: false, to: t.id, away: true, note: `${t.name} is away (${seen}) and its stand-in could not start. Tell ${n} in one line, and offer ${offer}.` };
  ctx.bus.emit(by, 'FLOOR', `${t.name} is away (${seen}): its stand-in answers ${task.id} in ${t.name}'s voice when ready`, { data: { kind: 'away', to: t.id, by, task: task.id, standin: true } });
  return { ok: true, to: t.id, away: true, standin: true, task: task.id,
    note: `${t.name} is away (${seen}): it is not following the room. Its stand-in (a background job) is preparing the answer (${task.id}) and says it in ${t.name}'s voice in about 20 s, introduced as the stand-in. Say one short line now: ${t.name} is away and its stand-in will answer in a moment. Then stay silent until it has spoken or ${n} speaks to you.` };
}

/** What the human is looking at, for an ask: the focused artifact (and the one beside it), or none. */
function stageLine(ctx) {
  let v; try { v = ctx.view?.get?.(); } catch { return ''; }
  const tab = v?.stage?.tab; if (!tab) return '';
  const beside = v.stage.beside ? `, with ${v.stage.beside} beside it` : '';
  return v.layout?.stage === 'hidden' ? `The stage is closed; the artifact last on it: ${tab}.` : `On the stage now (what ${ctx.names.human} is looking at): ${tab}${beside}.`;
}

/** Say a line aloud in the agent's own voice (the director's when it has none): TTS, then VOICE, the app's `say`, and
 *  one context copy for the voices. The floor rules are the caller's (room.say, or a granted request). `text` may carry
 *  audio tags (B226): only the TTS input keeps them (renderLine); issueLine and every chat copy strip them. */
function speakAloud(ctx, by, text, options = {}) {
  const chains = (ctx.sayChains ??= new Map());
  const floor = ctx.floor;
  const epoch = ctx.speechEpoch || 0; const stopped = ctx.stoppedAt || 0;
  if (floor?.to === by) floor.pending = (floor.pending || 0) + 1;
  // B131 review: a line still being rendered is known by speaker and ask, so an answer inside the tour can replace it too
  const making = { who: by, id: options.answers || null, task: options.task || null, replaced: false };
  (ctx.rendering ??= new Set()).add(making);
  // Render ahead, but issue in arrival order. Catch early failures while a preceding render is still pending.
  // B66: ready on its first bytes; the rest streams into the same clip while it plays
  let ready = renderLine(ctx, by, text, { early: true }).then((url) => ({ url }), (error) => ({ error }));
  let held = null; // B208: how long it waited for the human's turn to end
  const madeAt = Date.now(); // B243: when the line was made
  const run = async () => {
    try {
      if (options.hold && (ctx.stoppedAt || 0) === stopped) {
        const h = await waitHumanTurn(ctx, { cancelled: () => (ctx.stoppedAt || 0) !== stopped || (ctx.speechEpoch || 0) !== epoch });
        if (h.held_ms > 0) {
          held = { held_ms: h.held_ms, held: `held ${(h.held_ms / 1000).toFixed(1)} s: ${ctx.names.human} was talking${h.talking ? ' (still talking at the cap: the line goes ahead)' : ''}` };
          ctx.bus.emit(by, 'SPEECH', `${ctx.nameOf(by)}'s line ${held.held}`, { data: { held_ms: h.held_ms, talking: h.talking } });
          // B243: held long while he talked: re-checked against what he said before it plays (kept, dropped, rewritten)
          const r = await recheckHeld(ctx, by, text, madeAt);
          if (r.action === 'drop') {
            if (r.post && (ctx.stoppedAt || 0) === stopped && (ctx.speechEpoch || 0) === epoch) ctx.chatPost(r.post); // (B276: not after a Stop)
            const o = owed(ctx, options.answers); if (o?.line === 'waiting') o.line = null;
            return { ok: true, spoken: false, dropped: true, note: `held ${(h.held_ms / 1000).toFixed(1)} s while ${ctx.names.human} talked, then re-checked: stale (${r.why}), not said. Answer what he said instead, if anything.` };
          }
          if (r.action === 'rewrite' && r.text && r.text !== text) { text = r.text; ready = renderLine(ctx, by, text, { early: true }).then((url) => ({ url }), (error) => ({ error })); held = { ...held, rewritten: text }; }
        }
      }
      // S18 review (P1): he asked for a moment: a line ready to go waits until he speaks again (kept, never dropped), the
      // floor holder's too; then it is re-checked like any held line
      if (roomPaused(ctx)) {
        const waitedMs = await waitPause(ctx, { cancelled: () => (ctx.stoppedAt || 0) !== stopped || (ctx.speechEpoch || 0) !== epoch });
        if (waitedMs > 0) ctx.bus.emit(by, 'SPEECH', `${ctx.nameOf(by)}'s line held ${(waitedMs / 1000).toFixed(1)} s: ${ctx.names.human} had asked for a moment (B266)`, { data: { paused_ms: waitedMs } });
      }
      const { url, error } = await ready;
      if (error) { const o = owed(ctx, options.answers); if (o?.line === 'waiting') o.line = null; throw error; } // nobody is saying it after all
      const broke = brokenClip(ctx, url); // while it waited behind an earlier line
      if (broke) throw broke;
      ctx.requireLive();
      if ((ctx.speechEpoch || 0) !== epoch) return { ok: true, spoken: false, note: 'the room ended before this line was ready' };
      if ((ctx.stoppedAt || 0) !== stopped) { // Stop was pressed while it was being made: it is over too
        answerHeard(ctx, options.answers);
        const why = ctx.stoppedWhy || `${ctx.names.human} pressed Stop`; // (or said stop, B124)
        ctx.chatPost?.({ who: by, text: `${stripTags(text)}\n\n_(not said aloud: ${why})_`, via: 'chat' });
        return { ok: true, spoken: false, note: `${why} before it was ready: it is in the chat` };
      }
      if (making.replaced) return { ok: true, spoken: false, note: making.why || 'replaced by your answer inside the tour: not said twice' };
      if (options.task && ctx.tasks?.get?.(options.task)?.status === 'cancelled') return { ok: true, spoken: false, cancelled: true, note: `${options.task} was cancelled before this line was ready: not said` };
      const { cancelled, ...issue } = options;
      if (cancelled?.()) return { ok: true, spoken: false, withdrawn: true, note: 'withdrawn before it was said' };
      issueLine(ctx, by, text, url, issue);
      return { ok: true, spoken: true, url, clients: ctx.bus.clients.size };
    } finally {
      ctx.rendering.delete(making);
      if (floor?.to === by) {
        floor.pending -= 1;
        if (ctx.floor === floor && !floor.pending && !floor.clips.size && (floor.auto || floor.releasing)) finishFloor(ctx, 'its lines are done');
        else if (ctx.floor === floor && answeredFloor(ctx, floor)) finishFloor(ctx, 'its answer is done'); // B146: a line that never played (dropped, failed)
      }
    }
  };
  const runHeld = () => run().then((r) => (held && r && typeof r === 'object' ? { ...r, ...held } : r));
  const next = (chains.get(by) || Promise.resolve()).then(runHeld, runHeld);
  chains.set(by, next);
  const clear = () => { if (chains.get(by) === next) chains.delete(by); };
  next.then(clear, clear);
  return next;
}
const clipMsOfBytes = (n) => (n * 8) / 128;
// v1.9: one quiet RT line per rendered clip (each render is billed once; a copied clip is not rendered again):
// seconds from the mp3 (every provider's clip is 128 kbps mp3, server/providers.mjs tts), at server/prices.mjs list
// prices. B226: `sent` is what the provider was sent (ElevenLabs bills its audio tags as characters too): OpenAI and
// Gemini by text tokens (about chars/4) and audio, ElevenLabs per character.
function meterSpeech(ctx, by, model, sent, size, partial = false, voice = undefined) {
  try {
    const seconds = Math.round(clipMsOfBytes(size) / 100) / 10; const chars = String(sent).length;
    const { usd: cost } = ttsCost(model, { chars, seconds });
    const c = ctx.state.counters;
    c.tts_seconds = Math.round(((c.tts_seconds || 0) + seconds) * 10) / 10; c.tts_usd = Math.round(((c.tts_usd || 0) + cost) * 1e6) / 1e6;
    c.cost_usd = Math.round(((c.cost_usd || 0) + cost) * 1e5) / 1e5; ctx.saveState();
    ctx.bus.emit(by || 'system', 'RT', `tts ${seconds}s ~$${cost.toFixed(4)} (${model})`, { data: { tts: true, provider: ttsProvider(model), model, ...(voice ? { voice } : {}), seconds, input_tokens: Math.ceil(chars / 4), chars, cost_usd: cost, ...(partial ? { partial: true } : {}) } });
  } catch { /* metering never breaks speech */ }
}
const voiceOf = (ctx, by) => { const p = member(ctx.config, by); return p?.voice ? p : member(ctx.config, ctx.directorId) || {}; };
/** A line rendered to audio in the speaker's voice (the director's when it has none) -> its /audio/ url, once the file is
 *  written; `early` (B66): as soon as its first bytes are in, the rest growing under the same url (server/clips.mjs).
 *  A walkthrough renders all its lines this way up front, then issues each when its step comes. */
export async function renderLine(ctx, by, text, { name, early = false } = {}) {
  const d = voiceOf(ctx, by);
  const ac = new AbortController(); ctx.tts.add(ac); // room.end aborts pending speech
  const model = providers.ttsModelOf(d.tts_model); // B226: Gemini Flash-Lite unless the agent names another
  // OpenAI gets a default style; Gemini's guide says to start with an empty style (a persona there drifts the voice)
  const instructions = d.tts_instructions || (providers.ttsProvider(model) === 'openai' ? 'Calm, crisp and warm. A trusted colleague stepping in briefly. Natural pace, no theatrics.' : '');
  const pronounce = ctx.config.tts_pronounce;
  const voice = castVoiceOf(ctx, d, model); // B226: its own voice when it fits the provider, else the room's cast for it
  const clip = startClip(ctx, name || clipName(), async (add) => {
    let size = 0; let whole = false;
    try {
      await providers.tts({ text, model, voice, signal: ac.signal, instructions, tag: d.tts_tag, who: [d.id, d.name], pronounce,
        onChunk: (b) => { size += b.length; add(b); } });
      whole = true;
    } finally {
      ctx.tts.delete(ac);
      if (size) meterSpeech(ctx, by, model, providers.ttsInput({ text, model, tag: d.tts_tag, instructions, pronounce }).text, size, !whole, providers.ttsVoice(model, voice, [d.id, d.name])); // v1.11: what a rendered line cost (the ledger's tts rows); one that broke off cost what arrived
    }
    ctx.requireLive(); // the room may have ended while TTS ran
    for (const n of clip.names) onClipWhole(ctx, `/audio/${n}`, clipMsOfBytes(size));
  });
  return early ? clip.first : clip.whole;
}
/** The same audio under a fresh url (a clip has one fate: a replayed line is a new clip) */
export const cloneLine = copyClip;
/** The thin host's few words (contract v1.8, host.mode "thin"): no realtime voice, so the host speaks like an agent,
 *  a TTS clip in its own voice (its participant's voice, gpt-4o-mini-tts unless tts_model says otherwise). The floor
 *  rules are the caller's (server/thin-room.mjs speaks only when the host is not gated). */
/** `cancelled`: asked once the line is ready, before it is issued (B219 review: a time nudge whose item closed meanwhile) */
/** A host line's cache key: the speech model and the voice it really renders in (the cast voice when the host has none
 *  of its own that fits, which a recast can change), and the words (S17 review: a recast host replayed a clip in the
 *  voice it had before) */
export function hostLineKey(ctx, text) {
  const h = host(ctx.config); const model = providers.ttsModelOf(h.tts_model);
  return `${model}|${providers.ttsVoice(model, castVoiceOf(ctx, h, model), [h.id, h.name])}|${text}`;
}
export async function hostSay(ctx, text, { cancelled } = {}) {
  const h = host(ctx.config);
  const ready = ctx.hostLines?.get(hostLineKey(ctx, text));
  if (!ready) return speakAloud(ctx, h.id, text, cancelled ? { cancelled } : {});
  // a line rendered ahead (the hearing check): a fresh copy, so it plays at once (a clip has one fate)
  const url = await cloneLine(ctx, await ready);
  ctx.requireLive();
  if (cancelled?.()) return { ok: true, spoken: false, withdrawn: true, note: 'withdrawn before it was said' };
  issueLine(ctx, h.id, text, url);
  return { ok: true, spoken: true, url, clients: ctx.bus.clients.size };
}
/** Render a host line ahead (10 Dec e2e: TTS was 1.3 s of the 1.8 s from end of speech to "Yes, I hear you.") */
export function prerenderHostLine(ctx, text) {
  const h = host(ctx.config);
  const key = hostLineKey(ctx, text);
  const lines = (ctx.hostLines ??= new Map());
  if (!lines.has(key)) {
    const p = renderLine(ctx, h.id, text, { early: true, name: `host-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 10)}.mp3` });
    lines.set(key, p);
    p.then((url) => growing(ctx, url)?.whole).catch(() => lines.delete(key)); // rendered on demand next time
  }
  return lines.get(key);
}
/** A rendered line, said now: VOICE, the app's say, and one context copy for the voices */
/** `again`: the same line re-issued because nobody heard the first clip (a walkthrough resumed, B16): the voices
 *  already have its context copy, so they do not get a second one. */
export function issueLine(ctx, by, tagged, url, { again = false, resend = false, ...options } = {}) {
  const text = stripTags(tagged); // B226: what was heard, without its audio tags, for the feed, the app, the captions and the voices
  // B288 review: the same clip sent to the app again (its first say never reached a tab): no second VOICE, no second
  // utterance in the record, nothing new for the floor or the voices
  if (resend) return void ctx.bus.push('say', { url, text, by, ...options, resend: true });
  ctx.bus.emit(by, 'VOICE', text, { data: { url, voice: voiceOf(ctx, by).voice, ...options, ...(again ? { again: true } : {}) } });
  onClipIssued(ctx, by, url, text, { ack: !!options.ack, answers: options.answers, again, task: options.task || null });
  // B120 (b): a line of a speaker he is addressing (named or steered to in the last minute, or holding the floor): the app
  // waits longer for it behind the host's own voice (logic.ts, behindHost)
  ctx.bus.push('say', { url, text, by, ...options, ...(!options.ack && by && addressedRecently(ctx, by) ? { addressed: true } : {}) });
  growing(ctx, url)?.whole.catch((e) => brokeOff(ctx, by, text, url, e, options));
  if (!again) ctx.inject(ctx.sysItem(by === ctx.directorId || !by ? `[DIRECTOR said aloud] ${text}` : `[${ctx.nameOf(by)} said aloud] ${text}`), 'no', { to: 'all' });
}

/** B66: a line was already on its way when its audio broke. Its speaker had its answer ("spoken") by then, so the feed
 *  says so, and the words nobody heard are kept in the chat like any other line that was not said (B56). */
function brokeOff(ctx, by, text, url, e, { ack = false } = {}) {
  // the room ended, or the human had already cut it: speech stopping is the point
  if (ctx.live?.() === false || clipOf(ctx.bus, url).final) return;
  ctx.bus.emit('system', 'ERROR', `${ctx.nameOf(by)}'s line broke off (${e.message}): ${text.length > 80 ? `${text.slice(0, 78).trimEnd()}...` : text}`, { data: { url, broke: true } });
  if (!ack) ctx.chatPost?.({ who: by, text: `${text}\n\n_(its audio broke off: this is the whole line)_`, via: 'chat' });
}

// keyOf in app/src/lib/threads.ts: a private thread is its member ids, unique, sorted, joined with ","
export const threadKey = (ids) => [...new Set(ids)].sort().join(',');
const PRIVATE_HISTORY = 12;

/** A private chat message (the To: picker, design conn-calm-states/08): to one agent or a few, never the voice.
 *  It is posted to the human's chat only (private, to, thread), kept off the feed, the record, chat.md and every
 *  voice inject, and each recipient gets it as a secret ask carrying the thread so far; each answer lands in the thread. */
async function privateChat(ctx, text, attachments, ids, by) {
  const n = ctx.names;
  const to = [...new Set(ids)];
  for (const id of to) {
    const p = member(ctx.config, id);
    if (!p || p.kind !== 'agent') throw err(400, `"${id}" is not an agent in this room: a private message goes to agents only`);
  }
  const thread = threadKey(to);
  const names = to.map(ctx.nameOf);
  const earlier = ctx.chatList().filter((m) => m.private && m.thread === thread && !m.job).slice(-PRIVATE_HISTORY);
  const msg = ctx.chatPost({ who: by, text, via: 'chat', private: true, to, thread, ...(attachments.length ? { attachments } : {}) }, { persist: false });
  const att = attachments.length ? `\n(attached: ${attachments.map((a) => `attachments/${a.name}`).join(', ')})` : '';
  const history = earlier.map((m) => `${m.who === by ? n.human : ctx.nameOf(m.who)}: ${String(m.text || '').trim()}`).join('\n');
  const jobs = [];
  for (const id of to) {
    const others = names.filter((x) => x !== ctx.nameOf(id));
    const question = [
      `A PRIVATE message from ${n.human} to ${others.length ? `you and ${others.join(' and ')}` : 'you alone'}. Nobody else sees it: not ${n.voice} (the voice host), not the room. Answer ${n.human} directly; never post it to the room, put it on the stage or ask for it to be said aloud.`,
      history && `The private thread so far (latest last):\n${history}`,
      `${n.human} now writes:\n${text}${att}`,
      others.length ? `${others.join(' and ')} answer${others.length === 1 ? 's' : ''} separately; keep yours short and your own.` : '',
    ].filter(Boolean).join('\n\n');
    try {
      if (member(ctx.config, id).remote) jobs.push((await ctx.tasks.create({ to: id, ask: question, expects: { kind: 'other' }, private: { thread, to } }, by)).task.id); // its own queue, kept private
      else jobs.push(askAgent(ctx, { agent: id, question, deliver: 'none', thread, to }, by).job_id);
    }
    catch (e) { ctx.chatPost({ who: 'system', via: 'chat', private: true, to, thread, text: `Not sent to ${ctx.nameOf(id)}: ${e.message}` }, { persist: false }); }
  }
  return { id: msg.id, private: true, thread, to, jobs };
}

/** B284 (17 Dec, Test 8, 20:15:08: only the human sends privately): the director's private note to one agent in the room.
 *  It lands in that agent's private thread (the human sees it, as he sees everything; never the voice, the feed or the
 *  record). One agent at a time.
 *  S23 B309: a note is context, never a task (named-agents.mjs addNote): no task, no job, no busy state. A live session
 *  is told one waits (a NOTE line on its watch, without the words) and reads it with note.read; a job agent's next job
 *  carries it in its prompt. To ask an agent for work or an answer, the director uses task.create. */
async function directorNote(ctx, text, ids, by) {
  const to = [...new Set(ids)];
  if (to.length !== 1) throw err(400, 'a private note from the director goes to one agent at a time (to: one agent id)');
  const id = to[0]; const p = member(ctx.config, id);
  if (!p || p.kind !== 'agent' || id === by) throw err(400, `"${id}" is not another agent in this room: a private note goes to one agent`);
  // S23 review P2: a remote agent has no note.read (it acts only through its token): its note goes with the next work it
  // claims; one revoked never reads it, so it is refused, not reported delivered
  const remote = !!p.remote;
  if (remote && p.remote.status === 'revoked') throw err(409, `${p.name} was revoked: a note would never reach it`);
  const thread = threadKey(to);
  const msg = ctx.chatPost({ who: by, text, via: 'chat', private: true, to, thread }, { persist: false });
  const n = addNote(ctx, id, by, text);
  const live = !remote && !!(ctx.tasks?.attached?.(id) || ctx.tasks?.sessionLive?.(id));
  ctx.bus.emit(by, 'NOTE', `${ctx.nameOf(by)} left ${p.name} a private note: context, not a task (${remote ? 'it comes with the next work it claims' : 'read it with note.read'})`, { data: { note: n.id, to: id, from: by, private: true, live, ...(remote ? { remote: true } : {}) } });
  return { id: msg.id, private: true, thread, to, note: n.id, task: null,
    delivered: live ? 'session' : remote ? 'next_claim' : 'next_job',
    hint: `A note is context for ${p.name}, never a task: no task, no job, no answer. ${live ? `${p.name}'s live session reads it now (note.read).` : remote ? `${p.name} is a remote agent: it reads it with the next task it claims.` : `${p.name} reads it with its next ask.`} To ask ${p.name} for work or an answer, use task.create.` };
}

async function humanChat(ctx, text, attachments, by, privateTo) {
  if (privateTo?.length) return privateChat(ctx, text, attachments, privateTo, by);
  const n = ctx.names; const roster = ctx.config.participants;
  ctx.bus.newTurn();
  ctx.lastHuman = { text, at: Date.now() }; // typed turns count like spoken ones (asks to show, to end)
  // B120: who his last turns spoke to (read before this turn joins them); its own recipients (a direct address, @mentions
  // in any of their written forms) are resolved first, and a turn that names someone inherits nothing
  const named0 = (() => { const d = requestOf(ctx, text)?.to; if (d) return [d]; return roster.filter((p) => p.kind === 'agent' && mentions(text, p.name)).map((p) => p.id); })();
  const addressee = recentAddressee(ctx, text, Date.now(), named0.length ? named0 : null);
  const turn = onHumanTurn(ctx, text, { typed: true }); // who it names, quiet on or off, the floor back to the voice (v1.4)
  noteTurnTarget(ctx, text, 'tourTo' in turn ? turn.tourTo : addressee ?? turnTarget(ctx, text, named0.length ? named0 : null));
  // B129: typed "what's going on?" about an agent at work: the room answers from its status, no task, no job
  const about = named0.length === 1 ? named0[0] : turnTarget(ctx, text, named0.length ? named0 : null) || addressee;
  const progress = !!about && !turn.control && !turn.cancelled && ctx.live() && !!ctx.holding?.progress?.(text, about);
  if (addressee && !turn.control && !turn.cancelled && ctx.live()) steerToAddressee(ctx, addressee, progress ? '' : text); // before the host reads the chat line
  for (const id of [...(turn.cancelled || []), ...(turn.stopped || [])]) if (ctx.tasks?.get(id)) await ctx.tasks.stop(id, { note: `${ctx.names.human} called it off` }, by).catch(() => {});
  // a numbered list pasted while there is no agenda becomes the agenda
  const pasted = [...text.matchAll(/^\s*\d+[.)]\s+(.+?)\s*$/gm)].map((m) => m[1]);
  const lines = text.split('\n').filter((l) => l.trim());
  const msg = ctx.chatPost({ who: by, text, via: 'chat', ...(attachments.length ? { attachments } : {}) });
  if (!ctx.agenda.list().length && pasted.length >= 2 && pasted.length >= lines.length - 2) {
    for (const t of pasted) await ctx.agenda.addItem({ text: t }, by);
    ctx.bus.emit(by, 'CHAT', `${n.human}: (pasted ${pasted.length} agenda items)`, { data: { msg } });
    ctx.inject(ctx.sysItem(`[AGENDA SET] ${n.human} pasted a numbered list in the chat; it is now the agenda:\n${ctx.agenda.text()}\nAcknowledge in one line and start with item 1.`), 'when_idle');
    return { id: msg.id };
  }
  const to = turn.cancelled || turn.stop || turn.control || progress ? [] : roster.filter((p) => p.kind !== 'human' && mentions(text, p.name)).map((p) => p.id); // a call-off is nobody's new task
  const hostV = host(ctx.config); let job = null; let task = null;
  // "Gemini, dig into X" (or "Claude, ..."), typed like spoken: a task to that agent (contract v1.3)
  const direct = ctx.tasks && ctx.live() && !turn.control && !turn.cancelled && !progress ? requestOf(ctx, text) : null; // a walkthrough control is not a task (B125: nor only "Name, ...")
  if (direct) { const i = to.indexOf(direct.to); if (i >= 0) to.splice(i, 1); to.unshift(direct.to); } // the addressee first: "Gemini, compare with @Hermes" is Gemini's
  // S23 B308: typed "all of you, review this": one task per agent, as spoken (an @mention or a name among them is one of them)
  const group = ctx.tasks && ctx.live() && !turn.control && !turn.cancelled && !turn.stop && !progress && !('tour' in turn) && !ctx.walk?.running?.() && !to.includes(hostV.id) ? everyAgentAsk(ctx, text) : null;
  if (group) { to.splice(0, to.length, ...group); const made = await fanOut(ctx, group, text, `chat:${msg.id}`); task = made.filter(Boolean).map((x) => x.id).join(',') || null; }
  // S25 B333: several agents, each asked for its own part: a task each, typed as spoken
  const each = !group && ctx.tasks && ctx.live() && !turn.control && !turn.cancelled && !turn.stop && !progress && (!('tour' in turn) || turn.tour === 'routed') ? askedEach(ctx, text) : null;
  if (each) { const ids = each.map((x) => x.to); to.splice(0, to.length, ...ids); const made = await fanOut(ctx, ids, text, `chat:${msg.id}`, { parts: Object.fromEntries(each.map((x) => [x.to, x.part])) }); task = made.filter(Boolean).map((x) => x.id).join(',') || null; }
  for (const id of group || each ? [] : to) {
    const p = member(ctx.config, id);
    if (p.kind !== 'agent') continue;
    if (ctx.tasks && (direct?.to === id || namedAgent(ctx, id))) {
      if (task) continue; // one ask, one task
      const ask = direct?.to === id ? direct.ask : text.replace(new RegExp(`@${esc(p.name).replace(/\s+/g, '[\\s_-]?')}`, 'ig'), '').trim();
      try { task = (await ctx.tasks.create({ to: id, ask, expects: { kind: 'other' }, ...(direct?.to === id ? { addressedTurn: `chat:${msg.id}` } : {}) }, by)).task.id; } catch (e) { ctx.bus.emit('system', 'ERROR', `chat handoff: ${e.message}`); }
      continue;
    }
    // B182 (16 Dec 22:18:09): "What's that then @Claude?" started a read-only job (j4) while the attached director answered
    // too: two answers. The director, here (watching or acting lately), gets the line on its watch (to_director) and
    // answers itself; a job stands in only while it is away.
    if (p.mode === 'director' && (directorHere(ctx) || !(RESEARCH.test(text) && ctx.config.director_chat_jobs !== false))) continue;
    const q = text.replace(new RegExp(`@${esc(p.name).replace(/\s+/g, '[\\s_-]?')}`, 'ig'), '').trim();
    // a remote agent gets the ask as a task in its queue (contract v1.3); a refusal is said in the chat
    if (p.remote) {
      if (task) continue; // one ask, one task: "Gemini, compare with @Scout" is Gemini's
      try { task = (await ctx.tasks.create({ to: id, ask: q || text, expects: { kind: 'research' } }, by)).task.id; }
      catch (e) { ctx.chatPost({ who: 'system', via: 'chat', text: `Not sent to ${p.name}: ${e.message}` }); ctx.bus.emit('system', 'ERROR', `chat to ${p.name}: ${e.message}`); }
      continue;
    }
    // B188 (16 Dec 21:18:20): j4's answer, already on its chat card, came back to Conn as a [DIRECTOR RESULT] to bring in
    // when idle; Conn's reply to it (muted, $0.075) swallowed the over-time nudge. A chat job answers in the chat only
    try { job = askAgent(ctx, { agent: p.mode === 'director' ? undefined : id, question: `${n.human} asked in chat: ${q}`, ...(p.mode === 'director' ? { deliver: 'none' } : {}) }, by).job_id; } catch (e) { ctx.bus.emit('system', 'ERROR', `chat job: ${e.message}`); }
  }
  ctx.bus.emit(by, 'CHAT', `${n.human}${to.length ? ` to ${to.map(ctx.nameOf).join(' and ')}` : ''}: ${text}${attachments.length ? ` [attached: ${attachments.map((a) => a.name).join(', ')}]` : ''}${job ? ` [job ${job} started]` : ''}${task ? ` [task ${task}]` : ''}`, { data: { msg, to, to_director: to.includes(ctx.directorId), job, ...(task ? { task } : {}) } });
  const att = attachments.length ? `\n(attached: ${attachments.map((a) => a.name).join(', ')})` : '';
  const others = to.filter((id) => id !== hostV.id);
  const note = others.length && !to.includes(hostV.id) ? `\n(This was addressed to ${others.map(ctx.nameOf).join(' and ')}, not you. Don't answer it.${task ? ` ${others.map(ctx.nameOf).join(' and ')} has it as ${task}.` : ''})` : '';
  if (ctx.view.get().pause) await ctx.view.setPause(null, by, 'the human spoke');
  ctx.turns?.human(text);
  // (a typed stop, or a walkthrough control the room already did, is context only: nobody answers it, B124)
  ctx.inject(ctx.userItem(`[CHAT from ${n.human}] ${text}${att}${note}`), !turn.stop && !turn.control && (to.includes(hostV.id) || !to.length) ? 'when_idle' : 'no');
  return { id: msg.id, ...(job ? { job } : {}), ...(task ? { task } : {}) };
}

// settings the app or director may change, and when each applies
const SETTABLE = [['title', 'next_session'], ['playbook', 'next_session'], ['transcription', 'next_session'], ['brain', 'now'], ['research', 'now'],
  ['images', 'now'], ['illustrate', 'now'], ['tts_pronounce', 'now'], ['attachments', 'now'], ['search_roots', 'now'], ['memory_roots', 'now'], ['director_chat_jobs', 'now'], ['room', 'now'], ['layout', 'next_session'], ['host', 'now'], ['meeting', 'now'], ['panel', 'now']];
const PARTICIPANT_FIELDS = { name: 'next_session', voice: 'now', model: 'next_session', eagerness: 'now', patience_ms: 'now', mic_filter: 'now', context_tokens: 'next_session', speak_aloud: 'now', tts_model: 'now', tts_instructions: 'now', tts_tag: 'now', voice_hint: 'now', effort: 'now', attached: 'now', paused: 'now' }; // attached: a live session is this agent (its tasks wait for it, no read-only stand-in); paused: a local agent takes no new work (the orb menu, 10 Dec)
// A paired phone (contract v1.3) changes how the room sounds and looks, never what its jobs on the laptop can reach.
export function deviceLocked(patch) {
  const out = ['search_roots', 'memory_roots', 'playbook', 'runtimes_allowed', 'port', 'tailnet'].filter((k) => isObj(patch) && k in patch);
  if (isObj(patch?.brain)) for (const f of Object.keys(patch.brain)) if (f !== 'model') out.push(`brain.${f}`);
  return out;
}
const deviceGuard = (call, what = 'Devices are managed') => { if (call.device) throw err(403, `${what} on the laptop, not from a paired phone`); };

// one settings change at a time, an undo's look at what it would put back included (review of round 5, part 2: 9)
const settingsTurn = (ctx, fn) => { const p = (ctx.settingsChain || Promise.resolve()).then(fn, fn); ctx.settingsChain = p.catch(() => {}); return p; };
const applySettings = (ctx, patch, call) => settingsTurn(ctx, () => applyNow(ctx, patch, call));
async function applyNow(ctx, patch, call, { undoing = false } = {}) {
  const before = ctx.config;
  // v1.10: who may give the human their mic back is the human's own choice, never an agent's
  if (call.kind !== 'human' && isObj(patch?.room) && 'unmute_by' in patch.room) throw err(403, 'room.unmute_by is the human\'s own setting: only they can change who may unmute them');
  const locked = call.device ? deviceLocked(patch) : [];
  if (locked.length) throw err(403, `change ${locked.join(', ')} on the laptop: a paired phone cannot widen what the room's jobs can reach`);
  const applied = []; const ignored = []; let applies = 'now';
  const later = (a) => { if (a === 'next_session') applies = 'next_session'; };
  // read, merge, validate and write config.json in one transaction through the store
  await ctx.store.serial('config.json', async () => {
    const text = await ctx.store.readText('config.json');
    let raw = {};
    if (text.trim()) { try { raw = JSON.parse(text); } catch (e) { throw err(409, `config.json is not valid JSON (${e.message}); fix it by hand first`); } }
    raw = migrate(raw);
    if (!Array.isArray(raw.participants)) raw.participants = defaults().participants;
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'captions' || k === 'theme') continue;
      if (k === 'participants') {
        const entries = Array.isArray(v) ? v : Object.entries(v || {}).map(([role, p]) => ({ ...p, id: idOf(ctx.config, role) }));
        for (const p of entries) {
          const t = raw.participants.find((x) => x.id === p?.id);
          if (!t) { ignored.push(`participants.${p?.id}`); continue; }
          for (const [f, val] of Object.entries(p)) {
            if (f === 'id') continue;
            if (!PARTICIPANT_FIELDS[f]) { ignored.push(`participants.${p.id}.${f}`); continue; }
            if (val === null && undoing) delete t[f]; else t[f] = val; // undone: back to the default it had
            applied.push(`participants.${p.id}.${f}`); later(PARTICIPANT_FIELDS[f]);
          }
        }
        continue;
      }
      const rule = SETTABLE.find(([n]) => n === k);
      if (!rule) { ignored.push(k); continue; }
      raw[k] = isObj(v) && isObj(raw[k]) ? { ...raw[k], ...v } : v; applied.push(k); later(rule[1]);
      if (undoing && isObj(raw[k])) for (const f of Object.keys(raw[k])) if (raw[k][f] === null && isObj(v) && f in v) delete raw[k][f];
    }
    if (!applied.length) return;
    try { buildConfig(ctx.dir, raw); } catch (e) { throw err(400, `settings rejected: ${e.message.replace(/^config\.json: /, '')}`); } // validate before writing
    await ctx.store.write('config.json', JSON.stringify(raw, null, 2) + '\n', { held: true });
  });
  const voiceBefore = new Map(ctx.config.participants.map((p) => [p.id, p.voice]));
  if (applied.length) await ctx.reload();
  // v1.4: an agent that just got its own voice is announced to the realtime voices, so the host does not restate it
  for (const k of applied) {
    const m = k.match(/^participants\.([^.]+)\.voice$/); if (!m) continue;
    const p = member(ctx.config, m[1]);
    if (!p || p.kind === 'voice' || !p.voice || voiceBefore.get(p.id) === p.voice || !ctx.live?.()) continue;
    capabilityFact(ctx, `${p.name} can now speak aloud in its own voice. When it speaks, you heard it: don't restate or paraphrase what it said.`);
  }
  // v1.5: other changes to what the room can do reach the voices as facts too
  for (const k of applied) {
    const m = k.match(/^participants\.([^.]+)\.speak_aloud$/); if (!m) continue;
    const p = member(ctx.config, m[1]); if (!p || p.kind === 'voice') continue;
    capabilityFact(ctx, p.speak_aloud === false ? `${p.name} no longer speaks aloud: its answers come in the chat.` : `${p.name} may speak aloud again.`);
  }
  if (applied.some((k) => k === 'search_roots' || k === 'memory_roots')) {
    const roots = [...ctx.config.search_roots, ...ctx.config.memory_roots];
    capabilityFact(ctx, roots.length ? `The room's agents can now read these folders: ${roots.join(', ')}.` : 'The room\'s agents can read only the session folder now.');
  }
  // v1.7: the host's mode applies now: the live session gets its new instructions and output cap at once
  if (applied.includes('host')) ctx.memory?.refresh?.('host', { now: true });
  if (typeof patch.captions === 'boolean') { await ctx.view.change({ captions: patch.captions }, call.by, { human: call.kind === 'human' }); applied.push('captions'); }
  if (THEMES.includes(patch.theme)) { await setUi(ctx, { theme: patch.theme }, call); applied.push('theme'); } // v1.10: the theme is a ui.set field
  ctx.bus.emit(call.by, 'SETTINGS', applied.length ? `${applied.join(', ')} (applies ${applies === 'now' ? 'now' : 'on next session'})` : 'no change', { data: { patch, applied, ignored, applies } });
  ctx.bus.push('config', { config: ctx.config, names: ctx.names });
  ctx.settingsLog?.touch(applied, patch, { human: call.kind === 'human', before, after: ctx.config });
  if (call.kind === 'agent' && !undoing) ctx.settingsLog?.record(call.by, patch, applied, { before, after: ctx.config, applies }); // B97: he is told, once, and can undo it
  return { ok: true, applies, applied, ...(ignored.length ? { ignored } : {}) };
}

// background image work (never blocks the voice): a media job under the same scheduler as the runtimes (cap,
// queue, cancellation, shutdown); it returns at once and lands on the stage when done
function background(ctx, call, label, work) {
  const id = ctx.jobs.start({ task: label, label, by: call.by, agent: call.by, work, onDone: (j, ok) => {
    if (!ctx.live()) return;
    if (!ok) { ctx.inject(ctx.sysItem(`[IMAGE failed] ${label}: ${j.result.slice(0, 200)}`), 'no'); return; }
    ctx.view.change({ focus: j.result }, call.by, { human: false, reason: label }).catch(() => {});
    ctx.inject(ctx.sysItem(`[IMAGE ready] ${j.result} is on screen (${label}).`), 'no');
  } });
  return { status: 'started', id, note: 'Working in the background; it appears on screen when ready. Keep talking.' };
}
async function uniqueName(ctx, base, ext) {
  for (let i = 1; ; i++) { const n = `${base}${i > 1 ? `-${i}` : ''}.${ext}`; if (!ctx.artifacts.find(n) && !(await ctx.store.stat(`artifacts/${n}`))) return n; }
}

// ---------- docs: versions and comments ----------
// the doc a call means: a name (exact or fuzzy), else the artifact on stage
function docName(ctx, ref) {
  const a = ctx.artifacts.find(ref || ctx.view.get().stage.tab);
  if (!a) throw err(ref ? 404 : 400, ref ? `no artifact "${ref}"` : 'no doc on screen: name the artifact');
  return a.id;
}
function pageName(ctx, ref) { const name = docName(ctx, ref); if (!isPage(name)) throw err(415, `${name} is not a page: parts and controls are for .html artifacts`); return name; }
const clip = (s, n = 100) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };
const NAME = TEXT('Artifact name', 200);
const VERSION = (d) => int(d, { minimum: 1 });

async function addComment(ctx, a, call) {
  const name = docName(ctx, a.name);
  if (!a.quote?.trim() && !(a.part && isPage(name))) throw err(400, isPage(name) ? 'say what it is about: part (a name from artifact.parts) or quote' : 'quote is required: the passage the comment is about');
  let to;
  if (a.to) {
    const p = ctx.config.participants.find((x) => x.id === a.to || x.name.toLowerCase() === a.to.toLowerCase()) || member(ctx.config, idOf(ctx.config, a.to));
    if (!p || p.kind !== 'agent') throw err(400, `"${a.to}" is not an agent in this room`);
    to = p.id;
  }
  if (a.kind === 'comment' && !a.text?.trim()) throw err(400, 'a comment needs text');
  const by = call.kind === 'voice' ? ctx.humanId : call.by; // the voice pins the human's words
  const c = await ctx.comments.add(name, { ...a, text: a.text?.trim(), kind: a.kind || (a.text?.trim() || to ? 'comment' : 'highlight'), to }, by);
  const who = ctx.nameOf(by); const spot = c.anchor.part ? `${c.anchor.kind} ${c.anchor.part}` : ''; const q = c.anchor.quote ? `"${clip(c.anchor.quote)}"${spot ? ` (${spot})` : ''}` : `the ${spot}${c.anchor.label && c.anchor.label !== c.anchor.part ? ` ("${clip(c.anchor.label, 60)}")` : ''}`;
  const data = { name, comment: c, from_kind: kindOf(ctx, by), ...(call.kind === 'voice' ? { via: 'voice' } : {}) };
  ctx.bus.push('comments', { name });
  let task = null;
  if (to) {
    ctx.bus.emit(by, 'ASK', `${who} to ${ctx.nameOf(to)}, on ${name} ${q}: ${c.text || '(see the passage)'} [${c.id}]`, { data: { ...data, to } });
    if (ctx.tasks?.create) {
      try { task = (await ctx.tasks.create({ to, ask: c.text || `Look at ${q} in ${name}`, context: { artifact: name, quote: c.anchor.quote || c.anchor.label, ...(c.anchor.part ? { part: c.anchor.part } : {}), comment: c.id }, expects: { kind: 'edit', artifact: name } }, by)).task; }
      catch (e) { ctx.bus.emit('system', 'ERROR', `task for ${c.id}: ${e.message}`); }
    }
  } else ctx.bus.emit(by, 'COMMENT', c.kind === 'highlight' ? `${who} highlighted ${q} in ${name} [${c.id}]` : `${who} on ${name} ${q}: ${c.text} [${c.id}]`, { data });
  if (call.kind !== 'voice') {
    const what = c.kind === 'highlight' ? `highlighted ${q} in ${name}` : `commented on ${q} in ${name}: "${clip(c.text, 300)}"`;
    ctx.inject(ctx.sysItem(`[COMMENT] ${who} ${what}${to ? ` (asked ${ctx.nameOf(to)}, who is on it)` : ''}. Context only.`), 'no');
  }
  return { comment: c, ...(task ? { task: task.id ?? task } : {}), ...(call.kind === 'voice' ? { note: `Pinned to ${q} in ${name}. Confirm in a few words.` } : {}) };
}
async function changeComment(ctx, a, call, verb, fn) {
  const c = await fn(a.name ? docName(ctx, a.name) : null);
  ctx.bus.push('comments', { name: c.name });
  ctx.bus.emit(call.by, 'COMMENT', `${ctx.nameOf(call.by)} ${verb} ${c.id} on ${c.name}${a.text ? `: ${a.text}` : ''}`, { data: { name: c.name, comment: c, from_kind: call.kind } });
  return { comment: c };
}

// ---------- the registry ----------
const linkOpts = (ctx) => ({ ...(ctx.linkFetch ? { fetchImpl: ctx.linkFetch } : {}), ...(ctx.linkLookup ? { lookup: ctx.linkLookup } : {}) }); // (tests)
/** B90: a link opened as a tab: an engine's redirect becomes the real page, named after its site; one that does not resolve
 *  opens as it is, with a name people can read. A title that is only the link again is no title. */
async function linkTarget(ctx, url, title) {
  const said = title && !/https?:\/\/|^[\w-]{30,}$/.test(title.trim()) ? title : undefined;
  const r = await resolveLink(url, linkOpts(ctx));
  if (r.state === 'blocked') throw err(403, 'that link leads to a private address or to no web page: it is not opened here');
  return r.state === 'plain' ? { url, title: said } : r.state === 'real' ? { url: r.url, title: said || pageTitle(r.url, urlLabel(r.url)) } : { url, title: said || UNRESOLVED };
}

// B260, B264 (Test 6, 16:12:08): open a website as a tab, as a chat link the human clicks does (Open in Conn: artifact.open_url).
// The room's URL rules hold for everyone but the human (as B237's room-block artifacts keep them): http(s) only, no user
// or password in it, an engine's redirect resolved and refused when it leads somewhere private (linkTarget), and a private,
// local or tailnet address (by number or by name) only when the room already shows that site in a tab: the human's own
// local apps are his to open. A site that refuses being framed still opens as its tab, which shows "does not allow being
// shown inside another app" with Open in browser (the chat-link path's own answer to it), and its link goes in the chat
// as a card: clicking it is the chat-link path, Open in browser first. Never a silent blank frame.
const originOf = (u) => { try { return new URL(u).origin; } catch { return null; } };
/** a site the room shows now in a URL tab that is not archived (review P2: an archived tab is not "open") */
const siteOpen = (ctx, origin) => ctx.artifacts.list().some((x) => /\.url$/i.test(x.id) && !isArchived(ctx, x.id) && originOf(x.url) === origin);
/**
 * Where a page opened by anyone but the human may lead (review P1, round S18): a site the room already shows, or one the
 * server has checked end to end before anyone sees the tab. Its name must resolve, and only to public addresses
 * (hostReach); and the page is fetched as the browser would load it, every redirect vetted again (safeFetch: a hop to a
 * private, local or tailnet address is refused), which also reads its framing headers. Unverified (a DNS failure, a
 * timeout) is not public. -> { ok: true, framable } or { ok: false, why }
 */
async function pageVerdict(ctx, url) {
  const u = new URL(url);
  if (siteOpen(ctx, u.origin)) return { ok: true, framable: await probeFramable(url, ctx.probeFetch ? { fetchImpl: ctx.probeFetch } : {}).catch(() => null) };
  if (isLocalUrl(url) || u.hostname.endsWith('.ts.net')) return { ok: false, why: 'it is a private or local address the room does not show' };
  const reach = await hostReach(u, { ...(ctx.linkLookup ? { lookup: ctx.linkLookup } : {}), ms: 2000 });
  if (reach === 'blocked') return { ok: false, why: 'it leads to a private or local address' };
  if (reach !== 'public') return { ok: false, dns: true, why: `the room could not check where it leads: no address was found for ${u.hostname} in time` }; // (S23 B315: why, in plain words; S25 B331: dns, a respelling may be tried)
  const get = ctx.probeFetch || ((href, o) => safeFetch(href, { ...o, timeoutMs: 4000, ...(ctx.linkLookup ? { lookup: ctx.linkLookup } : {}) }));
  try {
    const r = await get(url, { method: 'GET', redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (Conn link check)', accept: 'text/html' } });
    try { await r.body?.cancel?.(); } catch { /* the headers are all it needs */ }
    return { ok: true, framable: framableFrom(r.headers) };
  } catch (e) {
    const why = e?.blocked ? 'it redirects to a private or local address' : unreachableWhy(url, e);
    return { ok: false, why, ...(/^it has no address/.test(why) ? { dns: true } : {}) }; // S23 B315: why, in plain words
  }
}
/**
 * The tab for page.open (and set_view on a website): checked, then written, never focused here. For anyone but the human
 * the destination is verified first (pageVerdict), the redirect chain included, so no tab exists for an address that may
 * lead somewhere private; a refused one is posted to the human as a link instead. Only the host among the voices (review
 * P2: open_page is Conn's; a panel voice reaches it by neither tool).
 */
async function pageTab(ctx, a, call) {
  let url = pageAddress(a.url);
  if (!url) throw err(400, `"${oneLine(String(a.url ?? ''), 80)}" is not a web address: give one like https://band.ai or band.ai`);
  if (call.kind === 'voice' && call.by !== host(ctx.config).id) throw err(403, `opening a website is the host's (${ctx.nameOf?.(host(ctx.config).id) || 'the host'}), not another voice's`);
  // S23 B315: an address the host built from what it heard is spelled as the room spells its names (its transcript first)
  let respelled = null;
  if (call.kind === 'voice') {
    await settleTranscript(ctx, 1500);
    respelled = respellSite(url, { vocab: [...vocabOf(ctx), ...knownSites(ctx)], said: saidLately(ctx) });
    if (respelled) {
      ctx.bus.emit(call.by, 'PAGE', `${respelled.from} spelled as the room spells it: ${respelled.to} (S23 B315)`, { data: { respelled: true, from: respelled.from, to: respelled.to } });
      url = respelled.url;
    }
  }
  const human = call.kind === 'human';
  let t = await linkTarget(ctx, url, a.title); // an engine's redirect becomes the real page; one to a private place is refused
  let framable = null;
  if (!human) {
    let v = await pageVerdict(ctx, t.url);
    // S25 B331 (21 Dec, 15:43:03): "open up the conn.live website" was transcribed "con.live", so the S23 rule (his words
    // first) kept con.live, which has no address, and the room gave up. When the address the host built has no address on
    // the internet, the room's own spelling (its names, the host's first, and its words) is tried once before giving up.
    // The S23 rules hold: a name he spelled out letter by letter is his and is never changed; the respelled address keeps
    // no query or fragment (rehome); and a changed origin is said aloud for him to confirm (confirmRespelled)
    if (!v.ok && v.dns && call.kind === 'voice' && !respelled) {
      const again = respellSite(url, { vocab: [ctx.nameOf?.(host(ctx.config).id) || '', ...vocabOf(ctx), ...knownSites(ctx)], said: '' });
      if (again && !spelledOut(saidLately(ctx), new URL(url).hostname.replace(/^www\./i, '').split('.')[0])) {
        // S25 review P1 (actions.mjs:1388-1391, page-open.mjs:175-179): con.live/invite/SecretInviteToken was checked, and
        // opened, as conn.live/invite/SecretInviteToken: the token went to a site nobody named before he confirmed it. The
        // guessed site is probed and opened at its root only; the path (and any query or fragment) goes there only once
        // he says it is the site he meant (the host opens the full address then)
        const root = `${new URL(again.url).origin}/`;
        const dropped = new URL(url); const hadPath = dropped.pathname.replace(/\/+$/, '') !== '' || !!dropped.search || !!dropped.hash;
        const t2 = await linkTarget(ctx, root, a.title).catch(() => null);
        const v2 = t2 && new URL(t2.url).origin === new URL(root).origin ? await pageVerdict(ctx, root) : null;
        ctx.bus.emit(call.by, 'PAGE', `${again.from} has no address (${v.why}); tried ${again.to}, as the room spells it, at its root: ${v2?.ok ? 'it opens' : `no better (${v2?.why || 'not a web address'})`} (S25 B331)`, { data: { respelled: true, retry: true, from: again.from, to: again.to, ok: !!v2?.ok, ...(hadPath ? { path_held: true } : {}) } });
        if (v2?.ok) { respelled = { ...again, url: root, by: 'vocab', retried: true, ...(hadPath ? { path_held: true } : {}) }; url = root; t = { ...t2, url: root }; v = v2; }
      }
    }
    if (!v.ok) {
      const site = siteLabel(t.url);
      ctx.chatPost?.({ who: call.by, via: 'chat', text: `${ctx.nameOf?.(call.by) || call.by} wanted to open [${site}](${t.url}), which is not opened for you: ${v.why}.` });
      ctx.bus.emit(call.by, 'PAGE', `${site} not opened: ${v.why}; posted as a link`, { data: { url: t.url, refused: true, why: v.why } });
      throw err(403, `${site} is not opened: ${v.why}. Its link is in the chat for ${ctx.names?.human || 'the human'} to open`);
    }
    framable = v.framable;
  }
  const r = await ctx.artifacts.openUrl(t.url, t.title, call.by); // one tab per address (find, name and write as one step)
  if (human) framable = await probeFramable(t.url, ctx.probeFetch ? { fetchImpl: ctx.probeFetch } : {}).catch(() => null);
  // the stage's own fallback when the probe is unknown (links.ts canFrame: the known host list), so both agree (review P2)
  if (framable === null && knownUnframable(t.url)) framable = false;
  return { url: t.url, site: siteLabel(t.url), artifact: r.artifact, existing: !!r.existing, framable, ...(respelled ? { respelled } : {}) };
}
/** the sites the room already shows as tabs (their names count as the room's words) */
const knownSites = (ctx) => ctx.artifacts.list().filter((x) => /\.url$/i.test(x.id) && x.url).map((x) => siteLabel(x.url).split('/')[0]);
/** S25 B331: his words spell this name out letter by letter ("C O N dot live", "c-o-n"): his explicit spelling */
export const spelledOut = (said, name) => !!name && lettersSaid(said).includes(String(name).toLowerCase());
/** what the human said in the last 30 s (his turns and the newest transcript): what a host's address is checked against */
function saidLately(ctx, ms = 30_000) {
  const since = Date.now() - ms;
  const his = (ctx.humanTurns || []).filter((h) => h.at >= since).map((h) => h.text);
  if (ctx.lastHuman?.text && ctx.lastHuman.at >= since && !his.includes(ctx.lastHuman.text)) his.push(ctx.lastHuman.text);
  return his.join(' ');
}
/** after the tab is written: what the view did with it, said as it is (review P2: a proposal is not "opened on screen"),
 *  and a site that refuses framing gets its link in the chat */
function pageDone(ctx, call, p, v, { via } = {}) {
  const shown = !!v && !v.error && v.applied !== false;
  const out = { ...(v && typeof v === 'object' && !v.error ? v : {}), artifact: p.artifact, ...(p.existing ? { existing: true } : {}), url: p.url, framable: p.framable, applied: shown, ...(v?.error ? { view_error: v.error } : {}), ...(via ? { via } : {}) };
  const where = shown ? `opened as the tab ${p.artifact.id}${p.existing ? ' (already open: brought forward)' : ''}` : `written as the tab ${p.artifact.id}, not on screen (${v?.error || 'a proposal: the human is using the screen'})`;
  if (p.framable === false) {
    // S24 B326: why, in plain words (the site's own setting, not the room), and a page that shows here to offer instead
    const why = refusedWhy(p.site); const alt = framableAlternative(p.url);
    const card = ctx.chatPost?.({ who: call.by, via: 'chat', text: `**${p.site}** forbids being shown inside other apps (its own setting, not a fault of the room), so its tab has an Open in browser button. The link: [${p.site}](${p.url})` });
    ctx.bus.emit(call.by, 'PAGE', `${p.site} ${where}; it refuses being framed (${why}): its tab shows Open in browser, and its link is in the chat`, { data: { url: p.url, tab: p.artifact.id, framable: false, applied: shown, card: card?.id || null, ...(alt ? { alternative: alt.url } : {}) } });
    const offer = alt ? ` Then offer a page about it that can show inside the room, such as its Wikipedia article ("Shall I open its Wikipedia page instead?"); open ${alt.url} with open_page only if they say yes.` : '';
    return { ...out, card: card?.id || null, why, ...(alt ? { alternative: alt.url } : {}), note: `${why}. Its tab shows an Open in browser button, and the link is in the chat. Say that in one short line, in plain words: the site forbids being shown inside other apps.${offer}${shown ? '' : ` ${v?.note || 'The tab is not on screen yet.'}`}` };
  }
  ctx.bus.emit(call.by, 'PAGE', `${p.site} ${where}`, { data: { url: p.url, tab: p.artifact.id, framable: p.framable, existing: !!p.existing, applied: shown } });
  return out;
}
async function openPage(ctx, a, call) {
  const p = await pageTab(ctx, a, call);
  // brought on screen as any agent's or voice's view change is (asked: at once; else the human's own moves win), the
  // human's own as artifact.open_url does it
  const v = await (call.kind === 'human'
    ? ctx.view.change({ focus: p.artifact.id }, call.by, { human: true, ...(a.reason ? { reason: a.reason } : {}) }).then(async (x) => { await unarchiveShown(ctx, call.by).catch(() => {}); return x; })
    : viewChange(ctx, { focus: p.artifact.id }, call, { reason: a.reason })).catch((e) => ({ applied: false, error: e.message }));
  const out = pageDone(ctx, call, p, v);
  return p.respelled ? confirmRespelled(ctx, call, p.respelled, out) : out;
}
// S23 B315: a corrected address is said aloud, so a wrong guess is caught at once. S23 review P1/P2 (actions.mjs:1213,
// app scheduler.ts quietTool): an open_page that worked is a quiet view change, so the app asked for no line and the
// correction went unsaid; and a tab left as a proposal was announced as "on screen". The line is asked for explicitly
// (confirm: the host is told to say it), worded from what happened: on screen, opened as a tab that refuses framing, or
// written as a tab not on screen yet. A result the app already answers aloud (refused framing, not applied) carries it
// in its note only, so it is said once.
export function confirmRespelled(ctx, call, r, out) {
  const who = ctx.names.human;
  const state = out.view_error ? `is ready as a tab but not on screen (${oneLine(out.view_error, 120)})`
    : out.framable === false ? 'opened as a tab with Open in browser (the site forbids being shown inside other apps)'
      : out.applied === false ? 'is ready as a tab, not on screen yet (a suggestion: he is using the screen)'
        : 'is on screen';
  const line = `${r.to} ${state}`;
  const held = r.path_held ? ` Only its home page is open: the rest of the address you built (its path) was not sent to ${r.to}. If he says yes, open the full address on ${r.to} with open_page.` : '';
  const say = `You heard "${r.from}"; ${r.by === 'transcript' ? `${who}'s own words spell it ${r.to}` : `the room spells it ${r.to}`}, and ${line}. Ask him in one short line whether ${r.to} is the site he meant (e.g. "I opened ${r.to}: is that the one?"), so he can correct it.${held}`;
  const quiet = out.applied !== false && !out.view_error && out.framable !== false; // (the app asks no line after it)
  if (quiet && call.kind === 'voice') tellHost(ctx, `[PAGE] ${say}`);
  ctx.bus.emit(call.by, 'PAGE', `${r.from} opened as ${r.to}: ${who} is asked to confirm it (S23 B315)`, { data: { respelled: true, from: r.from, to: r.to, by: r.by, confirm: true, applied: out.applied, framable: out.framable } });
  return { ...out, respelled: r, confirm: true, note: [out.note, say].filter(Boolean).join(' ') };
}

export const ACTIONS = [
  // view
  { name: 'view.get', description: 'The current view state (layout, stage, panel, captions, pause, rev) and live proposals.', who: ALL, readonly: true,
    schema: obj({}), handler: (ctx) => ({ view: ctx.view.get(), proposals: ctx.view.proposals() }) },
  { name: 'view.set', description: 'Change what is on screen: a JSON merge patch on the view state, and/or a preset, something to focus, a highlight, telemetry filters, captions.',
    who: ALL,
    schema: obj({ patch: { type: 'object', description: 'JSON merge patch on the view state' }, preset: oneOf(PRESETS, 'talk = just the orb; work = orb beside the stage; focus = one artifact full screen; review = panel full screen'),
      focus: str('An artifact name or a panel tab (chat, transcript, telemetry, files, settings)'), panel: oneOf(['chat', 'transcript', 'telemetry', 'files', 'settings'], 'Open this side-panel tab (beside a focused artifact)'), highlight: str('A section heading, element id or line range in the focused artifact'),
      beside: str('A second artifact to show beside the focused one (split view: focused on the left, this on the right); "" or null closes the split', { maxLength: 300, type: ['string', 'null'] }), ...AIM,
      telemetry: obj({ view: oneOf(['stream', 'trace', 'usage'], 'Telemetry view'), source: str('A participant id to filter by'), query: str('Text filter') }),
      captions: bool('Show captions'), captions_mode: oneOf(CAPTION_MODES, 'Whose words the captions show: both, me (the human only), agents'),
      close: { type: ['string', 'array'], items: { type: 'string' }, description: 'Close regions: panel (the side panel, settings included), stage, beside (the split: only the focused artifact stays), or all (the panel and the stage); several as a list (["panel", "stage"]) or "panel, stage"' }, reason: REASON, expected_rev: REV }),
    voice: [{ name: 'set_view', description: 'Change what is on the human\'s screen. To open a doc, the board or any artifact, pass its name as artifact (never panel "files": that is the file list). panel opens a side-panel tab, settings included ("open up the settings" = panel settings). Telemetry has three views, opened with panel telemetry and telemetry.view: stream (the live event feed), trace (one turn at a time), usage (latency, tokens and what the room costs): "open the usage tab" or "show usage" = panel telemetry, telemetry view usage. "Paddle" in the transcript is the panel ("close the paddle" = close panel). preset changes the whole layout (never the colours: "dark mode", "light mode" is set_ui theme); "clear the whiteboard" is clear_board; a preset that hides the chat or the stage is only a suggestion unless the human asked for it. When asked, or once when a new artifact is the point. Call it first, with no words before it and none after: the screen changing is the answer.',
      schema: obj({ artifact: str('The name of an artifact on the stage to open, e.g. "board.excalidraw" or "q1-approach.md" (the names are under "Right now")', { maxLength: 300 }),
        highlight: str('A section of that artifact to point at (a heading or a phrase; on a page, any part: "the Option B card")'), ...AIM,
        beside: str('Another artifact to show beside it, side by side (split screen), e.g. the board beside a doc or two docs to compare; "" closes the split. Only when comparing or working across two things helps.', { maxLength: 300 }),
        panel: oneOf(['chat', 'transcript', 'telemetry', 'files', 'settings'], 'A side-panel tab to open: chat, transcript, telemetry, files (the file list, not a doc), or settings (the room settings: voices, agents, quiet mode). "Open the settings" means panel settings.'),
        preset: oneOf(PRESETS, 'The layout, only when the human names it: talk = just you; work = you beside the artifacts; focus = one artifact full screen (hides the chat); review = chat/telemetry full screen. Never for "dark mode" or "light mode": that is set_ui theme'),
        telemetry: obj({ view: oneOf(['stream', 'trace', 'usage'], 'The Telemetry tab\'s view, with panel telemetry: stream (live events), trace (one turn), usage (latency, tokens, cost: "the usage tab")'), source: str('Participant id'), query: str('Text filter') }),
        close: oneOf(CLOSABLE, 'What to close: panel (the side panel, settings too), stage (the board or doc in the middle), beside (the split screen), or all (panel and stage at once). "Close both" with the settings and the board open = close "all"; "close the settings" = close "panel". Close with close alone: never pass panel to close a tab (panel opens one).'), reason: REASON }, ['reason']),
      map: voiceView }],
    // B264 (Test 6, 16:12:07): Conn's set_view focus "band.ai" failed as no such artifact. A focus that is no artifact and
    // no panel tab but names a website opens that website as a tab (page.open, its rules), instead of an error
    handler: async (ctx, a, call) => {
      const th = await themeInstead(ctx, a, call); if (th) return th; // S24 B320
      const cl = await clearInstead(ctx, a, call); if (cl) return cl; // S25 B332
      const { spec, opts } = viewArgs(a);
      try { return await viewChange(ctx, spec, call, opts); } catch (e) {
        const site = e.status === 404 && /^nothing to focus called/.test(e.message) && !spec.panel && !spec.preset ? siteIn(spec.focus) : null;
        if (!site) throw e;
        // (review P2) the same view change, its tab in the focus: beside, close, highlight and expected_rev all kept
        const p = await pageTab(ctx, { url: site }, call);
        const v = await viewChange(ctx, { ...spec, focus: p.artifact.id }, call, opts);
        const out = pageDone(ctx, call, p, v, { via: 'set_view' });
        return p.respelled ? confirmRespelled(ctx, call, p.respelled, out) : out; // (S23 review: said aloud here too)
      }
    } },
  { name: 'view.preset', description: 'Switch to a layout preset.', who: ALL, schema: obj({ name: oneOf(PRESETS, 'The preset'), reason: REASON, expected_rev: REV }, ['name']),
    handler: (ctx, a, call) => viewChange(ctx, { preset: a.name }, call, a) },
  { name: 'view.focus', description: 'Bring an artifact or a panel tab on screen, optionally highlighting a section.', who: ALL,
    schema: obj({ target: TEXT(`An artifact name or ${PANEL_TABS.join(', ')}`, 300), highlight: str('Section, element id or line range'), beside: str('A second artifact to show beside the focused one (split view: focused on the left, this on the right); "" or null closes the split', { maxLength: 300, type: ['string', 'null'] }), reason: REASON, expected_rev: REV }, ['target']),
    handler: (ctx, a, call) => viewChange(ctx, { focus: a.target, highlight: a.highlight, ...(a.beside !== undefined ? { beside: a.beside } : {}) }, call, a) },
  { name: 'view.telemetry', description: 'Open telemetry with a view, a participant source and a text filter.', who: ALL,
    schema: obj({ view: oneOf(['stream', 'trace', 'usage'], 'Telemetry view'), source: str('Participant id'), query: str('Text filter'), reason: REASON, expected_rev: REV }),
    handler: (ctx, a, call) => { const { reason, expected_rev, ...t } = a; return viewChange(ctx, { telemetry: t }, call, { reason, expected_rev }); } },
  { name: 'view.accept', description: 'Accept an agent\'s view proposal (made while the human was moving the view).', who: ['human'], schema: obj({ id: TEXT('Proposal id', 40) }, ['id']),
    handler: (ctx, a, call) => ctx.view.accept(a.id, call.by) },
  { name: 'view.undo', description: 'Undo an applied agent view change by its rev (the undo token).', who: ['human'], schema: obj({ rev: int('The rev to undo', { minimum: 1 }) }, ['rev']),
    handler: (ctx, a, call) => ctx.view.undo(a.rev, call.by) },

  // room
  { name: 'room.status', description: 'Room status: lifecycle, agenda, jobs, presence, view, artifacts, usage, last events.', who: ALL, readonly: true, schema: obj({}),
    handler: (ctx) => ctx.status() },
  // one head (docs/design/united-front.md): context the voices read on every turn, never a prompt to speak
  { name: 'transcript.read', description: 'The room record: one clean timeline of what was said (voice and chat, by everyone) and done (docs written, agenda moves, tasks, background jobs, steering), built by the server from the events. Read one agenda question with chapter, find a topic with q, get clean verbatim (fillers out) with clean. Pass after=<rev> from the last read to get only what is new (then one entry per utterance; a changed one comes again, a withdrawn one with removed: true); wait (seconds) blocks until something new lands, so a follower needs no polling loop.', who: ALL, readonly: true,
    schema: obj({ after: int('Only entries changed after this rev (from the last read); 0 = from the start', { minimum: 0 }), last: int('Only the last N entries', { minimum: 1, maximum: 500 }),
      wait: int('Seconds to wait for something new when there is nothing yet (max 30)', { minimum: 0, maximum: 30 }), merged: { type: 'boolean', description: 'Merge one speaker\'s consecutive lines into turns (default true; false gives one entry per utterance, each sent once more if it changes)' },
      chapter: int('Only this agenda item (its number): what was said and done while it was the current question', { minimum: 1 }), q: str('Only entries containing these words (case-insensitive), with the turn before each for context', { maxLength: 200 }),
      clean: { type: 'boolean', description: 'Clean verbatim: hesitations, comma-bounded fillers ("like", "you know") and stutters removed from speech' }, format: { type: 'string', enum: ['entries', 'md'], description: 'md returns the whole record as markdown (as transcript.md)' } }),
    handler: async (ctx, a) => {
      if (a.format === 'md') return { rev: ctx.record.rev, markdown: ctx.record.markdown({ clean: !!a.clean }) };
      const after = a.after || 0;
      if (a.wait) await ctx.record.wait(after, Math.min(a.wait, 30) * 1000);
      // merged turns are for reading a whole record; anything incremental (after > 0) is per utterance, so nothing is missed
      let list = a.merged === false || after > 0 ? ctx.record.atoms(after) : ctx.record.list();
      if (a.chapter) list = list.filter((e) => e.chapter === a.chapter || (e.kind === 'section' && e.n === a.chapter));
      if (a.q) {
        const words = a.q.toLowerCase().split(/\s+/).filter(Boolean);
        const hit = (e) => words.every((w) => e.text.toLowerCase().includes(w));
        // each hit, plus the speech turn before it in the same chapter (the question it answers), notes in between skipped
        const keep = new Set();
        list.forEach((e, k) => {
          if (!hit(e)) return;
          keep.add(k);
          for (let j = k - 1; j >= 0; j--) { if (list[j].kind === 'section' || list[j].chapter !== e.chapter) break; if (list[j].kind === 'speech') { keep.add(j); break; } }
        });
        list = list.filter((e, k) => keep.has(k));
      }
      if (a.last) list = list.slice(-a.last);
      if (a.clean) list = list.map((e) => (e.kind === 'speech' ? { ...e, text: cleanVerbatim(e.text) } : e));
      const entries = list.map((e) => ({ id: e.id, rev: e.rev, time: new Date(e.t).toISOString(), kind: e.kind, who: e.who, name: ctx.nameOf(e.who), via: e.via, text: e.text,
        ...(e.chapter ? { chapter: e.chapter } : {}), ...(e.kind === 'section' ? { n: e.n, ...(e.dur ? { minutes: Math.round(e.dur / 6000) / 10 } : {}), ...(e.outcome ? { outcome: e.outcome } : {}) } : {}),
        ...(e.aside ? { aside: true } : {}), ...(e.file ? { file: e.file, version: e.vTo } : {}),
        ...(e.items?.some((x) => x.item) ? { items: e.items.filter((x) => x.item).map((x) => ({ item_id: x.item, text: x.text, ...(x.original ? { corrected_from: x.original } : {}) })) } : e.item ? { items: [{ item_id: e.item, text: e.text }] } : {}),
        ...(e.cut ? { cut_off: true } : {}), ...(e.original ? { corrected_from: e.original } : {}), ...(e.attachments?.length ? { attachments: e.attachments } : {}), ...(e.removed ? { removed: true } : {}) }));
      return { rev: ctx.record.rev, entries, text: list.filter((e) => !e.removed).map(ctx.record.line).join('\n') };
    } },
  { name: 'memory.get', description: 'The room memory (room.md): what the director wants every voice and job to treat as true, with its version.', who: ALL, readonly: true, schema: obj({}),
    handler: (ctx) => ctx.memory.snapshot() },
  { name: 'memory.set', description: 'Replace the room memory (room.md): facts the voice may use with their sources, a "Do not say" list of retracted claims, the open question. The voices get it as context at once (no speech); jobs read it first. base_version makes it conflict-safe.', who: ['human', 'agent'], live: true,
    schema: obj({ text: str('The whole room memory, markdown', { maxLength: 24000 }), base_version: int('The version you edited', { minimum: 0 }) }, ['text']),
    handler: (ctx, a, call) => ctx.memory.set(a.text, call.by, { base: a.base_version }) },
  { name: 'memory.cast', description: 'Record or update who plays what part in this room (presenter, critic, researcher, builder, and the human\'s own part) in room memory (## Cast in room.md), keeping all other sections intact. Each agent then sees its part in its instructions.', who: ALL, live: true,
    schema: obj({ parts: { type: 'array', minItems: 1, maxItems: 20, items: obj({ who: TEXT('Participant name or id', 60), part: TEXT('Their part (e.g. presenter, critic, researcher, builder, decider)', 200) }, ['who', 'part']), description: 'Who plays what in this room' } }, ['parts']),
    voice: [{ name: 'set_cast', host: true, description: 'Record who plays what part in this room (presenter, critic, researcher, builder, and the human\'s own part) in room memory, after asking in one short line at the start or when the human asks to re-cast.' }],
    handler: (ctx, a, call) => ctx.memory.setCast(a.parts, call.by) },
  { name: 'director.status', description: 'Say what the director is doing (idle, reading, thinking, writing, delivered, away) with a short note, e.g. writing "Q9 and Q10". The voice sees it and stops re-asking; the UI shows it.', who: ['agent'],
    schema: obj({ state: oneOf(['idle', 'reading', 'thinking', 'writing', 'delivered', 'away'], 'What the director is doing'), note: str('What on, in a few words', { maxLength: 300 }) }, ['state']),
    handler: (ctx, a, call) => ({ status: ctx.memory.setDirector({ state: a.state, note: a.note }, call.by) }) },
  { name: 'room.whisper', description: 'Silent guidance for the voices: replaces the previous whisper (newest wins) in their context at once. Never produces speech of its own; a reply nobody has heard yet is redone with it. Use room.steer with respond now only when the human is waiting.', who: ['agent'], live: true,
    schema: obj({ text: str('The guidance; empty clears it', { maxLength: 2000 }) }, ['text']),
    handler: (ctx, a, call) => ctx.memory.setWhisper(a.text, call.by) },
  { name: 'voice.instructions', description: 'The current instructions for a voice participant (the app refreshes a live session with them when the room context changes), and for the host the current vocabulary of its recognizers (transcription, captions_input).', who: ['human'], readonly: true,
    schema: obj({ participant: str('A voice participant id (default the host)') }),
    handler: async (ctx, a) => {
      const v = a.participant ? member(ctx.config, a.participant) : host(ctx.config);
      if (!v || v.kind !== 'voice') throw err(400, `"${a.participant}" is not a voice participant`);
      return { participant: v.id, instructions: await instructions(ctx, v), ...(await splitInstructions(ctx, v)), max_output_tokens: maxOutputOf(ctx.config, v), ...(await vocabFor(ctx, v)) };
    } },
  { name: 'room.steer', description: 'Private steering for a voice agent: injected as [DIRECTOR] ... (never read out). A steer that lands before anyone heard the voice\'s reply replaces that reply; one that lands while the human talks rides on the answer (no second response).', who: ['agent'], live: true,
    schema: obj({ text: TEXT('The steer'), respond: oneOf(['now', 'when_idle', 'no'], 'When the voice should act on it (default: when_idle for a steer that asks for an action now, else no = silent context)'), to: str('A voice participant id (default the host)') }, ['text']),
    handler: (ctx, a, call) => {
      // B186 (16 Dec 21:13:49, 21:19:17): an action steer sent with the default "no" was parked as silent context until
      // the voice's next reply (one ran later, with narration; one never). With no respond given, a steer that asks for
      // an action now ("set the theme to dark, then open the chat", "post one line in chat") is acted on at the next
      // quiet moment (when_idle); anything else stays silent context. An explicit respond always wins.
      const acts = a.respond ? [] : actionSteer(a.text);
      const respond = a.respond || (acts.length ? 'when_idle' : 'no');
      ctx.bus.emit(call.by, 'STEER', `[${respond}] ${a.text}`, { data: { text: a.text, respond, ...(acts.length ? { action: acts } : {}) } });
      const id = ctx.inject(ctx.sysItem(`[DIRECTOR] ${a.text}\n(Private steering. Act on it; never read it out or mention a director.)`), respond, { to: a.to, steer: true });
      return { ok: true, inject: id, respond, clients: ctx.bus.clients.size, ...(acts.length ? { note: `An action steer (${acts.join(', ')}): the voice acts on it at the next quiet moment. Pass respond "no" to keep it silent context.` } : {}) };
    } },
  { name: 'room.hold', description: 'A steer is coming: the host voice\'s next reply waits for it (a reply nobody has heard yet is stopped), until a steer or whisper lands or `seconds` pass (default 3, at most 5). A reply already playing is not stopped. Then send the steer at once.', who: ['agent'], live: true,
    schema: obj({ seconds: { type: 'number', minimum: 0.5, maximum: 5, description: 'How long the reply may wait (default 3, max 5)' }, note: str('Why, for the feed', { maxLength: 200 }) }),
    handler: (ctx, a, call) => {
      const ms = Math.round((a.seconds ?? 3) * 1000);
      ctx.bus.emit(call.by, 'HOLD', `${ctx.nameOf(call.by)} has a steer coming: the next reply waits up to ${ms / 1000} s${a.note ? ` (${a.note})` : ''}`, { data: { ms, note: a.note } });
      ctx.bus.push('hold', { ms, by: call.by, ...(a.note ? { note: a.note } : {}) });
      return { ok: true, ms, clients: ctx.bus.clients.size, note: 'Send the steer (or whisper) now; the hold ends the moment it reaches the voice.' };
    } },
  { name: 'room.say', description: 'Speak in the room in the agent\'s own TTS voice (the director by default). A coding agent\'s answer is said up to about 20 s: say the gist; past that, whole sentences up to the cap are said and the whole answer goes to the chat, without a word about it (whole: true reads it all). Two room.say calls in a row play back to back, in order: a short first line at once, then the rest. A list, table, link or code goes to the chat as written and is said in full sentences: pass `spoken` with those sentences (else the room makes them). Never say "see the chat". From a live session (the CLI), a line never starts while the human is talking: it waits for his turn to end, at most 10 s, and the answer says how long it held (held_ms).', who: ['agent'], live: true,
    schema: obj({ text: TEXT('What to say', 4000), replace: bool('Replace this speaker\'s unheard waiting lines (default false)'),
      spoken: str('With a list, table, link or code in text: the same content said in full sentences (no markup, no URL, never "see the chat")', { maxLength: 1200 }),
      whole: bool('Speak it all even when it is long or shaped like a list: only when the human asked to hear it read aloud'),
      task: str('The task this line answers (t3), when you have more than one: else the oldest of yours not answered yet', { maxLength: 60 }) }, ['text']),
    handler: async (ctx, a, call) => {
      const p = member(ctx.config, call.by);
      // B236 review (P1): an agent set chat-only (voice "none": speak_aloud false) never borrows the director's voice
      if (p && p.id !== ctx.directorId && p.kind === 'agent' && p.speak_aloud === false) {
        const msg = ctx.chatPost({ who: call.by, text: stripTags(a.text), via: 'chat' });
        return { ok: true, spoken: false, id: msg.id, note: 'chat-only (voice "none"): posted to chat instead' };
      }
      const d = p?.voice ? p : member(ctx.config, ctx.directorId) || {};
      const chat = (note) => { const msg = ctx.chatPost({ who: call.by, text: stripTags(a.text), via: 'chat' }); return { ok: true, spoken: false, id: msg.id, note }; };
      // v1.4: a roster agent other than the director speaks aloud only when it was just addressed (named by the human,
      // or handed a task, in the last minute) or holds the floor; otherwise its line lands in the chat
      if (call.by !== ctx.directorId && !addressedRecently(ctx, call.by)) return chat(`not addressed in the last ${ADDRESSED_MS / 1000} s: posted to chat instead. Speak aloud when ${ctx.names.human} names you or hands you a task, or ask with floor.request.`);
      // B245 review (P1): a line for a cancelled task is never said nor posted
      if (a.task && ctx.tasks?.get?.(a.task)?.status === 'cancelled') return { ok: false, spoken: false, refused: true, cancelled: true, note: `${a.task} was cancelled: nothing more is said or posted for it` };
      if (d.speak_aloud === false) return chat('speak_aloud is off: posted to chat instead');
      // B242 (17 Dec, Test 5, 13:52:28): the director said "Codex, go ahead." aloud; Codex runs only on tasks and heard
      // nothing (the human, 13:53:02: "you gave an order to Codex, but I don't think you gave the order to Codex to do it").
      // A line from the director that addresses an idle job agent with something to do is refused, with the fix:
      // task.create first, then say the line. (Not created from the line: its words are a cue, not the ask.)
      if (call.by === ctx.directorId) { const idle = idleJobAddressed(ctx, a.text); if (idle) return { ok: false, spoken: false, refused: true, note: `Not said: it tells ${idle.name} to act aloud, but ${idle.name} only acts on tasks and has none open. Send task.create to "${idle.id}" with the ask first, then say your line (or say it without addressing ${idle.name}).` }; }
      // B58 speak versus chat: up to about 150 words are spoken whole. A list, table, link or code (or a line past 150
      // words) goes to the chat as written, and the room says it in full sentences: the agent's `spoken`, else
      // speakable(text). Never a pointer to the chat (the human: "I want you to talk to me").
      const written = a.text;
      // B119: a coding agent's spoken answer is about 20 s at most (meeting.spoken_cap_s). Whole sentences up to the cap are
      // said; the whole answer goes to the chat as written, and nothing is said about it (B58: never "the rest is in the
      // chat"). Not when asked to hear it read (whole). One line, one cap: nothing is carried from one room.say to the next.
      // Applied to what is said (the spoken version of a list too), before anything reports what was said.
      const capS = ctx.config.meeting?.spoken_cap_s ?? SPOKEN.cap_s;
      let capped = null; // { said_ms, written_ms }
      let split = null; // B267: the director's long line, as queued clips
      const capOf = (text) => {
        if (!(capS > 0) || a.whole) return text;
        // B267 (Test 6, 15:51:53 to 15:52:16): the director's shortlist walkthrough was cut at 20 s, mid-list. Its line is
        // never cut: past the cap it is split at sentences into clips of about the cap each, played in order
        if (call.by === ctx.directorId) { const parts = splitSpoken(text, capS * 1000); if (parts.length > 1) split = parts; return text; }
        const c = capSpoken(text, capS * 1000);
        if (c.cut) capped = { said_ms: spokenMs(c.said), written_ms: spokenMs(text) };
        return c.said;
      };
      // (S18 review P2: a director line that will be split is cleaned of markup but never shortened first: no 900-character
      // or six-row cut, so the clips say it whole)
      const director = call.by === ctx.directorId && capS > 0;
      const shape = ctx.config.meeting?.speech_guard === false || a.whole ? null : speechShape(a.text, director ? { chars: 200_000, rows: 1_000 } : undefined);
      let divertNote = {};
      if (shape && !shape.ok) {
        const said = capOf(String(a.spoken || '').trim() || shape.spoken);
        const msg = ctx.chatPost({ who: call.by, text: stripTags(a.text), via: 'chat' });
        ctx.bus.emit(call.by, 'CHAT', `${ctx.nameOf(call.by)}: ${msg.text}`, { data: { msg, diverted: shape.reasons, said: stripTags(said) } });
        ctx.lastDiverted = { by: call.by, reasons: shape.reasons, at: Date.now() };
        if (!said) return { ok: true, spoken: false, id: msg.id, diverted: shape.reasons, note: `nothing in it can be said aloud (${shape.reasons.join(', ')}): it is in the chat. Say it again with spoken: the same content in full sentences.` };
        const heard = stripTags(said);
        divertNote = { diverted: shape.reasons, said: heard, note: `${shape.reasons.join(', ')}: the line as written is in the chat; "${heard.slice(0, 200)}${heard.length > 200 ? '...' : ''}" is said aloud.${a.spoken ? '' : ' Next time pass spoken: the same content in your own full sentences.'}` };
        a = { ...a, text: said };
      } else {
        if (shape) a = { ...a, text: shape.spoken || a.text }; // markdown marks never reach the voice
        a = { ...a, text: capOf(a.text) };
        // the whole answer in the chat, unless it is there already: a delivered answer's card (channel room) holds it only
        // when it has these words (B120 review: a short summary with a longer room-block "say" does not)
        const flat = (x) => String(x || '').replace(/\s+/g, ' ').trim();
        const inChat = () => (ctx.chatList?.() || []).slice(-20).some((m) => m.who === call.by && flat(m.text).includes(flat(stripTags(written))));
        if (capped && !inChat()) { const msg = ctx.chatPost({ who: call.by, text: stripTags(written), via: 'chat' }); ctx.bus.emit(call.by, 'CHAT', `${ctx.nameOf(call.by)}: ${msg.text}`, { data: { msg, capped: true } }); }
      }
      if (capped) {
        // B189 (16 Dec 21:17:40): 14.8 of 21.6 s were said, the dropped part was the explanation, and the chat was hidden:
        // the human opened it by hand and asked again. The rest is in the chat, so the chat comes on screen (a suggestion to
        // show it when he moved the view in the last 20 s)
        // (review: never awaited, so this line keeps its place in the speech order and Stop; and always the room thread,
        // never a private thread the panel last showed)
        const v = ctx.view?.get?.();
        if (v && !(v.layout?.panel !== 'hidden' && v.panel?.tab === 'chat')) {
          void Promise.resolve().then(() => ctx.view.change({ panel: 'chat' }, call.by, { reason: `the rest of ${ctx.nameOf(call.by)}'s answer is in the chat`, thread: 'room' }))
            .catch((e) => ctx.bus.emit('system', 'ERROR', `showing the chat: ${e.message}`));
        } else if (v) ctx.bus.push('chat-thread', { thread: 'room', by: call.by });
        ctx.bus.emit(call.by, 'SPEECH', `${ctx.nameOf(call.by)}'s answer said up to about ${capS} s (${Math.round(capped.written_ms / 1000)} s written); the whole of it is in the chat`, { data: { capped: true, ...capped, cap_s: capS } });
        divertNote = { ...divertNote, capped: true, note: `${divertNote.note ? `${divertNote.note} ` : ''}Said the first ${Math.round(capped.said_ms / 1000)} s (whole sentences); the whole answer is in the chat. Next time: the gist in about ${capS} s, the detail in the chat or a doc.` };
      }
      if (split) {
        ctx.bus.emit(call.by, 'SPEECH', `${ctx.nameOf(call.by)}'s line (about ${Math.round(spokenMs(a.text) / 1000)} s) goes as ${split.length} clips in a row, none cut (B267)`, { data: { split: split.length, ms: spokenMs(a.text), cap_s: capS } });
        divertNote = { ...divertNote, split: split.length, note: `${divertNote.note ? `${divertNote.note} ` : ''}Said whole, as ${split.length} clips of about ${capS} s in a row (B267).` };
      }
      const lines = split || [a.text];
      const answers = owed(ctx, a.task)?.who === call.by ? a.task : nextAnswer(ctx, call.by, { replace: a.replace === true }); // B88: whose question this line settles
      // (S18 review P2: every clip of a split line carries its task, so a cancel drops them all; an inferred one only while
      // it is open: an answer still owed for a task that ended is no reason to drop the line)
      const taskOf = a.task || (answers && ['queued', 'accepted', 'working'].includes(ctx.tasks?.get?.(answers)?.status) ? answers : null);
      if (owed(ctx, answers) && !owed(ctx, answers).line) owed(ctx, answers).line = 'waiting'; // taken from here on: another line of its, made at the same time, is another answer
      ctx.floorSpeak ??= (by, text, options) => speakAloud(ctx, by, text, options);
      // B126 (12 Dec 15:49:10): Planner's answers, said while its tour was paused, waited behind Claude, who had been
      // handed the floor for one question and had said its piece. The presenter of a paused tour takes back a floor whose
      // holder has spoken and has no line playing or being made
      const f = ctx.floor;
      if (f && f.to !== call.by && presenterPaused(ctx, call.by) && f.spoke && !f.clips?.size && !f.pending) releaseFloor(ctx, `its line is done, and ${ctx.nameOf(call.by)}'s tour is paused: it speaks`);
      // B131 (15 Dec 08:16:22): nor behind a line said again that nobody heard the first time (Codex's, 15 s): it plays at once
      else if (f && presenterPaused(ctx, call.by)) yieldRetry(ctx, call.by);
      // the talking stick: the holder speaks; otherwise a free floor gives a one-line stick, a busy one queues the line
      if (ctx.floor?.to !== call.by) {
        // queued only behind another agent (holder or earlier request); the app's player already waits for the voice
        // and the human, and drops stale clips
        // (B266: while he asked for a moment, every line waits in order for him to speak again)
        // (B273: in recording mode another agent's line, the director's too, waits for the end of the presentation)
        const recHeld = heldByRecording(ctx, call.by);
        if (ctx.floor || floorState(ctx).requests.length || roomPaused(ctx) || recHeld) {
          // (S18 review P1: every clip is queued in one request, before any grant can run)
          const r = requestFloor(ctx, call.by, { lines, replace: a.replace, why: 'a line to say', answers, task: taskOf });
          if (r.granted) return { ok: true, spoken: true, granted: true, note: 'the floor was yours: the line is playing', ...divertNote };
          if (recHeld) return { ok: true, spoken: false, queued: r.queued, held: 'recording', ...divertNote, note: `The room is recording ${ctx.nameOf(tourOf(ctx)?.by)}'s presentation: your line waits for its end (re-checked then, dropped if stale). Say nothing more unless ${ctx.names.human} asks you.` };
          const busy = ctx.floor ? `${ctx.nameOf(ctx.floor.to)} holds it` : roomPaused(ctx) ? `${ctx.names.human} asked for a moment: the room is quiet until he speaks again` : 'others asked first';
          return { ok: true, spoken: false, queued: r.queued, ...divertNote, note: `the floor is busy (${busy}): your lines wait in order and play when you get the floor. Only replace: true replaces them; ${waitsForTour(ctx, call.by) ? `while ${ctx.nameOf(tourOf(ctx)?.by)}'s walkthrough runs they wait for its next seam or its end;` : `after ${REQUEST_STALE_MS / 1000} s, or`} if ${ctx.names.human} moves on, they go to the chat.` };
        }
        giveFloor(ctx, call.by, { by: call.by, auto: true });
      }
      // B208: a live session's line (the director's `conn-live say`) never starts while the human is talking: it holds in
      // its speaker's queue (so a later line cannot pass it, and the handed floor counts it as on its way), Stop cancels it
      // (B267: every clip is queued at once, so the floor counts them all as on their way and goes back after the last)
      const said = lines.map((line, i) => speakAloud(ctx, call.by, line, { replace: i === 0 && a.replace === true, ...(answers && i === 0 ? { answers } : {}), ...(taskOf ? { task: taskOf } : {}), ...(call.channel === 'cli' ? { hold: true } : {}) }));
      const out = await said[0];
      if (said.length > 1) { const rest = await Promise.all(said.slice(1)); return { ...out, spoken: [out, ...rest].some((x) => x?.spoken), clips: [out, ...rest].map((x) => x?.url).filter(Boolean), ...divertNote }; }
      return { ...out, ...divertNote };
    } },
  { name: 'room.chat', description: 'Post a chat message. From the human, @name mentions route it; with to (agent ids) it is private to those agents, a thread the voice never sees; from an agent it is also injected as context.', who: ALL,
    secret: (args, kind) => (kind === 'human' || kind === 'agent') && Array.isArray(args.to) && args.to.length > 0, // a private thread (B284: the director's note too): the words stay off the feed
    schema: obj({ text: TEXT('Markdown'), attachments: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Attachment file names (from upload)' }, respond: oneOf(['now', 'when_idle', 'no'], 'Agents: should the voice respond'),
      to: { type: 'array', items: str('An agent id', { maxLength: 40 }), maxItems: 8, description: 'The human: send privately to these agents (a private thread). The director: a private note to ONE agent (B284). Omit for the room' } }, ['text']),
    voice: [{ name: 'post_to_chat', description: 'Post markdown into the shared chat the human can see. For lists, links, drafts, anything better read than heard.', schema: obj({ markdown: TEXT('The message') }, ['markdown']), map: (v) => ({ text: v.markdown }) }],
    handler: async (ctx, a, call) => {
      // S24 review (2): a pasted key is taken out before anything sees the words: chat.md, the chat list and snapshots,
      // the streams, routing, tasks and jobs, the voice's inject. The human is told, in the chat, to rotate it.
      const raw = a.text.trim();
      const text = redactSecrets(raw);
      const removed = text !== raw;
      ctx.state.counters.chat += 1; ctx.saveState();
      if (call.kind === 'human') {
        const atts = [];
        for (const f of a.attachments || []) { const n = validName(f); const st = n && await ctx.store.stat(`attachments/${n}`); if (st) atts.push({ name: n, url: `/attachments/${encodeURIComponent(n)}`, kind: /\.(png|jpe?g|gif|webp|svg|heic|bmp)$/i.test(n) ? 'image' : 'file', size: st.size }); }
        const out = await humanChat(ctx, text, atts, call.by, a.to);
        if (removed) {
          const where = a.to?.length ? { private: true, to: out.to, thread: out.thread } : {};
          const note = ctx.chatPost({ who: 'system', via: 'chat', text: KEY_REMOVED_NOTE, ...where }, { persist: !a.to?.length });
          return { ...out, redacted: true, notice: note.id };
        }
        return out;
      }
      if (a.to?.length) {
        // B284 (17 Dec, Test 8, 20:15:08): the director may send a private note to ONE agent in the room; agents never
        // send private notes to each other, and the voice never sends one
        if (call.kind !== 'agent' || call.by !== ctx.directorId || member(ctx.config, call.by)?.mode !== 'director') throw err(400, `only ${ctx.names.human} sends privately (to), and the director to one agent`);
        return directorNote(ctx, text, a.to, call.by);
      }
      const msg = ctx.chatPost({ who: call.by, text, via: call.kind === 'voice' ? 'voice' : 'chat' });
      ctx.bus.emit(call.by, 'CHAT', `${ctx.nameOf(call.by)}: ${text}`, { data: { msg } });
      if (call.kind === 'agent') ctx.inject(ctx.sysItem(`[DIRECTOR] (posted in the chat, visible to ${ctx.names.human}) ${text}`), a.respond || 'no');
      return { id: msg.id, posted: true };
    } },
  { name: 'room.end', description: 'End the session: write the summary, cancel queued work, stop speech. Late results are logged, never spoken.', who: ALL,
    schema: obj({ summary: str('A short summary of where the session landed', { maxLength: 8000 }) }),
    voice: [{ name: 'end_session', description: 'End the session ONLY when the human has just explicitly asked to end it ("let\'s end", "hang up", "we\'re done"). Never on your own when the agenda is done: ask once, then wait. Then say a one-line goodbye.', schema: obj({ summary: str('Where the session landed') }, ['summary']) }],
    handler: async (ctx, a, call) => {
      const epoch = ctx.speechEpoch || 0; // review: every end advances it; a call reopened while this waited is not this one
      const held = await holdEnd(ctx, call);
      const out = await ctx.store.serial('lifecycle', async () => {
      if (ctx.state.status !== 'active') return { ok: true, status: ctx.state.status, note: 'already ended' };
      if ((ctx.speechEpoch || 0) !== epoch) return { ok: true, status: ctx.state.status, note: 'already ended: the room ended (and was reopened) while this end waited, so the call open now is left alone' };
      // A voice may only end the room on the human's explicit request in their last turn (H2 dogfood #39).
      if (call.channel === 'voice') { // the voice's own tool call; the app's End button (channel app) always ends
        if (!endAllowed(ctx)) return { ok: false, refused: true, note: `Not ended: ${ctx.names.human} has not asked to end. Ask once if they want to stop, and wait for an explicit yes.` };
      }
      const summary = String(a.summary || '').trim();
      // the clean deliverable (contract v1.9): written while the room is still live, then on the stage
      if (ctx.meeting) {
        try { await ctx.meeting.deliverable({ reason: 'end', by: call.by }); focusOutcomes(ctx, call); } catch (e) { ctx.bus.emit('system', 'ERROR', `outcomes.md: ${e.message}`); }
        ctx.meeting.freeze?.();
      }
      ctx.walk?.stop('the room ended');
      ctx.acks?.stop(); ctx.holding?.stop();
      await ctx.setState({ status: 'ending', ended: new Date(ctx.now()).toISOString(), summary });
      ctx.speechEpoch = (ctx.speechEpoch || 0) + 1;
      for (const ac of ctx.tts) ac.abort();
      ctx.jobs.cancelAll({ running: false }); await ctx.tasks?.cancelAll(); ctx.dropInjects();
      if (summary) await ctx.upsertNote('Summary', summary);
      ctx.bus.emit(call.by, 'END', summary || 'session ended', { data: { summary, by: call.by } });
      // v1.9: the room's spend, harvested once more, as artifacts/usage-report.md beside the deliverables (never awaited)
      ctx.usage?.report(call.by === ctx.humanId ? (ctx.directorId || 'system') : call.by).catch((e) => ctx.bus.emit('system', 'ERROR', `usage report: ${e.message}`));
      ctx.bus.push('end', { by: call.by, status: 'ending' }); ctx.bus.push('room', ctx.room());
      ctx.endTimer = setTimeout(() => {
        ctx.store.serial('lifecycle', async () => {
          if (ctx.state.status !== 'ending') return;
          await ctx.setState({ status: 'ended' });
          ctx.bus.push('end', { status: 'ended' }); ctx.bus.push('room', ctx.room());
        }).catch((e) => ctx.bus.emit('system', 'ERROR', `ending: ${e.message}`));
      }, ctx.endGraceMs ?? 15000);
      ctx.endTimer.unref?.();
      return { ok: true, status: 'ending', note: 'Say a one-line goodbye now.' };
      });
      return held && out?.status === 'ending' && !out.refused ? { ...out, ...held } : out;
    } },
  // B116, B117: how the host opens the call, and the room's line in the local history
  { name: 'room.opening', description: 'How the host opens this call, set by the director before the human joins (B116): plan first (a short tour the human can skip, then the intro) or returning (straight in), a note the host follows, and the topic the local history names the call by. Without it the host goes by the local history (no call before on this machine: first). Read it back with no arguments.', who: ['agent'],
    schema: obj({ plan: oneOf(OPENING_PLANS, 'first: the guided tour first; returning: straight in'), note: str('What the host should know or do in its opening (the user\'s own instructions, what they want first), one or two sentences', { maxLength: 600 }),
      topic: str('The call\'s topic, a few words (the local history shows it)', { maxLength: 160 }), director_session: str('Your Claude Code session id (conn-live sends $CLAUDE_CODE_SESSION_ID)', { maxLength: 200 }) }),
    handler: async (ctx, a, call) => {
      const patch = {};
      // the opening is fixed once the call has started (the host's instructions froze it at its mint): a late plan or note
      // is refused, never saved; the topic and the director's session (history metadata) still are
      const late = !!ctx.state.call_started_at || !!ctx.openingFrozen;
      const wantsOpening = a.plan !== undefined || a.note !== undefined;
      if (wantsOpening && !late) patch.opening = { ...(ctx.state.opening || {}), ...(a.plan !== undefined ? { plan: a.plan } : {}), ...(a.note !== undefined ? { note: a.note.trim() } : {}), by: call.by, at: new Date(ctx.now()).toISOString() };
      if (a.topic !== undefined) patch.topic = a.topic.trim() || undefined;
      if (Object.keys(patch).length) { await ctx.setState(patch); syncHistory(ctx); }
      if (a.director_session && call.by === ctx.directorId) ctx.directorSessionSeen?.(a.director_session.trim());
      return { ok: true, opening: openingPlan(ctx), topic: ctx.state.topic || null,
        ...(wantsOpening && late ? { refused: true, note: 'Not changed: the call has started and the host\'s opening is set. Steer it instead (whisper, or steer ... now).' } : {}) };
    } },
  { name: 'history.list', description: 'The local history of calls on this machine (B117): one line per session, oldest first (room, topic, the director\'s Claude Code session, start, end, minutes, status, its folder and record). Never sent anywhere.', who: ['agent', 'human'], readonly: true,
    schema: obj({ last: int('Only the newest N', { minimum: 1, maximum: 500 }) }),
    handler: (ctx, a, call) => {
      // local only: the director (this machine's Claude Code session) and the human; a named agent's engine is a provider
      if (call.kind === 'agent' && call.by !== ctx.directorId) throw err(403, 'the local history is for the director and the human only');
      const all = readHistory(); return { file: historyFile(), count: all.length, calls: a.last ? all.slice(-a.last) : all };
    } },
  { name: 'room.reopen', description: 'Reopen an ended room, keeping all history. Cancelled work stays cancelled.', who: ['human', 'agent'],
    schema: obj({}), handler: (ctx, a, call) => reopenRoom(ctx, call.by) },
  { name: 'room.end_intent', description: 'The human pressed End: for the next minute the voice may call end_session after its goodbye.', who: ['human'], schema: obj({}),
    handler: (ctx) => { ctx.endIntentAt = Date.now(); return { ok: true }; } },
  { name: 'room.take_control', description: 'Make this tab the one that controls the room (audio, voices, changes); the previous controller becomes an observer.', who: ['human'], control: false,
    schema: obj({ tab: TEXT('This tab\'s id', 64) }, ['tab']),
    handler: (ctx, a, call) => { if (call.channel !== 'app') throw err(403, 'only a browser tab can take control'); const l = ctx.control.grant(a.tab, call.by, call.device || null); return { lease: l.id, lease_owner: l.tab }; } },
  { name: 'room.release_control', description: 'Give the room up from this tab (the phone hands it back): this tab hangs up, nobody holds the room, and the tab that held it before is offered it back (SSE control { tab: null, offer }). Jobs and the director keep running.', who: ['human'],
    schema: obj({}),
    handler: (ctx, a, call) => { if (call.channel !== 'app') throw err(403, 'only a browser tab can give the room up'); return ctx.control.release(call.by); } },
  { name: 'device.pair', description: 'A one-time pairing link (QR) and its 8-letter code for a phone on the tailnet: valid 5 minutes, once; a new one cancels the last. Only when the room runs with --tailnet.', who: ['human'], control: false,
    schema: obj({}), redact: (out) => ({ expires_at: out?.expires_at }),
    handler: (ctx, a, call) => {
      deviceGuard(call, 'Phones are paired');
      if (call.channel !== 'app') throw err(403, 'pairing codes are made in the room on the laptop');
      const p = ctx.pairLink?.();
      if (!p) throw err(409, 'this room is not on the tailnet: start it with conn-live start <dir> --tailnet');
      return p;
    } },
  { name: 'device.list', description: 'Paired devices (phones) of this room, and its tailnet URL when it is on the tailnet.', who: ['human'], readonly: true, schema: obj({}),
    handler: (ctx, a, call) => ({ devices: ctx.devices?.list() || [], tailnet: ctx.remote ? { url: ctx.remote.url } : null, pairing_open: !!ctx.devices?.pairingOpen(), ...(call.device ? { current: call.device } : {}) }) },
  { name: 'device.revoke', description: 'Remove a paired device: its cookie stops working at once, its open streams close, and it loses control of the room if it had it.', who: ['human'], control: false,
    schema: obj({ id: TEXT('Device id, e.g. d1a2b3c4', 20) }, ['id']),
    handler: (ctx, a, call) => {
      deviceGuard(call);
      const d = ctx.devices.revoke(a.id);
      for (const c of [...ctx.bus.clients]) if (c.fermiDevice === d.id) { try { c.end(); } catch { /* gone */ } ctx.bus.clients.delete(c); }
      ctx.control?.dropDevice(d.id);
      ctx.bus.emit(call.by, 'DEVICE', `revoked ${d.name} (${d.id})`, { data: { revoked: d } });
      ctx.bus.push('devices', { devices: ctx.devices.list(), revoked: d });
      return { ok: true, revoked: d };
    } },
  { name: 'room.correct', description: 'Correct a transcript line (the human\'s words as actually said).', who: ['human'],
    schema: obj({ item_id: str('The realtime item id of the transcript line'), text: TEXT('What was actually said') }, ['text']),
    handler: async (ctx, a, call) => {
      const { original } = await ctx.correct(a.item_id, a.text.trim());
      ctx.bus.emit(call.by, 'FIX', original ? `"${original}" -> "${a.text}"` : `-> "${a.text}"`, { data: { item_id: a.item_id, original, text: a.text } });
      ctx.inject(ctx.sysItem(`[CORRECTION] ${ctx.names.human} actually said: "${a.text}"${original ? ` (the transcript heard: "${original}")` : ''}.`), 'no');
      return { ok: true, original };
    } },
  { name: 'notes.record', description: 'Save or update a section of the session notes (for an agenda item, use its number as the section).', who: ['voice', 'agent'],
    schema: obj({ section: TEXT('Agenda item number or a short heading', 200), text: TEXT('The note, in markdown'), agenda_item: int('The agenda item this note belongs to', { minimum: 1 }) }, ['section', 'text']),
    voice: [{ name: 'record_note' }],
    handler: async (ctx, a, call) => {
      const num = a.agenda_item ?? (a.section.match(/^\s*(?:q|item|#|no\.?)?\s*(\d+)\s*$/i) || [])[1];
      let heading = a.section.trim();
      if (num !== undefined) { try { const it = ctx.agenda.find(num); heading = `${it.id}. ${it.text}`; } catch { /* plain heading */ } }
      // B157 (15 Dec 14:57:04, the Alpha room: Alpha said "Noted: conversation starters is the name." and Conn, after its
      // note, "Use conversation starters as the name... captured... If you want, we can also note a rationale"): a turn
      // that was another agent's is answered by that agent; the host's note of it is silent, with nothing said after it.
      // Whose turn: the one that made the call (its transcript may land after the call: settled first), read before the
      // write (review: a turn arriving meanwhile changes nothing)
      if (call.kind === 'voice') await settleTranscript(ctx);
      const theirs = call.kind === 'voice' ? turnFor(ctx) : null;
      const saved = await ctx.upsertNote(heading, a.text);
      if (theirs) return { saved, section: heading, file: ctx.config.outputs.notes, no_reply: true, note: `Saved. ${ctx.names.human} was talking to ${ctx.nameOf(theirs)}, who answers: say nothing.` };
      return { saved, section: heading, file: ctx.config.outputs.notes };
    } },
  { name: 'agent.status', description: 'Tell the room you hit a usage or rate limit on your model (state limited, with the error\'s words and when it resets), or that you work again (state ok). The room shows it on your orb, the host tells the human in one line and offers someone else; your background jobs switch to your fallback_model if you have one. Delivering a task or speaking aloud also clears it; releasing the floor or declining does not.', who: ['agent'],
    schema: obj({ state: oneOf(['limited', 'ok'], 'limited: you cannot answer on your model now; ok: working again'), detail: str('The limit, in the error\'s words ("Fable usage limit")', { maxLength: 200 }), until: str('When it resets, as the error says ("Dec 13", "3pm")', { maxLength: 60 }) }, ['state']),
    handler: (ctx, a, call) => {
      if (a.state === 'ok') return { ok: true, cleared: clearLimit(ctx, call.by, 'said ok') };
      const l = setLimit(ctx, call.by, { detail: a.detail || 'model limit', until: a.until || null, source: 'session' });
      return { ok: true, limited: l, note: `The room knows: your orb shows the limit and ${ctx.names.voice} will tell ${ctx.names.human}.${l.fallback_model ? ` Background jobs as you run on ${l.fallback_model}.` : ' No fallback_model is set for you: settings.set can add one.'} Switch your session's model if you can, then agent.status {"state":"ok"}.` };
    } },
  { name: 'director.message', description: 'A private note for the director (feed line TO-DIRECTOR); no job is started.', who: ['voice', 'human'],
    schema: obj({ text: TEXT('The note', 4000) }, ['text']),
    voice: [{ name: 'message_director', description: 'A note only the director sees: a judgment call, a decision, a visual to prepare. No job is started.' }],
    handler: (ctx, a, call) => { ctx.bus.emit(call.by, 'TO-DIRECTOR', a.text, { data: { text: a.text } }); return { delivered: true, note: `${ctx.names.director} sees it. Carry on.` }; } },

  // files
  { name: 'files.search', description: 'Keyword search (ripgrep) over the configured search and memory roots. Up to 12 hits as path:line: text.', who: ['voice', 'agent'], readonly: true,
    schema: obj({ query: TEXT('A few distinctive keywords', 300) }, ['query']),
    voice: [{ name: 'search_files', description: 'Instant keyword search over the configured folders. Returns up to 12 hits as path:line: text. Use freely, silently.' }],
    handler: (ctx, a) => searchFiles(ctx, a.query) },
  { name: 'files.read', description: 'Read a file from search results (absolute path) or the session folder (e.g. "brief.md"). Up to 64 KB.', who: ['voice', 'agent'], readonly: true,
    schema: obj({ path: TEXT('Path', 2000) }, ['path']), voice: [{ name: 'read_file' }], handler: (ctx, a) => readFile(ctx, a.path) },

  // artifacts
  { name: 'artifact.write', description: 'Create or replace an artifact (artifacts/<name>). base_version makes it conflict-safe (409 when stale); an agent needs it to overwrite a doc the human wrote last. Every version of a text artifact is kept.', who: ['human', 'agent'],
    schema: obj({ name: TEXT('File name, e.g. memo.md or board.excalidraw', 200), content: { type: 'string', description: 'The content' }, encoding: oneOf(['utf8', 'base64'], 'Content encoding (default utf8)'),
      title: TEXT('Display title (overrides the document heading)', 120),
      base_version: int('The version you edited (0 for new)', { minimum: 0 }), open: bool('Bring it on screen'), reason: str('One line on why, kept in the history', { maxLength: 200 }) }, ['name', 'content']),
    handler: async (ctx, a, call) => {
      if (call.channel === 'app' && a.base_version === undefined) throw err(428, 'base_version is required from the app (the version you edited; 0 for a new file)');
      const art = await ctx.artifacts.write(a.name, Buffer.from(a.content, a.encoding === 'base64' ? 'base64' : 'utf8'), call.by,
        { base: a.base_version, reason: a.reason, title: a.title, yieldTo: call.kind === 'agent' ? ctx.humanId : undefined });
      if (a.open) await ctx.view.change({ focus: art.id }, call.by, { human: call.kind === 'human' }).then(() => unarchiveShown(ctx, call.by)).catch(() => {});
      // B256: the render check after a board write (sections that overlap, text that does not fit its box)
      const warnings = art?.kind === 'board' && call.kind !== 'human' ? boardWarnings(a.encoding === 'base64' ? Buffer.from(a.content, 'base64') : a.content) : [];
      return { artifact: art, ...(warnings.length ? { warnings } : {}) };
    } },
  // ---------- the whiteboard (S18: B256, B258) ----------
  { name: 'board.section', description: 'Add a section to the whiteboard, the default way to draw on it: a new section goes to the right of the last one (a 160 gutter, tops aligned), sized to its content, and nothing already there is touched. It draws a numbered header with the time, then a body and/or cards: each card a title, a note, chips (green ok/free, red taken/risk, grey unknown), a score bar, and vote circles in each voter\'s orb colour with its initial. Returns the section\'s bounds and the render check\'s warnings, and brings the human\'s view to it (focus: false to only draw).', who: ['human', 'agent'], live: true,
    schema: SECTION_SCHEMA,
    handler: (ctx, a, call) => addBoardSection(ctx, a, call) },
  { name: 'board.focus', description: 'Scroll and zoom the human\'s view of the whiteboard to one section (its number, id or title), to elements (ids, a group or a section id), or to bounds, with a smooth move; the board comes on stage if it is not. Use it as you present: one section at a time.', who: ALL,
    schema: obj({ name: str('The board (default board.excalidraw)', { maxLength: 200 }), section: str('A section: its number ("3"), id or title ("vote")', { maxLength: 120 }),
      ids: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 120 }, description: 'Element ids (or group or section ids) to frame' },
      bounds: obj({ x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }, ['x', 'y', 'width', 'height']),
      padding: int('Board units around it (default 48)', { minimum: 0, maximum: 800 }), reason: REASON }),
    voice: [{ name: 'show_board_section', description: 'Move the whiteboard to one of its sections when the human asks to see it ("show the vote section", "go to section 2"): it scrolls and zooms there. Call it first, with no words before it.',
      schema: obj({ section: TEXT('The section: its number or a few words of its title ("vote", "2")', 120) }, ['section']) }],
    handler: (ctx, a, call) => {
      if (a.section === undefined && !a.ids?.length && !a.bounds) throw err(400, 'say where: section, ids or bounds');
      return focusBoard(ctx, a, call);
    } },
  // S25 B332: empty the board (every participant, the host by voice); versioned, so artifact.restore undoes it
  { name: 'board.clear', description: 'Empty the whiteboard: every element goes, in one versioned write, and the board stays on screen. The result names the version to bring back with artifact.restore (the undo). For "clear / empty / wipe the whiteboard", never a view change.', who: ALL,
    schema: obj({ name: str('The board (default board.excalidraw)', { maxLength: 200 }), reason: REASON }),
    voice: [{ name: 'clear_board', host: true, description: 'Empty the whiteboard when the human asks to clear, empty, wipe or erase it. It stays on screen (never set_view, never close the stage); an undo brings it back. Call it with no words before it.', schema: obj({}) }],
    handler: async (ctx, a, call) => {
      // S25 review P2 (actions.mjs:1933-1935): clear_board is the host's voice tool; a secondary voice reached it through the
      // dispatcher all the same. Among the voices, only the host clears the board
      if (call.kind === 'voice' && call.by !== host(ctx.config).id) throw err(403, `clearing the board is the host's (${ctx.nameOf?.(host(ctx.config).id) || 'the host'}), not another voice's`);
      const r = await clearBoard(ctx, a, call);
      // (the host: the board emptying on screen is the answer, as a view change is, B143)
      return call.kind === 'voice' && !r.already ? { ...r, no_reply: true, note: `${r.note} That is the answer: say nothing (at most "Cleared." if he is waiting).` } : r;
    } },
  { name: 'artifact.open_url', description: 'Show a URL on the stage as a tab. Deduped: a URL already open (same address) is brought forward, not opened twice. A local URL (localhost / 127.0.0.1: another local web app) is embedded full-height as an "app".', who: ['human', 'agent'],
    schema: obj({ url: TEXT('http(s) URL', 2000), title: str('Display title', { maxLength: 120 }) }, ['url']),
    handler: async (ctx, a, call) => {
      const t = await linkTarget(ctx, a.url, a.title);
      const r = await ctx.artifacts.openUrl(t.url, t.title, call.by); // find, name and write as one step (no duplicates)
      await ctx.view.change({ focus: r.artifact.id }, call.by, { human: call.kind === 'human' }).then(() => unarchiveShown(ctx, call.by)).catch(() => {});
      return r;
    } },
  { name: 'artifact.probe_url', description: 'Can this URL be shown on the stage? Reads its X-Frame-Options and CSP frame-ancestors headers: framable true, false (the site refuses being embedded: open it in the browser) or null (unknown).', who: ['human', 'agent'], readonly: true,
    schema: obj({ url: TEXT('http(s) URL', 2000) }, ['url']),
    handler: async (ctx, a) => ({ url: a.url, framable: await probeFramable(a.url, ctx.probeFetch ? { fetchImpl: ctx.probeFetch } : {}) }) },
  { name: 'artifact.set_url', description: 'Point an open URL tab (a .url artifact) at another address: the tab moves, it does not multiply. If that address is already open in another tab, that tab is brought forward instead. No tab by that name: it opens a new URL tab under the name (created: true), as artifact.open_url would.', who: ['human', 'agent'],
    schema: obj({ name: TEXT('The .url artifact', 200), url: TEXT('http(s) URL', 2000), title: str('New display title (else kept)', { maxLength: 120 }) }, ['name', 'url']),
    handler: async (ctx, a, call) => {
      const t = await linkTarget(ctx, a.url, a.title);
      const r = await ctx.artifacts.moveUrl(a.name, t.url, t.title, call.by); // one step with every open (no races)
      await ctx.view.change({ focus: r.artifact.id }, call.by, { human: call.kind === 'human' }).then(() => unarchiveShown(ctx, call.by)).catch(() => {});
      return r;
    } },
  { name: 'page.open', description: 'Open a website as a tab in the room, the way a link clicked in the chat opens ("open band.ai as a tab"). One tab per address (one already open is brought forward). For anyone but the human: http(s) only, and a private, local or tailnet address only when the room already shows that site. A site that refuses being framed still opens as its tab, which offers Open in browser, and its link is posted in the chat (framable: false).', who: ['human', 'voice', 'agent'],
    schema: obj({ url: TEXT('The address: https://band.ai, or band.ai as said', 2000), title: str('Tab title (default: the site)', { maxLength: 120 }), reason: REASON }, ['url']),
    voice: [{ name: 'open_page', host: true, description: 'Open a website as a tab on the stage, inside the room: "open band.ai as a tab", "pull up stripe.com", "show me their site", "browse band.ai". Pass the address as said (band.ai; https is added), a name in it spelled as the room spells it (# Participants and the Spelling line: "Marver" is marver.design, never marvel.design). Call it at once, silently: the tab opening is the answer. A website is never set_view (that only opens artifacts already in the room) and never a hand-off. If the result says the site refuses being shown inside the room, say why in one short line, in plain words (the site forbids being shown inside other apps; the link is in the chat), and offer the result\'s alternative, a page that can show here (its Wikipedia article). If it was not opened, say why in one short line, and do nothing else for it: never move the agenda or ask an agent because of a page.' }],
    handler: (ctx, a, call) => openPage(ctx, a, call) },
  { name: 'artifact.open', description: 'Bring an existing artifact on screen, optionally with a second one beside it (split view).', who: ALL,
    schema: obj({ name: TEXT('Artifact name', 200), highlight: str('Section to point at'), beside: str('A second artifact to show beside the focused one (split view: focused on the left, this on the right); "" or null closes the split', { maxLength: 300, type: ['string', 'null'] }), reason: REASON, expected_rev: REV }, ['name']),
    handler: (ctx, a, call) => viewChange(ctx, { focus: a.name, highlight: a.highlight, ...(a.beside !== undefined ? { beside: a.beside } : {}) }, call, a) },
  { name: 'artifact.highlight', description: 'Bring the human\'s view to a part of an artifact and point at it: a section (heading, element id or line range), or on a page (.html) any part by name ("costs", "prices/pro", "setup/3-7"). On a page also zoom (true: that part fills the screen; false: back out) and text (bigger, smaller, normal). Walking someone through a page (B338): zoom into the exact part you are about to talk about (highlight with its name, zoom: true) before you speak, one or two sentences about what is on screen, then zoom: false before the next topic; a highlight without zoom only frames a detail. Notes the human should keep go in comment.add. The human\'s own scroll or click always wins: for 20 s after it, this is a suggestion.', who: ALL,
    schema: obj({ name: str('Artifact name (default the one on stage)', { maxLength: 200 }), highlight: str('The part; "" clears it', { maxLength: 300 }), ...AIM, reason: REASON, expected_rev: REV }),
    handler: (ctx, a, call) => {
      if (a.highlight === undefined && a.zoom === undefined && a.text === undefined) throw err(400, 'say what to point at (highlight), or zoom, or text');
      const st = ctx.view.get().stage; const name = a.name || st.tab; if (!name) throw err(400, 'nothing is on the stage: name the artifact');
      const highlight = a.highlight !== undefined ? a.highlight || null : ctx.artifacts.find(name)?.id === st.tab ? st.highlight : null;
      return viewChange(ctx, { focus: name, highlight, ...(a.zoom !== undefined ? { zoom: a.zoom } : {}), ...(a.text !== undefined ? { text: a.text } : {}), ...(a.highlight === undefined && a.zoom === undefined ? { still: true } : {}) }, call, a);
    } },
  { name: 'view.moved', description: 'The human scrolled, zoomed or clicked inside a page: agents\' directions are suggestions for the next 20 s. Sent by the app.', who: ['human'], readonly: true,
    schema: obj({ how: str('scrolled, clicked', { maxLength: 40 }), name: str('A page with its own script the room saw him use: its controls are his for the same 20 s', { maxLength: 200 }), ago_ms: int('How long ago', { minimum: 0, maximum: 20000 }) }),
    handler: (ctx, a) => { if (a.name) ctx.pages.used(pageName(ctx, a.name), a.ago_ms || 0); ctx.view.moved(a.ago_ms || 0); return { ok: true }; } },
  { name: 'artifact.flag', description: 'Flag an artifact FYI (on: false removes the flag): the room learns it is relevant, silently. No task, no speech, no stage change; the tab shows a flag. At most 5 flags, newest first.', who: ['human', 'agent'],
    schema: obj({ name: TEXT('Artifact name', 200), on: bool('true flags (default), false removes the flag'), note: str('A few words on why (optional)', { maxLength: 200 }) }, ['name']),
    handler: (ctx, a, call) => { const r = setFlag(ctx, a.name, a.on !== false, call.by, a.note?.trim() || undefined); return { flags: r.flags }; } },
  // ---------- usage (contract v1.11): the ledger, an item's spend, and what remote agents report ----------
  { name: 'usage.report', description: 'Report your own token spend, if the room cannot read it (a remote or hosted agent: OpenClaw, Grok, a cloud agent). Call it when an agenda item closes and when the room ends, once per model, with the spend since your last report. Silent: one USAGE line on the feed, nothing in the chat.', who: ['agent'],
    schema: obj({ item: int('The agenda item this spend belongs to (omit: the item that is on now)', { minimum: 0 }), model: TEXT('Model id, e.g. claude-opus-5-5', 100), provider: TEXT('anthropic, openai, google, xai, ...', 60),
      input: int('Uncached input tokens', { minimum: 0 }), cached_input: int('Input tokens read from a cache', { minimum: 0 }), cache_write: int('Input tokens written to a cache', { minimum: 0 }), output: int('Output tokens (reasoning included)', { minimum: 0 }),
      cost_usd: { type: 'number', minimum: 0, description: 'What it cost, if you know (else the room prices it from the model)' },
      cost_basis: oneOf(['api', 'api-equivalent on subscription'], 'Who pays: an API key, or a flat plan (shown at list price)'),
      tools: { type: 'object', description: 'Tool calls by name: { "web_search": 3, "mcp__brain__search": 2 }' },
      errors: { type: 'array', maxItems: 50, items: str('One error, short', { maxLength: 300 }), description: 'Errors you hit (tool failures, refusals, retries)' },
      note: str('Anything else worth auditing (one line)', { maxLength: 300 }) }, ['model', 'provider', 'input', 'output']),
    handler: (ctx, a, call) => {
      const tools = {};
      for (const [k, v] of Object.entries(isObj(a.tools) ? a.tools : {}).slice(0, 100)) if (Number.isInteger(v) && v >= 0 && k.length <= 120) tools[k] = v;
      const report = { ...a, tools, cached_input: a.cached_input || 0, cache_write: a.cache_write || 0 };
      ctx.bus.emit(call.by, 'USAGE', `${ctx.nameOf(call.by)} reported ${a.input + (a.cached_input || 0) + (a.cache_write || 0)} in, ${a.output} out (${a.model})${typeof a.cost_usd === 'number' ? ` $${a.cost_usd.toFixed(4)}` : ''}`, { data: { report } });
      return { ok: true, recorded: true };
    } },
  { name: 'usage.snapshot', description: 'Harvest the usage ledger now and log one quiet line with an agenda item\'s spend (the item on now, or the one named): $, cached share, output, by component. Nothing in the chat or the agenda. Called when an item closes.', who: ALL,
    schema: obj({ item: int('Agenda item (omit: the current one)', { minimum: 0 }) }),
    handler: (ctx, a, call) => ctx.usage.snapshot({ item: a.item, by: call.by }) },
  { name: 'usage.tag', description: 'Mark spend as build work (product work outside the meeting, e.g. your builder subagents fixing backlog items) or meeting work, by a pattern: a case-insensitive substring of a subagent\'s id or description, a job id, or a transcript path. Written to config usage.work; the ledger re-stamps every match. Silent. Simplest instead: start a builder subagent\'s prompt with "[conn-live work: build]".', who: ['human', 'agent'],
    schema: obj({ match: TEXT('Pattern: part of a subagent description ("Fix B41"), a subagent id ("agent-a38b"), a job id or a path', 200), work: oneOf(['build', 'meeting', 'clear'], 'build: outside the meeting; meeting: the room\'s own work; clear: drop this pattern') }, ['match', 'work']),
    handler: (ctx, a) => ctx.usage.tag({ match: a.match.trim(), work: a.work }) },
  { name: 'usage.summary', description: 'The room\'s token spend from the usage ledger (usage.jsonl): paid (API keys, by service, $/hour), plan (subscription agents: tokens, list-price equivalent), build (work outside the meeting), the blended total, cached vs uncached, by agent, component, agenda item and model, and the audit (tools, MCP, errors, slowest jobs). Starts a fresh harvest in the background when the last is older than 15 s.', who: ALL, readonly: true, control: false,
    schema: obj({ item: str('One agenda item ("none": outside any item); omit for all', { maxLength: 20 }), run: int('A run (one call in this folder); omit for the latest', { minimum: 1 }) }),
    handler: (ctx, a) => { ctx.usage.kick(); return ctx.usage.summary({ item: a.item, run: a.run }); } },
  { name: 'artifact.list', description: 'All artifacts with kind, url and version; an archived one carries archived: true (archived: true lists only those, false only the tab bar\'s).', who: ALL, readonly: true,
    schema: obj({ archived: bool('true: only archived artifacts; false: only those in the tab bar') }),
    handler: (ctx, a) => ({ artifacts: ctx.artifacts.list().filter((x) => a.archived === undefined || !!x.archived === a.archived) }) },
  // pages (B99, server/pages.mjs): an .html artifact, its parts by name, its controls
  { name: 'artifact.parts', description: 'What a page (.html) is made of, by name, to point at, read, edit or comment on: its sections, cards, images, charts, tables (rows, columns), code, and its controls with their values. One short line each. part: only what is inside that part, sentences too.', who: ALL, readonly: true,
    schema: obj({ name: str('Artifact name (default the one on stage)', { maxLength: 200 }), part: str('Only this part, in full', { maxLength: 300 }) }),
    handler: async (ctx, a) => {
      const name = pageName(ctx, a.name); const page = await ctx.pages.read(name); const open = (await ctx.comments.list(name)).map((c) => ({ id: c.id, part: c.spot?.part || null, ...(c.anchor.quote ? { quote: clip(c.anchor.quote, 60) } : {}), by: c.by, text: clip(c.text, 120) }));
      if (!a.part) return { name, version: page.version, parts: outline(page, page.state), ...(open.length ? { comments: open } : {}) };
      const p = ctx.pages.part(page, a.part); const inside = page.parts.filter((x) => x.name !== p.name && within(page, x.name, p.name));
      return { name, version: page.version, part: p.name, kind: p.kind, label: p.label, parts: [p, ...inside].filter((x) => x.kind !== 'cell' || p.kind === 'row').map((x) => `${x.name} (${x.kind}) ${x.label}`).join('\n'), comments: open.filter((c) => c.part && within(page, c.part, p.name)) };
    } },
  { name: 'artifact.page', description: 'A page ready to draw: its HTML with every part marked (data-part), and the state of its controls. For the app; an agent reads artifact.parts or artifact.read.', who: ['human', 'agent'], readonly: true,
    schema: obj({ name: NAME, version: VERSION('A kept version (default the current one)') }, ['name']),
    handler: async (ctx, a) => {
      const name = pageName(ctx, a.name); const d = ctx.pages.writing(name);
      if (d && !a.version) return { name, writing: true, by: d.by, html: d.text };
      const p = await ctx.pages.readOld(name, a.version);
      return { name, version: p.version, app: p.app, html: p.app ? '' : annotate(p.html, p.parts), media: [...new Set(p.media.map((x) => x.name))], state: a.version ? {} : p.state, labels: Object.fromEntries(p.parts.map((x) => [x.name, x.label])) };
    } },
  { name: 'artifact.append', description: 'Write a page (.html) piece by piece: the human sees it grow. The first call starts it and shows it (send the <header> alone, at once), each next one adds a section, done: true finishes it (one version).', who: ['agent'],
    schema: obj({ name: TEXT('File name, e.g. pricing.html', 200), html: { type: 'string', description: 'The next piece of the page' }, done: bool('This is the last piece'), base_version: int('To write over a page: the version you read (0 for a new one). If someone changes it meanwhile, yours is kept beside it', { minimum: 0 }), reason: str('One line on why, kept in the history', { maxLength: 200 }) }, ['name', 'html']),
    redact: true,
    handler: async (ctx, a, call) => {
      if (!isPage(a.name)) throw err(400, 'a page is an .html file, e.g. pricing.html'); const name = validName(a.name); if (!name) throw err(400, `bad artifact name: ${a.name}`);
      const starting = !ctx.pages.draft(name); const r = ctx.pages.append(name, a.html, call.by, { base: a.base_version });
      if (starting) await viewChange(ctx, { focus: name }, call, { reason: a.reason }).catch(() => {});
      if (a.done) { const artifact = await ctx.pages.finish(name, call.by, { reason: a.reason }); return { artifact, ...(artifact.beside ? { note: `${name} was changed while you were writing: that version stays, yours is ${artifact.id}` } : {}) }; }
      return { ...r, note: 'On screen. Send the next section, done: true with the last.' };
    } },
  { name: 'artifact.edit', description: 'Change one part of a page (.html) and nothing else: replace it (html), swap a few words (find, with), put something before or after it, or remove it. Names and comments stay.', who: ['human', 'agent'],
    schema: obj({ name: str('Artifact name (default the one on stage)', { maxLength: 200 }), part: TEXT('The part, by name', 300), html: { type: 'string', description: 'The new HTML of the part (or what to put before, after or at its end)' },
      find: str('Words or HTML in the part to swap (must be there once)', { maxLength: 4000 }), with: str('What to put instead', { maxLength: 8000 }), op: oneOf(['replace', 'before', 'after', 'append', 'remove'], 'Default replace'), base_version: int('The version you read', { minimum: 1 }), reason: str('One line on why, kept in the history', { maxLength: 200 }) }, ['part']),
    handler: async (ctx, a, call) => {
      const name = pageName(ctx, a.name); const page = await ctx.pages.read(name); const p = ctx.pages.part(page, a.part);
      if (p.start === undefined) throw err(400, `edit ${p.in} with find and with: ${p.name} is only some of its lines`);
      if (p.cut) throw err(413, `${p.name} runs past the first megabyte of ${name}, which is all that is read for parts: nothing was changed. Edit the file itself, or split the page`);
      const { html } = page; const op = a.op || 'replace'; let next;
      if (a.find !== undefined) { const own = html.slice(p.start, p.end); const n = own.split(a.find).length - 1; if (n !== 1) throw err(n ? 409 : 404, `"${clip(a.find, 60)}" is ${n ? `there ${n} times` : 'not'} in ${p.name}; send the exact words as artifact.read shows them`); next = html.slice(0, p.start) + own.replace(a.find, () => a.with ?? '') + html.slice(p.end); } else if (op === 'remove') next = html.slice(0, p.start) + html.slice(p.end);
      else {
        if (!a.html) throw err(400, 'send html, or find and with, or op: "remove"');
        if (op === 'replace') { const tag = /^[\w-]+/.exec(html.slice(p.start + 1))[0]; const whole = new RegExp(`^\\s*<${tag}[\\s>]`, 'i').test(a.html); next = whole ? html.slice(0, p.start) + a.html.trim() + html.slice(p.end) : html.slice(0, p.open) + a.html + html.slice(p.close); } else { const at = op === 'before' ? p.start : op === 'after' ? p.end : p.close; next = `${html.slice(0, at)}${op === 'before' ? a.html : `\n${a.html}`}\n${html.slice(at)}`; }
      }
      const art = await ctx.artifacts.write(name, next, call.by, { base: a.base_version ?? page.version, reason: a.reason || `${op === 'remove' ? 'removed' : 'changed'} ${p.name}` });
      return { artifact: art, part: p.name };
    } },
  { name: 'artifact.use', description: 'Use a control of a page (.html), by name: press a button, pick an option, move a slider, fill a field, open or close a fold. Returns every control\'s value and every figure the page works out from them. Only what the page declares (artifact.parts lists it), and only values it allows.', who: ALL,
    schema: obj({ name: str('Artifact name (default the one on stage)', { maxLength: 200 }), control: TEXT('The control, by name', 100), value: str('The value (none for a button; a fold or a checkbox flips without one)', { maxLength: 500 }) }, ['control']),
    handler: (ctx, a, call) => ctx.pages.use(pageName(ctx, a.name), a.control, a.value, call.by) },
  { name: 'artifact.report', description: 'What a page with its own script shows now (its fields and outputs): the page\'s word, never written down as the human\'s. Sent by the app that has it on screen.', who: ['human'], readonly: true,
    schema: obj({ name: NAME, state: { type: 'object', description: 'name -> value' } }, ['name', 'state']), handler: (ctx, a) => ctx.pages.report(pageName(ctx, a.name), a.state) },
  { name: 'artifact.archive', description: 'Archive an artifact (on: false brings it back): it leaves the tab bar and the voices\' list, its file and versions stay, artifact.list still shows it, and opening it brings it back. The stage lets go of it. No task, no speech.', who: ['human', 'agent'],
    schema: obj({ name: TEXT('Artifact name', 200), on: bool('true archives (default), false brings it back'), reason: REASON }, ['name']),
    handler: async (ctx, a, call) => { const r = await setArchived(ctx, a.name, a.on !== false, call.by, a.reason); return { name: r.name, archived: r.archived, changed: r.changed, list: r.list }; } },
  { name: 'artifact.history', description: 'The kept versions of a text artifact: v, writer, time, reason, size (oldest first).', who: ALL, readonly: true,
    schema: obj({ name: NAME }, ['name']),
    voice: [{ name: 'artifact_history', description: 'Who changed a doc and when: its versions with writer, time and the reason given. Read-only.' }],
    handler: (ctx, a) => ctx.artifacts.history(docName(ctx, a.name)) },
  { name: 'artifact.read', description: 'Read a text artifact: the current version, or a kept one. part: one part of a page (.html), its words and its HTML.', who: ALL, readonly: true,
    schema: obj({ name: NAME, part: str('One part of a page, by name ("costs", "prices/pro", "setup/3-7")', { maxLength: 300 }), version: VERSION('A kept version (default the current one)') }, ['name']),
    handler: async (ctx, a) => {
      const name = docName(ctx, a.name);
      if (ctx.artifacts.find(name).kind === 'image') throw err(415, `${name} is an image: open /artifacts/${encodeURIComponent(name)}`);
      if (a.part) { const page = await ctx.pages.readOld(pageName(ctx, name), a.version); const p = ctx.pages.part(page, a.part); return { name, version: page.version, part: p.name, kind: p.kind, label: p.label, text: p.text, ...(p.start !== undefined ? { html: page.html.slice(p.start, p.end) } : {}) }; }
      const { bytes, ...meta } = await ctx.artifacts.readVersion(name, a.version);
      return { ...meta, content: bytes.toString('utf8') };
    } },
  { name: 'artifact.diff', description: 'What changed between two versions of a text artifact: paragraph blocks (same, add, del, change with a word diff).', who: ALL, readonly: true,
    schema: obj({ name: NAME, from: VERSION('The older version'), to: VERSION('The newer version (default the current one)') }, ['name', 'from']),
    handler: (ctx, a) => ctx.artifacts.diff(docName(ctx, a.name), a.from, a.to) },
  { name: 'artifact.restore', description: 'Bring back an old version: a new write of its bytes (history is never rewritten). Comments whose quote is back in the restored text become active again (returned as comments.reattached); the rest stay outdated. A board restore wins every open editor.', who: ['human', 'agent'],
    schema: obj({ name: NAME, version: VERSION('The version to bring back'), base_version: int('The current version you saw', { minimum: 0 }), reason: str('Why', { maxLength: 200 }) }, ['name', 'version']),
    handler: async (ctx, a, call) => {
      const art = await ctx.artifacts.restore(docName(ctx, a.name), a.version, call.by, { base: a.base_version, reason: a.reason, yieldTo: call.kind === 'agent' ? ctx.humanId : undefined });
      // comments whose quote is back in the restored text are active again; the rest stay outdated (v1.2 gaps, 4)
      const r = art.kind === 'board' || !ctx.comments ? null : await ctx.comments.recheck(art.id, art.version);
      if (r?.changed) ctx.bus.push('comments', { name: art.id });
      return { artifact: art, ...(r ? { comments: { reattached: r.reattached, outdated: r.outdated } } : {}) };
    } },

  // comments and highlights on docs (artifacts/.comments/<name>.jsonl)
  { name: 'comment.add', description: 'Highlight or comment on a passage of a doc, anchored by its quote. to = an agent makes it an ask (feed tag ASK; a task when the task system is present).', who: ALL,
    schema: obj({ name: str('Artifact name (default the doc on stage)', { maxLength: 200 }), quote: str('The passage as rendered (a paraphrase anchors to the nearest sentence)', { maxLength: 2000 }), part: str('On a page (.html): the part, by name ("prices/pro", "the Option B card"), alone or with a quote from it', { maxLength: 300 }),
      prefix: str('Up to 32 characters before the quote', { maxLength: 200 }), suffix: str('Up to 32 characters after it', { maxLength: 200 }),
      text: str('The comment (empty for a highlight)', { maxLength: 4000 }), kind: oneOf(['highlight', 'comment'], 'Default: comment if there is text'),
      to: str('An agent id or name to ask', { maxLength: 60 }), version: int('The version the quote was taken from', { minimum: 0 }) }),
    voice: [{ name: 'comment_on_doc', description: 'When the human asks to comment on a passage of a doc ("comment on the Q6 credit line: say it was the standards team"): pin their words to it. about = a few words from the passage.',
      schema: obj({ about: TEXT('A few words from the passage', 300), text: TEXT('The comment, in their words', 2000), artifact: str('The doc (default the one on screen)') }, ['about', 'text']),
      map: (v) => ({ quote: v.about, text: v.text, ...(v.artifact ? { name: v.artifact } : {}) }) }],
    handler: (ctx, a, call) => addComment(ctx, a, call) },
  { name: 'comment.reply', description: 'Reply to a comment.', who: ALL,
    schema: obj({ id: TEXT('Comment id, e.g. cm3', 20), text: TEXT('The reply', 4000), name: str('Artifact name (found from the id if omitted)', { maxLength: 200 }) }, ['id', 'text']),
    handler: (ctx, a, call) => changeComment(ctx, a, call, 'replied to', (name) => ctx.comments.reply(a.id, name, a.text.trim(), call.by)) },
  { name: 'comment.resolve', description: 'Resolve a comment (or reopen it with status open).', who: ALL,
    schema: obj({ id: TEXT('Comment id', 20), name: str('Artifact name', { maxLength: 200 }), status: oneOf(['resolved', 'open'], 'Default resolved') }, ['id']),
    handler: (ctx, a, call) => changeComment(ctx, a, call, a.status === 'open' ? 'reopened' : 'resolved', (name) => ctx.comments.resolve(a.id, name, a.status || 'resolved', call.by)) },
  { name: 'comment.list', description: 'The comments and highlights on a doc (open ones; all = resolved too), each with outdated when its quote no longer matches.', who: ALL, readonly: true,
    schema: obj({ name: str('Artifact name (default the doc on stage)', { maxLength: 200 }), all: bool('Include resolved') }),
    handler: async (ctx, a) => { const name = docName(ctx, a.name); return { name, version: ctx.artifacts.find(name).version, comments: await ctx.comments.list(name, { all: !!a.all }) }; } },

  // agenda
  { name: 'agenda.set_item', description: 'Set an agenda item\'s status (now|next|parked|done) and its one-line outcome, or reword it (text: the human or an agent, e.g. refining questions read from an image; pass expected_rev). A new text takes a new title too (title: a few words).', who: ALL,
    schema: obj({ item: int('Item id (its number)', { minimum: 1 }), status: oneOf(STATUSES, 'now to start, done with an outcome, parked to set aside'), outcome: str('The one-line answer, in their words', { maxLength: 400 }),
      text: TEXT('The item reworded (the human, agents, and the host voice when the human states or changes it; other voices add or park items instead)', 400),
      title: AGENDA_TITLE, detail: AGENDA_DETAIL, expected_rev: AGENDA_REV }, ['item']),
    voice: [{ name: 'set_agenda_item', description: 'The agenda is the topic map and follows what the human says. now to start an item, done with a one-line outcome, parked to set it aside, text to reword it when the human states or changes its goal ("update the agenda: first we clarify X" -> text "Clarify X"). Act at once on any agenda ask, even "someone needs to update the agenda": never ask them to repeat it. A reword is silent; starting or closing an item is not: then say one short line, the outcome (when closed) and the next step. A yes to the plan at the start starts item 1 (never marks it done).',
      schema: obj({ item: int('Item id (its number)', { minimum: 1 }), status: oneOf(STATUSES, 'now to start, done with an outcome, parked to set aside'), outcome: str('The one-line answer once it has landed, never the goal', { maxLength: 400 }),
        text: TEXT('The item reworded in the human\'s words (short, fillers out), when they state or change its goal', 400) }, ['item']) }],
    handler: async (ctx, a, call) => {
      // v1.15 (B36): the host rewords an item when the human states or changes it; other voices still add or park
      if (a.text !== undefined && call.kind === 'voice' && call.by !== host(ctx.config).id) throw err(403, 'only the host voice rewords agenda items: add one (add_agenda_item) or park it');
      const s0 = await screenGuard(ctx, call, 'agenda'); if (s0) return s0; // S23 B314
      const o = agendaOrderGuard(ctx, a, { ...call, setItem: true }); if (o) return o; // S24 B318 (S25 B329: set_agenda_item's done and park too)
      const r = await ctx.agenda.setItem(a, call.by);
      await openAskedAgenda(ctx, call, r); // S25 B335
      // S24 B317 (21 Dec, 13:07:30, 13:20:40): Conn moved the agenda and said nothing. A start or a close by the host is
      // answered in one spoken line: the outcome, and the next step
      if (call.kind === 'voice' && call.by === host(ctx.config).id && (a.status === 'now' || a.status === 'done') && r && typeof r === 'object' && !r.duplicate) {
        const list = ctx.agenda.list?.() || [];
        const next = list.find((x) => x.status === 'now') || list.find((x) => x.status === 'next' && x.id > Number(a.item)) || list.find((x) => x.status === 'next');
        return { ...r, note: a.status === 'done' ? `Say one short line now: what item ${a.item} came to, then the next step${next ? ` (item ${next.id}, ${next.title || next.text})` : ''}.` : `Say one short line now: item ${a.item} is on, and what ${ctx.names.human} does first.` };
      }
      return r;
    } },
  { name: 'agenda.add_item', description: 'Add an agenda item (a new thread, or a parked tangent). Give it a title of a few words ("Build split"); the rest of the question goes in detail.', who: ALL,
    schema: obj({ text: TEXT('The item', 400), title: AGENDA_TITLE, detail: AGENDA_DETAIL, status: oneOf(['now', 'next', 'parked'], 'Default next'), expected_rev: AGENDA_REV }, ['text']),
    voice: [{ name: 'add_agenda_item', description: 'Add a topic the human puts on the agenda or agrees to (next, or now to start it), or park a tangent (parked). Short, in their words; never one already there in other words (reword that one with set_agenda_item).', schema: obj({ text: TEXT('The item', 400), status: oneOf(['now', 'next', 'parked'], 'Default next') }, ['text']) }],
    // a voice's add skips an item already open in other words (v1.15: the host and the agenda keeper may both catch it)
    handler: async (ctx, a, call) => (await screenGuard(ctx, call, 'agenda')) || ctx.agenda.addItem({ ...a, fresh: call.kind === 'voice' }, call.by) }, // (S23 B314)
  { name: 'agenda.add_items', description: 'Add several agenda items at once, in order, skipping any already on the agenda (e.g. questions read from a screenshot). message + action mark that chat proposal button done.', who: ['human', 'agent'],
    schema: obj({ items: { type: 'array', items: TEXT('An item', 1000), minItems: 1, maxItems: 60, description: 'The items, in order' }, status: oneOf(['next', 'parked'], 'Default next'),
      message: str('The chat message whose button this is', { maxLength: 80 }), action: str('That button\'s id', { maxLength: 40 }), expected_rev: AGENDA_REV }, ['items']),
    handler: async (ctx, a, call) => {
      const r = await ctx.agenda.addItems({ items: a.items, status: a.status, expected_rev: a.expected_rev, fresh: true }, call.by);
      if (a.message) ctx.reader?.markDone(a.message, a.action, call.by);
      return { added: r.added, skipped: r.skipped, agenda: r.agenda, rev: r.rev };
    } },

  { name: 'agenda.remove_item', description: 'Remove an agenda item: the human only, from the agenda dropdown. An agent that thinks an item should go proposes it to the human (or parks it); it never removes one.', who: ['human'],
    schema: obj({ item: int('Item id (its number)', { minimum: 1 }), expected_rev: AGENDA_REV }, ['item']),
    handler: (ctx, a, call) => ctx.agenda.removeItem(a, call.by) },

  // B116: the agenda drawer. The host opens it to go over the agenda with the human at the start of a call, and closes it
  // once the agenda is agreed. Applies at once, whoever asks (not a layout proposal); the human's own clicks follow it.
  { name: 'agenda.show', description: 'Open or close the agenda drawer on the human\'s screen (the dropdown under the agenda row): open it to go over the agenda together, close it once it is agreed. Applies at once.', who: ALL,
    schema: obj({ open: bool('true opens the drawer, false closes it'), reason: REASON }, ['open']),
    voice: [{ name: 'show_agenda', host: true, description: 'Open the agenda drawer on the human\'s screen (open: true) to go over the agenda together at the start of the call, and close it (open: false) once they agree with it; open it again whenever they ask to see it. Call it with no words before it.', schema: obj({ open: bool('true opens it, false closes it') }, ['open']) }],
    handler: async (ctx, a, call) => {
      // no agenda: nothing is shown (the row and its drawer are not there), and no flag is left to open it later
      if (a.open && !ctx.agenda.list().length) return { applied: false, open: false, view: ctx.view.get(), note: `There is no agenda yet: nothing to show. Ask ${ctx.names.human} what they want from the call.` };
      // B157 (15 Dec 15:00:21, the Alpha room: "All set, the agenda is closed again. Back to Alpha."): once the agenda was
      // agreed (closed once, or an item done), opening or closing it again is a screen change and that is the answer
      const again = !!ctx.agendaAgreed || ctx.agenda.list().some((it) => it.status === 'done');
      const r = await ctx.view.setAgenda(!!a.open, call.by, a.reason ?? call.reason ?? (a.open ? 'the agenda, to agree on it' : 'the agenda is agreed'));
      // agreed: the host's own close, its opening's end (review: his clicks on the drawer, a preview dismissed before the
      // opening, agree to nothing)
      if (!a.open && r.applied !== false && call.kind === 'voice') ctx.agendaAgreed = true;
      // S21 B299 (19 Dec 16:43:29: "Can you please close the agenda?" got "Done."): already open or closed, nothing was done,
      // and the result says so: the host says it is already so if he asked, never "Done"
      // (review P3) for the host voice only: any other caller gets what it got before (an unchanged drawer reads as applied)
      const host = call.kind === 'voice';
      const already = { applied: false, unchanged: true, already: true };
      const was = `It's already ${a.open ? 'open' : 'closed'}`;
      // S25 B335 (15:53:08): "open up the agenda again and tell me what's next": the drawer is not all of that answer
      // (S25 review P3, 2167-2169: also when it was open already: his question is still answered)
      if (again && host && a.open && wantsAgendaLine(ctx)) return { ...r, ...(r.unchanged ? { applied: true, already: true } : {}), open: true, note: `The agenda is ${r.unchanged ? 'already ' : ''}open on ${ctx.names.human}'s screen. Now answer the rest of his words in one short line: ${agendaNow(ctx)}. Never read the whole list out.` };
      if (host && r.unchanged && again) return { ...r, ...already, open: !!a.open, note: ALREADY_NOTE(ctx, was) };
      if (again) return { ...r, ...(r.unchanged ? { applied: true } : {}), open: !!a.open, no_reply: true, note: `The agenda drawer is ${a.open ? 'open' : 'closed'} on ${ctx.names.human}'s screen: that is the answer. Say nothing about it.` };
      // (review P2) the opening's own script holds: a short room never reads the items out (B184)
      if (host && r.unchanged) return { ...r, ...already, open: !!a.open, note: `${ALREADY_NOTE(ctx, was)} ${a.open ? (openingShortOf(ctx) ? 'Never read the items out: in a few words, ask to start with the first item.' : 'Name the items in one sentence and ask if it is right.') : 'Then start the first item.'}` };
      return { ...r, ...(r.unchanged ? { applied: true } : {}), open: !!a.open,
        // B184 review: a short room's opening never reads the items out: its tool result says the same
        note: a.open ? (openingShortOf(ctx) ? `The agenda is open on ${ctx.names.human}'s screen: never read the items out. In a few words, ask to start with the first item; apply any change; once agreed, show_agenda({ open: false }).` : `The agenda is open on ${ctx.names.human}'s screen. Name the items in one sentence and ask if it is right; apply any change; once agreed, show_agenda({ open: false }).`) : `The agenda drawer is closed. Start the first item${ctx.config.participants.some((p) => p.kind === 'agent' && p.mode !== 'director') ? ', with no roles question: the work is set' : ''}.` };
    } },

  // meeting discipline (contract v1.9, the design notes): the time budget, outcomes, the deliverable
  { name: 'meeting.budget', description: 'Set the session\'s time budget (minutes, the total from when the human joined), change it (add: minutes more, or fewer), or plan an agenda item\'s share. 0 clears it.', who: ALL,
    schema: obj({ minutes: int('The total budget in minutes (0 clears it)', { minimum: 0, maximum: 480 }), add: int('Minutes to add (negative to take off)', { minimum: -480, maximum: 480 }),
      shares: { type: 'array', maxItems: 40, items: obj({ item: int('Agenda item id', { minimum: 1 }), minutes: int('Its planned minutes (0 = an equal share)', { minimum: 0, maximum: 480 }) }, ['item', 'minutes']), description: 'Planned minutes per agenda item' } }),
    voice: [{ name: 'set_time_budget', host: true, description: 'Set or change the session\'s time budget when the human gives one ("we have 45 minutes", "add ten minutes"), or plan an item\'s share. Silent: the clock is on screen.' }],
    handler: async (ctx, a, call) => { const r = await ctx.meeting.setBudget(a, call.by); return call.kind === 'voice' && r && typeof r === 'object' && r.ok !== false && !r.error ? { ...r, no_reply: true } : r; } }, // S24 B318: the clock shows it
  { name: 'agenda.close', description: 'Close an agenda item with its outcome (a decision, next steps with owners, or a one-line outcome; park: true to set it aside), optionally starting the next item; or confirm an outcome (item and confirmed only). The human\'s own close is confirmed; anyone else\'s is read back in one line by the host and confirmed by the human.', who: ALL,
    schema: obj({ item: int('Item id (its number)', { minimum: 1 }), decision: str('What was decided, in their words', { maxLength: 400 }),
      next_steps: { type: 'array', maxItems: 10, items: obj({ step: TEXT('The next step', 300), owner: str('Who does it', { maxLength: 60 }), due: str('When', { maxLength: 40 }) }, ['step']), description: 'Next steps, each with an owner' },
      outcome: str('A one-line outcome when there is no decision or next step', { maxLength: 400 }), open_question: str('What stays open', { maxLength: 300 }),
      park: bool('Set the item aside unfinished'), confirmed: bool('The human confirmed the outcome (alone with item: confirm the recorded one; false: it needs a fix)'),
      next: { type: ['boolean', 'integer'], description: 'Start the next item too: true for the first next one, or its id' } }, ['item']),
    voice: [{ name: 'close_item', host: true, description: 'Close the agenda item being discussed with its outcome (decision, next steps with owners) the moment it lands, and start the next with next: true. Then read the outcome back in one line and wait; a yes is close_item({ item, confirmed: true }), a fix is close_item again.',
      schema: obj({ item: int('Item id', { minimum: 1 }), decision: str('The decision, in their words', { maxLength: 400 }), next_steps: { type: 'array', maxItems: 6, items: obj({ step: TEXT('The step', 300), owner: str('Who', { maxLength: 60 }) }, ['step']), description: 'Next steps with owners' },
        outcome: str('A one-line outcome otherwise', { maxLength: 400 }), park: bool('Park it unfinished'), confirmed: bool('The human said yes to the read-back'), next: bool('Start the next item') }, ['item']) }],
    handler: async (ctx, a, call) => {
      if (call.kind === 'voice') {
        const s0 = await screenGuard(ctx, call, 'agenda'); if (s0) return s0;
        const again = closeRepeat(ctx, a); if (again) return again; // S24 B318: one refused close per item per turn
        const done = closeAgain(ctx, a); if (done) return done; // S24 review 13: one close per item per turn of his
        const o = agendaOrderGuard(ctx, a, call); if (o) { noteCloseRefusal(ctx, a, o); return o; } // S24 B318
        const g = closeGuard(ctx, a); if (g.refused) { noteCloseRefusal(ctx, a, g); return g; } a = g.args;
      }
      const r = await ctx.meeting.close(a, call.by, { kind: call.kind });
      if (call.kind === 'voice') noteCloseDone(ctx, a, r);
      await openAskedAgenda(ctx, call, r); // S25 B335
      if (r?.read_back) (ctx.readBacks ??= new Map()).set(String(a.item), { at: Date.now() }); // B246 review: the yes must come after this
      return r;
    } },
  { name: 'meeting.deliverable', description: 'Write outcomes.md now (it is also written when the room ends): decisions, next steps with owners, artifacts made, open questions, time against plan. It goes on the stage.', who: ALL, live: true,
    schema: obj({}),
    voice: [{ name: 'write_outcomes', host: true, description: 'Write the outcomes doc (decisions, next steps, open questions, time) when the human asks for the outcomes or a recap. It goes on screen; say one line at most.' }],
    handler: async (ctx, a, call) => { const r = await ctx.meeting.deliverable({ reason: 'asked', by: call.by }); focusOutcomes(ctx, call); return r; } },

  // conversation surfaces
  { name: 'choices.show', description: 'Show a choices card (2-4 options); the pick arrives as [CHOICE <card>] <title> to everyone.', who: ['voice', 'agent'], live: true,
    schema: obj({ title: TEXT('The question', 200), options: { type: 'array', minItems: 2, maxItems: 4, items: obj({ title: TEXT('Option', 120), detail: str('One line', { maxLength: 300 }) }, ['title']) }, multi: bool('Allow several picks') }, ['title', 'options']),
    voice: [{ name: 'show_choices', description: 'Put 2 to 4 frames or options on screen, only once the human has said what they want from this question, says they are stuck, or asks for options. Never to open a topic or after a half-finished thought: listen first. The human clicks or says one; the pick arrives as [CHOICE ...].' }],
    handler: async (ctx, a, call) => {
      if (call.kind === 'voice') {
        await settleTranscript(ctx);
        const g = choicesAllowed(ctx);
        if (g.why === 'asked') ctx.turns.askUsed = ctx.turns.last.at;
        if (!g.ok) {
          const h = ctx.names.human;
          ctx.bus.emit(call.by, 'GUARD', `choices card held back (${g.why === 'mid-thought' ? `${h} was mid-thought` : `${h} has not laid out this question yet`}): ${a.title}`, { data: { action: 'choices.show', why: g.why, title: a.title } });
          return { ok: false, refused: true, why: g.why, note: g.why === 'mid-thought'
            ? `Not shown: ${h} was mid-sentence. Say nothing and let them finish.`
            : `Not shown yet: ${h} has not laid out this question. Listen first: reflect what they said or ask what they want from it. Offer frames once they say what they are after, say they are stuck, or ask for options.` };
        }
      }
      // the card id is reserved and the file created exclusively (base 0) inside one transaction
      const card = await ctx.store.serial('choices:new', async () => {
        const n = (await ctx.store.list('artifacts')).reduce((m, f) => Math.max(m, Number((f.match(/^c(\d+)\.choices\.json$/) || [])[1] || 0)), 0) + 1;
        const c = { id: `c${n}`, title: a.title, multi: !!a.multi, options: a.options.map((o, i) => ({ id: String.fromCharCode(97 + i), title: o.title, ...(o.detail ? { detail: o.detail } : {}) })),
          picked: [], rev: 1, by: call.by, at: new Date().toISOString() };
        await ctx.artifacts.write(`${c.id}.choices.json`, JSON.stringify(c, null, 2), call.by, { base: 0 });
        return c;
      });
      ctx.picks.set(card.id, { card: card.id, title: card.title, options: [] });
      const v = await ctx.view.change({ focus: `${card.id}.choices.json` }, call.by, { human: false, reason: a.title }).catch(() => null);
      return { card: card.id, options: card.options.map((o) => `${o.id}: ${o.title}`), on_screen: !!v?.applied, note: 'Wait for the pick; it arrives as [CHOICE ...].' };
    } },
  { name: 'choices.pick', description: 'Pick an option on a choices card (revision-checked). A voice records what the human said aloud.', who: ['human', 'voice'],
    schema: obj({ card: TEXT('Card id, e.g. c1', 40), option: TEXT('Option id (a, b, ...) or its title', 200), expected_rev: int('The card rev you saw', { minimum: 1 }) }, ['card', 'option']),
    voice: [{ name: 'pick_choice', description: 'When the human says which option they want on a choices card, record it (card id and option id or title). Their spoken pick replaces an earlier one.',
      schema: obj({ card: TEXT('Card id, e.g. c1', 40), option: TEXT('Option id (a, b, ...) or its title', 200) }, ['card', 'option']) }],
    handler: async (ctx, a, call) => {
      if (!/^c\d+$/.test(a.card)) throw err(400, `bad card id ${a.card}`);
      let res;
      await ctx.artifacts.update(`${a.card}.choices.json`, (buf) => {
        if (!buf) throw err(404, `no choices card ${a.card}`);
        let card; try { card = JSON.parse(buf.toString('utf8')); } catch { throw err(500, `${a.card}.choices.json is not valid JSON`); }
        if (a.expected_rev !== undefined && a.expected_rev !== card.rev) throw Object.assign(err(409, `card ${a.card} is at rev ${card.rev}`), { body: { card } });
        const want = a.option.toLowerCase();
        const o = card.options.find((x) => x.id === want) || card.options.find((x) => x.title.toLowerCase() === want);
        if (!o) throw err(400, `no option "${a.option}" on ${a.card} (${card.options.map((x) => `${x.id}: ${x.title}`).join(', ')})`);
        if (!card.multi && card.picked[0] === o.id) { res = { card: card.id, picked: card.picked, rev: card.rev, unchanged: true }; throw Object.assign(new Error('unchanged'), { unchanged: true }); }
        // a click changing an existing single pick must show it saw the current card; a spoken pick is the human's word
        if (!card.multi && card.picked.length && a.expected_rev === undefined && call.kind !== 'voice') throw Object.assign(err(409, `card ${a.card} already has a pick; send expected_rev to change it`), { body: { card } });
        card.picked = card.multi ? [...new Set([...card.picked, o.id])] : [o.id];
        card.rev += 1; card.picked_by = call.by; card.picked_at = new Date().toISOString();
        res = { card: card.id, title: card.title, option: o, picked: card.picked, rev: card.rev, options: card.options };
        return JSON.stringify(card, null, 2);
      }, call.by).catch((e) => { if (!e.unchanged) throw e; });
      if (res.unchanged) return res;
      ctx.picks.set(res.card, { card: res.card, title: res.title, options: res.picked.map((id) => res.options.find((x) => x.id === id)?.title).filter(Boolean) });
      ctx.bus.emit(call.by, 'CHOICE', `${res.card} "${res.title}" -> ${res.option.title}`, { data: { card: res.card, option: res.option.id, title: res.option.title, rev: res.rev } });
      ctx.inject(ctx.userItem(`[CHOICE ${res.card}] ${res.option.title}`), voiceRespondFor(ctx, call.by), { to: 'all' });
      return { card: res.card, picked: res.picked, rev: res.rev, title: res.option.title };
    } },
  { name: 'pause.offer', description: 'Offer the human a pause to think: the UI shows the question and a calm timer; agents stay silent until the human speaks.', who: ['voice', 'agent'], live: true,
    schema: obj({ question: TEXT('The question to sit with', 400), seconds: int('Timer length (default 60)', { minimum: 10, maximum: 600 }) }, ['question']),
    voice: [{ name: 'offer_pause', description: 'After a hard question or a "hmm": offer a minute to think. Then stay silent until they speak.' }],
    handler: async (ctx, a, call) => {
      const seconds = a.seconds || 60;
      await ctx.view.setPause({ question: a.question, seconds, until: new Date(Date.now() + seconds * 1000).toISOString() }, call.by, 'pause offered');
      return { ok: true, seconds, note: 'Stay silent now. The timer ending is only visual; wait for them to speak.' };
    } },
  { name: 'pause.end', description: 'End the thinking pause.', who: ALL, schema: obj({}),
    handler: async (ctx, a, call) => (ctx.view.get().pause ? ctx.view.setPause(null, call.by, 'pause over') : { ok: true, unchanged: true }) },

  // research and agents
  { name: 'research.quick', description: 'A fast web answer with sources in seconds; a deep verification job follows on the room runtime (verdict: confirms|adds|changes|nothing-new).', who: ALL, live: true,
    schema: obj({ query: TEXT('The question, self-contained', 500) }, ['query']),
    voice: [{ name: 'quick_search', description: 'A public fact in seconds, with sources. Say it as a first look; a deeper check follows and lands only if it adds or changes something.' }],
    handler: (ctx, a, call) => ctx.research.quick(a, call.by) },
  { name: 'research.list', description: 'Research records: id, question, verdict.', who: ALL, readonly: true, schema: obj({}), handler: (ctx) => ({ research: ctx.research.list() }) },
  { name: 'research.show', description: 'One research record in full.', who: ALL, readonly: true, schema: obj({ id: TEXT('Record id, e.g. r3', 20) }, ['id']), handler: (ctx, a) => ctx.research.show(a.id) },
  // handoffs: one owner per ask (docs/design/handoff.md)
  { name: 'task.create', description: 'Hand an ask to an agent (the director by default): it becomes a task with one owner. A live director gets 10 s to accept, else a background job takes it.', who: ALL, live: true,
    // B254 (17 Dec, Test 6): the same ask to several agents at once is one call, `to` a list: one task per agent (its own
    // id, its own job), so a fan-out never waits on a loop of calls
    schema: obj({ to: { type: ['string', 'array'], items: str('An agent id', { maxLength: 40 }), minItems: 1, maxItems: 12, description: 'Agent id (default the director), or a list of agent ids: one task each (a fan-out)' }, ask: TEXT('The ask, in the human\'s own words where possible', 4000), kind: oneOf(TASK_KINDS, 'What is expected back'),
      artifact: str('The artifact it concerns or should produce'), quote: str('A passage it is about', { maxLength: 1000 }), agenda_item: int('The agenda item it belongs to', { minimum: 1 }) }, ['ask']),
    voice: [{ name: 'handoff', description: 'Hand work to the director (or, with to, a named agent in the room): writing or rewriting a document, a draft, a list on the board, anything to look up or check. Pass the human\'s words verbatim in ask. Call it silently: say nothing before or after (at most two words if the human is plainly waiting), then drop the topic until it lands as [TASK tN delivered]. Never write the thing yourself in chat.',
      schema: obj({ ask: TEXT('The ask, verbatim', 4000), kind: oneOf(TASK_KINDS, 'draft, edit, research, decision or other'), artifact: str('The doc it concerns, by file name'), to: str('A named agent\'s id (default the director)', { maxLength: 40 }) }, ['ask']) }],
    handler: async (ctx, a, call) => {
      if (call.kind === 'voice') await settleTranscript(ctx);
      { const s0 = await screenGuard(ctx, call, 'ask'); if (s0) return s0; } // S23 B314 (review: any recipient: the director, a default, a remote agent)
      const one = (to) => ctx.tasks.create({ to, ask: a.ask, context: { ...(a.artifact ? { artifact: a.artifact } : {}), ...(a.quote ? { quote: a.quote } : {}), ...(a.agenda_item ? { agenda_item: a.agenda_item } : {}) },
        expects: { kind: a.kind, ...(a.kind === 'draft' || a.kind === 'edit' ? { artifact: a.artifact } : {}) } }, call.by);
      if (!Array.isArray(a.to)) return quietRoute(call, await one(a.to));
      const ids = [...new Set(a.to)];
      for (const id of ids) { const m = member(ctx.config, id); if (!m || m.kind !== 'agent') throw err(400, `"${id}" is not an agent in this room`); } // all or nothing: checked before any is sent
      const out = [];
      for (const id of ids) {
        try { const r = await one(id); out.push({ to: id, task: r.task.id, routed: r.routed, ...(r.deduped ? { deduped: true } : {}), ...(r.note ? { note: r.note } : {}) }); }
        catch (e) { out.push({ to: id, error: e.message }); }
      }
      const sent = out.filter((x) => x.task);
      return quietRoute(call, { ok: sent.length > 0, fanout: true, tasks: out, ids: sent.map((x) => x.task), routed: sent.length ? 'job' : undefined,
        note: `${sent.length} of ${ids.length} sent (${sent.map((x) => `${x.task} -> ${ctx.nameOf(x.to)}`).join(', ')})${out.some((x) => x.error) ? `; not sent: ${out.filter((x) => x.error).map((x) => `${ctx.nameOf(x.to)} (${x.error})`).join(', ')}` : ''}.` });
    } },
  // S23 B309: the director's private notes to the agent calling, read once (context, never a task: nothing to accept,
  // deliver or answer)
  // (S23 review P1: reading takes the notes away, so it is no readonly action: a call stamped for another session is
  // refused like any change; its result, the notes' words, is never logged)
  { name: 'note.read', description: 'Read the private notes the director left you (context for your work, never a task: nothing to accept, deliver or answer; never say or post them). Each note is read once.', who: ['agent'], redact: true, schema: obj({}),
    handler: (ctx, a, call) => { const notes = takeNotes(ctx, call.by); return { notes: notes.map((n) => ({ id: n.id, from: ctx.nameOf(n.from), at: n.at, text: n.text })), note: notes.length ? 'Context for your work, not a task: act on it silently, answer nothing.' : 'No notes waiting.' }; } },
  { name: 'task.list', description: 'Tasks (handoffs): open ones by default.', who: ALL, readonly: true, schema: obj({ all: bool('Include finished tasks') }),
    handler: (ctx, a, call) => ({ tasks: ctx.tasks.list({ open: !a.all }).map((t) => (call.kind === 'agent' ? ctx.tasks.forAgent?.(t, call.by) ?? t : t)) }) },
  { name: 'task.accept', description: 'Take a task (within 10 s of its TASK line, or a job takes it).', who: ['agent'], schema: obj({ id: TEXT('Task id, e.g. t3', 20) }, ['id']),
    handler: async (ctx, a, call) => { const t = await ctx.tasks.accept(a.id, call.by); return ctx.tasks.forAgent?.(t, call.by) ?? t; } }, // (S20 review P1: a private ask, to its recipient)
  { name: 'task.update', description: 'Progress on a task you own: a short note, status working.', who: ['agent'], schema: obj({ id: TEXT('Task id', 20), note: str('Progress note', { maxLength: 500 }), status: oneOf(['working'], 'working') }, ['id']),
    handler: (ctx, a, call) => ctx.tasks.update(a.id, a, call.by) },
  { name: 'task.deliver', description: 'Deliver a task: name the artifact you wrote (and/or a summary). The summary is the answer the human reads in the chat, and only that: never quote the human or the task back, no "Answering Sam:". A note about yourself (holding, handed to Neon, said it aloud) is kept in the feed, not the chat. aloud: true when you already said the answer with room.say (a line you said with room.say while holding the task counts too): then nothing goes to the chat, neither a copy of the spoken words nor a note that you spoke (B204); only a written answer with more in it than what you said is posted.', who: ['agent'], live: true,
    schema: obj({ id: TEXT('Task id', 20), artifact: str('The artifact you wrote'), summary: str('The answer for the human (or a short note on what you did)', { maxLength: 4000 }), aloud: bool('You already said the answer aloud with room.say: nothing goes to the chat') }, ['id']),
    // (S20 review P1: a private task's answer never reaches the ACTION line)
    redactArgs: (args, ctx) => (args?.summary && ctx?.tasks?.get?.(args.id)?.private ? { ...args, summary: '(private)' } : args),
    handler: (ctx, a, call) => ctx.tasks.deliver(a.id, a, call.by) },
  // B245 (17 Dec, Test 5, 13:56: "Codex could be bigger" became a task for Codex, and nothing could take it back): the
  // human (a card's Cancel, or the CLI as the director) stops a task: its job is killed, a live session's later delivery
  // refused, its card withdrawn and its lines not heard yet dropped. Nothing more is posted or said for it.
  { name: 'task.cancel', description: 'Cancel a task (the human, or the director): a running job is stopped, its card withdrawn, its lines not said yet dropped, and nothing more is posted or said for it. For a task sent by mistake, or twice.', who: ['human', 'agent'],
    schema: obj({ id: TEXT('Task id, e.g. t3', 20), reason: str('Why, for the record (never shown aloud)', { maxLength: 300 }) }, ['id']),
    handler: async (ctx, a, call) => {
      if (call.kind === 'agent' && call.by !== ctx.directorId) throw err(403, 'only the human or the director can cancel a task; decline your own with task.decline');
      return cancelTask(ctx, a.id, a.reason, call.by);
    } },
  // B254 (17 Dec, Test 6): the swarm. One shared ledger the agents append to, a blind vote round with its tally, and the
  // director's open goal (an agent idle for more than 30 s while one is open is flagged on its watch). server/swarm.mjs
  { name: 'ledger.append', description: 'Append rows to a shared ledger artifact (a sorted markdown table the room keeps): rows merge on the key column (the first column unless key names another), each row records who proposed it, and the table is sorted by its score column (Score, Votes, Rating or Points) when it has one. Job agents append with their room block\'s "ledger" field.', who: ['agent', 'human'], live: true,
    schema: obj({ name: TEXT('The ledger artifact, e.g. naming-ledger.md', 120), rows: { type: 'array', items: { type: ['object', 'array'] }, minItems: 1, maxItems: 100, description: 'Rows: objects of column -> value (or arrays in the order of columns)' },
      columns: { type: 'array', items: str('A column name', { maxLength: 60 }), maxItems: 12, description: 'Column order (the first is the key unless key says otherwise)' },
      key: str('The column rows merge on (default the first column)', { maxLength: 60 }), title: str('The table\'s title', { maxLength: 120 }), open: bool('Suggest it on the stage') }, ['name', 'rows']),
    handler: (ctx, a, call) => ctx.swarm.ledgerAppend(a, call.by) },
  { name: 'vote.open', description: 'Open a vote round on a list of items (blind by default): each job agent among the voters gets its ballot as a task and answers with a room block "vote"; the director and live sessions cast with vote.cast. Once every voter cast (or on vote.close) the tally posts to the chat, goes into the ledger\'s score column when ledger is set, and onto the board when the room has the board helper.', who: ['agent', 'human'], live: true,
    schema: obj({ items: { type: 'array', items: str('An item', { maxLength: 80 }), minItems: 2, maxItems: 40, description: 'What is voted on' }, voters: { type: 'array', items: str('An agent id, or the human', { maxLength: 40 }), minItems: 1, maxItems: 12, description: 'Who votes' },
      blind: bool('Ballots stay hidden until the tally (default true)'), title: str('What the vote decides', { maxLength: 120 }), criteria: str('What to weigh (fit, sayability ...)', { maxLength: 200 }),
      scale: int('Scores run from 1 to this (default 10)', { minimum: 2, maximum: 100 }), ledger: str('A ledger to write the tally into (its score column)', { maxLength: 120 }), dispatch: bool('Send the job agents their ballots as tasks (default true)') }, ['items', 'voters']),
    handler: (ctx, a, call) => ctx.swarm.voteOpen(a, call.by) },
  // (S18 review P1) a ballot never reaches the record before the tally: its scores and note are redacted from the ACTION
  // line, success or failure, and its result keeps only who voted and who is left
  { name: 'vote.cast', description: 'Cast a ballot in an open vote: scores for its items. An agent casts as itself; the director may cast the human\'s.', who: ['agent', 'human'], live: true,
    redactArgs: (a) => ({ ...(a.id ? { id: a.id } : {}), ...(a.voter ? { voter: a.voter } : {}), scores: '(sealed)', ...(a.note ? { note: '(sealed)' } : {}) }),
    redact: (out) => ({ ok: out?.ok, vote: out?.vote, voter: out?.voter, waiting: out?.waiting, ...(out?.tally ? { tally: out.tally } : {}) }),
    schema: obj({ id: str('The vote, e.g. v1 (default the open one you vote in)', { maxLength: 20 }), voter: str('Whose ballot (default yours)', { maxLength: 40 }), scores: { type: 'object', description: '{ "<item>": <score> }' }, note: str('One line of reasoning, shown with the tally', { maxLength: 300 }) }, ['scores']),
    handler: (ctx, a, call) => ctx.swarm.voteCast(a, call.by) },
  { name: 'vote.close', description: 'Close a vote early: the tally of the ballots cast so far posts.', who: ['agent', 'human'], live: true, schema: obj({ id: TEXT('The vote, e.g. v1', 20) }, ['id']),
    handler: (ctx, a, call) => ctx.swarm.voteClose(a, call.by) },
  { name: 'vote.list', description: 'Vote rounds: items, voters, who cast; the tally once closed (or when not blind).', who: ALL, readonly: true, schema: obj({}), handler: (ctx) => ({ votes: ctx.swarm.voteList() }) },
  { name: 'swarm.goal', description: 'The director restates the human\'s intent in one line as an open goal (done: true closes it). While a goal is open, an agent idle for more than 30 s is flagged on the director\'s watch (agent-idle).', who: ['agent'], live: true,
    schema: obj({ intent: str('The human\'s goal in one line', { maxLength: 300 }), id: str('A goal to restate or close, e.g. g1', { maxLength: 20 }), done: bool('Close it') }),
    handler: (ctx, a, call) => {
      if (call.by !== ctx.directorId) throw err(403, 'only the director sets the room\'s goals');
      return a.id || a.done ? ctx.swarm.goal(a, call.by) : { ...ctx.swarm.goal(a, call.by), goals: ctx.swarm.goalList().filter((g) => g.status === 'open') };
    } },
  { name: 'task.decline', description: 'Decline a task. A named agent\'s decline goes to the host with your reason (meant for someone else: name them, "meant for Claude"; the host hands it on); the director\'s goes to a background job.', who: ['agent'], schema: obj({ id: TEXT('Task id', 20), reason: str('Why; meant for someone else, name them', { maxLength: 500 }) }, ['id']),
    handler: (ctx, a, call) => ctx.tasks.decline(a.id, a, call.by) },
  { name: 'director.ping', description: 'Tell the room the director is attached (conn-live watch sends it every 30 s, with watch: true), so handoffs go to it live. A watching director accepts tasks addressed to it on arrival (v1.5). Sent as a named agent (`conn-live watch --as <id>`), it is that agent\'s heartbeat: its live session is here (B38).', who: ['agent'], readonly: true,
    schema: obj({ watch: bool('Sent by conn-live watch: the director sees every TASK line, so its tasks are accepted on arrival'), session: str('The director\'s Claude Code session id ($CLAUDE_CODE_SESSION_ID): the local history names it (B117)', { maxLength: 200 }) }),
    handler: (ctx, a, call) => {
      // B18: only the director's own ping counts (`conn-live watch --as fable` would have made the director
      // "watching", its tasks auto-accepted and never picked up); another agent's ping marks only that agent as seen
      if (call.by !== ctx.directorId) return { ok: true, director: false, agent: call.by, note: 'not the director: this marks only your own session as live in the room' };
      if (a.watch) { const fresh = !ctx.tasks.watchingNow(); ctx.tasks.watching(); if (fresh) ctx.purposeFlag?.().catch?.(() => {}); } // (B265: a watch that just attached hears a missing purpose)
      if (a.session) ctx.directorSessionSeen?.(a.session); // B117: the call's director, once it directs a live call
      checkPresence(ctx);
      return { ok: true, live: ctx.tasks.directorLive(), auto_accept: ctx.tasks.autoAccept() };
    } },
  { name: 'agent.ask', description: 'Hand a question to a background agent: a roster agent by id (with its role file), or the director\'s research brain when no agent is given.', who: ALL, live: true,
    secret: (args, kind) => kind === 'human' && args.deliver === 'none', // the card's Privately: the words stay off the feed
    schema: obj({ agent: str('A roster agent id (omit for the director brain)'), question: TEXT('A self-contained request'), deliver: oneOf(['when_idle', 'no', 'none'], 'How the result reaches the voice') }, ['question']),
    voice: [
      { name: 'ask_director', description: 'Hand deeper work to the director (background research, reading, a drawing, a document, code). Call silently: say nothing before or after (at most two words if the human is plainly waiting). Returns at once; the result arrives as [DIRECTOR RESULT jN].', schema: obj({ task: TEXT('A self-contained request with all the context needed') }, ['task']), map: (v) => ({ question: v.task }) },
      { name: 'ask_agent', description: 'Hand a question to a background roster agent by id (e.g. the skeptic once a claim has firmed up). Pass his question on as he asked it: one short sentence, nothing added. Call silently: say nothing before or after (at most two words if the human is plainly waiting). The answer returns at the next seam.', schema: obj({ agent: TEXT('Roster agent id or name', 40), question: TEXT('The human\'s question in his own words. Never widen it: no "research", no sources, examples, scope or format he did not ask for') }, ['agent', 'question']) },
    ],
    handler: async (ctx, a, call) => {
      // the voice asking the director is a handoff: the live director takes it, else a job does (dogfood #19);
      // the voice asking a named agent is a task to that agent (its chip, its delivery, its memory; contract v1.3)
      if (call.kind === 'voice') await settleTranscript(ctx); // B83: his own words go with it
      { const s0 = await screenGuard(ctx, call, 'ask'); if (s0) return s0; } // S23 B314 (review: ask_director and a remote agent too)
      if (call.kind === 'voice' && ctx.tasks && (!a.agent || namedAgent(ctx, a.agent))) {
        const r = await ctx.tasks.create({ ask: a.question, ...(a.agent ? { to: a.agent } : {}), expects: { kind: 'research' } }, call.by);
        return quietRoute(call, { status: 'started', task_id: r.task.id, routed: r.routed, note: r.note, ...(r.reply_required ? { reply_required: true } : {}) });
      }
      // a remote agent (contract v1.3): the question is a task in its queue, never a local job
      if (a.agent && member(ctx.config, a.agent)?.remote) {
        const r = await ctx.tasks.create({ to: a.agent, ask: a.question, expects: { kind: 'research' } }, call.by);
        return quietRoute(call, { status: 'started', task_id: r.task.id, agent: a.agent, routed: r.routed, note: r.note, ...(r.reply_required ? { reply_required: true } : {}) });
      }
      return askAgent(ctx, a, call.by);
    } },
  // named agents (contract v1.3)
  { name: 'agent.add', description: `Add a named agent to the room (a preset: ${Object.keys(AGENT_PRESETS).join(', ')}; or id, name, runtime, model): it joins the roster, its runtime is allowed here, and everyone can address it by name.`, who: ['human', 'agent'],
    schema: obj({ preset: oneOf(Object.keys(AGENT_PRESETS), 'A preset'), id: str('Participant id', { maxLength: 32 }), name: str('Display name', { maxLength: 40 }), runtime: str('Engine (runtime adapter id)', { maxLength: 40 }),
      model: str('Engine model', { maxLength: 80 }), avatar: str('logo:gemini, logo:antigravity, logo:codex, logo:hermes, logo:claude, glyph:<x>, initial, img:<file in the room assets/> or an https image URL (fetched once and cached)', { maxLength: 300 }), color: str('Its orb colour: #rrggbb or a plain name (green); the orb, its name and its votes on the board all wear it', { maxLength: 60 }), role: str('Role file name', { maxLength: 60 }),
      aliases: { type: 'array', items: str('Another spelling', { maxLength: 40 }), maxItems: 8, description: 'Other spellings the speech recognizer may produce' },
      mcp: { type: 'array', items: oneOf(Object.keys(AGENT_MCP), 'An allowlisted MCP server'), maxItems: 4, description: 'Allowlisted MCP servers the agent may use (v1.13; antigravity only): exa = Exa web search; fetch = a GET to the public internet (on for antigravity by default)' },
      voice_hint: str('B226: how its voice should sound, in plain words ("calm older British narrator", "bright young marketer"): the room casts a fitting, distinct voice', { maxLength: 200 }),
      voice: str('An exact voice (a Gemini voice name or an ElevenLabs voice ID): wins over any casting', { maxLength: 60 }),
      tts_model: str('Its speech model (default Gemini 3.8 Flash-Lite TTS; eleven_v4_turbo for the fastest start)', { maxLength: 60 }),
      tts_tag: str('Its default delivery, as a tag ("warm, thoughtful")', { maxLength: 80 }) }),
    handler: (ctx, a, call) => {
      // a paired phone may add an agent only on an engine the room already allows: widening runtimes_allowed is the laptop's
      if (call.device) {
        const rt = a.preset ? AGENT_PRESETS[a.preset]?.runtime : a.runtime;
        if (rt && !(ctx.config.runtimes_allowed || []).includes(rt)) deviceGuard(call, `Allowing the ${rt} engine in this room is done`);
      }
      return addAgent(ctx, a, call.by);
    } },
  { name: 'agent.remove', description: 'Remove a named agent from the room (never the director).', who: ['human', 'agent'],
    schema: obj({ id: TEXT('Participant id', 32) }, ['id']), handler: (ctx, a, call) => removeAgent(ctx, a.id, call.by) },
  { name: 'agent.forget', description: 'Drop a named agent\'s conversation in this room: its next task starts fresh.', who: ['human', 'agent'],
    schema: obj({ agent: TEXT('Participant id', 32) }, ['agent']),
    handler: async (ctx, a, call) => {
      const p = member(ctx.config, a.agent); if (!p || p.kind !== 'agent') throw err(404, `no agent "${a.agent}"`);
      const had = await ctx.agentMemory.forget(p.id);
      ctx.bus.emit(call.by, 'SETTINGS', `${p.name}'s conversation ${had ? 'forgotten' : 'was already empty'}`, { data: { forgot: p.id } });
      return { ok: true, forgot: had };
    } },
  // v1.5: named agents that edit, one writer per file
  { name: 'agent.grant_write', description: `Let a named agent edit files, only inside the folders named (inside artifacts/ or a search or memory root), one file at a time under a lease; off: true makes it read-only again. Read-only is the default. Engines that can hold a grant: ${WRITE_RUNTIMES.join(', ')} (Hermes cannot: its file tools are not confined).`, who: ['human', 'agent'],
    schema: obj({ agent: TEXT('Named agent id', 32), roots: { type: 'array', items: str('A folder (absolute, or relative to the session folder, e.g. artifacts)', { maxLength: 1000 }), maxItems: 8, description: 'Folders it may write in' }, off: bool('Take the grant away') }, ['agent']),
    handler: (ctx, a, call) => {
      deviceGuard(call, 'Write grants are given'); // what jobs can change on the laptop is the laptop's call
      if (call.kind === 'agent' && call.by !== ctx.directorId) throw err(403, 'only the director or the human gives a write grant');
      return grantWrite(ctx, a, call.by);
    } },
  { name: 'lease.claim', description: 'Take the lease on a file before you edit it (one writer per file): 423 when someone else is writing it. Claiming again renews it. Release it when you are done (it lapses after ttl_s, default 600). A named agent with a write grant gets its leases from the room automatically.', who: ['human', 'agent'],
    schema: obj({ path: TEXT('The file: absolute, or relative to the session folder (artifacts/deck.md)', 1000), ttl_s: int('How long, in seconds (10-3600, default 600)', { minimum: 10, maximum: 3600 }) }, ['path']),
    handler: (ctx, a, call) => ctx.leases.claim(a.path, call.by, { ttl_s: a.ttl_s }) },
  { name: 'lease.release', description: 'Give a file lease back. The human may release anyone\'s (force).', who: ['human', 'agent'],
    schema: obj({ path: TEXT('The file', 1000), force: bool('Release someone else\'s lease (the human only)') }, ['path']),
    handler: (ctx, a, call) => ctx.leases.release(a.path, call.by, { force: !!a.force && call.kind === 'human' }) },
  { name: 'lease.list', description: 'Who is writing which file right now (file leases).', who: ALL, readonly: true, schema: obj({}),
    handler: (ctx) => ({ leases: ctx.leases.list() }) },
  { name: 'agent.engines', description: 'The engines (runtime adapters): installed, signed in, allowed in this room; and the named agents with their conversation memory.', who: ALL, readonly: true,
    schema: obj({ fresh: bool('Probe again now (otherwise cached for 2 minutes)') }),
    handler: async (ctx, a) => ({ engines: await engines(ctx, { fresh: !!a.fresh }), presets: Object.keys(AGENT_PRESETS),
      agents: ctx.config.participants.filter((p) => p.kind === 'agent' && !p.remote).map((p) => ({ id: p.id, name: p.name, mode: p.mode, runtime: p.runtime, model: p.model || null, avatar: p.avatar || null, memory: ctx.agentMemory.get(p.id),
        // v1.5: whether its engine can hold a write grant, and the folders it may write now (read-only: none)
        can_write: WRITE_RUNTIMES.includes(p.runtime) && p.mode !== 'director', write: writeRoots(ctx, p).map((r) => ctx.leases.shown(r)) })), write_bases: writeBases(ctx).map((r) => ctx.leases.shown(r)) }) },
  { name: 'floor.hand', description: 'Give another voice in the room the floor (multi-voice, experimental); the host gets it back when they finish.', who: ['voice', 'agent'], live: true,
    schema: obj({ to: TEXT('Who gets the floor: a voice, the director, or an agent with its own voice (id or name)', 40), why: str('Why their angle is what the moment needs', { maxLength: 300 }) }, ['to']),
    voice: [{ name: 'hand_floor', host: true, description: 'Give the floor to another voice, to the director, or to an agent with its own voice, when the human asks for them or their angle is what the moment needs. Call it silently: say nothing before or after (no "let me bring X forward", no "I\'ll step back", no "X has it"). While they hold the floor or present a walkthrough, stay silent until the human speaks to you by name.' }],
    handler: async (ctx, a, call) => {
      const t = member(ctx.config, a.to) || participantOf(ctx, a.to); // the voice says names ("Claude"), not ids
      if (call.kind === 'voice' && call.by !== host(ctx.config).id) throw err(403, 'only the host can hand the floor');
      if (t && t.id === host(ctx.config).id && ctx.floor) { releaseFloor(ctx, `handed back by ${ctx.nameOf(call.by)}`); return { ok: true, to: t.id, note: `${t.name} has the floor again.` }; }
      // v1.4: the director, or an agent with its own voice, holds the floor; the host is quiet until named again
      if (t?.paused) throw err(423, `${t.name} is paused: say so, and carry on yourself`);
      if (canHoldFloor(ctx, t)) {
        if (t.id === call.by) throw err(400, 'you already have the floor');
        // B57: the room already handed it over (a turn that named it): one hand-off, one task
        if (ctx.floor?.to === t.id && !ctx.floor.auto && ctx.floor.by && ctx.floor.by !== t.id) return { ok: true, to: t.id, holder: 'agent', already: true, note: `${t.name} already has the floor and is answering. Say nothing now.` };
        // B111 (11 Dec, test call): "Yes, go ahead" started Alpha's slides and Conn also handed Alpha the floor; the extra
        // "answer aloud" job ran 74 s and Alpha's next job (a question asked during the slides) waited behind it. A tour that
        // is playing already holds the floor: no task. Paused or waiting, a hand-off still goes out (it may carry a question)
        const tour = ctx.walk?.running?.() && ctx.walk.state();
        if (tour && tour.by === t.id && (tour.status === 'playing' || tour.status === 'starting')) return { ok: true, to: t.id, holder: 'agent', already: true, presenting: true, note: `${t.name} is presenting and has the floor. Say nothing now.` };
        { const s0 = await screenGuard(ctx, call, 'floor'); if (s0) return s0; } // S23 review P2: a screen request hands nobody the floor
        // B7 (10 Dec): the floor handed to a director that is not following the room was 2 min of dead air. It is not
        // handed at all: the host says, in one line, that the director is away; its stand-in (a background job) answers
        // and takes the floor itself when its answer is ready, in the director's voice (director.away_floor: "standin",
        // the default), or nothing is started and the host offers someone else ("decline").
        if (t.id === ctx.directorId && directorAway(ctx)) return awayHandoff(ctx, t, a.why, call.by);
        // the same for an `attached: true` agent whose live session is offline (B8's signal): no silent floor. B38: not
        // seen lately is not offline yet: its floor task goes out and the room waits a few seconds for the session (a
        // heartbeat or any action as it) before the host says anything about it; config tasks.presence_wait_s: 0 declines
        // at once, as B8 did (an "answer aloud now" that would wait minutes for the session is stale by then)
        if (sessionOffline(ctx, t)) {
          const waitMs = ctx.tasks?.presenceWaitMs?.() || 0;
          if (!waitMs || !namedAgent(ctx, t.id)) return declineFloor(ctx, t, call.by, `${t.name}'s live session is offline`);
          return awaitSession(ctx, t, a.why, call.by, waitMs);
        }
        if (cannotAnswer(ctx, t.id)) return declineFloor(ctx, t, call.by, `${t.name} hit its model limit and cannot answer`);
        // B273 review (P1): recording a presentation, an agent the human did not ask is not handed the floor
        if (heldByRecording(ctx, t.id)) return { ok: false, to: t.id, held: 'recording', note: `The room is recording ${ctx.nameOf(tourOf(ctx)?.by)}'s presentation: ${t.name} speaks after it, unless ${ctx.names.human} asks for it. Say nothing.` };
        giveFloor(ctx, t.id, { by: call.by, why: a.why });
        // 9 Dec: the floor went to Alpha (a named job agent) and nothing reached it; the room sat silent 40 s. A named
        // agent gets the moment as a task (the human's last words, the reason): a job when no live session is attached
        // (its answer is spoken through its room block, then the floor comes back), else its live session's TASK line
        const task = namedAgent(ctx, t.id) && ctx.tasks ? await floorTask(ctx, t, a.why, call.by) : null;
        if (task && ctx.floor?.to === t.id) ctx.floor.task = task.id; // B245 review: the stick belongs to this answer
        if (task) return { ok: true, to: t.id, holder: 'agent', task: task.id, note: `${t.name} has the floor and is preparing its answer (${task.id}); it speaks in its own voice when ready and the floor comes back to you after. Say nothing now: no acknowledgement, no "${t.name} has it", no filler.` };
        return { ok: true, to: t.id, holder: 'agent', note: `${t.name} has the floor. Say nothing now: no acknowledgement, no "${t.name} has it". Stay silent until ${ctx.names.human} speaks to you by name.` };
      }
      if (!t || t.kind !== 'voice') throw err(400, t?.kind === 'agent' ? `"${t.name}" has no voice of its own in this room: give it one in settings, or let the director speak` : `"${a.to}" is not a voice in this room`);
      if (t.id === call.by) throw err(400, 'you already have the floor');
      ctx.bus.emit(call.by, 'FLOOR', `-> ${t.name}${a.why ? `: ${a.why}` : ''}`, { data: { to: t.id, reason: a.why || null } });
      ctx.bus.push('floor', { to: t.id, reason: a.why || null, by: call.by });
      return { ok: true, to: t.id, note: `${t.name} speaks next; say nothing now and stay silent until they finish.` };
    } },

  { name: 'walkthrough.start', description: 'Hand the room a whole walkthrough at once (a tour, a deck, a demo): steps of { show?, say? }. The ROOM plays it: every line rendered up front, each step shows (an artifact name, a part of a page as "plan.html#costs" or "plan.html#prices zoom", or { url, tab } on a site already open), waits for the frame to paint, speaks in your voice and waits for the clip. The human steers it by voice with no model round trip (next, back, repeat, go to slide N, pause, continue, stop) or with the stage buttons; a question pauses it and comes to you as a task (answer it with walkthrough.insert at "now"). pace "auto" (the default) plays through: always for a readout or a deck; "wait" only when the human asked to step through it. Starting again on the same deck continues the same walkthrough (same title, the deck\'s slide numbers): to move inside it use walkthrough.control goto. It holds the floor while it runs. On a page (.html, B338): every step shows the exact part its line is about, zoomed ("plan.html#costs zoom"), never the whole page or a section around it; to back out between topics, a step shows the next section unzoomed ("plan.html#risks") with one line about it, never a silent step; notes to keep go in comment.add. The result warns about a line over the whole of a long page. stage: true (B282) when asked to set it up, get it ready, have a starting screen or stand by: step 1\'s page goes on screen with no narration, at pace wait, the floor free; the human\'s go ("start", "go ahead", or your walkthrough.control resume on it) presents step 1 with its line at the pace asked for.', who: ['agent'], live: true,
    schema: obj({ steps: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', description: '{ show?: artifact name | { url, tab?, title? }, say?: string (at most 900 characters, about 150 words), drive?: a Marver canvas command, its steps (canvas.drive): the step speaks once it is on screen }' }, description: 'The steps, in order' },
      pace: oneOf(['auto', 'wait'], 'auto (default) plays through; wait waits for the human after each step: only when the human asked to step through'), title: str('What the walkthrough is, for the stage controls', { maxLength: 120 }),
      gap_s: { type: 'number', minimum: 0, maximum: 30, description: 'At pace auto: seconds to wait after each step\'s line, for the human to react ("pause a few seconds after each frame": 3). Default 0' },
      slides: int('How many slides the whole deck has, when some are still being built (the bar says "slide 2 of 11")'),
      stage: bool('B282: set it up only: step 1\'s page on screen, silent, waiting for the go ("set up the deck", "get it ready", "a good starting screen", "stand by")') }, ['steps']),
    handler: async (ctx, a, call) => {
      const problems = [];
      const d = validateDirectives({ steps: a.steps, ...(a.pace ? { pace: a.pace } : {}) }, problems);
      if (!ctx.walk) throw err(503, 'the walkthrough player is not running');
      if (!d) throw Object.assign(err(400, `invalid walkthrough: ${problems.join('; ')}`), { body: { problems } });
      const p = member(ctx.config, call.by);
      if (!p?.voice && call.by !== ctx.directorId) throw err(400, `${p?.name || call.by} has no voice of its own: give it one (settings.set participants voice) before a walkthrough`);
      // B148: a tour that drives a canvas has it on the stage alone first (12:06:43: "no canvas is on the stage"; 12:17:32:
      // the old tab stayed beside it); step 1 waits for it to say ready (walkthrough.mjs). B148 (c): the task it answers
      // closes when it ends
      const task = ctx.tasks?.answering?.(call.by) || null; // (review: fixed before any await: work taken meanwhile is not this tour's)
      const canvas = await stageTourCanvas(ctx, d.plan, call.by).catch((e) => { ctx.bus.emit('system', 'ERROR', `the tour's canvas: ${e.message}`); return null; });
      const w = ctx.walk.start(call.by, d.plan, { pace: d.pace, gap: a.gap_s ?? null, asked: true, why: a.title || `${ctx.nameOf(call.by)}'s walkthrough`, title: a.title || null, slides: a.slides || null, task, canvas, stage: a.stage === true });
      // B338: a line over the whole of a long page, or a silent step that flashes past, comes back as advice (it still plays)
      // (S25 review P3: judged at the pace it plays: a silent step at pace wait waits for him)
      const warnings = await tourFocusWarnings(ctx, d.plan, { pace: d.pace === 'wait' ? 'wait' : 'auto' }).catch(() => []);
      const warned = warnings.length ? { warnings } : {};
      if (a.stage === true) return { ok: true, walkthrough: w.state, ...warned, note: `Staged: step 1's page goes on screen in silence and the tour waits. Say nothing. On ${ctx.names.human}'s go, walkthrough.control {"op": "resume"} presents step 1 with its line (his own "start" does it too).` };
      return { ok: true, walkthrough: w.state, ...warned, note: 'The room plays it and handles next / back / pause itself. Do not room.say over it; a question comes to you as a task while it waits. Slides still being built: walkthrough.insert them as they land.' };
    } },
  { name: 'walkthrough.insert', description: 'Add steps to your running walkthrough. at "now": an answer to the human\'s question, played at once after the current step (one say, and a show when a new slide answers it better); the tour then stays on that page until the human says next or continue (his question held it), with then_say as the next step\'s line trimmed of what the answer covered. at "end" (default): slides that finish while it plays (start with the first 3 or 4, add the rest as subagents land them). at "next": after the current step. Your walkthrough already ended: the steps continue it.', who: ['agent'], live: true,
    schema: obj({ steps: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', description: '{ show?: artifact name | { url, tab?, title? }, say?: string (at most 900 characters, about 150 words), drive?: a Marver canvas command, its steps (canvas.drive): the step speaks once it is on screen }' }, description: 'The steps to add, in order' },
      at: oneOf(['now', 'next', 'end'], 'now: play at once (an answer); next: after the current step; end (default): appended'),
      then_say: str('The next step\'s line, rewritten without what this answer covered ("" shows it silently)', { maxLength: 400 }),
      task: str('at "now": the task this answers (t3); your lines for it not heard yet (waiting, or sent and not started) are dropped. Without it, all of yours not heard yet', { maxLength: 60 }) }, ['steps']),
    handler: async (ctx, a, call) => {
      const problems = [];
      const d = validateDirectives({ steps: a.steps }, problems);
      if (!d) throw Object.assign(err(400, `invalid steps: ${problems.join('; ')}`), { body: { problems } });
      // B131 (15 Dec 08:16:37): Planner's two room.say lines for an ask, then its insert answering the same: the summary twice.
      // An answer inside its own running tour replaces its lines for that ask nobody has heard yet, once it is in (a
      // refused insert leaves them as they were; the tour's own floor request is kept)
      const own = (a.at || 'end') === 'now' && ctx.walk.running() && ctx.walk.state()?.by === call.by;
      const s = ctx.walk.insert(call.by, d.plan, { at: a.at || 'end', thenSay: a.then_say });
      // B287: his instruction already said go on: an acknowledgement is dropped, anything else waits for the line playing
      if (s?.dropped === 'ack') { const { dropped: _d, ...st } = s; return { ok: true, dropped: true, walkthrough: st, note: `Not said: ${ctx.names.human} already said to go on and the tour is playing. No acknowledgement aloud; carry on silently.` }; }
      const dropped = own && s && !s.queued ? replaceLines(ctx, call.by, a.task || null) : 0;
      // B338, as walkthrough.start: read once the steps are in (nothing awaits before the insert, B131 review)
      const warnings = s ? await tourFocusWarnings(ctx, d.plan, { pace: s.pace === 'wait' && !s.held && (a.at || 'end') !== 'now' ? 'wait' : 'auto' }).catch(() => []) : []; // (a held tour plays on at auto later; an answer at now plays through)
      const warned = warnings.length ? { warnings } : {};
      if (s?.queued) { const { queued: _q, ...st } = s; return { ok: true, queued: true, walkthrough: st, ...warned, note: `${ctx.names.human} already said to go on: your steps play after the line playing now, never over it.` }; }
      return s ? { ok: true, walkthrough: s, ...(dropped ? { replaced: dropped } : {}), ...warned } : { ok: false, note: 'you have no walkthrough running: walkthrough.start' };
    } },
  // B269 (17 Dec, Test 7): asked to restart from slide 8, Alpha's re-plan queued steps nobody asked for, and nothing could
  // take them back short of stopping the tour
  { name: 'walkthrough.remove', description: 'Take steps out of your running walkthrough: from_step (that step, 1-based, and every one after it), steps (their numbers, 1-based), or inserted: "last" (the steps of your last walkthrough.insert, what walkthrough.undo_insert does) or "all" (every step you inserted). Only steps still ahead go, and an inserted answer on screen (the tour then waits on its page); a step already played stays. Use it the moment the human rejects what you added ("This is not my request"), then say in one line that it is withdrawn. A back or a restart he asks for is walkthrough.control (back, or goto n), never an insert.', who: ['agent'], live: true,
    schema: obj({ from_step: int('Remove this step and every step after it (1-based)', { minimum: 1 }), steps: { type: 'array', minItems: 1, maxItems: 60, items: { type: 'integer', minimum: 1 }, description: 'The steps to remove, 1-based' },
      inserted: oneOf(['last', 'all'], 'last: the steps of your last insert; all: every inserted step') }),
    handler: (ctx, a, call) => {
      const given = ['from_step', 'steps', 'inserted'].filter((k) => a[k] !== undefined);
      if (given.length !== 1) throw err(400, 'give one of from_step, steps or inserted');
      const s = ctx.walk.remove(call.by, { from: a.from_step, steps: a.steps, inserted: a.inserted });
      return s ? { ok: true, walkthrough: s } : { ok: false, note: 'you have no walkthrough running' };
    } },
  { name: 'walkthrough.undo_insert', description: 'Take back your last walkthrough.insert (all its steps still ahead, and its answer if it is on screen). The same as walkthrough.remove {"inserted": "last"}. For what the human rejects; then say in one line that it is withdrawn.', who: ['agent'], live: true,
    schema: obj({}),
    handler: (ctx, a, call) => {
      const s = ctx.walk.undoInsert(call.by);
      return s ? { ok: true, walkthrough: s } : { ok: false, note: 'you have no walkthrough running' };
    } },
  { name: 'walkthrough.control', description: 'Steer the running walkthrough: next, back (the previous screen), repeat, goto (with n: the deck\'s slide number on a deck, else the step, 1-based; -1 the last; or name: a page of the tour in words, "lodge", or its frame, "deck/08-clubs"; an error lists the valid numbers and names), device (Marver\'s Fill Window is "fill", or a device the canvas has: it sticks for the later pages), pause, resume, stop. pace (pace "auto" plays on by itself, "wait" stays after each step; gap_s: seconds after each line at auto, e.g. 3 when the human wants a beat to react). The human\'s spoken "next", "back", "previous", "the slide before", "go back to the slide", "go to slide 3" or "start from slide 8 again" does the same, handled by the room with no model round trip: never repeat it yourself. A back or a restart never inserts steps. A move (next, back, goto, repeat, resume, device) answers once its page is on screen: landed false means the canvas did not move, so never tell the human it is done. After a pause, back, goto or a question the tour stays on that page until the human says next or continue. A back or goto to a page already presented lands in silence (B156: repeat says its line). say: the line of the step it lands on, replaced first (trimmed after you answered a question; given with a back or goto, it is said).', who: ['human', 'agent'], live: true,
    schema: obj({ op: oneOf(['next', 'back', 'repeat', 'goto', 'pause', 'resume', 'stop', 'device', 'pace'], 'What to do'), n: int('The slide (or step) for goto; -1 the last'), name: str('goto: a page of the tour by name ("lodge", "the transfer")', { maxLength: 60 }),
      pace: oneOf(['auto', 'wait'], 'op pace: auto plays through on its own (waiting between steps, it moves on now), wait stays after each step'), gap_s: { type: 'number', minimum: 0, maximum: 30, description: 'op pace: at auto, seconds to wait after each step\'s line ("pause a few seconds after each": 3)' },
      device: str('device: "fill" (Fill Window) or a device of the canvas ("mobile", "laptop")', { maxLength: 40 }), say: str('Replace the line of the step it lands on ("" shows it silently)', { maxLength: 400 }) }, ['op']),
    handler: async (ctx, a, call) => {
      if (a.op === 'pace' && !a.pace) throw err(400, 'op pace needs pace: "auto" or "wait"');
      const s = ctx.walk.control(a.op, { n: a.n, name: a.name, device: a.device, pace: a.pace, gap: a.gap_s, by: call.by, say: a.say });
      if (!s) return { ok: false, note: 'no walkthrough is running' };
      // B127 (15:42:24): Planner's "back" was reported done and the canvas never moved. A move is done once its page is on
      // screen; the human's stage buttons do not wait (the app shows the bar as it changes)
      const moving = ['next', 'back', 'repeat', 'goto', 'resume', 'device'].includes(a.op) && s.status === 'playing';
      if (!moving || call.kind === 'human') return { ok: true, walkthrough: s };
      const m = await ctx.walk.landing();
      if (!m || m.landed) return { ok: true, walkthrough: ctx.walk.state() || s, ...(m ? { landed: true, ms: m.ms } : {}) };
      if (m.pending) return { ok: true, landed: null, pending: true, ms: m.ms, walkthrough: ctx.walk.state() || s, note: `Still on its way (${m.why}): do not say it is done yet. The WALK line "on screen" or "did not land" says how it ended; walkthrough.state shows where the tour is.` };
      return { ok: false, landed: false, ms: m.ms, why: m.why, walkthrough: ctx.walk.state() || s, note: `The canvas did not move (${m.why}). Do not tell ${ctx.names.human} it is done: say it did not move, then try again or show the page another way.` };
    } },
  { name: 'walkthrough.state', description: 'The running walkthrough (who, step, status, pace), or the last one.', who: ALL, readonly: true, schema: obj({}),
    handler: (ctx) => ({ walkthrough: ctx.walk.state(), last: ctx.walk.last() }) },
  // ---------- B107: drive the Marver canvas on the stage (Marver 0.47 agent drive), no reload ----------
  { name: 'canvas.drive', description: 'Move the Marver canvas the human is looking at (the one on the stage or beside it; a tab named must be one of those), with no reload: steps run in order and the answer comes once the result is on screen (ok with visible: true means speak now). Steps: {do:"play", frame} for every slide, {do:"go", label} when the human names a number, {do:"spotlight", on:"<data-part>"} (or off:true), {do:"ui", all:false|true}, {do:"open", board|scene|frame}, {do:"zoom", on|to}, {do:"pan", y}, {do:"prepare", frame}, {do:"next"}, {do:"back"}, {do:"exit"}, {do:"scroll", to, align?:"nearest"} (the smallest move that shows a part whole) or {do:"scroll", by} (screens, -3 to 3), {do:"type", on, text, enter?}, {do:"click", on}, {do:"reset"}; reads alone: {do:"state"} (state.view: what plays, its size and scroll), {do:"elements"} (each part\'s seen: full, part or out, and its box; pictures by alt text or caption, else "figure N"). One command per spoken line (a slide and its spotlight together). On a canvas that settles (Marver 0.48, canvas.state settle), a play, next, back or go answers once the slide is still (settled true; false: still moving when its settle wait ran out, at most 4 s and never past the timeout less 250 ms): speak after that answer, never over a moving slide. Not ok: error.code says why (held: the human is typing, read state about once a second until it clears; interrupted: the human moved, let them look; hand: they moved in the last 20 s; moved: the view changed since your if; missing or several: error.options lists the names; off-stage or no-canvas: only the canvas he sees is moved, show it first; unsupported: this canvas has no such step; refused, no-drive, not-ready, no-answer: show it by its address instead). In a walkthrough, put it in the step as drive and the room does this for you.', who: ['human', 'agent'], live: true,
    schema: obj({ steps: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', description: '{ do: "play" | "go" | "spotlight" | "ui" | ..., and its fields }' }, description: 'The steps, run in order' },
      tab: str('The canvas tab (a .url artifact); default the one on the stage', { maxLength: 200 }), timeout: int('ms, 100 to 12000 (default 12000): the old view stays whole past it', { minimum: 100, maximum: 12000 }),
      motion: oneOf(['none'], 'none: no camera flight, transition or entrance (speak at once)'),
      settle: bool('Default true: on a canvas that settles (Marver 0.48), a move answers once the slide\'s entrance is over (settled). false: answer as soon as it is on screen'),
      if: { type: 'object', description: '{ page, place?, input? } from a state you read: refused as moved if the view changed since' } }, ['steps']),
    handler: async (ctx, a, call) => {
      if (!ctx.canvas) throw err(503, 'the canvas driver is not running');
      const answer = await ctx.canvas.drive(a.steps, { tab: a.tab, timeout: a.timeout, motion: a.motion, unless: a.if, by: call.by, humanWins: call.kind === 'agent', settle: a.settle !== false });
      if (answer.ok) ctx.walk?.noteDevice?.(answer.tab, a.steps, call.by); // B127: a device chosen during its tour sticks
      return { answer, ...(answer.ok ? { note: answer.visible === false ? 'Done, but not in sight (the page is behind another window or covered): do not speak about it yet.' : answer.settled === false ? 'On screen, but the canvas stopped waiting for it to be still (its settle wait: at most 4 s, and never past the timeout less 250 ms): speak now.' : 'On screen: speak now.' } : {}) };
    } },
  { name: 'canvas.state', description: 'The Marver canvases the room can drive: each tab\'s status (ready, connecting, refused, none = an older Marver, gone = off the stage), its version, whether hands (click, type) are allowed, its last state (board, mode, frame, slide n of, ui, held, over, view) and the human\'s last move on it. Marver 0.48: settle (moves answer once the slide is still), sleeps (hidden by the stage it sleeps: asleep true, visible false).', who: ALL, readonly: true, schema: obj({}),
    handler: (ctx) => (ctx.canvas ? ctx.canvas.status() : { canvases: [] }) },
  { name: 'canvas.report', description: 'A canvas tab\'s word, sent by the app that shows it: its status after hello (ready, refused, none, gone), an answer to a drive command, the human\'s own move on it (hand), or what it says by itself (event: reloading, visibility, held, ui; Marver 0.47.1). For the app.', who: ['human'], readonly: true,
    schema: obj({ tab: TEXT('The canvas tab', 200), status: oneOf(['connecting', 'ready', 'refused', 'none', 'gone'], 'What the canvas said to hello'), version: str('Its Marver version', { maxLength: 40 }), hands: bool('Click and type allowed'),
      origin: str('The room page\'s origin, as the canvas saw it', { maxLength: 100 }), client: str('The browser tab that says it', { maxLength: 64 }),
      steps: { type: 'array', maxItems: 60, items: { type: 'string', maxLength: 40 }, description: 'The steps the canvas said it has (ready.steps)' }, state: { type: 'object', description: 'Its state' }, answer: { type: 'object', description: 'The answer to a drive command' }, hand: str('press, key, wheel, go or esc', { maxLength: 20 }),
      events: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 40 }, description: 'What else the canvas sends (ready.events, Marver 0.47.1)' },
      settle: bool('ready.settle: it answers a move once the slide is still (Marver 0.48)'), sleeps: bool('ready.sleeps: hidden by the page, it sleeps and says so (Marver 0.48)'),
      event: oneOf(['reloading', 'visibility', 'held', 'ui'], 'What the canvas said by itself (B136)'), visible: bool('visibility: in sight'), held: oneOf(['words', 'capture', 'none'], 'held: what holds every move, none when free'),
      by: oneOf(['person'], 'ui: who brought the UI back') }, ['tab']),
    handler: (ctx, a, call) => (ctx.canvas ? ctx.canvas.report(a, call.by) : { ok: false }) },
  { name: 'bench.accept', description: 'Accept one idle agent\'s bench proposal (or all proposals on the card) while a presentation runs: starts a quiet background task whose result lands at the next seam, never aloud over the presenter. B278: only on the human\'s yes (his click, or his spoken yes relayed by the host or the director); a named agent cannot start bench work. bench.auto_accept: true makes proposals start on arrival.', who: ['human', 'agent', 'voice'], live: true,
    voice: [{ name: 'accept_bench_work', host: true, description: 'Start an idle agent\'s bench proposal, ONLY when the human just said yes to it ("yes, Neon, go ahead"): the [BENCH] line names its bench and agent. Never on your own, never for an offer he did not answer. Silent: the card shows it started.' }],
    schema: obj({ bench: TEXT('Bench proposal id', 80), agent: str('Specific agent id to accept (omit to accept all)', { maxLength: 40 }), message: str('Chat message id', { maxLength: 80 }), action: str('Button id', { maxLength: 60 }) }, ['bench']),
    handler: (ctx, a, call) => ctx.bench.accept({ bench: a.bench, agent: a.agent }, call.by) },
  { name: 'bench.stop', description: 'Stop one agent\'s background bench work (or all of it on the card): its task is cancelled and its job stopped. The card\'s Stop button. On an offer not started yet (B132) it declines it: the work never starts (the card\'s "Not now").', who: ['human', 'agent'], live: true,
    schema: obj({ bench: TEXT('Bench id', 80), agent: str('Agent id to stop (omit to stop all)', { maxLength: 40 }), message: str('Chat message id', { maxLength: 80 }), action: str('Button id', { maxLength: 60 }) }, ['bench']),
    handler: (ctx, a, call) => ctx.bench.stop({ bench: a.bench, agent: a.agent }, call.by) },

  { name: 'floor.request', description: 'Ask for the floor (the talking stick) before speaking aloud: granted at once if it is free, else queued. The agent the human just named goes first, then the director. Give it back with floor.release.', who: ['agent'], live: true,
    schema: obj({ why: str('What you want to say, in a few words', { maxLength: 200 }) }),
    handler: (ctx, a, call) => {
      const p = member(ctx.config, call.by);
      if (!canHoldFloor(ctx, p)) throw err(400, `${p?.name || call.by} has no voice of its own: post to the chat, or ask the director to speak`);
      const r = requestFloor(ctx, call.by, { why: a.why || null });
      return { ok: true, granted: r.granted, queued: r.queued || 0, note: r.granted ? 'You hold the floor: say your lines with room.say, then floor.release.' : 'Queued: a FLOOR granted event names you when it is yours.' };
    } },
  { name: 'floor.release', description: 'Give the floor (the talking stick) back when you are done speaking, or withdraw your request for it.', who: ['agent'], live: true,
    schema: obj({}),
    handler: (ctx, a, call) => {
      if (ctx.floor?.to === call.by) {
        const r = finishFloor(ctx, 'done');
        return r === 'after_line' ? { ok: true, released: 'after_line', note: 'The floor goes back once your line has played.' } : { ok: true, released: true };
      }
      // B126 (12 Dec 15:50:11): Planner released a floor it did not hold, and its two waiting answers went with the
      // request, unsaid. Lines waiting to be said stay in line; only a bare request is withdrawn
      const lines = (ctx.floorRequests || []).find((x) => x.who === call.by)?.lines.length || 0;
      if (lines) return { ok: true, released: false, withdrawn: false, kept: lines, note: `You did not hold the floor. Your ${lines} waiting line${lines === 1 ? '' : 's'} stay${lines === 1 ? 's' : ''} in line and play${lines === 1 ? 's' : ''} when the floor is free; room.say with replace: true replaces ${lines === 1 ? 'it' : 'them'}.` };
      return { ok: true, released: false, withdrawn: withdrawRequest(ctx, call.by) };
    } },
  // B273 (17 Dec, Test 7, 18:15 to 18:16): the room's mode, switchable at any time (server/room-mode.mjs)
  { name: 'room.mode', description: 'Set the room\'s two dials (B286), either one at any time. floor: "presentation" (the presenter alone; the others speak only when the human asks them, then the presenter goes on; no panel, no votes; rooms where an agent presents start here), "panel" (a presentation with the agent panel: a pre-read before each seam of a walkthrough, a blind vote, the one or two best points said) or "working" (an open session: agents contribute when useful). recording: true and nothing interrupts the presenter (no agents, no host, no room nudges such as "Shall I continue?"; only the human stops or redirects it; agents\' points wait for the end). mode, the old single value, still works: "working" is floor panel with recording off, "recording" is floor presentation with recording on. The clock\'s pop-up shows both (ui.set clock opens it). The human, the director, the host voice or any agent in the room (S23: agents are first-class).', who: ['human', 'voice', 'agent'], live: true,
    schema: obj({ floor: oneOf(['presentation', 'panel', 'working'], 'presentation (the presenter alone), panel (vote-picked points at the seams) or working (open session)'), recording: bool('true: nothing interrupts the presenter; false: off'),
      mode: oneOf(['working', 'recording'], 'The old single value: working (floor panel, recording off) or recording (floor presentation, recording on)'), reason: REASON }),
    voice: [{ name: 'set_room_mode', host: true, description: 'Set the room\'s two dials (B286), silently, then say nothing (at most one short line if asked). recording: true when the human says they are recording ("I\'m recording this", "we\'re recording"); false when they stop. floor: "presentation" when they say it is a presentation or "no panel" ("this is a presentation", "I\'m going to introduce the presentation to my colleagues", "no panel please"): the presenter alone, nobody else cuts in; "panel" when they want the agent panel at the pauses ("let the panel in"); "working" for an open working session ("this is a working session"). Set only the dial they named. The transcript may write panel as "paddle": "now to paddle" is the panel floor.', schema: obj({ floor: oneOf(['presentation', 'panel', 'working'], 'presentation, panel or working'), recording: bool('true: recording on; false: off'), mode: oneOf(['working', 'recording'], 'The old single value: working or recording') }) }],
    handler: (ctx, a, call) => {
      if (!maySetMode(ctx, call.by)) throw err(403, `${ctx.nameOf(call.by)} cannot set the room's mode: the human, the director, ${ctx.names.voice || 'the host'} or an agent in the room sets it`);
      let r;
      try { r = setRoom(ctx, { floor: a.floor ?? null, recording: typeof a.recording === 'boolean' ? a.recording : null, mode: a.mode ?? null }, call.by, { reason: a.reason || null }); }
      catch (e) { throw err(400, e.message); }
      // S24 B318: the host's dial change shows on the clock: that is the answer, and no continuation is asked for (in the
      // S23 room each one's continuation went on to close the clock item while the human was still testing it)
      return call.kind === 'voice' && r?.ok !== false ? { ...r, no_reply: true } : r;
    } },
  { name: 'voice.quiet', description: 'Quiet mode for the voice: it listens, and speaks only when named or to give a result the human asked for. Set by the human or the voice, saying its name or "you can talk again" lifts it. Set by the director or an agent (B63, `conn-live quiet`), it is "silent unless named": naming the voice lets it answer that turn and the quiet holds until "you can talk again" or on: false.', who: ['human', 'voice', 'agent'], live: true,
    schema: obj({ on: bool('Quiet (true) or speaking freely again (false)') }, ['on']),
    voice: [{ name: 'go_quiet', host: true, description: 'Go quiet when the human asks you to (shush, be quiet, just listen, I only want to give you information). Call it and say nothing. They lift it by saying your name or "you can talk again".', schema: obj({}), map: () => ({ on: true }) }],
    handler: (ctx, a, call) => {
      setQuiet(ctx, !!a.on, call.by);
      return { ok: true, quiet: isQuiet(ctx) };
    } },

  // media
  { name: 'image.find', description: 'Find an openly licensed reference image (Openverse), save it with its attribution, and show it.', who: ['human', 'agent'], live: true,
    schema: obj({ query: TEXT('What to show', 200) }, ['query']),
    handler: async (ctx, a, call) => {
      const r = await providers.openverse(a.query);
      const name = await uniqueName(ctx, slugify(a.query), r.ext);
      await ctx.store.write(`artifacts/${name.replace(/\.[^.]+$/, '')}.json`, JSON.stringify({ query: a.query, ...r.meta }, null, 2));
      const art = await ctx.artifacts.write(name, r.bytes, call.by);
      await ctx.view.change({ focus: name }, call.by, { human: call.kind === 'human', reason: a.query }).catch(() => {});
      return { artifact: art, attribution: r.meta.attribution };
    } },
  { name: 'image.generate', description: 'Generate an image in the background (Gemini or OpenAI per config images.provider) and show it when ready.', who: ALL, live: true,
    schema: obj({ prompt: TEXT('What to draw', 2000), aspect: oneOf(['square', 'landscape', 'portrait'], 'Default square'), style: str('e.g. flat illustration, watercolour', { maxLength: 200 }) }, ['prompt']),
    voice: [{ name: 'generate_image', description: 'Make a picture when a visual would land the idea (a scene, a metaphor, a mock-up). Runs in the background; it appears on screen when ready.' }],
    handler: (ctx, a, call) => {
      if (ctx.config.images.enabled === false) throw err(403, 'image generation is off (config images.enabled)');
      return background(ctx, call, `image: ${a.prompt.slice(0, 80)}`, async () => {
        const r = await providers.generateImage({ prompt: a.prompt, aspect: a.aspect, style: a.style, cfg: ctx.config.images });
        const name = await uniqueName(ctx, slugify(a.prompt), r.ext);
        await ctx.store.write(`artifacts/${name.replace(/\.[^.]+$/, '')}.json`, JSON.stringify({ prompt: a.prompt, aspect: a.aspect || 'square', style: a.style || null, provider: r.provider, model: r.model, at: new Date().toISOString() }, null, 2));
        await ctx.artifacts.write(name, r.bytes, call.by);
        return name;
      });
    } },
  { name: 'illustrate', description: 'Draw an SVG illustration in the background with Quiver Arrow (off unless illustrate.enabled; opt out of provider training first).', who: ['human', 'agent'], live: true,
    schema: obj({ prompt: TEXT('What to illustrate', 2000) }, ['prompt']),
    handler: (ctx, a, call) => {
      if (!ctx.config.illustrate.enabled) throw err(403, 'illustrate is off: set illustrate.enabled to true in config.json (turn off "Improve QuiverAI" training in your Quiver account first)');
      return background(ctx, call, `illustration: ${a.prompt.slice(0, 80)}`, async () => {
        const svg = await providers.quiverSvg({ prompt: a.prompt, model: ctx.config.illustrate.model });
        const name = await uniqueName(ctx, slugify(a.prompt), 'svg');
        await ctx.store.write(`artifacts/${name.replace(/\.svg$/, '')}.json`, JSON.stringify({ prompt: a.prompt, provider: 'quiver', model: ctx.config.illustrate.model, at: new Date().toISOString() }, null, 2));
        await ctx.artifacts.write(name, svg, call.by);
        return name;
      });
    } },

  // remote agents (contract v1.3): the human mints, pauses and revokes; nobody else can (no agent creates another)
  { name: 'agents.list', description: 'Remote agents (on other machines) with presence: connected, what each is working on, last seen; where they connect and the room\'s scope. Never their tokens.', who: ALL, readonly: true, schema: obj({}),
    handler: (ctx) => ctx.agents.listing() },
  { name: 'agents.mint', description: 'Add a remote agent: a roster agent on another machine that connects with its own token (returned once, never again). runtime is what it runs (claude-code, codex, hermes, openclaw, delta, grok, ...); a work room refuses Grok and runtimes outside remote.runtimes_allowed. scope grants: context (work carries the room context), docs (it may deliver a doc).', who: ['human'], live: true, redact: true,
    schema: obj({ name: TEXT('Its name in the room', 40), runtime: TEXT('What it runs, e.g. claude-code', 32), color: str('#rrggbb', { maxLength: 7 }), avatar: str('initial, glyph:<one or two letters>, logo:<claude|gemini|hermes|codex|antigravity>, img:<file in the room assets/> or an https image URL (fetched once)', { maxLength: 300 }),
      scope: { type: 'array', items: oneOf(['context', 'docs'], 'A grant'), maxItems: 2, description: 'Grants (default both): context, docs' } }, ['name', 'runtime']),
    handler: (ctx, a, call) => { deviceGuard(call, 'Remote agents (and their tokens) are added'); return ctx.agents.mint(a, call.by); } },
  { name: 'agents.listen', description: 'Open the door for remote agents without restarting the room, or close it (off). where: "tailscale" (default) listens for agents on this machine\'s Tailscale address; "address" on one IP of this machine; "tailnet" serves the whole room to your tailnet over HTTPS (tailscale serve; phones too). Never the public internet.', who: ['human', 'agent'], live: true,
    schema: obj({ where: oneOf(['tailscale', 'address', 'tailnet'], 'Where to open it (default tailscale)'), address: str('An IP address of this machine (where address)', { maxLength: 64 }), off: bool('Close it instead') }),
    handler: async (ctx, a, call) => {
      deviceGuard(call, 'The agent door is opened'); // who can reach the room is the laptop's call
      if (call.kind === 'agent' && call.by !== ctx.directorId) throw err(403, 'only the director or the human opens the agent door');
      const where = a.where || 'tailscale';
      const say = (text, fact) => { ctx.bus.emit(call.by, 'SETTINGS', text, { data: { agents_listen: { where, off: !!a.off }, endpoints: ctx.agents.endpoints() } }); ctx.bus.push('agents', { agents: ctx.agents.listing().agents, endpoints: ctx.agents.endpoints() }); if (fact) capabilityFact(ctx, fact); };
      if (where === 'tailnet') {
        if (a.off) {
          const t = await ctx.tailnetOff();
          if (t) say('the room is off the tailnet', 'The room is no longer on the tailnet: phones and tailnet agents cannot reach it until it is opened again.');
          return { ok: true, closed: !!t, ...(t && !t.clean ? { warning: `tailscale serve status is not what it was before${t.off ? `; remove a leftover mapping with: ${t.off}` : ''}` } : {}), endpoints: ctx.agents.endpoints() };
        }
        let r; try { r = await ctx.tailnetOn({}); } catch (e) { throw err(e.code === 'TAILNET' ? 503 : 500, e.message); }
        say(`the room is on the tailnet at ${r.url}`, `Remote agents (and paired phones) can now reach this room on the tailnet at ${r.url}.`);
        return { ok: true, tailnet: r.url, endpoints: ctx.agents.endpoints() };
      }
      if (a.off) {
        const closed = await ctx.agents.unlisten();
        if (closed) say('the agent door is closed', 'The agent door is closed: remote agents can reach this room only from this machine now.');
        return { ok: true, closed, endpoints: ctx.agents.endpoints() };
      }
      const want = where === 'address' ? a.address : 'tailscale';
      if (!want) throw err(400, 'address: give an IP address of this machine');
      const bad = listenError(want); if (bad) throw err(400, `address: ${bad.replace('remote.listen ', '')}`);
      const l = await ctx.agents.listen({ override: want });
      if (!l) throw err(503, ctx.agents.listenState().error || 'could not open the agent door');
      const url = `http://${l.host.includes(':') ? `[${l.host}]` : l.host}:${l.port}`;
      say(`the agent door is open at ${url}`, `Remote agents can now join this room at ${url} (${l.tailnet ? 'your tailnet' : 'that address'}), without a restart.`);
      return { ok: true, listening: l, url, endpoints: ctx.agents.endpoints() };
    } },
  { name: 'agents.pause', description: 'Pause an agent (no new work, no floor, no bench invites; what it is doing may finish) or resume it. A remote agent or a local one; never the director.', who: ['human'], schema: obj({ id: TEXT('Agent id', 40), paused: bool('true pauses (default), false resumes') }, ['id']),
    handler: async (ctx, a, call) => {
      const p = member(ctx.config, a.id);
      if (p && !p.remote && p.kind === 'agent') {
        if (p.mode === 'director') throw err(400, 'the director cannot be paused');
        await applySettings(ctx, { participants: [{ id: p.id, paused: a.paused !== false }] }, call);
        ctx.bus.emit(call.by, 'AGENT', `${p.name} ${a.paused !== false ? 'paused (no new work)' : 'resumed'} by ${ctx.nameOf(call.by)}`, { data: { agent: p.id, event: a.paused !== false ? 'paused' : 'resumed' } });
        return { ok: true, id: p.id, paused: a.paused !== false };
      }
      return ctx.agents.setPaused(a.id, a.paused !== false, call.by);
    } },
  { name: 'agents.revoke', description: 'Revoke a remote agent: its token stops working at once, its claims end and its open tasks fail.', who: ['human'], schema: obj({ id: TEXT('Agent id', 40) }, ['id']),
    handler: (ctx, a, call) => ctx.agents.revoke(a.id, call.by) },

  // v1.12 the app reports its own errors (uncaught errors, rejected promises, failed renders) so the scorecard can count UI bugs
  { name: 'client.error', description: 'The app reports one of its own errors: logged as a BUG event (at most 30 per room run). No speech, no chat.', who: ['human'],
    schema: obj({ message: str('The error message', { maxLength: 500 }), kind: oneOf(['error', 'rejection', 'render'], 'What failed'), source: str('Where: file:line or component', { maxLength: 200 }) }, ['message']),
    handler: (ctx, a) => {
      ctx.clientErrors = (ctx.clientErrors || 0) + 1;
      if (ctx.clientErrors > 30) return { ok: true, dropped: true };
      ctx.bus.emit('human', 'BUG', `${a.kind || 'error'}: ${a.message}${a.source ? ` (${a.source})` : ''}`, { data: { kind: a.kind || 'error', message: a.message, source: a.source || null } });
      return { ok: true };
    } },
  // v1.10 agent-native parity: the human's own controls (server/ui.mjs)
  { name: 'ui.get', description: 'The human\'s controls now: captions and whose words they show, mic muted, room paused (held), the clock\'s pop-up open, theme, who may unmute; and the archived artifacts.', who: ALL, readonly: true, schema: obj({}),
    handler: (ctx) => ({ ui: uiOf(ctx), archived: archivedOf(ctx) }) },
  { name: 'ui.set', description: 'Change the human\'s controls: captions on or off and whose words they show (both, me = the human only, agents), mute or unmute the human\'s mic, pause (hold) or resume the room, the theme, stop whoever is speaking, archive or bring back an artifact, open or close the clock\'s pop-up (the room\'s status: floor, recording, time budget; the answer says the status). Anyone may mute; unmuting and resuming follow the human\'s room.unmute_by setting (default: the host voice, right after the human asks).', who: ALL,
    schema: obj({ captions: bool('Show captions'), captions_mode: oneOf(CAPTION_MODES, 'Whose words the captions show'), mute: bool('true mutes the human\'s mic, false unmutes it'),
      hold: bool('true pauses the room (nothing speaks, the mic is off), false resumes it'), theme: oneOf(THEMES, 'The app theme'), stop: bool('Cut whoever is speaking now'),
      clock: bool('true opens the clock\'s pop-up on the human\'s screen (the room\'s status: floor, recording, time budget), false closes it'),
      archive: str('An artifact to archive', { maxLength: 200 }), unarchive: str('An archived artifact to bring back', { maxLength: 200 }),
      flag: str('An artifact to flag FYI', { maxLength: 200 }), unflag: str('An artifact to take the FYI flag off', { maxLength: 200 }), reason: REASON }),
    voice: [{ name: 'set_ui', host: true, description: 'The human\'s own controls, when they ask. captions_mode me = only their words (to check the transcription). Unmute only when they ask. clock: the clock pop-up (the timer, top right: the room\'s status), not Settings; asked about the room\'s status or time left, open it and say what the answer says. theme: "dark mode", "night mode", "light mode", "move to dark" are the theme (dark or light), never a set_view preset. Call it first, with no words before it.',
      schema: obj({ captions: bool('On or off'), captions_mode: oneOf(CAPTION_MODES, 'Whose words'), mute: bool('Mute or unmute them'), hold: bool('Pause or resume the room'),
        clock: bool('Open or close the clock pop-up: floor, recording, time budget'), theme: oneOf(THEMES, 'Theme: dark or light ("dark mode", "light mode")'), archive: str('Artifact to take off the tab bar'), unarchive: str('Archived artifact to bring back'), flag: str('Artifact to flag FYI') }) }],
    handler: (ctx, a, call) => setUi(ctx, a, call) },
  { name: 'settings.set', description: 'Change settings: a partial config patch (participants by id). Validated before it is written; says whether it applies now or next session. An agent does this on its own when the room needs it (turn taking, captions, a voice...): the room tells the human itself, in one chat line with an Undo for everything changed together, and a badge on the settings icon. Do not announce it.', who: ['human', 'agent'],
    schema: obj({ patch: { type: 'object', description: 'Partial config.json (e.g. { "brain": { "model": "sonnet" } } or { "participants": [{ "id": "voice", "voice": "marin" }] })' } }, ['patch']),
    handler: (ctx, a, call) => applySettings(ctx, a.patch, call) },
  // B97: what agents changed (server/settings-log.mjs)
  { name: 'settings.undo', description: 'Put back settings an agent changed: a batch (the chat line\'s Undo), one change by its id, or with neither the last batch. A setting changed again since is left alone.', who: ['human', 'agent'],
    schema: obj({ batch: str('The batch id', { maxLength: 40 }), id: int('One change (settings.changes)', { minimum: 1 }), message: str('Chat message id', { maxLength: 80 }), action: str('Button id', { maxLength: 60 }) }),
    handler: (ctx, a, call) => settingsTurn(ctx, () => ctx.settingsLog.undo(a, call, (patch) => applyNow(ctx, patch, call, { undoing: true }))) },
  { name: 'settings.changes', description: 'The settings agents changed lately, newest first: what, from, to, who, when, undone or not.', who: ['human', 'agent'], readonly: true, schema: obj({}),
    handler: (ctx) => ctx.settingsLog.snapshot() },
  { name: 'settings.seen', description: 'The human has seen what agents changed in the settings (the app says so when the settings open): the badge goes.', who: ['human'], schema: obj({}),
    handler: (ctx) => ctx.settingsLog.see() },
];

export const REGISTRY = new Map(ACTIONS.map((a) => [a.name, a]));
const VOICE = new Map(ACTIONS.flatMap((a) => (a.voice || []).map((v) => [v.name, { action: a, spec: v }])));
/** Edit distance with a swap of two neighbours counting one (optimal string alignment) */
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
/** The screen tools whose argument names a voice model may misspell (S16 smoke, 17 Dec: Gemini sent `panic: "chat"`) */
export const REPAIRED_TOOLS = new Set(['set_view', 'set_ui']);
/** S16 review: a misspelled argument of a screen tool, renamed: an unknown key within 2 edits of exactly one known key
 *  the call does not already have (keys of 4 letters or more, so "tab" is never read as "text"). The rest stay as sent,
 *  so a real mistake still fails validation. -> { args, renamed: [[from, to]] } */
export function repairArgs(schema, args) {
  const known = Object.keys(schema?.properties || {});
  if (!isObj(args) || !known.length) return { args, renamed: [] };
  const out = { ...args }; const renamed = [];
  for (const k of Object.keys(args)) {
    if (known.includes(k) || k.length < 4) continue;
    const near = known.filter((x) => !(x in out) && x.length >= 4 && editDistance(k.toLowerCase(), x) <= 2);
    if (near.length !== 1) continue;
    out[near[0]] = out[k]; delete out[k];
    renamed.push([k, near[0]]);
  }
  return { args: out, renamed };
}

// Realtime function tools for one voice participant, generated from the registry
export function voiceTools(ctx, voiceId) {
  const isHost = voiceId === host(ctx.config).id;
  return ACTIONS.flatMap((a) => (a.voice || []).filter((v) => !v.host || isHost).map((v) => ({
    type: 'function', name: v.name, description: v.description || a.description, parameters: v.schema || a.schema })));
}
export const voiceAction = (name) => VOICE.get(name) || null;

// MCP / CLI tool names: dots are not portable in every client
// B100 (11 Dec): hand_off to "Claude" failed, he is "director" here. A name, an alias or an old role name is accepted
// wherever an id is taken: the arguments that name somebody are turned into ids before the action sees them.
const WHO_ARGS = ['to', 'agent', 'participant'];
const WHO_IDS = new Set(['agents.pause', 'agents.revoke', 'agent.remove']); // (agent.add's id is a new one)
export function namesToIds(ctx, name, args) {
  if (!isObj(args)) return args;
  const id = (v) => (typeof v !== 'string' || !v.trim() || member(ctx.config, v) ? v : participantOf(ctx, v.replace(/^@/, ''))?.id || idOf(ctx.config, v) || v);
  const out = { ...args };
  for (const k of WHO_ARGS) if (k in out) out[k] = Array.isArray(out[k]) ? out[k].map(id) : id(out[k]);
  if (WHO_IDS.has(name)) out.id = id(out.id);
  if (name === 'settings.set' && Array.isArray(out.patch?.participants)) out.patch = { ...out.patch, participants: out.patch.participants.map((p) => (isObj(p) ? { ...p, id: id(p.id) } : p)) };
  return out;
}
export const toolName = (name) => name.replace(/\./g, '_');
export const fromToolName = (t) => ACTIONS.find((a) => toolName(a.name) === t)?.name || null;

// The dispatcher: who you are comes from the channel, not from `by` alone.
//   call = { by, reason?, channel: 'app' | 'cli' | 'voice', call_id? }
// CLI/MCP act for agents (the director, else the first roster agent); the voice channel only for voices.
// B133: the director's acts that answer the task it holds: it starts the walkthrough, answers inside it (at "now"),
// posts the artifact, or says the answer. A line that only promises ("On it", "give me a second", "about two minutes")
// answers nothing: every clause of it must be a promise (B132 review: "On item two, the date is Friday." is an answer).
const PROMISE_CLAUSE = new RegExp(`^(?:(?:ok|okay|sure|right|yes|yeah|got it|alright|all right|good|great|so|now)\\s+)*(?:${[
  'on it', "i'?m on it", 'give me (?:a|one|two|a few|just a) (?:sec|second|seconds|moment|moments|minute|minutes)', 'give me a sec', 'one (?:sec|second|moment)(?: please)?',
  'just a (?:sec|second|moment)', 'hang on', 'hold on', 'bear with me', '(?:still )?working on (?:it|that|this)', '(?:still )?looking (?:into|at) (?:it|that|this)',
  "i'?ll (?:take a look|have a look|look(?: into it)?|check(?: it| that)?(?: now)?|get (?:on|to) it|do it|find out|be right back)", "i'?m (?:checking|looking(?: into it)?|working on it)(?: now)?",
  'let me (?:check|look|see|think|find out|have a look|take a look)(?: (?:now|quickly|into it|at it))?', 'checking(?: now)?', 'looking now',
  '(?:about|around|roughly|maybe|in) (?:a|one|two|three|four|five|ten|a few|\\d+) (?:sec|second|seconds|minute|minutes|min|mins)(?: or so)?', '(?:back )?in a (?:sec|second|moment|minute)',
].join('|')})$`, 'i');
// S21 B296 (19 Dec 16:43:59 to 16:44:10): "On it. Drawing how the room works now." closed t1 before the board landed. In a
// short line (SHORT_PROMISE_WORDS or fewer), a clause about what it is doing or about to do is a promise too: "Drawing how
// the room works now", "I'm pulling it up now", "Building the board next", "I'll draw how the room works", "Let me sketch
// it". Never a noun that ends in -ing ("Nothing now", "Everything is ready now" is no -ing clause at all).
const SHORT_PROMISE_WORDS = 12;
const ING = "(?!(?:nothing|something|anything|everything|thing|things|morning|evening|king|ring|spring|string|ceiling|meaning|ending|building is|wedding)\\b)[a-z]+ing";
const DOING_CLAUSE = new RegExp(`^(?:(?:ok|okay|sure|right|yes|yeah|got it|alright|all right|good|great|so|now)\\s+)*(?:${[
  `(?:i'?m |i am |we'?re |we are )?(?:just |still )?${ING}(?: [a-z'-]+){0,8} (?:now|right now|right away|next|shortly|as we speak|in a (?:sec|second|moment|minute))`,
  `(?:i'?ll|i will|let me|i'?m going to|i'?m gonna|we'?ll|let's) (?!(?:be|have|say|need|want)\\b)[a-z'-]+(?: [a-z'-]+){0,8}`, // ("Yes, I'll be there." answers)
].join('|')})$`, 'i');
export function onlyPromises(text) {
  const clauses = stripTags(String(text || '')).replace(/[‘’]/g, "'").toLowerCase().split(/[.,;:!?–-]+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const words = clauses.filter((c) => !/^(?:(?:ok|okay|sure|right|yes|yeah|got it|alright|all right|good|great|so|now)\s*)+$/.test(c)); // "Okay," alone
  const short = clauses.join(' ').split(' ').filter(Boolean).length <= SHORT_PROMISE_WORDS;
  return clauses.length > 0 && words.every((c) => PROMISE_CLAUSE.test(c) || (short && DOING_CLAUSE.test(c) && !factual(c))); // a bare "Okay." answers nothing either
}
// (review P2) an -ing word that is the subject of a finite verb states a fact ("Pricing is final now.", "Training starts
// now."): the clause is about something, not something being done
const FINITE = /^(?:is|are|was|were|isn't|aren't|wasn't|'s|has|have|had|will|would|won't|can|could|should|may|might|must|does|did|do|gets|got|goes|went|starts?|started|ends?|ended|begins?|began|stays?|stayed|looks?|seems?|feels?|costs?|takes?|took|runs?|ran|works?|happens?|happened|means?|needs?|makes?|made|lands?|landed|closes?|closed|opens?|opened|moves?|moved|[a-z]+ed)$/;
function factual(c) {
  const w = c.replace(/^(?:(?:ok|okay|sure|right|yes|yeah|got it|alright|all right|good|great|so|now)\s+)*/, '').split(' ');
  if (/^(?:i'?m|i|we'?re|we|let's|let)$/.test(w[0])) return false; // "I'm drawing ...", "I'll draw ...": said of itself
  return /ing$/.test(w[0]) && FINITE.test(w[1] || '');
}
// B159 (15 Dec 15:08:48-51): "Claude, I have a quick question for you." made t13, and the director's "Go ahead." closed it
// as answered; his real question came next. An ask that is only a preface (it announces a question, checks he is heard)
// is not answered by an invitation to go on: the task stays open for the answer to what he asks next.
const PREFACE = new RegExp(`^(?:(?:hey|hi|hello|so|okay|ok|um|uh|and|also|now|right|alright|all right|listen|actually|sorry)\\s+)*(?:${[
  "(?:i )?(?:have|'ve got|have got|got) (?:a|one|another|two|a couple of|some|just one|just a) (?:(?:quick|small|short|little|brief|last|follow-?up|tiny|simple) )*(?:question|questions|thing|request|ask|favou?r)(?: (?:for|to ask) you)?",
  "(?:i )?(?:want|wanted|need|would like|'d like) to ask (?:you )?(?:something|a (?:quick )?question)", "(?:can|could|may) i ask (?:you )?(?:something|a (?:quick )?question)",
  '(?:(?:quick|one|a) )?question for you', 'quick question', '(?:can|could|do) you hear me(?: out)?(?: for a (?:sec|second|moment|minute))?', '(?:are )?you (?:there|around|listening|with me|free)',
  '(?:do )?you have a (?:sec|second|moment|minute)', '(?:got )?a (?:sec|second|moment|minute)',
].join('|')})$`, 'i');
const PREFACE_FILL = /^(?:(?:hey|hi|hello|so|okay|ok|um|uh|and|also|now|right|alright|all right|listen|actually|sorry)\s*)+$/i;
const INVITE_WORDS = new Set("yes yeah yep yup sure of course absolutely ok okay go ahead on right please do i i'm im am listening shoot fire away ask tell me what is it what's up all ears here sure thing the question hear you can".split(' '));
// a name is stripped only as a vocative (a clause of its own, or the clause's first or last words: "Claude, ...",
// "Go ahead, Sam"), never a pronoun inside one: the default human is named "You" (B159 review)
const PRONOUNS = new Set(['you', 'me', 'i', 'we', 'us', 'it']);
const clausesOf = (text, names = []) => {
  const s = stripTags(String(text || '')).replace(/[‘’]/g, "'").toLowerCase()
    .replace(/\bi've\b/g, 'i have').replace(/\bi'd\b/g, 'i would').replace(/\bwe've\b/g, 'we have'); // (B159 review P3)
  const ns = names.map((n) => String(n).toLowerCase().trim()).filter((n) => n && !PRONOUNS.has(n)).map(esc);
  const voc = ns.length ? new RegExp(`^(?:(?:hey|hi|hello|ok|okay|so)\\s+)?@?(?:${ns.join('|')})\\b\\s*|\\s*\\b(?:${ns.join('|')})$`, 'g') : null;
  // a hyphen between letters is one word ("follow-up"); a dash between words splits
  return s.split(/[.,;:!?–]+|\s-+\s/).map((x) => (voc ? x.trim().replace(voc, '') : x).replace(/\s+/g, ' ').trim()).filter((x) => /\p{L}/u.test(x));
};
const namesIn = (ctx) => (ctx?.config?.participants || []).flatMap((p) => [p.name, ...(p.aliases || [])]).filter(Boolean);
/** his ask only announces a question or checks he is heard ("I have a quick question for you.", "Can you hear me out?") */
export function prefaceOnly(text, names = []) {
  const c = clausesOf(text, names);
  return c.some((x) => PREFACE.test(x)) && c.every((x) => PREFACE.test(x) || PREFACE_FILL.test(x));
}
/** the line only invites him to go on ("Go ahead.", "Yes?", "Sure, go on.", "I'm listening.") */
export function invitationOnly(text, names = []) {
  const c = clausesOf(text, names);
  return c.length > 0 && c.every((x) => x.split(' ').every((w) => INVITE_WORDS.has(w)));
}
const preface = (ctx, t) => !!t && prefaceOnly(t.said?.length ? t.said.join(' ') : t.words || t.heard || t.ask, namesIn(ctx));
export function answerAct(name, args = {}) {
  if (name === 'walkthrough.start') return 'started the walkthrough';
  if (name === 'walkthrough.insert') return args.at === 'now' ? 'answered in its walkthrough' : null; // "next" and "end" add material, they answer nothing
  if (name === 'artifact.write' || (name === 'artifact.append' && args.done === true)) return `posted ${args.name || 'the artifact'}`;
  if (name === 'room.say') return stripTags(String(args.text || '')).trim() && !onlyPromises(args.text) ? 'said its answer' : null; // B226: judged on its words, never its tags
  return null;
}
/** The act did what it says (a refusal that does not throw, like walkthrough.insert with no tour, answered nothing). */
// (B243 review) a line dropped as stale after its hold, or one for a cancelled task, delivered nothing: no task closes on it
const actDone = (out) => !(out && typeof out === 'object' && (out.ok === false || out.dropped === true || out.cancelled === true));

/** B245: cancel a task with everything that goes with it: its job silenced and killed, its card withdrawn (and gone on a
 *  reload), its unsaid lines dropped, the stick handed for it given back. Also a vote round closing on an unanswered
 *  ballot (S18 review P2). */
export async function cancelTask(ctx, id, reason, by) {
  const before = ctx.tasks.get(id);
  if (!before) throw err(404, `no task "${id}"`);
  if (!['queued', 'accepted', 'working'].includes(before.status)) return { ok: true, task: before, note: `${id} is already ${before.status}: nothing to cancel` };
  const job = String(before.owner || '').startsWith('job:') ? before.owner.slice(4) : null;
  // (review P1) silent: its waiting lines are discarded, never posted; its job is silenced before it is killed
  const t = await ctx.tasks.stop(id, { note: reason ? `cancelled by ${ctx.nameOf(by)}: ${reason}` : `cancelled by ${ctx.nameOf(by)}`, silent: true }, by);
  if (job) { // its card goes, and stays gone on a reload (the replay reads data.msg)
    const msg = ctx.chatPost({ id: `job-${job}`, who: t.to, via: 'chat', task: t.id, text: '', status: 'cancelled', gone: true }, { persist: false });
    ctx.bus.emit('system', 'CHAT', `${ctx.nameOf(t.to)}'s card for ${t.id} withdrawn (cancelled)`, { data: { msg } });
  }
  replaceLines(ctx, t.to, t.id, `${t.id} was cancelled`);
  // (review P2) only the stick handed for this task's answer goes back
  if (ctx.floor?.to === t.to && ctx.floor.task === t.id && !ctx.floor.clips?.size) releaseFloor(ctx, `${t.id} was cancelled`);
  return { ok: true, task: t, note: `${t.id} cancelled: nothing more is posted or said for it` };
}

export async function doAction(ctx, name, args = {}, call = {}) {
  const a = REGISTRY.get(name);
  if (!a) throw err(404, `no action "${name}"`);
  const fallback = call.channel === 'cli' ? ctx.directorId : call.channel === 'voice' ? host(ctx.config).id : ctx.humanId;
  if (!call.by && !fallback) throw err(403, 'this roster has no agent, so the CLI/MCP channel has no one to act for; add an agent participant');
  const by = call.by ? idOf(ctx.config, call.by) || participantOf(ctx, call.by)?.id || null : fallback;
  const p = by && member(ctx.config, by);
  if (!p) throw err(400, `unknown participant "${call.by}"`);
  if (call.channel === 'cli' && p.kind !== 'agent') throw err(403, `the CLI/MCP channel acts for agents, not the ${p.kind} "${by}"`);
  if (call.channel === 'voice' && p.kind !== 'voice') throw err(403, `the voice channel acts for voices, not the ${p.kind} "${by}"`);
  if (call.channel === 'app' && p.kind === 'agent') throw err(403, `the app channel acts for the human or a voice, not the agent "${by}"`);
  if (p.remote) throw err(403, `"${by}" is a remote agent: it acts only through its own token (/api/agents/*), never through the CLI, MCP or the app`);
  if (!a.who.includes(p.kind)) throw err(403, `${name} is not available to a ${p.kind} (allowed: ${a.who.join(', ')})`);
  // S25 review P2: a voice tool marked host is the host's at execution too, not only in the tool list voiceTools offers
  const vt = call.channel === 'voice' && call.tool ? VOICE.get(call.tool) : null;
  if (vt?.spec.host && vt.action === a && by !== host(ctx.config).id) throw err(403, `${call.tool} is the host's tool (${ctx.nameOf?.(host(ctx.config).id) || host(ctx.config).id}), not ${p.name || by}'s`);
  const problems = check(a.schema, args ?? {});
  if (problems.length) throw Object.assign(err(400, `invalid arguments for ${name}: ${problems.join('; ')}`), { body: { problems } });
  // B292 (Test 9, 20:20:39): a call stamped for another session (a room that ended, whose port this one took) never
  // acts here; a read is harmless and goes through. Review: refused before anything counts it (the director's presence),
  // and the feed keeps only that it was refused: never the other room's arguments or reason
  if (call.session && ctx.session && call.session !== ctx.session && !a.readonly) {
    const was = call.session_dir ? `the room in ${call.session_dir}` : `session ${call.session}`;
    ctx.bus.emit(by, 'ACTION', `${name} refused: sent for another session (${call.session}), not this room's (${ctx.session}) (B292)`, { data: { action: name, by, channel: call.channel, ok: false, refused: 'session', session: call.session, room_session: ctx.session } });
    throw err(409, `${name} was sent for ${was}, not for this room (${ctx.dir}, session ${ctx.session}): it was not applied. A call left over from a room that ended never acts in a new one. If you are in this room now, attach to it first (conn-live watch --as ${by}, or pass --dir ${ctx.dir}), then act again.`);
  }
  args = namesToIds(ctx, name, args); // B100
  if (a.live) ctx.requireLive();
  if (call.channel === 'cli' && by === ctx.directorId) ctx.directorSeen = Date.now(); // any director action means it is attached
  // B133: the task this act would answer, fixed before it runs (one taken while it renders is never closed by it)
  const closing = by === ctx.directorId && ctx.tasks?.answering ? answerAct(name, args) : null;
  // B204 (review): the task a line is said for, fixed before it waits or renders (one accepted meanwhile is not it)
  const voicedFor = name === 'room.say' && p.kind === 'agent' ? ctx.tasks?.voicedTarget?.(by, args.task || null) || null : null;
  // (B159 review: an insert at "now" names the question it answers, as a line does)
  const named = name === 'room.say' || name === 'walkthrough.insert' ? args.task || null : null;
  let answers = closing ? [ctx.tasks.answering(by, named)].filter(Boolean) : [];
  // B159 (16:05-16:24, four director tasks accepted 10-19 min): a line that names no task closes one only when it is the
  // director's one open task and it came from his turns; with any other open, nothing closes (never a guess)
  if (answers.length && name === 'room.say' && !named) {
    const open = (ctx.tasks.list({ open: true }) || []).filter((x) => x.to === by && !x.bench && !x.context?.bench);
    const t = ctx.tasks.get(answers[0]);
    if (open.length !== 1 || !(t.from === ctx.humanId || member(ctx.config, t.from)?.kind === 'voice')) answers = [];
  }
  // B159: an invitation to go on ("Go ahead.") answers no ask that was only a preface ("I have a quick question for you.")
  if (name === 'room.say' && invitationOnly(args.text, namesIn(ctx))) answers = answers.filter((id) => !preface(ctx, ctx.tasks.get(id)));
  const t0 = Date.now(); const parent = ctx.bus.turn.id; const pt0 = ctx.bus.turn.t0;
  const log = call.channel === 'voice' || !a.readonly;
  const hide = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === 'question' || k === 'text' ? '(private)' : v]));
  const shown = a.redactArgs ? a.redactArgs(args || {}, ctx) : a.secret?.(args || {}, p.kind) ? hide(args || {}) : args;
  const brief = () => Object.entries(shown || {}).map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v.slice(0, 100)) : JSON.stringify(v)?.slice(0, 100)}`).join(' ');
  const emit = (ok, out) => {
    if (!log) return;
    ctx.bus.emit(by, call.channel === 'voice' ? 'TOOL' : 'ACTION', `${call.tool || name} ${brief()}${ok ? '' : ` -> error: ${out}`}`.trim(),
      { dur: `${Date.now() - t0}ms`, span: { id: `act-${call.call_id || t0}`, parent, start: t0 - pt0, end: Date.now() - pt0 },
        data: { action: name, tool: call.tool, args: shown, by, reason: call.reason || args?.reason || null, channel: call.channel, call_id: call.call_id, ...(call.device ? { device: call.device } : {}), ok,
          ...(ok ? { result: typeof a.redact === 'function' ? a.redact(out) : a.redact ? '(not logged)' : out, rev: out?.rev ?? out?.view?.rev } : { error: out }) } });
  };
  try {
    const out = await a.handler(ctx, args ?? {}, { ...call, by, kind: p.kind, member: p });
    // a named agent that acts through the CLI (--as <id>) is a live session attached to the room: its tasks wait for it
    // first (9 Dec: a stand-in job answered as Alpha). Only an action that worked counts: a refused one proves nothing.
    // B40: an agent that puts real output in the room is past its limit (a release or a decline is it bowing out)
    if (call.channel === 'cli' && (name === 'task.deliver' || name === 'room.say') && limitedNow(ctx, by)) clearLimit(ctx, by, `acted: ${name}`);
    if (call.channel === 'cli' && by !== ctx.directorId) markAgentSeen(ctx, by, name === 'director.ping' ? 'heartbeat' : 'action'); // B8: its waiting tasks hear it is back; B38: kept for a restart, and a floor waiting for it gets it
    emit(true, out);
    // B204: a line an agent said (or queued to say) for the task it holds: its delivery then posts nothing to the chat
    if (voicedFor && out && (out.spoken || out.queued || out.granted)) ctx.tasks?.noteVoiced?.(by, voicedFor, stripTags(args.text));
    // B159: an agent's last real act (never a heartbeat, a read or its own status): a busy status it set lapses without one
    if (p.kind === 'agent' && !a.readonly && name !== 'director.status') (ctx.actedAt ??= new Map()).set(by, Date.now());
    // B133: the director acted on the task it holds: that task closes itself, and its status goes back to idle
    if (answers.length && actDone(out)) for (const id of answers) await ctx.tasks.closeHeld(by, closing, id).catch((e) => ctx.bus.emit('system', 'ERROR', `closing the director's task: ${e.message}`));
    return out;
  } catch (e) { emit(false, a.redactArgs && shown !== args ? `refused (${e.status || 500}); its details are sealed` : e.message); throw e; } // (S18 review P1: a refused ballot's reasons name its items)
}
