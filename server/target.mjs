// Which room a director command talks to (dogfood #23). Several rooms can run at once (a real one and a throwaway
// test room); a command must never land in the wrong one silently. The first rule that applies decides, and a rule
// that names a room that is not running is an error, never a fall-through to another room:
//   1. --port / CONN_LIVE_PORT          2. --dir / CONN_LIVE_DIR
//   3. the working directory is inside a live room's session folder (the deepest wins)
//   4. the working directory is bound to a session folder (conn-live use, or set by conn-live start)
//   5. exactly one live room; several or none is an error that says how to choose
// A room is live when its runtime file's pid is alive and GET /api/status on its port answers with the same folder.
import './legacy-env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const fail = (msg) => Object.assign(new Error(msg), { code: 'FERMI_TARGET' });

export const bindingsFile = (runtimeDir) => path.join(runtimeDir, 'bindings.json');
export function readBindings(runtimeDir) {
  try { const b = JSON.parse(fs.readFileSync(bindingsFile(runtimeDir), 'utf8')); return b && typeof b === 'object' && !Array.isArray(b) ? b : {}; } catch { return {}; }
}
export function writeBinding(runtimeDir, cwd, dir) {
  const all = readBindings(runtimeDir);
  if (dir) all[real(cwd)] = { dir: real(dir), at: new Date().toISOString() }; else delete all[real(cwd)];
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  const tmp = `${bindingsFile(runtimeDir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(tmp, bindingsFile(runtimeDir));
}
export const bindingOf = (runtimeDir, cwd) => readBindings(runtimeDir)[real(cwd)] || null;

// every room with a runtime file whose process is alive (not yet probed)
export function listRooms(runtimeDir) {
  let files = [];
  try { files = fs.readdirSync(runtimeDir).filter((f) => /^port-\d+\.json$/.test(f)); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(runtimeDir, f), 'utf8'));
      if (Number.isInteger(r.port) && r.dir && alive(r.pid)) out.push({ port: r.port, dir: real(r.dir), pid: r.pid, token: r.token, started: r.started || null });
    } catch { /* torn or foreign file */ }
  }
  return out.sort((a, b) => String(b.started).localeCompare(String(a.started)));
}

// the room answers on its port and serves the folder its runtime file says (a reused pid or port does not count)
export async function probe(room, timeout = 1500) {
  try {
    const r = await fetch(`http://127.0.0.1:${room.port}/api/status`, { signal: AbortSignal.timeout(timeout) });
    if (!r.ok) return false;
    const d = await r.json();
    return !!d.dir && real(d.dir) === room.dir;
  } catch { return false; }
}

const describe = (r) => `port ${r.port}  ${r.dir}${r.started ? `  (started ${r.started.slice(0, 16).replace('T', ' ')})` : ''}`;
const CHOOSE = 'Choose one: run the command from inside the session folder, pass --dir <session> or --port <n> (or set CONN_LIVE_DIR / CONN_LIVE_PORT), or bind this folder with `conn-live use <session|port>`.';

// -> { port, token, dir, why }; throws (code FERMI_TARGET) with a message that says what to do
export async function resolveTarget({ runtimeDir, cwd = process.cwd(), port, dir, env = process.env, probeFn = probe } = {}) {
  const rooms = listRooms(runtimeDir);
  const live = async (r) => (await probeFn(r)) ? r : null;
  const p = port ?? env.CONN_LIVE_PORT;
  if (p !== undefined && p !== null && p !== '') {
    const n = Number(p);
    if (!Number.isInteger(n) || n <= 0 || n > 65535) throw fail(`not a port: ${p}`);
    const why = port !== undefined && port !== null ? `--port ${n}` : `CONN_LIVE_PORT=${n}`;
    const r = rooms.find((x) => x.port === n);
    if (r && await live(r)) return { port: n, token: r.token || env.CONN_LIVE_TOKEN, dir: r.dir, why };
    // the dev command runs the server in-process and hands the CLI its port and token directly
    if (env.CONN_LIVE_TOKEN && port == null) return { port: n, token: env.CONN_LIVE_TOKEN, dir: null, why };
    throw fail(`No conn-live room is running on port ${n} (${why}).${rooms.length ? ` Running: ${rooms.map(describe).join('; ')}.` : ''}`);
  }
  const d = dir ?? env.CONN_LIVE_DIR;
  if (d) {
    const want = real(d); const why = dir ? `--dir ${d}` : `CONN_LIVE_DIR=${d}`;
    for (const r of rooms.filter((x) => x.dir === want)) if (await live(r)) return { ...r, why };
    throw fail(`No conn-live room is serving ${want} (${why}). Start it with: conn-live start ${want}`);
  }
  const here = real(cwd);
  const containing = rooms.filter((r) => inside(here, r.dir)).sort((a, b) => b.dir.length - a.dir.length);
  for (const r of containing) if (await live(r)) return { ...r, why: `the working directory is inside ${r.dir}` };
  if (containing.length) throw fail(`The room for this folder (${containing[0].dir}, port ${containing[0].port}) is not answering. Not switching to another room on my own. Start it again with \`conn-live start ${containing[0].dir}\`, or pass --dir <session> / --port <n>.`);
  const bound = bindingOf(runtimeDir, here);
  if (bound) {
    for (const r of rooms.filter((x) => x.dir === bound.dir)) if (await live(r)) return { ...r, why: `${here} is bound to ${bound.dir}` };
    const others = [];
    for (const r of rooms) if (await live(r)) others.push(r);
    throw fail(`This folder (${here}) is bound to the room ${bound.dir}, which is not running.${others.length ? ` Not switching to another room on my own (running: ${others.map(describe).join('; ')}).` : ''} Start it again with \`conn-live start ${bound.dir}\`, or switch with \`conn-live use <session|port>\` (\`conn-live use --clear\` removes the binding).`);
  }
  const up = [];
  for (const r of rooms) if (await live(r)) up.push(r);
  if (up.length === 1) return { ...up[0], why: 'the only room running' };
  if (!up.length) throw fail('No conn-live room is running. Start one with: conn-live start <session-dir>');
  throw fail(`${up.length} conn-live rooms are running and nothing says which one you mean:\n${up.map((r) => `  ${describe(r)}`).join('\n')}\n${CHOOSE}`);
}

// B292 (17 Dec, Test 9, 20:20:39): Alpha's "restart from slide 5", meant for Test 8's room, landed in Test 9's room, which
// had just opened on the same port: each CLI call finds its room anew, and the only room running was the new one. An
// attached agent's calls now carry the session they belong to (x-conn-session, the stamp of its session folder), and
// a room refuses a stamp that is not its own (actions.mjs doAction).
/** a room's session stamp: its session folder's, stable across restarts of the same room, different for every room */
export const sessionStamp = (dir) => `s-${crypto.createHash('sha1').update(real(dir)).digest('hex').slice(0, 12)}`;
// B292 review (P1): one folder of pins per agent session, so a second session attaching as the same agent never
// overwrites (and so disables) the first one's pin
const sessionKey = (agentSession) => (agentSession ? crypto.createHash('sha1').update(String(agentSession)).digest('hex').slice(0, 16) : '_none');
const pinDir = (runtimeDir, agentSession) => path.join(runtimeDir, 'agents', sessionKey(agentSession));
const pinFile = (runtimeDir, id, agentSession) => path.join(pinDir(runtimeDir, agentSession), `${String(id).toLowerCase().replace(/[^\w.-]/g, '_').slice(0, 80)}.json`);
const lower = (x) => String(x || '').trim().toLowerCase();
/** The room an agent attached to (`conn-live watch --as <id>`, settings.set attached, --dir or --session): its later
 *  calls carry that room's stamp. Stored under the agent's participant id with every name it answers to (review P2:
 *  `watch --as Alpha` then `do --as fable` is the same agent), per agent session (a Claude Code session id). */
export function pinAgent(runtimeDir, as, { dir = null, session = null, agentSession = null, names = [] } = {}) {
  if (!as || (!dir && !session)) return null;
  const pin = { as: String(as), names: [...new Set([as, ...names].map(lower).filter(Boolean))], dir: dir ? real(dir) : null, session: session || sessionStamp(dir), agent_session: agentSession || null, at: new Date().toISOString() };
  const file = pinFile(runtimeDir, as, agentSession);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // an earlier pin of this session under another of the agent's names goes (one agent, one pin)
    for (const f of fs.readdirSync(path.dirname(file))) {
      const other = path.join(path.dirname(file), f);
      if (other === file || !f.endsWith('.json')) continue;
      try { const p = JSON.parse(fs.readFileSync(other, 'utf8')); if ((p.names || [p.as]).some((n) => pin.names.includes(lower(n)))) fs.rmSync(other, { force: true }); } catch { /* not a pin */ }
    }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(pin, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(tmp, file);
  } catch { /* no pin: the calls go unstamped, as before */ }
  return pin;
}
/** the pin of agent `as` (its id, name or an alias) for this agent session, or null */
export function agentPin(runtimeDir, as, agentSession = null) {
  if (!as) return null;
  const want = lower(as);
  let files = [];
  try { files = fs.readdirSync(pinDir(runtimeDir, agentSession)).filter((f) => f.endsWith('.json')); } catch { return null; }
  for (const f of files) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(pinDir(runtimeDir, agentSession), f), 'utf8'));
      if (p?.session && (p.agent_session || null) === (agentSession || null) && (p.names || [p.as]).map(lower).includes(want)) return p;
    } catch { /* torn or foreign */ }
  }
  return null;
}
/** -> the pin an agent's call carries, or null (no --as, or never attached: unstamped, accepted as before).
 *  An explicit --session, or a folder the CALLER named (--dir / CONN_LIVE_DIR: `explicitDir`, never the CLI's own
 *  cached lookup, review P1), is an attach: it re-pins. `identity(dir, as)` -> { id, names } (the room's roster). */
export function stampFor(runtimeDir, { as, session = null, rt = null, explicitDir = false, agentSession = null, identity = null } = {}) {
  if (!as) return null;
  const who = (dir) => (dir && identity?.(dir, as)) || { id: as, names: [] };
  if (session) { const i = who(rt?.dir); return pinAgent(runtimeDir, i.id, { session, dir: rt?.dir || null, agentSession, names: i.names }); }
  if (explicitDir && rt?.dir) { const i = who(rt.dir); return pinAgent(runtimeDir, i.id, { dir: rt.dir, agentSession, names: i.names }); }
  return agentPin(runtimeDir, as, agentSession);
}
/** B292 review (P2): the pinned folder in a header, ASCII only (a non-Latin-1 folder name made fetch refuse the call) */
export const encodeDir = (dir) => encodeURIComponent(String(dir || ''));
export const decodeDir = (v) => { try { return decodeURIComponent(String(v || '')); } catch { return ''; } };
