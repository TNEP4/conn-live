// One writer per file (contract v1.5). A lease says who may write a file, and until when. A named agent with a write
// grant gets one from the server before every write (its engine bridge asks; the server claims it for the agent);
// the director, a Claude Code session or anyone else claims one with lease.claim before it edits, and artifact.write
// refuses a file someone else holds. Leases live in memory: a restart frees them all (nobody is mid-write then).
// Every claim, release and expiry is a LEASE event, so every watcher sees who is writing what.
import fs from 'node:fs';
import path from 'node:path';
import { err } from './store.mjs';

export const LEASE_TTL_S = 600; // a claim lasts 10 minutes unless renewed (claiming again renews)
export const LEASE_MAX_S = 3600;

// the real path of a file that may not exist yet: its folder resolved, then its name (a symlink never hides a path)
export const realish = (p) => { try { return fs.realpathSync(p); } catch { const d = path.dirname(p); return d === p ? p : path.join(realish(d), path.basename(p)); } };
export const insideAny = (p, roots) => roots.some((r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep));

export function createLeases(ctx) {
  const leases = new Map(); // real path -> { path, holder, until, since, job? }
  const now = () => (ctx.now ? ctx.now() : Date.now());
  const norm = (p) => {
    if (typeof p !== 'string' || !p.trim()) throw err(400, 'path is required');
    return realish(path.resolve(ctx.dir, p.replace(/^~(?=$|\/)/, process.env.HOME || '~')));
  };
  // what people read: a path in the session folder is shown relative to it ("artifacts/deck.md")
  const shown = (k) => (insideAny(k, [realish(ctx.dir)]) ? path.relative(realish(ctx.dir), k) : k);
  const view = (l) => ({ path: shown(l.path), abs: l.path, holder: l.holder, until: new Date(l.until).toISOString(), since: new Date(l.since).toISOString(), ...(l.job ? { job: l.job } : {}) });
  const list = () => { sweep(); return [...leases.values()].map(view); };
  function emit(l, what) {
    ctx.bus.emit(l.holder, 'LEASE', `${shown(l.path)} ${what} (${ctx.nameOf(l.holder)})`, { data: { lease: view(l), event: what } });
    ctx.bus.push('leases', { leases: [...leases.values()].map(view) });
  }
  function sweep() { const t = now(); for (const [k, l] of [...leases]) if (l.until <= t) { leases.delete(k); emit(l, 'expired'); } }
  const left = (l) => { const s = Math.max(1, Math.round((l.until - now()) / 1000)); return s >= 90 ? `${Math.round(s / 60)} min` : `${s} s`; };

  // a file on the stage (artifacts/<name>) is claimed under that artifact's lock (store.serial), the same lock every
  // artifact write checks leases under: a claim never lands between a write's lease check and its bytes (review v1.5, 3)
  const artKey = (k) => (path.dirname(k) === realish(path.join(ctx.dir, 'artifacts')) ? `artifacts/${path.basename(k)}` : null);
  /** Claim (or renew) the lease on a file for `holder`. 423 when someone else holds it. */
  async function claim(p, holder, opts = {}) {
    const k = norm(p); const key = artKey(k);
    return key && ctx.store ? ctx.store.serial(key, async () => claimNow(k, holder, opts)) : claimNow(k, holder, opts);
  }
  function claimNow(k, holder, { ttl_s, job, valid } = {}) {
    sweep();
    // checked under the lock, after any wait: a job that ended, or a grant taken back while the claim queued, gets no lease
    const stale = valid?.(); if (stale) throw err(403, stale);
    const l = leases.get(k);
    if (l && l.holder !== holder) throw err(423, `${shown(k)} is being written by ${ctx.nameOf(l.holder)} (lease for another ${left(l)}): wait for it, or ask ${ctx.nameOf(l.holder)} to release it`);
    const ttl = Math.min(LEASE_MAX_S, Math.max(10, Number(ttl_s) || LEASE_TTL_S)) * 1000;
    const n = { path: k, holder, until: now() + ttl, since: l?.since || now(), ...((job || l?.job) ? { job: job || l.job } : {}) };
    leases.set(k, n);
    if (!l) emit(n, 'claimed');
    return { lease: view(n), renewed: !!l };
  }
  /** Give a lease back. Only its holder (or `force`, the human) may. */
  function release(p, holder, { force = false } = {}) {
    sweep();
    const k = norm(p); const l = leases.get(k);
    if (!l) return { released: false };
    if (l.holder !== holder && !force) throw err(409, `${shown(k)} is held by ${ctx.nameOf(l.holder)}, not you`);
    leases.delete(k); emit(l, force && l.holder !== holder ? `released by ${ctx.nameOf(holder)}` : 'released');
    return { released: true };
  }
  /** A job ended: whatever it held is free again. */
  function releaseJob(jobId) {
    for (const [k, l] of [...leases]) if (l.job === jobId) { leases.delete(k); emit(l, 'released'); }
  }
  /** Throws 423 when someone other than `writer` holds the file (artifact writes call it under the artifact's lock). */
  function check(p, writer) {
    sweep();
    const l = leases.get(norm(p));
    if (!l || l.holder === writer) return;
    const human = !!ctx.humanId && writer === ctx.humanId;
    throw Object.assign(err(423, `${shown(l.path)} is being written by ${ctx.nameOf(l.holder)} (lease for another ${left(l)}); wait for it to land, then edit on top${human ? `. To save over it now, take the lease back first (lease.release with force: ${ctx.nameOf(l.holder)}'s next write is refused)` : ''}`),
      { body: { lease: view(l) } });
  }
  const holderOf = (p) => { sweep(); const l = leases.get(norm(p)); return l ? view(l) : null; };
  return { claim, release, releaseJob, check, holderOf, list, norm, shown };
}
