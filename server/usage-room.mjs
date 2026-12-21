// The usage ledger inside a running room (contract v1.11): harvests run in a child process (a transcript can be
// hundreds of MB: never on the room's event loop), one at a time, coalesced; summaries are computed here from
// usage.jsonl, which is small. usage.summary (the Telemetry panel), usage.snapshot (an agenda item's spend, one quiet
// USAGE line on the feed) and room.end (artifacts/usage-report.md) use it.
import './legacy-env.mjs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { itemLine, itemsOf, liveRecords, mergeRecords, readLedger, runsOf, summarize, toMarkdown } from './usage.mjs';

const USAGE_URL = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'usage.mjs')).href;
const STALE_MS = 15_000; // usage.summary harvests again when the last harvest is older than this
const TIMEOUT_MS = 120_000;

export function createUsageMeter(ctx) {
  let running = null; let again = false; let last = 0; let lastNotes = []; let lastError = null;
  // transcripts: off in fake-provider runs (tests) unless the test points at fixture roots; config usage.sessions false turns them off
  const transcripts = () => ctx.config.usage?.sessions !== false
    && (process.env.CONN_LIVE_FAKE_PROVIDERS !== '1' || !!process.env.CONN_LIVE_CLAUDE_PROJECTS || !!process.env.CONN_LIVE_CODEX_SESSIONS);
  function runOnce(live) {
    const code = `const { harvest } = await import(${JSON.stringify(USAGE_URL)}); const h = await harvest(process.argv[1], { live: process.argv[2] === '1', transcripts: process.argv[3] === '1' }); process.stdout.write(JSON.stringify({ added: h.added, changed: h.changed, notes: h.notes }));`;
    return new Promise((resolve) => {
      execFile(process.execPath, ['--input-type=module', '-e', code, ctx.dir, live ? '1' : '0', transcripts() ? '1' : '0'], { timeout: TIMEOUT_MS, maxBuffer: 4e6, env: process.env }, (e, out) => {
        last = Date.now();
        if (e) { lastError = String(e.message || e).split('\n')[0].slice(0, 300); resolve({ error: lastError }); return; }
        lastError = null;
        try { const r = JSON.parse(out); lastNotes = r.notes || []; resolve(r); } catch { resolve({}); }
      });
    });
  }
  /** Harvest now (one at a time: a call while one runs waits for the next pass) */
  function refresh({ live = ctx.state.status === 'active' } = {}) {
    if (running) { again = true; return running; }
    running = (async () => {
      let r;
      do { again = false; r = await runOnce(live); } while (again);
      return r;
    })().finally(() => { running = null; });
    return running;
  }
  const kick = () => { if (!running && Date.now() - last > STALE_MS) refresh().catch(() => {}); };
  /** The summary from the ledger as it is: { run (latest), items, summary, all } */
  async function summary({ item, run } = {}) {
    const events = readEvents();
    const runs = runsOf(events, { live: ctx.state.status === 'active', now: ctx.now() });
    const { marks, names } = itemsOf(events);
    for (const it of ctx.agenda?.list?.() || []) names[it.id] ??= it.text;
    // S23 B313: the ledger, with the room's own events merged over it, so what is paid is current at this read: the
    // ledger is only as new as the last harvest (in the S22 room, the item-3 snapshot's, minutes old when the panel
    // opened). The headline and the footer both read this, so they say the same amount
    const records = mergeRecords(readLedger(ctx.dir), liveRecords(events, ctx.config, { runs, marks }));
    const r = run ?? runs.at(-1)?.n ?? null;
    const names_ = Object.fromEntries(ctx.config.participants.map((p) => [p.id, p.name]));
    const s = summarize(records, { runs, items: names, run: r, item, names: names_ });
    const all = summarize(records, { runs, items: names, names: names_ });
    return { run: r, runs: runs.map((x) => ({ n: x.n, start: new Date(x.start).toISOString(), end: new Date(x.end).toISOString(), open: !!x.open })),
      summary: s, all: { total: all.total, hours: all.hours, per_hour: all.per_hour, paid: { cost_usd: all.paid.cost_usd, per_hour: all.paid.per_hour } }, notes: lastNotes, harvested_at: last ? new Date(last).toISOString() : null, ...(lastError ? { error: lastError } : {}) };
  }
  function readEvents() {
    try { return readLedger(path.join(ctx.dir, 'events.jsonl')); } catch { return []; }
  }
  /** An item's spend now: harvest, then one quiet USAGE line on the feed (no chat, nothing in the agenda) */
  async function snapshot({ item, by = 'system' } = {}) {
    await refresh();
    const { marks, names } = itemsOf(readEvents());
    const now = ctx.agenda?.list?.().find((it) => it.status === 'now');
    if (now) names[now.id] ??= now.text;
    const id = item ?? (marks.length ? marks.at(-1).item : now?.id) ?? 'none';
    const s = await summary({ item: String(id) });
    const line = itemLine(s.summary, id, names[id]);
    const { by_service: services, ...paid } = s.summary.paid; const { by_agent: planAgents, ...plan } = s.summary.plan;
    ctx.bus.emit(by, 'USAGE', line, { data: { snapshot: true, item: id, run: s.run, paid: { ...paid, by_service: services }, plan: { ...plan, by_agent: planAgents },
      build: { calls: s.summary.build.calls, input: s.summary.build.input, input_cached: s.summary.build.input_cached, output: s.summary.build.output, cost_usd: s.summary.build.cost_usd },
      total: s.summary.total, by_component: s.summary.by_component, by_agent: s.summary.by_agent } });
    return { item: id, line, paid: s.summary.paid.cost_usd, total: s.summary.total };
  }
  /** room.end: harvest, then artifacts/usage-report.md beside the deliverables */
  async function report(by = 'system') {
    await refresh({ live: false });
    const s = await summary();
    const md = toMarkdown(s.summary, { title: `Usage: ${ctx.config.title || 'this room'}${s.run ? `, run ${s.run}` : ''}`, notes: s.notes });
    await ctx.artifacts.write('usage-report.md', Buffer.from(md), by, { reason: 'the room\'s token spend, harvested at the end' });
    return { name: 'usage-report.md', total: s.summary.total };
  }
  /** usage.tag (B52): mark work as build (outside the meeting) or meeting by a pattern, written to config usage.work;
   *  the next harvest stamps every matching record again. -> { work: { pattern: kind } } */
  async function tag({ match, work }) {
    let out = {};
    await ctx.store.serial('config.json', async () => {
      const text = await ctx.store.readText('config.json');
      const raw = text.trim() ? JSON.parse(text) : {};
      raw.usage = { ...(raw.usage || {}) }; raw.usage.work = { ...(raw.usage.work || {}) };
      if (work === 'clear') delete raw.usage.work[match]; else raw.usage.work[match] = work;
      out = raw.usage.work;
      await ctx.store.write('config.json', JSON.stringify(raw, null, 2) + '\n', { held: true });
    });
    ctx.config.usage = { ...(ctx.config.usage || {}), work: out };
    refresh().catch(() => {});
    return { work: out };
  }
  return { refresh, kick, summary, snapshot, report, tag };
}
