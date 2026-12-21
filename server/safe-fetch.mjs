// One way out to the internet for anything a room fetches on someone's say-so (link framing probes, avatar
// images, Brandfetch). A URL comes from a chat message or a setup field, so it can point anywhere: this fetch
// resolves the name itself, refuses every private, loopback, link-local, CGNAT (100.64/10, the tailnet),
// unique-local, multicast, reserved or unspecified address (IPv4-mapped, -compatible, NAT64, 6to4 and Teredo
// forms included), connects to the address it vetted (no second lookup to rebind), and follows at most 3
// redirects by hand, vetting each hop again. http(s) only, one deadline for the whole chain. (Codex v1.5 #1)
import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

export class BlockedError extends Error {
  constructor(message) { super(message); this.name = 'BlockedError'; this.blocked = true; }
}

function v4Blocked([a, b, c]) {
  return a === 0 || a === 10 || a === 127 || a >= 224 // this network, private, loopback, multicast + reserved + broadcast
    || (a === 100 && b >= 64 && b <= 127) // CGNAT, Tailscale
    || (a === 169 && b === 254) // link-local, cloud metadata
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && (c === 0 || c === 2)) // IETF protocol assignments, TEST-NET-1
    || (a === 198 && (b === 18 || b === 19)) // benchmarking
    || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113); // TEST-NET-2, -3
}

const v4parts = (s) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.every((x) => x <= 255) ? p : null;
};

/** an IPv6 literal as eight 16-bit groups (a trailing dotted quad folded in), or null */
function v6groups(s) {
  let str = s.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const tail = /:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(str);
  if (tail) {
    const p = v4parts(tail[1]); if (!p) return null;
    str = `${str.slice(0, tail.index)}:${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = str.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array(fill).fill('0'), ...rest];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

const embedded = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255];

/** true when an IP address (v4 or v6, any notation Node accepts) must never be fetched from a room */
export function blockedAddress(ip) {
  const s = String(ip || '').trim();
  const v4 = v4parts(s);
  if (v4) return v4Blocked(v4);
  const g = v6groups(s);
  if (!g) return true; // not an address we understand: refuse
  const zero = (from, to) => g.slice(from, to).every((x) => x === 0);
  if (zero(0, 8)) return true; // ::
  if (zero(0, 7) && g[7] === 1) return true; // ::1
  if (zero(0, 5) && g[5] === 0xffff) return v4Blocked(embedded(g[6], g[7])); // ::ffff:a.b.c.d, IPv4-mapped
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return v4Blocked(embedded(g[6], g[7])); // ::ffff:0:a.b.c.d (SIIT)
  if (zero(0, 6)) return true; // ::a.b.c.d, IPv4-compatible (deprecated): never public
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return v4Blocked(embedded(g[6], g[7])); // NAT64 well-known
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // NAT64 local-use 64:ff9b:1::/48
  if (g[0] === 0x2002) return v4Blocked(embedded(g[1], g[2])); // 6to4 carries an IPv4 address
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo: an obfuscated IPv4 address inside
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x0100 && zero(1, 4)) return true; // discard-only 100::/64
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique-local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true; // link-local, old site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

/** the host of a URL without IPv6 brackets */
export const hostOf = (u) => u.hostname.replace(/^\[|\]$/g, '');

/** an IP literal host that is private or local (no lookup); false for names */
export const blockedLiteral = (u) => { const h = hostOf(u); return net.isIP(h) ? blockedAddress(h) : false; };

/** May a browser in this room be sent to this host? 'public'; 'blocked': it is, or any of its answers is, a private or
 *  local address; 'unknown': the name does not resolve now. Nothing is fetched. */
export async function hostReach(u, { lookup = dns.lookup, blocked = blockedAddress, ms = 2000 } = {}) {
  const host = hostOf(u).toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || /\.(localhost|local|internal|home\.arpa)$/.test(host)) return 'blocked';
  try { await withDeadline(vet(host, lookup, blocked), AbortSignal.timeout(ms), ms); return 'public'; } catch (e) { return e.blocked ? 'blocked' : 'unknown'; }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NULL_BODY = new Set([101, 204, 205, 304]);

async function vet(host, lookup, blocked) {
  if (net.isIP(host)) {
    if (blocked(host, host)) throw new BlockedError(`refused: ${host} is a private or local address`);
    return [{ address: host, family: net.isIP(host) }];
  }
  let addrs;
  try { addrs = await lookup(host, { all: true, verbatim: true }); } catch (e) { throw new Error(`could not resolve ${host}: ${e.code || e.message}`); }
  addrs = Array.isArray(addrs) ? addrs : [addrs];
  if (!addrs.length) throw new Error(`could not resolve ${host}`);
  // every answer must be public: a name with one private answer is how a rebinding attack starts
  for (const a of addrs) if (blocked(a.address, host)) throw new BlockedError(`refused: ${host} resolves to a private or local address`);
  // every vetted answer is kept: an unreachable first address (often IPv6) falls back to the next (re-review v1.5)
  return addrs.map((x) => ({ address: x.address, family: x.family || net.isIP(x.address) }));
}

// DNS has no signal of its own: race it against the chain's deadline, so a silent resolver cannot outlast the timeout
// (a timer of its own as well: AbortSignal.timeout does not hold the process open while it waits)
function withDeadline(p, signal, ms) {
  if (signal.aborted) return Promise.reject(new Error('timed out'));
  return new Promise((resolve, reject) => {
    const stop = () => { done(); reject(new Error('timed out')); };
    const t = setTimeout(stop, ms);
    const done = () => { clearTimeout(t); signal.removeEventListener('abort', stop); };
    signal.addEventListener('abort', stop, { once: true });
    p.then((v) => { done(); resolve(v); }, (e) => { done(); reject(e); });
  });
}

// connect to each vetted address in turn; only a connection failure moves on (an HTTP answer, even an error, is final)
async function hopAny(url, pins, opts) {
  let last;
  for (const pin of pins) {
    if (opts.signal.aborted) break;
    try { return await hop(url, pin, opts); } catch (e) { last = e; if (opts.signal.aborted) break; }
  }
  throw opts.signal.aborted ? new Error('timed out') : (last || new Error('could not connect'));
}

function hop(url, pin, { method, headers, signal }) {
  const mod = url.protocol === 'https:' ? https : http;
  const host = hostOf(url);
  return new Promise((resolve, reject) => {
    const req = mod.request({
      protocol: url.protocol, hostname: host, port: url.port || undefined, path: `${url.pathname}${url.search}`, method,
      headers: { host: url.host, 'accept-encoding': 'identity', ...headers },
      // the vetted address, every time: the connection never asks DNS again
      lookup: (_h, opts, cb) => (opts && opts.all ? cb(null, [{ address: pin.address, family: pin.family }]) : cb(null, pin.address, pin.family)),
      ...(url.protocol === 'https:' && !net.isIP(host) ? { servername: host } : {}),
      signal, agent: false,
    }, resolve);
    req.on('error', reject);
    req.end();
  });
}

function toResponse(res) {
  const h = new Headers();
  for (const [k, v] of Object.entries(res.headers)) for (const x of [].concat(v)) h.append(k, String(x));
  const status = res.statusCode >= 200 && res.statusCode <= 599 ? res.statusCode : 502;
  if (NULL_BODY.has(status)) { res.resume(); return new Response(null, { status, headers: h }); }
  return new Response(Readable.toWeb(res), { status, headers: h });
}

/**
 * fetch(url) with the rules above. Returns a standard Response (its body a stream: read it with readLimited).
 * Throws BlockedError for a refused address, Error for anything else (timeout, DNS, too many redirects).
 * manual: true returns the first redirect as it is (its status and Location), following nothing.
 * Options: method, headers, signal, timeoutMs (5000, whole chain), maxRedirects (3), protocols (['http:','https:']),
 * lookup (dns.lookup-like) and blocked ((address, host) => boolean, default blockedAddress): for tests only.
 */
export async function safeFetch(input, { method = 'GET', headers = {}, signal, timeoutMs = 5000, maxRedirects = 3, protocols = ['http:', 'https:'], lookup = dns.lookup, blocked = blockedAddress, manual = false } = {}) {
  let url;
  try { url = new URL(String(input)); } catch { throw new Error('not a valid URL'); }
  const deadline = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  for (let n = 0; ; n++) {
    if (!protocols.includes(url.protocol)) throw new BlockedError(`refused: only ${protocols.map((p) => p.replace(':', '')).join(' and ')} URLs`);
    if (url.username || url.password) throw new BlockedError('refused: a URL with credentials in it');
    let res;
    try {
      const pins = await withDeadline(vet(hostOf(url), lookup, blocked), deadline, timeoutMs);
      if (deadline.aborted) throw new Error('timed out');
      res = await hopAny(url, pins, { method, headers, signal: deadline });
    } catch (e) { // S23 B315: where the chain broke (the address, after how many redirects), so a refusal can say why
      if (e && typeof e === 'object' && !e.at) { try { Object.assign(e, { at: url.href, hops: n }); } catch { /* a frozen error */ } }
      throw e;
    }
    if (!manual && REDIRECTS.has(res.statusCode) && res.headers.location) {
      res.resume();
      if (n >= maxRedirects) throw Object.assign(new Error(`more than ${maxRedirects} redirects`), { at: url.href, hops: n, loop: true });
      const next = new URL(res.headers.location, url);
      if (next.origin !== url.origin) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !/^(authorization|cookie|proxy-authorization)$/i.test(k)));
      url = next;
      if (res.statusCode === 303) method = 'GET';
      continue;
    }
    return toResponse(res);
  }
}

/** a Response body as a Buffer, refused past maxBytes: Content-Length first, then a byte count while it streams
 *  (the reader is cancelled the moment the limit is passed, nothing more is buffered). (Codex v1.5 #10) */
export async function readLimited(r, maxBytes) {
  const tooBig = (n) => Object.assign(new Error(`the body is over ${Math.round(maxBytes / 1024)} KB (${Math.round(n / 1024)} KB or more)`), { tooBig: true });
  const len = Number(r.headers?.get?.('content-length'));
  if (Number.isFinite(len) && len > maxBytes) { try { await r.body?.cancel?.(); } catch { /* gone */ } throw tooBig(len); }
  if (!r.body) return Buffer.alloc(0);
  const reader = r.body.getReader();
  const parts = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { try { await reader.cancel(); } catch { /* gone */ } throw tooBig(total); }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}
