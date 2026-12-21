// The reference remote agent (contract v1.3; docs/design/remote-agents.md): `conn-live agent join <room-url>
// --token-file <path> --runtime <id>`. Outbound only: it says hello, long-polls for work, claims one task at a time,
// runs it with a local read-only adapter (server/runtimes.mjs), renews the lease, streams steps and posts the result.
// It never prints the token or hands it to a child, reconnects with backoff, exits on 401 and when the room ends, and
// releases its claim on shutdown. The same client is how a laptop will run jobs for a hosted room.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADAPTERS, runOnce, probeOf } from './runtimes.mjs';

const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version; } catch { return '0'; } })();
const sleep = (ms, signal) => new Promise((r) => { const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
export class Fatal extends Error {}
const DOC = /<doc\s+name="([^"\n]{1,120})"\s*>\n?([\s\S]*?)\n?<\/doc>/i;

// the token file: must exist, hold one token, and not be readable by group or others
export function readToken(file) {
  let st; try { st = fs.statSync(file); } catch { throw new Fatal(`token file not found: ${file}`); }
  if (!st.isFile()) throw new Fatal(`not a file: ${file}`);
  if (process.platform !== 'win32' && (st.mode & 0o077)) throw new Fatal(`${file} is readable by others (mode ${(st.mode & 0o777).toString(8)}): run chmod 600 ${file}`);
  const t = fs.readFileSync(file, 'utf8').trim();
  if (!/^flagt_[A-Za-z0-9_-]{20,}$/.test(t)) throw new Fatal(`${file} does not hold an agent token (it starts with flagt_; mint one in Settings > Agents)`);
  return t;
}

// split a runtime's answer into text and an optional <doc name="...">...</doc>
export function splitDoc(text) {
  const m = String(text).match(DOC);
  if (!m) return { text: String(text).trim(), doc: null };
  const rest = String(text).replace(m[0], '').trim();
  return { text: rest || `Wrote ${m[1]}.`, doc: { name: m[1].trim(), content: m[2] } };
}

export async function join({ url, tokenFile, runtime, model, cwd, timeoutS = 300, log = (m) => console.error(m), signal, probe } = {}) {
  let base;
  try { base = new URL(url); } catch { throw new Fatal(`not a URL: ${url}`); }
  if (!/^https?:$/.test(base.protocol)) throw new Fatal('the room URL must be http:// or https://');
  base = base.href.replace(/\/+$/, '');
  const a = ADAPTERS[runtime];
  if (!a) throw new Fatal(`runtime "${runtime}" has no local adapter here (${Object.keys(ADAPTERS).join(', ')})`);
  // the engine's own preflight runs before joining (hermes: never Grok / xAI); its pinned model is what hello reports,
  // so the room's scope guard checks the model this machine will really use, and runOnce repeats it before every task
  if (a.preflight) {
    try { const p = await a.preflight({ model }); if (!model && p?.model) model = p.model; } catch (e) { throw new Fatal(`${runtime} refused to start: ${e.message}`); }
  }
  const token = readToken(tokenFile);
  // v1.5 preflight: the engine is installed and signed in here, before the room is promised a join. A sign-out is a
  // clear message on this machine and a refusal the room shows (hello with not_ready), then an exit.
  const st = await (probe || probeOf)(a, { fresh: true });
  const notReady = !st?.installed ? `${a.label || runtime} is not installed on this machine` : st.signed_in === false ? (a.signin || `${a.label || runtime} on this machine is not signed in`) : st.blocked ? (st.note || `${a.label || runtime} is blocked here`) : null;
  if (notReady) {
    await fetch(`${base}/api/agents/hello`, { method: 'POST', signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ runtime, ...(model ? { model } : {}), client: 'conn-live agent', version: VERSION, host: os.hostname().slice(0, 100), not_ready: notReady.slice(0, 300) }) }).catch(() => {});
    throw new Fatal(notReady);
  }
  if (st.signed_in == null) log(`could not tell whether ${a.label || runtime} is signed in here; joining anyway`);
  const workdir = cwd ? path.resolve(cwd) : fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-agent-'));
  if (!fs.existsSync(workdir)) throw new Fatal(`--cwd ${workdir} does not exist`);

  // detached: not cut by shutdown (the release on the way out)
  async function call(method, p, body, { timeoutMs = 20_000, detached = false } = {}) {
    const ac = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal && !detached ? [signal] : [])]);
    const r = await fetch(base + p, { method, signal: ac, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const txt = await r.text(); let d; try { d = JSON.parse(txt); } catch { d = { error: txt.slice(0, 200) }; }
    if (!r.ok) throw Object.assign(new Error(d.error || `HTTP ${r.status}`), { status: r.status, body: d });
    return d;
  }
  const hello = () => call('POST', '/api/agents/hello', { runtime, ...(model ? { model } : {}), client: 'conn-live agent', version: VERSION, host: os.hostname().slice(0, 100) });

  let me = null; let backoff = 1000; let current = null; // { claim, stop }
  const fatal = (e) => { if (e.status === 401) return new Fatal(`the room refused the token: ${e.message}`); if (e.status === 403) return new Fatal(`refused: ${e.message}`); if (e.status === 409 && /minted for runtime/.test(e.message)) return new Fatal(e.message); return null; };

  async function runTask(item) {
    let claimed;
    try { claimed = await call('POST', '/api/agents/claim', { task: item.task }); } catch (e) {
      if (e.status === 428) { me = null; return; }
      if (e.status === 409 || e.status === 404) return; // someone else's now, or gone
      throw e;
    }
    const { claim, work } = claimed;
    const lease = Math.max(3000, claimed.lease_ms || 60_000);
    log(`claimed ${work.task}: ${work.ask.slice(0, 100)}`);
    let lost = false; const pending = [];
    const run = runOnce(a, { prompt: work.prompt, cwd: workdir, dirs: [workdir], model, timeoutMs: timeoutS * 1000,
      onStep: (s) => pending.push({ label: String(s.label).replace(/\s+/g, ' ').slice(0, work.limits?.label || 300), ...(s.tool ? { tool: String(s.tool).slice(0, 64) } : {}) }) });
    current = { claim, stop: run.stop };
    const renew = setInterval(() => { call('POST', '/api/agents/renew', { claim }).catch((e) => { if (e.status === 409 || e.status === 401) { lost = true; log(`lost the claim on ${work.task}: ${e.message}`); run.stop(); } }); }, Math.floor(lease / 3));
    const flush = async () => { while (pending.length && !lost) { const batch = pending.splice(0, work.limits?.steps_per_call || 20); await call('POST', '/api/agents/steps', { claim, steps: batch }).catch((e) => { if (e.status === 409) lost = true; }); } };
    const stepper = setInterval(() => { flush().catch(() => {}); }, 700);
    // a finished answer is never thrown away on a network blip: the lease keeps being renewed and the same
    // (idempotent) post is retried until the room takes it or says the claim is gone
    const settle = async (p, body) => {
      for (let wait = 1000; ;) {
        try { return await call('POST', p, body, { timeoutMs: 60_000 }); } catch (e) {
          const transient = !e.status || e.status >= 500 || e.status === 429;
          if (!transient || lost || signal?.aborted) throw e;
          log(`could not post to the room (${e.status ? `error ${e.status}` : e.message}); retrying in ${Math.round(wait / 1000)}s`);
          await sleep(wait * (0.8 + Math.random() * 0.4), signal);
          wait = Math.min(30_000, wait * 2);
        }
      }
    };
    try {
      const out = await run.done;
      clearInterval(stepper);
      if (signal?.aborted) return; // shutting down: the claim is released on the way out
      if (lost) { current = null; return; }
      await flush().catch(() => {});
      const max = work.limits?.result_chars || 20_000;
      if (!out.ok) {
        await settle('/api/agents/fail', { claim, error: out.text.slice(0, 2000) }).catch((e) => log(`could not report the failure: ${e.message}`));
        log(`failed ${work.task}: ${out.text.slice(0, 160)}`);
        current = null; return;
      }
      const canDoc = me?.agent?.scope?.includes('docs');
      const { text, doc } = canDoc ? splitDoc(out.text) : { text: out.text, doc: null };
      try {
        await settle('/api/agents/result', { claim, text: text.slice(0, max), ...(doc ? { doc } : {}) });
      } catch (e) {
        if (!doc || ![400, 403, 409, 413].includes(e.status) || /claim/.test(e.message)) {
          if (e.status === 409 || e.status === 404) { log(`${work.task} is no longer ours: ${e.message}`); current = null; return; }
          throw e;
        }
        // the doc could not be written (the human wrote it last, a bad name, too big): the text still lands, with the doc in it
        await settle('/api/agents/result', { claim, text: `${text}\n\n(The doc ${doc.name} could not be written: ${e.message})\n\n${doc.content}`.slice(0, max) });
      }
      current = null;
      log(`delivered ${work.task}${doc ? ` with ${doc.name}` : ''}`);
    } finally { clearInterval(renew); clearInterval(stepper); }
  }

  signal?.addEventListener('abort', () => current?.stop(), { once: true });
  try {
    while (!signal?.aborted) {
      try {
        if (!me) { me = await hello(); log(`joined "${me.room.title}" (${me.room.scope} room) as ${me.agent.name}; waiting for work`); }
        const w = await call('GET', '/api/agents/work?wait=25', null, { timeoutMs: 40_000 });
        backoff = 1000;
        if (w.ended) { log('the room ended'); return { ended: true }; }
        if (w.paused) { await sleep(10_000, signal); continue; }
        for (const item of w.items || []) { if (signal?.aborted) break; await runTask(item); }
      } catch (e) {
        if (signal?.aborted) break;
        const f = fatal(e); if (f) throw f;
        if (e.status === 428) { me = null; continue; }
        const wait = e.status === 429 ? Math.max(1000, Number(e.body?.retry_after || 5) * 1000) : backoff;
        log(`${e.status ? `error ${e.status}` : 'cannot reach the room'}: ${e.message}; retrying in ${Math.round(wait / 1000)}s`);
        await sleep(wait * (0.8 + Math.random() * 0.4), signal);
        backoff = Math.min(30_000, backoff * 2);
        if (!e.status) me = null; // a reconnect says hello again
      }
    }
  } finally {
    if (current) { current.stop(); await call('POST', '/api/agents/release', { claim: current.claim }, { timeoutMs: 5000, detached: true }).then(() => log('released the claim')).catch(() => {}); }
    if (!cwd) fs.rmSync(workdir, { recursive: true, force: true });
  }
  return { stopped: true };
}
