// search_files / read_file: ripgrep over search_roots + memory_roots (read-only), and bounded reads from those
// roots or the session folder. Paths are canonical (realpath) and must stay inside a root.
import './legacy-env.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { err } from './store.mjs';

export const READ_MAX = 64 * 1024;
const within = (base, p) => { const r = path.relative(base, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const realRoots = (ctx) => [...ctx.config.search_roots, ...ctx.config.memory_roots].flatMap((r) => { try { return [fs.realpathSync(r)]; } catch { return []; } });

// ripgrep from PATH (or CONN_LIVE_RG); never a private copy, never a blocking fallback
export function rgBin() {
  if (process.env.CONN_LIVE_RG) return process.env.CONN_LIVE_RG;
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    for (const n of process.platform === 'win32' ? ['rg.exe'] : ['rg']) {
      const p = path.join(d, n);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
    }
  }
  return null;
}

function run(bin, args, { cwd, timeout = 8000, maxBytes = 8e6 } = {}) {
  return new Promise((resolve) => {
    let out = ''; let done = false;
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    const finish = () => { if (!done) { done = true; clearTimeout(t); resolve(out); } };
    const t = setTimeout(() => { child.kill('SIGKILL'); finish(); }, timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; if (out.length > maxBytes) { child.kill('SIGKILL'); finish(); } });
    child.on('close', finish); child.on('error', finish);
  });
}

export async function searchFiles(ctx, query) {
  const roots = realRoots(ctx);
  if (!roots.length) return { error: 'No search folders are configured for this session (config.search_roots). Ask the director instead.' };
  const terms = [...new Set(String(query || '').toLowerCase().split(/[^\p{L}\p{N}_.-]+/u).filter((w) => w.length > 2))].slice(0, 6);
  if (!terms.length) return { error: 'Give a few distinctive keywords (3+ letters each).' };
  const rg = rgBin();
  if (!rg) return { error: 'ripgrep (rg) is not installed on this machine, so search_files is unavailable. Use ask_director for lookups; run `conn-live doctor`.' };
  const files = new Map(); // absolute path -> { terms, hits }
  for (const root of roots) {
    const out = await run(rg, ['-i', '-n', '--no-heading', '--with-filename', '-F', '-m', '20', '--max-columns', '400', '--max-filesize', '2M',
      '-g', '!.git', '-g', '!node_modules', ...terms.flatMap((t) => ['-e', t]), '.'], { cwd: root });
    for (const raw of out.split('\n')) {
      const m = raw.match(/^(.+?):(\d+):(.*)$/);
      if (!m) continue;
      const p = path.join(root, m[1]);
      const text = m[3].trim(); const lt = text.toLowerCase();
      const found = terms.filter((t) => lt.includes(t));
      const f = files.get(p) || { terms: new Set(), hits: [] };
      for (const t of found) f.terms.add(t);
      f.hits.push({ line: Number(m[2]), text, n: found.length });
      files.set(p, f);
    }
  }
  const ranked = [...files.entries()].map(([p, f]) => ({ p, f, score: f.terms.size * 100 + Math.min(f.hits.length, 20) + terms.filter((t) => path.basename(p).toLowerCase().includes(t)).length * 30 }))
    .sort((a, b) => b.score - a.score);
  const results = [];
  for (const { p, f } of ranked) {
    for (const h of f.hits.sort((a, b) => b.n - a.n).slice(0, 3)) { if (results.length < 12) results.push(`${p}:${h.line}: ${h.text.slice(0, 220)}`); }
    if (results.length >= 12) break;
  }
  return { query, results: results.length ? results : ['(no matches)'] };
}

// read_file: an absolute path inside a root, or a session-relative path ("brief.md", "attachments/x.md")
export async function readFile(ctx, p) {
  const raw = String(p || '').trim();
  if (!raw) throw err(400, 'give a path');
  let buf; let size;
  if (path.isAbsolute(raw)) {
    let real; try { real = await fsp.realpath(raw); } catch { throw err(404, `not found: ${raw}`); }
    if (within(ctx.dir, real)) return readFile(ctx, path.relative(ctx.dir, real));
    if (!realRoots(ctx).some((r) => within(r, real))) throw err(403, `outside the readable folders: ${raw}`);
    const st = await fsp.stat(real); if (!st.isFile()) throw err(400, `not a file: ${raw}`);
    size = st.size;
    const fh = await fsp.open(real, 'r');
    try { const b = Buffer.alloc(Math.min(READ_MAX, size)); const { bytesRead } = await fh.read(b, 0, b.length, 0); buf = b.subarray(0, bytesRead); } finally { await fh.close(); }
  } else {
    const st = await ctx.store.stat(raw);
    if (!st) throw err(404, `not found in the session folder: ${raw}`);
    size = st.size; buf = await ctx.store.read(raw, { max: READ_MAX });
  }
  if (buf.subarray(0, 8000).includes(0)) return { path: raw, error: `binary file (${size} bytes); ask the director to read it` };
  let content = buf.toString('utf8');
  if (size > buf.length) content = content.replace(/�$/, ''); // a multibyte character cut at the boundary
  return { path: raw, bytes: size, truncated: size > buf.length, content };
}
