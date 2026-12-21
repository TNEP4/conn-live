// B115, B116, B117 (12 Dec, Nic's test call): the call opens with an intro, never a question from the middle; the
// opening fits how often this user has used Conn; and one local history of the calls, on this machine only. Offline
// units first, then a real server on a port in 4700-4709 with fake providers (no paid API is called). The read-back
// guard inside the real scheduler is in test/handover.test.mjs (it mocks the clock).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-opening-test-')));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_DIRECTOR_SESSION: 'cc-session-test-1',
  CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const H = await import('../server/history.mjs');
const { openingPlan, openingSection } = await import('../server/opening.mjs');
const { instructionParts, mintSession, splitInstructions } = await import('../server/realtime.mjs');
const { voiceTools, doAction, REGISTRY } = await import('../server/actions.mjs');
const { defaults } = await import('../server/config.mjs');
const { createFileStore } = await import('../server/store.mjs');
const { createMemory } = await import('../server/memory.mjs');
const { createView } = await import('../server/view.mjs');
const { createSession } = await import('../server/session.mjs');
const { reopenRoom } = await import('../server/reopen.mjs');
const { fakeMints } = await import('../server/providers.mjs');
const { readBackOpener, hostGuard, readBackOf, isOwedReadBack, READBACK_STEER } = await import('../app/src/lib/voice/logic.ts');

const PERSONA = fs.readFileSync(path.join(ROOT, 'server/persona.md'), 'utf8');
const at = (hhmm, day = 12) => Date.parse(`2026-12-${day}T${hhmm}:00.000Z`);
const iso = (hhmm, day = 12) => new Date(at(hhmm, day)).toISOString();
const room = (dir, state, extra = {}) => ({ dir, config: { title: path.basename(dir) }, state, ...extra });

// ---------- B117: the local history ----------

test('B117: a joined call is counted from the join, updated while it runs, closed at its end; one line, read back', () => {
  const file = path.join(TMP, 'h1.jsonl');
  const ctx = room('/tmp/rooms/pricing', { started_at: iso('09:00'), call_started_at: iso('09:00'), topic: 'Pricing for solo founders', director_session: 'cc-1' });
  ctx.config.title = 'Pricing call';
  H.syncHistory(ctx, { file, event: 'join', now: at('09:00') });
  H.syncHistory(ctx, { file, now: at('09:03') });
  let [e] = H.readHistory(file);
  assert.deepEqual({ room: e.room, topic: e.topic, director_session: e.director_session, status: e.status, ended: e.ended, minutes: e.minutes, since: e.since },
    { room: 'Pricing call', topic: 'Pricing for solo founders', director_session: 'cc-1', status: 'live', ended: null, minutes: 3, since: iso('09:00') });
  assert.equal(e.dir, H.historyKey('/tmp/rooms/pricing'), 'the key is the true path (/tmp is /private/tmp on macOS)');
  assert.equal(e.log, path.join(e.dir, 'transcript.md'));
  ctx.state.ended = iso('09:21');
  H.syncHistory(ctx, { file, now: at('09:40') });
  [e] = H.readHistory(file);
  assert.equal(H.readHistory(file).length, 1, 'one line per session');
  assert.deepEqual([e.status, e.minutes, e.since, e.ended], ['ended', 21, null, iso('09:21')]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'readable by the user only');
  H.syncHistory(room('/tmp/rooms/hiring', { started_at: iso('10:00'), call_started_at: iso('10:00') }), { file, event: 'join', now: at('10:01') });
  assert.equal(H.historyBefore('/tmp/rooms/hiring', file).count, 1, 'its own live call is not a call before it');
  assert.equal(H.historyBefore('/tmp/rooms/new', file).count, 2);
  fs.appendFileSync(file, '{"room":"half'); // a torn line is skipped, never fatal
  assert.equal(H.readHistory(file).length, 2);
  const lines = H.historyLines(H.readHistory(file)).join('\n');
  assert.match(lines, /21 min\s+Pricing call: Pricing for solo founders/);
  assert.match(lines, /hiring \(live, or the server died\)/);
});

test('B117 review: a file that cannot be read is never replaced; only a missing file is empty', () => {
  const dirAsFile = path.join(TMP, 'h-is-a-dir.jsonl'); fs.mkdirSync(dirAsFile);
  assert.throws(() => H.readHistory(dirAsFile), /EISDIR/);
  assert.deepEqual(H.readHistory(path.join(TMP, 'none.jsonl')), []);
  if (process.getuid?.() === 0) return; // root reads anything
  const file = path.join(TMP, 'h-locked.jsonl');
  H.upsertHistory({ room: 'Kept', started: iso('08:00'), minutes: 5, status: 'ended', dir: '/r/kept' }, file);
  fs.chmodSync(file, 0o000);
  const errors = [];
  const out = H.syncHistory(room('/r/other', { started_at: iso('09:00'), call_started_at: iso('09:00') }, { bus: { emit: (s, tag, text) => errors.push(`${tag} ${text}`) } }), { file, event: 'join' });
  fs.chmodSync(file, 0o600);
  assert.equal(out, null); assert.match(errors[0], /^ERROR history: .*EACCES/);
  assert.deepEqual(H.readHistory(file).map((e) => e.room), ['Kept'], 'the old lines are all still there');
});

test('B117 review: minutes count only while the host is joined: stop and resume, a crash, a reopened room that ends unjoined, imported minutes', () => {
  const file = path.join(TMP, 'h2.jsonl');
  assert.equal(H.syncHistory(room('/r/a', {}), { file }), null, 'a room never joined writes nothing');
  const st = { started_at: iso('09:00'), call_started_at: iso('09:00') };
  const a = room('/r/a', st, { serverStartedAt: at('08:59') });
  const line = () => H.readHistory(file).find((e) => e.dir === H.historyKey('/r/a'));
  H.syncHistory(a, { file, event: 'join', now: at('09:00') });
  H.syncHistory(a, { file, event: 'close', now: at('09:10') }); // the server stops mid-call
  assert.deepEqual([line().status, line().minutes, line().since], ['stopped', 10, null]);
  // restarted at 10:00: until the host joins, the call is still the stopped one, and it is not "a call before" it
  const b = room('/r/a', st, { serverStartedAt: at('10:00') });
  H.syncHistory(b, { file, now: at('10:00') });
  assert.equal(line().status, 'stopped');
  assert.equal(H.historyBefore('/r/a', file).count, 0);
  H.syncHistory(b, { file, event: 'join', now: at('10:00') }); // resumed: live again, minutes go on from 10
  assert.deepEqual([line().status, line().minutes], ['live', 10]);
  H.syncHistory(b, { file, now: at('10:05') });
  assert.equal(line().minutes, 15);
  // that server dies at 10:05; a new one at 11:00: the open stretch is dropped, the minutes last written stay
  const c = room('/r/a', st, { serverStartedAt: at('11:00') });
  H.syncHistory(c, { file, event: 'join', now: at('11:00') });
  H.syncHistory(c, { file, now: at('11:02') });
  assert.equal(line().minutes, 17, 'not 57: the hour nobody counted is not charged');
  st.ended = iso('11:03'); H.syncHistory(c, { file, now: at('11:03') });
  assert.deepEqual([line().status, line().minutes], ['ended', 18]);
  assert.equal(H.historyBefore('/r/a', file).count, 1, 'an ended call of this folder is a call before the next one');
  // reopened, not joined, ended two days later: nothing added
  delete st.ended; delete st.call_started_at;
  H.syncHistory(c, { file, now: at('12:00') });
  assert.deepEqual([line().status, line().minutes], ['reopened', 18]);
  st.ended = iso('12:00', 14);
  H.syncHistory(c, { file, now: at('12:00', 14) });
  assert.deepEqual([line().status, line().minutes], ['ended', 18]);
  // an imported line keeps its minutes through any later sync of its room (2 active minutes over 12 of wall time)
  H.upsertHistory({ v: 2, room: 'Old', started: iso('08:00'), ended: iso('08:12'), minutes: 2, status: 'ended', dir: '/r/old', since: null, acc_min: 2, imported: true }, file);
  const old = room('/r/old', { started_at: iso('08:00'), call_started_at: iso('08:00'), ended: iso('08:12') }, { serverStartedAt: at('13:00') });
  H.syncHistory(old, { file, now: at('13:00') }); H.syncHistory(old, { file, event: 'close', now: at('13:05') });
  assert.equal(H.readHistory(file).find((e) => e.dir === H.historyKey('/r/old')).minutes, 2);
});

test('B117 review P1: two processes writing at once lose nothing (one lock); a lock left by a dead process is taken over', async () => {
  const file = path.join(TMP, 'h-race.jsonl');
  const mod = pathToFileURL(path.join(ROOT, 'server/history.mjs')).href;
  const writer = (tag) => new Promise((resolve, reject) => {
    const code = `const H = await import(${JSON.stringify(mod)}); for (let i = 0; i < 40; i++) H.upsertHistory({ room: '${tag}' + i, started: new Date().toISOString(), minutes: 1, status: 'ended', dir: '/race/${tag}/' + i }, ${JSON.stringify(file)});`;
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(err))));
  });
  await Promise.all([writer('a'), writer('b'), writer('c')]);
  assert.equal(H.readHistory(file).length, 120, 'every line of every writer is there');
  assert.ok(!fs.existsSync(`${file}.lock`), 'the lock is released');
  // a stale lock: its owner is gone
  fs.writeFileSync(`${file}.lock`, '999999 deadbeef 1');
  H.upsertHistory({ room: 'after', started: iso('09:00'), status: 'ended', dir: '/race/after' }, file);
  assert.equal(H.readHistory(file).length, 121);
});

test('B117: --import adds earlier calls from their own files, skips a room nobody joined, never adds one twice, one key per folder', async () => {
  const roots = path.join(TMP, 'old-sessions'); const file = path.join(TMP, 'import-history.jsonl');
  const ev = (ts, tag, text = '', data) => JSON.stringify({ ts, src: 'system', tag, text, ...(data ? { data } : {}) });
  const folder = (name, files) => { const d = path.join(roots, name); fs.mkdirSync(d, { recursive: true }); for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(d, f), t); return d; };
  const done = folder('2026-12-07-pricing', {
    'config.json': JSON.stringify({ title: 'Pricing call' }),
    'brief.md': '---\ntype: brief\naliases: [pricing]\n---\n# Pricing for solo founders\n\nThe facts.',
    'events.jsonl': [
      ev('2026-12-07T09:00:00.000Z', 'CONNECT', 'server ready on http://localhost:4482'),
      ev('2026-12-07T09:05:00.000Z', 'CONNECT', 'Conn: gpt-realtime / marin', { participant: 'voice' }), // he joins
      ev('2026-12-07T09:06:00.000Z', 'STT', 'hello'), ev('2026-12-07T09:09:00.000Z', 'SAY', 'hi'),
      ev('2026-12-07T09:30:00.000Z', 'STT', 'back after a long silence'), // a 21-minute gap: nobody counted
      ev('2026-12-07T09:32:00.000Z', 'SAY', 'ok'),
      ev('2026-12-07T10:12:00.000Z', 'END', 'session ended'), // 40 minutes after the last word: not counted either
      '{"ts":"2026-12-07T10:13', // a torn last line
    ].join('\n'),
  });
  folder('2026-12-08-empty', { 'config.json': JSON.stringify({ title: 'Never joined' }), 'events.jsonl': ev('2026-12-08T10:00:00.000Z', 'CONNECT', 'server ready on http://localhost:4482') });
  folder('2026-12-09-agenda-only', { 'config.json': JSON.stringify({ title: 'Hiring' }), 'agenda.md': '1. [now] Who we hire first\n2. Budget\n',
    'events.jsonl': [ev('2026-12-09T08:00:00.000Z', 'CONNECT', 'human controlling tab is now abc'), ev('2026-12-09T08:02:00.000Z', 'STT', 'go')].join('\n') });
  fs.mkdirSync(path.join(roots, 'not-a-session'));
  const dry = H.importHistory([roots], { file, dryRun: true });
  assert.equal(dry.added.length, 2); assert.ok(!fs.existsSync(file), 'a dry run writes nothing');
  assert.deepEqual(dry.skipped.map((s) => [path.basename(s.dir), s.why]), [['2026-12-08-empty', 'nobody ever joined']]);
  assert.equal(H.importHistory([roots], { file }).added.length, 2);
  const [a, b] = H.readHistory(file);
  assert.deepEqual({ room: a.room, topic: a.topic, director_session: a.director_session, started: a.started, ended: a.ended, minutes: a.minutes, status: a.status, dir: a.dir, imported: a.imported },
    { room: 'Pricing call', topic: 'Pricing for solo founders', director_session: null, started: '2026-12-07T09:05:00.000Z', ended: '2026-12-07T10:12:00.000Z', minutes: 6, status: 'ended', dir: done, imported: true });
  assert.equal(b.room, 'Hiring'); assert.equal(b.topic, 'Who we hire first'); assert.equal(b.status, 'stopped'); assert.equal(b.minutes, 2);
  assert.equal(H.importHistory([roots], { file }).added.length, 0, 'twice: nothing new');
  // the same folder through a symlink is the same key
  const link = path.join(TMP, 'link-to-pricing'); fs.symlinkSync(done, link);
  assert.equal(H.importHistory([link], { file }).added.length, 0);
  assert.equal(H.readHistory(file).length, 2);
  const other = path.join(TMP, 'import-2.jsonl');
  assert.equal(H.importHistory([done], { file: other }).added.length, 1);
  assert.equal(H.historyBefore('/some/new/room', other).count, 1, 'the opening then sees a returning user');
});

test('B117 review P3: --migrate makes every key the true path once, merges a folder named two ways, keeps a backup', () => {
  const real = path.join(TMP, 'Sessions', 'call-a'); fs.mkdirSync(real, { recursive: true });
  const alias = path.join(TMP, 'alias'); fs.symlinkSync(path.join(TMP, 'Sessions'), alias);
  const file = path.join(TMP, 'h-migrate.jsonl');
  fs.writeFileSync(file, [
    JSON.stringify({ room: 'A', started: iso('09:00'), ended: iso('09:20'), minutes: 20, status: 'ended', dir: path.join(alias, 'call-a'), call_at: iso('09:00'), base_min: 0, imported: true }),
    JSON.stringify({ room: 'A', started: iso('09:30'), ended: iso('09:35'), minutes: 25, status: 'ended', dir: real, call_at: iso('09:30'), base_min: 20 }),
    JSON.stringify({ room: 'B', started: iso('10:00'), minutes: 4, status: 'live', dir: '/gone/folder', call_at: iso('10:00'), base_min: 0 }),
  ].join('\n') + '\n', { mode: 0o600 });
  const m = H.migrateHistory(file);
  assert.equal(m.changed, true); assert.equal(m.before, 3); assert.equal(m.after, 2);
  assert.ok(fs.existsSync(m.backup) && fs.readFileSync(m.backup, 'utf8').includes('base_min'), 'the old file is kept');
  const all = H.readHistory(file);
  const a = all.find((e) => e.room === 'A');
  assert.equal(a.dir, real); assert.equal(a.minutes, 25); assert.equal(a.acc_min, 25); assert.equal(a.since, null);
  assert.ok(!('call_at' in a) && !('base_min' in a));
  assert.equal(all.find((e) => e.room === 'B').status, 'stopped', 'nothing runs after a migration');
  assert.equal(H.migrateHistory(file).changed, false, 'once');
});

// ---------- B115, B116: the opening ----------

function stubRoom({ calls = 0, opening, agenda = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(TMP, 'room-'));
  const store = createFileStore(dir);
  const cfg = defaults(dir);
  cfg.title = 'Conn test'; cfg.participants[0].name = 'Nic';
  const ctx = {
    dir, store, config: cfg, playbook: { body: '' }, humanId: 'human', directorId: 'director',
    names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {}, status: 'active', started: new Date().toISOString(), ...(opening ? { opening } : {}) },
    historyBefore: { count: calls, last: calls ? { room: 'Secret Earlier Room', topic: 'Secret topic', started: '2026-12-11T09:00:00.000Z' } : null },
    saveState() {}, saveStateNow: async () => {}, now: () => Date.now(), live: () => true, requireLive() {},
    nameOf: (id) => cfg.participants.find((p) => p.id === id)?.name || id,
    bus: { emit() {}, push() {}, clients: new Set(), turn: { id: 't0', t0: Date.now() } },
    agenda: { text: () => agenda.map((t, i) => `${i + 1}. ${t}`).join('\n'), list: () => agenda.map((t, i) => ({ id: String(i + 1), text: t, title: t, status: 'next' })) },
    artifacts: { list: () => [] }, view: { get: () => ({ stage: {} }) },
    inject() {}, sysItem: (text) => ({ type: 'message', role: 'system', content: [{ type: 'input_text', text }] }), chatPost: (m) => m, chatList: () => [],
    jobs: { list: () => [], cancel() {}, get: () => null },
  };
  ctx.memory = createMemory(ctx);
  return { ctx, done: () => { ctx.memory.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const hostVoice = (ctx) => ctx.config.participants.find((p) => p.id === 'voice');

test('B116: a first-time user gets the skippable tour; a returning user goes straight in; the director\'s plan wins; no history detail leaves', () => {
  const first = stubRoom({ calls: 0 });
  const back = stubRoom({ calls: 7 });
  const steered = stubRoom({ calls: 0, opening: { plan: 'returning', note: 'He has used Conn on his phone; skip the tour.' } });
  try {
    assert.equal(openingPlan(first.ctx).plan, 'first'); assert.equal(openingPlan(first.ctx).by, 'history');
    assert.equal(openingPlan(back.ctx).plan, 'returning');
    assert.equal(openingPlan(steered.ctx).plan, 'returning'); assert.equal(openingPlan(steered.ctx).by, 'director');
    assert.ok(!('last' in openingPlan(back.ctx)), 'the plan names no earlier session');
    const a = openingSection(first.ctx); const b = openingSection(back.ctx); const c = openingSection(steered.ctx);
    assert.match(a, /first call with Conn Live/); assert.match(a, /a three-minute tour, or skip it and start\?/);
    assert.match(a, /Marver canvases \(specs, wireframes, designs, slide decks\), the whiteboard/);
    assert.match(a, /each something Nic tries, never a lecture/);
    assert.doesNotMatch(b, /tour, or skip/); assert.match(b, /Nic has used Conn Live before: no tour, go straight in\./);
    assert.doesNotMatch(b, /Secret|Dec 11|\b7\b/, 'never another session\'s name, topic, date or count');
    assert.match(c, /no tour/); assert.match(c, /Claude's note for this opening \(it wins where it differs\): He has used Conn on his phone; skip the tour\./);
    for (const s of [a, b, c]) {
      assert.match(s, /1\. Hello, and who is here/);
      assert.match(s, /2\. What we are working on and why: the topic and the big picture, before any detail/);
      assert.match(s, /call show_agenda\(\{ open: true \}\) with no words before it/);
      assert.match(s, /Once Nic agrees, call show_agenda\(\{ open: false \}\) and start the first item/);
    }
  } finally { first.done(); back.done(); steered.done(); }
});

// B130 (12 Dec, the wedding room): Conn's opening named nobody and gave a generic purpose ("help you think clearly about
// the next decision"); it names who is here and says one line of real context from the brief
test('B130: the opening names who is here and leads with the brief\'s own first line', async () => {
  const { whoIsHere, briefLead } = await import('../server/opening.mjs');
  assert.equal(briefLead('---\ntype: brief\n---\n# Garden project\n\nNic plans his **garden** with two agents: [Moss](x.md), who knows the beds. Keep costs out.\n'),
    'Nic plans his garden with two agents: Moss, who knows the beds.');
  assert.equal(briefLead('# Only a title\n\n- a list\n'), '');
  assert.equal(briefLead(''), '');
  const r = stubRoom({ calls: 2 });
  try {
    r.ctx.config.participants.push({ id: 'moss', kind: 'agent', mode: 'job', name: 'Moss' }, { id: 'fern', kind: 'agent', mode: 'job', name: 'Fern', remote: { status: 'revoked' } });
    assert.equal(whoIsHere(r.ctx), `${r.ctx.config.participants.find((p) => p.mode === 'director').name} (the director) and Moss`, 'the director first; a revoked remote agent is not here');
    const s = openingSection(r.ctx, { brief: '# Garden\n\nNic plans his garden with Moss. More detail here.' });
    assert.match(s, /1\. Hello, and who is here, by name, in one short line: .*\(the director\) and Moss\./);
    assert.match(s, /never a generic purpose \("help you think clearly about the next decision"\)\. The brief opens: "Nic plans his garden with Moss\."/);
    fs.writeFileSync(path.join(r.ctx.dir, 'brief.md'), '# Garden\n\nNic plans his garden with Moss.');
    const parts = await instructionParts(r.ctx, hostVoice(r.ctx), { resume: '' });
    assert.match(parts.find((p) => p.name === 'opening').text, /The brief opens: "Nic plans his garden with Moss\."/, 'the brief reaches the opening in the real instructions');
    assert.ok(!/The brief opens/.test(openingSection(r.ctx)), 'no brief: no lead line');
    // review (Codex, 12 Dec): only who is here now; the prose right under a heading; CRLF frontmatter
    r.ctx.config.participants.push({ id: 'reed', kind: 'agent', mode: 'job', name: 'Reed', attached: true }, { id: 'sage', kind: 'agent', mode: 'job', name: 'Sage', paused: true });
    r.ctx.tasks = { directorLive: () => false, sessionLive: (id) => id !== 'reed' };
    assert.equal(whoIsHere(r.ctx), 'Moss', 'the director away, an attached session not live and a paused agent are not introduced');
    r.ctx.tasks = { directorLive: () => true, sessionLive: () => true };
    assert.equal(whoIsHere(r.ctx), `${r.ctx.config.participants.find((p) => p.mode === 'director').name} (the director), Moss and Reed`);
    assert.equal(briefLead('# Topic\nBuild the dashboard.\n\nAvoid budget questions.'), 'Build the dashboard.');
    assert.equal(briefLead('---\r\ntype: brief\r\n---\r\n# Garden\r\n\r\nNic plans his garden. More.'), 'Nic plans his garden.');
  } finally { r.done(); }
});

test('B115: the host\'s instructions open with an intro, never an agenda question; the opening goes once the call is under way', async () => {
  const r = stubRoom({ calls: 3, agenda: ['Talking: what feels off about the timing right now?', 'Slides'] });
  try {
    const parts = await instructionParts(r.ctx, hostVoice(r.ctx), { resume: '' });
    const opening = parts.find((p) => p.name === 'opening');
    assert.ok(opening && !opening.volatile, 'a stable part, before the agenda: the cache holds for the call');
    assert.ok(parts.findIndex((p) => p.name === 'opening') < parts.findIndex((p) => p.name === 'agenda'));
    assert.match(opening.text, /Your first line is never a question from the agenda, the brief or the playbook, nor any question about the work/);
    assert.match(opening.text, /name the items in one sentence \(their short names, never their questions\)/);
    assert.doesNotMatch(parts.map((p) => p.text).join('\n'), /Secret Earlier Room|Secret topic/, 'no history content in the instructions');
    assert.doesNotMatch(PERSONA, /messy or structured/);
    assert.match(PERSONA, /never your first line/);
    const later = await instructionParts(r.ctx, hostVoice(r.ctx), { resume: '# Resuming: the conversation so far\n\nturns' });
    assert.ok(!later.some((p) => p.name === 'opening'), 'a renewed or rejoined host carries on');
    r.ctx.config.participants.push({ id: 'v2', kind: 'voice', name: 'Echo' });
    const panel = await instructionParts(r.ctx, { id: 'v2', kind: 'voice', name: 'Echo' }, { resume: '' });
    assert.ok(!panel.some((p) => p.name === 'opening'), 'a panel voice never opens the call');
  } finally { r.done(); }
});

test('B115, B82: no long read-back; the outcome read-back close_item asks for is let through', () => {
  assert.match(PERSONA, /Never restate or summarise their turn/);
  for (const t of ['Got it. You want a smoother start that adapts to experience, with a simple tracker on the laptop.',
    'You are aiming for a lightweight, local record that keeps the experience adaptive without phoning home.',
    "So what I'm hearing is that the timing feels late.", 'It sounds like you want the agenda first.']) assert.ok(readBackOpener(t), t);
  assert.ok(readBackOpener("What's on the agenda? First, pricing.", "What's on the agenda?"), 'his question said again');
  for (const t of ['Who plays what: presenter, critic, researcher, builder, and your own part?', "All set. You're the decider.", 'Faster, or less awkward?', 'Ten dollars works if the trial is short.', 'On it.']) {
    assert.ok(!readBackOpener(t, 'Should we charge ten dollars a month for the solo plan?'), t);
  }
  const now = 10_000;
  const resp = { id: 'r1', at: now - 300, audio: false, tool: false, cancelled: false };
  const o = { transcript: 'Got it. You want a smoother start', resp, now, used: false, host: true, playing: false };
  assert.equal(hostGuard(o), 'readback');
  assert.equal(hostGuard({ ...o, transcript: 'Okay, let me quickly lock' }), 'filler');
  assert.equal(hostGuard({ ...o, used: true }), null, 'once per human turn: the redo plays');
  assert.equal(hostGuard({ ...o, transcript: 'Faster, or less awkward?' }), null);
  assert.match(READBACK_STEER, /Never summarise or repeat their turn back/);
  // close_item's read-back (meeting.mjs) repeats his words on purpose
  const heard = 'Charge twenty dollars per month for the solo plan.';
  const owed = readBackOf('[OUTCOME] Claude closed 2. Pricing: Charge twenty dollars per month for the solo plan. At the next natural pause, read it back to Nic in one line ("Pricing: Charge twenty dollars per month for the solo plan. Right?") and wait');
  assert.equal(owed, 'Pricing: Charge twenty dollars per month for the solo plan. Right?');
  const say = { ...o, transcript: 'Pricing: Charge twenty dollars per month for', heard };
  assert.equal(hostGuard(say), 'readback', 'unasked, it is a read-back');
  assert.equal(hostGuard({ ...say, owed }), null, 'asked for, it is said');
  assert.ok(isOwedReadBack('Pricing: charge twenty', owed)); assert.ok(!isOwedReadBack('Charge twenty dollars per month', owed));
});

test('B116 review: the agenda drawer closed by a restart is a new revision', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'view-'));
  const store = createFileStore(dir);
  await store.writeJson('view.json', { layout: { orb: 'full', stage: 'hidden', panel: 'hidden' }, stage: {}, panel: { tab: 'chat' }, captions: true, agenda: true, rev: 5 });
  const ctx = { store, bus: { emit() {}, push() {} }, now: () => Date.now(), config: { layout: 'talk' } };
  const v = await createView(ctx, { artifacts: { list: () => [], find: () => null } });
  assert.equal(v.get().agenda, false); assert.equal(v.get().rev, 6, 'a tab that saw rev 5 open takes the change');
  assert.equal((await store.readJson('view.json')).rev, 6);
  await store.writeJson('view.json', { ...(await store.readJson('view.json')), agenda: false });
  assert.equal((await createView(ctx, { artifacts: { list: () => [], find: () => null } })).get().rev, 6, 'closed already: no new revision');
});

test('B117 review P3: reopening a room offline (conn-live reopen <folder>) updates its line', async () => {
  const dir = path.join(TMP, 'offline-room'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'Offline room' }));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ started_at: iso('09:00'), call_started_at: iso('09:00'), ended: iso('09:30'), status: 'ended' }));
  H.upsertHistory({ v: 2, room: 'Offline room', started: iso('09:00'), ended: iso('09:30'), minutes: 30, status: 'ended', dir, since: null, acc_min: 30 });
  const ctx = await createSession(dir);
  try { await reopenRoom(ctx, 'director'); } finally { await ctx.record.flush(); await ctx.store.flush(); ctx.store.unlock(); }
  const e = H.readHistory().find((x) => x.dir === H.historyKey(dir));
  assert.deepEqual([e.status, e.minutes, e.ended], ['reopened', 30, null]);
});

// ---------- a real server ----------

let S;
before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), '# Conn, the opening\n\nNic tests how a call opens.');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. The intro\n2. The history\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Opening test', participants: { human: { name: 'Nic' }, voice: { name: 'Conn' }, director: { name: 'Claude' } }, room: { ack: false } }));
  // an earlier call on this machine, before the room starts: Nic is a returning user
  H.upsertHistory({ v: 2, room: 'Secret Earlier Room', topic: 'Secret topic', started: '2026-12-10T09:00:00.000Z', ended: '2026-12-10T09:30:00.000Z', minutes: 30, status: 'ended', dir: '/elsewhere/earlier', since: null, acc_min: 30 });
  for (let i = 0; i < 10 && !S; i++) {
    try { S = await startServer({ dir: DIR, port: 4700 + Math.floor(Math.random() * 10), quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
});
after(async () => { await S?.close(); });

test('B117, B116 review P1: the minted host instructions carry the opening, never the history; the line, the director and the CLI', async () => {
  const ctx = S.ctx;
  const st = ctx.status();
  assert.equal(st.history.calls_before, 1); assert.ok(!('last' in st.history), 'the status names no earlier session');
  assert.equal(st.opening.plan, 'returning');
  assert.equal(H.readHistory().filter((e) => e.dir === H.historyKey(ctx.dir)).length, 0, 'no line before the human joins');
  // the director prepares the opening before he joins
  const set = await doAction(ctx, 'room.opening', { note: 'Start with the intro item.', topic: 'How a call opens' }, { channel: 'cli', by: 'director' });
  assert.equal(set.opening.note, 'Start with the intro item.'); assert.ok(!set.refused);
  // he joins: the host is minted (fake provider: nothing leaves the machine in tests)
  await mintSession(ctx, {});
  const sent = JSON.stringify(fakeMints.at(-1));
  assert.match(sent, /Nic has used Conn Live before: no tour, go straight in\./);
  assert.match(sent, /Claude's note for this opening \(it wins where it differs\): Start with the intro item\./);
  assert.doesNotMatch(sent, /Secret Earlier Room|Secret topic|elsewhere\/earlier/, 'no history content goes to the provider');
  let mine = H.readHistory().find((e) => e.dir === H.historyKey(ctx.dir));
  assert.deepEqual([mine.status, mine.room, mine.topic], ['live', 'Opening test', 'How a call opens']);
  assert.equal(mine.director_session, 'cc-session-test-1', 'the session that started the room directs the call it joins');
  // review: a late change of plan is refused and never reaches the host; the topic still changes
  const late = await doAction(ctx, 'room.opening', { plan: 'first', note: 'Do the tour after all.', topic: 'Openings' }, { channel: 'cli', by: 'director' });
  assert.equal(late.refused, true); assert.equal(late.opening.plan, 'returning'); assert.equal(ctx.state.opening.note, 'Start with the intro item.');
  const again = await splitInstructions(ctx, ctx.config.participants.find((p) => p.id === 'voice'), { resume: '' });
  assert.doesNotMatch(again.base, /Do the tour after all|first call with Conn Live/);
  assert.equal(H.readHistory().find((e) => e.dir === H.historyKey(ctx.dir)).topic, 'Openings');
  // the director's watch ping during the live call names it
  await doAction(ctx, 'director.ping', { watch: true, session: 'cc-session-test-2' }, { channel: 'cli', by: 'director' });
  assert.equal(H.readHistory().find((e) => e.dir === H.historyKey(ctx.dir)).director_session, 'cc-session-test-2');
  await doAction(ctx, 'room.end', { summary: 'done' }, { channel: 'cli', by: 'director' });
  mine = H.readHistory().find((e) => e.dir === H.historyKey(ctx.dir));
  assert.equal(mine.status, 'ended'); assert.ok(mine.ended);
  // review: another Claude session looking at the ended room does not take the call over
  await doAction(ctx, 'director.ping', { watch: true, session: 'cc-someone-else' }, { channel: 'cli', by: 'director' });
  H.syncHistory(ctx, { event: 'close' });
  assert.equal(H.readHistory().find((e) => e.dir === H.historyKey(ctx.dir)).director_session, 'cc-session-test-2');
  assert.equal(ctx.state.director_session, 'cc-session-test-2');
  // the local history is for the director and the human, never a named agent's engine
  assert.throws(() => REGISTRY.get('history.list').handler(ctx, {}, { kind: 'agent', by: 'gemini' }), /director and the human only/);
  assert.ok(REGISTRY.get('history.list').handler(ctx, {}, { kind: 'agent', by: 'director' }).calls.some((e) => e.room === 'Opening test'));
  const run = promisify(execFile);
  const out = await run(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'history'], { env: { ...process.env, CONN_LIVE_HOME: HOME } });
  assert.match(out.stdout, /Opening test: Openings/); assert.match(out.stdout, /Secret Earlier Room: Secret topic/);
  assert.match(out.stdout, /\d+ calls on this machine, in .*history\.jsonl/);
  await doAction(ctx, 'room.reopen', {}, { channel: 'cli', by: 'director' });
  assert.equal(H.readHistory().find((e) => e.dir === H.historyKey(ctx.dir)).status, 'reopened');
});

test('B116: the host opens and closes the agenda drawer itself, at once; with no agenda there is nothing to open', async () => {
  const ctx = S.ctx;
  assert.ok(voiceTools(ctx, 'voice').some((t) => t.name === 'show_agenda'), 'a host tool');
  await ctx.view.change({ preset: 'talk' }, 'human', { human: true }); // the human just moved the view: layout changes would be proposals
  const open = await doAction(ctx, 'agenda.show', { open: true }, { channel: 'voice', by: 'voice', tool: 'show_agenda' });
  assert.equal(open.applied, true); assert.equal(ctx.view.get().agenda, true);
  assert.match(open.note, /ask if it is right/);
  const close = await doAction(ctx, 'agenda.show', { open: false }, { channel: 'voice', by: 'voice', tool: 'show_agenda' });
  assert.equal(close.applied, true); assert.equal(ctx.view.get().agenda, false);
  assert.ok(ctx.bus.recent.some((e) => e.tag === 'LAYOUT' && /agenda drawer open/.test(e.text)));
  const list = ctx.agenda.list; ctx.agenda.list = () => [];
  try {
    const none = await doAction(ctx, 'agenda.show', { open: true }, { channel: 'voice', by: 'voice', tool: 'show_agenda' });
    assert.equal(none.applied, false); assert.equal(none.open, false); assert.match(none.note, /no agenda yet/);
    assert.equal(ctx.view.get().agenda, false, 'no flag left to open it later');
  } finally { ctx.agenda.list = list; }
});
