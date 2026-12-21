#!/usr/bin/env node
// One-command setup for a clone of this repository: `npm run setup`.
//
//   1. the server's dependencies (npm ci)          2. the app's dependencies (npm --prefix app ci)
//   3. the UI build, into app/dist                 4. conn-live install: links the CLI and the director skill
//   5. conn-live doctor: what is ready, and what is still missing (usually the keys: `conn-live keys`)
//
// --skip-deps reuses the installed node_modules (steps 1 and 2); --skip-link leaves your home folder alone (step 4).
// Keys are never asked for here: `conn-live keys` opens a one-time form in your browser (docs/keys.md).
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = new Set(process.argv.slice(2));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const BIN = path.join(REPO, 'bin', 'conn-live.mjs');

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`setup: Node.js 22.18 or later is needed (this is ${process.versions.node}).`);
  process.exit(1);
}
if (process.platform !== 'darwin') console.log('note: Conn Live is tested on macOS only; keys live in the macOS keychain.');

function step(title, cmd, cmdArgs, { mayFail = false } = {}) {
  console.log(`\n== ${title}`);
  const r = spawnSync(cmd, cmdArgs, { cwd: REPO, stdio: 'inherit' });
  if (r.status !== 0 && !mayFail) {
    console.error(`\nsetup: "${title}" failed (exit ${r.status ?? r.signal}). Fix it and run npm run setup again.`);
    process.exit(r.status || 1);
  }
  return r.status;
}

if (!args.has('--skip-deps')) {
  step('Server dependencies', npm, ['ci', '--no-audit', '--no-fund']);
  step('App dependencies', npm, ['--prefix', 'app', 'ci', '--no-audit', '--no-fund']);
}
step('Build the UI', npm, ['run', 'build']);
if (!args.has('--skip-link')) step('Link the CLI and the skill', process.execPath, [BIN, 'install']);
const doctor = step('Doctor', process.execPath, [BIN, 'doctor'], { mayFail: true });

console.log(doctor === 0
  ? '\nsetup: done. Create a room: conn-live new ~/rooms/first --purpose "..." (docs/getting-started.md).'
  : '\nsetup: installed. Doctor lists what is still missing above; for keys, run `conn-live keys` in your own terminal.');
