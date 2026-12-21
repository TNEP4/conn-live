#!/usr/bin/env node
// Listening probe: how fast does a room event reach an agent, per transport, and how many bytes does each
// transport hand the agent? Runs against a SCRATCH room (never a live one): start one first, e.g.
//   CONN_LIVE_HOME=/tmp/flhome conn-live new /tmp/room && CONN_LIVE_HOME=/tmp/flhome conn-live start /tmp/room --port 4494
//   CONN_LIVE_HOME=/tmp/flhome node scripts/listen-probe.mjs --port 4494 [--n 20] [--json]
// No model is called: events are made with artifact.flag (a FLAG line every transport carries) and task.create to a
// minted remote agent. Measured per transport: event made (just before the POST) to line seen by the listener.
//   watch      `conn-live watch` (tails events.jsonl, 250 ms poll, filtered), stdout of a child process
//   feed-f     `conn-live feed -f` (tails feed.log, 250 ms poll, unfiltered)
//   tx-f       `conn-live transcript -f` (HTTP long-poll on transcript.read wait)
//   fs.watch   native fs.watch on events.jsonl (what a kernel-notified file follower would get)
//   sse        GET /api/stream (the app's push channel)
//   agent-poll GET /api/agents/work?wait=25 (the remote agent protocol's long-poll), event = task.create to it
//   mcp        `conn-live mcp` stdio: tools/list size, and a transcript_read wait call as a long-poll follower
//   cli-spawn  one `conn-live status` invocation (the floor of any CLI polling loop: poll latency = interval/2 + this)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(REPO, 'bin', 'conn-live.mjs');
const argv = process.argv.slice(2);
const flag = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const PORT = Number(flag('port', 4494));
const N = Number(flag('n', 20));
if ([4477, 4482].includes(PORT)) { console.error('refusing a live room port'); process.exit(2); }
const HOME = process.env.CONN_LIVE_HOME || path.join(os.homedir(), '.conn-live');
const rt = JSON.parse(fs.readFileSync(path.join(HOME, `port-${PORT}.json`), 'utf8'));
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'x-conn-token': rt.token };
const APP = { ...H, Origin: BASE }; // the app channel (the human)
const env = { ...process.env, CONN_LIVE_HOME: HOME, CONN_LIVE_PORT: String(PORT) };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const act = async (name, args = {}, headers = H) => {
  const r = await fetch(`${BASE}/api/do/${name}`, { method: 'POST', headers, body: JSON.stringify({ args }) });
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${name} ${r.status} ${d.error}`); return d;
};

// ---- listeners: each records (marker -> ms when seen) and the bytes it delivered ----
const seen = {}; const bytes = {}; const lines = {};
const mark = (tr, text) => {
  bytes[tr] = (bytes[tr] || 0) + Buffer.byteLength(text); lines[tr] = (lines[tr] || 0) + 1;
  for (const m of text.matchAll(/probe-(\d+)-(on|off|task)/g)) { const k = `${m[1]}-${m[2]}`; (seen[tr] ||= {}); if (seen[tr][k] == null) seen[tr][k] = performance.now(); }
};
const children = [];
function child(tr, args) {
  const c = spawn(process.execPath, [BIN, ...args], { env, cwd: rt.dir, stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(c); let buf = '';
  c.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { mark(tr, buf.slice(0, i + 1)); buf = buf.slice(i + 1); } });
}
child('watch', ['watch', rt.dir]);
child('feed-f', ['feed', '-f', '-n', '0', rt.dir]);
child('tx-f', ['transcript', '-f']);
// native fs.watch on events.jsonl
const evFile = path.join(rt.dir, 'events.jsonl'); let evPos = fs.statSync(evFile).size;
const fw = fs.watch(evFile, () => { const st = fs.statSync(evFile); if (st.size <= evPos) return; const b = Buffer.alloc(st.size - evPos); const fd = fs.openSync(evFile, 'r'); fs.readSync(fd, b, 0, b.length, evPos); fs.closeSync(fd); evPos = st.size; mark('fs.watch', b.toString()); });
// SSE
const sseAbort = new AbortController();
(async () => {
  const r = await fetch(`${BASE}/api/stream?tab=probe`, { headers: { 'x-conn-token': rt.token }, signal: sseAbort.signal });
  const rd = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) { const { value, done } = await rd.read().catch(() => ({ done: true })); if (done) break; buf += dec.decode(value); let i;
    while ((i = buf.indexOf('\n\n')) >= 0) { const msg = buf.slice(0, i); buf = buf.slice(i + 2); mark('sse', msg); } }
})().catch(() => {});

// remote agent: mint (as the human), hello, long-poll
const minted = await act('agents.mint', { name: `Probe${Date.now() % 100000}`, runtime: 'claude-code' }, APP);
const agentId = minted.agent?.id || minted.id; const agentToken = minted.token;
const AH = { 'Content-Type': 'application/json', Authorization: `Bearer ${agentToken}` };
await fetch(`${BASE}/api/agents/hello`, { method: 'POST', headers: AH, body: JSON.stringify({ runtime: 'claude-code', client: 'listen-probe' }) });
let polling = true;
(async () => { while (polling) {
  const r = await fetch(`${BASE}/api/agents/work?wait=25`, { headers: AH }).catch(() => null); if (!r) { await sleep(200); continue; }
  const t = await r.text(); if (!t.includes('probe-')) { if (r.status === 429) await sleep(500); continue; } mark('agent-poll', t);
  // claim and fail each item so the queue drains (a real agent would work it)
  for (const it of JSON.parse(t).items || []) { const c = await fetch(`${BASE}/api/agents/claim`, { method: 'POST', headers: AH, body: JSON.stringify({ task: it.task }) }).then((x) => x.json()).catch(() => ({}));
    if (c.claim) { bytes['agent-claim'] = (bytes['agent-claim'] || 0) + Buffer.byteLength(JSON.stringify(c.work || {})); await fetch(`${BASE}/api/agents/fail`, { method: 'POST', headers: AH, body: JSON.stringify({ claim: c.claim, error: 'latency probe' }) }); } }
} })();

// MCP: tools/list size and a long-poll follower through transcript_read
const mcp = spawn(process.execPath, [BIN, 'mcp'], { env, cwd: rt.dir, stdio: ['pipe', 'pipe', 'ignore'] }); children.push(mcp);
let mbuf = ''; const pend = new Map(); let mid = 0;
mcp.stdout.on('data', (d) => { mbuf += d; let i; while ((i = mbuf.indexOf('\n')) >= 0) { const l = mbuf.slice(0, i); mbuf = mbuf.slice(i + 1); try { const m = JSON.parse(l); pend.get(m.id)?.(m, l); pend.delete(m.id); } catch { /* not json */ } } });
const rpc = (method, params) => new Promise((res) => { const id = ++mid; pend.set(id, (m, raw) => res({ m, raw })); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'listen-probe', version: '0' } });
mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
const tl = await rpc('tools/list', {});
const mcpTools = { count: tl.m.result.tools.length, bytes: Buffer.byteLength(JSON.stringify(tl.m.result.tools)) };
// round trip of a small read through MCP (x10)
const mcpRt = []; for (let i = 0; i < 10; i++) { const t = performance.now(); await rpc('tools/call', { name: 'lease_list', arguments: {} }); mcpRt.push(performance.now() - t); }
let mcpRev = (JSON.parse((await rpc('tools/call', { name: 'transcript_read', arguments: { last: 1 } })).m.result.content[0].text).rev) || 0;
let mcpOn = true;
(async () => { while (mcpOn) { const { m } = await rpc('tools/call', { name: 'transcript_read', arguments: { after: mcpRev, wait: 25 } }); const t = m.result?.content?.[0]?.text || ''; try { mcpRev = JSON.parse(t).rev ?? mcpRev; } catch { /* keep */ } mark('mcp-wait', t); } })();

// CLI spawn floor (x10)
const cli = []; for (let i = 0; i < 10; i++) { const t = performance.now(); await new Promise((r) => execFile(process.execPath, [BIN, 'status'], { env, cwd: rt.dir }, r)); cli.push(performance.now() - t); }
// raw HTTP round trip of a read action (x10), the floor of an in-process poller
const httpRt = []; for (let i = 0; i < 10; i++) { const t = performance.now(); await act('lease.list'); httpRt.push(performance.now() - t); }

// an artifact to flag
fs.writeFileSync(path.join(rt.dir, 'artifacts', 'probe.md'), '# Probe\n\nA scratch doc for the listening probe.\n');
await sleep(2500);
for (const k of Object.keys(bytes)) { bytes[k] = 0; lines[k] = 0; } // count only the probe's own traffic

// ---- the run: N flag toggles and N tasks to the remote agent, 1.5 s apart ----
const t0 = {};
for (let i = 0; i < N; i++) {
  for (const on of [true, false]) {
    const k = `${i}-${on ? 'on' : 'off'}`; t0[k] = performance.now();
    await act('artifact.flag', { name: 'probe.md', on, note: `probe-${i}-${on ? 'on' : 'off'}` }, APP).catch((e) => console.error(e.message));
    await sleep(700);
  }
  const k = `${i}-task`; t0[k] = performance.now();
  await act('task.create', { to: agentId, ask: `probe-${i}-task: ignore, a latency probe` }).catch((e) => console.error(e.message));
  await sleep(700);
}
await sleep(3000);

// ---- report ----
const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]); };
const rows = [];
for (const tr of ['fs.watch', 'sse', 'watch', 'feed-f', 'tx-f', 'mcp-wait', 'agent-poll']) {
  const d = []; let missed = 0;
  for (const [k, t] of Object.entries(t0)) { if (tr === 'agent-poll' ? !k.endsWith('task') : !k.endsWith('on')) continue; /* the off line carries no note */ const s = seen[tr]?.[k]; if (s == null) missed++; else d.push(s - t); }
  rows.push({ transport: tr, n: d.length, missed, p50_ms: q(d, 0.5), p95_ms: q(d, 0.95), max_ms: q(d, 1), bytes: bytes[tr] || 0, lines: lines[tr] || 0 });
}
const out = { port: PORT, n: N, rows, mcp_tools: mcpTools, mcp_call_ms: { p50: q(mcpRt, 0.5), p95: q(mcpRt, 0.95) }, cli_spawn_ms: { p50: q(cli, 0.5), p95: q(cli, 0.95) },
  http_read_ms: { p50: q(httpRt, 0.5), p95: q(httpRt, 0.95) }, work_item_bytes_per_task: Math.round((bytes['agent-claim'] || 0) / N) };
if (argv.includes('--json')) console.log(JSON.stringify(out, null, 2));
else {
  console.log(`transport    n   missed  p50ms  p95ms  maxms  bytes  lines   (${N} rounds: ${2 * N} FLAG events, ${N} tasks)`);
  for (const r of rows) console.log(`${r.transport.padEnd(12)} ${String(r.n).padStart(3)} ${String(r.missed).padStart(6)} ${String(r.p50_ms).padStart(6)} ${String(r.p95_ms).padStart(6)} ${String(r.max_ms).padStart(6)} ${String(r.bytes).padStart(6)} ${String(r.lines).padStart(6)}`);
  console.log(`mcp tools/list: ${mcpTools.count} tools, ${mcpTools.bytes} bytes; mcp call p50 ${out.mcp_call_ms.p50} ms; cli spawn p50 ${out.cli_spawn_ms.p50} ms p95 ${out.cli_spawn_ms.p95}; http read p50 ${out.http_read_ms.p50} ms; claimed work item ${out.work_item_bytes_per_task} bytes per task`);
}
polling = false; mcpOn = false; fw.close(); sseAbort.abort();
await act('agents.revoke', { id: agentId }, APP).catch(() => {});
for (const c of children) c.kill('SIGTERM');
setTimeout(() => process.exit(0), 300);
