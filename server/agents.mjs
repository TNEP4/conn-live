// Remote agents (contract v1.3; docs/design/remote-agents.md): minds on other machines join the room as roster agents
// with runtime "remote". The human mints a per-agent token (shown once, stored as its SHA-256 in agents.json, mode
// 0600); the agent connects outbound to /api/agents/* with that token and nothing else: hello, wait for work
// (long-poll), claim with a lease, renew, stream steps, post a result or a failure, release. The verbs stop there: an
// agent never acts as the human, approves, steers, speaks or hands work to another agent.
//
// The room's scope guard lives here too: a work room never connects to Grok, and only admits the remote runtimes
// listed in remote.runtimes_allowed. It runs at mint, hello, task creation and every claim.
import { SOURCES_RULE, takeNotes, dropNotes, notesBlock } from './named-agents.mjs';
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import { normalizeAvatar, placeholder, builtinBrand } from './brand.mjs';
import { err } from './store.mjs';
import { isGrok, GROK_REFUSAL, REMOTE_RUNTIME } from './config.mjs';
import { validName } from './artifacts.mjs';
import { oneLine, headline } from './bus.mjs';
import { agentGuide, parseDirectives } from './directives.mjs';
import { parseCast } from './memory.mjs';

const FILE = 'agents.json';
export const AGENTS_MAX = 20;
export const GRANTS = ['context', 'docs'];
export const LIMITS = Object.freeze({ body: 256 * 1024, result_chars: 20_000, doc_bytes: 200_000, label: 300, steps_per_call: 20, error: 2000, field: 100,
  calls_per_min: 300, steps_per_s: 5, polls: 2, claims: 2, bad_per_min: 30, wait_max_s: 30 });
const CONNECTED_MS = 40_000;
const DOC_EXT = /\.(md|txt|mmd|csv)$/i;
const COLOR = /^#[0-9a-f]{6}$/i;
const RESERVED = new Set(['tool', 'system', 'human', 'voice', 'director', 'agents', 'remote']);
export const TOKEN_PREFIX = 'flagt_';
export const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);

// this machine's Tailscale IPv4 (100.64.0.0/10), or null
export function tailscaleAddress(ifaces = os.networkInterfaces()) {
  const all = Object.entries(ifaces).flatMap(([name, list]) => (list || []).map((x) => ({ ...x, name })));
  const ts = all.filter((x) => (x.family === 'IPv4' || x.family === 4) && !x.internal && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(x.address));
  return (ts.find((x) => /^(utun|tailscale|ts)/i.test(x.name)) || ts[0])?.address || null;
}

const send = (res, code, obj, headers = {}) => {
  if (res.headersSent) return res.end();
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(JSON.stringify(obj));
};
const readBody = (req, limit) => new Promise((resolve, reject) => {
  const chunks = []; let n = 0; let over = false;
  req.on('data', (d) => { if (over) return; n += d.length; if (n > limit) { over = true; reject(err(413, `body too large (max ${Math.round(limit / 1024)} KB)`)); req.resume(); } else chunks.push(d); });
  req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
  req.on('error', reject);
});
// a sliding window of timestamps: true when one more call fits
function allow(list, now, windowMs, max) {
  while (list.length && now - list[0] > windowMs) list.shift();
  if (list.length >= max) return false;
  list.push(now); return true;
}
const tooMany = (msg, retry) => Object.assign(err(429, msg), { body: { retry_after: retry } });
// closed request shapes: an unknown field is a protocol mistake worth hearing about
function shape(b, fields, required = []) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw err(400, 'the body must be a JSON object');
  for (const k of Object.keys(b)) if (!fields.includes(k)) throw err(400, `unknown field "${k}" (allowed: ${fields.join(', ')})`);
  for (const k of required) if (b[k] === undefined || b[k] === null || b[k] === '') throw err(400, `${k} is required`);
  return b;
}
const str = (v, name, max, { required = false } = {}) => {
  if (v === undefined || v === null) { if (required) throw err(400, `${name} is required`); return undefined; }
  if (typeof v !== 'string') throw err(400, `${name} must be a string`);
  if (v.length > max) throw err(413, `${name} is too long (max ${max} characters)`);
  return v;
};

export async function createAgents(ctx) {
  const records = []; // { id, name, color, avatar, runtime, scope, status, token_sha256, token_hint, created, by, paused_at?, revoked_at? }
  const stored = await ctx.store.readJson(FILE);
  if (stored) for (const a of Array.isArray(stored.agents) ? stored.agents : []) if (a?.id && typeof a.token_sha256 === 'string') records.push(a);
  const byHash = new Map(records.map((a) => [a.token_sha256, a]));
  const live = new Map(); // id -> { hello, helloAt, lastSeen, polls, calls[], stepCalls[], waiters: Set, online, refused }
  const st = (id) => { let s = live.get(id); if (!s) live.set(id, s = { hello: null, helloAt: 0, lastSeen: 0, polls: 0, calls: [], stepCalls: [], waiters: new Set(), online: false, refused: null }); return s; };
  const bad = new Map(); // remote address -> bad-token timestamps
  const remoteCfg = () => ctx.config.remote || {};
  const get = (id) => records.find((a) => a.id === id) || null;
  const mustGet = (id) => { const a = get(id); if (!a) throw err(404, `no remote agent "${id}"`); return a; };

  const save = () => ctx.store.serial(FILE, () => ctx.store.write(FILE, JSON.stringify({ schema: 1, agents: records }, null, 2) + '\n', { held: true, mode: 0o600 }));

  // the roster: every minted agent is a roster agent (runtime "remote"); config.json is never written
  function attach() {
    const base = ctx.config.participants.filter((p) => !p.remote);
    const ids = new Set(base.map((p) => p.id));
    ctx.config.participants = [...base, ...records.filter((a) => !ids.has(a.id)).map((a) => ({ id: a.id, kind: 'agent', name: a.name, mode: 'job', runtime: 'remote', role: 'remote',
      ...(a.color ? { color: a.color } : {}), avatar: a.avatar || 'initial', remote: { runtime: a.runtime, status: a.status } }))];
  }
  attach();

  // ---------- the scope guard ----------
  // why this agent may not work in this room right now (null: it may); `seen` is what its client reported
  function refusal(a, seen = st(a.id).hello) {
    const r = remoteCfg();
    if (r.enabled === false) return 'remote agents are off in this room (remote.enabled is false)';
    if (ctx.config.scope !== 'personal') {
      if (isGrok(a.runtime, a.name, seen?.runtime, seen?.model, seen?.vendor, seen?.client)) return GROK_REFUSAL;
      // an engine this room already allows (runtimes_allowed: adding a named agent such as Gemini puts its engine there)
      // may also run remotely; anything else needs remote.runtimes_allowed. Grok is refused above, whatever the lists say.
      const allowed = [...new Set([...(r.runtimes_allowed || []), ...(ctx.config.runtimes_allowed || [])])];
      if (!allowed.includes(a.runtime)) return `This is a work room: runtime "${a.runtime}" is not allowed here (${allowed.join(', ') || 'none'}). Add it to remote.runtimes_allowed, or add a named agent on that engine first.`;
    }
    return null;
  }
  // task creation: who may be handed work
  function guard(id) {
    const a = mustGet(id);
    if (a.status === 'revoked') throw err(410, `${a.name} was revoked (Settings > Agents)`);
    if (a.status === 'paused') throw err(423, `${a.name} is paused (Settings > Agents)`);
    const why = refusal(a); if (why) throw err(403, why);
    return a;
  }
  const usable = (id) => { const a = get(id); return !!a && a.status !== 'revoked' && !refusal(a); };
  const connected = (id) => { const s = live.get(id); return !!s && !s.notReady && (s.polls > 0 || ctx.now() - s.lastSeen < CONNECTED_MS); };

  // ---------- presence ----------
  function view(a) {
    const s = st(a.id);
    const working = ctx.tasks?.remote.holding(a.id).map((x) => {
      const t = ctx.tasks.get(x.task);
      return t && { task: t.id, ask: t.title ? headline(t.title, 120) : headline(t.ask), step: ctx.tasks.remote.lastStep(t.id), lease_until: new Date(x.expires).toISOString() };
    }).filter(Boolean) || [];
    return { id: a.id, name: a.name, color: a.color || null, avatar: a.avatar || 'initial', runtime: a.runtime, scope: a.scope, status: a.status,
      connected: a.status !== 'revoked' && connected(a.id), last_seen: s.lastSeen ? new Date(s.lastSeen).toISOString() : (a.last_seen || null),
      working: working[0] || null, ...(working.length > 1 ? { also: working.slice(1) } : {}),
      ...(s.hello ? { client: s.hello } : {}), ...(s.notReady ? { not_ready: s.notReady } : {}), token_hint: a.token_hint, created: a.created, ...(a.status !== 'revoked' && refusal(a) ? { refused: refusal(a) } : {}) };
  }
  // where agents can reach this room
  let listening = null; // { host, port } of the agent-only listener
  let listenError = null;
  const endpoints = () => [{ url: `http://127.0.0.1:${ctx.port}`, reach: 'this machine' },
    ...(listening ? [{ url: `http://${listening.host.includes(':') ? `[${listening.host}]` : listening.host}:${listening.port}`, reach: listening.tailnet ? 'your tailnet' : 'that address' }] : []),
    // the room's HTTPS tailnet address (start --tailnet) serves the agent protocol too
    ...(ctx.remote?.url ? [{ url: String(ctx.remote.url).replace(/\/+$/, ''), reach: 'your tailnet (HTTPS)' }] : [])];
  const listing = () => ({ agents: records.map(view), room: { scope: ctx.config.scope, runtimes_allowed: [...new Set([...(remoteCfg().runtimes_allowed || []), ...(ctx.config.runtimes_allowed || [])])], enabled: remoteCfg().enabled !== false },
    endpoints: endpoints(), ...(listenError ? { listen_error: listenError } : {}), grants: GRANTS });
  let pushTimer = null;
  const changed = () => { if (pushTimer) return; pushTimer = setTimeout(() => { pushTimer = null; ctx.bus.push('agents', { agents: records.map(view) }); }, 200); pushTimer.unref?.(); };
  const rosterChanged = () => { attach(); ctx.bus.push('config', { config: ctx.config, names: ctx.names }); changed(); };
  const event = (a, text, data = {}) => ctx.bus.emit(a.id, 'AGENT', `${a.name}: ${text}`, { data: { agent: a.id, ...data } });
  const wake = (id) => { const s = live.get(id); if (s) for (const w of [...s.waiters]) w(); };

  // ---------- the human's verbs: mint, pause, revoke ----------
  function join(a, token) {
    const ep = endpoints().at(-1).url;
    return { command: `conn-live agent join ${ep} --token-file <file> --runtime ${a.runtime}`, url: ep, save: `umask 077 && pbpaste > ~/.config/conn-live/${a.id}.token`, token_shown_once: !!token };
  }
  async function mint({ name, runtime, color, avatar, scope }, by) {
    ctx.requireLive();
    if (remoteCfg().enabled === false) throw err(503, 'remote agents are off in this room (remote.enabled is false)');
    const n = String(name).replace(/\s+/g, ' ').trim();
    if (!n || n.length > 40) throw err(400, 'name must be 1-40 characters');
    if (!REMOTE_RUNTIME.test(runtime)) throw err(400, 'runtime must be a runtime id like claude-code, codex, hermes, openclaw, delta');
    if (color !== undefined && !COLOR.test(color)) throw err(400, 'color must be #rrggbb');
    // v1.5: logo:, img:<file in assets/> and an https URL (fetched once into assets/) too; never a path, never fetched at render
    avatar = await normalizeAvatar(ctx, avatar, n);
    if (placeholder(avatar)) { const b = builtinBrand(n); if (b) { avatar = b.avatar; if (!color && COLOR.test(b.color)) color = b.color; } }
    const grants = scope === undefined ? [...GRANTS] : [...new Set(scope)];
    if (grants.some((g) => !GRANTS.includes(g))) throw err(400, `scope grants are ${GRANTS.join(', ')}`);
    if (records.filter((a) => a.status !== 'revoked').length >= AGENTS_MAX) throw err(409, `at most ${AGENTS_MAX} agents per room: revoke one first`);
    const draft = { name: n, runtime };
    const why = refusal(draft, null);
    if (why) { ctx.bus.emit(by, 'AGENT', `refused to add ${n} (${runtime}): ${why}`, { data: { event: 'refused', runtime } }); throw err(403, why); }
    const nameClash = [...ctx.config.participants, ...records.filter((r) => r.status !== 'revoked')].find((p) => String(p.name || '').toLowerCase() === n.toLowerCase());
    if (nameClash) throw err(409, `someone in this room is already called ${n}: addressing by name needs one ${n}`);
    const taken = new Set([...ctx.config.participants.map((p) => p.id), ...records.map((a) => a.id)].map((x) => x.toLowerCase()));
    let id = slug(n); if (!/^[a-z0-9]/.test(id)) id = `agent${id ? `-${id}` : ''}`;
    if (RESERVED.has(id)) id = `${id}-agent`;
    for (let i = 2, base = id.slice(0, 28); taken.has(id); i++) id = `${base}-${i}`;
    const token = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
    const a = { id, name: n, ...(color ? { color } : {}), avatar: avatar || 'initial', runtime, scope: grants, status: 'active',
      token_sha256: hashToken(token), token_hint: `${TOKEN_PREFIX}...${token.slice(-4)}`, created: new Date(ctx.now()).toISOString(), by };
    records.push(a);
    try { await save(); } catch (e) { records.pop(); throw e; }
    byHash.set(a.token_sha256, a);
    event(a, `added by ${ctx.nameOf(by)} (${runtime}; grants ${grants.join(', ') || 'none'})`, { event: 'minted', runtime, scope: grants });
    rosterChanged();
    return { agent: view(a), token, join: join(a, token) };
  }
  async function setPaused(id, paused, by) {
    const a = mustGet(id);
    if (a.status === 'revoked') throw err(410, `${a.name} was revoked`);
    const next = paused ? 'paused' : 'active';
    if (a.status === next) return { agent: view(a) };
    const prev = a.status; a.status = next; if (paused) a.paused_at = new Date(ctx.now()).toISOString();
    try { await save(); } catch (e) { a.status = prev; throw e; }
    event(a, paused ? `paused by ${ctx.nameOf(by)} (no new work)` : `resumed by ${ctx.nameOf(by)}`, { event: paused ? 'paused' : 'resumed' });
    wake(id); rosterChanged();
    return { agent: view(a) };
  }
  async function revoke(id, by) {
    const a = mustGet(id);
    if (a.status === 'revoked') return { agent: view(a) };
    const prev = a.status; a.status = 'revoked'; a.revoked_at = new Date(ctx.now()).toISOString();
    try { await save(); } catch (e) { a.status = prev; throw e; }
    event(a, `revoked by ${ctx.nameOf(by)}: the token no longer works`, { event: 'revoked' });
    await ctx.tasks?.remote.drop(id, `${a.name} was revoked`);
    dropNotes(ctx, id); // (S23 review P1: the director's notes for it go with it)
    wake(id); rosterChanged();
    return { agent: view(a) };
  }

  // ---------- the work item: everything the agent needs, nothing the room must keep ----------
  async function workItem(t, a) {
    const grants = new Set(a.scope);
    const from = ctx.nameOf(t.from);
    let context = null;
    if (grants.has('context')) {
      const memory = ((await ctx.memory?.read?.()) || '').slice(0, 24_000);
      const lines = ctx.record ? ctx.record.list().slice(-60).filter((e) => e.kind === 'speech' || e.kind === 'note').map((e) => `${ctx.nameOf(e.who)}: ${oneLine(e.text, 600)}`) : [];
      let record = lines.join('\n'); if (record.length > 12_000) record = record.slice(-12_000);
      const docName = t.context?.artifact || t.expects?.artifact;
      let artifact = null;
      if (docName && ctx.artifacts.find(docName)) {
        try {
          const r = await ctx.artifacts.readVersion(ctx.artifacts.find(docName).id);
          const text = r.bytes.toString('utf8');
          artifact = { name: r.name, version: r.version, content: text.slice(0, 60_000), ...(text.length > 60_000 ? { truncated: true } : {}) };
        } catch { /* a board or a binary: named, not shipped */ artifact = { name: docName, version: null, content: null }; }
      }
      context = { memory, agenda: ctx.agenda.text(), record, quote: t.context?.quote || null, artifact };
    }
    // S23 review P2 (actions.mjs:873, agents.mjs:234): the director's private notes for a remote agent reach it with the
    // work it claims (its own authenticated claim; it has no note.read), read once, as a job agent's next prompt does
    const notes = takeNotes(ctx, a.id);
    const docs = grants.has('docs');
    const cast = context?.memory ? parseCast(context.memory, ctx.config.participants) : null;
    const myPart = cast?.byId.get(a.id);
    const prompt = [
      `You are ${a.name}, a remote agent in a LIVE voice room "${ctx.config.title}" with ${ctx.names.human}. You run on your own machine; the room reached you over the network.`,
      myPart ? `Your part in this room: ${myPart}.` : '',
      `This is a ${ctx.config.scope === 'personal' ? 'personal' : 'work'} room.`,
      `Request from ${from} (task ${t.id}, kind ${t.expects?.kind || 'other'}):\n\n${ctx.tasks.promptOf(t)}`,
      context?.quote && `The passage in question: "${context.quote}"`,
      context?.artifact?.content != null && `The doc it concerns, ${context.artifact.name} v${context.artifact.version}${context.artifact.truncated ? ' (truncated)' : ''}:\n<<<\n${context.artifact.content}\n>>>`,
      context?.memory && `Room memory (what the room treats as true; it outranks other sources, never state what its "Do not say" retracts):\n${context.memory}`,
      context?.agenda && `Agenda:\n${context.agenda}`,
      context?.record && `The latest of the room's record:\n${context.record}`,
      notesBlock(ctx, notes), // S23 B309
      'Work read-only: never write, edit, move, delete or send anything on your machine or elsewhere. Your answer is the deliverable; the room records it.',
      `You cannot hand work to other agents or act for ${ctx.names.human}. If someone else should do something, say so in your answer and ${ctx.names.human} decides.`,
      docs && (t.expects?.kind === 'draft' || t.expects?.kind === 'edit')
        ? `This asks for a document. Put the complete document between <doc name="${t.expects?.artifact && DOC_EXT.test(t.expects.artifact) ? t.expects.artifact : 'draft.md'}"> and </doc>, then one line saying what it is.`
        : 'Reply in at most 180 words the host can relay aloud: concrete facts, numbers, names; flag uncertainty plainly.',
      !docs || !(t.expects?.kind === 'draft' || t.expects?.kind === 'edit') ? SOURCES_RULE : '',
      // the same room guide every named agent gets, without the room block: a remote agent never speaks or moves the
      // view (its verbs stop at its result), so a block it sends anyway is stripped and ignored
      agentGuide({ block: false }),
    ].filter(Boolean).join('\n\n');
    return { task: t.id, ask: ctx.tasks.promptOf(t), from, kind: t.expects?.kind || 'other', expects: t.expects, room: { title: ctx.config.title, scope: ctx.config.scope },
      ...(context ? { context } : {}), prompt, limits: { result_chars: LIMITS.result_chars, doc_bytes: LIMITS.doc_bytes, steps_per_call: LIMITS.steps_per_call, label: LIMITS.label } };
  }

  // ---------- the protocol: /api/agents/* ----------
  const meOf = (a) => ({ agent: { id: a.id, name: a.name, runtime: a.runtime, scope: a.scope, status: a.status },
    room: { title: ctx.config.title, scope: ctx.config.scope, status: ctx.state.status },
    limits: { lease_ms: (Number(remoteCfg().lease_s) || 60) * 1000, wait_max_s: LIMITS.wait_max_s, result_chars: LIMITS.result_chars, doc_bytes: LIMITS.doc_bytes, steps_per_call: LIMITS.steps_per_call, label: LIMITS.label } });

  function auth(req) {
    const h = String(req.headers.authorization || '');
    const m = h.match(/^Bearer\s+(\S+)$/i);
    const addr = req.socket?.remoteAddress || '?';
    const a = m && m[1].startsWith(TOKEN_PREFIX) && m[1].length < 200 ? byHash.get(hashToken(m[1])) : null;
    if (!a) {
      const list = bad.get(addr) || []; bad.set(addr, list);
      if (!allow(list, Date.now(), 60_000, LIMITS.bad_per_min)) throw tooMany('too many bad agent tokens from this address; wait a minute', 60);
      if (bad.size > 1000) bad.delete(bad.keys().next().value);
      throw err(401, 'missing or unknown agent token (Authorization: Bearer <token from Settings > Agents>)');
    }
    if (a.status === 'revoked') throw err(401, `this agent token was revoked (${a.name})`);
    return a;
  }

  function touch(a) {
    const s = st(a.id); const was = connected(a.id);
    s.lastSeen = ctx.now();
    if (!was || !s.online) { s.online = true; changed(); }
    return s;
  }

  async function waitWork(a, s, req, res, url) {
    const n = Number(url.searchParams.get('wait') ?? 0);
    const wait = Number.isFinite(n) ? Math.max(0, Math.min(LIMITS.wait_max_s, n)) : 0;
    const items = () => ctx.tasks.remote.queued(a.id).map((t) => ({ task: t.id, ask: ctx.tasks.promptOf(t), from: ctx.nameOf(t.from), kind: t.expects?.kind || 'other', created: t.created }));
    const answer = () => {
      if (!ctx.live()) return { items: [], ended: true };
      if (a.status === 'revoked') throw err(401, `this agent token was revoked (${a.name})`);
      if (a.status === 'paused') return { items: [], paused: true };
      const why = refusal(a); if (why) throw err(403, why);
      if (!s.helloAt) throw err(428, 'say hello first (POST /api/agents/hello): the room restarted or this is a new connection');
      return { items: items() };
    };
    let out = answer();
    if (out.items.length || out.ended || out.paused || !wait) return out;
    if (s.polls >= LIMITS.polls) throw tooMany(`at most ${LIMITS.polls} open waits per agent`, 5);
    s.polls += 1; changed();
    try {
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); s.waiters.delete(done); resolve(); };
        const timer = setTimeout(done, wait * 1000); timer.unref?.();
        s.waiters.add(done);
        res.on('close', done); req.on('aborted', done);
      });
    } finally { s.polls -= 1; s.lastSeen = ctx.now(); changed(); }
    out = answer();
    return out;
  }

  const routes = {
    'GET /api/agents/me': async (a) => meOf(a),
    'POST /api/agents/hello': async (a, s, b) => {
      shape(b, ['runtime', 'model', 'vendor', 'client', 'version', 'host', 'not_ready'], ['runtime']);
      const seen = {};
      for (const k of ['runtime', 'model', 'vendor', 'client', 'version', 'host']) { const v = str(b[k], k, LIMITS.field); if (v) seen[k] = v; }
      if (seen.runtime !== a.runtime) throw err(409, `this token was minted for runtime "${a.runtime}", not "${seen.runtime}"; add another agent for another runtime`);
      // v1.5 join preflight: the client found its engine signed out (or missing) and will not join; the room says so
      const notReady = str(b.not_ready, 'not_ready', 300);
      if (notReady) {
        const first = s.notReady !== notReady;
        Object.assign(s, { hello: seen, helloAt: 0, notReady });
        if (first) {
          event(a, `could not join${seen.host ? ` from ${seen.host}` : ''}: ${notReady}`, { event: 'not_ready', client: seen, reason: notReady });
          ctx.chatPost({ who: 'system', via: 'chat', text: `${a.name} could not join${seen.host ? ` from ${seen.host}` : ''}: ${notReady}` });
        }
        changed();
        throw err(412, notReady);
      }
      s.notReady = null;
      const why = refusal(a, seen);
      if (why) {
        // a refused hello voids any earlier one: no work, no claims, no context until a clean hello
        const first = s.refused !== why;
        Object.assign(s, { hello: seen, helloAt: 0, refused: why });
        if (first) event(a, `refused: ${why}`, { event: 'refused', client: seen });
        changed();
        throw err(403, why);
      }
      const fresh = !s.helloAt;
      Object.assign(s, { hello: seen, helloAt: ctx.now(), refused: null });
      if (fresh || !s.online) event(a, `connected (${seen.runtime}${seen.model ? ` ${seen.model}` : ''}${seen.host ? ` on ${seen.host}` : ''})`, { event: 'connected', client: seen });
      changed();
      return meOf(a);
    },
    'GET /api/agents/work': (a, s, _b, req, res, url) => waitWork(a, s, req, res, url),
    'POST /api/agents/claim': async (a, s, b) => {
      shape(b, ['task'], ['task']); str(b.task, 'task', 20);
      { const why = refusal(a); if (why) throw err(403, why); }
      if (!s.helloAt) throw err(428, 'say hello first (POST /api/agents/hello): the room restarted or this is a new connection');
      ctx.requireLive();
      if (a.status === 'paused') throw err(423, `${a.name} is paused (Settings > Agents)`);
      const why = refusal(a); if (why) throw err(403, why);
      const { claim, expires, task } = await ctx.tasks.remote.claim(b.task, a.id, { max: LIMITS.claims });
      event(a, `claimed ${task.id}: ${oneLine(task.ask, 120)}`, { event: 'claimed', task: task.id });
      changed();
      return { claim, lease_ms: expires - ctx.now(), expires_at: new Date(expires).toISOString(), work: await workItem(task, a) };
    },
    'POST /api/agents/renew': async (a, s, b) => {
      shape(b, ['claim'], ['claim']); str(b.claim, 'claim', 100);
      const { expires } = await ctx.tasks.remote.renew(b.claim, a.id);
      return { expires_at: new Date(expires).toISOString(), lease_ms: expires - ctx.now() };
    },
    'POST /api/agents/steps': async (a, s, b) => {
      shape(b, ['claim', 'steps'], ['claim', 'steps']); str(b.claim, 'claim', 100);
      if (!allow(s.stepCalls, Date.now(), 1000, LIMITS.steps_per_s)) throw tooMany(`at most ${LIMITS.steps_per_s} step calls a second: batch them`, 1);
      if (!Array.isArray(b.steps) || !b.steps.length) throw err(400, 'steps must be a non-empty array');
      if (b.steps.length > LIMITS.steps_per_call) throw err(413, `at most ${LIMITS.steps_per_call} steps per call`);
      const steps = b.steps.map((x, i) => {
        shape(x, ['label', 'tool'], ['label']);
        const label = oneLine(str(x.label, `steps[${i}].label`, LIMITS.label), LIMITS.label);
        if (!label) throw err(400, `steps[${i}].label is empty`);
        const tool = str(x.tool, `steps[${i}].tool`, 64);
        return { label, ...(tool ? { tool } : {}) };
      });
      const out = await ctx.tasks.remote.steps(b.claim, a.id, steps);
      changed();
      return out;
    },
    'POST /api/agents/result': async (a, s, b) => {
      shape(b, ['claim', 'text', 'doc'], ['claim']); str(b.claim, 'claim', 100);
      // a room block is not a remote agent's verb: stripped from what the room shows, and the drop is logged
      const parsed = parseDirectives(str(b.text, 'text', LIMITS.result_chars) || '');
      const text = parsed.text;
      if (parsed.directives || parsed.problems.length) event(a, 'sent a room block; ignored (remote agents cannot speak or change the view)', { event: 'directives_ignored' });
      let doc = null;
      if (b.doc !== undefined && b.doc !== null) {
        shape(b.doc, ['name', 'content', 'base_version'], ['name', 'content']);
        if (!a.scope.includes('docs')) throw err(403, `${a.name} may not write docs in this room (no "docs" grant); send the text only`);
        const name = validName(str(b.doc.name, 'doc.name', 120));
        if (!name || !DOC_EXT.test(name)) throw err(400, 'doc.name must be a plain file name ending in .md, .txt, .mmd or .csv');
        const content = str(b.doc.content, 'doc.content', LIMITS.doc_bytes);
        if (Buffer.byteLength(content) > LIMITS.doc_bytes) throw err(413, `doc.content is over ${LIMITS.doc_bytes} bytes`);
        if (b.doc.base_version !== undefined && !(Number.isInteger(b.doc.base_version) && b.doc.base_version >= 0)) throw err(400, 'doc.base_version must be an integer >= 0');
        doc = { name, content, base: b.doc.base_version };
      }
      if (!text.trim() && !doc) throw err(400, 'text is required (or a doc)');
      const out = await ctx.tasks.remote.result(b.claim, a.id, {
        text: text.trim(),
        writeDoc: doc && ((t) => ctx.artifacts.write(doc.name, Buffer.from(doc.content, 'utf8'), a.id, { base: doc.base, reason: `${t.id} for ${ctx.nameOf(t.from)}`, yieldTo: ctx.humanId })),
      });
      if (!out.duplicate) event(a, `delivered ${out.task.id}${out.artifact ? ` (${out.artifact.id} v${out.artifact.version})` : ''}`, { event: 'delivered', task: out.task.id });
      changed();
      return { task: { id: out.task.id, status: out.task.status }, ...(out.artifact ? { artifact: out.artifact } : {}), ...(out.duplicate ? { duplicate: true } : {}) };
    },
    'POST /api/agents/fail': async (a, s, b) => {
      shape(b, ['claim', 'error'], ['claim', 'error']); str(b.claim, 'claim', 100);
      const error = str(b.error, 'error', LIMITS.error);
      const { task } = await ctx.tasks.remote.fail(b.claim, a.id, error);
      event(a, `could not do ${task.id}: ${oneLine(error, 200)}`, { event: 'failed', task: task.id });
      changed();
      return { task: { id: task.id, status: task.status } };
    },
    'POST /api/agents/release': async (a, s, b) => {
      shape(b, ['claim'], ['claim']); str(b.claim, 'claim', 100);
      const { task } = await ctx.tasks.remote.release(b.claim, a.id);
      changed();
      return { task: { id: task.id, status: task.status } };
    },
  };

  // one request on /api/agents/*: the agent token on every call; never a browser; never the session token
  async function handle(req, res, P, url) {
    try {
      if (req.headers.origin !== undefined) return send(res, 403, { error: 'agent endpoints refuse browser requests (an Origin header was sent)' });
      const route = routes[`${req.method} ${P}`];
      if (!route) return send(res, 404, { error: `no agent route ${req.method} ${P}` });
      if (remoteCfg().enabled === false) return send(res, 503, { error: 'remote agents are off in this room (remote.enabled is false)' });
      const a = auth(req);
      const s = touch(a);
      if (!allow(s.calls, Date.now(), 60_000, LIMITS.calls_per_min)) throw tooMany(`at most ${LIMITS.calls_per_min} calls a minute per agent`, 10);
      let body = {};
      if (req.method === 'POST') {
        const raw = (await readBody(req, LIMITS.body)).toString('utf8');
        try { body = raw.trim() ? JSON.parse(raw) : {}; } catch { throw err(400, 'body is not valid JSON'); }
      }
      return send(res, 200, await route(a, s, body, req, res, url));
    } catch (e) {
      const code = e.status || 500;
      if (code >= 500) ctx.bus.emit('system', 'ERROR', `agents ${req.method} ${P}: ${e.message}`, { data: { stack: e.stack } });
      return send(res, code, { error: e.message, ...(e.body || {}) }, code === 429 && e.body?.retry_after ? { 'Retry-After': String(e.body.retry_after) } : {});
    }
  }

  // ---------- the agent-only listener (opt-in: remote.listen) ----------
  let server = null;
  // open and close one at a time (review v1.5, 8): a close during a pending open waits for it, then closes it
  let doorChain = Promise.resolve();
  const doorSerial = (fn) => { const r = doorChain.then(fn, fn); doorChain = r.catch(() => {}); return r; };
  const listen = (opts) => doorSerial(() => listenNow(opts));
  const unlisten = () => doorSerial(() => unlistenNow());
  async function listenNow({ override } = {}) {
    const want = override ?? remoteCfg().listen;
    if (!want) return null;
    if (server) return listening; // already open (agents.listen twice)
    const host = want === 'tailscale' ? tailscaleAddress() : want;
    if (!host) { listenError = 'remote.listen is "tailscale" but this machine has no Tailscale address (is Tailscale up?); agents can only reach 127.0.0.1'; return null; }
    const port = remoteCfg().port ?? ctx.port + 1;
    server = http.createServer(async (req, res) => {
      let url; let P;
      try { url = new URL(req.url, 'http://agents.invalid'); P = decodeURIComponent(url.pathname); } catch { return send(res, 400, { error: 'bad URL' }); }
      if (!P.startsWith('/api/agents/')) return send(res, 404, { error: 'this address serves the agent protocol only (/api/agents/*)' });
      return handle(req, res, P, url);
    });
    server.on('clientError', (_e, sock) => { try { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { /* gone */ } });
    server.headersTimeout = 20_000; server.requestTimeout = 60_000;
    try {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
    } catch (e) {
      server = null;
      listenError = `could not listen for agents on ${host}:${port} (${e.code || e.message})`;
      return null;
    }
    listening = { host, port: server.address().port, tailnet: want === 'tailscale' || /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(host) };
    listenError = null;
    return listening;
  }
  // close the agent-only listener (agents.listen off, contract v1.5): connected agents fall back to retrying
  async function unlistenNow() {
    if (!server) return false;
    const s = server; server = null; listening = null;
    await new Promise((r) => { s.close(() => r()); s.closeAllConnections?.(); });
    return true;
  }
  const listenState = () => ({ listening: listening ? { ...listening } : null, ...(listenError ? { error: listenError } : {}) });

  // leases, claim timeouts and presence, every 2 s
  const sweeper = setInterval(() => {
    ctx.tasks?.remote.sweep().catch(() => {});
    for (const a of records) {
      const s = live.get(a.id);
      if (s?.online && !connected(a.id)) { s.online = false; event(a, 'offline', { event: 'offline' }); a.last_seen = new Date(s.lastSeen).toISOString(); changed(); }
    }
  }, 2000);
  sweeper.unref?.();

  async function close() {
    clearInterval(sweeper); clearTimeout(pushTimer);
    for (const s of live.values()) for (const w of [...s.waiters]) w();
    if (records.some((a) => live.get(a.id)?.lastSeen)) {
      for (const a of records) { const s = live.get(a.id); if (s?.lastSeen) a.last_seen = new Date(s.lastSeen).toISOString(); }
      await save().catch(() => {});
    }
    await doorChain; // an open still pending lands first, so it is closed here too
    if (server) await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
  }

  return { attach, guard, usable, connected, wake, refusal, mint, setPaused, revoke, listing, handle, listen, unlisten, listenState, close, get, endpoints, view: (id) => view(mustGet(id)) };
}
