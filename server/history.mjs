// The local history (B117, 12 Dec): one master log of this user's calls, on this machine only, never sent anywhere
// (no provider ever gets a line of it: the host's opening is decided here and only its guidance goes out, B116).
// One JSON line per session folder: the room's name, the Claude Code session that directed it, the topic, the
// minutes with a human connected, and where the session's own folder and record are. `conn-live history` prints it.
//
// File: <CONN_LIVE_HOME or ~/.conn-live>/history.jsonl, mode 0600. A line (v 2):
//   {"v":2,"room":"Conn test 2","topic":"Testing Conn","director_session":"6f1c...","started":"2026-12-12T09:03:41.000Z",
//    "ended":"2026-12-12T09:19:02.000Z","minutes":15.4,"status":"ended","dir":"/.../2026-12-11-conn-test-2",
//    "log":"/.../2026-12-11-conn-test-2/transcript.md","since":null,"acc_min":15.4}
// status: live (a call is on, or its server died), ended, stopped (the server stopped mid-call; a restart carries on),
// reopened (ended, then reopened, not joined again yet). Minutes count only while a host is joined: `since` is when the
// stretch now running started (null when none), `acc_min` the minutes before it. Nothing else moves them, so an imported
// line keeps its minutes and a reopened room that ends unjoined adds nothing.
//
// Every write is one read-modify-write under a lock file shared by every room server and the CLI (history.jsonl.lock,
// created exclusively; a lock whose owner is dead, or older than LOCK_STALE_MS, is taken over). The key of a line is
// the folder's true path (fs.realpathSync.native: one key for /tmp and /private/tmp, or a folder named in another case).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { RUNTIME_DIR } from './config.mjs';

export const historyFile = (home = RUNTIME_DIR) => path.join(home, 'history.jsonl');
const MAX_LINES = 2000; // the oldest lines go past this: a long-time user's file stays small
export const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 5_000;
const VERSION = 2;

/** The key of a session folder in the history: its true path when it exists. */
export function historyKey(dir) {
  const abs = path.resolve(String(dir).replace(/^~(?=$|\/)/, process.env.HOME || '~'));
  try { return fs.realpathSync.native(abs); } catch { return abs; }
}

/** Every line, oldest first; a torn or foreign line is skipped. A missing file is empty; any other read error throws. */
export function readHistory(file = historyFile()) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const out = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try { const e = JSON.parse(l); if (e && typeof e === 'object' && typeof e.dir === 'string') out.push(e); } catch { /* a torn line */ }
  }
  return out;
}

// ---------- the lock ----------
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Run fn() holding the history's lock (synchronous). Throws when the lock cannot be had within LOCK_WAIT_MS. */
export function withHistoryLock(file, fn) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const lock = `${file}.lock`;
  const token = `${process.pid} ${crypto.randomBytes(6).toString('hex')} ${Date.now()}`;
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try { const fd = fs.openSync(lock, 'wx', 0o600); fs.writeSync(fd, token); fs.closeSync(fd); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    // held: take it over if its owner is gone or it is old (a crash between open and unlink)
    let held = ''; let age = 0;
    try { held = fs.readFileSync(lock, 'utf8'); age = Date.now() - fs.statSync(lock).mtimeMs; } catch { continue; } // released meanwhile
    const pid = Number(held.split(' ')[0]);
    if ((pid && !alive(pid)) || age > LOCK_STALE_MS) { try { if (fs.readFileSync(lock, 'utf8') === held) fs.unlinkSync(lock); } catch { /* someone else did */ } continue; }
    if (Date.now() > until) throw new Error(`history is locked by process ${pid || '?'} (${lock})`);
    pause(5 + Math.floor(Math.random() * 10));
  }
  try { return fn(); } finally { try { if (fs.readFileSync(lock, 'utf8') === token) fs.unlinkSync(lock); } catch { /* gone */ } }
}

function writeAll(file, lines) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, lines.slice(-MAX_LINES).map((e) => JSON.stringify(e)).join('\n') + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** One locked read-modify-write: change(lines) returns the new lines (or undefined: nothing to write). */
export function updateHistory(file, change) {
  return withHistoryLock(file, () => {
    const all = readHistory(file);
    const next = change(all);
    if (next) writeAll(file, next);
    return next || all;
  });
}

/** Write one session's line (keyed by its folder): replaced in place, else appended. */
export function upsertHistory(entry, file = historyFile()) {
  const e = { ...entry, dir: historyKey(entry.dir) };
  updateHistory(file, (all) => { const i = all.findIndex((x) => x.dir === e.dir); if (i >= 0) all[i] = e; else all.push(e); return all; });
  return e;
}

/** The calls before this one: every other folder's line, and this folder's own only when its call was over (ended, or
 *  reopened since); a live or stopped line of its own is this very call, picked up again. A count, and the newest. */
export function historyBefore(dir, file = historyFile()) {
  const key = historyKey(dir);
  const others = readHistory(file).filter((e) => e.started && (e.dir !== key || e.status === 'ended' || e.status === 'reopened'));
  others.sort((a, b) => String(a.started).localeCompare(String(b.started)));
  const last = others.at(-1) || null;
  return { count: others.length, last: last && { room: last.room, topic: last.topic || '', started: last.started, minutes: last.minutes ?? null, dir: last.dir } };
}

const minutesBetween = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 6000) / 10);
const round1 = (n) => Math.round(n * 10) / 10;

/**
 * The line for a room as its state says now. `event`: join (the host joined: a stretch starts if none runs), close (the
 * server stops: the stretch ends) or anything else (a lifecycle change or a metadata update). Null before the human
 * first joined. `serverStartedAt`: a stretch older than this server was left open by one that died: it is dropped,
 * its minutes as last written kept.
 */
export function entryOf(ctx, prev = null, { event = 'sync', now = Date.now() } = {}) {
  const st = ctx.state || {};
  if (!st.started_at) return null; // the human never joined: not a call
  const t = new Date(now).toISOString();
  let acc = Number(prev?.acc_min ?? prev?.minutes) || 0;
  let since = prev?.since || null;
  if (since && ctx.serverStartedAt && Date.parse(since) < ctx.serverStartedAt) { acc = Number(prev.minutes) || 0; since = null; }
  const runningMin = () => round1(acc + (since ? minutesBetween(since, t) : 0));
  let status; let minutes;
  if (st.ended) { // ended: the stretch that ran closes at the end
    minutes = since ? round1(acc + minutesBetween(since, st.ended)) : round1(acc);
    acc = minutes; since = null; status = 'ended';
  } else if (!st.call_started_at) { // reopened, not joined again: nothing runs
    minutes = round1(acc); since = null; status = 'reopened';
  } else if (event === 'close') {
    minutes = runningMin(); acc = minutes; since = null; status = 'stopped';
  } else {
    if (event === 'join' && !since) since = t;
    minutes = runningMin();
    status = since ? 'live' : prev?.status === 'stopped' ? 'stopped' : 'live';
  }
  const dir = historyKey(ctx.dir);
  return {
    v: VERSION,
    room: ctx.config?.title || path.basename(dir),
    topic: st.topic || prev?.topic || topicOf(ctx),
    director_session: st.director_session || prev?.director_session || null,
    started: st.started_at,
    ended: st.ended || null,
    minutes, status, dir, log: path.join(dir, 'transcript.md'), since, acc_min: acc,
  };
}

/** A brief's first line of text: past a YAML front matter, without heading marks. */
export function briefHead(text) {
  let t = String(text || '').slice(0, 4000);
  if (/^---\s*\n/.test(t)) { const end = t.indexOf('\n---', 3); t = end >= 0 ? t.slice(t.indexOf('\n', end + 1) + 1) : ''; }
  return t.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find((l) => l && !/^-{3,}$/.test(l)) || '';
}

/** The topic when the director has not named one: the brief's first line, else the first agenda item. */
export function topicOf(ctx) {
  let brief = '';
  try { brief = fs.readFileSync(path.join(ctx.dir, 'brief.md'), 'utf8'); } catch { /* no brief */ }
  const first = briefHead(brief);
  const item = ctx.agenda?.list?.()?.[0];
  return String(first || item?.title || item?.text || '').slice(0, 160);
}

/** Bring this room's line up to date (one locked read-modify-write). Never throws: the history must not break a room. */
export function syncHistory(ctx, opts = {}) {
  try {
    const file = opts.file || historyFile();
    const key = historyKey(ctx.dir);
    let out = null;
    updateHistory(file, (all) => {
      const i = all.findIndex((x) => x.dir === key);
      const e = entryOf(ctx, i >= 0 ? all[i] : null, opts);
      if (!e) return undefined;
      out = e;
      if (i >= 0) all[i] = e; else all.push(e);
      return all;
    });
    return out;
  } catch (err) {
    ctx.bus?.emit?.('system', 'ERROR', `history: ${err.message}`);
    return null;
  }
}

/** One readable line per call, newest last (the CLI). */
export function historyLines(list) {
  return list.map((e) => {
    const day = String(e.started || '').slice(0, 16).replace('T', ' ');
    const mins = e.minutes == null ? '?' : `${e.minutes} min`;
    const st = { ended: '', live: ' (live, or the server died)', stopped: ' (stopped mid-call)', reopened: ' (reopened)' }[e.status] ?? '';
    return `${day}  ${mins.padEnd(9)} ${e.room}${e.topic && e.topic !== e.room ? `: ${e.topic}` : ''}${st}\n    director ${e.director_session || 'unknown'}  ${e.dir}`;
  });
}

/**
 * Bring an older file to the current shape, once, with a backup beside it (history.jsonl.bak-<time>): every key is the
 * folder's true path (two lines of one folder become one: the later start's fields, the larger minutes), the old
 * bookkeeping (call_at, base_min) becomes acc_min, and nothing runs. -> { changed, backup, before, after }
 */
export function migrateHistory(file = historyFile()) {
  let res = { changed: false, backup: null, before: 0, after: 0 };
  updateHistory(file, (all) => {
    res.before = all.length;
    const byKey = new Map();
    for (const e of all) {
      const dir = historyKey(e.dir);
      const { call_at: _c, base_min: _b, ...rest } = e;
      const x = { v: VERSION, ...rest, dir, log: path.join(dir, 'transcript.md'), since: e.v === VERSION ? e.since ?? null : null, acc_min: Number(e.acc_min ?? e.minutes) || 0 };
      if (x.status === 'live' && e.v !== VERSION) x.status = 'stopped';
      const had = byKey.get(dir);
      byKey.set(dir, had ? { ...(String(had.started) > String(x.started) ? had : x), minutes: Math.max(Number(had.minutes) || 0, Number(x.minutes) || 0) } : x);
    }
    const next = [...byKey.values()].sort((a, b) => String(a.started || '').localeCompare(String(b.started || '')));
    res.after = next.length;
    if (JSON.stringify(next) === JSON.stringify(all)) return undefined;
    res.backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(file, res.backup);
    fs.chmodSync(res.backup, 0o600);
    res.changed = true;
    return next;
  });
  return res;
}

// ---------- importing calls that happened before the history existed (B117, 12 Dec) ----------
// `conn-live history --import <dir>...`: each session folder (a root may be one, or hold them) gets a line built from
// its own files: config.json's title (the room), brief.md's first line or the first agenda item (the topic), and
// events.jsonl: the first human join, the minutes with a human connected, and whether the room ended. A folder nobody
// ever joined is skipped; one already in the history is never added again (the folder's true path is the key).

const JOIN_GAP_MS = 5 * 60e3; // events further apart than this inside a call: nobody was there in between
const CALL_TAGS = new Set(['STT', 'SAY', 'VOICE', 'RT', 'VAD', 'BARGE', 'CLIP', 'PARTIAL', 'TOOL', 'FLOOR', 'PREEMPT', 'CHAT', 'STEER', 'TASK', 'ECHO']);
const isJoin = (e) => e.tag === 'CONNECT' && (!!e.data?.participant || /controlling tab/.test(e.text || ''));
const isServerStart = (e) => e.tag === 'CONNECT' && /^server ready\b/.test(e.text || '');

/** A session folder's past calls, from its files: a history line, or null when nobody ever joined. */
export function entryFromFolder(dirArg) {
  const dir = historyKey(dirArg);
  const read = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
  const events = [];
  for (const l of read('events.jsonl').split('\n')) { if (!l.trim()) continue; try { const e = JSON.parse(l); if (e?.ts) events.push(e); } catch { /* a torn line */ } }
  const joins = events.filter(isJoin);
  if (!joins.length) return null;
  let config = {}; try { config = JSON.parse(read('config.json') || '{}'); } catch { /* none */ }
  // the minutes: from each join, while the call's own events keep coming; a gap of 5 minutes or more counts nothing
  // (the last one before the end too); a restart or the end closes the stretch until the next join
  let ms = 0; let inCall = false; let at = 0; let ended = null;
  const step = (t) => { const gap = t - at; if (gap > 0 && gap <= JOIN_GAP_MS) ms += gap; at = t; };
  for (const e of events) {
    const t = Date.parse(e.ts);
    if (isJoin(e)) { if (!inCall) { inCall = true; at = t; } continue; }
    if (e.tag === 'END') { if (inCall) step(t); inCall = false; ended = e.ts; continue; }
    if (e.tag === 'REOPEN') { ended = null; inCall = false; continue; }
    if (isServerStart(e)) { inCall = false; continue; }
    if (inCall && CALL_TAGS.has(e.tag)) step(t);
  }
  let state = {}; try { state = JSON.parse(read('state.json') || '{}'); } catch { /* none */ }
  const agendaFirst = read('agenda.md').split('\n').map((l) => l.replace(/^\s*\d+[.)]\s*/, '').replace(/^\[[a-z]+\]\s*/i, '').trim()).find(Boolean);
  const minutes = round1(ms / 60e3);
  return {
    v: VERSION,
    room: config.title || path.basename(dir),
    topic: String(state.topic || briefHead(read('brief.md')) || agendaFirst || '').slice(0, 160),
    director_session: state.director_session || null,
    started: joins[0].ts,
    ended,
    minutes,
    status: ended ? 'ended' : 'stopped',
    dir,
    log: path.join(dir, 'transcript.md'),
    since: null,
    acc_min: minutes,
    imported: true,
  };
}

/** The session folders under the roots (a root that is one counts itself), by their true paths, sorted. */
export function sessionFolders(roots) {
  const out = new Set();
  const isSession = (d) => fs.existsSync(path.join(d, 'events.jsonl')) && fs.existsSync(path.join(d, 'config.json'));
  for (const r of roots) {
    const root = historyKey(r);
    if (isSession(root)) { out.add(root); continue; }
    let names = []; try { names = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const n of names) if (n.isDirectory() && isSession(path.join(root, n.name))) out.add(historyKey(path.join(root, n.name)));
  }
  return [...out].sort();
}

/** Add the past calls of the folders under `roots`. dryRun: say what would be added, write nothing. */
export function importHistory(roots, { file = historyFile(), dryRun = false } = {}) {
  const folders = sessionFolders(roots);
  const plan = (known) => {
    const added = []; const skipped = [];
    for (const dir of folders) {
      if (known.has(dir)) { skipped.push({ dir, why: 'already in the history' }); continue; }
      const e = entryFromFolder(dir);
      if (!e) { skipped.push({ dir, why: 'nobody ever joined' }); continue; }
      added.push(e);
    }
    return { added, skipped };
  };
  if (dryRun) return { file, ...plan(new Set(readHistory(file).map((e) => historyKey(e.dir)))), dry_run: true };
  let res;
  updateHistory(file, (all) => { // decided and written under the lock: a room writing meanwhile is never lost
    res = plan(new Set(all.map((e) => historyKey(e.dir))));
    if (!res.added.length) return undefined;
    return [...all, ...res.added].sort((a, b) => String(a.started || '').localeCompare(String(b.started || '')));
  });
  return { file, ...res, dry_run: false };
}
