// B107: the room lets its own page drive local Marver canvases, hands included (12 Dec test: agents may "fully drive
// things"). A canvas answers an embedding page only once its exact origin is on this Mac's allow list
// (~/.marver/drive.json), written by `marver drive allow <origin> --hands` (without --hands, click and type answer
// no-hands). The room runs it for its own origins when it starts, and again when a canvas refuses it (a canvas started
// after the room brought the first CLI that has drive).
//
// Which `marver`: a running canvas's own (~/.marver/running/*.json names each one's repo), then this repo's app. It has
// drive when it is 0.47 or later, or when its `drive --help` says so (a release candidate still calls itself 0.46.1).
// From 0.47.1, `--for 12h` makes an allow lapse on its own: passed only when the CLI has it. Exit 1 means the human
// disallowed that origin before (a "no" Marver remembers): final, never worked around.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parts = (v) => String(v || '').split(/[.-]/).map((x) => Number(x) || 0);
/** a >= b, versions as "0.47.0" */
export const atLeast = (a, b) => { const x = parts(a); const y = parts(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return true; };
export const ALLOW_FOR = '12h';

/** This repo's own Marver (the design board's devDependency): looked in last, after the running canvases */
export const APP_ROOTS = [path.join(REPO, 'app'), path.join(REPO, 'app', 'design')];
/** A Marver CLI that has `drive`: { cli, version, root, forFlag } or null. home: ~/.marver's parent; roots: more repos
 *  to look in; appRoots: this repo's own (review: tests pass [] so the app's installed Marver never answers for them);
 *  run: the process runner (tests inject one). */
export async function findMarver({ home = os.homedir(), roots = [], appRoots = APP_ROOTS, run = runCli } = {}) {
  const dirs = [];
  try {
    const dir = path.join(home, '.marver', 'running');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      try { const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (r?.root) dirs.push(r.root, path.join(r.root, 'design')); } catch { /* a torn file */ }
    }
  } catch { /* none running */ }
  dirs.push(...roots, ...appRoots);
  const found = []; const seen = new Set();
  for (const d of dirs) {
    const pkg = path.join(d, 'node_modules', '@marver-design', 'marver');
    try {
      const j = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
      const bin = typeof j.bin === 'string' ? j.bin : j.bin?.marver;
      const cli = bin && path.join(pkg, bin);
      if (!cli || seen.has(cli) || !fs.existsSync(cli)) continue;
      seen.add(cli); found.push({ cli, version: j.version, root: d });
    } catch { /* not there */ }
  }
  found.sort((a, b) => (atLeast(a.version, b.version) ? -1 : 1));
  for (const m of found) {
    // a release that has drive says so in its version; anything else is asked (its help lists the drive command)
    const help = await run(process.execPath, [m.cli, 'drive', '--help'], { cwd: m.root, timeout: 10_000 }).catch(() => ({ code: 2, out: '' }));
    const out = String(help.out || '');
    if (!atLeast(m.version, '0.47.0') && !(help.code === 0 && /marver drive\b/.test(out))) continue;
    return { ...m, forFlag: /--for\b/.test(out) || atLeast(m.version, '0.47.1') };
  }
  return null;
}

/** Run `marver drive allow <origin> --hands [--for 12h]`. -> { ok, final?, why? }. run(cmd, args, opts) -> { code, out }. */
export async function allowOrigin(origin, { marver, run = runCli } = {}) {
  if (marver === undefined) marver = await findMarver({ run });
  if (!marver) return { ok: false, why: 'no Marver with drive (0.47 or later) in a running canvas or in this repo' };
  const args = [marver.cli, 'drive', 'allow', origin, '--hands', ...(marver.forFlag ? ['--for', ALLOW_FOR] : [])];
  const r = await run(process.execPath, args, { cwd: marver.root, timeout: 20_000 });
  if (r.code === 0) return { ok: true, version: marver.version };
  const said = String(r.out || '').trim().split('\n').slice(-2).join(' ').slice(0, 200);
  if (r.code === 1) return { ok: false, final: true, why: said || 'refused' };
  return { ok: false, why: `exit ${r.code}${said ? `: ${said}` : ''}` };
}

export function runCli(cmd, args, { cwd, timeout }) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, env: { ...process.env, NO_COLOR: '1' } }, (e, stdout, stderr) => {
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 2) : 0, out: `${stdout || ''}${stderr || ''}` });
    });
  });
}

/** The room's own origins: the page the human opens (both loopback names) */
export const roomOrigins = (port) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`];

/** B107, at `conn-live start`: the room's own origins may drive local canvases, hands included. In the background (the
 *  room is already up); every outcome is one CANVAS line. A canvas that refuses later asks again (server/canvas.mjs). */
export async function allowCanvases(ctx, { find = findMarver, run = runCli } = {}) {
  ctx.canvasAllow = (origin) => allowOrigin(origin, { run });
  for (const origin of roomOrigins(ctx.port)) ctx.canvas.noteAllowed(origin, 'trying');
  const marver = await find({ run }).catch(() => null);
  if (!marver) {
    for (const origin of roomOrigins(ctx.port)) ctx.canvas.noteAllowed(origin, 'error');
    ctx.bus.emit('system', 'CANVAS', 'no Marver with drive found: canvases are shown by address until one runs (it then allows this room)', { data: { allowed: false } });
    return [];
  }
  return Promise.all(roomOrigins(ctx.port).map((origin) => allowOrigin(origin, { marver, run }).then((r) => {
    ctx.canvas.noteAllowed(origin, r.ok ? 'allowed' : r.final ? 'refused' : 'error');
    ctx.bus.emit('system', 'CANVAS', r.ok ? `${origin} may drive local canvases (Marver ${marver.version}, hands${marver.forFlag ? `, for ${ALLOW_FOR}` : ''})` : `${origin} may not drive canvases: ${r.why}${r.final ? ' (the human said no in Marver before: shown by address)' : ''}`, { data: { origin, allowed: !!r.ok, final: !!r.final } });
    return r;
  }).catch((e) => { ctx.canvas.noteAllowed(origin, 'error'); ctx.bus.emit('system', 'CANVAS', `allowing ${origin}: ${e.message}`, { data: { origin } }); return { ok: false, why: e.message }; })));
}
