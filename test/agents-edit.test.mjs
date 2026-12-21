// v1.5 track C (contract v1.5): named agents that edit under write grants and file leases, director auto-accept,
// capability facts to the voice, the live agent door, and the join preflight. A real server on a port in 4540-4549,
// fake engines (test/fixtures), fake providers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-edit-')));
const DIR = path.join(TMP, 'session'); const DECK = path.join(TMP, 'deck'); const OUTSIDE = path.join(TMP, 'outside');
const TS = path.join(TMP, 'tailscale.json');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE,
  CONN_LIVE_AGY: path.join(ROOT, 'test/fixtures/fake-agy.mjs'), CONN_LIVE_HERMES: path.join(ROOT, 'test/fixtures/fake-hermes.mjs'), FAKE_HERMES_STATE: path.join(TMP, 'hermes.json'),
  CONN_LIVE_TAILSCALE: path.join(ROOT, 'test/fixtures/fake-tailscale.mjs'), FAKE_TAILSCALE_STATE: TS, CONN_LIVE_TAILNET_READY_MS: '6000' });
delete process.env.OPENAI_API_KEY; delete process.env.FAKE_SIGNED_OUT;
const { startServer } = await import('../server/index.mjs');
const { doAction } = await import('../server/actions.mjs');
const { join, Fatal } = await import('../server/agent-client.mjs');

let S; let ctx;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(50); } }
const HUMAN = { channel: 'app', by: 'human' };
const DIRECTOR = { channel: 'cli' };
const human = (name, args = {}) => doAction(ctx, name, args, HUMAN);
const director = (name, args = {}) => doAction(ctx, name, args, DIRECTOR);
const facts = () => ctx.pendingInjects().map((i) => i.item?.content?.[0]?.text || '').filter((t) => t.startsWith('[ROOM]'));
const lastFact = () => facts().at(-1) || '';
const events = (tag) => fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.tag === tag);
const task = async (to, ask) => { const r = await director('task.create', { to, ask }); return until(() => { const t = ctx.tasks.get(r.task.id); return ['delivered', 'failed'].includes(t.status) && t; }); };

before(async () => {
  for (const d of [DIR, DECK, OUTSIDE, path.join(DIR, 'artifacts')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test brief.');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. The deck\n');
  fs.writeFileSync(path.join(DIR, 'artifacts', 'deck.md'), '# Slide one\n');
  fs.writeFileSync(path.join(DECK, 'slide-3.md'), '# Slide three\n');
  // remote.port 0: the agent door takes a free port, not the room's port + 1, which a second copy of this file running
  // at the same time (another worktree) may hold as its own room port (B20)
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Edit room', search_roots: [DECK], remote: { port: 0 }, participants: [
    { id: 'human', kind: 'human', name: 'Ana' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' }, { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' }] }));
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4540 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  ctx = S.ctx; ctx.endGraceMs = 300;
  await ctx.markStarted();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('capability facts: an agent added or removed, a voice given, folders changed reach the voice at once', async () => {
  ctx.dropInjects();
  await human('agent.add', { preset: 'gemini' });
  assert.match(lastFact(), /Gemini just joined the room .*cannot edit files \(read-only\)/);
  await human('agent.add', { preset: 'hermes' });
  assert.match(lastFact(), /Hermes just joined .*web only: it cannot read or edit files/);
  await human('settings.set', { patch: { participants: [{ id: 'hermes', voice: 'cedar' }] } });
  assert.match(lastFact(), /Hermes can now speak aloud in its own voice/);
  await human('settings.set', { patch: { participants: [{ id: 'hermes', speak_aloud: false }] } });
  assert.match(lastFact(), /Hermes no longer speaks aloud/);
  await human('settings.set', { patch: { search_roots: [DECK, OUTSIDE] } });
  assert.match(lastFact(), new RegExp(`can now read these folders: ${DECK}, ${OUTSIDE}`));
  await human('settings.set', { patch: { search_roots: [DECK] } });
  await human('voice.quiet', { on: true });
  assert.ok(ctx.pendingInjects().some((i) => /\[QUIET\]/.test(i.item?.content?.[0]?.text || '')), 'quiet mode reaches the voice (v1.4 note)');
  await human('voice.quiet', { on: false });
  // every fact is silent context, never a reply of its own
  for (const i of ctx.pendingInjects().filter((x) => /^\[ROOM\]/.test(x.item?.content?.[0]?.text || ''))) assert.equal(i.respond, 'no');
  assert.ok(events('FACT').length >= 5);
});

test('write grants: opt-in, Antigravity only, inside the room\'s folders, never from a phone or a non-director agent', async () => {
  // Hermes: its file tools are not confined, so no grant
  await assert.rejects(human('agent.grant_write', { agent: 'hermes', roots: [DECK] }), (e) => e.status === 400 && /Hermes cannot be given a write grant/.test(e.message));
  await assert.rejects(human('agent.grant_write', { agent: 'gemini', roots: [OUTSIDE] }), (e) => e.status === 403 && /outside what the room may reach/.test(e.message));
  await assert.rejects(human('agent.grant_write', { agent: 'gemini', roots: [DIR] }), (e) => e.status === 403);
  fs.mkdirSync(path.join(DIR, 'artifacts', '.hidden'));
  await assert.rejects(human('agent.grant_write', { agent: 'gemini', roots: ['artifacts/.hidden'] }), (e) => e.status === 403 && /room's own data/.test(e.message));
  await assert.rejects(human('agent.grant_write', { agent: 'gemini', roots: [path.join(DIR, 'artifacts', 'nope')] }), (e) => e.status === 400);
  await assert.rejects(human('agent.grant_write', { agent: 'gemini' }), (e) => e.status === 400 && /name the folders/.test(e.message));
  await assert.rejects(doAction(ctx, 'agent.grant_write', { agent: 'gemini', roots: [DECK] }, { ...HUMAN, device: 'd-phone' }), (e) => e.status === 403 && /paired phone/.test(e.message));
  await assert.rejects(doAction(ctx, 'agent.grant_write', { agent: 'gemini', roots: [DECK] }, { channel: 'cli', by: 'gemini' }), (e) => e.status === 403 && /only the director or the human/.test(e.message));
  // still read-only: nothing changed
  assert.equal(ctx.config.participants.find((p) => p.id === 'gemini').write, undefined);
  // the director may grant it; the human may too
  ctx.dropInjects();
  const g = await director('agent.grant_write', { agent: 'gemini', roots: ['artifacts', DECK] });
  assert.deepEqual(g.write.roots, [path.join(DIR, 'artifacts'), DECK]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8')).participants.find((p) => p.id === 'gemini').write.roots, [path.join(DIR, 'artifacts'), DECK]);
  assert.match(lastFact(), /Gemini can now EDIT files in artifacts, .*deck .*Never say Gemini cannot edit/);
  // the voice's instructions say so too
  const ins = await human('voice.instructions', {});
  assert.match(JSON.stringify(ins), /Gemini[^"]*can edit files in/);
});

test('the bridge gets --write per granted folder; a read-only job none', async () => {
  const { ADAPTERS } = await import('../server/runtimes.mjs');
  const w = ADAPTERS.antigravity.args({ prompt: 'p', dirs: ['/r'], state: '/st', write: ['/w1', '/w2'] });
  assert.deepEqual(w.slice(w.indexOf('--write'), w.indexOf('--')), ['--write', '/w1', '--write', '/w2']);
  assert.ok(!ADAPTERS.antigravity.args({ prompt: 'p', dirs: ['/r'], state: '/st' }).includes('--write'));
  assert.equal(ADAPTERS.hermes.writes, undefined); assert.equal(ADAPTERS['claude-code'].writes, undefined);
});

test('a named agent edits under a lease: FILE event as it, the stage refreshes, the lease is released after the job', async () => {
  process.env.FAKE_AGY_ARGS = path.join(TMP, 'agy-args.json');
  try {
    const t = await task('gemini', `EDITFILE ${path.join(DIR, 'artifacts', 'deck.md')} SLIDE-ONE-BY-GEMINI`);
    assert.equal(t.status, 'delivered', JSON.stringify(t));
    const argv = JSON.parse(fs.readFileSync(process.env.FAKE_AGY_ARGS, 'utf8')).argv;
    assert.ok(argv.includes('acp'));
    assert.equal(fs.readFileSync(path.join(DIR, 'artifacts', 'deck.md'), 'utf8'), '# SLIDE-ONE-BY-GEMINI\n');
    const a = await until(() => { const x = ctx.artifacts.find('deck.md'); return x?.writer === 'gemini' && x; });
    assert.ok(a.version >= 2);
    const file = await until(() => events('FILE').find((e) => e.data?.by_agent === 'gemini' && e.data?.artifact?.id === 'deck.md'));
    assert.equal(file.src, 'gemini');
    // events.jsonl is appended asynchronously: the release line can trail the task's delivery (B20), so wait for it
    const lease = await until(() => { const l = events('LEASE').filter((e) => /deck\.md/.test(e.text)); return l.length >= 2 && l; });
    assert.deepEqual(lease.map((e) => e.data.event), ['claimed', 'released']);
    assert.equal(lease[0].src, 'gemini');
    assert.deepEqual((await director('lease.list')).leases, []);
    // a file in another granted folder (a search root): a FILE event with its path
    const t2 = await task('gemini', `EDITFILE ${path.join(DECK, 'slide-3.md')} SLIDE-THREE`);
    assert.equal(t2.status, 'delivered');
    assert.equal(fs.readFileSync(path.join(DECK, 'slide-3.md'), 'utf8'), '# SLIDE-THREE\n');
    assert.ok(events('FILE').some((e) => e.data?.path === path.join(DECK, 'slide-3.md') && e.data?.by_agent === 'gemini'));
  } finally { delete process.env.FAKE_AGY_ARGS; }
});

test('one writer per file: a lease held by the director refuses Gemini and artifact.write; outside the grant, room data and deletes are refused', async () => {
  const deck = path.join(DIR, 'artifacts', 'deck.md'); const before = fs.readFileSync(deck, 'utf8');
  const c = await director('lease.claim', { path: 'artifacts/deck.md' });
  assert.equal(c.lease.holder, 'director'); assert.equal(c.lease.path, path.join('artifacts', 'deck.md'));
  assert.equal((await director('lease.claim', { path: deck })).renewed, true, 'claiming again (absolute path) renews');
  const t = await task('gemini', `EDITFILE ${deck} SNEAKY`);
  assert.equal(fs.readFileSync(deck, 'utf8'), before);
  assert.match(JSON.stringify(t), /refused/);
  // the human's own write waits for the lease too; another agent cannot release it, the human can (force)
  const v = ctx.artifacts.find('deck.md').version;
  await assert.rejects(human('artifact.write', { name: 'deck.md', content: '# mine\n', base_version: v }), (e) => e.status === 423 && /being written by Claude/.test(e.message));
  await assert.rejects(doAction(ctx, 'lease.release', { path: 'artifacts/deck.md' }, { channel: 'cli', by: 'gemini' }), (e) => e.status === 409);
  assert.deepEqual(await human('lease.release', { path: 'artifacts/deck.md', force: true }), { released: true });
  await human('artifact.write', { name: 'deck.md', content: '# mine\n', base_version: v });
  // outside the grant (the session's brief), a delete inside it: refused, nothing changes
  const brief = path.join(DIR, 'brief.md');
  const t2 = await task('gemini', `EDITFILE ${brief} NOPE`);
  assert.equal(fs.readFileSync(brief, 'utf8'), 'A test brief.'); assert.match(JSON.stringify(t2), /refused/);
  const t3 = await task('gemini', `DELETEFILE ${deck}`);
  assert.ok(fs.existsSync(deck)); assert.match(JSON.stringify(t3), /refused/);
  // a symlink inside a granted folder that points outside: refused (the server resolves it)
  fs.symlinkSync(path.join(OUTSIDE), path.join(DECK, 'escape'));
  const t4 = await task('gemini', `EDITFILE ${path.join(DECK, 'escape', 'x.md')} ESCAPED`);
  assert.ok(!fs.existsSync(path.join(OUTSIDE, 'x.md'))); assert.match(JSON.stringify(t4), /refused/);
  // the grant taken away: read-only again, and the voice is told
  ctx.dropInjects();
  await human('agent.grant_write', { agent: 'gemini', off: true });
  assert.match(lastFact(), /Gemini is read-only again/);
  const t5 = await task('gemini', `EDITFILE ${deck} AFTER`);
  assert.equal(fs.readFileSync(deck, 'utf8'), '# mine\n'); assert.match(JSON.stringify(t5), /refused/);
});

test('a revoked or narrowed grant reaches a job already running; a queued job is cut down at launch (review v1.5, 2)', async () => {
  const { liveWriteRoots } = await import('../server/named-agents.mjs');
  const deck = path.join(DIR, 'artifacts', 'deck.md'); const art = path.join(DIR, 'artifacts'); const before = fs.readFileSync(deck, 'utf8');
  const started = (id) => until(() => events('JOB+').find((e) => e.data?.task_id === id));
  const done = (id) => until(() => { const t = ctx.tasks.get(id); return ['delivered', 'failed'].includes(t.status) && t; });
  // revoked while the job runs (it asks for its lease after the revoke): refused, nothing written
  await human('agent.grant_write', { agent: 'gemini', roots: ['artifacts', DECK] });
  const go1 = path.join(TMP, 'go-revoke');
  const r1 = await director('task.create', { to: 'gemini', ask: `WAITFOR ${go1} EDITFILE ${deck} AFTER-REVOKE` });
  await started(r1.task.id);
  await human('agent.grant_write', { agent: 'gemini', off: true });
  fs.writeFileSync(go1, '');
  const t1 = await done(r1.task.id);
  assert.equal(fs.readFileSync(deck, 'utf8'), before); assert.match(JSON.stringify(t1), /refused/);
  assert.deepEqual((await director('lease.list')).leases, [], 'no lease was handed out');
  // narrowed while the job runs (artifacts/ taken out): the deck in artifacts/ is refused
  await human('agent.grant_write', { agent: 'gemini', roots: ['artifacts', DECK] });
  const go2 = path.join(TMP, 'go-narrow');
  const r2 = await director('task.create', { to: 'gemini', ask: `WAITFOR ${go2} EDITFILE ${deck} AFTER-NARROW` });
  await started(r2.task.id);
  await human('agent.grant_write', { agent: 'gemini', roots: [DECK] });
  fs.writeFileSync(go2, '');
  const t2 = await done(r2.task.id);
  assert.equal(fs.readFileSync(deck, 'utf8'), before); assert.match(JSON.stringify(t2), /refused/);
  // what a job started with, cut down to the grant now: a queued job launches with only this
  assert.deepEqual(liveWriteRoots(ctx, 'gemini', [art, DECK]), [DECK]);
  fs.mkdirSync(path.join(DECK, 'sub'), { recursive: true });
  await human('agent.grant_write', { agent: 'gemini', roots: [path.join(DECK, 'sub')] });
  assert.deepEqual(liveWriteRoots(ctx, 'gemini', [art, DECK]), [path.join(DECK, 'sub')], 'a narrower grant inside the job\'s folder');
  await human('agent.grant_write', { agent: 'gemini', off: true });
  assert.deepEqual(liveWriteRoots(ctx, 'gemini', [art, DECK]), []);
  assert.deepEqual(liveWriteRoots(ctx, 'nobody', [art]), []);
});

test('every save respects a lease: the app PUT, restore, a URL tab, an update; a claim waits for a write in flight (review v1.5, 3)', async () => {
  const gemini = { channel: 'cli', by: 'gemini' };
  const file = path.join(DIR, 'artifacts', 'lease-me.md');
  await human('artifact.write', { name: 'lease-me.md', content: '# one\n', base_version: 0 });
  await human('artifact.write', { name: 'lease-me.md', content: '# two\n', base_version: ctx.artifacts.find('lease-me.md').version });
  await doAction(ctx, 'lease.claim', { path: 'artifacts/lease-me.md' }, gemini);
  const v = ctx.artifacts.find('lease-me.md').version;
  const put = (body) => fetch(`http://127.0.0.1:${ctx.port}/api/artifacts/lease-me.md`, { method: 'PUT', body,
    headers: { 'x-conn-token': S.token, Origin: `http://127.0.0.1:${ctx.port}`, 'x-base-version': String(ctx.artifacts.find('lease-me.md').version) } });
  // the app's own save (what the editor calls): 423, with who holds it and how to take it back
  const p1 = await put('# human\n');
  assert.equal(p1.status, 423); const b1 = await p1.json();
  assert.match(b1.error, /being written by Gemini/); assert.match(b1.error, /take the lease back first/); assert.equal(b1.lease.holder, 'gemini');
  await assert.rejects(human('artifact.restore', { name: 'lease-me.md', version: 1, base_version: v }), (e) => e.status === 423);
  await assert.rejects(ctx.artifacts.update('lease-me.md', () => Buffer.from('# upd\n'), 'human'), (e) => e.status === 423);
  await assert.rejects(human('artifact.write', { name: 'lease-me.md', content: '# w\n', base_version: v }), (e) => e.status === 423);
  assert.equal(fs.readFileSync(file, 'utf8'), '# two\n'); assert.equal(ctx.artifacts.find('lease-me.md').version, v);
  // a URL tab held by Gemini: moving it is refused too
  const tab = await human('artifact.open_url', { url: 'https://example.com/leased', title: 'Leased tab' });
  await doAction(ctx, 'lease.claim', { path: `artifacts/${tab.artifact.id}` }, gemini);
  await assert.rejects(human('artifact.set_url', { name: tab.artifact.id, url: 'https://example.com/moved' }), (e) => e.status === 423);
  await doAction(ctx, 'lease.release', { path: `artifacts/${tab.artifact.id}` }, gemini);
  // the holder itself may write; released, the human's save lands
  await doAction(ctx, 'lease.release', { path: 'artifacts/lease-me.md' }, gemini);
  assert.equal((await put('# human\n')).status, 200);
  assert.equal(fs.readFileSync(file, 'utf8'), '# human\n');
  // a claim that arrives while a save is in flight waits for it to land (same lock), never slips in between
  const order = [];
  const w = ctx.artifacts.write('lease-me.md', async () => { await sleep(150); return Buffer.from('# slow\n'); }, 'human').then(() => order.push('write'));
  const c = ctx.leases.claim('artifacts/lease-me.md', 'gemini').then(() => order.push('claim'));
  await Promise.all([w, c]);
  assert.deepEqual(order, ['write', 'claim']);
  // and a save after the claim is refused
  await assert.rejects(ctx.artifacts.write('lease-me.md', Buffer.from('# late\n'), 'human'), (e) => e.status === 423);
  assert.equal(fs.readFileSync(file, 'utf8'), '# slow\n');
  await doAction(ctx, 'lease.release', { path: 'artifacts/lease-me.md' }, gemini);
});

test('director auto-accept: a watching director takes its tasks on arrival; without it the window and the job fallback stay', async () => {
  ctx.config.tasks = { accept_ms: 400 };
  const jobsBefore = ctx.jobs.list().length;
  // conn-live watch pings with watch: true
  const p = await director('director.ping', { watch: true });
  assert.equal(p.auto_accept, true);
  const r = await human('task.create', { ask: 'Rewrite slide 4' });
  assert.equal(r.task.status, 'accepted'); assert.equal(r.task.owner, 'director'); assert.equal(r.routed, 'live');
  await sleep(700);
  assert.equal(ctx.tasks.get(r.task.id).status, 'accepted', 'no background job took it');
  assert.equal(ctx.jobs.list().length, jobsBefore);
  assert.ok(events('TASK').some((e) => e.text === `${r.task.id} accepted by Claude on arrival (it is watching the room)`));
  await director('task.deliver', { id: r.task.id, summary: 'done' });
  // the watch stops (no ping for 95 s): an auto-accepted task nobody started goes to a job
  const r2 = await human('task.create', { ask: 'Rewrite slide 5' });
  assert.equal(r2.task.status, 'accepted');
  ctx.directorWatchSeen = 0; ctx.directorSeen = 0;
  const rescued = await until(() => { const t = ctx.tasks.get(r2.task.id); return String(t.owner).startsWith('job:') && t; });
  assert.match(rescued.note || '', /stopped watching/);
  // a live director that is not watching: the accept window, then a job
  ctx.directorSeen = Date.now();
  const r3 = await human('task.create', { ask: 'Rewrite slide 6' });
  assert.equal(r3.task.status, 'queued');
  await until(() => String(ctx.tasks.get(r3.task.id).owner).startsWith('job:'));
  // the config flag: auto_accept on the director, live
  await human('settings.set', { patch: {} }).catch(() => {});
  const raw = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
  raw.participants.find((x) => x.id === 'director').auto_accept = true;
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(raw)); await ctx.reload();
  ctx.config.tasks = { accept_ms: 400 }; ctx.directorSeen = Date.now();
  const r4 = await human('task.create', { ask: 'Rewrite slide 7' });
  assert.equal(r4.task.status, 'accepted'); assert.match(r4.task.note, /auto_accept/);
  await director('task.update', { id: r4.task.id, note: 'on it', status: 'working' });
  await director('task.deliver', { id: r4.task.id, summary: 'done' });
  // auto_accept is for the director only
  raw.participants.find((x) => x.id === 'gemini').auto_accept = true;
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(raw));
  await assert.rejects(ctx.reload(), /auto_accept is a boolean, for the director only/);
  delete raw.participants.find((x) => x.id === 'gemini').auto_accept;
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(raw)); await ctx.reload();
});

test('a director update, a note alone, ends the automatic rescue of an auto-accepted task (review v1.5, 7)', async () => {
  ctx.config.tasks = { accept_ms: 400 };
  await director('director.ping', { watch: true });
  const r = await human('task.create', { ask: 'Rewrite slide 8' });
  assert.equal(r.task.status, 'accepted'); assert.equal(ctx.tasks.get(r.task.id).auto, true);
  await director('task.update', { id: r.task.id, note: 'reading the deck first' }); // no status change
  assert.equal(ctx.tasks.get(r.task.id).auto, false);
  ctx.directorWatchSeen = 0; ctx.directorSeen = 0; // the watch stops after the director started
  await sleep(1200); // three rescue ticks
  const t = ctx.tasks.get(r.task.id);
  assert.equal(t.owner, 'director', 'no background job took it'); assert.equal(t.status, 'accepted');
  await director('task.deliver', { id: r.task.id, summary: 'done' });
});

test('the agent door opens and closes live: an IP listener, and the tailnet; never from a phone', async () => {
  await assert.rejects(doAction(ctx, 'agents.listen', { where: 'address', address: '127.0.0.1' }, { ...HUMAN, device: 'd-phone' }), (e) => e.status === 403);
  await assert.rejects(human('agents.listen', { where: 'address' }), (e) => e.status === 400);
  await assert.rejects(human('agents.listen', { where: 'address', address: '0.0.0.0' }), (e) => e.status === 400 && /wildcard/.test(e.message));
  ctx.dropInjects();
  const o = await human('agents.listen', { where: 'address', address: '127.0.0.1' });
  assert.match(o.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(lastFact(), /Remote agents can now join this room at http:\/\/127\.0\.0\.1/);
  const r = await fetch(`${o.url}/api/agents/me`);
  assert.equal(r.status, 401, 'the agent protocol answers there (no token: 401)');
  assert.equal((await fetch(`${o.url}/api/status`)).status, 404, 'and only the agent protocol');
  assert.equal((await human('agents.listen', { where: 'address', address: '127.0.0.1' })).url, o.url, 'opening twice is a no-op');
  const c = await human('agents.listen', { off: true });
  assert.equal(c.closed, true);
  await assert.rejects(fetch(`${o.url}/api/agents/me`));
  assert.equal(ctx.agents.endpoints().length, 1);
  // the tailnet, live (fake tailscale)
  const t = await human('agents.listen', { where: 'tailnet' });
  assert.equal(t.tailnet, 'https://test-mac.tail0000.ts.net/');
  assert.ok(ctx.agents.endpoints().some((e) => e.reach === 'your tailnet (HTTPS)'));
  const off = await human('agents.listen', { where: 'tailnet', off: true });
  assert.equal(off.closed, true); assert.equal(ctx.remote, null);
  assert.ok(!ctx.agents.endpoints().some((e) => /tailnet/.test(e.reach)));
});

test('closing the tailnet or the agent door while it is opening leaves it closed (review v1.5, 8)', async () => {
  const [on, off] = await Promise.all([human('agents.listen', { where: 'tailnet' }), human('agents.listen', { where: 'tailnet', off: true })]);
  assert.equal(on.tailnet, 'https://test-mac.tail0000.ts.net/');
  assert.equal(off.closed, true, 'the off waited for the start, then stopped it');
  assert.equal(ctx.tailnet, null); assert.equal(ctx.remote, null);
  assert.ok(!ctx.agents.endpoints().some((e) => /tailnet/.test(e.reach)));
  // twice in a row the other way: on, off, on, off all at once ends off
  const all = await Promise.all([human('agents.listen', { where: 'tailnet' }), human('agents.listen', { where: 'tailnet', off: true }), human('agents.listen', { where: 'tailnet' }), human('agents.listen', { where: 'tailnet', off: true })]);
  assert.equal(all[3].closed, true); assert.equal(ctx.tailnet, null);
  // the agent door: an open and a close at once leave it closed
  const [o, c] = await Promise.all([human('agents.listen', { where: 'address', address: '127.0.0.1' }), human('agents.listen', { off: true })]);
  assert.match(o.url, /^http:\/\/127\.0\.0\.1:\d+$/); assert.equal(c.closed, true);
  assert.equal(ctx.agents.listenState().listening, null);
  await assert.rejects(fetch(`${o.url}/api/agents/me`));
});

test('join preflight: a signed-out engine fails fast with a clear message, and the room shows the refusal', async () => {
  const m = await human('agents.mint', { name: 'Gizmo', runtime: 'claude-code', scope: ['context'] });
  const tokenFile = path.join(TMP, 'gizmo.token'); fs.writeFileSync(tokenFile, m.token, { mode: 0o600 });
  const url = `http://127.0.0.1:${ctx.port}`;
  process.env.FAKE_SIGNED_OUT = '1';
  try {
    await assert.rejects(join({ url, tokenFile, runtime: 'claude-code', log: () => {} }), (e) => e instanceof Fatal && e.message === 'Claude Code on this machine is not logged in: run claude, then /login');
  } finally { delete process.env.FAKE_SIGNED_OUT; }
  const a = (await human('agents.list')).agents.find((x) => x.id === 'gizmo');
  assert.equal(a.not_ready, 'Claude Code on this machine is not logged in: run claude, then /login');
  assert.equal(a.connected, false);
  await until(() => events('AGENT').some((e) => e.data?.event === 'not_ready' && /could not join/.test(e.text)));
  await until(() => fs.readFileSync(path.join(DIR, 'chat.md'), 'utf8').includes('Gizmo could not join'));
  assert.ok(!fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').includes(m.token));
  // not installed: also refused before joining
  await assert.rejects(join({ url, tokenFile, runtime: 'claude-code', log: () => {}, probe: async () => ({ installed: false }) }), /Claude Code is not installed on this machine/);
  // signed in: the join goes ahead (hello clears the refusal)
  const ac = new AbortController();
  const j = join({ url, tokenFile, runtime: 'claude-code', log: () => {}, signal: ac.signal, probe: async () => ({ installed: true, signed_in: true }) });
  await until(async () => (await human('agents.list')).agents.find((x) => x.id === 'gizmo').connected);
  assert.equal((await human('agents.list')).agents.find((x) => x.id === 'gizmo').not_ready, undefined);
  ac.abort(); await j;
});

test('re-review v1.5: a claim that waited behind a save is checked again; a revoked grant or an ended job gets no lease', async () => {
  const { createLeases } = await import('../server/leases.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-lease-')); fs.mkdirSync(path.join(dir, 'artifacts'));
  let open; const gate = new Promise((r) => { open = r; });
  const ctx = { dir, bus: { emit() {}, push() {} }, nameOf: (x) => x, store: { serial: (_k, f) => gate.then(f) } };
  const leases = createLeases(ctx);
  let revoked = false;
  const pending = leases.claim('artifacts/deck.md', 'gemini', { job: 'j1', valid: () => (revoked ? 'its write grant was taken back' : null) });
  revoked = true; open();
  await assert.rejects(pending, /taken back/);
  assert.equal(leases.list().length, 0, 'no lease was created for the revoked claim');
  // still valid after the wait: the lease lands
  await leases.claim('artifacts/deck.md', 'gemini', { job: 'j2', valid: () => null });
  assert.equal(leases.list().length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
