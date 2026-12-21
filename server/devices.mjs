// Paired devices (contract v1.3): a phone on the tailnet exchanges a one-time pairing secret (or its short code) for
// a device token, kept in an httpOnly cookie scoped to this room. Tokens are stored hashed, outside the session
// folder ($CONN_LIVE_HOME/devices/<room>.json, mode 0600), and expire after 30 days without use.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { RUNTIME_DIR } from './config.mjs';
import { err } from './store.mjs';

export const PAIR_MS = 5 * 60e3;
export const IDLE_MS = 30 * 24 * 3600e3;
export const FAIL_WINDOW_MS = 10 * 60e3;
export const FAIL_MAX = 10;
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 letters: no 0/O, 1/I
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const roomKey = (dir) => sha(path.resolve(dir)).slice(0, 12);

/** A plain device name from its user agent (the human can tell an iPhone from an Android phone in Settings). */
export function deviceName(ua = '') {
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/Macintosh/.test(ua)) return 'Mac browser';
  return 'Browser';
}

export function createDevices(ctx, { now = () => Date.now(), home = RUNTIME_DIR } = {}) {
  const key = roomKey(ctx.dir);
  const file = path.join(home, 'devices', `${key}.json`);
  const cookieName = `__Host-fermi-${key}`;
  let list = [];
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(j.devices)) list = j.devices.filter((d) => d && d.id && d.hash); } catch { /* none yet */ }
  let pairing = null; // { secret: sha, code: sha, expires }
  const fails = [];
  let dirty = false;

  function save() {
    dirty = false;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ room: ctx.dir, devices: list }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  const iso = () => new Date(now()).toISOString();
  const pub = (d) => ({ id: d.id, name: d.name, created: d.created, last_seen: d.last_seen });
  const expired = (d) => now() - Date.parse(d.last_seen || d.created) > IDLE_MS;
  if (list.some(expired)) { list = list.filter((d) => !expired(d)); save(); }

  /** Open a pairing (one at a time: a new one cancels the last). The secret goes in the link's fragment. */
  function pair() {
    const secret = crypto.randomBytes(32).toString('base64url');
    const bytes = crypto.randomBytes(8);
    const code = Array.from(bytes, (b) => ALPHA[b & 31]).join('');
    pairing = { secret: sha(secret), code: sha(code), expires: now() + PAIR_MS };
    return { secret, code: `${code.slice(0, 4)}-${code.slice(4)}`, expires_at: new Date(pairing.expires).toISOString() };
  }
  const cancelPairing = () => { pairing = null; };

  function failed() {
    fails.push(now());
  }
  /** The phone's side: the secret (from the QR link) or the code (typed). Single use; at most 10 failures in 10 minutes. */
  function exchange({ secret, code, name, ua } = {}) {
    while (fails.length && now() - fails[0] > FAIL_WINDOW_MS) fails.shift();
    if (fails.length >= FAIL_MAX) throw err(429, 'Too many pairing attempts. Wait a few minutes, then make a new code on the laptop.');
    const p = pairing;
    const hit = p && ((typeof secret === 'string' && secret.length > 0 && secret.length < 200 && same(sha(secret), p.secret))
      || (typeof code === 'string' && normCode(code).length === 8 && same(sha(normCode(code)), p.code)));
    if (!hit) { failed(); throw err(401, 'This pairing link or code does not work (each one works once, for 5 minutes). Make a new one on the laptop: Join from phone.'); }
    pairing = null; // used, whatever happens next
    if (now() > p.expires) { failed(); throw err(410, 'This pairing code expired. Make a new one on the laptop: Join from phone.'); }
    const token = crypto.randomBytes(32).toString('base64url');
    const label = String(name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40) || deviceName(ua);
    const d = { id: `d${crypto.randomBytes(4).toString('hex')}`, name: label, hash: sha(token), created: iso(), last_seen: iso() };
    list.push(d);
    save();
    return { device: pub(d), token };
  }

  /** The device a token belongs to, or null. Touches last_seen (persisted at most once a minute). */
  function auth(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
    const h = sha(token);
    const d = list.find((x) => same(x.hash, h));
    if (!d) return null;
    if (expired(d)) { list = list.filter((x) => x !== d); save(); return null; }
    if (now() - Date.parse(d.last_seen) > 60e3) { d.last_seen = iso(); dirty = true; }
    return d;
  }
  const flushTimer = setInterval(() => { if (dirty) { try { save(); } catch { /* next time */ } } }, 60e3);
  flushTimer.unref?.();

  function revoke(id) {
    const d = list.find((x) => x.id === id);
    if (!d) throw err(404, `no paired device "${id}"`);
    list = list.filter((x) => x !== d);
    save();
    return pub(d);
  }

  /** The device token from a Cookie header, if this room's cookie is in it. */
  function fromCookie(header) {
    for (const part of String(header || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === cookieName) return part.slice(i + 1).trim();
    }
    return null;
  }
  const setCookie = (token) => `${cookieName}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(IDLE_MS / 1000)}`;
  const clearCookie = () => `${cookieName}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;

  return {
    key, file, cookieName, pair, cancelPairing, exchange, auth, revoke, fromCookie, setCookie, clearCookie,
    list: () => list.filter((d) => !expired(d)).map(pub),
    pairingOpen: () => !!pairing && now() <= pairing.expires,
    close() { clearInterval(flushTimer); if (dirty) { try { save(); } catch { /* gone */ } } },
  };
}
