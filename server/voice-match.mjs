// B226 voice casting for ANY agent: a director makes rooms with all kinds of agents and roles, so every agent that
// speaks gets a fitting voice from the catalog (server/voices.json), not one of five hand-picked ones.
//
// - Scoring is simple and deterministic: the agent's own words (its voice_hint counts most, then its tts_tag,
//   tts_instructions, role, instructions, name) and, at half weight, the room's (title, playbook, brief.md) become
//   wanted tags by keyword; a voice scores for each wanted tag it has. The human's casting picks are `favorite` (a small lift
//   for everyone, a big one for the agent he picked it for: `cast`).
// - Distinct in a room: no two speakers share a voice, and each new pick is pushed away from the gender, accent and
//   pitch already in the room, so the speakers stay easy to tell apart.
// - Stable: an agent keeps its voice across rooms of the same project (CONN_LIVE_HOME/voice-cast.json, keyed by
//   project: config.project, else the room folder's parent), unless that voice is taken in this room.
// - An explicit `voice` that fits the provider always wins.
// No model call: keywords and tags do this well enough; a typed judgment would only help on persona text that names
// none of the vocabulary below, and voice_hint covers that.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { RUNTIME_DIR, member, loadRole, directorIdOf } from './config.mjs';
import { ttsModelOf, ttsProvider } from './providers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CATALOG = JSON.parse(fs.readFileSync(path.join(HERE, 'voices.json'), 'utf8'));
export const PROVIDERS = ['google', 'elevenlabs'];
const OPENAI_TTS_VOICES = new Set(['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar']);
const ELEVEN_ID = /^[A-Za-z0-9]{20}$/;
/** A configured voice the provider can take as it is. */
export function voiceFits(provider, voice) {
  const v = String(voice || '').trim(); if (!v || v === 'auto') return false;
  if (provider === 'elevenlabs') return ELEVEN_ID.test(v);
  if (provider === 'google') return !ELEVEN_ID.test(v) && !OPENAI_TTS_VOICES.has(v.toLowerCase());
  return OPENAI_TTS_VOICES.has(v.toLowerCase());
}

// keyword -> wanted tags ([field, value, weight]); fields: gender accent age pitch energy warmth pace register role
const RULES = [
  [/narrat|documentar|storytell|\bstory\b|\btales?\b|audiobook/, [['register', 'narrator', 3], ['role', 'narrator', 2], ['role', 'storyteller', 2], ['role', 'documentary', 1], ['pace', 'slow', 1]]],
  [/\bkids?\b|child|children|bedtime|picture book|nursery|fairy/, [['role', 'kids', 3], ['warmth', 'high', 2], ['register', 'playful', 1], ['role', 'storyteller', 1]]],
  [/engineer|\bcode\b|coding|developer|technical|architect|debug|software|codex|\bbugs?\b|pull request|\bpr\b|refactor/, [['register', 'technical', 3], ['role', 'engineer', 2], ['role', 'reviewer', 1], ['role', 'developer', 1]]],
  [/analy|\bdata\b|research|scien|statistic|numbers/, [['role', 'analyst', 2], ['role', 'researcher', 2], ['role', 'scientist', 1], ['register', 'technical', 1]]],
  [/legal|lawyer|counsel|attorney|contract|compliance|regulat|\bjudge\b|litigat|privacy law/, [['role', 'lawyer', 3], ['role', 'compliance', 2], ['role', 'judge', 1], ['register', 'authoritative', 2], ['age', 'older', 1]]],
  [/\bsales\b|\bsell|pitch|closer|account exec|\bsdr\b|prospecting/, [['role', 'sales', 3], ['energy', 'high', 1], ['register', 'conversational', 1]]],
  [/buyer|customer|client|procurement|prospect\b|shopper/, [['role', 'buyer', 2], ['role', 'customer', 2], ['register', 'conversational', 1]]],
  [/skeptic|critic|devil|red team|challeng|push ?back|contrarian|stress.?test/, [['role', 'skeptic', 3], ['role', 'critic', 2], ['register', 'authoritative', 1], ['warmth', 'low', 1]]],
  [/coach|mentor|therap|counsel(l)?or/, [['role', 'coach', 3], ['role', 'mentor', 2], ['warmth', 'high', 2]]],
  [/teach|tutor|explain|educat|lesson|lecture/, [['role', 'teacher', 3], ['role', 'explainer', 1], ['warmth', 'high', 1]]],
  [/\bhost\b|moderat|facilitat|\bchair\b|timekeep|emcee|router/, [['role', 'host', 3], ['role', 'moderator', 2], ['role', 'facilitator', 1], ['pace', 'fast', 1]]],
  [/director|\blead\b|orchestrat|producer/, [['role', 'director', 3]]],
  [/\bideas?\b|brainstorm|creative|marketing|growth|hype|campaign/, [['role', 'ideas', 2], ['role', 'brainstorm', 2], ['role', 'marketer', 1], ['register', 'playful', 1]]],
  [/executive|\bceo\b|\bcfo\b|\bboard\b|finance|pricing|investor|budget/, [['role', 'executive', 2], ['role', 'finance', 2], ['role', 'advisor', 1]]],
  [/villain|antagonist|dragon|monster|witch|pirate/, [['role', 'villain', 3], ['role', 'character', 2]]],
  [/interview|podcast|journalist|reporter|anchor|news/, [['role', 'interviewer', 2], ['role', 'podcaster', 1], ['role', 'reporter', 1]]],
  [/support|help ?desk|onboard|concierge|assistant/, [['role', 'support', 2], ['role', 'assistant', 1], ['warmth', 'high', 1]]],
  [/doctor|clinic|medical|nurse|health/, [['role', 'doctor', 3], ['warmth', 'high', 1]]],
  [/historian|history|lecture/, [['role', 'historian', 2]]],
  [/calm|measured|steady|unhurried|patient|soothing|slow|gentle/, [['energy', 'low', 2], ['pace', 'slow', 1]]],
  [/bright|energetic|excit|upbeat|enthusias|lively|\bfun\b|bubbly|cheer|playful|quirky/, [['energy', 'high', 2], ['register', 'playful', 2], ['pace', 'fast', 1]]],
  [/\bwarm|kind|friendly|empath|comfort|caring|thoughtful/, [['warmth', 'high', 2]]],
  [/\bcold\b|\bdry\b|blunt|terse|no-nonsense|\bfirm\b|stern|serious|direct/, [['warmth', 'low', 1], ['register', 'authoritative', 2]]],
  [/authorit|command|formal|official/, [['register', 'authoritative', 2]]],
  [/precise|crisp|\bclear\b|articulate|concise/, [['register', 'technical', 1], ['pace', 'medium', 1]]],
  [/quick|brisk|fast|snappy|neutral/, [['pace', 'fast', 2]]],
  [/casual|laid.?back|relaxed|chill|peer|conversational/, [['register', 'conversational', 2], ['energy', 'low', 1]]],
  [/british|english accent|\buk\b|london|oxford|scottish/, [['accent', 'british', 3]]],
  [/american|\bus accent|new york|southern/, [['accent', 'american', 2]]],
  [/australian|aussie/, [['accent', 'australian', 3]]],
  [/canadian/, [['accent', 'canadian', 3]]],
  [/indian accent|\bindian\b/, [['accent', 'indian', 3]]],
  [/\bolder\b|\bold\b|senior|elder|grand(pa|ma|father|mother|parent)|\bwise\b|mature|veteran|retired/, [['age', 'older', 2], ['pitch', 'low', 1]]],
  [/\byoung\b|junior|youth|student|teen|intern|kid sister|kid brother/, [['age', 'young', 2]]],
  // whole words: "working", "thinking" and "princess" are not a king or a prince, "daunting" is not an aunt
  [/\bfemale\b|\bwoman\b|\bshe\b|\bher\b|\bgirl\b|\blady\b|grandma|granny|\bnana\b|\baunts?\b|\b(?:grand|god)?mother|\bmom\b|\bqueens?\b|\bprincess/, [['gender', 'female', 3]]],
  [/\bmale\b|\bman\b|\bhe\b|\bhis\b|\bboy\b|grandpa|\b(?:grand|god)?father|\bdad\b|\bkings?\b|\bprinces?\b/, [['gender', 'male', 3]]],
  [/\bdeep\b|bass|baritone|low voice|low-pitched/, [['pitch', 'low', 2]]],
  [/high voice|high-pitched|bright voice/, [['pitch', 'high', 2]]],
];
/** Wanted tags in a text: [field, value, weight][] (a voice's tag scores once per wanted tag) */
export function wantsOf(text, scale = 1) {
  const t = ` ${String(text || '').toLowerCase()} `; const out = [];
  for (const [re, wants] of RULES) if (re.test(t)) for (const [f, v, w] of wants) out.push([f, v, w * scale]);
  return out;
}
// how a matched tag reads in the feed ('' = not worth saying)
const LABEL = { 'warmth:high': 'warm', 'warmth:low': 'cool', 'warmth:medium': '', 'energy:high': 'energetic', 'energy:low': 'calm', 'energy:medium': '', 'pace:slow': 'unhurried', 'pace:fast': 'quick', 'pace:medium': '',
  'pitch:low': 'low voice', 'pitch:high': 'high voice', 'pitch:medium': '', 'age:older': 'older', 'age:young': 'young', 'age:middle': '' };
const has = (voice, f, v) => (f === 'register' ? voice.register.includes(v) : f === 'role' ? voice.roles.includes(v) : voice[f] === v);
const hashOf = (s) => parseInt(crypto.createHash('sha1').update(s).digest('hex').slice(0, 8), 16) / 0xffffffff;

/** What an agent says about itself, with weights: voice_hint first. Known room agents (Claude, Alpha, Codex, Neon, the
 *  host) get their usual role words when they say nothing else. */
const USUAL = { director: 'warm thoughtful director', claude: 'warm thoughtful director', alpha: 'documentary narrator storyteller', codex: 'precise calm engineer code', neon: 'bright energetic ideas', host: 'neutral quick host moderator', conn: 'neutral quick host moderator', voice: 'neutral quick host moderator' };
export function agentText(p, roleText = '') {
  return [
    [p.voice_hint, 3], [p.tts_tag, 2], [p.tts_instructions, 1.5], [p.role === 'host' || p.kind === 'voice' ? 'host moderator' : p.role, 1.5], [roleText, 1],
    [String(p.instructions || '').slice(0, 600), 1.5], [`${p.name || ''} ${p.id || ''}`, 1], [USUAL[String(p.id || '').toLowerCase()] || USUAL[String(p.name || '').toLowerCase()] || '', 1],
  ].filter(([t]) => t);
}
/** Score every catalog voice for one agent -> [{ voice, score, why[] }], best first. `cast`: the provider's picks by
 *  agent (the human's), `taken`: voices already in the room (excluded), `room`: the voices already cast (for contrast). */
export function rank(provider, p, { roleText = '', roomText = '', taken = new Set(), room = [], project = '' } = {}) {
  const voices = CATALOG[provider] || [];
  const wants = [...agentText(p, roleText).flatMap(([t, w]) => wantsOf(t, w)), ...wantsOf(roomText, 0.5)];
  const picked = (CATALOG.cast?.[provider] || {});
  const mine = picked[String(p.id || '').toLowerCase()] || picked[String(p.name || '').toLowerCase()];
  return voices.filter((v) => !taken.has(v.id)).map((v) => {
    let score = 0; const why = new Map();
    for (const [f, val, w] of wants) {
      if (has(v, f, val)) { score += w; const k = LABEL[`${f}:${val}`] ?? val; why.set(k, (why.get(k) || 0) + w); }
      else if (f === 'gender') score -= v.gender === 'neutral' ? w : 2 * w; // a gender asked for is near a must
      else if (f === 'age' && v.age !== 'middle') score -= w; // young asked for, an older voice (or the reverse)
    }
    if (v.favorite) { score += 1.5; why.set('favorite', 1.5); }
    if (mine === v.id) { score += 8; why.set('his pick', 8); }
    for (const o of room) { // contrast with the voices already in the room
      if (o.gender === v.gender) score -= 1.2;
      if (o.accent === v.accent) score -= 0.4;
      if (o.pitch === v.pitch) score -= 0.4;
    }
    score += hashOf(`${project}|${p.id}|${v.id}`) * 0.01; // a stable tie-break
    return { voice: v, score: Math.round(score * 1000) / 1000, why: [...why.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k).filter((k) => k) };
  }).sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------- the room
const STORE = () => path.join(RUNTIME_DIR, 'voice-cast.json');
const plain = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const dict = () => Object.create(null); // no prototype: a project or agent named "__proto__" is only a key
/** voice-cast.json as { project: { provider: { id: { voice, hint? } } } }. Anything malformed is skipped, never thrown:
 *  a bad file must not stop a room from speaking. An entry that is a bare voice id (the first format) is kept. */
function readStore() {
  const out = dict(); let raw;
  try { raw = JSON.parse(fs.readFileSync(STORE(), 'utf8')); } catch { return out; }
  if (!plain(raw)) return out;
  for (const [proj, provs] of Object.entries(raw)) if (plain(provs)) for (const [pv, ids] of Object.entries(provs)) if (plain(ids)) for (const [id, v] of Object.entries(ids)) {
    const e = typeof v === 'string' ? { voice: v } : plain(v) && typeof v.voice === 'string' ? { voice: v.voice, ...(typeof v.hint === 'string' ? { hint: v.hint } : {}) } : null;
    if (e) ((out[proj] ??= dict())[pv] ??= dict())[id] = e;
  }
  return out;
}
/** Write only this room's changes onto the file as it is now (another room may have written since), through a temp
 *  file and a rename, so a crash mid-write never leaves half a file. */
function writeStore(changes) {
  try {
    const s = readStore();
    for (const [proj, pv, id, e] of changes) ((s[proj] ??= dict())[pv] ??= dict())[id] = e;
    fs.mkdirSync(path.dirname(STORE()), { recursive: true });
    const tmp = `${STORE()}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 1)); fs.renameSync(tmp, STORE());
  } catch { /* casting never breaks speech */ }
}
/** What a cast answers to: the agent's voice_hint (a new hint is a new casting, in this room and the next) */
const basisOf = (p) => String(p.voice_hint || '').trim().toLowerCase().replace(/\s+/g, ' ');
export const projectOf = (ctx) => String(ctx.config?.project || (ctx.dir ? path.basename(path.dirname(path.resolve(ctx.dir))) : '') || 'default');
/** Who speaks through TTS: agents with a voice (or a voice_hint) that speak aloud, the director (it always has a voice:
 *  room.say, and the lines of agents with none), and a thin host. */
export function speakersOf(config) {
  const voices = config.participants.filter((p) => p.kind === 'voice'); const h = voices.find((p) => p.role === 'host') || voices[0];
  const d = directorIdOf(config); // as the speech path resolves it: the director, else the first agent (server/index.mjs)
  return config.participants.filter((p) => (p.kind === 'agent' && (p.voice || p.voice_hint || p.id === d) && p.speak_aloud !== false && !p.revoked) || (p === h && config.host?.mode === 'thin'));
}
const roleFile = (ctx, p) => { try { return p.role && !['host', 'director'].includes(p.role) ? loadRole(p.role, ctx.dir).slice(0, 1500) : ''; } catch { return ''; } };
const roomTextOf = (ctx) => { let brief = ''; try { brief = ctx.dir ? fs.readFileSync(path.join(ctx.dir, 'brief.md'), 'utf8').slice(0, 3000) : ''; } catch { /* none */ } return [ctx.config?.title, ctx.config?.playbook, brief].filter(Boolean).join('\n'); };
/** Cast every speaker of the room that has no fitting voice of its own, per provider in use; new assignments go to the
 *  feed ("voice: Codex -> en-us-techagent-4, technical, favorite"). -> ctx.voiceCast (Map `${provider}:${id}` -> pick) */
export function castRoom(ctx, { quiet = false } = {}) {
  const cast = (ctx.voiceCast ??= new Map());
  const speakers = speakersOf(ctx.config);
  const project = projectOf(ctx); const store = readStore(); const changes = [];
  const roomText = roomTextOf(ctx);
  for (const provider of PROVIDERS) {
    const mine = speakers.filter((p) => ttsProvider(ttsModelOf(p.tts_model)) === provider);
    if (!mine.length) continue;
    const byId = new Map(CATALOG[provider].map((v) => [v.id, v]));
    const byLower = new Map(CATALOG[provider].map((v) => [v.id.toLowerCase(), v]));
    const taken = new Set(); const room = [];
    const hold = (raw) => { const id = String(raw).trim(); const v = byId.get(id) || byLower.get(id.toLowerCase()); taken.add(v ? v.id : id); if (v) room.push(v); }; // "Autonoe" and " autonoe " are autonoe, as voiceFits and ttsVoice read them
    for (const p of mine) if (voiceFits(provider, p.voice)) hold(p.voice); // explicit voices first: they always win
    // a cast kept from before, unless its hint changed or an explicit voice (set since) or an earlier cast now has it
    for (const [k, c] of cast) {
      if (!k.startsWith(`${provider}:`)) continue;
      const p = mine.find((x) => `${provider}:${x.id}` === k && !voiceFits(provider, x.voice)); if (!p) continue;
      if (c.hint !== basisOf(p) || taken.has(c.voice)) cast.delete(k); else hold(c.voice);
    }
    // the director first, then the host, then the rest in roster order
    const order = mine.filter((p) => !voiceFits(provider, p.voice) && !cast.has(`${provider}:${p.id}`))
      .sort((a, b) => (a.mode === 'director' ? -1 : b.mode === 'director' ? 1 : a.kind === 'voice' ? -1 : b.kind === 'voice' ? 1 : 0));
    for (const p of order) {
      const basis = basisOf(p); const kept = store[project]?.[provider]?.[p.id];
      const remembered = kept && (kept.hint ?? '') === basis ? kept.voice : undefined; // a new hint: cast afresh (a first-format entry was cast with no hint)
      const ranked = rank(provider, p, { roleText: roleFile(ctx, p), roomText, taken, room, project });
      const pick = remembered && byId.has(remembered) && !taken.has(remembered) ? ranked.find((r) => r.voice.id === remembered) || ranked[0] : ranked[0];
      if (!pick) continue;
      hold(pick.voice.id);
      const why = pick.why.filter((w) => w !== 'his pick').slice(0, 2);
      const entry = { voice: pick.voice.id, name: pick.voice.name, why: [...why, ...(pick.voice.favorite ? ['favorite'] : [])].filter((x, i, a) => a.indexOf(x) === i), remembered: remembered === pick.voice.id, hint: basis };
      cast.set(`${provider}:${p.id}`, entry);
      if (kept?.voice !== pick.voice.id || kept?.hint !== basis) changes.push([project, provider, p.id, { voice: pick.voice.id, hint: basis }]);
      if (!quiet) ctx.bus?.emit?.('system', 'CAST', `voice: ${p.name || p.id} -> ${pick.voice.id}${entry.why.length ? `, ${entry.why.join(', ')}` : ''}`, { data: { agent: p.id, provider, voice: pick.voice.id, name: pick.voice.name, why: entry.why, remembered: entry.remembered } });
    }
  }
  if (changes.length) writeStore(changes);
  return cast;
}
/** The voice a participant speaks in on `model`: its own when it fits, else its cast voice (cast now if new). */
export function castVoiceOf(ctx, p, model) {
  const provider = ttsProvider(model);
  if (voiceFits(provider, p.voice) || !PROVIDERS.includes(provider)) return p.voice;
  const key = `${provider}:${p.id}`;
  if (!ctx.voiceCast?.has(key) && member(ctx.config, p.id)) castRoom(ctx);
  return ctx.voiceCast?.get(key)?.voice || p.voice;
}
