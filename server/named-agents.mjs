// Named agents (contract v1.3; remote agents on other machines are agents.mjs): a roster agent backed by any engine (Gemini on Antigravity, Hermes, Claude Code,
// Codex) is a participant with a name, an avatar and a colour. This module holds the presets, adding and removing
// them, their conversation memory per room (engines.json), their prompts, and landing their answers in the room as
// them (a chat message, and a doc on the stage when the answer is a document).
import { mutedLine } from './ui.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADAPTERS, GROK, probeOf, AGENT_MCP, canvasLocals } from './runtimes.mjs';
import { loadRole, member, isObj, migrate, defaults, buildConfig } from './config.mjs';
import { slugify } from './artifacts.mjs';
import { err } from './store.mjs';
import { oneLine } from './bus.mjs';
import { stripTags } from './speech.mjs';
import { capabilityFact } from './capability.mjs';
import { realish, insideAny } from './leases.mjs';
import { normalizeAvatar, placeholder, lookupBrand } from './brand.mjs';
import { isPage, pageTitle, bodyOf } from './pages.mjs';
import { agentGuide, parseDirectives, spokenLines, noteProblems, repeatsChat } from './directives.mjs';
import { parseCast } from './memory.mjs';
import { flagsOf } from './flags.mjs';
import { recentHumanTurns, screenOnly } from './floor.mjs';
import { readableLinks } from './links.mjs';
import { castOf, namedColor } from './orb-colors.mjs';
import { DECK_MARK, DECK_MAX, deckAsked, presentAsked, parseDeck, deckHtml, deckSteps } from './deck.mjs';

export const PRESETS = {
  gemini: { id: 'gemini', kind: 'agent', name: 'Gemini', mode: 'job', runtime: 'antigravity', model: 'gemini-4-neon-high', avatar: 'logo:gemini', color: 'oklch(0.62 0.17 258)', aliases: ['Jemini', 'Gemini agent'] },
  hermes: { id: 'hermes', kind: 'agent', name: 'Hermes', mode: 'job', runtime: 'hermes', avatar: 'logo:hermes', color: 'oklch(0.66 0.14 70)', aliases: ['Hermès', 'Hermez'] },
};
const FILE = 'engines.json';
export const DOC_MARK = /^\s*---DOC---\s*$/m;
export const PAGE_MARK = /^[ \t]*---PAGE---[ \t]*$/m; // B99: what follows is a page (.html), shown as it is written
const PAGE_GUIDE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skill', 'agent', 'pages.md');
// B99, measured 11 Dec: the same instructions paint a page's first words in 1 to 4 s, but an agent that first reads the
// room's files took 13 to 17 s. An ask to look at something carries what was said, and starts with the header.
const PAGE_ASK = /\b(?:(?:web)? ?page|compar(?:e|es|ing|ison)|side by side|one.?pager|visual(?:ly|i[sz]e)?|lay (?:it |this |them )?out|sketch|brainstorm)\b/i;
export const pageAsk = (ask) => PAGE_ASK.test(String(ask || ''));
function pageNow(ctx, ask) {
  if (!pageAsk(ask)) return '';
  const said = ctx.record ? ctx.record.list().filter((e) => e.kind !== 'note').map(ctx.record.line).join('\n').slice(-2500) : '';
  return `This is something to look at and ${ctx.names.human} is waiting in front of the screen: write the line, ---PAGE--- and the <header> at once, from the request and what is below. This outranks "read it first" above: open a file only if the request points at one, and never after you started the page.${said ? `\n\nThe conversation so far (latest last):\n${said}` : ''}`;
}
/** how to write a page (skill/agent/pages.md); a job cannot call actions, so it gets the writing half only */
export function pageGuide({ job = true } = {}) { try { const t = fs.readFileSync(PAGE_GUIDE, 'utf8').trim(); return job ? t.split(/^## Once it is on screen/m)[0].trim() : t; } catch { return ''; } }
export const DOC_MIN = 900; // a longer answer goes on the stage as a doc

// a named agent: a roster agent that runs as background jobs (not the director)
export const isNamed = (p) => !!p && p.kind === 'agent' && p.mode !== 'director' && !p.remote; // remote agents run on their own machine (agents.mjs)

// ---------- the roster: add / remove (one transaction on config.json, validated before it is written) ----------
async function editConfig(ctx, fn) {
  let out;
  await ctx.store.serial('config.json', async () => {
    const text = await ctx.store.readText('config.json');
    let raw = {};
    if (text.trim()) { try { raw = JSON.parse(text); } catch (e) { throw err(409, `config.json is not valid JSON (${e.message}); fix it by hand first`); } }
    raw = migrate(raw);
    if (!Array.isArray(raw.participants)) raw.participants = defaults().participants;
    out = fn(raw);
    try { buildConfig(ctx.dir, raw); } catch (e) { throw err(400, `rejected: ${e.message.replace(/^config\.json: /, '')}`); }
    await ctx.store.write('config.json', `${JSON.stringify(raw, null, 2)}\n`, { held: true });
  });
  await ctx.reload();
  ctx.bus.push('config', { config: ctx.config, names: ctx.names });
  ctx.memory?.refresh?.('roster'); // the voices learn the new roster at the next settle
  return out;
}

export async function addAgent(ctx, a, by) {
  const preset = a.preset ? PRESETS[a.preset] : null;
  if (a.preset && !preset) throw err(404, `no preset "${a.preset}" (presets: ${Object.keys(PRESETS).join(', ')})`);
  const p = { ...(preset || { kind: 'agent', mode: 'job' }) };
  for (const k of ['id', 'name', 'runtime', 'model', 'avatar', 'color', 'role', 'aliases', 'mcp', 'voice', 'voice_hint', 'tts_model', 'tts_tag']) if (a[k] !== undefined) p[k] = a[k];
  if (a.color !== undefined) p.color = namedColor(a.color); // B259: "green" is a colour the orb can wear
  if (p.voice_hint && !p.voice) p.voice = 'auto'; // B226: the room casts it a voice that fits the hint
  if (String(p.voice || '').toLowerCase() === 'none') { delete p.voice; p.speak_aloud = false; } // chat-only, explicitly
  else if (!p.voice && p.speak_aloud !== false) p.voice = 'auto'; // B236: an agent that joins with no voice is cast one
  if (p.mcp !== undefined && (!Array.isArray(p.mcp) || p.mcp.some((n) => !AGENT_MCP[n]))) throw err(400, `mcp: only allowlisted MCP servers (${Object.keys(AGENT_MCP).join(', ')})`);
  if (p.mcp?.length && !ADAPTERS[p.runtime]?.agentMcp) throw err(400, `mcp: runtime "${p.runtime}" cannot use allowlisted MCP servers`);
  if (!p.id && p.name) p.id = slugify(p.name).slice(0, 32);
  if (!p.id || !p.name || !p.runtime) throw err(400, 'an agent needs a preset, or an id, a name and a runtime');
  if (!ADAPTERS[p.runtime]) throw err(400, `runtime "${p.runtime}" is not registered (${Object.keys(ADAPTERS).join(', ')})`);
  if (GROK.test(`${p.model || ''} ${p.runtime}`)) throw err(400, 'room data never goes to Grok / xAI');
  // v1.5 branding: an image avatar (a URL is fetched once into assets/); a brand's own mark and colour when it has none
  p.avatar = await normalizeAvatar(ctx, p.avatar, p.name || p.id);
  let pending = false;
  if (placeholder(p.avatar)) {
    const b = await lookupBrand(ctx, p, { web: false }).catch(() => null);
    if (b?.avatar) p.avatar = b.avatar;
    if (b?.color && a.color === undefined) p.color = b.color;
    pending = !b && !!process.env.BRANDFETCH_API_KEY;
  }
  if (!p.avatar) delete p.avatar;
  const out = await editConfig(ctx, (raw) => {
    if (raw.participants.some((x) => x.id === p.id)) throw err(409, `"${p.id}" is already in this room`);
    if (raw.participants.some((x) => String(x.name || '').toLowerCase() === p.name.toLowerCase())) throw err(409, `someone in this room is already called ${p.name}`);
    // one namespace with remote agents (they live in agents.json, not config.json): a clash would hide one behind the other
    const remote = (ctx.agents?.listing?.().agents || []).filter((x) => x.status !== 'revoked');
    if (remote.some((x) => x.id === p.id)) throw err(409, `"${p.id}" is already a remote agent in this room: revoke it, or pick another id`);
    if (remote.some((x) => String(x.name || '').toLowerCase() === p.name.toLowerCase())) throw err(409, `a remote agent in this room is already called ${p.name}: revoke it, or pick another name`);
    raw.participants.push(p);
    const allowed = Array.isArray(raw.runtimes_allowed) ? raw.runtimes_allowed : [...ctx.config.runtimes_allowed];
    if (!allowed.includes(p.runtime)) allowed.push(p.runtime); // adding the agent is the owner's act of allowing its engine
    raw.runtimes_allowed = allowed;
    ctx.bus.emit(by, 'SETTINGS', `added ${p.name} (${p.runtime}${p.model ? ` ${p.model}` : ''})`, { data: { agent: p, by } });
    return { ok: true, agent: p, runtimes_allowed: allowed, note: `${p.name} is in the room. Address it by name ("${p.name}, can you ..."). Its engine sees what it is asked and what it reads.` };
  });
  dropNotes(ctx, p.id); // (S23 review P1: a new agent under an old id never reads its predecessor's notes)
  capabilityFact(ctx, `${p.name} just joined the room as a named agent (${ADAPTERS[p.runtime]?.label || p.runtime}). ${canDo(ctx, p)} Hand it work by name.`);
  if (pending) brandLater(ctx, p, by); // Brandfetch, after the add: never blocks it
  // B259: the colour its orb is drawn in, as the app draws it: every artifact uses this one
  const orb = castOf(ctx.config).find((x) => x.id === p.id);
  return orb ? { ...out, orb_color: orb.color } : out;
}

// what a named agent can do, in one line for the voices (v1.5 capability facts)
export function canDo(ctx, p) {
  const a = ADAPTERS[p.runtime] || {};
  const roots = writeRoots(ctx, p);
  if (roots.length) return `It can read the room's folders and the web, and EDIT files in ${roots.map((r) => ctx.leases?.shown?.(r) || r).join(', ')} (one writer per file).`;
  return a.reads === false ? 'It searches the web only: it cannot read or edit files.' : 'It can read the room\'s folders and the web; it cannot edit files (read-only) unless it is given a write grant.';
}

/** Brandfetch in the background: a found mark and colour land on the participant if it still has a placeholder */
function brandLater(ctx, p, by) {
  lookupBrand(ctx, p).then((b) => {
    if (!b) return;
    return editConfig(ctx, (raw) => {
      const x = raw.participants.find((y) => y.id === p.id);
      if (!x || !placeholder(x.avatar)) return;
      if (b.avatar) x.avatar = b.avatar;
      if (b.color && !x.color) x.color = b.color;
      ctx.bus.emit(by, 'SETTINGS', `${p.name} now wears its brand (${b.source})`, { data: { agent: x, by } });
    });
  }).catch(() => { /* a brand is a nicety */ });
}

export async function removeAgent(ctx, id, by) {
  return editConfig(ctx, (raw) => {
    const p = raw.participants.find((x) => x.id === id);
    if (!p) throw err(404, `no participant "${id}"`);
    if (p.kind !== 'agent' || p.mode === 'director' || p.role === 'director') throw err(400, `"${id}" is not a named agent (only job agents can be removed)`);
    raw.participants = raw.participants.filter((x) => x.id !== id);
    // its engine goes with it, unless something else here still uses it (or it is a default engine)
    const keep = new Set([...defaults().runtimes_allowed, raw.brain?.runtime || ctx.config.brain.runtime, ...raw.participants.map((x) => x.runtime)]);
    if (Array.isArray(raw.runtimes_allowed) && !keep.has(p.runtime)) raw.runtimes_allowed = raw.runtimes_allowed.filter((r) => r !== p.runtime);
    ctx.bus.emit(by, 'SETTINGS', `removed ${p.name}`, { data: { removed: id, by } });
    return { ok: true, removed: id, name: p.name, runtimes_allowed: raw.runtimes_allowed || ctx.config.runtimes_allowed };
  }).then((r) => { dropNotes(ctx, id); capabilityFact(ctx, `${r.name} has left the room: do not hand it work.`); return r; }); // (S23 review P1: its private notes go with it)
}

// ---------- write grants (contract v1.5): opt-in, per agent, confined to the folders it names ----------
// Only an engine whose every write passes the room, one file at a time, can hold one: the Antigravity bridge answers each
// write permission itself (inside the granted folders, under a lease). B280 (17 Dec, Test 7: "Codex runs on codex,
// which has no per-file write gate"): Codex stages its writes. `codex exec` cannot ask before a write (approval_policy
// "never": an approval nobody can answer), and a workspace-write sandbox on the granted folders would let a shell write,
// delete or touch artifacts/.versions there with no lease and no check, and keep writing after a revoke. So the granted
// folders stay read-only to its sandbox; it writes a file's whole new version under a staging folder in its own scratch
// folder (runtimes.mjs codex, stageDirs), and the room puts each staged file in place itself, under the same check and
// lease as an Antigravity write, as each lands and once more when the job ends (jobs.mjs applyStaged). No delete, move
// or rename can be staged. Hermes' file tools have no folder confinement and no per-call permission (its only guard is
// after the call), and claude-code named agents have no per-file gate wired yet: they stay read-only.
export const WRITE_RUNTIMES = ['antigravity', 'codex'];
// where a grant may point: the room's artifacts folder, or inside a folder the room may already read
export function writeBases(ctx) {
  return [path.join(ctx.dir, 'artifacts'), ...ctx.config.search_roots, ...ctx.config.memory_roots].filter((d) => fs.existsSync(d)).map(realish);
}
// the session folder's own data is never writable by an agent: only artifacts/ (not its dot folders, the history)
function roomData(ctx, abs) {
  const sess = realish(ctx.dir); const art = realish(path.join(ctx.dir, 'artifacts'));
  if (!insideAny(abs, [sess])) return false;
  return !insideAny(abs, [art]) || path.relative(art, abs).split(path.sep).some((x) => x.startsWith('.'));
}
function checkRoot(ctx, r) {
  const abs = realish(path.resolve(ctx.dir, String(r).replace(/^~(?=$|\/)/, process.env.HOME || '~')));
  let st; try { st = fs.statSync(abs); } catch { throw err(400, `${r} does not exist`); }
  if (!st.isDirectory()) throw err(400, `${r} is not a folder`);
  const bases = writeBases(ctx);
  if (!insideAny(abs, bases)) throw err(403, `${r} is outside what the room may reach: grant a folder inside artifacts/ or a search or memory root (${bases.join(', ') || 'none'})`);
  if (roomData(ctx, abs)) throw err(403, `${r} is the room's own data: in the session folder only artifacts/ may be granted`);
  return abs;
}
/** May an agent with these write roots write this file? null, or why not (the server's check before every lease). */
export function writeRefusal(ctx, roots, file) {
  const abs = realish(path.resolve(ctx.dir, String(file)));
  if (!insideAny(abs, roots)) return `${file} is outside the folders this agent may write`;
  if (roomData(ctx, abs)) return `${file} is the room's own data`;
  try { if (fs.lstatSync(abs).isSymbolicLink()) return `${file} is a symlink`; } catch { /* a new file */ }
  return null;
}
/** The folders this agent may write now: its grant, each still a real folder inside what the room may reach. */
export function writeRoots(ctx, p) {
  if (!p?.write || !Array.isArray(p.write.roots) || !WRITE_RUNTIMES.includes(p.runtime)) return [];
  const out = [];
  for (const r of p.write.roots) { try { out.push(checkRoot(ctx, r)); } catch { /* gone or moved out of reach: not granted */ } }
  return [...new Set(out)];
}
/** What a job may write now (review v1.5, 2): the folders it started with, cut down to the agent's grant as it stands
 * NOW (revoked: none; narrowed: only the narrower folders). Asked at launch and before every lease, so a revoke or a
 * narrower grant reaches running and queued jobs at once. */
export function liveWriteRoots(ctx, agentId, jobRoots = []) {
  const p = member(ctx.config, agentId);
  const cur = isNamed(p) ? writeRoots(ctx, p) : [];
  const out = [];
  for (const a of jobRoots) for (const b of cur) {
    if (insideAny(a, [b])) out.push(a); // the job's folder is still inside the grant
    else if (insideAny(b, [a])) out.push(b); // the grant narrowed to a folder inside the job's
  }
  return [...new Set(out)];
}
export async function grantWrite(ctx, { agent, roots = [], off = false }, by) {
  const p = member(ctx.config, agent);
  if (!isNamed(p)) throw err(404, `"${agent}" is not a named agent in this room`);
  if (!off) {
    if (!WRITE_RUNTIMES.includes(p.runtime)) {
      throw err(400, p.runtime === 'hermes' ? 'Hermes cannot be given a write grant: its file tools are not confined to folders and are not asked for one call at a time, so the room could not keep its writes in the granted folders. It stays web-only.'
        : `${p.name} runs on ${p.runtime}, which has no per-file write gate here yet (only ${WRITE_RUNTIMES.join(', ')}): it stays read-only`);
    }
    if (!roots.length) throw err(400, 'name the folders it may write (roots)');
  }
  const abs = off ? [] : roots.map((r) => checkRoot(ctx, r));
  const out = await editConfig(ctx, (raw) => {
    const t = raw.participants.find((x) => x.id === p.id);
    if (off) delete t.write; else t.write = { roots: [...new Set(abs)] };
    ctx.bus.emit(by, 'SETTINGS', off ? `${p.name} is read-only again` : `${p.name} may write in ${abs.map((r) => ctx.leases?.shown?.(r) || r).join(', ')}`, { data: { agent: p.id, write: off ? null : { roots: abs }, by } });
    return { ok: true, agent: p.id, write: off ? null : { roots: [...new Set(abs)] } };
  });
  capabilityFact(ctx, off ? `${p.name} is read-only again: it can no longer edit files.` : `${p.name} can now EDIT files in ${abs.map((r) => ctx.leases?.shown?.(r) || r).join(', ')} (one writer per file: it takes a lease before each write). Never say ${p.name} cannot edit.`);
  return out;
}

// ---------- engines: installed, signed in, allowed here ----------
export async function engines(ctx, { fresh = false } = {}) {
  const list = await Promise.all(Object.values(ADAPTERS).map(async (a) => { const { modelId, ...p } = await probeOf(a, { fresh }); return { id: a.id, ...p }; }));
  return list.map((e) => ({ ...e, allowed: ctx.config.runtimes_allowed.includes(e.id) }));
}

// ---------- memory: one conversation per agent per room ----------
export async function createAgentMemory(ctx) {
  let mem = {};
  try { const t = await ctx.store.readText(FILE); if (t.trim()) mem = JSON.parse(t); } catch { mem = {}; }
  if (!isObj(mem)) mem = {};
  const save = () => ctx.store.write(FILE, `${JSON.stringify(mem, null, 2)}\n`).catch((e) => ctx.bus.emit('system', 'ERROR', `${FILE}: ${e.message}`));
  // a job's memory hooks (jobs.mjs). Every named agent gets the key (one job per agent at a time, so its answers and
  // docs never race); conversations only when the engine keeps them, and only this runtime's id. A forget bumps the
  // agent's generation: a job that started before it can no longer store its conversation back.
  const gen = new Map();
  function of(p) {
    if (!p) return undefined;
    const keeps = !!ADAPTERS[p.runtime]?.memory;
    let born = null;
    return {
      key: `agent:${p.id}`,
      // the generation is taken once, when the job is queued: a forget during its preflight or spawn still wins
      get: () => { if (born === null) born = gen.get(p.id) || 0; return keeps && mem[p.id]?.runtime === p.runtime ? mem[p.id].conversation || null : null; },
      set: (id) => {
        if (!keeps || born === null || (gen.get(p.id) || 0) !== born) return;
        const cur = mem[p.id]?.runtime === p.runtime ? mem[p.id] : {};
        mem[p.id] = { runtime: p.runtime, conversation: id, turns: (cur.conversation === id ? cur.turns || 0 : 0) + 1, updated: new Date(ctx.now()).toISOString() };
        save();
      },
      clear: () => { if (born !== null && (gen.get(p.id) || 0) !== born) return; delete mem[p.id]; save(); },
    };
  }
  const forget = async (id) => { gen.set(id, (gen.get(id) || 0) + 1); const had = !!mem[id]; delete mem[id]; if (had) await save(); return had; };
  return { of, forget, get: (id) => mem[id] || null };
}

// ---------- prompt ----------
// B49 (10 Dec round 4): Neon stated a desktop split by area the usage data does not have, and "web is 62%" against
// the source's 36.2%. Every figure an answer states maps to the line it came from.
export const SOURCES_RULE = 'Cite a source for every figure (B49). Each number, percentage, count, price or date you state comes from something you read in this task: end with "Sources:" and one line per figure, the figure, then the file path or URL and where in it ("36.2% desktop share: research/usage.md, table 2"). A figure you computed or estimated is marked "derived: <how, from which sourced figures>". A figure you cannot source, leave out or say plainly that you do not know it. Never fill a gap with a plausible number. Reviewing someone else\'s figures: check each against its source and name any that has none.';
const MEMORY_RULE = 'The room memory (room.md) is what the director keeps: it outranks every other source. Never state anything its "Do not say" section retracts; prefer its facts and the latest artifact versions over older notes.';
// room.md, read directly (a read-only lookup; a symlink is never followed)
function roomMemory(ctx) {
  if (!ctx?.dir) return '';
  const f = path.join(ctx.dir, 'room.md');
  try { const st = fs.lstatSync(f); return st.isFile() ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; }
}
// S23 B309 (21 Dec, 11:31:27-28): the director's private notes to Alpha and Codex became tasks t7 and t8 ("Answering
// privately"): Alpha's sat queued, so its orb showed busy (the human: "why is Alpha still actively doing something?"), and
// Codex's started a second job, j4, that answered privately. A private note is context for that agent, never a task:
// it is kept here, for its recipient alone; a live session reads it (note.read, its watch says one is waiting), and a
// job agent's next job carries it in its prompt. No task, no job, no busy state.
export const NOTES_KEPT = 6;
export function addNote(ctx, to, from, text) {
  const n = { id: `n${(ctx.noteSeq = (ctx.noteSeq || 0) + 1)}`, from, to, text: String(text || ''), at: new Date().toISOString() };
  const all = (ctx.agentNotes ??= new Map());
  all.set(to, [...(all.get(to) || []), n].slice(-NOTES_KEPT));
  return n;
}
/** the notes waiting for `to`, taken (read once): [{ id, from, to, text, at }] */
export function takeNotes(ctx, to) { const l = ctx.agentNotes?.get(to) || []; ctx.agentNotes?.delete(to); return l; }
// S23 review P1 (named-agents.mjs:289-293): Alpha was removed with a note unread, and a different agent added as "alpha"
// read it. Notes wait for one agent, not for an id: they go when it leaves (agent.remove, a remote revoked) and a new
// agent under an old id starts with none.
/** drop the notes waiting for `to` -> how many */
export function dropNotes(ctx, to) { const n = ctx.agentNotes?.get(to)?.length || 0; ctx.agentNotes?.delete(to); return n; }
export const notesBlock = (ctx, notes) => (notes.length ? `Private context from ${[...new Set(notes.map((n) => ctx.nameOf(n.from)))].join(' and ')} (the director), for you alone: context for your work, not a request, nothing to answer. Never quote it, say it aloud or mention it.\n${notes.map((n) => `- ${n.text}`).join('\n')}` : '');

export function agentPrompt(ctx, p, ask, by, { task, notes = [] } = {}) {
  const a = ADAPTERS[p.runtime] || {};
  const role = loadRole(p.role || p.id, ctx.dir);
  const writable = writeRoots(ctx, p);
  const mem = roomMemory(ctx);
  const cast = parseCast(mem, ctx.config.participants);
  const myPart = cast.byId.get(p.id);
  const partOf = (id) => (cast.byId.get(id) ? `, part: ${cast.byId.get(id)}` : '');
  const others = ctx.config.participants.filter((x) => x.id !== p.id).map((x) => `${x.name} (${x.kind === 'human' ? 'the human' : x.kind === 'voice' ? 'the voice' : x.mode === 'director' ? 'the director' : 'another agent'}${partOf(x.id)})`).join(', ');
  let context;
  if (a.reads === false) { // this engine cannot read files: the room comes to it
    const memory = mem.trim().slice(0, 6000);
    const said = ctx.record ? ctx.record.list().filter((e) => e.kind !== 'note' || /answered|delivered|Task/.test(e.text || '')).map(ctx.record.line).join('\n').slice(-4000) : '';
    context = ['You cannot read files. This is what you know about the room:',
      memory && `# Room memory (room.md)\n${memory}`, `# Agenda\n${ctx.agenda.text() || '(none)'}`, said && `# The conversation so far (latest last)\n${said}`].filter(Boolean).join('\n\n');
  } else {
    const roots = [...ctx.config.search_roots, ...ctx.config.memory_roots];
    const map = rootsMap(roots);
    context = `Session folder (read only): ${ctx.dir}: room.md (the room memory: read it first), brief.md, agenda.md, transcript.md (the live record of everything said and done), ${ctx.config.outputs.notes}, artifacts/, attachments/ (attachments/.read/<name>.json holds text read from images), research/.${roots.length ? ` Folders you may also read: ${roots.join(', ')}.` : ''} Read only inside these folders; anything else is refused.${map ? `\nTheir folders (use these paths, never guess one; list a folder before reading a file you have not seen):\n${map}` : ''}`;
  }
  return [
    `You are ${p.name}, a named agent in a LIVE voice room "${ctx.config.title}". Also in the room: ${others}. What you answer appears in the room as yours (in the chat, and ${ctx.names.voice} relays it aloud).`,
    mutedLine(ctx).replace(/^- /, 'Right now: '), // B50
    myPart ? `Your part in this room: ${myPart}.` : cast.hasCast ? 'You have no assigned part in the room cast yet: stay quiet until named, or propose how to help when invited.' : '',
    role && `Your role:\n${role}`,
    `Request from ${ctx.nameOf(by)}${task ? ` (task ${task.id}, expects ${task.expects?.kind || 'an answer'})` : ''}:\n\n${ask}`,
    notesBlock(ctx, notes), // S23 B309
    task?.words && (task.words === task.ask
      ? `These are ${ctx.names.human}'s own words, passed on by ${ctx.nameOf(by)}: answer exactly what he asks, no more.${task.passed_as ? ` (${ctx.nameOf(by)} put it as "${oneLine(task.passed_as, 400)}": only to see what he means by "it" or "that"; whatever it adds is not asked for.)` : ''}`
      : `What ${ctx.names.human} really said: "${task.words}". ${ctx.nameOf(by)} passed it on in its own words above: where the two differ, his words win, and nothing it added (more scope, sources, a format) is asked for.`),
    context,
    MEMORY_RULE,
    a.memory ? 'This is your own conversation in this room: earlier requests to you and your answers come before this one, so a follow-up ("and what about Y?") builds on them.' : '',
    writable.length && a.stages
      ? `${shellLine(ctx)}\n\nYou may also EDIT files inside these folders: ${writable.join(', ')}. They stay read-only to your shell: to create or change a file there, write its complete new version at the same relative path under that folder's staging folder (named at the end of this request): copy the file there first, then edit the copy (apply_patch is best). The room puts each staged file in place under a lease (one writer per file; a file someone else is writing, a dot folder or the room's own data is refused), as it lands and once more when you finish. Nothing can be deleted, moved or renamed. Say in your reply which files you changed.`
      : writable.length
      ? `You may EDIT files, but only inside these folders: ${writable.join(', ')}. One writer per file: before each write the room takes a lease on that file for you; a file someone else is writing is refused (say so and move on). Never delete, move or rename files, run commands, or send anything; such calls are refused. Edit the file in place (keep its name), then say in your reply which files you changed: the room shows the change at once.`
      : a.shell ? shellLine(ctx)
        : 'Work STRICTLY READ-ONLY: never write, edit, move or delete files, run commands, or send anything; such tool calls are refused. Your reply is the deliverable: the server puts it in the room.',
    // B261 (Test 6, 15:53:14: "no HTTP/RDAP client ... Codex should run RDAP"): an antigravity job has the room's fetch tool
    (a.defaultMcp || []).includes('fetch') && p.fetch !== false ? 'You can GET any public URL yourself with the fetch_url tool (MCP server "fetch"): a page, a JSON API, a registry (https://registry.npmjs.org/<name>), a domain\'s RDAP record (https://rdap.org/domain/<name>.<tld>: 404 means no record, so likely unregistered). Check it yourself; never hand a lookup you can do to another agent.' : '',
    // B261: an ask for the chat is answered in your reply's text, never a file
    chatAsked(task) ? 'The answer is asked for in the chat: your reply\'s text IS the chat message. No ---DOC---, no file, no artifact.' : '',
    task?.floor?.stage
      ? `${ctx.names.voice} handed you the floor, and ${ctx.names.human} asked you to SET IT UP, not to present (B282): answer with a room block {"steps": [...your walkthrough...], "stage": true}. The room puts step 1's page on screen in silence and waits for ${ctx.names.human}'s go; nothing is said now. Never a "say" of your own.`
      : task?.floor
      ? `${ctx.names.voice} handed you the floor: the room is waiting in silence for you, so finish within 30 seconds. Your answer is spoken aloud in your own voice: put the words to say in the room block ("say": the gist, about 20 s or 50 words, never "see the chat": the room says no more than that, B119; your written answer holds the detail; or "steps" for a walkthrough); the floor goes back to ${ctx.names.voice} after.`
      : 'Be fast: finish within two minutes.',
    quickTask(ctx, task) && checkTask(ctx, task) && a.reads === false && `This is a short question said aloud about the work itself, and ${ctx.names.human} is waiting. You cannot open files or the screen: answer in one to three spoken sentences from what the room told you above, and where it needs a look you cannot take, say so plainly in one line and name who in the room can look.`,
    quickTask(ctx, task) && checkTask(ctx, task) && a.reads !== false && `This is a short question said aloud and ${ctx.names.human} is waiting, but it asks about the work itself (B142): look before you answer. Open what it points at (the frame on screen and its file under the folders above, a screenshot, the page) and take the time a real check needs, a few reads, well under a minute; then answer in one to three spoken sentences that say what you saw. Never answer a check from memory, and never say you could not verify it without having looked. No document, and no Sources list beyond the file you read.`,
    quickTask(ctx, task) && !checkTask(ctx, task) && `This is a short question said aloud and ${ctx.names.human} is waiting: start answering within seconds, in one to three spoken sentences, from what you already know. This outranks "read it first" above: open a file only if the question points at something in this room or on the stage, and then only that one. A figure you remember is fine when you say so ("from memory, about fifteen to twenty dollars"), with an offer to check it: do not look one up just to cite it. Look something up once at most, and only if you do not know, or it changes by the day. No document, and no Sources list unless you did look something up.`,
    'Reply with the answer first, in at most 150 words a voice can relay aloud: concrete facts, dates, numbers, names; flag uncertainty plainly. If the request is for a draft, a document or anything long, add the full Markdown after a line containing only ---DOC--- : it goes on the shared stage as a doc.',
    deckAsked(task?.words || ask) ? deckGuide(ctx, p, task, ask) : '',
    SOURCES_RULE,
    agentGuide(),
    quickTask(ctx, task) || task?.private || deckAsked(task?.words || ask) ? '' : pageGuide(), // slides have their own guide
    quickTask(ctx, task) || task?.private ? '' : pageNow(ctx, ask),
    p.voice ? '' : `You have no voice of your own in this room: "say" lines go to the chat, and ${ctx.names.voice} relays your answer.`,
    p.voice && p.speak_aloud !== false ? TAGS_GUIDE : '', // B226: Gemini by default, ElevenLabs as the fast option
    roomNames(ctx),
    ctx.config.brain.extra_prompt || '',
  ].filter(Boolean).join('\n\n');
}
/** B226: an agent with a voice colours its spoken lines with inline tags (server/speech.mjs speechFor turns them into
 *  Gemini styles and events, or ElevenLabs tags). The room strips them from everything but the speech itself. */
export const TAGS_GUIDE = 'How your voice gets expressive (one format for every voice model; the room converts it). In a "say" line (and room.say): a lowercase tag in square brackets right before the words it colours sets the delivery until the next tag: [warmly], [thoughtfully], [excited], [gently], [curious], [dry], [reading softly, slower] for words read from the screen. A sound happens at its place: [laughs], [chuckles], [sighs], [gasps], [exhales], [pause], [long pause]. One or two tags a line, a plain line needs none. Rhythm is punctuation: short sentences, commas, an ellipsis (...) for a beat, CAPITALS for the one word you stress. Never a stage direction in plain words ("warmly:", "(laughs)", "*pauses*"): it is read aloud. Example: "[thoughtfully] It reads... [reading softly, slower] \\"Teams that review weekly ship twice as often.\\" [warmly] A lead to check, not a CAUSE." Tags are heard, never shown: the chat and the transcript get your words only.';
/** B142: an engine that reads through a shell (Codex): reading IS running commands, so "never run commands" left it blind
 *  ("not accessible ... without running commands, which this session forbids"). It may read freely and write only in its
 *  own scratch folder (its working folder) and, on a Marver canvas, design/.local (runtimes.mjs, codex). */
export function shellLine(ctx) {
  const canvases = canvasLocals(ctx.config.search_roots || []).map((l) => path.dirname(path.dirname(l))); // never a memory root (review r1)
  return `Work READ-ONLY on the room's folders: read them freely with shell commands (ls, rg, cat, sed -n, head, as many as the question needs: looking is how you answer a question about the work), but never write, edit, move or delete anything in them, install anything, or send anything; such writes are refused. Your working folder is a scratch folder of your own, not the session folder, so use the absolute paths above; write there if you need to (a note, a script); it is deleted when you finish.${canvases.length ? ` ${canvases.length > 1 ? 'Marver canvases' : 'A Marver canvas'}: ${canvases.join(', ')}. To see a frame, run \`npx marver shot <scene>/<frame> --json\` in that folder (it needs \`marver dev\` running there) and open the PNG it names (under design/.local/shots, the one place in that folder you may write); the frame's source is design/scenes/<scene>/<frame>.tsx.` : ''} Your reply is the deliverable: the server puts it in the room.`;
}
// B142: a question that asks whether the room's own work does something ("would this work on a phone?", "is there a
// mobile version?", "check the RSVP form"): a look is the answer, never memory. Review r1: a check names the work ("this",
// "the page", "our site", "a phone version"); "how does DNS work?" or "is there a standard trial length?" stay quick.
const CHECK_ASK = /\b(?:check|verify|confirm|make sure|double[- ]check|is there|are there)\b|\b(?:would|will|does|do|did|is|are|can|could|has|have)\b.{0,80}?\b(?:work|works|fit|fits|look|looks|render|renders|show|shows|break|breaks|load|loads|scroll|scrolls|exist|exists|handle|support)\b/i;
const WORK_REF = /\b(?:this|that|it|these|those|our|my)\b|\bthe (?:[\w-]+ )?(?:site|website|page|frame|design|canvas|layout|form|version|button|menu|screen|mockup|prototype|deck|slide|draft|build|header|footer|section|nav)\b|\b(?:mobile|phone|tablet|desktop) (?:version|layout|view|frame|design)\b/i;
export const isCheckAsk = (said) => CHECK_ASK.test(String(said || '')) && WORK_REF.test(String(said || ''));
export function checkTask(ctx, task) {
  if (!task) return false;
  if (task.screen) return true; // an ask about what is on screen comes with the frame to look at (B128)
  const said = task.floor ? recentHumanTurns(ctx).at(-1)?.text : task.addressed ? (task.said || []).join(' ') : task.words || task.ask;
  return isCheckAsk(said);
}
/** B87: slides were asked for: what to hand back so the room can make them, show them and play the voice over them. */
function deckGuide(ctx, p, task, ask) {
  const now = presentAsked(`${ask} ${task?.words || ''}`);
  const mine = [...(ctx.artifacts?.list?.() || [])].reverse().find((a) => a.writer === p.id && /\.html?$/i.test(a.id));
  return `${ctx.names.human} wants SLIDES, not a document. After your one-line answer, put a line containing only ---DECK--- and then the slides in Markdown; the room turns them into a real deck, puts slide one on the stage${now ? ' and you present it at once, slide by slide' : `, and you present it the moment ${ctx.names.human} says so`}:
---DECK---
# The deck's title
## Slide headline: one idea, at most eight words
- at most four short lines, or one short paragraph, or one picture as an inline <svg viewBox=...> (simple shapes and large labels; currentColor for lines and text, var(--accent) for the one thing that matters; no scripts, no external files)
Say: two or three sentences in your voice: the explanation the slide does not show. Never read the slide out.
## Next headline
...
As many slides as asked for (else three to six, at most ${DECK_MAX}), no title slide and no closing slide unless asked. Use a picture where it explains better than words. ${task?.floor || now ? '' : 'Leave "steps" out of the room block: the room plays the slides itself. '}Your "say" in the room block, if any, is one short line that the deck is ready.${mine ? ` To change the deck you made, read artifacts/${mine.id} (its slides are in the JSON at the end) and give the whole deck again under the same title.` : ''}`;
}
/** B65 (10 Dec round 4: Neon tried ~20 design paths that do not exist): a compact map of the folders under the
 *  search roots, breadth first (a root's folders, then theirs), "rel/: a, b, c" per folder, within `budget` chars. */
const SKIP_DIR = /^(?:\..*|node_modules|dist|build|out|coverage|vendor|target|__pycache__|venv)$/;
export function rootsMap(roots, { depth = 3, budget = 2500, perDir = 40 } = {}) {
  const lines = []; let used = 0;
  for (const root of roots || []) {
    const queue = [{ abs: root, rel: '', d: 0 }];
    while (queue.length) {
      const { abs, rel, d } = queue.shift();
      let kids;
      try { kids = fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isDirectory() && !SKIP_DIR.test(e.name)).map((e) => e.name).sort(); } catch { continue; }
      if (!kids.length) continue;
      const line = `- ${rel ? `${path.basename(root)}/${rel}/` : `${root}/`}: ${kids.slice(0, perDir).join(', ')}${kids.length > perDir ? `, +${kids.length - perDir} more` : ''}`;
      if (used + line.length > budget) return lines.join('\n');
      lines.push(line); used += line.length + 1;
      if (d + 1 < depth) for (const k of kids.slice(0, perDir)) queue.push({ abs: path.join(abs, k), rel: rel ? `${rel}/${k}` : k, d: d + 1 });
    }
  }
  return lines.join('\n');
}
// what a "show" may name: the room's artifacts, URL tabs with their address (a short list; the rest is in artifacts/)
export function roomNames(ctx) {
  const list = ctx.artifacts?.list?.() || [];
  if (!list.length) return '';
  const shown = ctx.view?.get?.()?.stage?.tab;
  const flagged = new Set(flagsOf(ctx).map((f) => f.name)); // B10: what the human flagged FYI
  const line = (a) => `${a.id}${a.kind === 'url' || a.kind === 'app' ? ` (${a.url})` : ''}${a.id === shown ? ' [on the stage now]' : ''}${flagged.has(a.id) ? ' [flagged FYI]' : ''}`;
  const rest = (a) => a.id !== shown && !flagged.has(a.id);
  const pick = [...list.filter((a) => a.id === shown), ...list.filter((a) => a.id !== shown && flagged.has(a.id)), ...list.filter((a) => rest(a) && /\.url$/i.test(a.id)), ...list.filter((a) => rest(a) && !/\.url$/i.test(a.id)).slice(-12)];
  return `In the room now (names a "show" may use): ${pick.slice(0, 20).map(line).join('; ')}.`;
}

// ---------- landing: the answer in the room, as the agent ----------
async function freeName(ctx, base, ext = 'md') {
  for (let i = 1; ; i++) { const n = `${base}${i > 1 ? `-${i}` : ''}.${ext}`; if (!ctx.artifacts.find(n) && !(await ctx.store.stat(`artifacts/${n}`))) return n; }
}
// 9 Dec: a refusal ("I cannot remove artifacts") and a two-line status each became a new file named from the ask
export const SHORT_MAX = 600; // shorter than this is a chat answer, even for a draft or an edit
const REFUSAL = /\b(i (?:can(?:no|')t|cannot|am (?:un|not )able to|have no way to)|i'm (?:unable|not able)|(?:strictly )?read-only|nothing was (?:removed|changed|written|deleted|done)|not allowed to)\b/i;
export const isRefusal = (text) => text.length < 1500 && REFUSAL.test(text.slice(0, 400));
const YOURS = /\b(?:you(?:'ve)?\s+(?:created|made|wrote|written|did|produced)|your)\b.{0,40}\b(?:artifact|doc|document|file|note|summary|page|highlights?|list|deck|slides?|presentation)\b|\b(?:artifact|doc|document|file|note|summary|page|list|deck|slides?|presentation)\s+(?:that\s+)?you(?:'ve)?\s+(?:just\s+)?(?:created|made|wrote|written|did|produced)\b/i;
/** A follow-up about a doc this agent wrote: the task names it, or says "the artifact you created" (its latest doc). */
export function ownArtifact(ctx, p, t) {
  const mine = (a) => !!a && a.writer === p.id && a.kind !== 'url';
  for (const ref of [t?.context?.artifact, t?.expects?.artifact]) { const a = ref && ctx.artifacts.find(ref); if (mine(a)) return a; }
  if (!YOURS.test(t?.ask || '')) return null;
  return [...ctx.artifacts.list()].reverse().find(mine) || null;
}
/** the doc or page a job revises, as it was when the job started: its answer is about that version, not about whatever
 *  stands there when it lands (Codex review, 15) */
const ownAtStart = (ctx, p, t, pen) => (pen?.own && ctx.artifacts.find(pen.own.id)?.id === pen.own.id ? pen.own : pen?.own ? null : ownArtifact(ctx, p, t));
/** write over it only if it is still that version; else the answer is kept beside it, and the newer one stays */
async function writeOver(ctx, p, name, content, own, reason) {
  if (!own || own.id !== name) return ctx.artifacts.write(name, content, p.id, { reason });
  try { return await ctx.artifacts.write(name, content, p.id, { base: own.version, reason }); } catch (e) {
    if (![409, 423].includes(e.status)) throw e;
    const [, stem, ext] = /^(.*?)\.([^.]+)$/.exec(name) || [null, name, 'md'];
    return { ...(await ctx.artifacts.write(await freeName(ctx, `${stem}-${p.id}`, ext), content, p.id, { reason })), beside: name };
  }
}
const besideNote = (ctx, art) => (art.beside ? `\n\n${art.beside} was changed while I was writing, so that version stays and mine is ${art.id}.` : '');
const firstLine = (body) => (body.split('\n').map((l) => l.replace(/^[#>*\-\s\d.]+/, '').replace(/[*_`]/g, '').trim()).find((l) => l.length > 3) || '');

// 9 Dec: a tour script came back as raw JSON and became a doc titled {"url":"http://localhost:4805... on the stage.
// How much of an answer is code or data: a whole JSON value is all of it; else fenced blocks and code-looking lines.
const CODE_LINE = /^\s*(?:[{}[\]](?:,)?\s*$|"[^"\n]{1,80}"\s*:|<\/?[a-z][\w-]*(?:\s[^>]*)?>|(?:const|let|var|function|import|export|def|class|return|if|for|while|SELECT|INSERT|UPDATE)\b.*[({:;=]|.*[;{]\s*$)/;
export function codeShare(text) {
  const s = String(text || '').trim();
  if (!s) return { share: 0 };
  if (/^[[{]/.test(s)) { try { const v = JSON.parse(s); if (v && typeof v === 'object') return { share: 1, json: true }; } catch { /* not one JSON value */ } }
  let fenced = 0;
  for (const m of s.matchAll(/```[^\n]*\n[\s\S]*?```/g)) fenced += m[0].length;
  const outside = s.replace(/```[^\n]*\n[\s\S]*?```/g, '');
  const lines = outside.split('\n').filter((l) => CODE_LINE.test(l));
  return { share: Math.min(1, (fenced + lines.join('\n').length) / s.length), json: false };
}
export const CODE_MOSTLY = 0.6;
const FILE_ASK = /\b(json|csv|yaml|yml|code|script|config|snippet|query|sql|regex|file|export|schema)\b/i;
// the human asked for a document (a doc may then take the stage); anything else is at most a suggestion
const DOC_ASK = /\b(write|draft|doc|document|memo|summar(?:y|ise|ize)|outline|page|plan|brief|report|one-pager|notes|put (?:it|that|this) (?:up|on (?:the )?(?:stage|screen))|show me)\b/i;
// bench work (B62): the room wrote that ask ("land it as a card, or a doc if appropriate"), the human asked for nothing
// B87 (11 Dec): a deck he asked Alpha for by name was "not asked for": anything he wants made and put in front of him counts
const MADE_ASK = /\b(make|build|create|prepare|put together|draw|design|sketch|give me|get me)\b.{0,60}\b(deck|slides?|presentation|page|table|diagram|map|chart|board|mock-?ups?|prototype|list|picture|image|timeline|comparison)\b/i;
// B261: "propose 6 short names in chat", "post one chat line", "answer in the chat": the answer goes to the chat
const CHAT_ASK = /\b(?:in|to|into|on|via|through)\s+(?:the\s+|our\s+)?chat\b|\bchat\s+(?:line|message|reply|answer)s?\b|\bas\s+(?:a\s+)?chat\b/i;
export const chatAsked = (t) => !!t && !t.context?.bench && [t.ask, t.words].some((s) => CHAT_ASK.test(String(s || ''))); // (bench work is the room's own wording: B62)
export const docAsked = (t) => !t?.context?.bench && (['draft', 'edit'].includes(t?.expects?.kind) || [t?.ask, t?.words].some((s) => DOC_ASK.test(s || '') || MADE_ASK.test(s || '') || deckAsked(s)));

/**
 * A named agent's answer, landed in the room as the agent -> { summary, artifact?, shown?, directives?, problems?, spoken? }.
 * The room block is stripped first (directives.mjs; the caller plays it). A draft or edit, a ---DOC--- part, or a
 * long answer becomes a doc named from its content. An answer that is mostly JSON or code is kept as a file named
 * for the agent, never titled from its first line, and never put on the stage unless a file was asked for (9 Dec).
 * A doc takes the stage only when the human asked for one; otherwise it is a suggestion if it would replace what
 * they are looking at.
 */
export async function landResult(ctx, p, t, result, pen) {
  if (t?.context?.vote) return landBallot(ctx, p, t, result);
  if (t?.context?.panel) return landPanel(ctx, p, t, result);
  const parsed = parseDirectives(result);
  parsed.text = await readableLinks(parsed.text, { ...(ctx.linkFetch ? { fetchImpl: ctx.linkFetch } : {}), ...(ctx.linkLookup ? { lookup: ctx.linkLookup } : {}) }); // B90: an engine's redirect links become the real pages
  noteProblems(ctx, p.id, parsed.problems, { task: t?.id });
  const extra = { ...(parsed.directives ? { directives: parsed.directives } : {}), ...(parsed.problems.length ? { problems: parsed.problems } : {}) };
  // file:// links do not open in the room (and name local paths): keep the name, drop the link
  let text = parsed.text.replace(/\[([^\]]+)\]\(file:\/\/[^)]*\)/g, '$1');
  // (B205: a block with chat lines posts them itself, each its own message: no other line for it, and answer text that
  // only repeats them is not posted a second time)
  const chatLines = parsed.directives?.chat || [];
  if (chatLines.length && repeatsChat(text, chatLines)) text = '';
  // B254: a ballot (the block's "vote"): its text is the voter's reasoning, kept with the ballot and shown with the tally,
  // never posted before it (a blind round); ledger rows alone are the answer too (the table is the room's)
  if (parsed.directives?.vote) { parsed.directives.vote.note = text ? oneLine(stripTags(text), 300) : null; return { summary: '', ...extra }; }
  if (!text && parsed.directives) text = stripTags(spokenLines(parsed.directives).join(' ')) || (chatLines.length || parsed.directives.ledger ? '' : `${p.name} answered on screen.`); // B226: its words, not its audio tags
  // B83: a quick question gets its answer in the chat and aloud; it never grows into a document because it had sources
  if (quickTask(ctx, t) && !DOC_MARK.test(text) && !DECK_MARK.test(text) && !PAGE_MARK.test(text)) return { summary: text.slice(0, 2000), ...extra };
  // B261 (17 Dec, Test 6, 15:42:35 to 16:05:25): asked to answer "in chat", Codex's and Neon's answers became files
  // (my-pick-is-voxraft-short.md, atrium-an-open-sunlit.md, live-real-time.md), and Neon's answer became a second file
  // beside the ledger its own room block wrote (saved-42-scored-names-across.md). An ask that says chat never becomes a
  // file; nor does the text of an answer whose room block already wrote its artifact or its ledger rows: the text is the
  // chat answer, whole (a page, a deck or an explicit ---DOC--- part still are what they say)
  if (!DOC_MARK.test(text) && !DECK_MARK.test(text) && !PAGE_MARK.test(text) && (chatAsked(t) || parsed.directives?.artifact || parsed.directives?.ledger)) return chatWhole(text, extra);
  const asked = docAsked(t);
  // he asked for it (by name, or through the host): it is put in front of him, also when he clicked around meanwhile
  const byHim = asked && (t?.from === ctx.humanId || member(ctx.config, t?.from)?.kind === 'voice');
  const focus = async (name) => {
    if (ctx.view?.get?.()?.stage?.tab === name) return true; // already on the stage: its new version shows there
    const r = await ctx.view?.change({ focus: name }, p.id, { human: false, asked: byHim, suggest: !asked, reason: `${p.name}: ${oneLine(t?.ask || '', 60)}` }).catch(() => null);
    return !!r?.applied;
  };
  const [said, ...pages] = text.split(PAGE_MARK);
  const early = pages.length ? null : await pen?.end().catch(() => null);
  if (early) { // the page came in an earlier message than its last words (it looked something up after writing it): it stays
    const art = await ctx.pages.finish(early, p.id, { reason: `${p.name} answered${t?.id ? ` ${t.id}` : ''}` });
    return { summary: `${text.trim().slice(0, 900) || `${p.name} made a page: ${art.title || early}.`}${besideNote(ctx, art)}`, artifact: art.id, shown: ctx.view?.get?.()?.stage?.tab === art.id, ...extra };
  }
  if (pages.length) { // B99: a page. It may be on the stage already, written as the engine typed it (pages.listen)
    const html = bodyOf(pages.join('\n')).trim(); const live = await pen?.end().catch(() => null); const own = live ? null : ownAtStart(ctx, p, t, pen);
    const name = live || (own && isPage(own.id) ? own.id : await freeName(ctx, fileSlug(pageTitle(html)) || `${p.id}-page`, 'html'));
    const reason = `${p.name} answered${t?.id ? ` ${t.id}` : ''}`;
    const art = live && ctx.pages.draft(name) ? await ctx.pages.finish(name, p.id, { text: `${html}\n`, reason }) : await writeOver(ctx, p, name, `${html}\n`, own, reason);
    const r = live && !art.beside ? { applied: ctx.view?.get?.()?.stage?.tab === name } : { applied: await focus(art.id) };
    return { summary: `${said.trim().slice(0, 900) || `${p.name} made a page: ${art.title || name}.`}${besideNote(ctx, art)}`, artifact: art.id, shown: !!r?.applied, ...extra };
  }
  // B87: slides were asked for (or the agent made some): a deck, never a document about one
  const isDeck = DECK_MARK.test(text);
  if (isDeck || deckAsked(t?.words || t?.ask)) {
    const [lead, ...more] = text.split(isDeck ? DECK_MARK : DOC_MARK);
    const deck = parseDeck(more.join('\n') || (text.length > SHORT_MAX ? text : ''));
    if (deck && (isDeck || deck.slides.length > 1)) return landDeck(ctx, p, t, deck, { lead: more.length ? lead.trim() : '', extra, focus, pen });
  }
  const [head, ...rest] = text.split(DOC_MARK);
  const doc = rest.join('\n').trim();
  const wantsDoc = ['draft', 'edit'].includes(t?.expects?.kind);
  const ask = t?.ask || '';
  const code = codeShare(doc || text);
  const mostlyCode = code.share >= CODE_MOSTLY && (doc || text).length >= 120;
  if (!mostlyCode && !doc && (isRefusal(text) || text.length < SHORT_MAX || (!wantsDoc && text.length <= DOC_MIN))) return { summary: text, ...extra };
  if (mostlyCode) {
    // the data is kept, not shown: a file named for the agent, the words around it (if any) as the answer
    const body = (doc || text).trim();
    const name = await freeName(ctx, `${p.id}-${code.json ? 'data' : 'code'}`, code.json ? 'json' : 'md');
    const content = code.json ? `${body}\n` : `# ${p.name}: code for "${oneLine(ask, 80)}"\n\n${body}\n`;
    const art = await ctx.artifacts.write(name, content, p.id, { reason: `${p.name} answered${t?.id ? ` ${t.id}` : ''} with ${code.json ? 'data' : 'code'}` });
    const fileAsked = FILE_ASK.test(ask) && (wantsDoc || /\b(give|send|make|write|export|generate|produce)\b/i.test(ask));
    const shown = fileAsked ? await focus(name) : false;
    const prose = (doc ? head : text.replace(/```[^\n]*\n[\s\S]*?```/g, '')).split('\n').filter((l) => !CODE_LINE.test(l)).join('\n').trim();
    const lines = body.split('\n').length;
    const id = art.id || art.name || name;
    const summary = prose.length >= 20 && !code.json ? prose.slice(0, 900) : `${p.name} sent ${lines} line${lines === 1 ? '' : 's'} of ${code.json ? 'JSON' : 'code'} instead of words: kept as ${id}${shown ? ', on the stage' : ', not on the stage'}.`;
    return { summary, artifact: id, shown, code: true, spoken: `I've kept that as a file, ${id}, rather than read it out.`, ...extra };
  }
  const body = doc || text;
  const heading = (s) => { const one = oneLine(s, 400); if (one.length <= 80) return one; const cut = one.slice(0, 80); return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).replace(/[,;:]$/, '')} ...`; };
  const title = (body.match(/^#\s+(.+)$/m) || [])[1];
  const own = ownAtStart(ctx, p, t, pen);
  const topic = title || heading(firstLine(body).replace(/[:.]$/, ''));
  const name = own ? own.id : await freeName(ctx, fileSlug(topic) || `${p.id}-answer`);
  const content = `${title ? '' : `# ${topic || `${p.name}'s answer`}\n\n`}_${p.name}, for ${ctx.nameOf(t?.from)}: "${oneLine(ask, 120)}"_\n\n${body}\n`;
  const art = await writeOver(ctx, p, name, content, own, `${p.name} ${own ? 'revised it' : 'answered'}${t?.id ? ` ${t.id}` : ''}`);
  // the chat and the voice get the gist: the part before the doc, else the opening paragraphs (about 500 characters)
  let short = doc ? head.trim() : '';
  if (!short) for (const para of text.split(/\n\s*\n/)) { if (short && short.length + para.length > 520) break; short += `${short ? '\n\n' : ''}${para.trim()}`; }
  short = short.slice(0, 900);
  const id = art.id || art.name || name;
  const shown = await focus(id);
  if (art.beside) short = `${short}${besideNote(ctx, art)}`;
  return { summary: short || `${p.name} wrote ${name}.`, artifact: id, shown, ...extra };
}

// (S18 review P2) a chat answer is posted whole, never cut at 4,000 characters: the card holds the first part, the rest
// follows as chat lines of its own, in order (played with the answer's room block)
export const CHAT_CARD_MAX = 3800; export const CHAT_LINE_MAX = 2000;
function pieces(text, max) {
  const out = []; let rest = String(text || '').trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n', max); if (cut < max / 2) cut = rest.lastIndexOf('\n', max); if (cut < max / 2) cut = rest.lastIndexOf(' ', max); if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
export function chatWhole(text, extra = {}) {
  if (String(text || '').length <= 4000) return { summary: text, ...extra };
  const [first, ...more] = pieces(text, CHAT_CARD_MAX);
  const rest = pieces(more.join('\n\n'), CHAT_LINE_MAX);
  const d = extra.directives || { plan: [], release: false };
  return { summary: first, ...extra, directives: { ...d, chat: [...(d.chat || []), ...rest] } };
}
// S18 review (P1, P2): a ballot (a task of a vote round) fails closed. Its answer must be a room block with a "vote" for
// that round and nothing public beside it (no say, show, chat, highlight, artifact or ledger); its text is the voter's
// reasoning, kept with the ballot for the tally. Anything else is not counted, and nothing of it is shown or posted.
function landBallot(ctx, p, t, result) {
  const round = t.context.vote;
  const parsed = parseDirectives(result);
  const d = parsed.directives; const v = d?.vote;
  const other = !!d && !!(d.plan?.length || d.chat?.length || d.highlight?.length || d.artifact || d.ledger);
  const why = !d ? (parsed.problems.length ? 'its room block was invalid' : 'it answered without a room block') : !v ? 'its room block has no "vote"'
    : v.id && v.id !== round ? `its ballot names ${v.id}, not ${round}` : other ? 'its ballot carried other fields (say, show, chat ...)' : null;
  if (why) {
    ctx.bus.emit(p.id, 'DIRECTIVE', `${p.name}: its ballot for ${round} was not counted: ${why}; nothing of it is shown`, { data: { agent: p.id, vote: round, invalid: true, why, task: t.id } });
    setImmediate(() => { ctx.tasks?.writeFailed?.(t.id, `its ballot for ${round} was not counted: ${why}`)?.catch?.(() => {}); }); // (after its delivery)
    return { summary: '', ballot_invalid: why };
  }
  const note = parsed.text ? oneLine(stripTags(parsed.text), 300) : null;
  return { summary: '', directives: { plan: [], release: d.release, vote: { id: round, scores: v.scores, note, complete: true } } };
}

// B273: a panel pre-read's answer is a prepared point, kept for the seam: its room block's "panel" (and what it shows: a
// board section or a draft artifact, kept sealed with it until it wins), nothing said, posted, drawn or shown now. Anything
// else in it is left out, and an answer with no "panel" keeps no point.
function landPanel(ctx, p, t, result) {
  const parsed = parseDirectives(result);
  const d = parsed.directives;
  if (!d?.panel) {
    ctx.bus.emit(p.id, 'DIRECTIVE', `${p.name}: its panel pre-read answer has no "panel" point${parsed.problems.length ? ` (${oneLine(parsed.problems.join('; '), 200)})` : ''}; nothing kept`, { data: { agent: p.id, panel: t.context.panel, invalid: true, task: t.id } });
    ctx.panel?.noPoint?.(t.id);
    return { summary: '', panel_invalid: true };
  }
  // (review P1) its draft is sealed with the point: drawn or written only if it wins, never before the vote
  const draft = d.section ? { section: d.section } : d.artifact ? { artifact: d.artifact } : null;
  return { summary: '', directives: { plan: [], release: false, panel: { ...d.panel, ...(draft ? { draft } : {}) } } };
}

/** B87: the slides as one html artifact, and the walkthrough that plays them: at once when he asked to have it presented
 *  (or handed the floor for it), else kept ready for his "go ahead" (walkthrough.mjs offer). */
async function landDeck(ctx, p, t, deck, { lead, extra, focus, pen }) {
  // a deck it made before, named in the ask or under the same title, is revised, not doubled
  const deckSlug = `${(fileSlug(deck.title) || p.id).replace(/-deck$/, '')}-deck`; // the name says it is one: the app shows a deck a screen a slide
  const own = ownAtStart(ctx, p, t, pen) || (pen?.own ? null : ctx.artifacts.find(`${deckSlug}.html`));
  const mine = own && own.writer === p.id && /-deck(-\d+)?\.html$/i.test(own.id) ? own : null;
  const put = async (file, base) => ctx.artifacts.write(file, deckHtml(deck, { accent: p.color, by: p.name }), p.id, { title: deck.title, ...(base ? { base } : {}), reason: `${p.name} ${base ? 'revised the deck' : 'made the deck'}${t?.id ? ` ${t.id}` : ''}` });
  const name = mine ? mine.id : await freeName(ctx, deckSlug, 'html');
  // changed by someone while it was being written: that one stays, this one is kept beside it
  const art = await put(name, mine?.version).catch(async (e) => { if (!mine || ![409, 423].includes(e.status)) throw e; return put(await freeName(ctx, deckSlug, 'html')); });
  const id = art.id || art.name || name; const n = deck.slides.length;
  const steps = deckSteps(id, deck); const voiced = steps.some((s) => s.say);
  const { directives: d, ...rest } = extra;
  const now = voiced && !!p.voice && (t?.floor || presentAsked(`${t?.ask || ''} ${t?.words || ''}`));
  const summary = lead.slice(0, 900) || `${deck.title}: ${n} slide${n === 1 ? '' : 's'}.`;
  if (now) return { summary, artifact: id, shown: true, directives: { plan: steps, release: true, pace: 'auto', title: deck.title, asked: true, ...(t?.floor?.stage ? { stage: true } : {}) }, ...rest }; // (B282: set up, never narrated)
  const shown = await focus(id);
  // one line aloud: its own when it wrote one, else that the deck is up and how to start it
  const line = (d && d.plan.find((s) => s.say)?.say) || `${n === 1 ? 'The slide is' : `Your ${n} slides are`} ${shown ? 'up' : 'ready'}.`;
  const offer = voiced && !!p.voice;
  if (offer) ctx.walk?.offer?.(p.id, steps, { title: deck.title, slides: n });
  return { summary, artifact: id, shown, ...rest, directives: { plan: [{ say: offer && !/\b(go ahead|present|walk you|talk you)\b/i.test(line) ? `${line.replace(/\s*$/, '')} Say "go ahead" and I'll take you through ${n === 1 ? 'it' : 'them'}.` : line }], release: true, ...(d?.highlight ? { highlight: d.highlight } : {}) } };
}

/** B65 (10 Dec round 4: "v1-review-ready-for-item-2-the-3-frames-quietly.md"): a file name is a short title, never
 *  a sentence. The doc's own "# Title" (or its first line) gives it: the lead before a colon when it is a short label
 *  ("V1 review (ready for item 2): The 3 frames..." -> v1-review), else its first five words, no parentheses. */
export function fileSlug(topic, maxWords = 5) {
  let t = String(topic || '').replace(/[*_`#]/g, '').trim();
  const lead = t.match(/^([^:]{2,60}):\s*\S/);
  if (lead && lead[1].trim().split(/\s+/).length <= 6) t = lead[1];
  t = t.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  return slugify(t.split(' ').slice(0, maxWords).join(' '), 48);
}

/** B66: a short question said aloud, with the human waiting for the answer, is answered as one: from what the agent knows,
 *  with one lookup at most, on its `quick_model` when it has one. (11 Dec replay: "is 14 days a normal length for a free
 *  trial?" took Neon 51 s: four room files read, two web searches, at its high setting.) Anything that asks for work (a deck, a draft, a review, a
 *  comparison, research) keeps its own model, and so does every task nobody waits for. */
const WORK_ASK = /\b(present|walk|deck|slides?|build|draft|write|design|make|create|prepare|research|review|audit|analy[sz]e|compare|comparison|benchmark|deep|detail(?:ed|s)?|thorough(?:ly)?|report|doc(?:ument)?|list|look(?:ing)? into|dig|investigat\w*|in[- ]depth|sources|overview|landscape|survey)\b/i;
// to plan, or a plan to be made: work. A plan with a price is a thing to ask about ("how much is the monthly plan?")
const PLAN_ASK = /(?:^|[.!?,]\s*|\b(?:please|you|to|let'?s|and|then|help (?:me|us)|should we|can we)\s+)plan\b(?!\s+(?:is|are|was|costs?|price))|\b(?:need|want|have|get|give (?:me|us)|propose|suggest|come up with|put together|work on|start)\s+(?:me |us )?(?:a|an|the|some|our)\s+(?:[\w-]+\s+){0,2}plan\b(?!\s+(?:is|costs?|price))/i;
export function isQuickAsk(said, why = '') {
  const t = String(said || '').trim();
  const work = (s) => WORK_ASK.test(s) || PLAN_ASK.test(s);
  return !!t && t.length <= 200 && !work(t) && !work(String(why || ''));
}
/** the same, for a task: the human said it to this agent, or the host handed over the floor for it, or (B83) the host
 *  passed his question on (ask_agent, handoff): judged on his own words when the room has them, never on how the host put
 *  it. (11 Dec: "what do similar apps charge per month" went to Neon as "Research typical monthly pricing ... with examples
 *  and sources": 106 s instead of about 8.) */
export function quickTask(ctx, task) {
  if (!task || task.private) return false;
  if (task.floor) return isQuickAsk(recentHumanTurns(ctx).at(-1)?.text, task.floor.why);
  if (task.addressed) return isQuickAsk((task.said || []).join(' '));
  if (member(ctx.config, task.from)?.kind !== 'voice' || ['draft', 'edit'].includes(task.expects?.kind)) return false;
  return isQuickAsk(task.words || task.ask);
}
const stemsOf = (s) => new Set((String(s || '').toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []).map((w) => w.slice(0, 5)));
export const WORDS_MS = 45_000;
/** B83: the human's own words behind an ask the host passes on: his latest turns, from the one that shares most words with
 *  the ask up to the last one, and how many they share. null: nothing he said lately is about it (the host asks on its
 *  own account). */
// S23 B314 (11:37:20): "What should the conn.live homepage say?" went to Alpha and Codex with "And then open up a web
// artifact of the con.live website." as the human's words (one word in common, "live"), and Codex opened the page. A screen
// request of his is the host's to do, never an agent's ask: it is not the words behind one.
export function humanWords(ctx, ask) {
  const turns = recentHumanTurns(ctx, { n: 3, ms: WORDS_MS }).filter((t) => !screenOnly(ctx, t.text));
  const want = stemsOf(ask);
  const shared = turns.map((t) => [...stemsOf(t.text)].filter((w) => want.has(w)).length);
  const best = Math.max(0, ...shared);
  return best ? { text: turns.slice(shared.lastIndexOf(best)).map((t) => t.text).join(' '), shared: best } : null;
}
// the job spec for a named agent's turn (tasks and agent.ask both use it)
export function agentJob(ctx, p, { ask, by, task, onDone }) {
  if (String(p.runtime).startsWith('bridge:')) throw err(501, `bridge runtimes are an interface only in v1 (${p.runtime}); see docs/extending.md`);
  // B99: what the engine types after ---PAGE--- goes to the stage as it comes (never for a private ask)
  const mine = ctx.pages && task && ownArtifact(ctx, p, task); const own = mine ? { id: mine.id, version: mine.version, writer: mine.writer } : null; // (a deck is revised only by its writer)
  const pen = ctx.pages && !task?.private && !task?.context?.vote && !task?.context?.panel && !quickTask(ctx, task) ? ctx.pages.listen({ by: p.id, own, named: async (title) => (own && isPage(own.id) ? own.id : freeName(ctx, fileSlug(title) || `${p.id}-page`, 'html')),
    show: (name) => ctx.view?.change({ focus: name }, p.id, { human: false, suggest: !docAsked(task || { ask }), reason: `${p.name}: ${oneLine(task?.title || ask, 60)}` }).catch(() => null) }) : null;
  const done = pen && onDone ? (j, ok) => { if (!ok) void pen.fail(); return onDone(j, ok); } : onDone;
  return {
    ...(pen ? { pen } : {}),
    runtime: p.runtime, model: p.quick_model && quickTask(ctx, task) ? p.quick_model : p.model, tools: p.allowed_tools || ctx.config.brain.allowed_tools, by, agent: p.id, named: true, task: task?.title || ask, ...(task?.title ? { title: task.title } : {}),
    label: `${p.name}: ${oneLine(task?.title || ask, 120)}`, prompt: agentPrompt(ctx, p, ask, by, { task, notes: takeNotes(ctx, p.id) }), memory: ctx.agentMemory?.of(p), taskId: task?.id, onDone: done,
    write: writeRoots(ctx, p), // v1.5: the folders its engine may write in (each write under a lease)
    ...(task?.context?.vote || task?.context?.panel ? { sealed: true } : {}), // (S18 review P1: a ballot's output stays off the feed and the status until the tally; B273: a panel point until its seam)
  };
}
export const namedAgent = (ctx, id) => { const p = member(ctx.config, id); return isNamed(p) ? p : null; };
