// Artifacts: one file per artifact in artifacts/ (through the store). Versions bump on every change, from the
// app, an action, or the director editing files directly (watched). File names are validated, never rewritten.
// Every version of a text artifact is kept in artifacts/.versions/<name>/ (v<n> + index.jsonl); images and .url
// files are not. Boards save every 800 ms, so they keep one snapshot per editing burst (contract v1.2 gaps, 5).
import crypto from 'node:crypto';
import { err } from './store.mjs';
import { isPage, pageTitle } from './pages.mjs';
import { boardStamp } from './board.mjs';

const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif)$/i;
export function kindOf(file, url) {
  if (/\.excalidraw$/i.test(file)) return 'board';
  if (/\.(md|markdown)$/i.test(file)) return 'markdown';
  if (/\.html?$/i.test(file)) return 'html';
  if (IMAGE.test(file)) return 'image';
  if (/\.url$/i.test(file)) return isLocalUrl(url) ? 'app' : 'url';
  return 'code'; // shown as source; *.choices.json, *.ladder.md and *.mmd are recognised by name in the app
}
// another local web app (http://localhost:<port> or 127.0.0.1): embedded full-height as an "app" artifact
/** The first Markdown heading, plain: a doc's tab title (9 Dec: tabs named from slugged asks were unreadable) */
export function mdTitle(text) {
  let fence = false;
  for (const line of String(text).split('\n').slice(0, 60)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) { const t = m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim(); if (t) return t.slice(0, 120); }
  }
  return null;
}
/** A readable name for a URL with no title: its last meaningful path or hash segment ("#/b/new-design" -> "New design"), else the host */
export function urlLabel(href) {
  try {
    const u = new URL(href);
    const parts = `${u.pathname}${u.hash.replace(/^#/, '/')}`.split('/').filter((p) => p && !/^(b|board|d|doc|p|page|index\.html?)$/i.test(p));
    const last = parts.at(-1);
    const words = last ? decodeURIComponent(last).replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim() : '';
    if (words.length > 60 || /[^\s]{32,}/.test(words)) return u.host; // a token, not a name (B90)
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : u.host;
  } catch { return String(href); }
}
export const isLocalUrl = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname); } catch { return false; } };

const TEMP = /(~|\.swp|\.swx|\.tmp|\.crdownload|\.part)$/i;
// a plain file name: no separators, no control characters, no dot files; unicode is fine
export function validName(f) {
  const s = String(f ?? '');
  if (!s || s.length > 200 || /[\\/\0-\x1f\x7f]/.test(s) || s.startsWith('.') || TEMP.test(s) || s === 'Thumbs.db') return null;
  return s;
}
const VERSIONED = (name) => !/\.(excalidraw|url)$/i.test(name) && !IMAGE.test(name);
const BOARD = (name) => /\.excalidraw$/i.test(name);
const vdir = (name) => `artifacts/.versions/${name}`;

// B166 (16 Dec quick test 15:11): "open the whiteboard" in a room with no board yet was a 404 ("nothing to focus called
// board.excalidraw"). A request for the whiteboard by name (board.excalidraw, board, whiteboard) opens the room's board,
// as the app's Board button does: a board by that very name, else board.excalidraw, else the newest board, else a blank
// board.excalidraw, made once the view change is known to be valid (server/view.mjs `pending`). Only real boards
// (.excalidraw) answer to it: no loose match (a dashboard.html is not the board). Any other name is left alone.
export const WHITEBOARD = /^(?:the\s+)?(?:white[\s-]?)?board(?:\.excalidraw)?$/i;
export const BLANK_BOARD = 'board.excalidraw';
export const EMPTY_BOARD = JSON.stringify({ type: 'excalidraw', version: 2, source: 'conn-live', elements: [], appState: { viewBackgroundColor: '#ffffff' }, files: {} });
/** -> { name, create } (create: no board yet, board.excalidraw is to be made), or null (not the whiteboard) */
export function whiteboardFor(artifacts, ref) {
  const f = String(ref ?? '').trim();
  if (!artifacts || !WHITEBOARD.test(f)) return null;
  const boards = artifacts.list().filter((a) => a.kind === 'board' || BOARD(a.id));
  if (!boards.length) return { name: BLANK_BOARD, create: true };
  const pick = boards.find((a) => a.id.toLowerCase() === f.toLowerCase()) || boards.find((a) => a.id === BLANK_BOARD)
    || [...boards].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))[0];
  return { name: pick.id, create: false };
}
/** Write the blank board. Someone made it meanwhile (a 409 on base 0): theirs is the board. Any other error goes up. */
export async function makeBlankBoard(artifacts, writer) {
  try { await artifacts.write(BLANK_BOARD, Buffer.from(EMPTY_BOARD), writer, { base: 0, reason: 'a blank whiteboard, asked for by name' }); } catch (e) { if (e.status !== 409) throw e; }
}

// boardRestore(old, cur): the bytes that bring back an old board so that it wins every open editor's merge (which
// keeps the higher element version): each old element gets a version well above both its old and its current one,
// and elements added since come back as deleted. The margin covers what an open editor adds on its own before saving
// (re-measuring text after the fonts load bumps every element, and edits made in the last 800 ms are unsaved).
// Unparseable input is returned as it was.
const RESTORE_MARGIN = 100;
export function boardRestore(oldBuf, curBuf, now = Date.now()) {
  const parse = (b) => { try { const j = JSON.parse(String(b ?? '')); return j && Array.isArray(j.elements) ? j : null; } catch { return null; } };
  const o = parse(oldBuf); if (!o) return oldBuf;
  const cur = new Map((parse(curBuf)?.elements || []).filter((e) => e?.id).map((e) => [e.id, e]));
  const nonce = () => crypto.randomInt(2 ** 31);
  const bump = (e, v) => ({ ...e, version: v + RESTORE_MARGIN, versionNonce: nonce(), updated: now });
  const ids = new Set();
  const elements = o.elements.map((e) => {
    if (!e?.id || !Number.isFinite(e.version)) return e; // a hand-written skeleton: nothing to win against
    ids.add(e.id);
    return bump(e, Math.max(e.version, cur.get(e.id)?.version ?? 0));
  });
  for (const e of cur.values()) if (!ids.has(e.id) && Number.isFinite(e.version) && !e.isDeleted) elements.push({ ...bump(e, e.version), isDeleted: true });
  return Buffer.from(JSON.stringify({ ...o, elements }, null, 2));
}

// diffSeq(a, b): the shortest edit between two sequences, [{ op: 'same'|'del'|'add', text }] (LCS after trimming the
// common ends; a very large middle falls back to delete-all + add-all)
export function diffSeq(a, b) {
  let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0; while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const A = a.slice(s, a.length - e); const B = b.slice(s, b.length - e); const n = A.length; const m = B.length;
  const out = a.slice(0, s).map((text) => ({ op: 'same', text }));
  if (n * m > 4e6) out.push(...A.map((text) => ({ op: 'del', text })), ...B.map((text) => ({ op: 'add', text })));
  else {
    const T = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i][j] = A[i] === B[j] ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]);
    let i = 0; let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) { out.push({ op: 'same', text: A[i++] }); j++; }
      else if (j >= m || (i < n && T[i + 1][j] >= T[i][j + 1])) out.push({ op: 'del', text: A[i++] });
      else out.push({ op: 'add', text: B[j++] });
    }
  }
  return [...out, ...a.slice(a.length - e).map((text) => ({ op: 'same', text }))];
}
const merge = (ops) => ops.reduce((o, x) => (o.length && o[o.length - 1].op === x.op ? (o[o.length - 1].text += x.text, o) : (o.push({ ...x }), o)), []);
// diffText(a, b): paragraph-level (blank-line separated blocks); a deleted block followed by a similar added one is a
// 'change' with a word-level diff
export function diffText(a, b) {
  const blocks = (t) => String(t).replace(/\r\n/g, '\n').split(/\n[ \t]*\n+/).map((x) => x.trim()).filter(Boolean);
  const ops = diffSeq(blocks(a), blocks(b)); const out = [];
  for (let i = 0; i < ops.length;) {
    if (ops[i].op === 'same') { out.push(ops[i++]); continue; }
    const del = []; const add = [];
    while (i < ops.length && ops[i].op !== 'same') (ops[i].op === 'del' ? del : add).push(ops[i++].text);
    for (let k = 0; k < Math.max(del.length, add.length); k++) {
      const d = del[k]; const x = add[k];
      if (d === undefined || x === undefined) { out.push(d === undefined ? { op: 'add', text: x } : { op: 'del', text: d }); continue; }
      const words = merge(diffSeq(d.split(/(\s+)/), x.split(/(\s+)/)));
      const same = words.filter((w) => w.op === 'same').reduce((n, w) => n + w.text.trim().length, 0);
      if (same * 2 >= 0.4 * (d.length + x.length)) out.push({ op: 'change', text: x, words });
      else out.push({ op: 'del', text: d }, { op: 'add', text: x });
    }
  }
  return { added: out.filter((x) => x.op !== 'same' && x.op !== 'del').length, removed: out.filter((x) => x.op === 'del' || x.op === 'change').length, blocks: out };
}

export const slugify = (s, max = 48) => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').slice(0, max).replace(/-+$/, '') || 'item';

export function createArtifacts(ctx) {
  const { bus, state, store } = ctx;
  const known = state.artifacts; // name -> { version, hash, writer, at, kept?, url?, meta?, writing? }
  for (const [n, k] of Object.entries(known)) if (k.writing) { if (k.version) delete k.writing; else delete known[n]; } // a page a stopped server was writing
  const iso = () => new Date(ctx.now ? ctx.now() : Date.now()).toISOString();
  const hashOf = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
  const isSidecar = (name) => /\.json$/i.test(name) && Object.keys(known).some((k) => k !== name && IMAGE.test(k) && k.replace(IMAGE, '') === name.replace(/\.json$/i, ''));

  function view(name) {
    const k = known[name]; if (!k) return null;
    const kind = kindOf(name, k.url);
    return { id: name, name, kind, url: k.url && /^(url|app)$/.test(kind) ? k.url : `/artifacts/${encodeURIComponent(name)}`, version: k.version,
      ...(k.writer ? { writer: k.writer } : {}), ...(k.at ? { at: k.at } : {}), ...(k.title ? { title: k.title } : {}), ...(k.meta ? { meta: k.meta } : {}), ...(k.writing ? { writing: true } : {}),
      ...(state.archived?.[name] ? { archived: true } : {}) }; // v1.10: out of the tab bar, still here (server/archive.mjs)
  }
  const list = () => Object.keys(known).sort().filter((n) => !isSidecar(n)).map(view).filter(Boolean);
  const find = (ref) => {
    const f = String(ref || '').trim().toLowerCase(); const all = list();
    const base = (x) => x.toLowerCase().replace(/\.[^.]+$/, '');
    const alnum = (x) => base(x).replace(/[^\p{L}\p{N}]+/gu, '');
    const loose = alnum(f); const contains = loose.length >= 4 ? all.filter((a) => alnum(a.id).includes(loose)) : [];
    // exact, then case, then without the extension, then letters and digits only ("q1 approach" is q1-approach.md),
    // then a unique partial match
    return all.find((a) => a.id === ref) || all.find((a) => a.id.toLowerCase() === f) || all.find((a) => base(a.id) === base(f))
      || (loose && all.find((a) => alnum(a.id) === loose)) || (contains.length === 1 ? contains[0] : null) || null;
  };

  // compare the stored bytes with what we know; bump the version and announce on change. Every check and write of
  // one artifact runs inside store.serial(artifacts/<name>), so refresh + version check + write are one transaction.
  const key = (name) => `artifacts/${name}`;
  const KEPT = (name) => (VERSIONED(name) || BOARD(name)) && !isSidecar(name); // has a history on disk
  // keep(): the bytes of version k.version, once (an existing artifact without history is kept on first sight).
  // A snapshot file is immutable: an existing one is never overwritten.
  async function keep(name, buf, k, reason) {
    if (!KEPT(name) || k.kept === k.version) return;
    try {
      const snap = `${vdir(name)}/v${k.version}`;
      if (await store.stat(snap)) {
        if (hashOf(await store.read(snap)) !== k.hash) throw new Error(`v${k.version} is already kept with other bytes`);
      } else {
        await store.write(snap, buf);
        await store.append(`${vdir(name)}/index.jsonl`, JSON.stringify({ v: k.version, by: k.writer, at: k.at || iso(), ...(reason ? { reason: String(reason).slice(0, 200) } : {}), size: buf.length }) + '\n');
      }
      k.kept = k.version; tops.set(name, Math.max(tops.get(name) || 0, k.version)); ctx.saveState();
    } catch (e) { bus.emit('system', 'ERROR', `could not keep ${name} v${k.version}: ${e.message}`); }
  }
  // Boards: one snapshot per editing burst. A burst holds the newest bytes of one writer's run of saves; it is kept
  // after 30 s without a save, when another writer saves, after 5 minutes of continuous editing, on a
  // write with a reason, and on flush (the server stops). Runs under the board's lock (store.serial).
  const idleMs = () => ctx.boardIdleMs ?? 30_000; const burstMs = () => ctx.boardBurstMs ?? 5 * 60_000; // tests shorten them
  const bursts = new Map(); // name -> { buf, k, started, timer }
  const lastBoard = new Map(); // board name -> the bytes of its current version (B257: a write is stamped against them)
  const now = () => (ctx.now ? ctx.now() : Date.now());
  async function settle(name, reason) {
    const b = bursts.get(name); if (!b) return;
    clearTimeout(b.timer); bursts.delete(name);
    await keep(name, b.buf, b.k, reason);
  }
  async function burst(name, buf, k, reason) {
    const prev = bursts.get(name);
    if (prev && prev.k.writer !== k.writer) await settle(name); // the other writer's last version first
    const started = prev && bursts.has(name) ? prev.started : now();
    clearTimeout(prev?.timer);
    bursts.set(name, { buf, k, started });
    if (reason || now() - started >= burstMs()) return settle(name, reason);
    bursts.get(name).timer = setTimeout(() => store.serial(key(name), () => settle(name)).catch(() => {}), idleMs());
  }
  const flush = () => Promise.all([...bursts.keys()].map((name) => store.serial(key(name), () => settle(name)).catch(() => {})));

  // the highest kept version on disk (index lines and v<n> files), read once per process: state.json is saved on a
  // debounce, so after a crash it can trail the snapshots, and numbering must continue after them
  const tops = new Map();
  async function topKept(name) {
    if (!tops.has(name)) {
      const files = (await store.list(vdir(name))).map((f) => Number((f.match(/^v(\d+)$/) || [])[1] || 0));
      tops.set(name, Math.max(0, ...files, ...(await index(name)).map((x) => x.v)));
    }
    return tops.get(name);
  }
  async function index(name) {
    const by = new Map();
    for (const l of (await store.readText(`${vdir(name)}/index.jsonl`)).split('\n')) { try { const e = JSON.parse(l); if (Number.isInteger(e?.v)) by.set(e.v, e); } catch { /* torn line */ } }
    return [...by.values()].sort((x, y) => x.v - y.v);
  }
  async function checkHeld(name, writer = ctx.directorId || 'system', { force = false, open = false, reason, title, data: extra } = {}) {
    let buf = await store.read(key(name));
    if (!buf) {
      if (known[name]?.writing) return view(name); // a page being written (pages.mjs): no file yet
      if (BOARD(name)) { await settle(name); lastBoard.delete(name); } // its open burst is history: kept before the name is forgotten
      if (known[name]) { delete known[name]; if (state.archived) delete state.archived[name]; ctx.saveState(); bus.push('artifact-removed', { id: name }); bus.emit(writer, 'FILE', `${name} removed`, { data: { id: name, removed: true } }); }
      return null;
    }
    let h = hashOf(buf); const k = known[name];
    if (BOARD(name) && k?.hash === h) lastBoard.set(name, buf); // the board as it stands: what the next write is stamped against
    // numbers never go backwards: after a crash, or a file removed and recreated, they continue after the kept history
    const top = KEPT(name) ? await topKept(name) : 0;
    if (top > (k?.version || 0)) {
      const snap = await store.read(`${vdir(name)}/v${top}`);
      if (snap && hashOf(snap) === h) { // the file is the last kept version: adopt it, no new version
        const e = (await index(name)).find((x) => x.v === top) || {};
        known[name] = { version: top, hash: h, writer: e.by || k?.writer || writer, at: e.at || iso(), kept: top }; ctx.saveState();
        if (BOARD(name)) lastBoard.set(name, buf);
        const a = view(name); bus.push('artifact', { artifact: a });
        return a;
      }
    } else if (k && k.hash === h && !force) {
      if (!BOARD(name) || bursts.get(name)?.k.version !== k.version) await keep(name, buf, k); // a board mid-burst waits
      return view(name);
    }
    // B257: a board write wins every open editor's merge: what it changes gets a version above theirs, what it leaves
    // out comes back deleted. Every path lands here (the app, actions, a job's room block, the director's own file edit).
    if (BOARD(name)) {
      const prev = lastBoard.get(name) ?? (k ? await store.read(`${vdir(name)}/v${k.version}`) : null);
      // (S18 review P1) the human's own editor saving keeps its versions: its tab never adopts the echo
      const stamped = prev ? boardStamp(buf, prev, { now: now(), own: !!ctx.humanId && writer === ctx.humanId }) : buf;
      if (stamped !== buf) { buf = Buffer.from(stamped); h = hashOf(buf); await store.write(key(name), buf, { held: true }); }
    }
    const next = { version: Math.max(k?.version || 0, top) + 1, hash: h, writer, at: iso() };
    if (/\.url$/i.test(name)) { const lines = buf.toString('utf8').split('\n').map((l) => l.trim()).filter(Boolean); next.url = lines[0]; if (lines[1]) next.title = lines[1]; }
    else if (/\.md$/i.test(name)) { const t = mdTitle(buf.toString('utf8')); if (t) next.title = t; }
    else if (isPage(name)) { const t = pageTitle(buf.toString('utf8')); if (t) next.title = t; }
    const display = title ?? k?.titleOverride;
    if (display) { next.titleOverride = display; next.title = display; }
    if (IMAGE.test(name)) { try { next.meta = (await store.readJson(`artifacts/${name.replace(IMAGE, '')}.json`)) || undefined; } catch { /* no sidecar */ } }
    known[name] = next; ctx.saveState();
    if (BOARD(name)) lastBoard.set(name, buf);
    if (BOARD(name)) await burst(name, buf, next, reason);
    else await keep(name, buf, next, reason);
    const a = view(name);
    if (!isSidecar(name)) {
      bus.push('artifact', { artifact: { ...a, ...(open ? { open: true } : {}) } });
      bus.emit(writer, a.kind === 'board' ? 'DRAW' : 'FILE', `${name} v${a.version}`, { data: { artifact: a, ...(extra || {}) } });
    }
    return a;
  }
  const check = (name, writer, opts) => store.serial(key(name), () => checkHeld(name, writer, opts));
  // under the artifact's lock: lease claims on artifacts/<name> take the same lock, so the check holds until the write lands
  const held = (name, writer) => ctx.leases?.check(key(name), writer ?? ctx.directorId ?? 'system');
  const named = (n) => { const name = validName(n); if (!name) throw err(400, `bad artifact name: ${JSON.stringify(n)}`); return name; };

  // write(name, bytes, writer, { base, reason, yieldTo }) - base = the version the writer edited (0 = new); 409 when
  // someone else got there first. yieldTo (the human's id): without a base, refuse to overwrite a doc they wrote last.
  function write(nameArg, data, writer, { base, open, reason, title, yieldTo } = {}) {
    const name = named(nameArg);
    return store.serial(key(name), async () => {
      held(name, writer); // one writer per file (v1.5): someone else's lease wins, for every save (app, action, restore, tabs)
      if (base !== undefined || yieldTo) await checkHeld(name); // refresh from disk first: the director may have just edited it
      const cur = known[name]?.version || 0;
      if (base !== undefined && Number(base) !== cur) throw Object.assign(err(409, `artifact ${name} is at version ${cur}, you edited version ${base}`), { body: { version: cur, artifact: view(name) } });
      if (base === undefined && yieldTo && VERSIONED(name) && known[name]?.writer === yieldTo)
        throw Object.assign(err(409, `${name} v${cur} was written by the human: read it (artifact.read), then write with base_version ${cur}`), { body: { version: cur, artifact: view(name) } });
      const bytes = typeof data === 'function' ? await data(await store.read(key(name))) : data;
      await store.write(key(name), bytes, { held: true });
      return checkHeld(name, writer, { open, reason, title, force: title !== undefined && title !== known[name]?.titleOverride });
    });
  }
  /** a page on its way (B99): it is on the list, marked as being written, before it has a file */
  function writing(nameArg, writer, on) {
    const name = named(nameArg); const k = known[name];
    if (on) { if (k) k.writing = true; else known[name] = { version: 0, hash: '', writer, at: iso(), writing: true }; } else if (!k?.writing) return;
    else if (k.version) delete k.writing;
    else { delete known[name]; ctx.saveState(); bus.push('artifact-removed', { id: name }); return; }
    ctx.saveState(); bus.push('artifact', { artifact: view(name) });
  }
  const existing = (n) => { const name = named(n); if (!known[name]) throw err(404, `no artifact ${name}`); return name; };
  async function history(n) {
    const name = existing(n); const k = known[name];
    const versions = KEPT(name) ? await index(name) : [{ v: k.version, by: k.writer, at: k.at }];
    // a board mid-burst: its current version is listed, not kept yet
    if (BOARD(name) && !versions.some((x) => x.v === k.version)) versions.push({ v: k.version, by: k.writer, at: k.at, live: true });
    return { name, version: k.version, versioned: KEPT(name), versions };
  }
  // readVersion(name, v?) -> { name, version, by, at, reason?, bytes } (the current version when v is absent). Under the
  // artifact's lock, after reconciling with the disk, so the bytes always belong to the version they are labelled
  // with; a versioned artifact is served from its immutable snapshot, never from the live file.
  function readVersion(n, v) {
    const name = existing(n);
    return store.serial(key(name), async () => {
      await checkHeld(name);
      const k = known[name]; if (!k) throw err(404, `no artifact ${name}`);
      const want = v ?? k.version;
      const meta = (KEPT(name) ? (await index(name)).find((x) => x.v === want) : null) || (want === k.version ? { v: k.version, by: k.writer, at: k.at } : null);
      // (the live file only for the current version of an unversioned artifact, or if keeping it failed; both under the lock)
      const bytes = !meta ? null : (KEPT(name) ? await store.read(`${vdir(name)}/v${want}`) : null) ?? (want === k.version ? await store.read(key(name)) : null);
      if (!bytes) throw err(404, `${name} has no kept version ${want} (versions: ${(await index(name)).map((x) => x.v).join(', ') || k.version})`);
      return { name, version: want, by: meta.by, at: meta.at, ...(meta.reason ? { reason: meta.reason } : {}), bytes };
    });
  }
  async function diff(n, from, to) {
    if (BOARD(existing(n))) throw err(415, 'boards have no text diff: read both versions (artifact.read) or compare them in the history drawer');
    const a = await readVersion(n, from); const b = await readVersion(n, to);
    return { name: a.name, from: a.version, to: b.version, ...diffText(a.bytes.toString('utf8'), b.bytes.toString('utf8')) };
  }
  async function restore(n, v, writer, opts = {}) {
    const old = await readVersion(n, v);
    const data = BOARD(old.name) ? (cur) => boardRestore(old.bytes, cur, now()) : old.bytes;
    return write(old.name, data, writer, { ...opts, reason: opts.reason || `restored v${old.version}` });
  }
  // update(name, fn(bytes|null, { version, kept }) -> bytes): read-modify-write in one transaction (choices picks).
  // opts.settle (S25 review P1, board.clear): a board's open burst is kept first, under the same lock, so the bytes fn
  // reads are the kept version it is told (an undo of exactly what it changes: no stroke lands between the snapshot, the
  // count and the write)
  function update(nameArg, fn, writer, opts = {}) {
    const name = named(nameArg);
    return store.serial(key(name), async () => {
      held(name, writer);
      if (BOARD(name)) await checkHeld(name); // refresh from disk first: the director may have just edited it
      if (opts.settle && BOARD(name)) await settle(name);
      const k = known[name];
      const data = await fn(await store.read(key(name)), { version: k?.version || 0, kept: !!k && k.kept === k.version });
      await store.write(key(name), data, { held: true });
      return checkHeld(name, writer, { reason: opts.reason, open: opts.open });
    });
  }
  // the same address, whatever the spelling: host case, a default port, a bare trailing slash (the hash is kept:
  // single-page apps route on it)
  const sameUrl = (u) => { try { const x = new URL(u); return `${x.protocol}//${x.host.toLowerCase()}${x.pathname.replace(/\/+$/, '') || '/'}${x.search}${x.hash}`; } catch { return null; } };
  function findUrl(url) {
    const want = sameUrl(url); if (!want) return null;
    const name = Object.keys(known).find((n) => /\.url$/i.test(n) && known[n].url && sameUrl(known[n].url) === want);
    return name ? view(name) : null;
  }
  // URL tabs: finding a tab by address, picking a free name and writing it are one step, one at a time across all tabs
  // (review v1.5, 6): two opens of the same title and different addresses make two tabs, two opens of one address under
  // different titles make one, and a tab being moved (set_url) never races an open
  const tabs = (fn) => store.serial('artifacts/.url-tabs', fn);
  /** Open a URL as a tab, or bring forward the tab that already shows it: { artifact, existing? } */
  const openUrl = (url, title, writer) => tabs(async () => {
    const had = findUrl(url);
    // another route of the same app (another board) is its own tab, by design (v1.5 review); it is named for that
    // route, not the host (9 Dec: "localhost-4805" beside "Alpha canvas")
    return had ? { artifact: had, existing: true } : { artifact: await writeUrlNow(url, title, writer) };
  });
  /** Point a tab at another address, or bring forward the tab that already shows it: { artifact, existing? }. B39 (10 Dec,
   *  round 4: a tab name from the previous room): no tab by that name opens one under it, { artifact, created: true },
   *  the same as `conn-live artifact <url> --open --name` (an address already open is brought forward instead) */
  const moveUrl = (name, url, title, writer) => tabs(async () => {
    const n = validName(name);
    const tab = n && !/\.[a-z0-9]+$/i.test(n) && !known[n] ? validName(`${n}.url`) : n; // a bare "alpha-walkthrough" names the tab alpha-walkthrough.url
    const other = findUrl(url);
    if (other && other.id !== tab) return { artifact: other, existing: true };
    if (tab && /\.url$/i.test(tab) && !known[tab]) return { artifact: await newUrlNow(tab, url, title, writer), created: true };
    return { artifact: await setUrlNow(tab, url, title, writer) };
  });
  const setUrl = (...a) => tabs(() => setUrlNow(...a));
  const writeUrl = (...a) => tabs(() => writeUrlNow(...a));
  async function setUrlNow(name, url, title, writer) {
    const n = validName(name); if (!n || !/\.url$/i.test(n) || !known[n]) throw err(404, `no URL tab named ${JSON.stringify(name)}`);
    let u; try { u = new URL(url); } catch { throw err(400, `not a URL: ${url}`); }
    if (!/^https?:$/.test(u.protocol)) throw err(400, 'only http and https URLs');
    const t = title ?? known[n].title;
    return write(n, `${u.href}\n${t ? `${String(t).replace(/\s+/g, ' ').trim()}\n` : ''}`, writer, { open: true });
  }
  async function newUrlNow(name, url, title, writer) {
    let u; try { u = new URL(url); } catch { throw err(400, `not a URL: ${url}`); }
    if (!/^https?:$/.test(u.protocol)) throw err(400, 'only http and https URLs');
    const t = title || name.replace(/\.url$/i, ''); // as `--name`: the name it was given is its title
    return write(name, `${u.href}\n${String(t).replace(/\s+/g, ' ').trim()}\n`, writer, { open: true });
  }
  async function writeUrlNow(url, title, writer) {
    let u; try { u = new URL(url); } catch { throw err(400, `not a URL: ${url}`); }
    if (!/^https?:$/.test(u.protocol)) throw err(400, 'only http and https URLs');
    title = title || urlLabel(u.href); // a readable tab name, never the bare host and port (9 Dec)
    const base = slugify(title);
    // a title already used by a tab showing another address gets its own tab (base-2, base-3...), never moves that one
    let name = `${base}.url`;
    for (let i = 2; known[name] && known[name].url && sameUrl(known[name].url) !== sameUrl(u.href); i++) name = `${base}-${i}.url`;
    return write(name, `${u.href}\n${title ? `${String(title).replace(/\s+/g, ' ').trim()}\n` : ''}`, writer, { open: true });
  }

  async function scan() {
    const files = (await store.list('artifacts')).filter((f) => validName(f));
    for (const f of [...files, ...Object.keys(known).filter((k) => !files.includes(k))]) {
      try { await check(f); } catch (e) { if (!refused.has(f)) { refused.add(f); bus.emit('system', 'ERROR', `artifact ${f} refused: ${e.message}`); } }
    }
  }
  const timers = new Map(); const refused = new Set(); let unwatch = null;
  function watch() {
    unwatch = store.watch('artifacts', (f) => {
      if (f === null) return void scan().catch(() => {});
      if (!validName(f)) return;
      clearTimeout(timers.get(f));
      // a file someone holds a lease on (v1.5) is theirs: the version is credited to the lease holder
      timers.set(f, setTimeout(() => { timers.delete(f); let h; try { h = ctx.leases?.holderOf(`artifacts/${f}`)?.holder; } catch { /* no lease */ } check(f, h || undefined).catch(() => scan().catch(() => {})); }, 150));
    });
  }
  const close = () => { unwatch?.(); for (const t of timers.values()) clearTimeout(t); };

  return { list, find, check, write, writing, update, writeUrl, findUrl, setUrl, openUrl, moveUrl, scan, watch, close, flush, view, history, readVersion, diff, restore };
}
