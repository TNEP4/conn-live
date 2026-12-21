#!/usr/bin/env node
// Thin-host latency probe (backlog B13). Sends the exact requests the live thin room sends (server/thin-host.mjs
// openaiBrain: same instructions, same turn message built from the same room fold, same forced host_decision tool,
// same model and settings) for the human turns a live room logged THIN lines for, and records each call's latency
// with no 6 s cut-off, so the real tail is visible.
//
//   node scripts/thin-latency-probe.mjs <session-dir> [--since <iso>] [--variants base,nano54,...] [--n 3]
//       [--gap <s>] [--order interleave|serial] [--timeout 30] [--out results.jsonl] [--budget 0.5]
//   node scripts/thin-latency-probe.mjs summary <results.jsonl>... [--md]
//
// A variant is the live request with one change (see VARIANTS). --gap waits between calls (the live room sends one
// call every 20 to 60 s; the replay bench sent them back to back; a gap over 4 s also means a new connection, since
// Node's fetch drops an idle keep-alive socket after 4 s).
// Per call it records: wall ms (fetch start to parsed JSON, what thin-room measures), headers ms (time to response
// headers), openai-processing-ms (the server's own figure), whether a new TCP/TLS connection was opened, tokens, cost.
// The session folder is only read. Never prints the key.
import fs from 'node:fs';
import path from 'node:path';
import dc from 'node:diagnostics_channel';
import { extract } from './host-replay.mjs';
import { makeBrain, OPENAI_PRICES } from '../server/thin-host.mjs';

const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };

/** brain name + a body patch: the live request is "base" */
export const VARIANTS = {
  base: { brain: 'openai1:gpt-6-luna', patch: null }, // exactly the live request (reasoning effort "none")
  noeffort: { brain: 'openai1:gpt-6-luna', patch: (b) => { delete b.reasoning; } }, // the model's default effort
  cachekey: { brain: 'openai1:gpt-6-luna', patch: (b) => { b.prompt_cache_key = 'conn-live-thin-host'; } },
  low: { brain: 'openai1:gpt-6-luna', patch: (b) => { b.reasoning = { effort: 'low' }; } },
  nostrict: { brain: 'openai1:gpt-6-luna', patch: (b) => { b.tools = b.tools.map((t) => ({ ...t, strict: false })); } },
  required: { brain: 'openai1:gpt-6-luna', patch: (b) => { b.tool_choice = 'required'; } },
  stored: { brain: 'openai1:gpt-6-luna', patch: (b) => { b.store = true; } },
  priority: { brain: 'openai1:gpt-6-luna', patch: (b) => { b.service_tier = 'priority'; } },
  nano54: { brain: 'openai1:gpt-5.4-nano', patch: null },
  mini41: { brain: 'openai1:gpt-4.1-mini', patch: null },
  nano5: { brain: 'openai1:gpt-5-nano', patch: null },
};

// what each call did on the wire, filled by the fetch wrapper and undici's diagnostics channel
let current = null;
dc.subscribe('undici:client:connected', () => { if (current) current.new_conn = true; });

function wrapFetch(patchOf) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const body = JSON.parse(init.body);
    patchOf()?.(body);
    const rec = current;
    rec.body_bytes = Buffer.byteLength(JSON.stringify(body));
    const t0 = performance.now();
    const res = await real(url, { ...init, body: JSON.stringify(body) });
    rec.headers_ms = Math.round(performance.now() - t0);
    rec.status = res.status;
    rec.processing_ms = Number(res.headers.get('openai-processing-ms')) || null;
    rec.service_tier_hdr = res.headers.get('openai-service-tier') || null;
    const text = await res.text();
    rec.fetch_ms = Math.round(performance.now() - t0);
    try { rec.service_tier = JSON.parse(text).service_tier || null; } catch { /* not JSON */ }
    return new Response(text, { status: res.status, headers: res.headers });
  };
}

async function probe(dir, o) {
  const since = o.since || '2026-12-10T06:48';
  const events = readJsonl(path.join(dir, 'events.jsonl'));
  const thin = events.filter((e) => e.tag === 'THIN' && e.ts >= since);
  const liveBySeq = new Map(thin.map((e) => [e.data.turn.seq, e.data]));
  const turns = extract(dir).filter((t) => liveBySeq.has(t.seq));
  if (!turns.length) throw new Error('no THIN turns found');
  const names = String(o.variants || 'base').split(',');
  const n = Number(o.n || 1); const gap = Number(o.gap || 0) * 1000; const timeout = Number(o.timeout || 30) * 1000;
  const budget = Number(o.budget || 0.5);
  const brains = {};
  for (const v of names) {
    if (!VARIANTS[v]) throw new Error(`unknown variant ${v}`);
    brains[v] = await makeBrain(VARIANTS[v].brain);
    await brains[v].reset(turns[0].state); // the crew, host and human are the same for every turn
  }
  let active = null;
  wrapFetch(() => active?.patch);
  const out = o.out ? fs.createWriteStream(o.out, { flags: 'a' }) : null;
  const jobs = [];
  if (o.order === 'serial') { for (const v of names) for (let r = 0; r < n; r++) for (const t of turns) jobs.push([v, r, t]); } else { for (let r = 0; r < n; r++) for (const t of turns) for (const v of names) jobs.push([v, r, t]); }
  let spent = 0;
  process.stderr.write(`${turns.length} turns x ${names.length} variants x ${n} = ${jobs.length} calls, gap ${gap / 1000} s\n`);
  for (const [i, [v, rep, t]] of jobs.entries()) {
    if (spent > budget) { process.stderr.write(`budget $${budget} reached, stopping\n`); break; }
    active = VARIANTS[v];
    current = { variant: v, rep, seq: t.seq, text: t.text.slice(0, 60), new_conn: false };
    const live = liveBySeq.get(t.seq);
    const t0 = performance.now();
    let r = null; let error = null;
    try { r = await brains[v].decide({ text: t.text }, t.state, { signal: AbortSignal.timeout(timeout) }); } catch (e) { error = String(e.message || e).slice(0, 160); }
    const rec = { ...current, ms: Math.round(performance.now() - t0), error, at: new Date().toISOString(),
      usage: r?.usage || null, cost_usd: r?.cost_usd ?? null, decision: r ? (r.actions.map((a) => `${a.name}:${a.args.to || a.args.panel || a.args.artifact || ''}`).join(',') || (r.say ? 'say' : 'silent')) : null,
      live: { ms: live.ms, error: live.error, input: live.usage?.input ?? null, decision: live.decision } };
    spent += rec.cost_usd || 0;
    out?.write(`${JSON.stringify(rec)}\n`);
    process.stderr.write(`${i + 1}/${jobs.length} ${v} seq ${t.seq} ${rec.ms} ms (server ${rec.processing_ms ?? '-'}${rec.new_conn ? ', new conn' : ''}) in ${rec.usage?.input ?? '-'}/${live.usage?.input ?? '-'} live${error ? ` ERR ${error}` : ''}\n`);
    if (gap && i < jobs.length - 1) await sleep(gap);
  }
  out?.end();
  process.stderr.write(`spent ~$${spent.toFixed(4)}\n`);
}

function summary(files, { md = false } = {}) {
  const rows = files.flatMap((f) => readJsonl(f).map((r) => ({ ...r, file: path.basename(f, '.jsonl') })));
  const groups = new Map();
  for (const r of rows) { const k = `${r.file} ${r.variant}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const head = ['run variant', 'calls', 'p50 ms', 'p95 ms', 'max ms', '>6 s', 'server p50', 'server p95', 'server max', 'new conn', 'cached in', '$'];
  const lines = [md ? `| ${head.join(' | ')} |\n|${head.map(() => '---').join('|')}|` : head.join('\t')];
  for (const [k, g] of groups) {
    const ok = g.filter((r) => !r.error); const ms = ok.map((r) => r.ms); const sv = ok.map((r) => r.processing_ms).filter(Boolean);
    const cells = [k, g.length, pct(ms, 50), pct(ms, 95), Math.max(...ms), `${g.filter((r) => r.error || r.ms > 6000).length}`, pct(sv, 50), pct(sv, 95), Math.max(...sv),
      g.filter((r) => r.new_conn).length, `${ok.filter((r) => r.usage?.cached).length}/${ok.length}`, (g.reduce((a, r) => a + (r.cost_usd || 0), 0)).toFixed(4)];
    lines.push(md ? `| ${cells.join(' | ')} |` : cells.join('\t'));
  }
  console.log(lines.join('\n'));
}

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; o[k] = v; } else o._.push(a); }
  return o;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...rest] = process.argv.slice(2);
  const o = args(cmd === 'summary' ? rest : [cmd, ...rest]);
  (cmd === 'summary' ? Promise.resolve(summary(o._, { md: !!o.md })) : probe(path.resolve(o._[0]), o)).catch((e) => { console.error(e.message); process.exit(1); });
}
