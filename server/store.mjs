// The one persistence seam. Every read and write of session data, config.json included, goes through a store, and
// research memory roots are read through the same confined reader. v1 ships the file backend below (the session
// folder is the truth, same layout as docs/contract.md). Keys are relative POSIX paths ("state.json",
// "artifacts/board.excalidraw").
//
//   read(key, {max}) -> Buffer|null    readText(key) -> string ('' if absent)    readJson(key) -> obj|null
//   open(key) -> { stream, size }|null (serving bytes)    stat(key) -> {size, mtimeMs}|null    list(prefix) -> names
//   write(key, data, {held})  (atomic)   writeJson(key, obj)   append(key, text)   create(key, data) (exclusive, 409)
//   remove(key)    serial(key, fn): run fn exclusively for key (callers inside it write with { held: true })
//   events.append(ev) / events.load()    watch(prefix, onChange) -> close()    lock(info) / unlock()    flush()
//
// Only ENOENT reads as "absent"; any other failure, an empty or invalid JSON record, a record over the size
// limit, or a symlink at any level under the root is an error. Writes go to an exclusive temp file, then rename.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const err = (status, message) => Object.assign(new Error(message), { status });
export const RECORD_MAX = 4 * 1024 * 1024;
const NOFOLLOW = fs.constants.O_NOFOLLOW || 0;
const LOCKED = new Set(); // session roots locked by this process
const within = (base, p) => { const r = path.relative(base, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const rand = () => crypto.randomBytes(4).toString('hex');

// Read-only access confined to one canonical root: no "..", no absolute keys, no symlink anywhere below the root,
// and every open is re-checked against the path after it succeeds.
function confined(rootArg) {
  const root = fs.realpathSync(rootArg);
  const parts = (key) => {
    const k = String(key ?? '');
    if (!k || k.includes('\0') || path.isAbsolute(k) || /^[a-zA-Z]:/.test(k) || k.split(/[\\/]/).some((s) => s === '..')) throw err(400, `bad path: ${k}`);
    return k.split(/[\\/]/).filter((s) => s && s !== '.');
  };
  async function resolve(key) {
    let p = root;
    for (const part of parts(key)) {
      p = path.join(p, part);
      let st; try { st = await fsp.lstat(p); } catch (e) { if (e.code === 'ENOENT') return path.join(root, ...parts(key)); throw err(403, `cannot check ${key}: ${e.code}`); }
      if (st.isSymbolicLink()) throw err(403, `symlinks are refused: ${key}`);
    }
    return p;
  }
  // a file replaced by an atomic rename between the open and the check (a concurrent writer) is opened again;
  // anything else that moved (out of the root, a swap that keeps happening) is refused
  async function openRead(key, tries = 3) {
    try { return await openOnce(key); } catch (e) { if (e.replaced && tries > 1) return openRead(key, tries - 1); throw e; }
  }
  async function openOnce(key) {
    const p = await resolve(key);
    let fh; try { fh = await fsp.open(p, fs.constants.O_RDONLY | NOFOLLOW); } catch (e) { if (e.code === 'ENOENT') return null; if (e.code === 'ELOOP') throw err(403, `symlinks are refused: ${key}`); throw e; }
    try {
      const st = await fh.stat();
      if (!st.isFile()) { await fh.close(); return null; }
      const real = await fsp.realpath(p); const again = await fsp.stat(real);
      if (!within(root, real)) throw err(403, `moved while opening: ${key}`);
      if (again.ino !== st.ino || again.dev !== st.dev) throw Object.assign(err(403, `moved while opening: ${key}`), { replaced: true });
      return { fh, size: st.size, mtimeMs: st.mtimeMs };
    } catch (e) { await fh.close(); throw e; }
  }
  // read(key, { max }) reads at most max bytes (a bounded prefix), else the whole blob
  async function read(key, { max } = {}) {
    const f = await openRead(key); if (!f) return null;
    try {
      if (!max) return await f.fh.readFile();
      const b = Buffer.alloc(Math.min(max, f.size)); const { bytesRead } = await f.fh.read(b, 0, b.length, 0); return b.subarray(0, bytesRead);
    } finally { await f.fh.close(); }
  }
  const readText = async (key) => (await read(key))?.toString('utf8') ?? '';
  async function readJson(key, { max = RECORD_MAX } = {}) {
    const b = await read(key, { max: max + 1 });
    if (!b) return null;
    if (b.length > max) throw err(413, `${key} is larger than ${max} bytes`);
    const t = b.toString('utf8');
    if (!t.trim()) throw err(500, `${key} is empty; fix or remove it`);
    try { return JSON.parse(t); } catch (e) { throw err(500, `${key} is not valid JSON (${e.message}); fix or remove it`); }
  }
  async function stat(key) {
    try { const s = await fsp.lstat(await resolve(key)); return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  async function list(prefix) {
    try { return (await fsp.readdir(await resolve(prefix), { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return []; throw e; }
  }
  return { root, parts, resolve, openRead, read, readText, readJson, stat, list };
}

// A research memory root (or any read-only root): the same confinement, reads only. null if the root is missing.
export function readOnlyRoot(dir) {
  try { const c = confined(dir); return { root: c.root, list: c.list, readJson: c.readJson, stat: c.stat }; } catch { return null; }
}

export function createFileStore(dirArg) {
  const dir = path.resolve(dirArg);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw err(404, `no such session folder: ${dir}`);
  const c = confined(dir); const root = c.root;
  for (const d of ['artifacts', 'attachments', 'audio', 'jobs', 'research']) {
    const p = path.join(root, d);
    if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink()) throw err(403, `${d}/ is a symlink; refusing to open this session`);
    fs.mkdirSync(p, { recursive: true });
  }

  // serial(key, fn): one queue per key, so every read-modify-write on a key is a transaction
  const queues = new Map();
  function serial(key, fn) {
    const run = (queues.get(key) || Promise.resolve()).then(() => fn());
    const tail = run.catch(() => {});
    queues.set(key, tail);
    tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
    return run;
  }

  // mode: a private record (agents.json) is created 0600 and stays so, whatever the umask
  async function writeRaw(key, data, mode) {
    const p = await c.resolve(key);
    await fsp.mkdir(path.dirname(p), { recursive: true }); // nested keys (artifacts/.versions/<name>/v3) make their folder
    const tmp = `${p}.${process.pid}.${rand()}.tmp`;
    try { await fsp.writeFile(tmp, data, { flag: 'wx', ...(mode ? { mode } : {}) }); if (mode) await fsp.chmod(tmp, mode); await fsp.rename(tmp, p); } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
  }
  const write = (key, data, { held = false, mode } = {}) => (held ? writeRaw(key, data, mode) : serial(key, () => writeRaw(key, data, mode)));
  const json = (obj) => JSON.stringify(obj, null, 2) + '\n';
  const writeJson = (key, obj, opts) => write(key, json(obj), opts);
  const append = (key, text) => serial(key, async () => {
    const p = await c.resolve(key); await fsp.mkdir(path.dirname(p), { recursive: true });
    const fh = await fsp.open(p, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | NOFOLLOW, 0o644);
    try { await fh.appendFile(text); } finally { await fh.close(); }
  });
  async function create(key, data = '') {
    try { await fsp.writeFile(await c.resolve(key), data, { flag: 'wx' }); } catch (e) { throw e.code === 'EEXIST' ? err(409, `${key} exists`) : e; }
  }
  const remove = (key) => serial(key, async () => fsp.rm(await c.resolve(key), { force: true }));
  async function open(key) { const f = await c.openRead(key); return f && { stream: f.fh.createReadStream(), size: f.size }; }

  // events.jsonl + feed.log: append-only, written in order
  const events = {
    append: (ev, feedLine) => Promise.all([append('events.jsonl', JSON.stringify(ev) + '\n'), feedLine && append('feed.log', feedLine + '\n')]),
    async load() {
      const out = [];
      for (const l of (await c.readText('events.jsonl')).split('\n')) { if (!l) continue; try { const e = JSON.parse(l); if (e?.tag) out.push(e); } catch { /* torn line */ } }
      return out;
    },
  };

  // fs.watch plus a slow reconciliation tick: the caller's onChange(name|null) rescans on null
  function watch(prefix, onChange, everyMs = 4000) {
    let w = null; let closed = false;
    const start = () => {
      try {
        w = fs.watch(path.join(root, ...c.parts(prefix)), (_e, f) => onChange(f ? path.basename(String(f)) : null));
        w.on('error', () => { try { w.close(); } catch { /* closed */ } if (!closed) setTimeout(start, 1000).unref?.(); onChange(null); });
      } catch { /* polling only */ }
    };
    start();
    const tick = setInterval(() => onChange(null), everyMs); tick.unref?.();
    return () => { closed = true; clearInterval(tick); try { w?.close(); } catch { /* closed */ } };
  }

  // one server per session folder. The lock file is published whole (temp file + hard link, which fails if a lock
  // exists); a stale lock (dead pid) is removed only under a short-lived break lock, and only if it is unchanged.
  const lockFile = path.join(root, '.conn-live.lock');
  const publish = (file, info) => {
    const tmp = `${file}.${process.pid}.${rand()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(info), { flag: 'wx', mode: 0o600 });
    try { fs.linkSync(tmp, file); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } finally { fs.rmSync(tmp, { force: true }); }
  };
  const readLock = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { return e.code === 'ENOENT' ? undefined : {}; } };
  const alive = (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    if (pid === process.pid) return LOCKED.has(root);
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
  };
  function lock(info) {
    // a server of the earlier name (fermi-live) still running this folder holds the old lock file
    const old = readLock(path.join(root, '.fermi-live.lock'));
    if (old && alive(old.pid) && old.pid !== process.pid) throw err(409, `this session is already open in another server (pid ${old.pid}, port ${old.port}). Stop it first.`);
    for (let i = 0; i < 6; i++) {
      if (publish(lockFile, info)) { LOCKED.add(root); return; }
      const cur = readLock(lockFile);
      if (cur === undefined) continue; // released meanwhile
      if (alive(cur.pid)) throw err(409, `this session is already open in another conn-live server (pid ${cur.pid}, port ${cur.port}). Stop it first.`);
      const brk = `${lockFile}.break`;
      if (!publish(brk, { pid: process.pid })) { const b = readLock(brk); if (!b || !alive(b.pid)) fs.rmSync(brk, { force: true }); continue; }
      try { const again = readLock(lockFile); if (again && again.pid === cur.pid && again.started === cur.started) fs.rmSync(lockFile, { force: true }); } finally { fs.rmSync(brk, { force: true }); }
    }
    throw err(409, 'could not take the session lock');
  }
  const unlock = () => { if (readLock(lockFile)?.pid === process.pid && LOCKED.has(root)) fs.rmSync(lockFile, { force: true }); LOCKED.delete(root); };
  const flush = () => Promise.all([...queues.values()]);

  return { kind: 'file', dir: root, read: c.read, readText: c.readText, readJson: c.readJson, stat: c.stat, list: c.list, open,
    write, writeJson, append, create, remove, serial, events, watch, lock, unlock, flush };
}
