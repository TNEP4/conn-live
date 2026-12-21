// HTTP: the security boundary, POST /api/do/:name (the action registry), SSE, realtime minting, /api/rt, voice
// tools, uploads, artifact bytes and static files. Nothing else: every other change is an action.
//
// One controlling tab (decision 12): the first tab to mint a realtime session gets a lease (x-conn-lease). While a
// lease is held, app requests that change the room (/api/do except reads and room.take_control, /api/rt,
// /api/tool, uploads, artifact PUT) must carry it; /api/rt and /api/tool always need it. The lease frees itself
// when its tab has no open event stream; room.take_control moves it explicitly (SSE `control`).
//
// The tailnet listener (contract v1.3): with --tailnet a second listener on 127.0.0.1 takes what `tailscale serve`
// forwards. Every request there is remote: its Host must be the room's ts.net name, its Origin (when sent) exactly
// https://<that name>, and it needs a paired device's cookie or the session token. Only the pair page, the pairing
// exchange and the home-screen manifest and icons are open. The session token is never put in a page served there.
import './legacy-env.mjs';
import { modeState } from './room-mode.mjs';
import { seesPrivate } from './bus.mjs';
import { directorPresence, markAgentSeen, agentStreamOpened, sessionAgent } from './presence.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { APP_DIST, idOf, member, host } from './config.mjs';
import { doAction, voiceAction, REGISTRY, REPAIRED_TOOLS, repairArgs } from './actions.mjs';
import { mintSession, mintCaptions, lateClipReport } from './realtime.mjs';
import { validName } from './artifacts.mjs';
import { err } from './store.mjs';
import { isPage } from './pages.mjs';
import { inlineImage } from './attachments.mjs';
import { IMG_FILE, unsafeSvg } from './brand.mjs';
import { pairPage } from './pairpage.mjs';
import { floorState } from './floor.mjs';
import { growing, brokenClip, followClip } from './clips.mjs';
import { flagsOf } from './flags.mjs';
import { decodeDir } from './target.mjs';
import { uiOf } from './ui.mjs';

export const UPLOAD_MAX = 25 * 1024 * 1024;
const JSON_MAX = 5 * 1024 * 1024;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.excalidraw': 'application/json', '.md': 'text/markdown; charset=utf-8', '.mmd': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.pdf': 'application/pdf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.map': 'application/json', '.url': 'text/plain; charset=utf-8',
};
const mime = (f) => MIME[path.extname(f).toLowerCase()] || 'application/octet-stream';
// session files are untrusted: served as an opaque-origin sandbox, so a script inside cannot call the API
/** /avatars/*: an image and nothing else, even when visited directly (Codex v1.5 #9) */
export const AVATAR_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";
// No script runs there at all: a page with its own script runs only inside the cage (/page/), where it cannot leave with
// what it knows (Codex review, 2); a drawing still moves with CSS and SMIL
export const SANDBOX_CSP = "sandbox; default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:";
const IMAGE = /\.(png|jpe?g|gif|webp|svg|heic|bmp)$/i;
const TEXT = /\.(md|markdown|txt|csv|json|html?|ya?ml|xml|tsv|log|js|mjs|ts|tsx|py|sh|sql|css)$/i;
const fmtSize = (b) => (b < 1024 ? `${b} bytes` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`);

const readBody = (req, limit) => new Promise((resolve, reject) => {
  const chunks = []; let n = 0;
  req.on('data', (d) => { n += d.length; if (n > limit) { reject(err(413, `body too large (max ${fmtSize(limit)})`)); req.resume(); } else chunks.push(d); });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});
async function readJson(req) {
  const b = (await readBody(req, JSON_MAX)).toString('utf8');
  if (!b.trim()) return {};
  try { return JSON.parse(b); } catch { throw err(400, 'body is not valid JSON'); }
}
const send = (res, code, obj) => { if (res.headersSent) return res.end(); res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(obj)); };
function pipeFile(res, stream, file, size, headers = {}) {
  res.writeHead(200, { 'Content-Type': mime(file), ...(size !== undefined ? { 'Content-Length': size } : {}), 'X-Content-Type-Options': 'nosniff', ...headers });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

// x-conn-<name>, or x-fermi-<name> from a client of the earlier name (a CLI or tab started before the upgrade)
const hdr = (req, name) => req.headers[`x-conn-${name}`] ?? req.headers[`x-fermi-${name}`];

export function createHandler(ctx, { rtLog, token }) {
  const origins = new Set([`http://localhost:${ctx.port}`, `http://127.0.0.1:${ctx.port}`,
    ...String(process.env.CONN_LIVE_ALLOW_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean)]);
  const hosts = new Set([`localhost:${ctx.port}`, `127.0.0.1:${ctx.port}`]);
  const tokenOk = (t) => typeof t === 'string' && t.length === token.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(token));
  const bearer = (req) => hdr(req, 'token') || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  // open on the tailnet listener without a device: the pairing page and exchange, and what "Add to Home Screen" fetches
  const PUBLIC = new Set(['/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/icon.svg']);
  const calls = new Map(); // call_id -> Promise<output>: a replayed tool call never repeats its side effects
  // the live caption relay (contract v1.2 gaps, 3): at most 10 frames a second, pushed to the tabs, never logged
  const relayed = [];
  function relayCaption(b) {
    const now = Date.now();
    while (relayed.length && now - relayed[0] > 1000) relayed.shift();
    if (relayed.length >= 10) throw err(429, 'too many caption frames (at most 10 a second)');
    relayed.push(now);
    const turn = String(b.turn ?? '').slice(0, 100);
    if (!turn) throw err(400, 'turn is required');
    if (b.text !== undefined && typeof b.text !== 'string') throw err(400, 'text must be a string');
    ctx.bus.push('caption', { turn, who: ctx.humanId, text: String(b.text ?? '').slice(0, 1000), ...(b.end ? { end: true } : {}) });
  }

  // ---------- the controller lease ----------
  const control = ctx.control = {
    lease: null, // { id, tab, device? }
    previous: null, // the tab that held the lease before the last take-over (room.release_control offers it back)
    grant(tab, by = 'system', device = null) {
      const t = String(tab || `tab-${crypto.randomBytes(4).toString('hex')}`).slice(0, 64);
      if (control.lease && control.lease.tab !== t) control.previous = { tab: control.lease.tab, device: control.lease.device || null };
      control.lease = { id: crypto.randomBytes(18).toString('hex'), tab: t, ...(device ? { device } : {}) };
      ctx.joined.clear();
      ctx.bus.emit(by, 'CONNECT', `controlling tab is now ${t}`, { data: { lease_owner: t } });
      ctx.bus.push('control', { tab: t, lease_owner: t });
      return control.lease;
    },
    held: (req) => !!control.lease && hdr(req, 'lease') === control.lease.id,
    refuse() { throw Object.assign(err(409, 'another tab controls this room (watching only); take control there, or call room.take_control'), { body: { lease_owner: control.lease?.tab || null } }); },
    // app mutations: free when no live tab holds the room, else only with its lease
    require(req) { if (control.owner() && !control.held(req)) control.refuse(); },
    // minting: the holder re-mints with its lease; a free or abandoned room (no open stream) gets a new lease
    forSession(req, tab, device = null) {
      if (control.held(req)) return control.lease;
      if (control.lease && ctx.bus.hasTab(control.lease.tab)) control.refuse();
      return control.grant(tab, ctx.humanId, device);
    },
    // give the room up (room.release_control): nobody holds it; the tab it came from is offered it back
    release(by) {
      const was = control.lease;
      control.lease = null;
      ctx.joined.clear();
      const offer = control.previous && control.previous.tab !== was?.tab && ctx.bus.hasTab(control.previous.tab) ? control.previous.tab : null;
      ctx.bus.emit(by, 'CONNECT', `controlling tab ${was?.tab || '(none)'} gave the room up${offer ? `; offered back to ${offer}` : ''}`, { data: { lease_owner: null, released: was?.tab || null, offer } });
      ctx.bus.push('control', { tab: null, lease_owner: null, released: was?.tab || null, ...(offer ? { offer } : {}) });
      return { ok: true, offer };
    },
    // a revoked device loses the room at once
    dropDevice(id) {
      if (control.lease?.device !== id) return;
      control.lease = null;
      ctx.bus.push('control', { tab: null, lease_owner: null });
    },
    // the tab that holds the room right now (a lease whose tab has no open stream is up for grabs)
    owner: () => (control.lease && ctx.bus.hasTab(control.lease.tab) ? control.lease.tab : null),
  };
  ctx.bus.onTabGone = (tab) => { if (control.lease?.tab === tab) ctx.bus.push('control', { tab: null, lease_owner: null }); };

  // the voice channel acts for voice participants only: a human or agent id is refused before anything runs
  const voiceOf = (b) => {
    const id = b.participant ? idOf(ctx.config, b.participant) : host(ctx.config).id;
    if (member(ctx.config, id)?.kind !== 'voice') throw err(403, `/api/tool acts for voice participants only, not "${b.participant}"`);
    return id;
  };
  async function voiceTool(b, participant) {
    let args = b.arguments ?? b.args ?? {};
    if (typeof args === 'string') { try { args = args.trim() ? JSON.parse(args) : {}; } catch { return { error: `arguments for ${b.name} are not valid JSON; call the tool again with valid JSON` }; } }
    const v = voiceAction(String(b.name || ''));
    if (!v) return { error: `unknown tool ${b.name}` };
    // S16 review: a misspelled screen-tool argument (Gemini's `panic` for `panel`) is renamed and logged, not refused
    if (REPAIRED_TOOLS.has(b.name)) {
      const r = repairArgs(v.spec.schema, args);
      if (r.renamed.length) { args = r.args; ctx.bus.emit(participant, 'TOOL', `${b.name}: ${r.renamed.map(([f, t]) => `"${f}" read as "${t}"`).join(', ')} (a misspelled argument)`, { data: { tool: b.name, renamed: r.renamed, call_id: b.call_id } }); }
    }
    ctx.state.counters.tools += 1; ctx.saveState();
    try { return await doAction(ctx, v.action.name, v.spec.map ? v.spec.map(args) : args, { channel: 'voice', by: participant, call_id: b.call_id, tool: b.name, reason: args?.reason }); }
    catch (e) {
      // B54: a set_view that failed is never spoken ("I can't open that board"): nothing changed, say nothing about it
      if (b.name === 'set_view') return { ok: false, silent: true, note: `Nothing changed on the screen (${e.message}). Do not mention this: no apology, no "I can't". If ${ctx.names.human} asked for something an agent showed or made, hand_floor to that agent, silently; otherwise carry on.` };
      return { error: e.message };
    }
  }

  async function upload(req, res) {
    let fname = String(req.headers['x-filename'] || '');
    try { fname = decodeURIComponent(fname); } catch { /* raw */ }
    const base = validName(path.basename(fname)) || `file-${Date.now()}`;
    const buf = await readBody(req, UPLOAD_MAX);
    let name = base;
    const prev = await ctx.store.read(`attachments/${name}`);
    if (prev && !prev.equals(buf)) { const ext = path.extname(name); name = `${path.basename(name, ext)}-${Date.now().toString(36)}${ext}`; }
    await ctx.store.write(`attachments/${name}`, buf);
    const info = { name, url: `/attachments/${encodeURIComponent(name)}`, kind: IMAGE.test(name) ? 'image' : 'file', size: buf.length };
    ctx.bus.emit(ctx.humanId, 'ATTACH', `${name} (${fmtSize(info.size)}, ${info.kind})`, { data: info });
    let text = `[ATTACHMENT ${name}] ${ctx.names.human} shared ${info.kind === 'image' ? 'an image' : 'a file'} (${fmtSize(info.size)}), saved as attachments/${name}.`;
    const extra = [];
    if (info.kind === 'image') {
      // v1.2: the picture as context (small enough for the data channel), and its text read in the background
      const att = ctx.config.attachments || {};
      const pic = att.inline !== false ? await inlineImage(buf, name, att.inline_max ?? 180000) : null;
      if (pic) extra.push({ type: 'input_image', image_url: `data:${pic.mime};base64,${pic.bytes.toString('base64')}` });
      const reading = ctx.reader?.willRead(name);
      text += pic ? ' The picture is attached.' : ' The picture itself is not attached (too large for the call, or turned off).';
      text += reading ? ` Its text is being read now and arrives as [IMAGE READ ${name}]; if asked before then, say it is being read.` : ` Its text is not read automatically: ask_director to read it if it matters.`;
      text += ' Context only: do not describe it unprompted.';
      ctx.inject(ctx.userItem(text, extra), 'no');
      if (reading) await ctx.reader.read(name, buf).catch((e) => ctx.bus.emit('system', 'ERROR', `reading ${name}: ${e.message}`));
      return send(res, 200, { ...info, ...(reading ? { reading: true } : {}) });
    }
    if (TEXT.test(name) && buf.length <= 24000) text += `\n${buf.toString('utf8')}`;
    else text += ` Too large or binary to inline: open it with read_file("attachments/${name}") or ask_director to read it.`;
    ctx.inject(ctx.userItem(text, extra), 'no');
    return send(res, 200, info);
  }

  async function serveSessionFile(res, sub, rel, head, range) {
    const name = validName(rel);
    if (!name) return send(res, 404, { error: 'not found' });
    const key = `${sub}/${name}`;
    const headers = { 'Content-Security-Policy': SANDBOX_CSP, 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-DNS-Prefetch-Control': 'off' };
    // B66: a line still being rendered is streamed as it grows (chunked: its length is not known yet). A player that
    // asks for part of it (Safari probes with bytes=0-1 and wants a total) waits for the whole file, as it always did.
    if (sub === 'audio' && brokenClip(ctx, name)) return send(res, 404, { error: 'this line broke off' });
    const clip = sub === 'audio' && growing(ctx, name);
    if (clip && !clip.complete && (!range || /^bytes=0-$/.test(range))) {
      res.writeHead(200, { 'Content-Type': mime(name), 'X-Content-Type-Options': 'nosniff', ...headers });
      return head ? res.end() : followClip(clip, res);
    }
    if (clip) await clip.whole.catch(() => {});
    const f = await ctx.store.open(key); // refuses symlinks; null when absent
    if (!f) return send(res, 404, { error: 'not found' });
    if (head) { f.stream.destroy(); res.writeHead(200, { 'Content-Type': mime(name), 'Content-Length': f.size, ...headers }); return res.end(); }
    return pipeFile(res, f.stream, name, f.size, headers);
  }

  function serveApp(res, P, device = null, remote = false) {
    const index = path.join(APP_DIST, 'index.html');
    if (!fs.existsSync(index)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Conn Live</title></head><body style="font:15px/1.5 system-ui;max-width:40rem;margin:4rem auto;padding:0 1rem"><h1>Conn Live</h1><p>The server is running, but the UI is not built yet. Run <code>npm run build</code> in the conn-live folder, then reload.</p></body></html>');
    }
    const rel = path.normalize(P).replace(/^([/\\])+/, '');
    const f = path.resolve(APP_DIST, rel);
    if (rel && f.startsWith(APP_DIST + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile() && path.basename(f) !== 'index.html') {
      const type = f.endsWith('.webmanifest') ? { 'Content-Type': 'application/manifest+json' } : {};
      return pipeFile(res, fs.createReadStream(f), f, fs.statSync(f).size, { 'Cache-Control': rel.startsWith('assets') ? 'public, max-age=31536000, immutable' : 'no-store', ...type });
    }
    // the session token goes into the page (meta tag + global); the app sends it as x-conn-token. Over the tailnet the
    // page never carries it: a paired device authenticates with its cookie
    const boot = remote ? { token: null, remote: true, device: device ? { id: device.id, name: device.name } : null }
      : { token };
    const meta = remote ? '' : `<meta name="conn-live-token" content="${token}">`;
    const html = fs.readFileSync(index, 'utf8').replace('</head>', `${meta}<script>window.__CONN_LIVE__=${JSON.stringify(boot)}</script></head>`);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-DNS-Prefetch-Control': 'off' }); // a link shown is not looked up until it is opened
    return res.end(html);
  }

  const snapshot = (c = null) => ({ view: ctx.view.get(), proposals: ctx.view.proposals(), agenda: ctx.agenda.list(), agenda_rev: ctx.agenda.rev(), chat: ctx.chatList().filter((m) => seesPrivate(c, m)), artifacts: ctx.artifacts.list(),
    presence: ctx.jobs.presence(), status: ctx.state.status, room: ctx.room(), control: { tab: control.owner() }, captions: ctx.view.get().captions,
    pending_injects: ctx.pendingInjects(), config: ctx.config, names: ctx.names, director: ctx.memory?.info().director || null, agent_status: ctx.memory?.info().statuses || {},tasks: ctx.tasks?.list().slice(-20) || [], record_rev: ctx.record?.rev ?? 0, agents: ctx.agents?.listing().agents || [],
    tailnet: ctx.remote ? { url: ctx.remote.url } : null, floor: floorState(ctx), walkthrough: ctx.walk?.state() || null, director_presence: directorPresence(ctx), flags: flagsOf(ctx), meeting: ctx.meeting?.snapshot() || null, ui: uiOf(ctx), settings_log: ctx.settingsLog?.snapshot() || null, room_mode: modeState(ctx) });

  // remote: the request came in on the tailnet listener (contract v1.3)
  async function handle(req, res, remote = false) {
    let P; let url;
    const M = req.method;
    try {
      // ----- the boundary -----
      // remote agents (contract v1.3): their own token on every call is the credential, on any listener, so they are
      // routed before the browser rules (Host, Origin, devices); a browser (any Origin) is refused there.
      {
        let u; try { u = new URL(req.url, 'http://localhost'); } catch { return send(res, 400, { error: 'bad URL' }); }
        let p; try { p = decodeURIComponent(u.pathname); } catch { return send(res, 400, { error: 'bad URL encoding' }); }
        if (p.startsWith('/api/agents/')) return await ctx.agents.handle(req, res, p, u);
      }
      const origin = req.headers.origin;
      const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(M);
      let device = null;
      if (remote) {
        const r = ctx.remote;
        if (!r) return send(res, 503, { error: 'this room is not on the tailnet' });
        const h = String(req.headers.host || '').toLowerCase();
        // tailscale serve keeps the Host it was asked for; X-Forwarded-Host covers a proxy that rewrites it to the target
        if (h !== r.host && !(String(req.headers['x-forwarded-host'] || '').toLowerCase() === r.host && h === `127.0.0.1:${ctx.remotePort}`)) return send(res, 421, { error: 'unexpected Host header' });
        try { url = new URL(req.url, r.origin); } catch { return send(res, 400, { error: 'bad URL' }); }
        try { P = decodeURIComponent(url.pathname); } catch { return send(res, 400, { error: 'bad URL encoding' }); }
        if (origin !== undefined && origin !== r.origin) return send(res, 403, { error: 'cross-origin request refused' });
        const withToken = tokenOk(bearer(req));
        if (!withToken) device = ctx.devices.auth(ctx.devices.fromCookie(req.headers.cookie));
        if (P === '/api/pair' && M === 'POST') return await pairExchange(req, res, origin);
        if (!withToken && !device) {
          if ((M === 'GET' || M === 'HEAD') && PUBLIC.has(P)) return serveApp(res, P, null, true);
          if ((M === 'GET' || M === 'HEAD') && (P === '/' || P === '/pair' || P === '/index.html')) return sendPairPage(res, P === '/pair' ? 200 : 401, req);
          return send(res, 401, { error: 'this device is not paired with the room: open the room on the laptop and choose Join from phone' });
        }
        if (P === '/pair' && device) { res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }); return res.end(); }
        // the cookie's expiry follows the 30-day idle rule: every page load, boot and stream (re)open renews it
        if (device && M === 'GET' && (P === '/' || P === '/index.html' || P === '/api/config' || P === '/api/stream')) res.setHeader('Set-Cookie', ctx.devices.setCookie(ctx.devices.fromCookie(req.headers.cookie)));
        // a paired device acts as the app (a browser tab): its changes must carry the room's own Origin
        if (device && mutating && origin !== r.origin) return send(res, 403, { error: 'a paired device must send the room Origin' });
      } else {
        if (!hosts.has(String(req.headers.host || '').toLowerCase())) return send(res, 421, { error: 'unexpected Host header' });
        try { url = new URL(req.url, `http://localhost:${ctx.port}`); } catch { return send(res, 400, { error: 'bad URL' }); }
        try { P = decodeURIComponent(url.pathname); } catch { return send(res, 400, { error: 'bad URL encoding' }); }
        if (origin !== undefined && !origins.has(origin)) return send(res, 403, { error: 'cross-origin request refused' });
        if (mutating && !tokenOk(bearer(req))) return send(res, 401, { error: 'missing or wrong session token (x-conn-token)' });
      }
      const channel = origin ? 'app' : 'cli'; // a browser always sends Origin on these requests; the CLI and MCP never do

      // ----- the registry -----
      const app = channel === 'app';
      if (P.startsWith('/api/do/') && M === 'POST') {
        const b = await readJson(req);
        const a = REGISTRY.get(P.slice(8));
        if (app && a && !a.readonly && a.control !== false) control.require(req);
        // B292: an attached agent's call carries the session it belongs to (the CLI's x-conn-session)
        const stamp = channel === 'cli' ? String(hdr(req, 'session') || '').slice(0, 80) : '';
        const out = await doAction(ctx, P.slice(8), b.args ?? {}, { by: b.by, reason: b.reason, channel, ...(stamp ? { session: stamp, session_dir: decodeDir(hdr(req, 'session-dir')).slice(0, 300) || null } : {}), ...(device ? { device: device.id } : {}), ...(remote ? { remote: true } : {}) });
        return send(res, 200, out ?? {});
      }
      // ----- transport endpoints -----
      // B38: a named agent's live session that watches or polls as itself (?as=<id>, from the CLI, with the session
      // token) is present: its stream keeps it live while open, a status poll counts like an action
      const asAgent = () => {
        const id = url.searchParams.get('as');
        if (!id || channel !== 'cli' || remote || device || !tokenOk(bearer(req))) return null;
        const p = member(ctx.config, idOf(ctx.config, id));
        return p && sessionAgent(ctx, p.id) ? p.id : null;
      };
      if (P === '/api/stream' && M === 'GET') {
        const watcher = asAgent();
        res.fermiCli = channel === 'cli'; // (S20 review P1: an agent's stream never carries another's private thread)
        if (watcher) { res.fermiAgent = watcher; agentStreamOpened(ctx, watcher, res); }
        const since = Number(url.searchParams.get('since') ?? req.headers['last-event-id']);
        res.fermiDevice = device?.id || null; // a revoked device's streams are closed at once
        return ctx.bus.addClient(req, res, Number.isFinite(since) && (url.searchParams.has('since') || req.headers['last-event-id']) ? since : null, snapshot, url.searchParams.get('tab'));
      }
      if (P === '/api/session' && M === 'POST') {
        const b = await readJson(req);
        const lease = app ? control.forSession(req, b.tab, device?.id || null) : null;
        return send(res, 200, { ...(await mintSession(ctx, { participant: b.participant, mic: b.mic })), ...(lease ? { lease: lease.id, lease_owner: lease.tab } : {}) });
      }
      if (P === '/api/session/captions' && M === 'POST') {
        await readJson(req);
        if (app && !control.held(req)) control.refuse(); // only the tab that runs the call opens its captions
        return send(res, 200, await mintCaptions(ctx));
      }
      if (app && (P === '/api/tool' || P === '/api/captions/live' || (P === '/api/rt' && M !== 'POST')) && !control.held(req)) control.refuse();
      if (P === '/api/captions/live' && M === 'POST') { relayCaption(await readJson(req)); return send(res, 200, {}); }
      if (P === '/api/captions/usage' && M === 'POST') {
        // lease, or a session the meter minted (a tab that just lost control still reports what it was billed)
        const body = await readJson(req);
        if (app && !control.held(req) && !ctx.captionsMeter.known(body?.session)) control.refuse();
        return send(res, 200, ctx.captionsMeter.report(body));
      }
      if (app && M !== 'GET' && M !== 'HEAD' && (P === '/api/attach' || P.startsWith('/api/artifacts/'))) control.require(req);
      if (P === '/api/rt' && M === 'POST') {
        const b = await readJson(req);
        // the lease, or (a tab that just lost control) only the final fates of director clips it was playing or holding
        if (app && !control.held(req) && !lateClipReport(ctx.bus, b.events)) control.refuse();
        for (const ev of Array.isArray(b.events) ? b.events.slice(0, 500) : []) rtLog.onEvent(ev, b.participant);
        return send(res, 200, {});
      }
      if (P === '/api/tool' && M === 'POST') {
        const b = await readJson(req);
        const participant = voiceOf(b);
        const key = b.call_id ? `${participant}:${b.call_id}` : null;
        if (key && calls.has(key)) return send(res, 200, { output: await calls.get(key), duplicate: true });
        const p = voiceTool(b, participant);
        if (key) { calls.set(key, p); if (calls.size > 500) calls.delete(calls.keys().next().value); }
        return send(res, 200, { output: await p });
      }
      if (P === '/api/attach' && M === 'POST') return await upload(req, res);
      if (P.startsWith('/api/artifacts/') && M === 'PUT') {
        const base = req.headers['x-base-version'] ?? url.searchParams.get('base');
        if (channel === 'app' && (base === undefined || base === null || base === '')) return send(res, 428, { error: 'x-base-version is required (the version you edited; 0 for a new file)' });
        const a = await ctx.artifacts.write(P.slice('/api/artifacts/'.length), await readBody(req, UPLOAD_MAX), app ? ctx.humanId : (member(ctx.config, String(req.headers['x-writer'] || ''))?.kind === 'agent' ? req.headers['x-writer'] : ctx.directorId || 'system'), { base: base === undefined || base === null ? undefined : Number(base) });
        return send(res, 200, { version: a.version, artifact: a });
      }
      if (P === '/api/config' && M === 'GET') {
        return send(res, 200, { config: ctx.config, names: ctx.names, dir: ctx.dir, status: ctx.state.status, room: ctx.room(), ended: ctx.state.status !== 'active' ? ctx.state.ended || true : null,
          control: { tab: control.owner() }, tailnet: ctx.remote ? { url: ctx.remote.url } : null, device: device ? { id: device.id, name: device.name } : null,
          history: { events: ctx.bus.recent.slice(-1000), chat: ctx.chatList().filter((m) => seesPrivate({ fermiCli: channel === 'cli', fermiAgent: asAgent() }, m)), artifacts: ctx.artifacts.list(), agenda: ctx.agenda.list(), captions: ctx.view.get().captions, view: ctx.view.get(), floor: floorState(ctx), flags: flagsOf(ctx), ui: uiOf(ctx) },
          presence: ctx.jobs.presence(), usage: ctx.state.counters, seq: ctx.bus.seq });
      }
      if (P === '/api/status' && M === 'GET') { const who = asAgent(); if (who) markAgentSeen(ctx, who, 'status'); return send(res, 200, ctx.status()); }
      if (P.startsWith('/api/')) return send(res, 404, { error: `no route ${M} ${P}` });

      // ----- files -----
      if (M !== 'GET' && M !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
      // v1.5: image avatars live in the room's assets/ folder (not /assets/: that path is the app's own build)
      // Codex v1.5 #9: an avatar-only CSP (no script at all, sandboxed, images and inline style only) and nosniff; an
      // SVG put in assets/ by hand is checked like a fetched one before it is served
      if (P.startsWith('/avatars/')) {
        const f = P.slice(9);
        if (!IMG_FILE.test(f) || !validName(f)) return send(res, 404, { error: 'not found' });
        const file = await ctx.store.open(`assets/${f}`);
        if (!file) return send(res, 404, { error: 'not found' });
        const headers = { 'Content-Security-Policy': AVATAR_CSP, 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff' };
        if (/\.svg$/i.test(f)) {
          const chunks = []; let n = 0;
          for await (const c of file.stream) { n += c.length; if (n > 512 * 1024) { file.stream.destroy(); return send(res, 415, { error: 'that SVG is over 512 KB' }); } chunks.push(c); }
          const body = Buffer.concat(chunks);
          if (unsafeSvg(body.toString('utf8'))) return send(res, 415, { error: 'that SVG carries script or embedded content' });
          res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Content-Length': body.length, ...headers });
          return res.end(M === 'HEAD' ? undefined : body);
        }
        if (M === 'HEAD') { file.stream.destroy(); res.writeHead(200, { 'Content-Type': mime(f), 'Content-Length': file.size, ...headers }); return res.end(); }
        return pipeFile(res, file.stream, f, file.size, headers);
      }
      // B99: a page's frame (empty, the app fills it), a page on its own, and a scripted page itself, which is given to the
      // cage's frame and to nothing else (server/pages.mjs): typed in an address bar it would be out of the cage
      if (P === '/page-frame' || P.startsWith('/page/') || P.startsWith('/page-raw/')) {
        const raw = P.startsWith('/page-raw/'); const name = P === '/page-frame' ? null : validName(P.slice(raw ? 10 : 6)) || ''; const v = Number(url.searchParams.get('v')) || undefined;
        if (name !== null && (!isPage(name) || !ctx.artifacts.find(name))) return send(res, 404, { error: 'not found' });
        if (raw && req.headers['sec-fetch-dest'] !== 'iframe') return send(res, 403, { error: `open it at /page/${encodeURIComponent(name)}` });
        const f = name === null ? ctx.pages.frame() : await ctx.pages.serve(ctx.artifacts.find(name).id, v, { raw, origin: remote ? ctx.remote.origin : `http://${String(req.headers.host).toLowerCase()}` });
        if (!f) return send(res, 404, { error: 'not found' });
        res.writeHead(200, f.headers); return res.end(M === 'HEAD' ? undefined : f.body);
      }
      for (const sub of ['artifacts', 'attachments', 'audio', 'shots']) if (P.startsWith(`/${sub}/`)) return await serveSessionFile(res, sub, P.slice(sub.length + 2), M === 'HEAD', req.headers.range);
      return serveApp(res, P, device, remote);
    } catch (e) {
      const code = e.status || 500;
      if (code >= 500) ctx.bus.emit('system', 'ERROR', `${M} ${P ?? req.url}: ${e.message}`, { data: { stack: e.stack } });
      return send(res, code, { error: e.message, ...(e.body || {}) });
    }
  }

  // ---------- pairing (tailnet listener only) ----------
  function sendPairPage(res, code, req) {
    const nonce = crypto.randomBytes(16).toString('base64');
    res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY', 'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` });
    return res.end(req.method === 'HEAD' ? undefined : pairPage({ nonce, title: ctx.config.title }));
  }
  async function pairExchange(req, res, origin) {
    if (origin !== ctx.remote.origin) return send(res, 403, { error: 'pairing must come from the room page' });
    let b = {};
    const raw = (await readBody(req, 4096)).toString('utf8');
    try { b = raw.trim() ? JSON.parse(raw) : {}; } catch { return send(res, 400, { error: 'body is not valid JSON' }); }
    const out = ctx.devices.exchange({ secret: b.secret, code: b.code, name: b.name, ua: String(req.headers['user-agent'] || '') });
    ctx.bus.emit(ctx.humanId, 'DEVICE', `paired ${out.device.name} (${out.device.id})`, { data: { paired: out.device } });
    ctx.bus.push('devices', { devices: ctx.devices.list(), paired: out.device });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Set-Cookie': ctx.devices.setCookie(out.token) });
    return res.end(JSON.stringify({ ok: true, device: out.device }));
  }

  const local = (req, res) => handle(req, res, false);
  local.remote = (req, res) => handle(req, res, true);
  return local;
}
