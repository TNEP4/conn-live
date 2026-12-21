// The room block (skill/agent/SKILL.md, section 6): how a read-only job acts in the room without write access.
//
// A named agent's job runs read-only (runtimes.mjs), so it cannot call room.say, artifact.set_url or floor.release.
// On 9 Dec Alpha was handed the floor and could do none of them: its spoken answer became a doc, and its tour
// script came back as raw JSON. Instead its final answer may end with ONE fenced block, info string `room`, body ONE
// JSON object. The server strips it from what anyone sees, validates it strictly (closed shape, caps; any problem
// drops the whole block and is logged) and runs it AS the agent, through the same paths and rules as everyone
// else: room.say (the floor, addressed-or-holding, the agent's own voice), the view's human-wins rule, URL tabs.
//
//   { "say": "...", "show": "<artifact>" | { "url", "tab"?, "title"? }, "steps": [{ "show"?, "say"?, "drive"? }], "release": true,
//     "highlight": [{ "quote", "note"?, "doc"? }], "chat": "..." | ["...", "..."] }
//
// B205 (17 Dec, Test 3, 08:57:30): asked for three separate chat lines, a Codex job could only answer with one (its
// answer text is one message). "chat" takes one line or a list: each posts as its own chat message, as the agent, in
// order (room.chat). Answer text that only repeats those lines is not posted again (named-agents.mjs, landResult).
//
// B107: "drive" is a Marver canvas command (its steps: {"do": "play", "frame": "deck/06-price"}, {"do": "spotlight", "on":
// "price"} ...) for the canvas tab on stage (or the one `show` names); the step speaks once it is on screen, and falls
// back to the address when the canvas cannot be driven (server/canvas.mjs).
//
// B5 (10 Dec): Neon was asked to highlight on a doc and could not; a job has no room tools. "highlight" pins passages
// as the agent through comment.add (a highlight, or a comment when it has a note), on the doc it shows or the stage's.
//
// Nothing here writes outside the room: a show names an artifact that exists, or points an open URL tab at an
// address on a site already open in the room. Anything else becomes a link in the chat for the human to click.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { member } from './config.mjs';
import { oneLine } from './bus.mjs';
import { stripTags } from './speech.mjs';
import { brokenClip } from './clips.mjs';
import { slideRef } from './deck.mjs';
import { whiteboardFor, makeBlankBoard } from './artifacts.mjs';
import { check } from './schema.mjs';
import { SECTION_SCHEMA } from './board-actions.mjs';
import { unarchiveShown } from './archive.mjs';
import { holdFloor, waitClip, finishFloor, markAddressed, owes, owed, nextAnswer, replaceLines, waitHumanTurn } from './floor.mjs';
import { recheckHeld, HELD_RECHECK_MS } from './held-lines.mjs';
import { checkSteps, fallbackUrl } from './canvas.mjs';
import { pageAddress, asksToOpen } from './page-open.mjs';

export const DIRECTIVE_LIMITS = Object.freeze({ say: 900, steps: 12, spoken: 2400, url: 2000, title: 120, name: 200, highlights: 6, quote: 300, note: 300, chat: 2000, chats: 10, content: 500_000 });

// ---------- the guide every named agent's prompt carries (the full one is skill/agent/SKILL.md) ----------
const GUIDE_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skill', 'agent', 'prompt.md');
const BLOCK_RULE = '\n- The room block';
let guideText = null;
/** The condensed room guide for a job prompt. block: false leaves out the room block (remote agents cannot use it). */
export function agentGuide({ block = true } = {}) {
  if (guideText === null) {
    try { guideText = fs.readFileSync(GUIDE_FILE, 'utf8').trim(); } catch { guideText = 'How to behave in this room: you are a voice in a live call. Answer spoken-first (the first sentence makes sense alone), short, no markdown in anything heard; never return raw JSON or code unless a file was asked for; speak only when addressed or handed the floor.'; }
  }
  if (block) return guideText;
  const i = guideText.indexOf(BLOCK_RULE);
  return (i >= 0 ? guideText.slice(0, i) : guideText).trim();
}

// ---------- parsing: strip, then validate strictly ----------
const FENCE = /(^|\n)[ \t]*(`{3,}|~{3,})[ \t]*room[ \t]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|$)/g;
const OPEN_FENCE = /(^|\n)[ \t]*(?:`{3,}|~{3,})[ \t]*room[ \t]*\n([\s\S]*)$/; // the closing fence forgotten at the very end
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// what is heard: one line, no markdown
const spoken = (s) => oneLine(String(s).replace(/`+/g, '').replace(/\*\*?|__|^#+\s*/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'), DIRECTIVE_LIMITS.say + 50).trim();

const PAGE_PART = /^([^\\/\0-\x1f#.][^\\/\0-\x1f#]*\.html?)#([\w/-]{1,120})(\s+zoom)?$/i;
function checkShow(v, at, problems) {
  if (typeof v === 'string') {
    const n = v.trim();
    if (PAGE_PART.test(n) && n.length <= DIRECTIVE_LIMITS.name) return n; // B99: "plan.html#costs", "plan.html#prices/pro", "plan.html#prices zoom"
    if (!n || n.length > DIRECTIVE_LIMITS.name || /[\\/\0-\x1f]/.test(n) || n.startsWith('.')) { problems.push(`${at} must be an artifact name`); return null; }
    return n;
  }
  if (!isObj(v)) { problems.push(`${at} must be an artifact name or { url, tab?, title? }`); return null; }
  for (const k of Object.keys(v)) if (!['url', 'tab', 'title'].includes(k)) problems.push(`${at}.${k} is not a known field (url, tab, title)`);
  if (typeof v.url !== 'string' || v.url.length > DIRECTIVE_LIMITS.url) { problems.push(`${at}.url must be a URL of at most ${DIRECTIVE_LIMITS.url} characters`); return null; }
  let u; try { u = new URL(v.url); } catch { problems.push(`${at}.url is not a URL`); return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) { problems.push(`${at}.url must be http or https, with no credentials`); return null; }
  if (v.tab !== undefined && (typeof v.tab !== 'string' || !/\.url$/i.test(v.tab) || v.tab.length > DIRECTIVE_LIMITS.name || /[\\/]/.test(v.tab))) problems.push(`${at}.tab must be the name of an open .url tab`);
  if (v.title !== undefined && (typeof v.title !== 'string' || v.title.length > DIRECTIVE_LIMITS.title)) problems.push(`${at}.title must be a string of at most ${DIRECTIVE_LIMITS.title} characters`);
  return { url: u.href, ...(v.tab ? { tab: v.tab } : {}), ...(v.title ? { title: oneLine(v.title, DIRECTIVE_LIMITS.title) } : {}) };
}
/** B107: a Marver drive command's steps, checked whole (server/canvas.mjs) */
function checkDrive(v, at, problems) {
  const p = checkSteps(v, at);
  if (p.length) { problems.push(...p); return null; }
  return JSON.parse(JSON.stringify(v));
}
function checkSay(v, at, problems) {
  if (typeof v !== 'string' || !v.trim()) { problems.push(`${at} must be a non-empty string`); return null; }
  if (v.length > DIRECTIVE_LIMITS.say) { problems.push(`${at} is too long (max ${DIRECTIVE_LIMITS.say} characters)`); return null; }
  return spoken(v) || null;
}
function checkHighlights(v, problems) {
  const L = DIRECTIVE_LIMITS;
  if (!Array.isArray(v) || !v.length || v.length > L.highlights) { problems.push(`highlight must be an array of 1 to ${L.highlights} { quote, note?, doc? }`); return null; }
  return v.map((h, i) => {
    const at = `highlight[${i}]`;
    if (!isObj(h)) { problems.push(`${at} must be an object`); return null; }
    for (const k of Object.keys(h)) if (!['quote', 'note', 'doc'].includes(k)) problems.push(`${at}.${k} is not a known field (quote, note, doc)`);
    if (typeof h.quote !== 'string' || !h.quote.trim() || h.quote.length > L.quote) { problems.push(`${at}.quote must be the passage, at most ${L.quote} characters`); return null; }
    if (h.note !== undefined && (typeof h.note !== 'string' || h.note.length > L.note)) { problems.push(`${at}.note must be a string of at most ${L.note} characters`); return null; }
    const doc = h.doc !== undefined ? checkShow(h.doc, `${at}.doc`, problems) : null;
    if (h.doc !== undefined && typeof doc !== 'string') { problems.push(`${at}.doc must be an artifact name`); return null; }
    return { quote: h.quote.trim(), ...(h.note?.trim() ? { note: h.note.trim() } : {}), ...(doc ? { doc } : {}) };
  });
}
/** B205: one chat line or a list of them -> the lines, trimmed */
function checkChat(v, problems) {
  const L = DIRECTIVE_LIMITS;
  const list = typeof v === 'string' ? [v] : v;
  if (!Array.isArray(list) || !list.length || list.length > L.chats) { problems.push(`chat must be a string or a list of 1 to ${L.chats} strings`); return null; }
  const out = [];
  list.forEach((x, i) => {
    if (typeof x !== 'string' || !x.trim()) problems.push(`chat[${i}] must be a non-empty string`);
    else if (x.length > L.chat) problems.push(`chat[${i}] is too long (max ${L.chat} characters)`);
    else out.push(x.trim());
  });
  return out.length === list.length ? out : null;
}
// B237 (17 Dec, Test 5): a Codex job said "I can't edit the whiteboard directly from this session" and another wrote an
// HTML page instead. A job writes an artifact, the whiteboard included, through its room block, exactly as artifact.write
// takes it: { "artifact": { "name": "board.excalidraw", "content": "...", "base_version": N, "open": true } } (title and
// reason too). Written as the agent, conflict-safe on base_version (409 when stale: logged, nothing overwritten), and
// shown (open) under the same human-wins rule as any show. skill/agent/whiteboard.md documents the board's shape.
const ARTIFACT_KEYS = ['name', 'content', 'base_version', 'open', 'title', 'reason'];
function checkArtifact(v, problems) {
  const L = DIRECTIVE_LIMITS;
  if (!isObj(v)) { problems.push('artifact must be an object: { name, content, base_version?, open? }'); return null; }
  for (const k of Object.keys(v)) if (!ARTIFACT_KEYS.includes(k)) problems.push(`artifact.${k} is not a known field (${ARTIFACT_KEYS.join(', ')})`);
  if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > L.name || /[\\/]|^\./.test(v.name.trim())) problems.push('artifact.name must be a file name (no folders), e.g. board.excalidraw');
  // (review P1) a .url file is a tab: its first line is an address, so writing one would open or move a tab past the
  // room's same-site rule (show, urlTarget). Never through this field
  else if (/\.url$/i.test(v.name.trim())) problems.push('artifact.name cannot be a .url tab: use show with {"url"} (sites already open in the room only)');
  if (typeof v.content !== 'string') problems.push('artifact.content must be a string');
  else if (v.content.length > L.content) problems.push(`artifact.content is too long (max ${L.content} characters)`);
  if (v.base_version !== undefined && !(Number.isInteger(v.base_version) && v.base_version >= 0)) problems.push('artifact.base_version must be a whole number (0 for a new file)');
  if (v.open !== undefined && typeof v.open !== 'boolean') problems.push('artifact.open must be true or false');
  if (v.title !== undefined && (typeof v.title !== 'string' || v.title.length > L.title)) problems.push(`artifact.title must be a string of at most ${L.title} characters`);
  if (v.reason !== undefined && (typeof v.reason !== 'string' || v.reason.length > 200)) problems.push('artifact.reason must be a string of at most 200 characters');
  if (/\.excalidraw$/i.test(String(v.name || '')) && typeof v.content === 'string') { try { const j = JSON.parse(v.content); if (!isObj(j) || !Array.isArray(j.elements)) problems.push('artifact.content of a .excalidraw board must be Excalidraw JSON with an elements list'); } catch { problems.push('artifact.content of a .excalidraw board is not valid JSON'); } }
  return problems.length ? null : { name: v.name.trim(), content: v.content, ...(v.base_version !== undefined ? { base_version: v.base_version } : {}), ...(v.open !== undefined ? { open: v.open } : {}), ...(v.title ? { title: v.title } : {}), ...(v.reason ? { reason: v.reason } : {}) };
}
// B254 (17 Dec, Test 6): the swarm's two fields. "ledger" appends rows to a shared ledger artifact as the agent (rows
// merge on the key column, each keeps who proposed it; server/swarm.mjs): { "ledger": { "name", "rows", "columns"?,
// "key"? } }. "vote" casts the agent's ballot in an open vote round: { "vote": { "id"?, "scores": { "<item>": n } } }.
const LEDGER_KEYS = ['name', 'rows', 'columns', 'key', 'title'];
function checkLedger(v, problems) {
  if (!isObj(v)) { problems.push('ledger must be an object: { name, rows, columns?, key? }'); return null; }
  for (const k of Object.keys(v)) if (!LEDGER_KEYS.includes(k)) problems.push(`ledger.${k} is not a known field (${LEDGER_KEYS.join(', ')})`);
  if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > 120 || /[\\/]|^\./.test(v.name.trim())) problems.push('ledger.name must be a file name, e.g. naming-ledger.md');
  if (!Array.isArray(v.rows) || !v.rows.length || v.rows.length > 100) problems.push('ledger.rows must be a list of 1 to 100 rows (objects of column: value)');
  if (v.columns !== undefined && (!Array.isArray(v.columns) || v.columns.length > 12 || v.columns.some((c) => typeof c !== 'string' || !c.trim() || c.length > 60))) problems.push('ledger.columns must be a list of at most 12 column names');
  if (v.key !== undefined && (typeof v.key !== 'string' || !v.key.trim())) problems.push('ledger.key must be a column name');
  if (v.title !== undefined && (typeof v.title !== 'string' || v.title.length > 120)) problems.push('ledger.title must be a string of at most 120 characters');
  return problems.length ? null : { name: v.name.trim(), rows: v.rows, ...(v.columns ? { columns: v.columns } : {}), ...(v.key ? { key: v.key } : {}), ...(v.title ? { title: v.title } : {}) };
}
function checkVote(v, problems) {
  if (!isObj(v)) { problems.push('vote must be an object: { id?, scores: { "<item>": <score> } }'); return null; }
  for (const k of Object.keys(v)) if (!['id', 'scores'].includes(k)) problems.push(`vote.${k} is not a known field (id, scores)`);
  if (v.id !== undefined && (typeof v.id !== 'string' || !/^v\d{1,6}$/.test(v.id))) problems.push('vote.id must be the vote\'s id, e.g. v1');
  if (!isObj(v.scores) || !Object.keys(v.scores).length || Object.keys(v.scores).length > 40 || Object.values(v.scores).some((x) => typeof x !== 'number' || !Number.isFinite(x))) problems.push('vote.scores must be an object of 1 to 40 "<item>": <number>');
  return problems.length ? null : { ...(v.id ? { id: v.id } : {}), scores: { ...v.scores } };
}
// B273 (17 Dec, Test 7): a panel agent's prepared point, the answer to its pre-read: { "panel": { "point": "<a few words>",
// "say": "<what it says at the seam>", "show"?: <artifact name | { url, tab?, title? }> } }. Nothing of it is said or shown
// now; the room keeps it for the seam's blind vote (server/panel.mjs). A "section" or an "artifact" in the same block is
// what it shows if it wins. "point": "none" says it has nothing worth the floor.
function checkPanel(v, problems) {
  if (!isObj(v)) { problems.push('panel must be an object: { point, say?, show? }'); return null; }
  for (const k of Object.keys(v)) if (!['point', 'say', 'show'].includes(k)) problems.push(`panel.${k} is not a known field (point, say, show)`);
  if (typeof v.point !== 'string' || !v.point.trim() || v.point.length > 160) { problems.push('panel.point must be the point in a few words (at most 160 characters), or "none"'); return null; }
  const none = /^\W*none\W*$/i.test(v.point);
  const say = v.say !== undefined ? checkSay(v.say, 'panel.say', problems) : null;
  if (!none && !say) problems.push('panel.say must be what you will say at the pause (two sentences)');
  const show = v.show !== undefined ? checkShow(v.show, 'panel.show', problems) : null;
  return problems.length ? null : { point: oneLine(v.point, 160), ...(none ? { none: true } : {}), ...(say ? { say } : {}), ...(show ? { show } : {}) };
}
// S18 (B256): a job adds a section to the whiteboard the way board.section takes it: { "section": { "title": "Blind vote",
// "items": [{ "title": "Bandstand", "votes": ["codex", "neon"] }] } }. Laid out and coloured by the room, as the agent.
function checkSection(v, problems) {
  // (S18 review P2) the whole board.section schema, so a malformed section stops the block before anything is played
  const found = check(SECTION_SCHEMA, v, 'section');
  if (isObj(v) && !v.body && !(Array.isArray(v.items) && v.items.length)) found.push('section needs a body or items');
  problems.push(...found);
  return found.length ? null : v;
}
// B260 (17 Dec, Test 6, 16:12): a job could not open a website: its show {url} is for sites already open in the room. The
// "page" field opens one as a new tab, through page.open and its rules (no private, local or tailnet address the room
// does not already show), only when the human asked to see something (or handed it the floor), as an artifact's open
// is; otherwise it is posted as a link he can click.
function checkPage(v, problems) {
  if (typeof v === 'string') v = { url: v };
  if (!isObj(v)) { problems.push('page must be an address or an object: { url, title? }'); return null; }
  for (const k of Object.keys(v)) if (!['url', 'title'].includes(k)) problems.push(`page.${k} is not a known field (url, title)`);
  // (review P2) a string, and short enough for page.open once normalized: a bad page drops the whole block, before anything plays
  const url = typeof v.url === 'string' ? pageAddress(v.url) : null;
  if (!url) problems.push('page.url must be a web address, e.g. https://band.ai');
  else if (url.length > DIRECTIVE_LIMITS.url) problems.push(`page.url is too long (max ${DIRECTIVE_LIMITS.url} characters)`);
  if (v.title !== undefined && (typeof v.title !== 'string' || v.title.length > DIRECTIVE_LIMITS.title)) problems.push(`page.title must be a string of at most ${DIRECTIVE_LIMITS.title} characters`);
  return url && !problems.length ? { url, ...(v.title ? { title: v.title } : {}) } : null;
}
/** A parsed block -> { plan: [{ show?, say? }], release, highlight?, chat?, artifact?, page?, section?, ledger?, vote? }, problems collected in `problems` */
export function validateDirectives(obj, problems = []) {
  if (!isObj(obj)) { problems.push('the room block must be one JSON object'); return null; }
  for (const k of Object.keys(obj)) if (!['say', 'show', 'drive', 'steps', 'release', 'pace', 'stage', 'highlight', 'then_say', 'chat', 'artifact', 'page', 'section', 'ledger', 'vote', 'panel'].includes(k)) problems.push(`"${k}" is not a known field (say, show, drive, steps, pace, stage, release, highlight, then_say, chat, artifact, page, section, ledger, vote, panel)`);
  if (obj.stage !== undefined && typeof obj.stage !== 'boolean') problems.push('stage must be true or false (true: step 1 on screen in silence, waiting for the go, B282)');
  if (obj.pace !== undefined && !['auto', 'wait'].includes(obj.pace)) problems.push('pace must be "auto" or "wait"');
  // B112: an answer to a question during the presenter's own slides may carry the next slide's line, trimmed (the ask says so)
  if (obj.then_say !== undefined && (typeof obj.then_say !== 'string' || obj.then_say.length > 400)) problems.push('then_say must be a string of at most 400 characters');
  const plan = [];
  const head = {};
  if (obj.show !== undefined) head.show = checkShow(obj.show, 'show', problems);
  if (obj.say !== undefined) head.say = checkSay(obj.say, 'say', problems);
  if (obj.drive !== undefined) head.drive = checkDrive(obj.drive, 'drive', problems);
  if (head.show || head.say || head.drive) plan.push(head);
  if (obj.steps !== undefined) {
    if (!Array.isArray(obj.steps) || !obj.steps.length) problems.push('steps must be a non-empty array');
    else if (obj.steps.length > DIRECTIVE_LIMITS.steps) problems.push(`steps takes at most ${DIRECTIVE_LIMITS.steps} items`);
    else obj.steps.forEach((s, i) => {
      if (!isObj(s)) { problems.push(`steps[${i}] must be an object`); return; }
      for (const k of Object.keys(s)) if (!['show', 'say', 'drive', 'panel', 'title'].includes(k)) problems.push(`steps[${i}].${k} is not a known field (show, say, drive, panel, title)`);
      if (s.title !== undefined && (typeof s.title !== 'string' || !s.title.trim() || s.title.length > DIRECTIVE_LIMITS.title)) problems.push(`steps[${i}].title must be a string of at most ${DIRECTIVE_LIMITS.title} characters`);
      if (s.panel !== undefined && typeof s.panel !== 'boolean') problems.push(`steps[${i}].panel must be true or false (true: a panel seam after this step, B273)`);
      if (s.show === undefined && s.say === undefined && s.drive === undefined) { problems.push(`steps[${i}] needs a show, a say or a drive`); return; }
      const step = {};
      if (s.show !== undefined) step.show = checkShow(s.show, `steps[${i}].show`, problems);
      if (s.say !== undefined) step.say = checkSay(s.say, `steps[${i}].say`, problems);
      if (s.drive !== undefined) step.drive = checkDrive(s.drive, `steps[${i}].drive`, problems);
      if (s.panel === true) step.panel = true; // B273: the panel speaks after this step (working mode)
      if (typeof s.title === 'string' && s.title.trim()) step.title = s.title.trim(); // (S20 review: its slide's title, "Swing five", B289)
      plan.push(step);
    });
  }
  if (obj.release !== undefined && typeof obj.release !== 'boolean') problems.push('release must be true or false');
  const highlight = obj.highlight !== undefined ? checkHighlights(obj.highlight, problems) : null;
  const chat = obj.chat !== undefined ? checkChat(obj.chat, problems) : null;
  const artifact = obj.artifact !== undefined ? checkArtifact(obj.artifact, problems) : null;
  const page = obj.page !== undefined ? checkPage(obj.page, problems) : null;
  const section = obj.section !== undefined ? checkSection(obj.section, problems) : null;
  const ledger = obj.ledger !== undefined ? checkLedger(obj.ledger, problems) : null;
  const vote = obj.vote !== undefined ? checkVote(obj.vote, problems) : null;
  const panel = obj.panel !== undefined ? checkPanel(obj.panel, problems) : null;
  if (!plan.length && obj.release !== true && !highlight && !chat && !artifact && !page && !section && !ledger && !vote && !panel) problems.push('the room block is empty (say, show, steps, highlight, chat, artifact, page, section, ledger, vote, panel or release)');
  const total = plan.reduce((n, s) => n + (s.say?.length || 0), 0);
  if (total > DIRECTIVE_LIMITS.spoken) problems.push(`the spoken lines add up to ${total} characters (max ${DIRECTIVE_LIMITS.spoken})`);
  return problems.length ? null : { plan, release: obj.release === true, ...(obj.pace ? { pace: obj.pace } : {}), ...(obj.stage === true ? { stage: true } : {}), ...(highlight ? { highlight } : {}), ...(chat ? { chat } : {}), ...(artifact ? { artifact } : {}), ...(page ? { page } : {}), ...(section ? { section } : {}), ...(ledger ? { ledger } : {}), ...(vote ? { vote } : {}), ...(panel ? { panel } : {}), ...(typeof obj.then_say === 'string' ? { thenSay: obj.then_say.trim() } : {}) };
}
/** An answer -> { text (the block stripped), directives | null, problems[] }. Any problem drops the whole block. */
export function parseDirectives(raw) {
  const src = String(raw ?? '');
  const blocks = [...src.matchAll(FENCE)];
  let body = null; let text = src;
  if (blocks.length) { body = blocks.map((m) => m[3]); text = src.replace(FENCE, '$1'); }
  else { const m = src.match(OPEN_FENCE); if (m) { body = [m[2].replace(/\n[ \t]*(`{3,}|~{3,})[ \t]*$/, '')]; text = src.slice(0, m.index) + m[1]; } }
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (!body) return { text, directives: null, problems: [] };
  if (body.length > 1) return { text, directives: null, problems: [`${body.length} room blocks: one per answer`] };
  let obj; try { obj = JSON.parse(body[0]); } catch (e) { return { text, directives: null, problems: [`the room block is not valid JSON (${oneLine(e.message, 120)})`] }; }
  const problems = [];
  const directives = validateDirectives(obj, problems);
  return { text, directives, problems };
}
/** The lines a plan speaks, in order */
export const spokenLines = (d) => (d?.plan || []).map((s) => s.say).filter(Boolean);

// ---------- what the room may say when an answer has no room block ----------
/** The speakable opening of an answer: no Sources line, no markdown, whole sentences up to about 150 words (B58: the answer is spoken, not pointed at). */
export function speakable(text, max = DIRECTIVE_LIMITS.say) {
  const lines = String(text || '').split('\n');
  const src = lines.findIndex((l) => /^\s*(?:\*\*)?sources?\s*:/i.test(l)); // B49: the Sources list (one line per figure) is read, never spoken
  const plain = (src >= 0 ? lines.slice(0, src) : lines).filter((l) => !/^\s*(```|~~~)/.test(l))
    .join(' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '').replace(/[*_`#>|]/g, '').replace(/\s+/g, ' ').trim();
  const sentences = plain.split(/(?<=[.!?])\s+/).filter(Boolean); // "36.2%" and "notes.md" stay whole (B49: Neon's figures)
  let out = '';
  for (const s of sentences) { if (out && out.length + 1 + s.length > max) break; out = out ? `${out} ${s}` : s; }
  return oneLine(out.trim() || plain, max + 100);
}

// ---------- asked to see? (a show then applies; otherwise it is only a suggestion) ----------
// B9 (10 Dec): "can you please focus the artifact ..." and "put the test list on stage" are asks to see too
const SEE = /\b(show|open|browse|pull up|bring up|walk (?:me |us )?through|walk-?through|tour|demo|let me see|can (?:i|we) see|take (?:me|us) (?:to|through)|go to|navigate|point (?:me|us) at|focus (?:on )?(?:it|that|this)\b|focus (?:on )?(?:the |that |this )?(?:[\w.-]+ )?(?:artifact|doc|document|file|page|deck|slides?|tab|board|canvas|list)\b|(?:put|bring|get)\b[^?!\n]{0,60}\bon (?:the )?(?:stage|screen))\b/i;
export function askedToSee(ctx, ask, now = Date.now()) {
  if (SEE.test(String(ask || ''))) return true;
  const h = ctx.lastHuman;
  return !!h && now - h.at < 60_000 && SEE.test(h.text || '');
}

// ---------- playing a plan in the room, as the agent ----------
const event = (ctx, who, text, data = {}) => ctx.bus.emit(who, 'DIRECTIVE', `${ctx.nameOf(who)}: ${text}`, { data: { agent: who, ...data } });
/** A block that was dropped: logged for the feed, never shown to the human as raw JSON */
export function noteProblems(ctx, who, problems, { task } = {}) {
  if (!problems?.length) return;
  event(ctx, who, `room block dropped: ${problems.slice(0, 4).join('; ')}`, { dropped: true, problems: problems.slice(0, 10), ...(task ? { task } : {}) });
}

const originOf = (u) => { try { return new URL(u).origin; } catch { return null; } };
// a URL may be shown only on a site an open URL tab already shows: everything stays inside what the room opened
function urlTarget(ctx, s) {
  const tabs = ctx.artifacts.list().filter((a) => /\.url$/i.test(a.id) && (a.kind === 'url' || a.kind === 'app'));
  const o = originOf(s.url);
  if (!tabs.some((a) => originOf(a.url) === o)) return { refused: 'that site is not open in the room' };
  if (s.tab) {
    const t = tabs.find((a) => a.id === s.tab);
    if (!t) return { refused: `no open URL tab named ${s.tab}` };
    return { tab: t };
  }
  const onStage = ctx.view.get()?.stage?.tab;
  return { tab: tabs.find((a) => a.id === onStage && originOf(a.url) === o) || tabs.find((a) => originOf(a.url) === o) };
}
const link = (ctx, who, url, why) => ctx.chatPost({ who, via: 'chat', text: `${ctx.nameOf(who)} wanted to show [${oneLine(url, 120)}](${url}) (${why}).` });

export async function show(ctx, who, s, { asked, reason }) {
  if (typeof s === 'string') {
    const slide = slideRef(s); // B87: "deck.html#3" is its third slide
    const at = slide ? null : PAGE_PART.exec(s); // B99: "plan.html#costs" is a part of a page
    const board = slide || at ? null : whiteboardFor(ctx.artifacts, s); // B166: the whiteboard (blank, made by the change, if none)
    const a = board ? { id: board.name } : ctx.artifacts.find(slide ? slide.name : at ? at[1] : s);
    if (!a) { event(ctx, who, `show ${s}: no such artifact`, { refused: true }); return { ok: false }; }
    // not asked to see it: only a suggestion when it would replace what the human is looking at
    // asked: the human asked to see it (or handed it the floor): it applies at once, as an agent's own view.set does (B9)
    // a part of a page: the view goes there and points at it; a step's line plays over it
    let part = slide ? { highlight: `slide ${slide.slide}` } : {};
    if (at) { try { const st = ctx.view.get().stage; part = await ctx.pages.aim(a.id, { highlight: at[2], ...(at[3] ? { zoom: true } : {}) }, st.tab === a.id ? st : {}); } catch (e) { event(ctx, who, `show ${s}: ${e.message}`, { refused: true }); } }
    const made = board?.create ? { board: { name: board.name, make: () => makeBlankBoard(ctx.artifacts, who) } } : {};
    const r = await ctx.view.change({ focus: a.id, ...part }, who, { human: false, asked: !!asked, suggest: !asked, reason, ...made }).catch((e) => ({ applied: false, error: e.message }));
    if (board && r.applied) await unarchiveShown(ctx, who).catch(() => {}); // an archived board comes back, as viewChange does
    event(ctx, who, `show ${a.id}${slide ? ` slide ${slide.slide}` : part.highlight ? ` at ${part.highlight}` : ''}${r.applied ? '' : ' (suggested)'}`, { show: a.id, applied: !!r.applied });
    return { ok: true, applied: !!r.applied };
  }
  const t = urlTarget(ctx, s);
  if (t.refused || !asked) { link(ctx, who, s.url, t.refused || 'not asked to show it, so it is a link'); event(ctx, who, `show ${s.url}: posted as a link (${t.refused || 'not asked'})`, { url: s.url, refused: true }); return { ok: false }; }
  const r = await ctx.artifacts.moveUrl(t.tab.id, s.url, s.title, who);
  const v = await ctx.view.change({ focus: r.artifact.id }, who, { human: false, reason }).catch((e) => ({ applied: false, error: e.message }));
  event(ctx, who, `show ${s.url} in ${r.artifact.id}`, { url: s.url, tab: r.artifact.id, applied: !!v.applied });
  return { ok: true, applied: !!v.applied };
}

/** B107, a driven step outside a walkthrough (an agent with no voice of its own): the canvas moves when the human asked to
 *  see it, else (or when it cannot be driven) the step is shown by its address, with the same rules as any show */
async function driveOrShow(ctx, who, s, { asked, reason }) {
  const pin = ctx.canvas?.candidate(typeof s.show === 'string' ? s.show : s.show?.tab) || null; // one canvas for the whole step
  const a = asked && ctx.canvas && pin ? await ctx.canvas.drive(s.drive, { tab: pin.id, by: who, timeout: 8000, humanWins: true }).catch(() => null) : null;
  if (a?.ok) return true;
  // his own hand on it, or his words not sent: nothing is shown over his work, not even by address (review r1)
  if (HIS_INPUT.has(a?.error?.code)) { event(ctx, who, `drive held back: ${a.error.message || a.error.code}`, { refused: true, code: a.error.code }); return false; }
  const url = s.show && typeof s.show === 'object' ? s.show : fallbackUrl(s.drive, pin?.url);
  const fb = url && typeof url === 'string' ? { url, tab: pin.id } : url || (typeof s.show === 'string' ? s.show : null);
  if (!fb) return false;
  return (await show(ctx, who, fb, { asked, reason })).ok;
}
const HIS_INPUT = new Set(['hand', 'held', 'interrupted', 'moved']);

/**
 * Run a plan as the agent `who`. asked: the human asked to see something (a show applies; else it is a suggestion
 * or a link). floor: the host handed this agent the floor (it may speak; the floor goes back after).
 * -> { said: n, shown: n, stopped?: why, chat?: true }
 */
export async function playDirectives(ctx, who, d, { asked = false, floor = false, why = null, answers = nextAnswer(ctx, who), standin = false, stage = false } = {}) {
  const { doAction } = await import('./actions.mjs'); // the room.say path itself (no import cycle at load)
  const p = member(ctx.config, who);
  const out = { said: 0, shown: 0 };
  if (!p || !d || !ctx.live()) return out;
  const said1 = (d.plan || []).findIndex((s) => s.say);
  let plan = (d.plan || []).map((s, i) => (i === said1 && answers ? { ...s, answers } : s)); // B88: the line that answers him, by its task
  let lines = plan.filter((s) => s.say);
  const ownVoice = (!!p.voice || p.id === ctx.directorId) && p.speak_aloud !== false; // the director always has a voice (room.say)
  let humanAt = ctx.lastHuman?.at || 0;
  // B241 (17 Dec, Test 5, 13:51:59 to 13:52:14): Codex's spoken answer waited for the floor behind the human's turn, was granted
  // the floor when that turn ended, and was then dropped as "the human spoke" because that same turn's transcript landed after
  // the grant. Only a turn he began after this answer was ready counts as speaking since.
  const readyAt = Date.now();
  const begunAt = (h) => { const id = String(h?.ref || '').replace(/^stt:/, ''); return (id && ctx.turns?.starts?.get?.(id)?.at) || h?.at || 0; };
  const humanSpoke = () => (ctx.lastHuman?.at || 0) > humanAt && begunAt(ctx.lastHuman) > readyAt;
  let waitedOnce = false;
  const reason = why || `${p.name}'s answer`;
  if (floor) markAddressed(ctx, who); // the host handed it the floor: that is being addressed
  if (d.artifact) { // B237: the artifact first, so a say about it ("it's on the board") comes after it is there
    const a = d.artifact;
    // (review P1) no base_version is create-only (base 0): a board the human saved while the job ran is never replaced
    // blind (artifacts.write's own guard covers only versioned docs, not .excalidraw)
    const r = await doAction(ctx, 'artifact.write', { name: a.name, content: a.content, base_version: a.base_version ?? 0, ...(a.title ? { title: a.title } : {}), reason: a.reason || reason }, { by: who, channel: 'room' }).catch((e) => ({ error: e.message, status: e.status }));
    if (r?.error) {
      event(ctx, who, `artifact ${a.name} not written: ${oneLine(r.error, 160)}; the rest of its block is not played`, { artifact: a.name, error: r.error, ...(r.status ? { status: r.status } : {}) });
      ctx.chatPost?.({ who, via: 'chat', text: `_(${a.name} was not written: ${oneLine(r.error, 200)})_` });
      // (review P2) what depends on it ("it's on the board") is not said or shown, and the task says the write failed
      if (answers) ctx.tasks?.writeFailed?.(answers, `${a.name} was not written: ${oneLine(r.error, 200)}`);
      out.stopped = `its write of ${a.name} failed`; out.failed = a.name;
      return out;
    } else {
      out.written = r.artifact?.id || a.name;
      event(ctx, who, `wrote ${out.written} v${r.artifact?.version ?? '?'}`, { artifact: out.written, version: r.artifact?.version ?? null });
      if (a.open) { const sh = await show(ctx, who, out.written, { asked: asked || floor || askedToSee(ctx, ''), reason: `${p.name}: ${a.reason || out.written}` }).catch(() => null); if (sh?.ok) out.shown += 1; }
    }
  }
  // B254: a ballot and ledger rows, as the agent (neither is said nor shown; the tally and the table are the room's).
  // S18 review (P2): a failed one is a failed delivery, as a failed artifact write: the room is told, the task says so,
  // and nothing that depends on it ("my rows are in") is said or shown
  const failed = (what, msg, chat) => {
    event(ctx, who, `${what}: ${oneLine(msg, 200)}; the rest of its block is not played`, { failed: what, error: msg });
    ctx.chatPost?.({ who, via: 'chat', text: `_(${chat})_` });
    if (answers) ctx.tasks?.writeFailed?.(answers, chat);
    out.stopped = chat; out.failed = what;
    return out;
  };
  if (d.vote && ctx.swarm) {
    const r = await ctx.swarm.ballotFromBlock(who, d.vote, d.vote.note || null).catch((e) => ({ error: e.message }));
    if (r?.error) return failed('vote', r.error, `${p.name}'s ballot${d.vote.id ? ` for ${d.vote.id}` : ''} was not counted`); // (its reasons name items: kept to the feed)
    out.voted = r.vote; event(ctx, who, `voted in ${r.vote}`, { vote: r.vote });
  }
  if (d.ledger && ctx.swarm) {
    const r = await ctx.swarm.ledgerAppend({ name: d.ledger.name, rows: d.ledger.rows, columns: d.ledger.columns || [], key: d.ledger.key || null, title: d.ledger.title || null }, who).catch((e) => ({ error: e.message }));
    if (r?.error) return failed('ledger', r.error, `${p.name}'s rows were not added to ${d.ledger.name}: ${oneLine(r.error, 200)}`);
    out.ledger = r.ledger; event(ctx, who, `${r.ledger}: added ${r.added}, merged ${r.merged}`, { ledger: r.ledger, added: r.added, merged: r.merged });
  }
  if (d.section) { // S18: a section on the board, before any line about it is said
    // (S18 review P2) drawn either way; brought on screen only as a suggestion unless the human asked to see it
    const r = await doAction(ctx, 'board.section', { ...d.section, reason: d.section.reason || reason }, { by: who, channel: 'room', ...(asked || floor || askedToSee(ctx, '') ? {} : { suggest: true }) }).catch((e) => ({ error: e.message, status: e.status }));
    if (r?.error) {
      event(ctx, who, `section "${oneLine(d.section.title, 60)}" not drawn: ${oneLine(r.error, 160)}; the rest of its block is not played`, { error: r.error });
      ctx.chatPost?.({ who, via: 'chat', text: `_(the board section "${oneLine(d.section.title, 60)}" was not drawn: ${oneLine(r.error, 200)})_` });
      if (answers) ctx.tasks?.writeFailed?.(answers, `the board section was not drawn: ${oneLine(r.error, 200)}`);
      out.stopped = 'its board section failed'; out.failed = 'board.section';
      return out;
    }
    out.section = r.section?.id; out.written = r.artifact?.id || out.written;
    event(ctx, who, `drew section ${r.section?.number} "${oneLine(d.section.title, 60)}" on ${r.artifact?.id} v${r.artifact?.version ?? '?'}${r.warnings?.length ? ` (${r.warnings.length} warning${r.warnings.length > 1 ? 's' : ''}: ${oneLine(r.warnings[0], 120)})` : ''}`, { section: r.section, warnings: r.warnings });
  }
  if (d.panel) { // B273: a prepared point, kept sealed for the seam's vote: nothing of it is said, shown or put on the feed
    const r = ctx.panel ? ctx.panel.candidate(who, d.panel, answers) : { ok: false, why: 'no panel in this room' };
    out.panel = r.ok ? r.seam : null;
    if (!r.ok) event(ctx, who, `panel point not kept: ${r.why}`, { ok: false });
  }
  if (d.page) { // B260: a website as a new tab, before a line about it ("it's on the stage") is said
    const held = ctx.walk?.state?.();
    // (review P2) a stand-in never changes the screen under his own paused tour (B131): the page stays a link
    const heldTour = standin && held && held.by === who && ['paused', 'waiting'].includes(held.status);
    // (review P1) only his affirmative ask opens it: his last words (a minute) or the task this answers; never a keyword
    const h = ctx.lastHuman; const names = (ctx.config?.participants || []).flatMap((x) => [x.name, ...(x.aliases || [])]);
    const askedNow = (!!h && Date.now() - h.at < 60_000 && asksToOpen(h.text, names)) || asksToOpen(answers ? ctx.tasks?.get?.(answers)?.ask : '', names);
    let shown = false;
    if (!heldTour && (floor || askedNow)) {
      const r = await doAction(ctx, 'page.open', { url: d.page.url, ...(d.page.title ? { title: d.page.title } : {}), reason: oneLine(reason, 200) }, { by: who, channel: 'room' }).catch((e) => ({ error: e.message, status: e.status }));
      if (r?.error) { if (!/link is in the chat/.test(r.error)) link(ctx, who, d.page.url, oneLine(r.error, 160)); event(ctx, who, `page ${d.page.url}: not opened (${oneLine(r.error, 160)}), posted as a link`, { url: d.page.url, refused: true }); }
      else { out.page = r.artifact?.id || null; shown = r.applied !== false; if (shown) out.shown += 1; event(ctx, who, `page ${d.page.url} ${shown ? 'opened' : 'written, not on screen,'} as ${out.page}${r.framable === false ? ' (it refuses being framed: Open in browser, link in the chat)' : ''}`, { url: d.page.url, tab: out.page, framable: r.framable ?? null, applied: shown }); }
    } else { link(ctx, who, d.page.url, heldTour ? 'its tour is paused, so it is a link' : 'not asked to open it, so it is a link'); event(ctx, who, `page ${d.page.url}: posted as a link (${heldTour ? 'its paused tour' : 'not asked'})`, { url: d.page.url, refused: true }); }
    // (review P2) a page not on screen: nothing that depends on it ("It's on the stage.") is said or shown, as for a failed
    // artifact write; its chat lines still post
    if (!shown) {
      if (d.chat?.length) out.chatted = postChat(ctx, who, d.chat, { standin: !!d.standin });
      out.stopped = 'its page is not on screen';
      return out;
    }
  }
  if (d.highlight?.length) out.highlighted = await pinHighlights(ctx, who, d, doAction);
  if (d.chat?.length) out.chatted = postChat(ctx, who, d.chat, { standin: !!d.standin }); // B205: each line its own message
  // a walkthrough (several steps, or a pace) is the room's to play (walkthrough.mjs): every line rendered up front,
  // the human's "next" / "back" / "go to slide 3" handled with no model round trip, a question sent back as a task
  // B45: the presenter's answer while its own tour waits on a question is played inside the tour (one clip, a new
  // slide when it has one), which then carries on; it never stops or restarts it
  const tour = ctx.walk?.state?.();
  // B131 (15 Dec 08:07:30): a stand-in job of Planner's (its live session had declined the task) answered with a then_say
  // and its paused tour went on by itself. A stand-in never resumes, moves or rewrites a tour held for him: what it says
  // is said as one line of its own, no page, no then_say; the tour stays where he left it.
  if (standin && tour && tour.by === who && ['paused', 'waiting'].includes(tour.status)) { // (a release-only block too: review)
    const said = plan.filter((s) => s.say).map((s) => s.say).join(' ');
    if (!said) return out;
    plan = [{ say: said, ...(answers ? { answers } : {}) }]; lines = plan;
    d = { ...d, plan, pace: undefined, thenSay: undefined, release: false }; floor = false; // (the tour's floor stays the tour's)
  } else if (ownVoice && plan.length && tour && tour.by === who && ['paused', 'waiting'].includes(tour.status)) {
    const w = ctx.walk.insert(who, plan, { at: 'now', thenSay: d.thenSay });
    if (w) replaceLines(ctx, who, answers || null); // B131: the answer inside the tour is the one said: its unheard lines for that ask go
    return { ...out, walkthrough: w?.id, said: lines.length };
  }
  const staged = !!(stage || d.stage); // B282 (S20 review P1): asked to set it up: step 1 on screen in silence, waiting for the go
  if (ownVoice && ctx.walk && (plan.length > 1 || d.pace || staged || plan.some((s) => s.drive || s.panel))) { // (B273 review: a one-step block with a seam is a tour too) // a driven step is the room's to play too (B107)
    // somebody else is presenting (review of round 5, part 2: 6): their tour is never ended by work that happens to land.
    // Kept ready, and said so when they are done: his "go ahead" starts it. (Handed the floor mid-tour, it may: B57)
    if (ctx.walk.running() && ctx.walk.state().by !== who && !(floor && ctx.floor?.to === who)) { // (a stand-in's old hand-off is not the floor)
      const name = d.title ? `"${d.title}"` : 'it'; const other = ctx.nameOf(ctx.walk.state().by);
      ctx.walk.offer(who, plan, { title: d.title || null, answers });
      event(ctx, who, `its walkthrough is kept ready: ${other} is presenting`, { kept: true });
      ctx.chatPost({ who, via: 'chat', text: `${d.title ? `${name} is ready` : 'My walkthrough is ready'}. I'll wait until ${other} is done.` });
      await ctx.walk.idle();
      if (!ctx.live() || !ctx.walk.offered(who)) return { ...out, kept: true }; // taken up or called off meanwhile, or the room ended
      ctx.walk.offer(who, plan, { title: d.title || null, answers }); // its ten minutes start now
      return { ...(await playDirectives(ctx, who, { plan: [{ say: `${d.title ? `${name} is ready` : 'My walkthrough is ready'}. Say "go ahead" and I'll take you through it.` }], release: true }, { why: reason, answers })), kept: true };
    }
    const w = ctx.walk.start(who, plan, { pace: d.pace || 'auto', asked: asked || floor, why: reason, title: d.title || null, stage: staged });
    await w.done;
    const end = ctx.walk.last();
    return { ...out, walkthrough: w.id, said: lines.length, stopped: end?.status === 'done' ? undefined : end?.why || end?.status };
  }
  // a walkthrough, or the floor's answer, holds the stick for all its lines; one line takes room.say's own path
  const hold = ownVoice && lines.length > 0 && (lines.length > 1 || floor || d.release);
  const waiting = { waitMs: ctx.floorWaitMs, answers };
  const taskCancelled = () => !!answers && ctx.tasks?.get?.(answers)?.status === 'cancelled'; // B245 review: nothing more for it
  if (hold && !(await holdFloor(ctx, who, reason, waiting))) {
    if (taskCancelled()) return { ...out, stopped: 'its task was cancelled', cancelled: true };
    out.stopped = waiting.dropped || 'the floor stayed busy';
    ctx.chatPost({ who, via: 'chat', text: `${stripTags(lines.map((s) => s.say).join(' '))}\n\n_(not said aloud: ${out.stopped})_` });
    event(ctx, who, `not said aloud: ${out.stopped}`, { stopped: out.stopped });
    return out;
  }
  // B88 (11 Dec): what he said while it waited for the floor was not about this answer (that would have called it off).
  // Until he has heard some of it, his words to someone else do not stop it either.
  const stillOwed = () => out.said === 0 && !!owed(ctx, answers);
  if (hold && stillOwed()) humanAt = ctx.lastHuman?.at || 0;
  // B243 review (P2): an answer that waited for the floor behind other speakers is re-checked once it has it, whether or
  // not he spoke: the agent before it may have said it already
  if (hold && ownVoice && lines.length && Date.now() - readyAt > (ctx.heldRecheckMs ?? HELD_RECHECK_MS)) {
    waitedOnce = true;
    const r = await recheckHeld(ctx, who, lines.map((x) => x.say).join(' '), readyAt);
    if (r.action === 'drop') {
      out.stopped = `stale after waiting for the floor (${r.why || 'B243'})`; out.dropped = true;
      if (r.post && !taskCancelled() && ctx.live()) ctx.chatPost?.(r.post); // (B276 review: only once nothing ended it)
      if (ctx.floor?.to === who) finishFloor(ctx, 'its answer was stale');
      return out;
    }
    if (r.action === 'rewrite' && lines.length === 1) { plan = plan.map((x) => (x.say ? { ...x, say: r.text } : x)); lines = plan.filter((x) => x.say); }
  }
  const unsaid = [];
  let at = 0;
  for (; at < plan.length; at++) {
    const s = plan[at];
    if (!ctx.live()) { out.stopped = 'the room ended'; break; }
    if (taskCancelled()) { out.stopped = 'its task was cancelled'; out.cancelled = true; break; }
    if (humanSpoke() && stillOwed()) humanAt = ctx.lastHuman?.at || 0;
    // B241: he began a new turn before a word of it was said: the answer is not dropped. It waits for his turn to end, is
    // re-checked against what he said (B243: kept, rewritten or dropped as stale), and keeps its place on the floor
    if (humanSpoke() && out.said === 0 && ownVoice && !waitedOnce && lines.length) {
      waitedOnce = true;
      await waitHumanTurn(ctx, { maxMs: ctx.floorWaitMs ?? 30_000 });
      const r = await recheckHeld(ctx, who, lines.map((x) => x.say).join(' '), readyAt);
      if (r.action === 'drop') { out.stopped = `stale once ${ctx.names?.human || 'the human'} had spoken (${r.why || 'B243'})`; if (r.post && !taskCancelled() && ctx.live()) ctx.chatPost?.(r.post); break; }
      if (r.action === 'rewrite' && lines.length === 1 && s.say) plan = plan.map((x) => (x === s ? { ...x, say: r.text } : x));
      humanAt = ctx.lastHuman?.at || 0;
      if (hold && ctx.floor?.to !== who && !(await holdFloor(ctx, who, reason, { waitMs: ctx.floorWaitMs, answers }))) { out.stopped = 'the floor stayed busy'; break; }
      at -= 1; continue; // this step again, with the floor
    }
    if (humanSpoke()) { out.stopped = `${ctx.names?.human || 'the human'} spoke`; break; }
    if (hold && ctx.floor?.to !== who) { out.stopped = 'the floor moved'; break; }
    if (s.drive) { if (await driveOrShow(ctx, who, s, { asked: asked || floor, reason })) out.shown += 1; } else if (s.show) { const r = await show(ctx, who, s.show, { asked: asked || floor, reason }); if (r.ok) out.shown += 1; }
    if (!s.say) continue;
    if (!ownVoice) { unsaid.push(s.say); continue; }
    const r = await doAction(ctx, 'room.say', { text: s.say, ...(s.answers ? { task: s.answers } : {}) }, { by: who, channel: 'room' }).catch((e) => ({ error: e.message }));
    if (r.error) { event(ctx, who, `say failed: ${r.error}`, { error: r.error }); out.stopped = 'its speech failed'; break; }
    if (r.spoken && r.url) {
      const fate = await waitClip(ctx, r.url, ctx.clipWaitMs);
      // not played, or cut before he could hear it: it is said again at the next free moment (floor.mjs, answerFate)
      if (ctx.clipAgain?.delete(r.url)) { out.said += 1; out.stopped = 'it was not heard: it is said again when the room is free'; break; }
      out.said += 1;
      if (fate === 'cut') { out.stopped = brokenClip(ctx, r.url) ? 'its audio broke off' : `${ctx.names?.human || 'the human'} cut in`; break; }
    } else if (r.queued) out.said += 1; // it plays when the floor frees (room.say's own queue)
    else out.chat = true; // room.say put it in the chat, and said why
  }
  if (unsaid.length) {
    ctx.chatPost({ who, via: 'chat', text: `${stripTags(unsaid.join(' '))}\n\n_(not said aloud: ${p.name} has no voice of its own here)_` });
    out.chat = true;
  }
  // B204 review (P1): a spoken answer posts nothing to the chat, so lines it never got to say (its speech failed, he spoke,
  // the floor moved, he cut in before the rest) go there, marked; never lost. Not when the room ended, nor for a line the
  // room says again when it is free.
  if (out.stopped && ctx.live() && !out.cancelled && !/room ended|said again/.test(out.stopped)) {
    const from = /cut in|broke off/.test(out.stopped) ? at + 1 : at;
    const left = plan.slice(from).map((x) => x.say).filter(Boolean);
    if (left.length) {
      const msg = ctx.chatPost({ who, via: 'chat', text: `${stripTags(left.join(' '))}\n\n_(not said aloud: ${out.stopped})_` });
      ctx.bus.emit(who, 'CHAT', `${ctx.nameOf(who)}: ${oneLine(msg.text, 300)}`, { data: { msg, unsaid: true } });
      out.chat = true;
    }
  }
  if (out.stopped) event(ctx, who, `stopped at step ${at + 1} of ${plan.length} (${out.stopped})`, { stopped: out.stopped, left: plan.length - at });
  if ((d.release || floor || hold) && ctx.floor?.to === who) finishFloor(ctx, out.stopped ? out.stopped : 'its answer is done');
  return out;
}

/** B205: the block's chat lines, posted as the agent in order, each its own message. The voices get each as context
 *  under the agent's own name (never "[DIRECTOR]", which the host reads as steering), and never answer it. A director's
 *  stand-in's lines are marked as the stand-in's. -> how many posted */
function postChat(ctx, who, lines, { standin = false } = {}) {
  let n = 0;
  const name = `${ctx.nameOf(who)}${standin ? "'s stand-in" : ''}`;
  for (const text of lines) {
    if (!ctx.live()) break;
    try {
      const msg = ctx.chatPost({ who, text, via: 'chat', ...(standin ? { standin: true } : {}) });
      ctx.bus.emit(who, 'CHAT', `${name}: ${text}`, { data: { msg, block: true } });
      if (ctx.state?.counters) { ctx.state.counters.chat = (ctx.state.counters.chat || 0) + 1; ctx.saveState?.(); }
      ctx.inject?.(ctx.sysItem(`[${name} posted in the chat, visible to ${ctx.names?.human || 'the human'}] ${text}\n(Context only: never read it out or answer it.)`), 'no');
      n += 1;
    } catch (e) { event(ctx, who, `chat line failed: ${e.message}`, { error: e.message }); }
  }
  return n;
}
/** B205: answer text that only repeats a block's chat lines (each of its lines is one of them, or all of it is all of
 *  them). Whole lines, never a part of a word ("Ann." is not in "Joanne will review it."). */
const flatText = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function repeatsChat(text, lines = []) {
  const t = String(text || '').trim();
  if (!t || !lines.length) return false;
  const raw = lines.map((l) => String(l).trim()); const flat = raw.map(flatText);
  const same = (x) => raw.includes(x) || (!!flatText(x) && flat.includes(flatText(x)));
  return t.split(/\n+/).map((x) => x.trim()).filter(Boolean).every(same) || (!!flatText(t) && flatText(t) === flatText(raw.join(' ')));
}
/** The block's highlights, pinned as the agent (comment.add): on the doc named, else the doc its plan shows first, else
 *  the doc on the stage. Shown first, so the human sees them land. A quote that does not anchor is logged and skipped. */
async function pinHighlights(ctx, who, d, doAction) {
  const first = d.plan?.find((s) => typeof s.show === 'string')?.show;
  let n = 0;
  for (const h of d.highlight) {
    const name = h.doc || first;
    try {
      await doAction(ctx, 'comment.add', { ...(name ? { name } : {}), quote: h.quote, ...(h.note ? { text: h.note, kind: 'comment' } : { kind: 'highlight' }) }, { by: who, channel: 'room' });
      n += 1;
    } catch (e) { event(ctx, who, `highlight failed: ${e.message}`, { error: e.message }); }
  }
  return n;
}

/**
 * After a named agent's answer landed (landResult): what the room does with it. A floor hand-off always speaks (its
 * own room block, else the answer's speakable opening) and gives the floor back; anything else runs its block, if it
 * has one. Private answers never get here.
 *   landed: { summary, directives?, spoken? }   task: { ask, floor? }
 */
export function answerPlan(ctx, who, landed, { floor = false } = {}) {
  const d = landed?.directives || null;
  if (!floor) return d;
  const holding = ctx.floor?.to === who;
  // the human took the floor back while it worked: a plain answer now, or (B88) the one he still waits for, when it is free
  if (!holding && !owes(ctx, who)) return d;
  if (spokenLines(d).length) return { ...d, release: true };
  const line = landed?.spoken || speakable(landed?.summary || '');
  return { ...(d || {}), plan: [...(d?.plan || []), ...(line ? [{ say: line }] : [])], release: true };
}

/**
 * B7/B9 (10 Dec): the director's stand-in (the background job that takes a director task when the director is not
 * following the room). Its answer may carry the room block, like a named agent's, and the room plays it as the
 * director, labelled as the stand-in:
 * - handed the floor (t.floor): it always speaks, in the director's voice, its first words "<Director>'s stand-in
 *   here:" (its "say", else the answer's speakable opening), then the floor goes back;
 * - otherwise: its "show" and "highlight" only (the first artifact it shows), never a line aloud.
 * -> landed: { summary, directives?, plan, aloud, standin: true }. A private task never acts in the room.
 */
export function standInAnswer(ctx, t, result) {
  const parsed = parseDirectives(result);
  const who = ctx.directorId;
  noteProblems(ctx, who, parsed.problems, { task: t?.id });
  const d = parsed.directives;
  const summary = d?.chat?.length && repeatsChat(parsed.text, d.chat) ? '' : parsed.text || (d ? stripTags(spokenLines(d).join(' ')) : '');
  if (t?.private) return { summary, standin: true, plan: null, aloud: false };
  let plan = null;
  if (t?.floor) {
    const base = spokenLines(d).length ? { ...d, plan: [...d.plan] } : { ...(d || {}), plan: [...(d?.plan || []), ...(speakable(summary) ? [{ say: speakable(summary) }] : [])] };
    const i = base.plan.findIndex((s) => s.say);
    const label = `${ctx.names?.director || ctx.nameOf?.(who) || 'The director'}'s stand-in here: `;
    if (i >= 0 && !/stand-?in/i.test(base.plan[i].say)) base.plan[i] = { ...base.plan[i], say: `${label}${base.plan[i].say}` };
    plan = base.plan.length || d?.chat?.length || d?.page ? { ...base, release: true, standin: true } : null; // (review P2: a page alone too)
  } else if (d) {
    const first = (d.plan || []).find((s) => s.show);
    // (B205 review: a block of chat lines alone is its answer, posted as the stand-in's)
    if (first || d.highlight?.length || d.chat?.length || d.page) plan = { plan: first ? [{ show: first.show }] : [], release: false, ...(d.highlight ? { highlight: d.highlight } : {}), ...(d.chat ? { chat: d.chat, standin: true } : {}), ...(d.page ? { page: d.page } : {}) };
  }
  const p = member(ctx.config, who);
  return { summary, ...(d ? { directives: d } : {}), plan, aloud: !!plan && spokenLines(plan).length > 0 && p?.speak_aloud !== false, standin: true };
}
