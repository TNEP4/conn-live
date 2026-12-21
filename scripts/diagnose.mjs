#!/usr/bin/env node
// B181: the room's known failure shapes, found by code (server/diagnose.mjs holds the detectors; the server runs the
// same ones live and logs each hit as a FLAG line, which `conn-live watch --quiet` shows the director).
//
//   node scripts/diagnose.mjs <session-dir> [--json] [--code <code>[,<code>]]
//   conn-live diagnose [dir] [--json] [--code ...]
//
// Prints one line per hit: the local time, the code, what happened. Codes: false-barge, dropped-ask, chime-barge,
// floor-held, agenda-early, repeat-ask (server/diagnose.mjs says what each means and the heuristics' limits).
// Read-only. Session folders hold client material: the lines quote the human's words, so never commit the output.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { main } from '../server/diagnose.mjs';

export * from '../server/diagnose.mjs';

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1] || '')).href) process.exitCode = main();
