#!/usr/bin/env node
// The antigravity engine: drives Google Antigravity's `agy acp` (Agent Client Protocol, JSON-RPC on stdio) for one
// read-only job and prints NDJSON the `antigravity` adapter in server/runtimes.mjs parses. See contract v1.3.
//
//   node agy-acp.mjs --state <dir> [--model m] [--resume <conversation id>] [--allow <dir>]... [--write <dir>]... -- <prompt>
//
// Write grant (contract v1.5): with --write, an edit (kind "edit": write_file, replace_file_content, ...) whose every
// path is inside a --write folder is allowed only once the room has leased each file to this agent: the bridge prints
// {"type":"lease","id","path"} and waits for {"type":"lease_reply","id","ok","reason"} on its stdin (10 s, else no).
// Delete, move, rename and execute stay refused; an edit that completes without having been allowed ends the job as
// before. Each allowed edit that completes prints {"type":"wrote","path"} so the room shows the change at once.
//
// Read-only in layers: (1) the engine asks before every tool action (toolPermission "strict") and this client
// answers: only read/search/fetch/think kinds inside the allowed folders are allowed, everything else is refused;
// (2) a client that offers no file writing and no terminal, plus deny rules and the terminal sandbox in the engine's
// settings (measured on agy 1.5.25: ACP mode does not apply settings deny rules before asking, so (1) is the gate and
// these are only a backstop); (3) a watchdog that
// ends the job if an edit, delete, move or execute call ever completes. Isolation: a private --gemini-dir (the room's
// engine folder) so the user's ~/.gemini hooks, MCP servers and plugins never load, and an empty temp cwd outside any
// repository with no folder added to the workspace (a workspace folder's .agents/hooks.json would run commands).
import '../legacy-env.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const opt = { allow: [], write: [], mcp: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--') { opt.prompt = argv.slice(i + 1).join(' '); break; }
  if (a === '--allow') opt.allow.push(argv[++i]);
  else if (a === '--write') opt.write.push(argv[++i]);
  else if (a === '--mcp') opt.mcp.push(argv[++i]);
  else if (a.startsWith('--')) opt[a.slice(2)] = argv[++i];
}
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
if (!opt.state || !opt.prompt) { out({ type: 'error', text: 'usage: agy-acp --state <dir> [--model m] [--resume id] [--allow dir]... -- <prompt>' }); process.exit(2); }

// ---------- allowlisted MCP servers (contract v1.13) ----------
// --mcp <name> turns on one server from this fixed list; its key comes from the environment the adapter set
// (CONN_LIVE_MCP_<NAME>_KEY), goes only into that server's own env, and is removed from agy's.
// fetch (B261): the room's own keyless server, a GET to the public internet (server/engines/fetch-mcp.mjs)
const FETCH_MCP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fetch-mcp.mjs'); // (review P3: a real path, spaces and drives included)
const MCP_ALLOW = {
  exa: { key: 'CONN_LIVE_MCP_EXA_KEY', server: (k) => ({ name: 'exa', command: 'npx', args: ['-y', 'exa-mcp-server'], env: [{ name: 'EXA_API_KEY', value: k }] }) },
  fetch: { key: null, server: () => ({ name: 'fetch', command: process.execPath, args: [FETCH_MCP], env: [] }) },
};
const mcpOn = [];
for (const n of new Set(opt.mcp)) {
  const d = MCP_ALLOW[n];
  if (!d) { out({ type: 'error', text: `MCP server "${n}" is not allowed (allowed: ${Object.keys(MCP_ALLOW).join(', ')})` }); process.exit(2); }
  const k = d.key ? process.env[d.key] : 'builtin';
  if (!k) { out({ type: 'note', text: `MCP server "${n}" has no key; running without it` }); continue; }
  mcpOn.push(d.server(k));
}
const mcpNames = new Set(mcpOn.map((s) => s.name));
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CONN|FERMI)_LIVE_MCP_/.test(k)));

// ---------- policy ----------
const SETTINGS = {
  agentMode: '', toolPermission: 'strict', allowNonWorkspaceAccess: true, enableTerminalSandbox: true, disableSlashCommands: true,
  artifactReviewPolicy: 'asks-for-review',
  permissions: { deny: [...(opt.write.length ? [] : ['write_file(*)']), 'command(*)', 'unsandboxed(*)', 'mcp(*)', 'execute_url(*)'], ask: [], allow: [] },
};
const SAFE_KINDS = new Set(['read', 'search', 'fetch', 'think']);
const DANGER_KINDS = new Set(['edit', 'delete', 'move', 'execute']);
// B278 (17 Dec, Test 7: Neon's job failed on invoke_subagent): a sub-agent inherits this gate. Probed on agy 1.5.32: the
// sub-agent runs in the same engine, its tool calls come through this session (ids "<its conversation>:call_..."), each
// asks this client for permission like the parent's (a read inside the allowed folders allowed, a write asked for a
// lease, anything else refused), and the settings' deny rules hold for it too. So starting one is not a violation; only
// the spawn itself is exempt, by exact name, and everything the sub-agent then does is judged as the parent's would be.
const SUBAGENT = /^invoke_subagent$/;
const DENY_NAME = /browser|subagent|schedule|send_|message|inbox|manage_|generate_image|knowledge|define_|invoke_|workflow|notebook|ask_|command|terminal|mcp|write|replace|edit|sed_|delete|remove|move|rename|create|install|marketplace|plugin|permission/i;
const real = (p) => { try { return fs.realpathSync(p); } catch { const d = path.dirname(p); return d === p ? p : path.join(real(d), path.basename(p)); } };
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-agy-'));
const writeRoots = opt.write.filter(Boolean).map(real);
const roots = [...opt.allow, ...writeRoots, work].filter(Boolean).map(real);
const within = (list) => (p) => list.some((r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep));
const inside = within(roots); const writable = within(writeRoots);
// an allowlisted MCP server's tool schemas, which agy mirrors into the engine folder and reads before a call
const mcpSchemaRoots = [...mcpNames].map((n) => real(path.join(path.resolve(opt.state), 'antigravity-cli', 'mcp', n)));
// and, with a server on, the spill files agy writes for this conversation's own long tool outputs (an Exa result)
const mcpSchema = (p) => within(mcpSchemaRoots)(p)
  || (mcpNames.size > 0 && /^[\w-]+$/.test(sessionId || '') && within([real(path.join(path.resolve(opt.state), 'antigravity-cli', 'brain', sessionId, '.system_generated', 'steps'))])(p));
// a call to a tool of an allowlisted MCP server (by the server name agy reports, never by a pattern on the tool name)
function mcpCall(tc) {
  if (!mcpNames.size || tc.name !== 'call_mcp_tool') return null;
  const ins = [tc.rawInput, tc.args].filter((x) => x && typeof x === 'object');
  const servers = new Set(ins.map((x) => x.ServerName)); const tools = new Set(ins.map((x) => x.ToolName));
  if (servers.size !== 1 || tools.size !== 1) return null;
  const [server] = servers; const [tool] = tools;
  return mcpNames.has(server) && typeof tool === 'string' && /^[A-Za-z0-9_.-]+$/.test(tool) ? { server, tool } : null;
}
// an edit tool (never delete / move / rename / a command), by name
const EDIT_NAME = /^(write_file|write_to_file|replace_file_content|multi_replace_file_content|replace|edit|edit_file|str_replace|create_file)$/i;
function pathsOf(tc) {
  const ps = (tc.locations || []).map((l) => l?.path).filter(Boolean);
  const walk = (v, k = '') => {
    if (typeof v === 'string') { if (/path|file|dir|cwd|folder|uri|target/i.test(k) && /^(\/|~|\.|file:)/.test(v)) ps.push(v); }
    else if (Array.isArray(v)) v.forEach((x) => walk(x, k));
    else if (v && typeof v === 'object') for (const [kk, x] of Object.entries(v)) walk(x, kk);
  };
  walk(tc.rawInput || tc.args || {});
  return ps.map((p) => real(path.resolve(work, p.replace(/^file:\/\//, '').replace(/^~(?=$|\/)/, os.homedir()))));
}
// a readable step: the path relative to the folder it is in ("read_file: brief.md"), never ../../../tmp/...
function labelOf(tc) {
  const mc = mcpCall(tc); if (mc) return `${mc.server}: ${mc.tool}`.slice(0, 200);
  if (SUBAGENT.test(String(tc.name || ''))) { const a = [tc.rawInput, tc.args].find((x) => x && typeof x === 'object') || {}; return `sub-agent: ${String(a.Prompt || a.prompt || tc.title || '').replace(/^"|"$/g, '').replace(/\s+/g, ' ').slice(0, 120)}`; }
  const name = tc.name || tc.kind || 'tool'; const p = pathsOf(tc)[0];
  const r = p && roots.filter((x) => p === x || p.startsWith(x + path.sep)).sort((a, b) => b.length - a.length)[0];
  const where = p ? (r && r !== work ? path.relative(path.dirname(r), p) : p) : String(tc.title || '').replace(/ on Web$/, '');
  return `${name}: ${where}`.slice(0, 200);
}
// an edit the grant may cover (then the lease decides): kind edit, an edit tool, every path inside a --write folder
function editable(tc) {
  if (!writeRoots.length || tc.kind !== 'edit' || !EDIT_NAME.test(String(tc.name || ''))) return null;
  const ps = pathsOf(tc);
  if (!ps.length) return { why: `${tc.name} names no file` };
  const bad = ps.find((p) => !writable(p));
  return bad ? { why: `${bad} is outside the folders this job may write` } : { paths: [...new Set(ps)] };
}
// -> null (allow) or the reason it is refused
function refuse(tc) {
  if (mcpCall(tc)) return null; // an allowlisted MCP server's tool (it reaches only that server)
  if (SUBAGENT.test(String(tc.name || ''))) return null; // B278: its own calls come back through this gate
  const name = String(tc.name || tc.title || ''); const kind = String(tc.kind || 'other');
  if (!SAFE_KINDS.has(kind)) return `${kind} is not allowed in a read-only job`;
  if (DENY_NAME.test(name)) return `${name} is not allowed in a read-only job`;
  const bad = pathsOf(tc).find((p) => !inside(p) && !(kind === 'read' && mcpSchema(p)));
  return bad ? `${bad} is outside the folders this job may read` : null;
}

// ---------- the engine ----------
const state = path.resolve(opt.state);
// the engine folder is ours: real folders all the way (no symlink may point a write elsewhere), files created without
// following links
function ownDir(d) {
  try { const st = fs.lstatSync(d); if (st.isSymbolicLink() || !st.isDirectory()) { out({ type: 'error', text: `refusing ${d}: not a plain folder` }); process.exit(2); } }
  catch (e) { if (e.code !== 'ENOENT') throw e; ownDir(path.dirname(d)); fs.mkdirSync(d, { mode: 0o700 }); }
}
function writeOwn(f, data) {
  ownDir(path.dirname(f));
  try { if (fs.lstatSync(f).isSymbolicLink()) fs.unlinkSync(f); } catch { /* absent */ }
  const fd = fs.openSync(f, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeSync(fd, data); } finally { fs.closeSync(fd); }
}
for (const d of [path.dirname(path.dirname(state)), path.dirname(state)]) { try { if (fs.lstatSync(d).isSymbolicLink()) { out({ type: 'error', text: `refusing ${d}: a symlink` }); process.exit(2); } } catch { /* created below */ } }
writeOwn(path.join(state, 'antigravity-cli', 'settings.json'), JSON.stringify(SETTINGS, null, 2));
// nothing of the user's: an empty set of hooks and MCP servers
writeOwn(path.join(state, 'config', 'hooks.json'), '{}');
writeOwn(path.join(state, 'config', 'mcp_config.json'), '{"mcpServers":{}}');
const bin = process.env.CONN_LIVE_AGY || 'agy';
const child = spawn(bin, ['acp', '--gemini-dir', state, '--sandbox', '--disable-telemetry'], { cwd: work, stdio: ['pipe', 'pipe', 'pipe'], env: childEnv });
let errTxt = '';
child.stderr.setEncoding('utf8');
child.stderr.on('data', (d) => { errTxt = (errTxt + d).slice(-4000); });
let finished = false;
function finish(code, last) {
  if (finished) return; finished = true;
  if (last) out(last);
  try { child.kill('SIGKILL'); } catch { /* gone */ }
  try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* best effort */ }
  process.exit(code);
}
child.on('error', (e) => finish(1, { type: 'error', text: `could not run ${bin}: ${e.message}` }));
child.on('close', (code) => finish(1, { type: 'error', text: `agy acp exited (${code}) ${errTxt.trim().slice(-400)}` }));
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => finish(143));

let seq = 0; const pending = new Map(); let buf = '';
const send = (m) => { try { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`); } catch { /* closed */ } };
const request = (method, params) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); send({ id, method, params }); });
let loading = false; let text = ''; const seen = new Map(); let sessionId = null; let refusals = [];

function onUpdate(u) {
  if (process.env.CONN_LIVE_AGY_DEBUG) process.stderr.write(`[update] ${JSON.stringify(u).slice(0, 300)}\n`);
  if (loading || !u) return; // session/load replays the history: not this turn
  if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') text += u.content.text;
  else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
    const prev = seen.get(u.toolCallId) || {}; const tc = { ...prev, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined && v !== null)) };
    seen.set(u.toolCallId, tc);
    if (!prev.toolCallId) { const mc = mcpCall(tc); out({ type: 'step', tool: mc ? `mcp:${mc.server}` : tc.name || tc.kind || 'tool', kind: tc.kind, label: labelOf(tc) }); }
    if (tc.status === 'completed' && allowedWrites.has(tc.toolCallId)) { // an edit the room leased: it landed
      for (const p of allowedWrites.get(tc.toolCallId)) out({ type: 'wrote', path: p, tool: tc.name || 'edit' });
      allowedWrites.delete(tc.toolCallId);
    } else if (tc.status === 'completed' && !mcpCall(tc) && !SUBAGENT.test(String(tc.name || '')) && (DANGER_KINDS.has(tc.kind) || (tc.kind !== 'read' && tc.kind !== 'search' && tc.kind !== 'fetch' && DENY_NAME.test(tc.name || '')))) {
      finish(3, { type: 'violation', text: `${tc.name || tc.kind} completed in a read-only job (${tc.title || ''})` });
    }
  }
}
// ---------- leases: asked of the room on stdout, answered on stdin ----------
const allowedWrites = new Map(); // toolCallId -> paths the room leased for it
const leaseWaits = new Map(); let leaseSeq = 0;
if (writeRoots.length) {
  let ib = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    ib += d; let i;
    while ((i = ib.indexOf('\n')) >= 0) {
      const line = ib.slice(0, i); ib = ib.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m?.type === 'lease_reply' && leaseWaits.has(m.id)) { leaseWaits.get(m.id)(m); leaseWaits.delete(m.id); }
    }
  });
  process.stdin.on('error', () => {});
}
const askLease = (p) => new Promise((resolve) => {
  const id = `l${++leaseSeq}`;
  const t = setTimeout(() => { leaseWaits.delete(id); resolve({ ok: false, reason: 'the room did not answer the lease request' }); }, 10_000);
  leaseWaits.set(id, (m) => { clearTimeout(t); resolve(m); });
  out({ type: 'lease', id, path: p });
});
async function leaseFor(tc) {
  const e = editable(tc);
  if (!e) return refuse(tc);
  if (e.why) return e.why;
  for (const p of e.paths) { const r = await askLease(p); if (!r.ok) return r.reason || `${p}: no lease`; }
  allowedWrites.set(tc.toolCallId, e.paths);
  return null;
}

async function onRequest(m) {
  if (m.method === 'session/request_permission') {
    // judge the whole call: what the request names, plus anything its earlier updates said (paths, kind, input)
    const req = m.params?.toolCall || {}; const tc = { ...(seen.get(req.toolCallId) || {}), ...Object.fromEntries(Object.entries(req).filter(([, v]) => v !== undefined && v !== null)) };
    const opts = m.params?.options || [];
    if (process.env.CONN_LIVE_AGY_DEBUG) process.stderr.write(`[perm] ${JSON.stringify(m.params).slice(0, 600)}\n`);
    const why = await leaseFor(tc);
    const pick = opts.find((o) => (why ? o.kind === 'reject_once' : o.kind === 'allow_once')) || (why ? opts.find((o) => /^reject/.test(o.kind)) : null);
    if (why) refusals.push(`${tc.name || tc.kind}: ${why}`);
    if (why) out({ type: 'refused', tool: tc.name || tc.kind || 'tool', kind: tc.kind, label: labelOf(tc), why });
    send({ id: m.id, result: { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } } });
    return;
  }
  // no file system, no terminal, nothing else: this client offers none of them
  send({ id: m.id, error: { code: -32601, message: `${m.method} is not available to a read-only job` } });
}
child.stdout.setEncoding('utf8');
child.stdout.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.id !== undefined && !m.method && pending.has(m.id)) { const r = pending.get(m.id); pending.delete(m.id); r(m); }
    else if (m.method && m.id !== undefined) onRequest(m).catch((e) => send({ id: m.id, error: { code: -32603, message: e.message } }));
    else if (m.method === 'session/update') onUpdate(m.params?.update);
  }
});

const rpcErr = (r) => r?.error ? (r.error.message || JSON.stringify(r.error)) : null;
const init = await request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
if (rpcErr(init)) finish(1, { type: 'error', text: `agy acp: ${rpcErr(init)}` });
let resumed = false;
if (opt.resume) {
  loading = true;
  const r = await request('session/load', { sessionId: opt.resume, cwd: work, mcpServers: mcpOn });
  loading = false;
  if (!rpcErr(r)) { sessionId = opt.resume; resumed = true; } else out({ type: 'note', text: `the earlier conversation was not found (${rpcErr(r)}); starting a new one` });
}
if (!sessionId) {
  const r = await request('session/new', { cwd: work, mcpServers: mcpOn });
  if (rpcErr(r)) finish(1, { type: 'error', text: /auth/i.test(rpcErr(r)) ? 'Antigravity is not signed in: run `agy` once and log in with Google' : `agy session: ${rpcErr(r)}` });
  sessionId = r.result.sessionId;
}
if (opt.model) {
  const r = await request('session/set_model', { sessionId, modelId: opt.model });
  if (rpcErr(r)) finish(1, { type: 'error', text: `model "${opt.model}" was refused: ${rpcErr(r)} (agy models lists them)` });
}
out({ type: 'init', session_id: sessionId, model: opt.model || null, resumed });
// A refused permission ends the engine's turn without an answer. Tell it why, in the same conversation, and let it
// finish without that tool (at most 3 times); its answer is then the result.
const total = { input: 0, output: 0, thinking: 0, cached: 0 };
let prompt = opt.prompt; let stop = null;
for (let round = 0; round < 4; round++) {
  refusals = []; text = '';
  const r = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
  if (rpcErr(r)) finish(1, { type: 'error', text: /auth/i.test(rpcErr(r)) ? 'Antigravity is not signed in: run `agy` once and log in with Google' : `agy: ${rpcErr(r)}` });
  const u = r.result?.usage || {};
  total.input += u.inputTokens || 0; total.output += u.outputTokens || 0; total.thinking += u.thoughtTokens || 0; total.cached += u.cachedReadTokens || 0;
  stop = r.result?.stopReason;
  if (stop !== 'end_turn' || text.trim() || !refusals.length || round === 3) break;
  out({ type: 'note', text: `refused ${refusals.length} tool call(s); asking for the answer without them` });
  prompt = writeRoots.length
    ? `[conn-live] This job may only edit files inside ${writeRoots.join(', ')}, one file at a time under a lease. These tool calls were refused and will be refused again: ${refusals.join('; ')}. Do not retry them, and never delete, move, rename, run commands or reach outside those folders. Finish the original request with what you can do, and give your answer now (say plainly what you could not do).`
    : `[conn-live] This job is strictly read-only. These tool calls were refused and will be refused again: ${refusals.join('; ')}. Do not retry them or anything that writes, edits, deletes, runs commands or reaches outside the folders named in the request. Finish the original request with what you can read, and give your answer now (say plainly what you could not do).`;
}
finish(stop === 'end_turn' ? 0 : 1, { type: 'result', ok: stop === 'end_turn' && !!text.trim(), stop, text: text.trim(), session_id: sessionId, usage: total });
