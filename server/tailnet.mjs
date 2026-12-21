// Serving the room to the tailnet (contract v1.3) with `tailscale serve`, never `funnel`.
// The mapping is a foreground `tailscale serve` child: tailscaled drops a foreground mapping as soon as that CLI
// exits, however it exits. The child runs under a small shell watchdog that stops it when the server's end of its
// stdin pipe closes, so a stop, a crash or a SIGKILL of the room all take the mapping down with it.
import './legacy-env.mjs';
import { spawn, execFile } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';

export const tsBin = () => process.env.CONN_LIVE_TAILSCALE || 'tailscale';
const READY_MS = Number(process.env.CONN_LIVE_TAILNET_READY_MS) || 15000;

function run(args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(tsBin(), args, { timeout, maxBuffer: 8 << 20 }, (e, stdout, stderr) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || e?.message || '') }));
  });
}
const fail = (msg) => Object.assign(new Error(msg), { code: 'TAILNET' });

/** This machine on the tailnet: its MagicDNS name (no trailing dot). */
export async function tailnetSelf() {
  const r = await run(['status', '--json']);
  if (r.code !== 0) throw fail(`Tailscale is not available (${tsBin()} status failed: ${(r.stderr || r.stdout).trim().split('\n')[0] || `exit ${r.code}`}). Install Tailscale and sign in, or set CONN_LIVE_TAILSCALE.`);
  let s;
  try { s = JSON.parse(r.stdout); } catch { throw fail('tailscale status --json did not return JSON'); }
  if (s.BackendState !== 'Running') throw fail(`Tailscale is ${s.BackendState || 'not running'} on this machine. Connect it first (tailscale up).`);
  const dns = String(s.Self?.DNSName || '').replace(/\.$/, '').toLowerCase();
  if (!dns || !/\.ts\.net$/.test(dns)) throw fail('This machine has no MagicDNS name on the tailnet (turn on MagicDNS in the Tailscale admin console).');
  return { dns, certDomains: s.CertDomains || [] };
}

/** `tailscale serve status --json`: the whole serve config ({} when there is none). */
export async function serveStatus() {
  const r = await run(['serve', 'status', '--json']);
  if (r.code !== 0) throw fail(`tailscale serve status failed: ${(r.stderr || r.stdout).trim().split('\n')[0]}`);
  const t = r.stdout.trim();
  if (!t) return {};
  try { return JSON.parse(t); } catch { throw fail('tailscale serve status --json did not return JSON'); }
}

/** Every mapping on an HTTPS/TCP port: in the background config and in each foreground session. */
export function mappingsOn(status, port) {
  const out = [];
  const scan = (cfg, where) => {
    if (!cfg || typeof cfg !== 'object') return;
    if (cfg.TCP?.[port] || cfg.TCP?.[String(port)]) out.push({ where, port, tcp: cfg.TCP[port] || cfg.TCP[String(port)] });
    for (const [hp, web] of Object.entries(cfg.Web || {})) {
      if (!hp.endsWith(`:${port}`)) continue;
      for (const [p, h] of Object.entries(web?.Handlers || {})) out.push({ where, port, host: hp, path: p, proxy: h?.Proxy || null, other: h?.Proxy ? null : Object.keys(h || {}).join(',') });
    }
  };
  scan(status, 'background');
  for (const [id, fg] of Object.entries(status?.Foreground || {})) scan(fg, `foreground session ${id}`);
  return out;
}
const describe = (m) => (m.host ? `${m.host}${m.path} -> ${m.proxy || m.other || 'something'} (${m.where})` : `port ${m.port} (${m.where})`);
const ours = (status, port, target) => mappingsOn(status, port).some((m) => m.proxy && m.proxy.replace(/\/$/, '') === target);

// $0 = a label; "$@" = tailscale serve ... . Prints the child's pid, then waits for stdin to close.
const WATCHDOG = '"$@" </dev/null & c=$!\necho "conn-live-tailnet pid $c"\nread -r _\nkill -TERM "$c" 2>/dev/null\nwait "$c"\n';

/**
 * Map https://<this machine>.<tailnet>.ts.net[:httpsPort]/ to http://127.0.0.1:<targetPort> for as long as the room runs.
 * Refuses when anything already uses that HTTPS port. Resolves once `tailscale serve status` shows the mapping.
 */
export async function startTailnet({ httpsPort = 443, targetPort, onLost } = {}) {
  if (!Number.isInteger(httpsPort) || httpsPort < 1 || httpsPort > 65535) throw fail(`tailnet HTTPS port must be 1-65535, not ${httpsPort}`);
  const self = await tailnetSelf();
  const host = httpsPort === 443 ? self.dns : `${self.dns}:${httpsPort}`;
  const before = await serveStatus();
  const taken = mappingsOn(before, httpsPort);
  if (taken.length) throw fail(`tailscale serve already maps HTTPS port ${httpsPort}: ${taken.map(describe).join('; ')}. conn-live does not overwrite a mapping it did not make: stop that one, or pass --tailnet-port <another port>.`);
  const target = `http://127.0.0.1:${targetPort}`;
  const args = ['serve', `--https=${httpsPort}`, '--yes', target]; // foreground: never --bg, never funnel
  const child = spawn('/bin/sh', ['-c', WATCHDOG, 'conn-live-tailnet', tsBin(), ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = ''; let pid = null; let exited = null;
  const onData = (d) => {
    out = (out + d.toString()).slice(-8000);
    const m = out.match(/conn-live-tailnet pid (\d+)/);
    if (m) pid = Number(m[1]);
  };
  child.stdout.on('data', onData); child.stderr.on('data', onData);
  child.on('exit', (code) => { exited = code ?? 0; });
  child.stdin.on('error', () => {}); // the watchdog is gone already

  let stopping = null; let watch = null;
  async function stop() {
    return (stopping ||= (async () => {
      clearInterval(watch);
      try { child.stdin.end(); } catch { /* closed */ }
      for (let i = 0; i < 40 && exited === null; i++) await new Promise((r) => setTimeout(r, 50));
      if (exited === null) { if (pid) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } } child.kill('SIGKILL'); }
      let after = null; let left = [];
      for (let i = 0; i < 30; i++) {
        try { after = await serveStatus(); } catch { after = null; break; }
        left = mappingsOn(after, httpsPort).filter((m) => m.proxy && m.proxy.replace(/\/$/, '') === target);
        if (!left.length) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const clean = after !== null && !left.length && isDeepStrictEqual(after, before);
      return { before, after, clean, off: `${tsBin()} serve --https=${httpsPort} off` };
    })());
  }

  const t0 = Date.now();
  try {
    for (;;) {
      if (/not enabled on your tailnet|To enable, visit/i.test(out)) {
        const url = out.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0];
        throw fail(`Tailscale Serve (HTTPS certificates) is not turned on for your tailnet. Turn it on once${url ? ` at ${url}` : ' in the Tailscale admin console (DNS: Enable HTTPS)'}, then start the room again.`);
      }
      if (exited !== null || (pid && !alive(pid) && Date.now() - t0 > 500)) throw fail(`tailscale serve stopped: ${out.replace(/conn-live-tailnet pid \d+\n?/, '').trim().split('\n').slice(-3).join(' ') || 'no output'}`);
      let st = null;
      try { st = await serveStatus(); } catch { /* retry */ }
      if (st && ours(st, httpsPort, target)) break;
      if (Date.now() - t0 > READY_MS) throw fail(`tailscale serve did not come up within ${Math.round(READY_MS / 1000)} s: ${out.replace(/conn-live-tailnet pid \d+\n?/, '').trim().split('\n').slice(-3).join(' ') || 'no output'}`);
      await new Promise((r) => setTimeout(r, 250));
    }
  } catch (e) {
    await stop();
    throw e;
  }
  // the CLI child dying on its own (tailscaled restarted, someone ran serve reset) drops the mapping: say so once
  let lost = false;
  watch = setInterval(() => {
    if (lost || stopping) return;
    if (exited !== null || (pid && !alive(pid))) { lost = true; onLost?.(out.trim().split('\n').slice(-2).join(' ')); }
  }, 5000);
  watch.unref?.();
  return { url: `https://${host}/`, host, origin: `https://${host}`, httpsPort, target, pid, stop };
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
