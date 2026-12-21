#!/usr/bin/env node
// conn-live: create and run a live room, and drive it as the director (every command goes through the action registry).
import '../server/legacy-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BIN = fs.realpathSync(fileURLToPath(import.meta.url));
const REPO = path.resolve(path.dirname(BIN), '..');
const srv = (m) => import(pathToFileURL(path.join(REPO, 'server', m)).href);

const HELP = `conn-live: a local voice room for you, a realtime voice agent and background agents ("fermi-live" is an alias)

Room
  conn-live new <dir> --purpose "..." [--title t] [--playbook p]
                                                    create a session folder (config.json, brief.md, agenda.md); the
                                                    purpose opens the brief, and the cast is chosen from it (B265)
  conn-live start <dir> [--port n] [--open]         run the server in the foreground
      [--tailnet] [--tailnet-port 443]              also serve it to your tailnet over HTTPS (tailscale serve, never
                                                    funnel), print the URL and a QR code a phone scans to join
      [--agents-listen tailscale|<ip>]              let remote agents reach it (their own listener, agent calls only)
  conn-live reopen <dir>                           reopen an ended session, keeping its history
  conn-live open                                    open the room in the browser
  conn-live dev [dir] [--port n]                    Vite dev server for the UI (starts the server too if dir is given)

Director (actions; --as <agent-id> acts as another roster agent)
  conn-live do <action> '<json>'                    run any action, e.g. conn-live do agenda.add_item '{"text":"Pricing"}'
  conn-live steer "<text>" [now|when_idle|no]       private steering for the voice (default: when_idle for an action, else no = silent context)
  conn-live whisper "<text>"                        silent guidance in the voice's context (newest wins; never speech)
  conn-live hold [seconds]                          a steer is coming: the voice's next reply waits for it (default 3, max 5)
  conn-live quiet [on|off]                          the voice is silent unless named, across turns, until off (default on)
  conn-live memory [<file>|-]                       print the room memory, or replace it from a file / stdin
  conn-live doing <state> ["note"]                  say what you are doing: reading|thinking|writing|delivered|idle|away
  conn-live say [--whole] "<text>"                  speak aloud in the director's own voice (rare: see the skill); about 20 s
  conn-live voices [--provider google|elevenlabs]   the voice catalog the room casts agents from (* = the maintainers' picks)
  conn-live voices match "<role text>"             preview the voices that best fit an agent ("calm older British narrator")
                                                    at most (past that, the whole answer goes to the chat); --whole reads it all
  conn-live chat "<markdown>"                       post in the chat
  conn-live ask [--agent <id>] "<question>"         background job (the director brain, or a roster agent)
  conn-live agents [list]                           named agents and engines (installed, signed in, allowed here)
  conn-live agents add <gemini|hermes|id> [--name N] [--runtime R] [--model M] [--color C] [--alias A] [--mcp exa] [--voice-hint "calm older British narrator"] [--voice V] [--tts-model M]
  conn-live agents remove <id> | forget <id>        remove a named agent; or drop its conversation in this room
  conn-live artifact <file|url> [--open] [--name n]   publish a file or URL as an artifact
  conn-live layout <talk|work|focus|review> | focus <artifact|chat|telemetry|files> [--reason r]
  conn-live research [list | show <id>]             the room's research records
  conn-live status [--as <id>]                      lifecycle, agenda, jobs, last events (JSON); --as: a poll as that agent is a heartbeat
  conn-live feed [-n 40] [-f] [--as <id>] [dir]     the readable event feed; -f --as <id>: a named agent following it is present (heartbeat every 30 s)
  conn-live transcript [-f] [--last N] [--md]        the room record: all speech, chat and actions in one timeline; -f follows it live
  conn-live transcript --chapter 3 | --find <words> [--clean]    one agenda question, or a topic; --clean drops fillers
  conn-live transcript <dir> [--md|--write]         rebuild a session's record offline from its events.jsonl
  conn-live watch [dir] [--all] [--quiet] [--as <id>]
                                                    follow what a director acts on, one line per event; --quiet: the director's
                                                    live view (the human's words, its own tasks, errors, stalls, the end);
                                                    --as <id>: a named agent's live session (heartbeat every 30 s), printing only
                                                    what concerns it (its tasks, chat to it, its floor, its name said, the end);
                                                    --all: every event
  conn-live diagnose [dir] [--json] [--code c1,c2]   the room's known failure shapes, found by code from events.jsonl:
                                                    false-barge, dropped-ask, chime-barge, floor-held, agenda-early,
                                                    repeat-ask, floor-unused, steer-parked (live, the server logs each as a FLAG)
  conn-live drive '<json steps>' [--tab t] [--timeout ms] [--motion none] [--no-settle]
                                                    move the Marver canvas on the stage, no reload (canvas.drive); answers once
                                                    it is on screen (Marver 0.48: once the slide is still), exit 1 when not ok. e.g. '[{"do":"go","label":"6"},{"do":"spotlight","on":"price"}]'
  conn-live drive state                             the canvases the room can drive (canvas.state)
  conn-live actions                                 list every action (name, who, voice tool)

Remote agent (runs on any machine; outbound only; docs/design/remote-agents.md)
  conn-live agent skill [--install <claude-code|codex|antigravity|grok|hermes|all>] [--print]
                                                    the agent guide for an engine's live sessions (skill/agent/)
  conn-live agent join <room-url> --token-file <path> --runtime <claude-code|codex|antigravity|hermes|grok> [--model m] [--cwd dir] [--timeout s]
                                                    join a room as the agent minted in its Settings > Agents and run its tasks

Setup
  conn-live keys                                    add or change API keys in a one-time form in your browser (127.0.0.1,
                                                    write-only); they go to the macOS keychain, never through an agent's chat
  conn-live keys status [--check]                   where each key comes from and its last 4 characters; --check: a live,
                                                    read-only call per key (valid / invalid / no permission)
  conn-live keys set <openai|gemini|elevenlabs>     type one key in your own terminal, hidden (no browser); never on the
                                                    command line
  conn-live keys remove <provider> | migrate        delete a conn-live keychain item; copy legacy keychain items to conn-live
  conn-live doctor [--check]                        preflight: node, keys (source, last 4; --check verifies them), ripgrep,
                                                    runtimes, UI build, agent guardrails
  conn-live mcp [--as <agent-id>]                   stdio MCP server exposing every agent action
  conn-live install                                 link the skill into ~/.claude/skills and the CLI into ~/.local/bin

Which room a director command reaches, in order: --port / $CONN_LIVE_PORT, --dir / $CONN_LIVE_DIR, the session
folder you are in, the room this folder is bound to (conn-live start binds it; conn-live use <dir|port> changes
it), else the only room running. A named room that is not running is an error; it never falls back to another one.
  conn-live use [<dir|port>] [--clear]              show, set or clear the room this folder's director commands reach

History (this machine only, never sent anywhere)
  conn-live history [--last N] [--json]             every call so far: room, topic, the director's Claude Code session,
                                                    minutes, its folder; no room needed
  conn-live history --import <dir> [<dir>...] [--dry-run]
                                                    add the calls of earlier session folders (each folder, or the
                                                    folders inside it); never twice; --dry-run only prints them
  conn-live history --migrate                       bring an older history file to the current shape (true-case
                                                    folder paths as keys), once, with a backup beside it
  conn-live opening [first|returning] ["note"] [--topic t]
                                                    how the host opens this call (before the human joins); no
                                                    arguments: show the plan, the calls before and the last one`;

const BOOL = new Set(['dry-run', 'migrate', 'open', 'all', 'f', 'follow', 'help', 'h', 'json', 'md', 'write', 'clean', 'clear', 'tailnet', 'no-tailnet', 'print', 'whole', 'quiet', 'no-settle', 'check', 'no-open']);
process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); throw e; }); // piped into head
function parse(argv) {
  const pos = []; const fl = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const m = a.match(/^--?([\w-]+)(?:=(.*))?$/);
    if (m && !/^-\d/.test(a)) { if (m[2] !== undefined) fl[m[1]] = m[2]; else if (BOOL.has(m[1])) fl[m[1]] = true; else fl[m[1]] = argv[++i]; } else pos.push(a);
  }
  return { pos, fl };
}
const die = (msg, code = 1) => { console.error(msg); process.exit(code); };
const print = (d) => console.log(JSON.stringify(d, null, 2));

// ---------- the running server ----------
// Which room: server/target.mjs (never "the most recently started server"; dogfood #23). Once a command has found
// its room, later lookups in the same process (a follower reconnecting) stay with that room's folder.
let pinned = null;
async function runtimeInfo(fl) {
  const { RUNTIME_DIR } = await srv('config.mjs');
  const { resolveTarget } = await srv('target.mjs');
  pinned = pinned?.dir ? await resolveTarget({ runtimeDir: RUNTIME_DIR, dir: pinned.dir, env: {} })
    : pinned ? await resolveTarget({ runtimeDir: RUNTIME_DIR, env: { ...process.env, CONN_LIVE_PORT: String(pinned.port) } })
      : await resolveTarget({ runtimeDir: RUNTIME_DIR, port: fl.port, dir: fl.dir, cwd: process.cwd() });
  return pinned;
}
const target = async (fl) => { try { return await runtimeInfo(fl); } catch (e) { return die(e.message); } };
// B292: an attached agent's call carries the session it belongs to: the room it attached to (`watch --as`, --dir or
// --session), never just the room on the port now. A room refuses a stamp that is not its own (409, it says how to attach)
// review P2: the agent's id and every name it answers to, from that room's roster (pins are found by any of them)
async function identityIn(dir, as) {
  try {
    const { loadConfig } = await srv('config.mjs'); const { resolveAs } = await srv('watch-filter.mjs');
    const config = loadConfig(dir, {}, fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).config;
    const id = resolveAs({ ...config, participants: config.participants || [] }, as);
    const p = (config.participants || []).find((x) => x.id === id);
    return p ? { id: p.id, names: [p.id, p.name, ...(p.aliases || [])].filter(Boolean) } : { id: as, names: [] };
  } catch { return { id: as, names: [] }; }
}
async function pinHere(dir, as) {
  const { RUNTIME_DIR } = await srv('config.mjs'); const { pinAgent } = await srv('target.mjs');
  const i = await identityIn(dir, as);
  return pinAgent(RUNTIME_DIR, i.id, { dir, agentSession: process.env.CLAUDE_CODE_SESSION_ID || null, names: i.names });
}
async function stampHeaders(fl, rt) {
  const as = asOf(fl);
  if (!as) return {};
  const { RUNTIME_DIR } = await srv('config.mjs');
  const { stampFor, encodeDir } = await srv('target.mjs');
  // review P1: only a folder the caller named attaches (never runtimeInfo's own cached --dir lookup)
  const explicitDir = !!(fl.dir || process.env.CONN_LIVE_DIR);
  const ident = rt?.dir ? await identityIn(rt.dir, as) : null;
  const pin = stampFor(RUNTIME_DIR, { as, session: fl.session || process.env.CONN_LIVE_SESSION || null, rt, explicitDir, agentSession: process.env.CLAUDE_CODE_SESSION_ID || null, identity: () => ident });
  return pin ? { 'x-conn-session': pin.session, ...(pin.dir ? { 'x-conn-session-dir': encodeDir(pin.dir) } : {}) } : {};
}
async function api(fl, method, p, body) {
  const rt = await target(fl);
  const base = `http://127.0.0.1:${rt.port}`;
  let r;
  try {
    r = await fetch(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(rt.token ? { 'x-conn-token': rt.token } : {}), ...(method === 'POST' ? await stampHeaders(fl, rt) : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch { die(`The conn-live room at ${base} (${rt.dir || 'unknown folder'}) stopped answering. Start it again with: conn-live start ${rt.dir || '<session-dir>'}`); }
  const txt = await r.text();
  let d; try { d = JSON.parse(txt); } catch { d = { raw: txt }; }
  if (!r.ok) die(`error ${r.status}: ${d.error || txt}`);
  return d;
}
// B292: marking yourself attached (voice.md, step 2) is attaching to the room it reaches: the pin moves there first
const attachesSelf = (name, args, ids) => name === 'settings.set' && (args?.patch?.participants || []).some((x) => x?.attached === true && ids.includes(String(x.id || '').toLowerCase()));
async function act(fl, name, args = {}) {
  if (name === 'settings.set' && asOf(fl)) {
    const rt = await target(fl);
    const i = rt.dir ? await identityIn(rt.dir, asOf(fl)) : null;
    if (i && attachesSelf(name, args, [i.id, String(asOf(fl))].map((x) => x.toLowerCase()))) await pinHere(rt.dir, asOf(fl));
  }
  return api(fl, 'POST', `/api/do/${name}`, { args, ...(fl.as ? { by: fl.as } : {}), ...(fl.reason && !args.reason ? { reason: fl.reason } : {}) });
}

async function sessionDir(pos, fl) {
  if (pos[0]) return path.resolve(pos[0]);
  if (fl.dir) return path.resolve(fl.dir);
  const rt = await target(fl);
  if (rt.dir) return rt.dir;
  try { const r = await fetch(`http://127.0.0.1:${rt.port}/api/status`); if (r.ok) return (await r.json()).dir; } catch { /* none */ }
  return die('Which session? Pass the session folder, or start the server first.');
}
function openUrl(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
}
// B38: a session that follows the room says it is here every 30 s (director.ping as it: the director's own ping marks
// it watching; any other agent's marks its live session as present). A server restart in between is fine: each ping
// looks the room up again (a new token), and the next one lands.
const asOf = (fl) => fl.as || process.env.CONN_LIVE_AS || null;
function heartbeat(fl, { director = false } = {}) {
  const as = asOf(fl);
  if (!as && !director) return;
  const ping = async () => {
    try {
      const rt = await runtimeInfo(fl);
      await fetch(`http://127.0.0.1:${rt.port}/api/do/director.ping`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(rt.token ? { 'x-conn-token': rt.token } : {}) }, body: JSON.stringify({ args: { watch: true, ...(!as && process.env.CLAUDE_CODE_SESSION_ID ? { session: process.env.CLAUDE_CODE_SESSION_ID } : {}) }, ...(as ? { by: as } : {}) }), signal: AbortSignal.timeout(3000) }); // B117: the director's session id names it in the local history
    } catch { /* the server is not up yet; the next ping will tell it */ }
  };
  ping(); setInterval(ping, 30000).unref?.();
}
// one bounded polling tail (no fs.watch)
function tail(file, onLine, fromEnd = true) {
  let pos = 0; let buf = '';
  try { pos = fromEnd ? fs.statSync(file).size : 0; } catch { pos = 0; }
  setInterval(() => {
    let st; try { st = fs.statSync(file); } catch { return; }
    if (st.size < pos) pos = 0;
    if (st.size === pos) return;
    const len = Math.min(st.size - pos, 4 << 20);
    const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(len);
    fs.readSync(fd, b, 0, len, pos); fs.closeSync(fd);
    pos += len; buf += b.toString('utf8');
    let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line) onLine(line); }
  }, 250);
}

// conn-live start binds the folder it was started from, unless that folder is already bound to another room
// that is still running (a throwaway test room never steals the real room's director)
async function bindOnStart(dir) {
  try {
    const { RUNTIME_DIR } = await srv('config.mjs');
    const { bindingOf, writeBinding, listRooms, probe } = await srv('target.mjs');
    const cwd = process.cwd(); const b = bindingOf(RUNTIME_DIR, cwd); const me = fs.realpathSync(dir);
    let other = null;
    if (b && b.dir !== me) for (const r of listRooms(RUNTIME_DIR)) if (r.dir === b.dir && await probe(r)) other = r;
    if (other) { console.log(`  director commands from ${cwd} still go to ${other.dir} (port ${other.port}); target this room with --dir ${me}, or: conn-live use ${me}`); return; }
    writeBinding(RUNTIME_DIR, cwd, me);
    console.log(`  director  commands from ${cwd} go to this room`);
  } catch (e) { console.error(`warning: could not bind ${process.cwd()} to the room (${e.message}); director commands need --dir or --port`); }
}

// B170: after the room is up, each attached named agent and whether its live session is here yet; a line again when one
// arrives (for 10 minutes), so the director pings the ones that are not before telling the human the room is ready
async function attachedBanner(ctx) {
  const { attachedPresence } = await srv('presence.mjs');
  const now = attachedPresence(ctx);
  const ids = Object.keys(now);
  if (!ids.length) return;
  const name = (id) => ctx.nameOf?.(id) || id;
  for (const id of ids) console.log(`  attached ${name(id)} (${id}): ${now[id] === 'here' ? 'here' : `not yet (its session should run: conn-live watch --as ${id} --port ${ctx.port})`}`);
  const waiting = new Set(ids.filter((id) => now[id] !== 'here'));
  if (!waiting.size) return;
  const t0 = Date.now();
  const timer = setInterval(() => {
    let p; try { p = attachedPresence(ctx); } catch { return; }
    for (const id of [...waiting]) if (p[id] === 'here') { waiting.delete(id); console.log(`  attached ${name(id)} (${id}): here`); }
    if (!waiting.size || Date.now() - t0 > 10 * 60e3) clearInterval(timer);
  }, 2000);
  timer.unref?.();
}

const [cmd, ...rest] = process.argv.slice(2);
const { pos, fl } = parse(rest);

const commands = {
  async new() {
    if (!pos[0]) die('usage: conn-live new <dir> --purpose "what this room is for" [--title t] [--playbook p]');
    const { defaults, loadPlaybook, briefTemplate } = await srv('config.mjs');
    const dir = path.resolve(pos[0]);
    fs.mkdirSync(dir, { recursive: true });
    const done = []; const cfgFile = path.join(dir, 'config.json');
    if (fs.existsSync(cfgFile)) done.push(`kept     ${cfgFile} (already exists)`);
    else {
      const d = defaults(dir);
      const cfg = { schema: 1, title: fl.title || d.title, ...(fl.purpose ? { purpose: String(fl.purpose).trim() } : {}), playbook: fl.playbook || d.playbook, participants: d.participants, search_roots: [], brain: { runtime: 'claude-code', model: 'opus' } };
      if (!loadPlaybook(cfg.playbook, dir).file) console.error(`warning: playbook "${cfg.playbook}" not found in ${path.join(REPO, 'playbooks')}; using the core persona only`);
      fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n');
      done.push(`created  ${cfgFile}`);
    }
    const title = fl.title || path.basename(dir);
    for (const f of ['brief.md', 'agenda.md']) { const p = path.join(dir, f); if (fs.existsSync(p)) done.push(`kept     ${p}`); else { fs.writeFileSync(p, f === 'brief.md' ? briefTemplate({ title, purpose: fl.purpose }) : ''); done.push(`created  ${p}`); } }
    console.log(done.join('\n'));
    if (!fl.purpose) console.log('\nPurpose: not given. What is this room for, and what should it leave behind? Write it on the Purpose line of brief.md before anything else: the cast and the agenda come from it (B265).');
    console.log(`\nNext: cast the room for its purpose (each agent and why it is here; never copy another room's roster), write the rest of brief.md (what the voice agent should know), agenda.md ("1. ..." per line, optional),\nset search_roots in config.json if it should search your files, then: conn-live start ${dir}`);
  },
  async start() {
    if (!pos[0]) die('usage: conn-live start <dir> [--port n] [--open] [--tailnet] [--tailnet-port 443]');
    const { runForeground } = await srv('index.mjs');
    if (fl['tailnet-port'] !== undefined && !/^\d+$/.test(String(fl['tailnet-port']))) die('--tailnet-port takes a port number, e.g. --tailnet-port 8443');
    // --tailnet (or config.json tailnet.enabled) serves the room to the tailnet; --no-tailnet keeps it on this machine
    const tailnet = fl['no-tailnet'] ? false : fl.tailnet || fl['tailnet-port'] !== undefined ? { ...(fl['tailnet-port'] !== undefined ? { https_port: Number(fl['tailnet-port']) } : {}) } : undefined;
    const s = await runForeground({ dir: pos[0], port: fl.port, tailnet, ...(fl['agents-listen'] ? { agentsListen: fl['agents-listen'] } : {}) }).catch((e) => die(e.message));
    if (!s.ctx.live()) console.log(`This room has ended. Reopen it with: conn-live reopen ${JSON.stringify(s.ctx.dir)}`);
    await bindOnStart(s.ctx.dir);
    await attachedBanner(s.ctx);
    if (fl.open) openUrl(`http://localhost:${s.ctx.port}`);
  },
  async reopen() {
    if (!pos[0]) die('usage: conn-live reopen <session-folder>');
    const dir = fs.realpathSync(pos[0]);
    if (!fs.existsSync(path.join(dir, 'config.json'))) die(`${dir} is not a session folder (no config.json)`);
    const { RUNTIME_DIR, director, human } = await srv('config.mjs');
    const { resolveTarget } = await srv('target.mjs');
    // The positional folder is authoritative, even if this shell is bound to another room.
    try { pinned = await resolveTarget({ runtimeDir: RUNTIME_DIR, dir, env: {} }); } catch { pinned = null; }
    if (pinned) return print(await act({}, 'room.reopen'));
    const { createSession } = await srv('session.mjs');
    const { reopenRoom } = await srv('reopen.mjs');
    const ctx = await createSession(dir); // refuses a live folder lock, including an unreachable server
    try { print(await reopenRoom(ctx, director(ctx.config)?.id || human(ctx.config).id)); }
    finally { await ctx.record.flush(); await ctx.store.flush(); ctx.store.unlock(); }
  },
  // which room director commands from this folder reach, and binding it
  async use() {
    const { RUNTIME_DIR } = await srv('config.mjs');
    const { writeBinding, listRooms, probe } = await srv('target.mjs');
    if (fl.clear) { writeBinding(RUNTIME_DIR, process.cwd(), null); return console.log(`unbound ${process.cwd()}`); }
    if (!pos[0]) { const t = await target(fl); return console.log(`port ${t.port}  ${t.dir || '(folder unknown)'}\n  because ${t.why}`); }
    let dir;
    if (/^\d+$/.test(pos[0])) {
      const r = listRooms(RUNTIME_DIR).find((x) => x.port === Number(pos[0]));
      if (!r || !(await probe(r))) die(`No conn-live room is running on port ${pos[0]}.`);
      dir = r.dir;
    } else {
      dir = path.resolve(pos[0]);
      if (!fs.existsSync(path.join(dir, 'config.json')) && !fs.existsSync(path.join(dir, 'events.jsonl'))) die(`${dir} is not a session folder (no config.json): conn-live new ${dir}`);
    }
    writeBinding(RUNTIME_DIR, process.cwd(), dir);
    const running = [];
    for (const r of listRooms(RUNTIME_DIR)) if (r.dir === fs.realpathSync(dir) && await probe(r)) running.push(r);
    console.log(`bound ${process.cwd()} -> ${dir}${running.length ? ` (running on port ${running[0].port})` : ' (not running yet: conn-live start it)'}`);
  },
  async open() { const url = `http://localhost:${(await target(fl)).port}`; openUrl(url); console.log(url); },
  async dev() {
    if (!fs.existsSync(path.join(REPO, 'app', 'package.json'))) die('app/package.json not found: the UI is not set up yet.');
    let rt = pos[0] ? null : await target(fl);
    if (pos[0]) {
      process.env.CONN_LIVE_ALLOW_ORIGIN ||= 'http://localhost:5173,http://127.0.0.1:5173';
      const { runForeground } = await srv('index.mjs');
      const s = await runForeground({ dir: pos[0], port: fl.port }).catch((e) => die(e.message));
      rt = { port: s.ctx.port, token: s.token };
    }
    const child = spawn('npm', ['--prefix', path.join(REPO, 'app'), 'run', 'dev'], { stdio: 'inherit', shell: process.platform === 'win32',
      env: { ...process.env, CONN_LIVE_PORT: String(rt.port), CONN_LIVE_TOKEN: rt.token || '' } });
    child.on('exit', (c) => process.exit(c ?? 0));
  },

  async do() {
    if (!pos[0]) die("usage: conn-live do <action> '<json args>'   (conn-live actions lists them)");
    let args = {};
    if (pos[1]) { try { args = JSON.parse(pos[1]); } catch (e) { die(`args must be JSON: ${e.message}`); } }
    print(await act(fl, pos[0], args));
  },
  // B107: the canvas on stage, by postMessage (Marver 0.47 drive); '-' reads the steps from stdin
  async drive() {
    if (!pos[0] || pos[0] === 'state') { print(await act(fl, 'canvas.state', {})); return; }
    let steps;
    try { steps = JSON.parse(pos[0] === '-' ? fs.readFileSync(0, 'utf8') : pos[0]); } catch (e) { die(`steps must be JSON, e.g. '[{"do":"play","frame":"deck/01-cover"}]': ${e.message}`); }
    const r = await act(fl, 'canvas.drive', { steps: Array.isArray(steps) ? steps : [steps], ...(fl.tab ? { tab: fl.tab } : {}), ...(fl.timeout ? { timeout: Number(fl.timeout) } : {}), ...(fl.motion ? { motion: fl.motion } : {}), ...(fl['no-settle'] ? { settle: false } : {}) });
    print(r);
    if (!r?.answer?.ok) process.exitCode = 1;
  },
  async actions() {
    const { ACTIONS } = await srv('actions.mjs');
    for (const a of ACTIONS) console.log(`${a.name.padEnd(20)} ${a.who.join(',').padEnd(18)} ${(a.voice || []).map((v) => v.name).join(', ').padEnd(28)} ${a.description}`);
  },
  async steer() { if (!pos[0]) die('usage: conn-live steer "<text>" [now|when_idle|no]'); print(await act(fl, 'room.steer', { text: pos[0], ...(pos[1] || fl.respond ? { respond: pos[1] || fl.respond } : {}) })); }, // B186 review: none given, the server decides
  async quiet() {
    const v = (pos[0] || 'on').toLowerCase();
    if (!['on', 'off'].includes(v)) die('usage: conn-live quiet [on|off]');
    print(await act(fl, 'voice.quiet', { on: v === 'on' }));
  },
  async whisper() { print(await act(fl, 'room.whisper', { text: pos.join(' ') })); },
  async hold() { const sec = pos[0] === undefined ? undefined : Number(pos[0]); if (sec !== undefined && !(sec >= 0.5 && sec <= 5)) die('usage: conn-live hold [seconds 0.5..5]'); print(await act(fl, 'room.hold', sec === undefined ? {} : { seconds: sec })); },
  async memory() {
    if (!pos[0]) { const m = await act(fl, 'memory.get', {}); process.stdout.write(m.text || `(empty room memory; v${m.version})\n`); return; }
    const text = pos[0] === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(pos[0], 'utf8');
    print(await act(fl, 'memory.set', { text }));
  },
  // the room record: everything said (voice + chat, by everyone) and done (docs, agenda, tasks, jobs, steering), one clean timeline
  async transcript() {
    if (pos[0] && fs.existsSync(path.join(path.resolve(pos[0]), 'events.jsonl'))) { // offline: rebuild from the raw events
      const dir = path.resolve(pos[0]);
      const { createRecord } = await srv('record.mjs');
      const { loadConfig } = await srv('config.mjs');
      const { config } = loadConfig(dir, {}, fs.existsSync(path.join(dir, 'config.json')) ? fs.readFileSync(path.join(dir, 'config.json'), 'utf8') : '');
      const nameOf = (id) => config.participants.find((p) => p.id === id)?.name || id;
      const r = createRecord({ title: config.title, nameOf, kindOf: (id) => config.participants.find((p) => p.id === id)?.kind || 'system' });
      for (const l of fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n')) { if (l) { try { r.add(JSON.parse(l)); } catch { /* torn line */ } } }
      if (fl.write) {
        const { RECORD_MARK, LEGACY_RECORD_MARK } = await srv('record.mjs');
        const f = path.join(dir, 'transcript.md'); const legacy = path.join(dir, 'transcript.legacy.md');
        const ours = (t) => t.startsWith(RECORD_MARK) || t.startsWith(LEGACY_RECORD_MARK);
        const old = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
        if (old && !ours(old) && !fs.existsSync(legacy)) fs.writeFileSync(legacy, old); // keep the hand- or append-written one once
        else if (old && !ours(old)) die(`${f} was not built by conn-live and ${legacy} already exists: move one of them first`);
        fs.writeFileSync(`${f}.tmp`, r.markdown()); fs.renameSync(`${f}.tmp`, f);
        console.log(`wrote ${f} (${r.list().length} entries)`); return;
      }
      if (fl.md) { process.stdout.write(r.markdown({ clean: !!fl.clean })); return; }
      const { cleanVerbatim } = await srv('record.mjs');
      let ls = r.list();
      if (fl.chapter) ls = ls.filter((e) => e.chapter === Number(fl.chapter) || (e.kind === 'section' && e.n === Number(fl.chapter)));
      if (fl.find) { const w = String(fl.find).toLowerCase(); ls = ls.filter((e) => e.text.toLowerCase().includes(w)); }
      if (fl.clean) ls = ls.map((e) => (e.kind === 'speech' ? { ...e, text: cleanVerbatim(e.text) } : e));
      process.stdout.write(`${ls.slice(-(Number(fl.last) || 1e9)).map(r.line).join('\n')}\n`);
      return;
    }
    if (fl.md) { process.stdout.write((await act(fl, 'transcript.read', { format: 'md', ...(fl.clean ? { clean: true } : {}) })).markdown); return; }
    const first = await act(fl, 'transcript.read', { after: Number(fl.after) || 0, ...(fl.last ? { last: Number(fl.last) } : fl.follow || fl.f ? { last: 12 } : {}),
      ...(fl.chapter ? { chapter: Number(fl.chapter) } : {}), ...(fl.find ? { q: String(fl.find) } : {}), ...(fl.clean ? { clean: true } : {}) });
    if (first.text) console.log(first.text);
    if (!(fl.follow || fl.f)) return;
    // follow: one line per utterance, chat message or action as it lands; a line that changes later (cut off, corrected) comes again
    const pick = { ...(fl.chapter ? { chapter: Number(fl.chapter) } : {}), ...(fl.find ? { q: String(fl.find) } : {}), ...(fl.clean ? { clean: true } : {}) }; // the same selection, every read
    let rt = await target(fl);
    // the director also sees the words of a long turn as they come (PARTIAL), marked: the record gets the turn when it ends
    if (!fl.as && !process.env.CONN_LIVE_AS && rt.dir && !fl.find && !fl.chapter) tail(path.join(rt.dir, 'events.jsonl'), (l) => { if (!l.includes('"tag":"PARTIAL"')) return; try { const e = JSON.parse(l); if (e.tag === 'PARTIAL') console.log(`${new Date(e.ts).toTimeString().slice(0, 8)} ${e.text}`); } catch { /* a torn line */ } });
    let after = first.rev; const shown = new Set(); let fails = 0;
    for (;;) {
      let d;
      try {
        const r = await fetch(`http://127.0.0.1:${rt.port}/api/do/transcript.read`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(rt.token ? { 'x-conn-token': rt.token } : {}) }, body: JSON.stringify({ args: { after, wait: 25, merged: false, ...pick }, ...(asOf(fl) ? { by: asOf(fl) } : {}) }) }); // B38: each read as the agent is a sign of it
        if (!r.ok) throw new Error(String(r.status));
        d = await r.json();
        fails = 0;
      } catch (e) { // the server restarted (new token) or is busy: reload its runtime info and try again
        if (++fails === 5) console.error(`transcript: cannot reach the server (${e.message}); still trying`);
        await new Promise((res) => setTimeout(res, 2000)); rt = await runtimeInfo(fl).catch(() => rt); continue; // the same room's folder, never another room
      }
      for (const e of d.entries) {
        const t = new Date(e.time).toTimeString().slice(0, 8);
        if (e.removed) { if (shown.has(e.id)) console.log(`${t} (withdrawn: cut off before anyone heard it) ${e.name}: ${e.text}`); continue; }
        const body = e.kind === 'note' ? `· ${e.text.replace(/\s*\n+\s*/g, ' / ')}` : e.kind === 'section' ? `== ${e.text} ==` : `${e.name}${e.via === 'chat' ? ' (chat)' : e.via === 'aloud' ? ' (aloud)' : ''}: ${e.text.replace(/\s*\n+\s*/g, ' ')}${e.cut_off ? ' (cut off)' : ''}${e.corrected_from ? ' (corrected)' : ''}`;
        console.log(`${shown.has(e.id) ? `${t} (update) ` : `${t} `}${body}`);
        shown.add(e.id);
      }
      after = d.rev;
    }
  },
  // B117: the local history, read straight from the file (no room needed)
  async history() {
    const { readHistory, historyFile, historyLines, importHistory, migrateHistory } = await srv('history.mjs');
    if (fl.migrate) {
      const m = migrateHistory();
      return console.log(m.changed ? `migrated ${m.before} lines to ${m.after} in ${historyFile()}; the old file is ${m.backup}` : `${historyFile()} is already current (${m.before} lines)`);
    }
    if (fl.import !== undefined) {
      const roots = [fl.import, ...pos].filter((x) => typeof x === 'string' && x);
      if (!roots.length) die('usage: conn-live history --import <dir> [<dir>...] [--dry-run]');
      const r = importHistory(roots, { dryRun: !!fl['dry-run'] });
      if (fl.json) return print(r);
      for (const e of r.added) console.log(JSON.stringify(e));
      for (const k of r.skipped) console.log(`skipped ${k.dir}: ${k.why}`);
      return console.log(`\n${r.dry_run ? 'would add' : 'added'} ${r.added.length} call${r.added.length === 1 ? '' : 's'} ${r.dry_run ? 'to' : 'in'} ${r.file}`);
    }
    let all = readHistory();
    if (fl.last) all = all.slice(-Math.max(1, Number(fl.last) || 1));
    if (fl.json) return print(all);
    if (!all.length) return console.log(`No calls yet on this machine (${historyFile()}).`);
    console.log(historyLines(all).join('\n'));
    const n = readHistory().length;
    console.log(`\n${n} call${n === 1 ? '' : 's'} on this machine, in ${historyFile()}`);
  },
  // B116: how the host opens the call (the director sets it while preparing the room)
  async opening() {
    const args = {};
    if (pos[0]) { if (!['first', 'returning'].includes(pos[0])) die('usage: conn-live opening [first|returning] ["note"] [--topic t]'); args.plan = pos[0]; }
    if (pos[1]) args.note = pos.slice(1).join(' ');
    if (fl.topic) args.topic = String(fl.topic);
    if (process.env.CLAUDE_CODE_SESSION_ID && !fl.as) args.director_session = process.env.CLAUDE_CODE_SESSION_ID;
    print(await act(fl, 'room.opening', args));
  },
  async doing() { if (!pos[0]) die('usage: conn-live doing <reading|thinking|writing|delivered|idle|away> ["note"]'); print(await act(fl, 'director.status', { state: pos[0], ...(pos[1] ? { note: pos.slice(1).join(' ') } : {}) })); },
  async say() { if (!pos[0]) die('usage: conn-live say [--whole] "<text>"'); print(await act(fl, 'room.say', { text: pos.join(' '), ...(fl.whole ? { whole: true } : {}) })); }, // B119: --whole, read it all
  async voices() { // B226: the catalog, and a preview of the match for a role
    const { CATALOG, PROVIDERS, rank } = await srv('voice-match.mjs');
    const provs = fl.provider ? [fl.provider === 'gemini' ? 'google' : fl.provider] : PROVIDERS;
    const tags = (v) => [v.gender, v.accent, v.age, `${v.pitch} pitch`, `${v.energy} energy`, `${v.warmth} warmth`, `${v.pace} pace`, v.register.join('/')].join(', ');
    if (pos[0] === 'match') {
      const text = pos.slice(1).join(' ');
      if (!text) die('usage: conn-live voices match "<role text>" [--provider google|elevenlabs]');
      const out = provs.map((pv) => ({ provider: pv, top: rank(pv, { id: 'preview', name: '', voice_hint: text }).slice(0, 3).map((r) => ({ voice: r.voice.id, name: r.voice.name, score: r.score, why: r.why, about: r.voice.about })) }));
      if (fl.json) return print(out);
      for (const o of out) { console.log(`${o.provider}:`); for (const r of o.top) console.log(`  ${r.voice.padEnd(22)} ${r.name.padEnd(14)} ${String(r.score).padStart(6)}  ${r.why.join(', ')}  (${r.about})`); }
      return;
    }
    if (fl.json) return print(Object.fromEntries(provs.map((pv) => [pv, CATALOG[pv]])));
    for (const pv of provs) {
      console.log(`${pv} (${CATALOG[pv].length} voices):`);
      for (const v of CATALOG[pv]) console.log(`  ${v.favorite ? '*' : ' '} ${v.id.padEnd(22)} ${v.name.padEnd(14)} ${tags(v)}; fits ${v.roles.join(', ')}`);
    }
  },
  async chat() { if (!pos[0]) die('usage: conn-live chat "<markdown>"'); print(await act(fl, 'room.chat', { text: pos.join(' '), ...(fl.respond ? { respond: fl.respond } : {}) })); },
  async agents() {
    const [sub = 'list', id] = pos;
    if (sub === 'list') {
      const d = await act(fl, 'agent.engines', { fresh: true });
      if (fl.json) return print(d);
      const yn = (v) => (v === true ? 'yes' : v === false ? 'no' : '?');
      console.log('Agents');
      for (const a of d.agents) console.log(`  ${a.id.padEnd(10)} ${a.name.padEnd(10)} ${a.mode === 'director' ? 'director' : 'named'}  ${a.runtime}${a.model ? ` ${a.model}` : ''}${a.memory ? `  (conversation: ${a.memory.turns} turn${a.memory.turns === 1 ? '' : 's'})` : ''}`);
      console.log('Engines                installed  signed in  allowed here');
      for (const e of d.engines) console.log(`  ${e.id.padEnd(20)} ${yn(e.installed).padEnd(10)} ${yn(e.signed_in).padEnd(10)} ${yn(e.allowed)}${e.note ? `  ${e.note}` : ''}`);
      return console.log(`Presets: ${d.presets.join(', ')} (conn-live agents add <preset>)`);
    }
    if (sub === 'add') {
      if (!id) die('usage: conn-live agents add <gemini|hermes|id> [--name N] [--runtime R] [--model M]');
      const { PRESETS } = await srv('named-agents.mjs');
      const args = PRESETS[id] ? { preset: id } : { id };
      for (const k of ['name', 'runtime', 'model', 'color', 'avatar', 'role', 'voice']) if (fl[k]) args[k] = fl[k];
      if (fl['voice-hint'] || fl.voice_hint) args.voice_hint = fl['voice-hint'] || fl.voice_hint; // B226: the room casts a fitting voice
      if (fl['tts-model']) args.tts_model = fl['tts-model'];
      if (fl.alias) args.aliases = String(fl.alias).split(',').map((x) => x.trim()).filter(Boolean);
      if (fl.mcp) args.mcp = String(fl.mcp).split(',').map((x) => x.trim()).filter(Boolean); // v1.13: allowlisted MCP servers (exa)
      const r = await act(fl, 'agent.add', args);
      return console.log(`${r.agent.name} added (${r.agent.runtime}${r.agent.model ? ` ${r.agent.model}` : ''}). ${r.note}`);
    }
    if (sub === 'remove') { if (!id) die('usage: conn-live agents remove <id>'); await act(fl, 'agent.remove', { id }); return console.log(`removed ${id}`); }
    if (sub === 'forget') { if (!id) die('usage: conn-live agents forget <id>'); const r = await act(fl, 'agent.forget', { agent: id }); return console.log(r.forgot ? `${id} starts a new conversation next time` : `${id} had no conversation yet`); }
    die('usage: conn-live agents [list | add <preset|id> | remove <id> | forget <id>]');
  },
  async ask() { if (!pos[0]) die('usage: conn-live ask [--agent <id>] "<question>"'); print(await act(fl, 'agent.ask', { question: pos.join(' '), ...(fl.agent ? { agent: fl.agent } : {}) })); },
  async artifact() {
    const a = pos[0];
    if (!a) die('usage: conn-live artifact <file|url> [--open] [--name n]');
    if (/^https?:\/\//i.test(a)) return print(await act(fl, 'artifact.open_url', { url: a, ...(fl.name ? { title: fl.name } : {}) }));
    if (fs.existsSync(a) && fs.statSync(a).isFile()) {
      const buf = fs.readFileSync(a);
      const binary = buf.subarray(0, 8000).includes(0) || /\.(png|jpe?g|gif|webp|pdf|mp3|wav)$/i.test(a);
      const { slugify } = await srv('artifacts.mjs');
      const name = fl.name ? `${slugify(fl.name)}${path.extname(a)}` : path.basename(a);
      return print(await act(fl, 'artifact.write', { name, ...(fl.name ? { title: fl.name } : {}), content: buf.toString(binary ? 'base64' : 'utf8'), ...(binary ? { encoding: 'base64' } : {}), open: !!fl.open }));
    }
    print(await act(fl, 'artifact.open', { name: path.basename(a) }));
  },
  async layout() {
    const [a, b] = pos;
    if (!a) die('usage: conn-live layout <talk|work|focus|review> | focus <artifact|chat|telemetry|files> [--reason "..."]');
    print(a === 'focus' && b ? await act(fl, 'view.focus', { target: b, ...(fl.reason ? { reason: fl.reason } : {}) }) : await act(fl, 'view.preset', { name: a, ...(fl.reason ? { reason: fl.reason } : {}) }));
  },
  async research() {
    if (pos[0] === 'show') { if (!pos[1]) die('usage: conn-live research show <id>'); return print(await act(fl, 'research.show', { id: pos[1] })); }
    const { research } = await act(fl, 'research.list');
    if (!research.length) return console.log('(no research yet)');
    for (const r of research) console.log(`${r.id.padEnd(5)} ${String(r.verdict).padEnd(26)} ${r.question}`);
  },
  async status() { const as = asOf(fl); print(await api(fl, 'GET', `/api/status${as ? `?as=${encodeURIComponent(as)}` : ''}`)); }, // B38: a poll as an agent is a sign of it
  async feed() {
    const file = path.join(await sessionDir(pos, fl), 'feed.log');
    let lines = []; try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch { /* empty */ }
    for (const l of lines.slice(-Number(fl.n || 40))) process.stdout.write(l + '\n');
    if (fl.f || fl.follow) { heartbeat(fl); tail(file, (l) => process.stdout.write(l + '\n')); } // B38: following as an agent is presence
  },
  // B181: the known failure shapes, by code (scripts/diagnose.mjs; the server runs the same detectors live)
  async diagnose() {
    const dir = await sessionDir(pos, fl);
    const { main } = await srv('diagnose.mjs');
    const args = [dir, ...(fl.json ? ['--json'] : []), ...(fl.code ? ['--code', String(fl.code)] : [])];
    process.exitCode = main(args);
  },
  async watch() {
    const { watchLine } = await srv('bus.mjs');
    const { watchFilter, resolveAs } = await srv('watch-filter.mjs');
    const dir = await sessionDir(pos, fl);
    const file = path.join(dir, 'events.jsonl');
    // the effective config, as the server builds it (participant defaults filled: config.mjs), so the director and
    // --as resolve to the ids the room uses; a config it cannot build falls back to the raw file
    const { loadConfig } = await srv('config.mjs');
    let config = {}; let text = '';
    try { text = fs.readFileSync(path.join(dir, 'config.json'), 'utf8'); config = loadConfig(dir, {}, text).config; } catch { try { config = JSON.parse(text); } catch { /* names fall back to ids */ } }
    // B169: --as <id> prints only what concerns that agent; B171: --quiet is the director's lighter live view; --all everything
    const asAgent = asOf(fl);
    // B292: watching as an agent is attaching to this room: its calls from now on carry this room's session
    if (asAgent) await pinHere(dir, asAgent); // (review P2: under its id, found by any of its names)
    const wanted = watchFilter({ as: asAgent, all: !!fl.all, quiet: !!fl.quiet, config });
    const me = asAgent ? resolveAs({ ...config, participants: config.participants || [] }, asAgent) : null;
    process.stdout.write(`watching ${file}${fl.all ? '' : asAgent ? ` as ${me}: only what concerns it (--all for everything)` : fl.quiet ? ' (quiet: the human, your tasks, errors; the full feed after the call)' : ''}\n`);
    // tell the room a director is attached, so handoffs come to this session live (not to a background job); with
    // --as <id> (or $CONN_LIVE_AS) it is that named agent's heartbeat instead: its live session is here (B38)
    heartbeat(fl, { director: true });
    tail(file, (l) => { let e; try { e = JSON.parse(l); } catch { return; } if (e?.tag && wanted(e)) process.stdout.write(watchLine(e) + '\n'); }); // B153: his own words whole
  },

  // docs/keys.md: API keys go from the user's browser (a one-time local form) or their own terminal into the keychain,
  // never through an agent's chat; everything printed here is safe to relay (source, last 4, status)
  async keys() {
    const { keysCommand } = await srv('keys-cli.mjs');
    process.exitCode = await keysCommand(pos, fl);
  },
  async doctor() {
    const { openaiKey, secret, APP_DIST, buildConfig, host } = await srv('config.mjs');
    const K = await srv('keys.mjs');
    const keyRows = Object.fromEntries((await K.keyReport({ check: !!fl.check })).map((r) => [r.provider, r])); // never a value
    const keyDetail = (p, what) => { const r = keyRows[p]; return `${K.sourceText(r)}${r.last4 ? ` ${r.last4}` : ''}${r.status ? `, ${K.statusWord(r)}` : ''}${r.source === 'missing' ? ' (conn-live keys)' : ''}; ${what}`; };
    const keyOk = (p) => keyRows[p].source !== 'missing' && keyRows[p].status !== 'invalid' && keyRows[p].status !== 'wrong provider'; // no permission: a real key, scoped
    const { rgBin } = await srv('files.mjs');
    const rows = []; let bad = false;
    const row = (ok, name, detail, required = false) => { rows.push(`${ok ? 'ok     ' : required ? 'MISSING' : 'missing'} ${name.padEnd(22)} ${detail}`); if (!ok && required) bad = true; };
    const [major, minor] = process.versions.node.split('.').map(Number);
    row(major > 22 || (major === 22 && minor >= 18), 'node >= 22.18', process.versions.node, true);
    // B213: a room whose host runs on Gemini in native turns needs no OpenAI key for its voice (TTS, captions, search still use it)
    let nativeGemini = false;
    try {
      const rt0 = await runtimeInfo(fl).catch(() => null);
      const { config: cfg0 } = buildConfig(rt0.dir, JSON.parse(fs.readFileSync(path.join(rt0.dir, 'config.json'), 'utf8')));
      const G = await srv('gemini-live.mjs');
      nativeGemini = cfg0.host?.mode !== 'thin' && G.isGeminiVoice(host(cfg0)) && G.geminiTurns(host(cfg0), { openai: !!openaiKey() }) === 'gemini'; // B215 review: as the mint decides it (no OpenAI key, no turns: native)
    } catch { /* no room */ }
    row(keyOk('openai'), nativeGemini ? 'OpenAI key (optional)' : 'OpenAI key', keyDetail('openai', nativeGemini ? 'live captions, the director\'s voice, quick search; this room\'s Gemini voice does not need it' : 'voice, TTS, quick search'), !nativeGemini);
    row(!!rgBin(), 'ripgrep (rg)', 'search_files over your folders');
    // engines: installed and signed in (probed without printing keys or accounts); allowed comes from the running room
    const { ADAPTERS, probeOf } = await srv('runtimes.mjs');
    const room = await runtimeInfo(fl).catch(() => null);
    let allowed = null;
    if (room?.port) { try { const r = await fetch(`http://127.0.0.1:${room.port}/api/do/agent.engines`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(room.token ? { 'x-conn-token': room.token } : {}) }, body: '{"args":{}}', signal: AbortSignal.timeout(20000) }); if (r.ok) allowed = new Set((await r.json()).engines.filter((e) => e.allowed).map((e) => e.id)); } catch { /* an older room */ } }
    const WHAT = { 'claude-code': 'background jobs, deep research', codex: 'codex runtime', antigravity: 'Gemini named agents (agy)', hermes: 'Hermes named agents' };
    const probed = await Promise.all(Object.values(ADAPTERS).map((a) => probeOf(a)));
    for (const [i, a] of Object.values(ADAPTERS).entries()) {
      const p = probed[i];
      const signed = p.signed_in === true ? 'signed in' : p.signed_in === false ? 'NOT signed in' : 'sign-in unknown';
      const here = allowed ? (allowed.has(a.id) ? 'allowed in this room' : 'not allowed in this room') : 'no room running';
      row(!!p.installed && p.signed_in !== false && !p.blocked, `engine ${a.id}`, p.installed ? `${p.version || ''}, ${signed}, ${here}${p.model ? `, ${p.model}` : ''}${p.note ? `; ${p.note}` : ''} (${WHAT[a.id] || a.id})` : `not installed (${WHAT[a.id] || a.id})`);
    }
    row(fs.existsSync(path.join(APP_DIST, 'index.html')), 'UI build', 'app/dist/index.html (npm run build)', true);
    let sdk = true; try { await import('@modelcontextprotocol/sdk/server/index.js'); } catch { sdk = false; }
    row(sdk, 'MCP SDK', '@modelcontextprotocol/sdk (npm install)');
    // B213: required when the running room's host voice is on Gemini Live
    // (the room's effective config, as session minting resolves it: its host, not a thin one)
    let geminiHost = false;
    try {
      const { config: cfg } = buildConfig(room.dir, JSON.parse(fs.readFileSync(path.join(room.dir, 'config.json'), 'utf8')));
      const { isGeminiVoice } = await srv('gemini-live.mjs');
      geminiHost = cfg.host?.mode !== 'thin' && isGeminiVoice(host(cfg));
    } catch { /* no room, or no config */ }
    row(keyOk('gemini'), geminiHost ? 'Gemini key' : 'Gemini key (optional)', keyDetail('gemini', 'agent voices on Gemini TTS, the Gemini Live host voice (voice model "gemini-live-1"), image.generate with images.provider gemini'), geminiHost);
    // B226: agent voices on ElevenLabs (tts_model eleven_*) need its key; on Gemini TTS (gemini-*-tts), ffmpeg to encode mp3
    // (the same resolution as the room's speech, server/providers.mjs ttsModelOf: the default model, the key fallbacks;
    // every agent with a voice, and the host when it is thin and speaks through TTS)
    let ttsProviders = [];
    try {
      const { speechProviders } = await srv('providers.mjs');
      ttsProviders = speechProviders(buildConfig(room.dir, JSON.parse(fs.readFileSync(path.join(room.dir, 'config.json'), 'utf8'))).config);
    } catch { /* no room */ }
    const elevenRoom = ttsProviders.includes('elevenlabs'); const geminiTts = ttsProviders.includes('google');
    row(keyOk('elevenlabs'), elevenRoom ? 'ElevenLabs key' : 'ElevenLabs (optional)', keyDetail('elevenlabs', 'agent voices on an eleven_* speech model'), elevenRoom);
    let ffmpeg = false; try { execFileSync(process.env.CONN_LIVE_FFMPEG || 'ffmpeg', ['-version'], { stdio: 'ignore', timeout: 5000 }); ffmpeg = true; } catch { /* absent */ }
    row(ffmpeg, geminiTts ? 'ffmpeg' : 'ffmpeg (optional)', 'encodes Gemini TTS audio to mp3 (agent voices on a gemini-*-tts speech model)', geminiTts);
    row(!!secret('EXA_API_KEY'), 'Exa key (optional)', 'research.provider "exa"');
    row(!!secret('QUIVERAI_API_KEY'), 'Quiver key (optional)', 'illustrate (off by default)');
    const rt = await runtimeInfo(fl).catch((e) => ({ error: e.message.split('\n')[0] }));
    row(!!rt.dir, 'running room', rt.dir ? `port ${rt.port}: ${rt.dir} (${rt.why})` : rt.error || 'none (conn-live start <dir>)');
    console.log(rows.join('\n'));
    // docs/keys.md: an exported key reaches every agent shell; the harness rules are printed for the user, never applied
    for (const w of K.envWarnings(Object.values(keyRows))) console.log(w);
    if (Object.values(keyRows).some((r) => r.source === 'missing')) console.log('Missing keys: run `conn-live keys` (a one-time form in your browser; keys go to the macOS keychain).');
    console.log(`\n${K.harnessAdvice().join('\n')}\n\n${K.AGENT_NOTE}`);
    process.exit(bad ? 1 : 0);
  },
  async mcp() {
    const { runStdio } = await srv('mcp.mjs');
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
    await runStdio({ version: pkg.version, call: async (name, args) => {
      const rt = await runtimeInfo(fl);
      const r = await fetch(`http://127.0.0.1:${rt.port}/api/do/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(rt.token ? { 'x-conn-token': rt.token } : {}), ...(await stampHeaders(fl, rt)) },
        body: JSON.stringify({ args, ...(fl.as || process.env.CONN_LIVE_AS ? { by: fl.as || process.env.CONN_LIVE_AS } : {}) }) }).catch(() => null);
      if (!r) throw new Error(`no conn-live server on port ${rt.port}; start a room first (conn-live start <dir>)`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${r.status}: ${d.error || 'failed'}`);
      return d;
    } });
  },
  async install() {
    const home = fl.home ? path.resolve(String(fl.home).replace(/^~(?=$|\/)/, os.homedir())) : os.homedir(); // --home: tests
    try { fs.chmodSync(BIN, 0o755); } catch { /* fine */ }
    const links = [[path.join(REPO, 'skill'), path.join(home, '.claude', 'skills', 'conn-live')], [BIN, path.join(home, '.local', 'bin', 'conn-live')]];
    // the earlier name (fermi-live): its command link stays as an alias of this one, pointed at this install
    const oldBin = path.join(home, '.local', 'bin', 'fermi-live');
    try { if (fs.lstatSync(oldBin).isSymbolicLink()) links.push([BIN, oldBin]); } catch { /* none */ }
    for (const [target, link] of links) {
      fs.mkdirSync(path.dirname(link), { recursive: true });
      let st = null; try { st = fs.lstatSync(link); } catch { /* absent */ }
      if (st?.isSymbolicLink()) {
        const cur = path.resolve(path.dirname(link), fs.readlinkSync(link));
        if (cur === target) { console.log(`ok       ${link} -> ${target} (already linked)`); continue; }
        fs.unlinkSync(link); fs.symlinkSync(target, link); console.log(`relinked ${link} -> ${target} (was ${cur})`);
      } else if (st) console.log(`skipped  ${link} exists and is not a symlink; move it away and run install again`);
      else { fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : undefined); console.log(`linked   ${link} -> ${target}`); }
    }
    // the earlier name's director skill would load beside this one: removed. Its agent guide moves to the new name.
    const AS = await srv('agent-skill.mjs');
    for (const l of AS.removeLegacyLink(path.join(home, '.claude', 'skills', 'fermi-live'))) console.log(l);
    try {
      if (fs.lstatSync(path.join(home, '.claude', 'skills', 'fermi-live-agent')).isSymbolicLink()) for (const l of AS.installSkill('claude-code', { home })) console.log(l);
    } catch { /* never installed */ }
    const binDir = path.join(home, '.local', 'bin');
    if (!(process.env.PATH || '').split(path.delimiter).includes(binDir)) console.log(`note     ${binDir} is not on your PATH; add it to use \`conn-live\` directly`);
    // docs/keys.md: where each key comes from (never a value), and how the user adds the missing ones themselves
    const K = await srv('keys.mjs');
    const report = await K.keyReport();
    console.log('\nAPI keys (source, last 4):');
    for (const r of report) console.log(`  ${K.reportLine(r)}`);
    for (const w of K.envWarnings(report)) console.log(w);
    console.log(report.some((r) => r.source === 'missing')
      ? '\nNext: the user runs `conn-live keys`: a one-time form opens in their browser and stores the keys in the macOS keychain.\nThen: conn-live doctor --check (verifies each key with one read-only call).'
      : '\nNext: conn-live doctor --check (verifies each key with one read-only call).');
    console.log(K.AGENT_NOTE);
  },
  // a remote agent: joins a room over HTTP with its own token and runs the tasks addressed to it (contract v1.3)
  async agent() {
    // the agent guide for any engine's live session (server/agent-skill.mjs); --home is for tests
    if (pos[0] === 'skill') {
      const { installSkill, bundle, ENGINES, SKILL_DIR } = await srv('agent-skill.mjs');
      if (fl.install) {
        const home = fl.home ? path.resolve(String(fl.home).replace(/^~(?=$|\/)/, os.homedir())) : os.homedir();
        const engines = fl.install === 'all' ? ENGINES : String(fl.install).split(',');
        for (const e of engines) { try { for (const l of installSkill(e, { home })) console.log(l); } catch (err) { die(err.message); } }
        return;
      }
      if (fl.print) { process.stdout.write(bundle()); return; }
      console.log(`The agent guide: ${path.join(SKILL_DIR, 'SKILL.md')}\n  conn-live agent skill --install <${ENGINES.join('|')}|all>   install it for that engine's live sessions\n  conn-live agent skill --print                 the whole guide as one Markdown file`);
      return;
    }
    if (pos[0] !== 'join' || !pos[1] || !fl['token-file'] || !fl.runtime) die('usage: conn-live agent join <room-url> --token-file <path> --runtime <claude-code|codex|antigravity|hermes|grok> [--model m] [--cwd dir] [--timeout s]');
    const { join, Fatal } = await srv('agent-client.mjs');
    const ac = new AbortController();
    let stops = 0;
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { if (++stops > 1) process.exit(1); console.error('stopping (releasing any claim)...'); ac.abort(); });
    const stamp = () => new Date().toTimeString().slice(0, 8);
    try {
      await join({ url: pos[1], tokenFile: path.resolve(fl['token-file'].replace(/^~(?=$|\/)/, os.homedir())), runtime: fl.runtime, model: fl.model, cwd: fl.cwd, timeoutS: Number(fl.timeout) || 300,
        signal: ac.signal, log: (m) => console.error(`${stamp()} ${m}`) });
    } catch (e) { die(e instanceof Fatal ? e.message : `agent stopped: ${e.message}`); }
    process.exit(0);
  },
  help() { console.log(HELP); },
};

if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') commands.help();
else if (!commands[cmd]) die(`unknown command "${cmd}"\n\n${HELP}`);
else await commands[cmd]();
