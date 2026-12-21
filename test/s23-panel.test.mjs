// S23 (21 Dec): the panel and settings items from the S22 test room.
// B313: Telemetry > Usage said "You pay $0.35" over a footer "$0.44 paid" in the same frame (the truth was $0.52): the
//   headline read the ledger as the agenda snapshot's harvest left it (10:36:54), the footer added up its own sum from the
//   events the tab saw, without the agenda keeper, the agents' voices or image reads. Now one number: usage.summary, with
//   the room's own events merged over the ledger at every read, read by both. Audit: docs/usage-audit.md.
// B311: the voice picker's list had a top padding, so a row showed half-cut between the search and the sticky header.
// B312: the side panel's tabs ran under the close X at 440px.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const U = await import('../server/usage.mjs');
const W = await import('../app/src/lib/cost-words.ts');

const T0 = Date.parse('2026-12-21T10:27:28.060Z');
const T = (s) => new Date(T0 + s * 1000).toISOString();
const usageRT = (input, cached, out) => ({ input_tokens: input, output_tokens: out, input_token_details: { cached_tokens: cached, audio_tokens: 0 }, output_token_details: { audio_tokens: 0 } });
const CONFIG = { title: 'S23', participants: [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', model: 'gemini-live-1' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code' },
  { id: 'codex', kind: 'agent', name: 'Codex', runtime: 'codex', model: 'gpt-6.3-astra' }] };
// one of every paid kind the room logs, as the S22 test room logged them
const EVENTS = [
  { seq: 1, ts: T(-170), src: 'system', tag: 'CONNECT', text: 'server ready on http://localhost:1' },
  { seq: 2, ts: T(0), src: 'human', tag: 'CONNECT', text: 'controlling tab is now abc' },
  { seq: 3, ts: T(3), src: 'voice', tag: 'RT', text: 'response.done', data: { response_id: 'r1', status: 'completed', usage: usageRT(10869, 0, 42), cost_usd: 0.00834075, model: 'gemini-live-1' } },
  { seq: 4, ts: T(3.1), src: 'voice', tag: 'RT', text: 'response.done relayed again', data: { response_id: 'r1', status: 'completed', usage: usageRT(10869, 0, 42), cost_usd: 0.00834075, model: 'gemini-live-1' } },
  { seq: 5, ts: T(26), src: 'system', tag: 'RT', text: 'captions', data: { captions: true, model: 'gpt-live-transcribe', seconds: 24, tokens: 0, cost_usd: 0.0068, totals: { captions_seconds: 24, captions_usd: 0.0068 } } },
  { seq: 6, ts: T(30), src: 'human', tag: 'STT', text: 'hello', data: { item_id: 'i1', usage: { type: 'duration', seconds: 4 }, cost_usd: 0.0003 } },
  { seq: 7, ts: T(40), src: 'system', tag: 'THIN', text: 'shadow', data: { mode: 'shadow', brain: 'openai1:gpt-6-luna', cost_usd: 0.0002, usage: { input: 1200, cached: 200, output: 30 } } },
  { seq: 8, ts: T(50), src: 'system', tag: 'KEEP', text: 'agenda', data: { model: 'gpt-6.1-terra', cost_usd: 0.0014, usage: { input: 2600, cached: 0, output: 60 } } },
  { seq: 9, ts: T(60), src: 'director', tag: 'RT', text: 'tts', data: { tts: true, model: 'gemini-3.8-flash-lite-tts', seconds: 4, input_tokens: 40, cost_usd: 0.0016 } },
  { seq: 10, ts: T(70), src: 'system', tag: 'VISION', text: 'x.png read', data: { name: 'x.png', usage: { input_tokens: 2000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 900 } } },
  { seq: 11, ts: T(600), src: 'human', tag: 'END', text: 'session ended' },
  { seq: 12, ts: T(600.007), src: 'system', tag: 'RT', text: 'captions, flushed at the end', data: { captions: true, model: 'gpt-live-transcribe', seconds: 5, tokens: 0, cost_usd: 0.0014, totals: { captions_seconds: 29, captions_usd: 0.0082 } } },
];
const plan = (id, ts, agent, model, input, output) => ({ id, ts, run: 1, agent, component: 'session', provider: 'anthropic', model, input_uncached: 0, input_cached: input, cache_write: 0, output,
  audio_in: 0, audio_out: 0, tools: {}, errors: [], cost_usd: 1.5, cost_basis: U.SUBSCRIPTION, billing: 'plan', work: 'meeting', source: 'x.jsonl' });

test('B313: what you pay is current at every read: the room\'s events merged over a stale ledger', () => {
  const runs = U.runsOf(EVENTS);
  const live = U.liveRecords(EVENTS, CONFIG, { runs });
  assert.equal(live.filter((r) => r.id === 'rt:r1').length, 1, 'a reply relayed twice counts once');
  // the ledger as an earlier harvest left it: the first reply only, and an agent on a plan
  const stale = [live.find((r) => r.id === 'rt:r1'), plan('cc:1', T(20), 'director', 'claude-opus-5-5', 900000, 2000)];
  const before = U.summarize(stale, { runs, run: 1 });
  const s = U.summarize(U.mergeRecords(stale, live), { runs, run: 1 });
  assert.ok(s.paid.cost_usd > before.paid.cost_usd);
  const want = 0.00834075 + 0.0068 + 0.0003 + 0.0002 + 0.0014 + 0.0016 + live.find((r) => r.id.startsWith('vision:')).cost_usd + 0.0014;
  assert.ok(Math.abs(s.paid.cost_usd - want) < 1e-6, `paid ${s.paid.cost_usd} = every paid event (${want})`);
  // the rows of the panel: each the right components, together the headline
  const by = Object.fromEntries(Object.entries(s.paid.by_service).map(([k, v]) => [k, v.cost_usd]));
  assert.deepEqual(Object.keys(by), ['voice', 'transcription', 'captions', 'speech', 'thin', 'other']);
  assert.ok(Math.abs(by.voice - 0.00834075) < 1e-6);
  assert.ok(Math.abs(by.transcription - 0.0003) < 1e-6, 'your words, written down: the STT of the host session');
  assert.ok(Math.abs(by.captions - 0.0082) < 1e-6, 'live captions, the meter flushed 7 ms after END included');
  assert.ok(Math.abs(by.speech - 0.0016) < 1e-6);
  assert.ok(Math.abs(by.thin - 0.0002) < 1e-6);
  assert.ok(Math.abs(by.other - (0.0014 + live.find((r) => r.id.startsWith('vision:')).cost_usd)) < 1e-6, 'small jobs: the agenda keeper and image reads');
  assert.ok(Math.abs(Object.values(by).reduce((a, b) => a + b, 0) - s.paid.cost_usd) < 1e-6);
  // the rate: what is paid over the call's own wall time (10 min)
  assert.equal(s.hours, Math.round((600 / 3600) * 1000) / 1000);
  assert.ok(Math.abs(s.paid.per_hour - s.paid.cost_usd / (600 / 3600)) < 1e-4);
  // an agent on a plan: tokens in "Included in your plans", never in what you pay
  assert.equal(s.plan.by_agent.director.input, 900000);
  assert.equal(s.paid.calls, live.filter((r) => r.run === 1).length);
});

test('B313: the merge keeps what only the harvest knows', () => {
  const live = U.liveRecords(EVENTS, CONFIG);
  const old = { ...live.find((r) => r.id === 'rt:r1'), item: 3 };
  const merged = U.mergeRecords([old], live.map((r) => ({ ...r, item: null })));
  assert.equal(merged.find((r) => r.id === 'rt:r1').item, 3, 'an item from agenda.md stays');
  assert.equal(merged.length, live.length);
});

test('B313: usage.summary in a room reads the live merge', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-s23-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(CONFIG));
  fs.writeFileSync(path.join(dir, 'events.jsonl'), EVENTS.map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'usage.jsonl'), ''); // nothing harvested yet
  const { createUsageMeter } = await import('../server/usage-room.mjs');
  const m = createUsageMeter({ dir, config: CONFIG, state: { status: 'ended' }, now: () => Date.now(), agenda: { list: () => [] } });
  const r = await m.summary();
  assert.equal(r.run, 1);
  assert.ok(r.summary.paid.cost_usd > 0.02, 'paid before any harvest');
  assert.equal(Object.keys(r.summary.paid.by_service).length, 6);
});

test('B313: rows in whole cents add up to the amount above them', () => {
  // the S22 test room at its end (usage.jsonl, run 1): rounded one by one they said $0.68 under $0.69
  const parts = [0.250348, 0.033075, 0.284635, 0.041596, 0.011662, 0.069041];
  const total = parts.reduce((a, b) => a + b, 0);
  const c = W.cents(total, parts);
  assert.equal(c.reduce((a, b) => a + b, 0), Math.round(total * 100));
  assert.equal(W.amountWords(total), '$0.69');
  assert.equal(parts.map((p) => Math.round(p * 100)).reduce((a, b) => a + b, 0), 68, 'what the panel used to show');
  for (let i = 0; i < 200; i++) {
    const ps = Array.from({ length: 1 + (i % 6) }, (_, k) => ((i * 7919 + k * 104729) % 1000) / 7000);
    const t = ps.reduce((a, b) => a + b, 0);
    assert.equal(W.cents(t, ps).reduce((a, b) => a + b, 0), Math.round(t * 100));
  }
  assert.equal(W.amountWords(0.004), 'under 1 cent');
  assert.equal(W.amountWords(0.516), '$0.52');
});

test('B313: one source for "paid": the headline and the footer read the same number, and the app adds none up', () => {
  const tele = src('app/src/components/telemetry.tsx');
  const cost = src('app/src/components/cost.tsx');
  const metrics = src('app/src/lib/metrics.ts');
  const ledger = src('app/src/lib/ledger.ts');
  assert.match(tele, /const paid = paidOf\(useLedger\(\)\);/);
  assert.match(tele, /\{amountWords\(paid\)\} paid/);
  assert.doesNotMatch(tele, /usage\.paid|u\.paid|live estimate/);
  assert.doesNotMatch(metrics, /^\s*paid:/m);
  assert.match(cost, /const data = useLedger\(\);/);
  assert.match(cost, /\{amountWords\(paid\.cost_usd\)\}/);
  assert.match(cost, /centsWords\(shown\[i\], a\.cost_usd\)/);
  assert.match(ledger, /doAction\("usage\.summary"/);
  assert.match(ledger, /export const paidOf = \(l: Ledger \| null\) => \(l\?\.summary\.paid \? l\.summary\.paid\.cost_usd : null\);/);
  assert.match(src('server/usage-room.mjs'), /mergeRecords\(readLedger\(ctx\.dir\), liveRecords\(events, ctx\.config, \{ runs, marks \}\)\)/);
  // "Included in your plans": tokens, never dollars
  const included = cost.slice(cost.indexOf('aria-label="Included in your plans"'), cost.indexOf('{build && build.calls'));
  assert.match(included, /readWrote\(a\)/);
  assert.doesNotMatch(included, /money\(|amountWords\(|cost_usd/);
});

test('B311: the voice list has no padding above it, so its group header sits flush under the search', () => {
  const v = src('app/src/components/voice-art.tsx');
  assert.match(v, /className="min-h-0 flex-1 overflow-y-auto px-1 pb-1" role="listbox" aria-label="Gemini voices"/);
  assert.doesNotMatch(v, /overflow-y-auto p-1"/);
  assert.match(v, /className="sticky top-0 z-10 bg-popover /);
});

test('B312: a wider panel, and tabs that never run under the close X', () => {
  const app = src('app/src/App.tsx');
  const panel = src('app/src/components/panel.tsx');
  assert.match(app, /const panelDefault = layout\.panelTab === "settings" \|\| stageShown \? 456 : 620;/); // (S24 B324: tighter, 456)
  assert.match(panel, /<div className=\{cn\(PANEL_HEAD, "@container\/head"\)\}>/);
  assert.match(panel, /<TabsList aria-label="Panel" className="flex min-w-0 gap-0\.5">/);
  assert.equal(panel.match(/<span className=\{TAB_NAME\}>/g)?.length, 4);
  const at = Number(panel.match(/const TAB_NAME = "@max-\[(\d+)px\]\/head:sr-only";/)?.[1]);
  // measured in Chromium with the built CSS and Geist (S24 B324): the four named tabs, the gap and the two buttons take
  // 427px inside the header's padding; the default 456px panel gives 438px there (1px border each side, px-2)
  assert.ok(at > 427 && at <= 456 - 2 - 16, `names hide under ${at}px`);
  // the buttons keep the header's own right margin: nothing else pads or offsets them
  assert.match(src('app/src/components/primitives.tsx'), /export const PANEL_HEAD = "flex h-12 shrink-0 items-center gap-2 border-b px-2";/);
});
