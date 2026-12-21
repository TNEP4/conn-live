// Config schema 1: defaults, the roster, migration of old shapes, validation, precedence
// (defaults -> playbook front matter -> session config.json -> explicit overrides), playbooks, roles, keys.
import './legacy-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ADAPTERS, READ_ONLY_TOOLS, AGENT_MCP } from './runtimes.mjs';
import { geminiVoiceError } from './gemini-live.mjs';
import { resolveKey } from './keys.mjs';

export const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_DIR = path.resolve(SERVER_DIR, '..');
export const PLAYBOOK_DIR = path.join(REPO_DIR, 'playbooks');
export const ROLE_DIR = path.join(REPO_DIR, 'roles');
export const APP_DIST = path.join(REPO_DIR, 'app', 'dist');
export const RUNTIME_DIR = process.env.CONN_LIVE_HOME || legacyHome(os.homedir());

/** The per-user folder (~/.conn-live). A user of the earlier name has ~/.fermi-live: it is moved to the new name once,
 *  and a link is left at the old path so a room or agent started before the upgrade still finds its files. If the move
 *  fails (a permission, another volume), the old folder keeps being used as is. */
export function legacyHome(home) {
  const dir = path.join(home, '.conn-live');
  const old = path.join(home, '.fermi-live');
  try {
    if (fs.existsSync(dir) || !fs.lstatSync(old).isDirectory()) return dir;
  } catch { return dir; } // no old folder
  try { fs.renameSync(old, dir); } catch { return old; }
  try { fs.symlinkSync(dir, old); } catch { /* the move is what matters */ }
  return dir;
}
export const RUNTIMES = Object.keys(ADAPTERS); // the one registry lives in runtimes.mjs
const KINDS = ['human', 'voice', 'agent'];

// v1.4: the voice is called Conn; speech-to-text mishears it, so it answers to these too (a room that names it
// otherwise keeps its own name and gets none of them)
export const CONN_ALIASES = ['Con', 'Khan', 'Kon'];
// B158 (15 Dec 14:59:53, the Alpha room): "Live agent, can you show the agenda again" went to the paused presenter: the
// host's role is a name too, in every room whatever its own name or stored aliases ("the live agent" as well, since a
// name after "the" is read as a common noun)
export const HOST_ALIASES = ['live agent', 'the live agent'];
const withAliases = (have, add) => { const out = [...have]; for (const a of add) if (!out.some((x) => String(x).toLowerCase() === a.toLowerCase())) out.push(a); return out; };

const PARTICIPANT_DEFAULTS = {
  human: { name: 'You' },
  voice: { name: 'Conn', model: 'gpt-realtime-2.1', voice: 'marin', eagerness: 'low' }, // B46: low + 800 ms patience (realtime.mjs PATIENCE_MS)
  agent: { name: 'Agent', runtime: 'claude-code', mode: 'job' },
};

// B265 (17 Dec, Test 6, 15:35): Alpha, the Acme Academy agent, was copied into a naming room because the director
// started from another room's config. A new room asks for its purpose first, and its cast is chosen from it: the brief
// opens with the purpose and a cast section that names each agent and why it is here.
export const PURPOSE_TODO = 'TODO: one line, what this room is for and what it should leave behind';
/** The brief a new room starts from (`conn-live new`): its purpose, then who is cast for it and why */
export function briefTemplate({ title = 'Live session', purpose = '' } = {}) {
  return `# ${title}\n\nPurpose: ${String(purpose || '').trim() || PURPOSE_TODO}\n\nCast (chosen for this purpose and the agenda, never copied from another room: each agent, its part, and why it is here):\n- \n`;
}
/** Does this brief still lack its purpose? (the template's placeholder, or no Purpose line at all) */
export const purposeMissing = (brief) => !/^\s*purpose:\s*\S/im.test(String(brief || '')) || String(brief || '').includes(PURPOSE_TODO);

export function defaults(dir = '') {
  return {
    schema: 1,
    title: dir ? path.basename(dir) : 'Live session',
    playbook: 'interview',
    participants: [
      { id: 'human', kind: 'human', name: 'You' },
      { id: 'voice', kind: 'voice', name: 'Conn', aliases: [...CONN_ALIASES], role: 'host', model: 'gpt-realtime-2.1', voice: 'marin', eagerness: 'low' },
      // B226: OpenAI's gpt-4o-mini-tts shuts down 6 Jan 2027; Gemini 3.8 Flash-Lite TTS won a blind listening test
      { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code',
        voice: 'en-us-elio', tts_model: 'gemini-3.8-flash-lite-tts', speak_aloud: true }, // the casting pick, 17 Dec
    ],
    transcription: { enabled: true, model: 'gpt-transcribe', vocab: [], live_captions: true, captions_model: 'gpt-live-transcribe' },
    search_roots: [],
    memory_roots: [],
    brain: { runtime: 'claude-code', model: 'opus', cwd: '', allowed_tools: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'],
      extra_prompt: '', effort: 'low', timeout_s: 240, mcp_servers: [], read_only_servers: [], permission_mode: 'dontAsk' },
    runtimes_allowed: ['claude-code', 'codex'],
    // v1.3: work rooms never reach Grok; remote agents (other machines) join with a token the human mints
    scope: 'work',
    remote: { enabled: true, runtimes_allowed: ['claude-code', 'codex'], listen: null, port: null, lease_s: 60, claim_timeout_s: 600 },
    research: { provider: 'openai', model: 'gpt-6-luna', verify: true },
    images: { enabled: true, provider: 'auto', openai_model: 'gpt-image-2', gemini_model: 'gemini-3.1-flash-image' },
    illustrate: { enabled: false, model: 'arrow-2' },
    attachments: { read: true, inline: true, inline_max: 180000, agenda: 'auto', model: 'gpt-6-luna' },
    outputs: { notes: 'notes.md' },
    layout: 'talk',
    // B273, B286 (17 Dec): the room's two dials, switchable at any time (room.mode; server/room-mode.mjs). `floor`:
    // "presentation" (the presenter alone, the others quiet unless asked), "panel" (a presentation with vote-picked
    // points at its seams) or "working" (an open session); `recording`: true and nothing interrupts the presenter. Unset:
    // decided from the brief and agenda (an agent presents: presentation; else working), recording off. The old `mode`
    // ("working": panel; "recording": presentation, recording on) is still read. panel: the protocol's knobs (panel.mjs)
    panel: { enabled: true, lead_s: 120, vote_s: 30, arrive_wait_s: 5, top: 2, bar: 7 },
    director_chat_jobs: true,
    room: { ack: true },
    // contract v1.9: budget_min (the session's time budget, minutes; unset = none), nudges (the host says one line at
    // half time, ten minutes left, the wrap-up, the end, an item past its share), speech_guard (B58: room.say speaks up to about 150 words whole; a list, table, link or code goes to the chat and is said as sentences)
    // v1.15: agenda_follow (the agenda keeper rewords, adds, starts or parks items as the room agrees; server/agenda-keeper.mjs),
    // agenda_model (its OpenAI text model), agenda_max (open items it may grow the agenda to)
    meeting: { nudges: true, speech_guard: true, agenda_follow: true, agenda_model: 'gpt-6.1-terra', agenda_max: 5 },
    port: 4477,
    tailnet: { enabled: false, https_port: 443 }, // contract v1.3: serve the room to the tailnet (conn-live start --tailnet)
    // the host voice: conversational (runs the talk) or router (routes by tool calls, at most one short sentence; v1.7),
    // or thin (v1.8: no realtime voice; a transcription-only session finds the turns and a cheap text brain decides).
    // shadow: the thin brain also decides every turn beside Conn, logged only (THIN events), when an OpenAI key exists
    host: { mode: 'conversational', max_output_tokens: null, shadow: true, thin_brain: 'openai1:gpt-6-luna', thin_tier: 'priority', thin_vad: 'semantic_vad' },
  };
}

export const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
export function merge(base, over) {
  if (!isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObj(v) && isObj(base?.[k]) ? merge(base[k], v) : v;
  return out;
}
export const readOpt = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

// Old object roster { human, voice, director } -> schema 1 array (ids kept as the role names so old events resolve)
export function migrate(raw = {}) {
  const c = { ...raw };
  if (isObj(c.participants)) {
    const p = c.participants; const d = defaults().participants;
    c.participants = [
      { ...d[0], ...(p.human || {}) },
      { ...d[1], ...(p.voice || {}) },
      { ...d[2], ...(p.director || {}) },
    ];
  }
  if (c.brain?.runtime === 'claude') c.brain = { ...c.brain, runtime: 'claude-code' };
  c.schema = 1;
  return c;
}

// Fill each participant from its kind's defaults; an old default director keeps its TTS fields
function fillRoster(list) {
  const roster = list.map((p) => {
    const kind = KINDS.includes(p?.kind) ? p.kind : 'agent';
    const base = kind === 'agent' && (p.mode === 'director' || p.role === 'director') ? defaults().participants[2] : PARTICIPANT_DEFAULTS[kind];
    const out = { ...base, ...p, kind };
    if (kind === 'agent' && out.voice_hint && !out.voice) out.voice = 'auto'; // B226: a hint is a voice: the room casts it
    // B236 (17 Dec, Test 5, 13:49:25: "not said aloud: Alpha has no voice of its own here"): every agent that speaks gets a
    // voice; with no voice field the room casts one (server/voices.json, the matcher). Only speak_aloud: false is mute
    // voice: "none" is the explicit way to keep an agent chat-only (its lines go to the chat, it never holds the floor)
    if (kind === 'agent' && String(out.voice || '').toLowerCase() === 'none') { delete out.voice; out.speak_aloud = false; }
    else if (kind === 'agent' && !out.voice && out.speak_aloud !== false && !out.revoked) out.voice = 'auto';
    if (kind === 'voice' && out.name === 'Conn') out.aliases = withAliases(Array.isArray(p.aliases) ? p.aliases : [], CONN_ALIASES); // B158: a stored list keeps Conn's own
    else if (kind === 'voice' && !Array.isArray(p.aliases)) delete out.aliases;
    return out;
  });
  // B158: the host answers to its role ("live agent") too
  const voices = roster.filter((p) => p.kind === 'voice');
  const h = voices.find((p) => p.role === 'host') || voices[0];
  if (h) h.aliases = withAliases(Array.isArray(h.aliases) ? h.aliases : [], HOST_ALIASES);
  return roster;
}

// Every consumed field has a type; booleans must be booleans (a "false" string never enables anything).
const S = 'string'; const B = 'boolean'; const SA = 'string[]';
const TYPES = { schema: 'int', title: S, playbook: S, layout: S, director_chat_jobs: B, port: 'int', search_roots: SA, memory_roots: SA, runtimes_allowed: SA, project: S, tts_pronounce: SA, // project (B226): rooms of one project keep each agent's cast voice; tts_pronounce (B226): "Siobhan=Shivawn", respellings for the voices only
  'room.ack': B, 'room.unmute_by': S, 'meeting.budget_min': 'int', 'meeting.nudges': B, 'meeting.speech_guard': B, 'meeting.agenda_follow': B, 'meeting.agenda_model': S, 'meeting.agenda_max': 'int', // room.unmute_by: v1.10, who may give the human their mic back (server/ui.mjs)
  'transcription.enabled': B, 'transcription.model': S, 'transcription.vocab': SA, 'transcription.live_captions': B, 'transcription.captions_model': S,
  'brain.runtime': S, 'brain.model': S, 'brain.cwd': S, 'brain.allowed_tools': SA, 'brain.extra_prompt': S, 'brain.timeout_s': 'number',
  'brain.permission_mode': S, 'brain.effort': S, 'brain.mcp_servers': 'array', 'brain.read_only_servers': SA,
  'research.provider': S, 'research.model': S, 'research.verify': B,
  'images.enabled': B, 'images.provider': S, 'images.openai_model': S, 'images.gemini_model': S, 'images.quality': S,
  'illustrate.enabled': B, 'illustrate.model': S, 'outputs.notes': S,
  'attachments.read': B, 'attachments.inline': B, 'attachments.inline_max': 'int', 'attachments.agenda': S, 'attachments.model': S,
  scope: S, 'remote.enabled': B, 'remote.runtimes_allowed': SA, 'remote.lease_s': 'number', 'remote.claim_timeout_s': 'number',
  'tailnet.enabled': B, 'tailnet.https_port': 'int', mode: S, floor: S, recording: B, 'panel.enabled': B, 'panel.lead_s': 'number', 'panel.arrive_wait_s': 'number', 'panel.vote_s': 'number', 'panel.top': 'int', 'panel.bar': 'number', 'panel.agents': SA, 'host.mode': S, 'host.shadow': B, 'host.thin_brain': S, 'host.thin_tier': S, 'host.thin_vad': S };
const P_TYPES = { id: S, kind: S, name: S, role: S, model: S, voice: S, eagerness: S, runtime: S, mode: S, speak_aloud: B, tts_model: S,
  tts_instructions: S, tts_tag: S, voice_hint: S, // voice_hint (B226): how its voice should sound ("calm older British narrator"): the room casts one color: S, avatar: S, instructions: S, allowed_tools: SA, aliases: SA, attached: B, paused: B,
  patience_ms: 'int', canvas: S, mic_filter: S, context_tokens: 'int', language: S, turns: S, silence_ms: 'int', effort: S, mcp: SA, fallback_model: S, quick_model: S }; // fallback_model (B40): the model its jobs switch to after a usage or rate limit // quick_model (B66): the model for a short question it answers aloud // effort: how long an agent's engine thinks (low keeps the room fast) // voice: ms the host waits before answering; its conversation budget
const ENUMS = { mode: ['working', 'recording'], floor: ['presentation', 'panel', 'working'], layout: ['talk', 'work', 'focus', 'review'], 'research.provider': ['openai', 'exa'], 'images.provider': ['auto', 'gemini', 'openai'],
  'brain.permission_mode': ['dontAsk', 'default', 'plan'], 'brain.effort': ['low', 'medium', 'high', 'xhigh', 'max'], 'attachments.agenda': ['auto', 'propose', 'off'], scope: ['work', 'personal'], 'host.mode': ['conversational', 'router', 'thin'], 'host.thin_vad': ['semantic_vad', 'server_vad'], 'host.thin_tier': ['priority', 'default'], 'room.unmute_by': ['host', 'agents', 'human'] };
const typeOk = (t, v) => v === undefined || (t === SA ? Array.isArray(v) && v.every((x) => typeof x === 'string') : t === 'array' ? Array.isArray(v)
  : t === 'int' ? Number.isInteger(v) : t === 'number' ? typeof v === 'number' && Number.isFinite(v) : typeof v === t);
const typeName = (t) => (t === SA ? 'an array of strings' : t === 'int' ? 'an integer' : t === 'array' ? 'an array' : `a ${t}`);
const at = (o, k) => k.split('.').reduce((x, p) => (isObj(x) ? x[p] : undefined), o);
const SERVER_NAME = /^[\w.-]{1,64}$/;

// The scope guard (contract v1.3): the owner's standing rule is that work data never goes to Grok
export const GROK = /grok|xai|x\.ai/i;
export const isGrok = (...vals) => vals.some((v) => typeof v === 'string' && GROK.test(v));
export const GROK_REFUSAL = 'This is a work room: Grok is never connected to work data. Use a personal room (scope: "personal").';
export const REMOTE_RUNTIME = /^[a-z0-9][a-z0-9._-]{0,31}$/;
// remote.listen: null (loopback only), "tailscale", or one local IP literal (never a wildcard)
export function listenError(v) {
  if (v === null || v === undefined || v === 'tailscale') return null;
  if (typeof v !== 'string' || !net.isIP(v)) return 'remote.listen must be null, "tailscale" or an IP address of this machine';
  if (/^(0\.0\.0\.0|::|0:0:0:0:0:0:0:0)$/.test(v)) return 'remote.listen must name one interface, not a wildcard (0.0.0.0, ::)';
  return null;
}

// Validation errors as a list of strings (empty = valid)
export function validate(c) {
  const e = [];
  if (c.schema !== 1) e.push('schema must be 1');
  for (const k of ['transcription', 'brain', 'research', 'images', 'illustrate', 'attachments', 'outputs', 'remote', 'tailnet', 'room', 'host']) if (!isObj(c[k])) e.push(`${k} must be an object`);
  const tb = at(c, 'host.thin_brain');
  if (typeof tb === 'string' && !/^(rules\+?|haiku|fake|claude:[\w.-]+|openai1?:[\w.-]+)(@v[12])?$/.test(tb)) e.push('host.thin_brain must be rules, rules+, haiku, claude:<model>, openai:<model> or openai1:<model> (optionally @v1 or @v2)');
  const mo = at(c, 'host.max_output_tokens');
  if (mo !== undefined && mo !== null && !(Number.isInteger(mo) && mo >= 1 && mo <= 4096)) e.push('host.max_output_tokens must be an integer 1-4096 (or null)');
  const hp = at(c, 'tailnet.https_port');
  if (Number.isInteger(hp) && (hp < 1 || hp > 65535)) e.push('tailnet.https_port must be 1-65535');
  for (const [k, t] of Object.entries(TYPES)) if (!typeOk(t, at(c, k))) e.push(`${k} must be ${typeName(t)}`);
  for (const [k, vals] of Object.entries(ENUMS)) if (at(c, k) !== undefined && !vals.includes(at(c, k))) e.push(`${k} must be one of ${vals.join(', ')}`);
  if (at(c, 'transcription.captions_model') === 'gpt-transcribe') e.push('transcription.captions_model gpt-transcribe only transcribes after a turn ends; use gpt-live-transcribe for live captions');
  if (c.brain?.mcp_config !== undefined) e.push('brain.mcp_config is replaced by brain.mcp_servers (server names from your Claude Code config, or full server objects)');
  if (!Array.isArray(c.participants)) e.push('participants must be an array');
  if (e.length) return e;
  const b = c.brain; const ro = b.read_only_servers;
  const ids = new Set();
  for (const p of c.participants) {
    if (!p || typeof p.id !== 'string' || !/^[A-Za-z0-9][\w-]{0,31}$/.test(p.id)) { e.push(`participant id ${JSON.stringify(p?.id)} must be 1-32 letters, digits, _ or -`); continue; }
    for (const [k, t] of Object.entries(P_TYPES)) if (!typeOk(t, p[k])) e.push(`participant "${p.id}" ${k} must be ${typeName(t)}`);
    if (['tool', 'system'].includes(p.id)) e.push(`participant id "${p.id}" is reserved`);
    if (ids.has(p.id)) e.push(`duplicate participant id "${p.id}"`); ids.add(p.id);
    if (typeof p.name !== 'string' || !p.name.trim()) e.push(`participant "${p.id}" needs a name`);
    if (p.kind === 'voice' && p.eagerness !== undefined && !['low', 'medium', 'high', 'auto'].includes(p.eagerness)) e.push(`voice "${p.id}" eagerness must be low, medium, high or auto`);
    if (p.mic_filter !== undefined && !['auto', 'near_field', 'far_field', 'off'].includes(p.mic_filter)) e.push(`voice "${p.id}" mic_filter must be auto, near_field, far_field or off`);
    if (p.kind === 'voice') { const ge = geminiVoiceError(p, p === hostVoice(c.participants)); if (ge) e.push(ge); } // B213
    if (p.kind === 'agent') {
      if (!['director', 'job'].includes(p.mode)) e.push(`agent "${p.id}" mode must be director or job`);
      if (p.runtime === 'remote') e.push(`agent "${p.id}" runtime "remote": remote agents are minted in Settings > Agents (agents.mint), not written in config.json`);
      else if (!RUNTIMES.includes(p.runtime) && !String(p.runtime || '').startsWith('bridge:')) e.push(`agent "${p.id}" runtime "${p.runtime}" is not a registered adapter (${RUNTIMES.join(', ')})`);
      if (c.scope === 'work' && isGrok(p.runtime, p.model)) e.push(`agent "${p.id}": ${GROK_REFUSAL}`);
      if (Array.isArray(p.allowed_tools)) e.push(...toolErrors(p.allowed_tools, `agent "${p.id}" allowed_tools`, ro));
      // v1.13: allowlisted MCP servers only, on an engine whose client gates them (antigravity)
      if (Array.isArray(p.mcp) && p.mcp.length) {
        for (const n of p.mcp) if (!AGENT_MCP[n]) e.push(`agent "${p.id}" mcp: "${n}" is not an allowed MCP server (allowed: ${Object.keys(AGENT_MCP).join(', ')})`);
        if (!ADAPTERS[p.runtime]?.agentMcp) e.push(`agent "${p.id}" mcp: runtime "${p.runtime}" cannot use allowlisted MCP servers (only ${Object.values(ADAPTERS).filter((a) => a.agentMcp).map((a) => a.id).join(', ')})`);
      }
      // v1.5 write grant: { roots: [absolute folders] }; checked against the room's folders when it is used
      if (p.write !== undefined) {
        if (!isObj(p.write) || !Array.isArray(p.write.roots) || !p.write.roots.length || !p.write.roots.every((r) => typeof r === 'string' && path.isAbsolute(r))) e.push(`agent "${p.id}" write must be { roots: [absolute folder paths] }`);
        if (p.mode === 'director') e.push(`agent "${p.id}": the director writes through its own session, not a write grant`);
      }
      if (p.auto_accept !== undefined && (typeof p.auto_accept !== 'boolean' || p.mode !== 'director')) e.push(`agent "${p.id}" auto_accept is a boolean, for the director only`);
    } else if (p.write !== undefined || p.auto_accept !== undefined) e.push(`participant "${p.id}": write and auto_accept are for agents`);
  }
  const of = (k) => c.participants.filter((p) => p.kind === k);
  if (of('human').length !== 1) e.push('the roster needs exactly one human');
  const voices = of('voice');
  if (!voices.length) e.push('the roster needs at least one voice');
  if (voices.filter((v) => v.role === 'host').length > 1) e.push('only one voice can be the host');
  if (of('agent').filter((a) => a.mode === 'director').length > 1) e.push('at most one agent can be the director');
  if (!RUNTIMES.includes(b.runtime)) e.push(`brain.runtime "${b.runtime}" is not a registered adapter`);
  e.push(...toolErrors(b.allowed_tools, 'brain.allowed_tools', ro));
  for (const s of b.mcp_servers) {
    if (typeof s === 'string' ? !SERVER_NAME.test(s) : !(isObj(s) && SERVER_NAME.test(String(s.name)) && (typeof s.command === 'string' || typeof s.url === 'string'))) {
      e.push(`brain.mcp_servers: ${JSON.stringify(s).slice(0, 80)} must be a server name from your Claude Code config, or { name, command | url, ... }`);
    }
  }
  if (ro.some((n) => !SERVER_NAME.test(n))) e.push('brain.read_only_servers must be MCP server names');
  if (!(b.timeout_s >= 1 && b.timeout_s <= 3600)) e.push('brain.timeout_s must be 1..3600');
  if (!(c.port > 0 && c.port < 65536)) e.push('port must be 1..65535');
  if (!(c.attachments.inline_max >= 0 && c.attachments.inline_max <= 2e6)) e.push('attachments.inline_max must be 0..2000000 bytes');
  // the scope guard: a work room cannot list Grok anywhere, locally or remotely
  if (c.scope === 'work') {
    const grok = [...c.runtimes_allowed, b.runtime, ...c.remote.runtimes_allowed].filter((r) => isGrok(r));
    if (grok.length) e.push(`runtimes ${[...new Set(grok)].join(', ')}: ${GROK_REFUSAL}`);
    if (isGrok(b.model)) e.push(`brain.model ${b.model}: ${GROK_REFUSAL}`);
  }
  if (c.remote.runtimes_allowed.some((r) => !REMOTE_RUNTIME.test(r))) e.push('remote.runtimes_allowed entries must be runtime ids (lowercase letters, digits, . _ -)');
  const le = listenError(c.remote.listen); if (le) e.push(le);
  if (c.remote.port !== null && c.remote.port !== undefined && !(Number.isInteger(c.remote.port) && c.remote.port >= 0 && c.remote.port < 65536)) e.push('remote.port must be null or 0..65535');
  if (!(c.remote.lease_s >= 5 && c.remote.lease_s <= 3600)) e.push('remote.lease_s must be 5..3600');
  if (!(c.remote.claim_timeout_s >= 10 && c.remote.claim_timeout_s <= 86400)) e.push('remote.claim_timeout_s must be 10..86400');
  return e;
}
// Jobs are read-only: built-in read tools, MCP tools by full name, or a whole MCP server (mcp__<server>) only when
// brain.read_only_servers lists it (the owner's assertion that every tool on that server is read-only).
function toolErrors(list, label, readOnlyServers = []) {
  const bad = list.filter((t) => !READ_ONLY_TOOLS.includes(t) && !/^mcp__[\w.-]+?__[\w.-]+$/.test(t)
    && !(/^mcp__[\w.-]+$/.test(t) && readOnlyServers.includes(t.slice(5))));
  return bad.length ? [`${label}: ${bad.join(', ')} not allowed (jobs are read-only: ${READ_ONLY_TOOLS.join(', ')}, mcp__server__tool, or mcp__server for a server listed in brain.read_only_servers)`] : [];
}

// Minimal front matter: top-level `key: value` lines only
export function frontmatter(txt) {
  const m = txt.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: txt };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w.-]+):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].replace(/\s+#.*$/, '').replace(/^["']|["']$/g, '').trim();
  }
  return { meta, body: txt.slice(m[0].length) };
}

const findMd = (name, dir, base) => {
  if (!name) return null;
  const n = String(name);
  const cands = path.isAbsolute(n) ? [n] : [path.join(base, n.endsWith('.md') ? n : `${n}.md`), dir && path.resolve(dir, n)].filter(Boolean);
  return cands.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
};
export function loadPlaybook(name, dir) {
  const file = findMd(name, dir, PLAYBOOK_DIR);
  if (!file) return { file: null, meta: {}, body: '' };
  const { meta, body } = frontmatter(readOpt(file));
  return { file, meta, body: body.trim() };
}
// roles/<role>.md in the repo, or a path (absolute or relative to the session)
export const loadRole = (role, dir) => { const f = findMd(role, dir, ROLE_DIR); return f ? frontmatter(readOpt(f)).body.trim() : ''; };

const expand = (dir, r) => path.resolve(dir, String(r).replace(/^~(?=$|[\\/])/, os.homedir()));

// The effective config from config.json's text (read through the store). `overrides` = explicit flags (e.g. { port }).
export function loadConfig(dir, overrides = {}, t = '') {
  let raw;
  try { raw = t.trim() ? JSON.parse(t) : {}; } catch (e) { throw Object.assign(new Error(`config.json is not valid JSON: ${e.message}`), { status: 500 }); }
  return buildConfig(dir, raw, overrides);
}

// raw config object -> the effective config (also used to validate a settings change before it is written)
export function buildConfig(dir, rawIn, overrides = {}) {
  const raw = migrate(rawIn);
  const base = defaults(dir);
  const playbook = loadPlaybook(raw.playbook || base.playbook, dir);
  const pb = {};
  const pbNotes = playbook.meta['outputs.notes'] || playbook.meta.notes;
  if (pbNotes) pb.outputs = { notes: pbNotes };
  // B114: a playbook no longer picks the first layout (four of them said work, so the room opened on the stage): a room
  // starts in talk, unless the human's own config.json sets `layout`
  const config = merge(merge(merge(base, pb), raw), overrides);
  config.participants = fillRoster(Array.isArray(raw.participants) ? raw.participants : base.participants);
  const errors = validate(config);
  if (errors.length) throw Object.assign(new Error(`config.json: ${errors.join('; ')}`), { status: 400, errors });
  if (!config.brain.cwd) config.brain.cwd = dir;
  config.search_roots = config.search_roots.map((r) => expand(dir, r));
  config.memory_roots = config.memory_roots.map((r) => expand(dir, r));
  config.outputs.notes = path.basename(config.outputs.notes || 'notes.md');
  return { config, raw, playbook };
}

// Roster helpers
export const human = (config) => config.participants.find((p) => p.kind === 'human');
export const host = (config) => hostVoice(config.participants);
function hostVoice(list) { const v = (Array.isArray(list) ? list : []).filter((p) => p?.kind === 'voice'); return v.find((p) => p.role === 'host') || v[0]; }
export const director = (config) => config.participants.find((p) => p.kind === 'agent' && p.mode === 'director') || null;
/** Who the CLI/MCP acts for by default (ctx.directorId): the director, else the first roster agent, else null. */
export const directorIdOf = (config) => (director(config) || config.participants.find((p) => p.kind === 'agent'))?.id || null;
export const member = (config, id) => config.participants.find((p) => p.id === id) || null;
export const names = (config) => ({ human: human(config).name, voice: host(config).name, director: director(config)?.name || 'the director' });
// legacy role names ("human" | "voice" | "director") -> participant ids
export function idOf(config, who) {
  if (member(config, who)) return who;
  if (who === 'human') return human(config).id;
  if (who === 'voice') return host(config).id;
  if (who === 'director') return director(config)?.id || null;
  return null;
}

// Other keys (Exa, Quiver, Brandfetch): env first, then the macOS keychain (service name = the env var name, or an alias)
const cache = new Map();
export function secret(envName, aliases = []) {
  if (process.env[envName]) return process.env[envName].trim();
  if (process.env.CONN_LIVE_NO_KEYCHAIN || process.platform !== 'darwin') return null;
  if (cache.has(envName)) return cache.get(envName);
  let v = null;
  for (const svc of [...aliases, envName]) {
    for (const extra of [['-a', os.userInfo().username], []]) {
      try { v = execFileSync('security', ['find-generic-password', '-s', svc, ...extra, '-w'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).toString().trim() || null; } catch { /* next */ }
      if (v) break;
    }
    if (v) break;
  }
  cache.set(envName, v);
  return v;
}
// The three provider keys (docs/keys.md): env first (every variable), then the keychain item conn-live/<provider> that
// `conn-live keys` writes, then the legacy items earlier versions documented (OPENAI_API_KEY / openai-api-key,
// GEMINI_API_KEY / gemini-api-key / GOOGLE_API_KEY, ELEVENLABS_API_KEY / elevenlabs-api-key / XI_API_KEY): server/keys.mjs
export const openaiKey = () => resolveKey('openai').value;
// B213: Gemini (the Gemini Live host voice, Gemini images); B226: ElevenLabs (agent voices on eleven_* models)
export const geminiKey = () => resolveKey('gemini').value;
export const elevenlabsKey = () => resolveKey('elevenlabs').value;
