// Records what the real server sends the app, so the design canvas shows the app on true data shapes.
//   node app/design/fixtures/record.mjs        (offline: fake providers, a throwaway room, no API spend)
// It plays a short demo meeting (a pricing page, no client material) through the server's own actions, then saves the
// snapshot (GET /api/config), the answers to every read the app makes, and the artifact files to room.json.
// Run it again whenever the contract changes; the frames in design/scenes read room.json through the app's own boot().
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-design-'));
const DIR = path.join(TMP, 'pricing-room');
const fake = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: fake, CONN_LIVE_CODEX: fake });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../../../server/index.mjs');
const { doAction } = await import('../../../server/actions.mjs');

fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({
  schema: 1, title: 'Pricing page', playbook: 'think', scope: 'work', runtimes_allowed: ['claude-code', 'codex', 'antigravity'],
  participants: [
    { id: 'human', kind: 'human', name: 'Nic' },
    { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', model: 'gpt-realtime-2.1', voice: 'marin', eagerness: 'low' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code', model: 'claude-opus-5-5', voice: 'cedar', speak_aloud: true, avatar: 'logo:claude', color: '#D97757' },
    { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', model: 'claude-opus-5-5', avatar: 'glyph:A', color: '#0000ef', voice: 'ash', role: 'presenter', attached: true },
    { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'antigravity', model: 'gemini-4-neon-high', avatar: 'logo:gemini', color: '#4E82EE', voice: 'sage', role: 'researcher' },
  ],
  transcription: { enabled: true, live_captions: true, vocab: ['Conn', 'Neon', 'Alpha', 'annual plan'] },
  meeting: { budget_min: 45 },
  director_chat_jobs: false, bench: { auto_accept: false },
}, null, 2));
fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Plans: how many plans, and what separates them\n2. Price points: monthly and annual, and what the free trial includes\n3. Page layout: what a visitor reads first\n4. Build split: who writes, who designs, and when it ships\n');
fs.writeFileSync(path.join(DIR, 'brief.md'), '# Pricing page\n\nDecide the plans, the prices and the page for a small notes app.\n');

let S; for (let port = 4660; !S; port++) { try { S = await startServer({ dir: DIR, port, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
const base = `http://localhost:${S.ctx.port}`;
const H = { 'Content-Type': 'application/json', 'x-conn-token': S.token };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (name, args = {}, by) => {
  // the human's own clicks come from the app; an agent's calls come over HTTP
  if (by === 'human') try { return { status: 200, body: (await doAction(S.ctx, name, args, { by: 'human', channel: 'app' })) ?? {} }; } catch (e) { return { status: e.status || 500, body: { error: e.message } }; }
  const r = await fetch(`${base}/api/do/${name}`, { method: 'POST', headers: H, body: JSON.stringify({ args, ...(by ? { by } : {}) }) });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
};
const act = async (name, args, by) => { const r = await call(name, args, by); if (r.status !== 200) throw new Error(`${name} ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };
const rt = (events, participant = 'voice') => fetch(`${base}/api/rt`, { method: 'POST', headers: H, body: JSON.stringify({ events, participant }) });
let n = 0;
const human = async (text) => { const id = `h${++n}`; await rt([{ type: 'input_audio_buffer.speech_started', item_id: id }]); await sleep(60); await rt([{ type: 'input_audio_buffer.speech_stopped', item_id: id }, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text, usage: { type: 'tokens', input_tokens: 120, output_tokens: 24, total_tokens: 144, input_token_details: { audio_tokens: 110, text_tokens: 10 } } }]); await sleep(60); };
const conn = async (text) => { const id = `v${++n}`; await rt([{ type: 'response.created', response: { id: `r${n}` } }, { type: 'output_audio_buffer.started' }, { type: 'response.output_audio_transcript.done', item_id: id, response_id: `r${n}`, transcript: text }]); await sleep(90); await rt([{ type: 'response.done', response: { id: `r${n}`, status: 'completed', usage: { total_tokens: 8200, input_tokens: 8000, output_tokens: 200, input_token_details: { cached_tokens: 6400, text_tokens: 6900, audio_tokens: 1100, cached_tokens_details: { text_tokens: 6000, audio_tokens: 400 } }, output_token_details: { text_tokens: 60, audio_tokens: 140 } } } }, { type: 'output_audio_buffer.stopped' }]); await sleep(60); };

const log = (s) => console.log(s);
await rt([{ type: 'conn.open' }, { type: 'session.created', session: { model: 'gpt-realtime-2.1' } }]);
await act('meeting.budget', { minutes: 45 }, 'human');
await human("Let's settle the pricing page today. Two plans or three?");
await conn('Three makes the middle one the easy pick. Two is quicker to read. Which matters more to you?');
await human('Easy to read, but I want to see what others do first.');

const V1 = `# Pricing brief

A small notes app for people who read a lot. We need a page that a visitor understands in ten seconds.

## Plans

Two plans: Free and Pro.

## Prices

Pro is $12 a month.
`;
const V2 = `# Pricing brief

A small notes app for people who read a lot. We need a page that a visitor understands in ten seconds.

## Plans

Three plans: Free, Pro and Team. Pro is the default, and the page opens on it.

| Plan | For | Price |
|---|---|---|
| Free | Trying it out | $0 |
| Pro | One person, every day | $12 a month |
| Team | Up to ten people | $30 a month |

## Prices

Pro is $12 a month, or $96 a year. The trial is 14 days, with no card.

## Open questions

- [x] How many plans
- [ ] Does the annual price show first
- [ ] What Team adds beyond shared folders

## Page

1. One line on what the app does
2. The three plans, Pro in the middle
3. Four questions people ask before paying
`;
const V3 = V2.replace('Pro is $12 a month, or $96 a year. The trial is 14 days, with no card.', 'Pro is $12 a month, or $96 a year, which is four months free. The trial is 14 days, with no card.\n\n> The annual price is the one we want people to pick, so it shows first.').replace('- [ ] Does the annual price show first', '- [x] Does the annual price show first');
let v = (await act('artifact.write', { name: 'pricing-brief.md', content: V1, title: 'Pricing brief', open: true, reason: 'first draft' }, 'alpha'));
const version = async (name) => (await act('artifact.read', { name })).version;
await act('artifact.write', { name: 'pricing-brief.md', content: V2, base_version: await version('pricing-brief.md'), reason: 'three plans, with a table' }, 'alpha');
await act('artifact.write', { name: 'pricing-brief.md', content: V3, base_version: await version('pricing-brief.md'), reason: 'annual price first' }, 'director');
const c1 = await act('comment.add', { name: 'pricing-brief.md', quote: 'Up to ten people', text: 'Ten feels low. Could Team go to twenty-five?' }, 'human');
await act('comment.add', { name: 'pricing-brief.md', quote: 'The trial is 14 days, with no card.', kind: 'highlight' }, 'neon').catch((e) => log(e.message));
const cid = c1.comment?.id || c1.result?.comment?.id || c1.id || c1.result?.id;
if (cid) await act('comment.reply', { name: 'pricing-brief.md', id: cid, text: 'Yes. Twenty-five covers most small teams; I will update the table.' }, 'alpha').catch((e) => log(e.message));

await act('artifact.write', { name: 'value.ladder.md', content: '# How to explain the price\n\nFrom the plain fact to the reason to pay.\n\n## Level 1: what it costs\n\nPro is $96 a year.\n\n## Level 2: what that means\n\nThat is $8 a month, less than one book.\n\n## Level 3: why it is worth it\n\nIt finds the note you need when you need it, so what you read is not lost.\n' }, 'alpha');
await act('artifact.write', { name: 'signup-flow.mmd', content: 'flowchart LR\n  A[Pricing page] --> B{Picks a plan}\n  B -->|Free| C[Create account]\n  B -->|Pro| D[14-day trial]\n  B -->|Team| E[Invite people]\n  D --> F[Asks for a card on day 12]\n  E --> F\n' }, 'neon');
await act('artifact.write', { name: 'plans.ts', content: "export const plans = [\n  { id: 'free', name: 'Free', month: 0, year: 0 },\n  { id: 'pro', name: 'Pro', month: 12, year: 96, highlight: true },\n  { id: 'team', name: 'Team', month: 30, year: 288, seats: 25 },\n] as const;\n\nexport const perMonth = (year: number) => Math.round(year / 12);\n" }, 'alpha');
await act('artifact.write', { name: 'conversion.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 360" font-family="Geist Variable, system-ui" font-size="15"><rect width="720" height="360" fill="#fff"/><text x="40" y="48" font-size="20" font-weight="600" fill="#1b1c20">Who picks which plan</text><g fill="#6b6f7a"><text x="40" y="116">Free</text><text x="40" y="186">Pro, yearly</text><text x="40" y="256">Pro, monthly</text><text x="40" y="326">Team</text></g><g fill="#4E82EE"><rect x="170" y="94" width="420" height="34" rx="6" opacity=".35"/><rect x="170" y="164" width="290" height="34" rx="6"/><rect x="170" y="234" width="140" height="34" rx="6" opacity=".6"/><rect x="170" y="304" width="70" height="34" rx="6" opacity=".6"/></g><g fill="#1b1c20"><text x="604" y="116">example</text></g></svg>' }, 'neon');
await act('artifact.write', { name: 'pricing-page.html', content: '<!doctype html><meta charset="utf-8"><style>body{font-family:system-ui;margin:0;padding:48px;color:#1b1c20;background:#fff}h1{font-size:34px;margin:0 0 8px;letter-spacing:-.02em}p{color:#62656e}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:32px}.c{border:1px solid #e6e7ea;border-radius:14px;padding:22px}.c.on{border-color:#1b1c20}.c b{font-size:26px}.c button{margin-top:16px;width:100%;padding:10px;border-radius:9px;border:1px solid #d9dadd;background:#fff;font:inherit}.on button{background:#1b1c20;color:#fff}</style><h1>Keep what you read</h1><p>Notes that come back when you need them.</p><div class="g"><div class="c">Free<br><b>$0</b><p>Trying it out</p><button>Start</button></div><div class="c on">Pro<br><b>$8</b> a month, billed yearly<p>One person, every day</p><button>Try 14 days</button></div><div class="c">Team<br><b>$24</b> a month, billed yearly<p>Up to 25 people</p><button>Invite people</button></div></div>' }, 'alpha');
await act('choices.show', { title: 'Which plan should the page open on?', options: [
  { title: 'Pro, yearly', detail: 'The one we want people to pick. $96 a year, four months free.' },
  { title: 'Pro, monthly', detail: 'The lowest first number after Free. $12 a month.' },
  { title: 'Free', detail: 'No pressure, but most visitors stop there.' }] }, 'director').catch((e) => log(`choices: ${e.message}`));
await act('artifact.open_url', { url: 'https://en.wikipedia.org/wiki/Pricing', title: 'Pricing, Wikipedia' }, 'neon').catch((e) => log(`url: ${e.message}`));
await act('artifact.write', { name: 'old-notes.md', content: '# Old notes\n\nFrom last week.\n' }, 'director'); await act('artifact.archive', { name: 'old-notes.md', reason: 'out of date' }, 'director');
const el = (o) => ({ angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, seed: 7, version: 1, versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false, ...o });
const box = (id, x, y, w, h, bg) => el({ id, type: 'rectangle', x, y, width: w, height: h, backgroundColor: bg, roundness: { type: 3 } });
const text = (id, x, y, t, size = 22) => el({ id, type: 'text', x, y, width: t.length * size * 0.55, height: size * 1.3, text: t, originalText: t, fontSize: size, fontFamily: 5, textAlign: 'left', verticalAlign: 'top', containerId: null, lineHeight: 1.25, roundness: null });
const board = { type: 'excalidraw', version: 2, source: 'conn', elements: [text('t0', 80, 40, 'What a visitor reads first', 30), box('b1', 80, 120, 620, 70, '#e7f0ff'), text('t1', 104, 142, '1. One line: what the app does'), box('b2', 80, 220, 190, 170, '#ffffff'), box('b3', 295, 205, 190, 200, '#d3f2df'), box('b4', 510, 220, 190, 170, '#ffffff'), text('t2', 140, 290, 'Free'), text('t3', 350, 290, 'Pro'), text('t4', 575, 290, 'Team'), box('b5', 80, 440, 620, 70, '#fff3d6'), text('t5', 104, 462, '3. Four questions before paying')], appState: { viewBackgroundColor: '#ffffff' }, files: {} };
fs.writeFileSync(path.join(DIR, 'artifacts', 'board.excalidraw'), JSON.stringify(board)); await sleep(700);
await act('artifact.flag', { name: 'signup-flow.mmd', on: true, note: 'Useful when we reach the page layout' }, 'neon');

await conn('Alpha has a first brief on the stage. Neon is looking at what others charge.');
await human('Neon, what do similar apps charge per month, roughly?');
await sleep(1500);
await act('room.chat', { text: 'Can you check the trial length too?', to: ['neon'] }, 'human').catch((e) => log(e.message));
await act('room.chat', { text: 'Three plans it is. Annual price first.\n\nDecision: three plans, Pro in the middle' }, 'human');
await act('room.chat', { text: 'I updated the brief: three plans in a table, and the yearly price shows first. The trial stays at 14 days with no card.\n\nSee [the pricing brief](/artifacts/pricing-brief.md).' }, 'director');
await act('room.chat', { text: 'Most notes apps show **two or three plans**. The yearly price is usually 20 to 35% lower per month.\n\nRecommendation: open on the yearly price.\n\nSources: example figures for this design canvas.' }, 'neon');
await act('agenda.close', { item: 1, decision: 'Three plans: Free, Pro and Team, with Pro in the middle', next_steps: [{ step: 'Write the three plan descriptions', owner: 'Alpha', due: 'Friday' }], confirmed: true, next: 2 }, 'human').catch((e) => log(`close: ${e.message}`));
await act('agenda.add_item', { text: 'Refund policy: how long, and where it shows', status: 'parked' }, 'human');
await conn('Plans are settled. Next: the prices, and what the trial includes.');
await human('Put the yearly price first.');
await act('task.create', { to: 'alpha', ask: 'Draw the pricing page with the yearly price first' }, 'human').catch((e) => log(e.message));
await act('director.status', { state: 'writing', note: 'the plan descriptions' }, 'director');
await act('usage.report', { model: 'claude-opus-5-5', provider: 'anthropic', input: 48000, cached_input: 1260000, output: 21000, cost_basis: 'api-equivalent on subscription', note: 'presenting and the brief' }, 'alpha').catch((e) => log(`usage: ${e.message}`));
await act('usage.report', { model: 'gemini-4-neon-high', provider: 'google', input: 62000, cached_input: 410000, output: 9000, cost_basis: 'api-equivalent on subscription', note: 'price research' }, 'neon').catch((e) => log(`usage: ${e.message}`));
await act('usage.snapshot', {}, 'director').catch((e) => log(`snap: ${e.message}`));
await sleep(1200);

// ---- record ----
const out = { recorded_at: new Date().toISOString(), config: await (await fetch(`${base}/api/config`, { headers: H })).json(), actions: {}, files: {} };
const key = (name, args) => `${name} ${JSON.stringify(Object.fromEntries(Object.entries(args).sort()))}`;
const rec = async (name, args = {}, by = 'human') => { const r = await call(name, args, by); if (r.status !== 200) log(`  ${name} ${JSON.stringify(args)} -> ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`); else out.actions[key(name, args)] = r.body; };
for (const [name, args] of [['transcript.read', { last: 500 }], ['transcript.read', { last: 500, clean: true }], ['transcript.read', { format: 'md' }], ['usage.summary', {}], ['agent.engines', {}], ['agents.list', {}], ['device.list', {}], ['voice.instructions', {}], ['artifact.list', { archived: true }]]) await rec(name, args);
for (const it of ['1', '2', '3', '4', '5']) await rec('usage.summary', { item: it });
const arts = out.config.history?.artifacts || [];
for (const a of arts) {
  const f = path.join(DIR, 'artifacts', a.id); if (fs.existsSync(f)) out.files[a.id] = fs.readFileSync(f, 'utf8');
  if (!/\.(md|mmd|ts|html|excalidraw)$/.test(a.id)) continue;
  await rec('artifact.read', { name: a.id }); await rec('artifact.history', { name: a.id }); await rec('comment.list', { name: a.id, all: true });
  for (let i = 1; i <= a.version; i++) { await rec('artifact.read', { name: a.id, version: i }); for (let j = 1; j < i; j++) await rec('artifact.diff', { name: a.id, from: j, to: i }); }
}
// the snapshot the live stream opens with: tasks, meeting, presence
const ctl = new AbortController();
const stream = await fetch(`${base}/api/stream?since=0&tab=design`, { headers: H, signal: ctl.signal });
let buf = ''; const dec = new TextDecoder();
for await (const chunk of stream.body) { buf += dec.decode(chunk, { stream: true }); const m = buf.match(/data: (\{"type":"snapshot".*?\})\n\n/s); if (m) { const { events, type, ...snap } = JSON.parse(m[1]); out.snapshot = snap; break; } if (buf.length > 4e6) break; }
ctl.abort();
// nothing from this machine: the token, the temp folder, the home folder
delete out.config.token;
let json = JSON.stringify(out, null, 1);
for (const [from, to] of [[fs.realpathSync(DIR), '/Users/you/rooms/pricing-page'], [DIR, '/Users/you/rooms/pricing-page'], [fs.realpathSync(TMP), '/Users/you'], [TMP, '/Users/you'], [ROOT, '/Users/you/conn'], [os.homedir(), '/Users/you'], [S.token, 'token'], [`localhost:${S.ctx.port}`, 'localhost:4482'], [`127.0.0.1:${S.ctx.port}`, '127.0.0.1:4482']]) json = json.split(from).join(to);
// a five-second recording becomes a 24-minute meeting that ends "now" (room.tsx moves it to the day it is viewed)
const times = [...new Set(json.match(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g))].map((x) => Date.parse(x)).sort((a, b) => a - b);
const t0 = Date.parse(out.config.history.events.find((e) => e.tag === 'VAD')?.ts || new Date(times[0]).toISOString()); const t1 = Date.parse(out.recorded_at); const k = (24 * 60_000) / (t1 - t0);
json = json.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, (x) => new Date(Math.round(t1 - (t1 - Math.max(Date.parse(x), t0)) * k)).toISOString());
{ const o = JSON.parse(json);
  const started = new Date(t1 - 24 * 60_000).toISOString();
  o.config.room = { status: 'active', started_at: started, first_started_at: started, ended_at: null };
  const perHour = (x) => { if (!x || typeof x !== 'object') return; if ('per_hour' in x) x.per_hour = Math.round(((x.cost_usd ?? x.total?.cost_usd ?? 0) / 0.4) * 1e4) / 1e4; if ('hours' in x) x.hours = 0.4; Object.values(x).forEach(perHour); };
  for (const [key0, val] of Object.entries(o.actions)) if (key0.startsWith('usage.summary')) perHour(val);
  json = JSON.stringify(o, null, 1); }
fs.writeFileSync(path.join(HERE, 'room.json'), json);
log(`room.json: ${(json.length / 1024).toFixed(0)} KB, ${arts.length} artifacts, ${Object.keys(out.actions).length} reads, ${out.config.history?.events?.length} events, ${out.config.history?.chat?.length} chat messages`);
await S.close(); fs.rmSync(TMP, { recursive: true, force: true }); process.exit(0);
