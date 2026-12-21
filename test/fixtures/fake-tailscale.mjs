#!/usr/bin/env node
// A fake `tailscale` CLI for the tailnet tests (CONN_LIVE_TAILSCALE points here). State lives in the JSON file named by
// FAKE_TAILSCALE_STATE: { bg: <a background serve config>, fg: { <pid>: <config> }, calls: [argv...], down?, notEnabled? }.
// Like tailscaled, a foreground `serve` mapping exists only while its CLI process is alive.
import fs from 'node:fs';

const FILE = process.env.FAKE_TAILSCALE_STATE;
const DNS = 'test-mac.tail0000.ts.net';
const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } };
const write = (s) => { const tmp = `${FILE}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(s, null, 2)); fs.renameSync(tmp, FILE); };
const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
const argv = process.argv.slice(2);
{ const s = read(); (s.calls ||= []).push(argv); write(s); }

if (argv[0] === 'status' && argv.includes('--json')) {
  const s = read();
  console.log(JSON.stringify({ BackendState: s.down ? 'Stopped' : 'Running', Self: { DNSName: `${DNS}.` }, CertDomains: s.notEnabled ? null : [DNS] }));
  process.exit(0);
}
if (argv[0] === 'funnel') { console.error('funnel is never allowed in tests'); process.exit(3); }
if (argv[0] === 'serve' && argv[1] === 'status') {
  const s = read();
  const out = { ...(s.bg || {}) };
  const fg = Object.fromEntries(Object.entries(s.fg || {}).filter(([pid]) => alive(pid)));
  if (Object.keys(fg).length) out.Foreground = Object.fromEntries(Object.entries(fg).map(([pid, c]) => [`session-${pid}`, c]));
  console.log(JSON.stringify(out));
  process.exit(0);
}
if (argv[0] === 'serve') {
  if (argv.includes('--bg')) { console.error('tests never expect --bg'); process.exit(4); }
  const https = Number((argv.find((a) => a.startsWith('--https=')) || '').slice(8));
  const target = argv[argv.length - 1];
  const s = read();
  if (s.notEnabled) {
    console.log('Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=FAKE\n');
    setInterval(() => {}, 1000);
  } else {
    (s.fg ||= {})[process.pid] = { TCP: { [https]: { HTTPS: true } }, Web: { [`${DNS}:${https}`]: { Handlers: { '/': { Proxy: target } } } } };
    write(s);
    console.log(`Available within your tailnet:\n\nhttps://${DNS}${https === 443 ? '' : `:${https}`}/\n|-- proxy ${target}\n\nPress Ctrl+C to exit.`);
    const bye = () => { const t = read(); if (t.fg) delete t.fg[process.pid]; write(t); process.exit(0); };
    process.on('SIGTERM', bye); process.on('SIGINT', bye);
    setInterval(() => {}, 1000);
  }
} else {
  console.error(`fake tailscale: unsupported ${argv.join(' ')}`);
  process.exit(2);
}
