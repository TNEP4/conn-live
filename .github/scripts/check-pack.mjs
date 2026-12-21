#!/usr/bin/env node
// Checks what `npm pack` would publish: every file comes from package.json "files" (or is one npm always adds), the
// required files are there, and nothing private, local or test-only slipped in. Exit 1 on any problem.
// Run after `npm run build` (app/dist must exist): node .github/scripts/check-pack.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8', maxBuffer: 64 << 20 });
const [info] = JSON.parse(out);
const files = info.files.map((f) => f.path).sort();

const ALWAYS = ['package.json', 'README.md', 'LICENSE', 'NOTICE'];
const allowed = (p) => ALWAYS.includes(p) || pkg.files.some((e) => (e.endsWith('/') ? p.startsWith(e) : p === e));

const REQUIRED = ['package.json', 'README.md', 'LICENSE', 'NOTICE', 'SECURITY.md', 'app/dist/index.html', 'skill/SKILL.md',
  ...Object.values(pkg.bin || {}).map((b) => b.replace(/^\.\//, ''))];

const DENIED = [
  [/(^|\/)test\//, 'a test file'],
  [/(^|\/)\.env(\.|$)/, 'an env file'],
  [/(^|\/)\.DS_Store$/, 'a Finder file'],
  [/\.log$|(^|\/)events\.jsonl$|(^|\/)usage\.jsonl$|(^|\/)feed\.log$/, 'session data or a log'],
  [/(^|\/)\.(claude|codex|cursor|local|engines)\//, 'machine-local settings or state'],
  [/^docs\/(backlog|iterations|usage-audit|open-source-readiness|north-star|roadmap|scorecard-baseline)\.md$/, 'a private working doc'],
  [/^docs\/(reviews|dogfood|specs|naming)\//, 'a private working doc'],
  [/^app\/(src|design)\//, 'app source (only app/dist ships)'],
  [/\.tgz$/, 'a packed tarball'],
];

const problems = [];
for (const r of REQUIRED) if (!files.includes(r)) problems.push(`missing: ${r}`);
for (const f of files) {
  if (!allowed(f)) problems.push(`not in package.json "files": ${f}`);
  for (const [re, why] of DENIED) if (re.test(f)) problems.push(`${why}: ${f}`);
}

const mb = (n) => (n / 1048576).toFixed(1);
console.log(`${info.name}@${info.version}: ${files.length} files, ${mb(info.size)} MB packed, ${mb(info.unpackedSize)} MB unpacked`);
if (info.unpackedSize > 60 * 1048576) problems.push(`unpacked size ${mb(info.unpackedSize)} MB is over 60 MB`);
if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log('package contents ok');
