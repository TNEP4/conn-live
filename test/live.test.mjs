// Opt-in live tests (network, real keys, small cost): npm run test:live
// Mints a realtime client secret, runs one quick search via OpenAI, one claude and one codex read-only job with a
// tiny prompt on cheap models, and one Openverse search. CONN_LIVE_LIVE_IMAGES=1 adds one low-quality OpenAI image.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-live-'));
const DIR = path.join(TMP, 'session');
process.env.CONN_LIVE_HOME = path.join(TMP, 'home');
delete process.env.CONN_LIVE_FAKE_PROVIDERS; delete process.env.CONN_LIVE_CLAUDE; delete process.env.CONN_LIVE_CODEX;
const { startServer } = await import('../server/index.mjs');
const { doAction } = await import('../server/actions.mjs');
const { openaiKey } = await import('../server/config.mjs');

let S;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const job = async (id, ms = 180000) => { const t = Date.now(); for (;;) { const j = S.ctx.jobs.get(id); if (j && ['done', 'failed', 'cancelled'].includes(j.status)) return j; if (Date.now() - t > ms) throw new Error(`job ${id} timed out`); await sleep(250); } };
const act = (name, args) => doAction(S.ctx, name, args, { channel: 'cli' });

before(async () => {
  assert.ok(openaiKey(), 'live tests need an OpenAI key (OPENAI_API_KEY or the keychain)');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ schema: 1, title: 'Live test', research: { provider: 'openai', verify: false }, brain: { timeout_s: 180 } }));
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4590 + i, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('realtime: mint a client secret with the generated tools', async () => {
  const r = await fetch(`http://127.0.0.1:${S.ctx.port}/api/session`, { method: 'POST', headers: { 'x-conn-token': S.token, 'Content-Type': 'application/json' }, body: '{}' });
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.match(d.client_secret, /^ek_/);
});

test('research.quick via the OpenAI Responses API web_search', async () => {
  const r = await act('research.quick', { query: 'What year was the Eiffel Tower completed?' });
  assert.match(r.answer, /1889/);
  assert.ok(r.sources.length >= 1, 'has sources');
});

test('claude-code read-only job (haiku)', async () => {
  await act('settings.set', { patch: { brain: { runtime: 'claude-code', model: 'haiku' } } });
  const { job_id } = await act('agent.ask', { question: 'Reply with exactly the word pong and nothing else. Do not use any tools.' });
  const j = await job(job_id);
  assert.equal(j.status, 'done', j.result); assert.match(j.result, /pong/i);
});

test('codex read-only job', async () => {
  await act('settings.set', { patch: { brain: { runtime: 'codex', model: process.env.CONN_LIVE_CODEX_MODEL || 'haiku' } } }); // a Claude alias = CODEX_DEFAULT_MODEL (runtimes.mjs)
  const { job_id } = await act('agent.ask', { question: 'Reply with exactly the word pong and nothing else. Do not run any commands.' });
  const j = await job(job_id);
  assert.equal(j.status, 'done', j.result); assert.match(j.result, /pong/i);
});

test('image.find via Openverse', async () => {
  const r = await act('image.find', { query: 'bicycle' });
  assert.equal(r.artifact.kind, 'image'); assert.ok(r.attribution);
});

test('image.generate via OpenAI (opt-in: CONN_LIVE_LIVE_IMAGES=1)', { skip: process.env.CONN_LIVE_LIVE_IMAGES !== '1' }, async () => {
  await act('settings.set', { patch: { images: { provider: 'openai' } } });
  const r = await act('image.generate', { prompt: 'a simple flat illustration of a bicycle' });
  assert.equal(r.status, 'started');
  const t = Date.now();
  let a; while (!(a = S.ctx.artifacts.list().find((x) => x.kind === 'image' && x.meta?.provider === 'openai'))) { if (Date.now() - t > 180000) throw new Error('no image'); await sleep(500); }
  assert.ok(fs.statSync(path.join(DIR, 'artifacts', a.id)).size > 1000);
});
