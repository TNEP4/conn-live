// `conn-live keys`: a one-time, write-only form on 127.0.0.1 for the user to enter API keys in their own browser, so a
// key never passes through a coding agent's chat (docs/keys.md).
//
// - listens on 127.0.0.1 at a random port; the URL carries a random one-time token
// - refuses any Host but 127.0.0.1:<port> / localhost:<port> (DNS rebinding) and any Origin but its own (other pages)
// - never shows a key back: inputs are type=password, answers and log lines carry only status and the last 4
// - stores each key with the keychain (server/keys.mjs), checks it with one read-only call, then shuts down; or after
//   the timeout
import http from 'node:http';
import crypto from 'node:crypto';
import { PROVIDERS, PROVIDER_IDS, last4, keyShapeError, sourceText, SERVICE } from './keys.mjs';

const MAX_BODY = 16 * 1024;
// S24 review (1): never no-referrer: under it a browser's own form POST carries `Origin: null` (Fetch standard), which
// the strict Origin check below refuses. strict-origin sends only the origin (never the path, so never the token) and
// nothing on a downgrade; the provider links carry rel=noreferrer.
export const REFERRER_POLICY = 'strict-origin';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sameToken = (a, b) => { const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || '')); return x.length === y.length && crypto.timingSafeEqual(x, y); };

const CSS = `
:root{--bg:#fff;--fg:#26272b;--muted:#6f7079;--border:#e6e7ea;--card:#fff;--soft:#f5f5f7;--primary:#2b2c30;--primary-fg:#fafafa;--ok:#1f9d63;--bad:#d4372c;--voice:#3a5bd9;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#121316;--fg:#f2f2f4;--muted:#a3a4ad;--border:rgba(255,255,255,.09);--card:#1a1b1e;--soft:#25262a;--primary:#f2f2f4;--primary-fg:#26272b;--ok:#3fc082;--bad:#f0604f;--voice:#7d97f0}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 "Geist Variable","Geist",ui-sans-serif,system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:560px;margin:56px auto;padding:0 20px}h1{font-size:20px;font-weight:600;margin:0 0 4px}p{margin:0 0 12px}.muted{color:var(--muted);font-size:13px}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px 18px;margin:14px 0}
.row{display:flex;align-items:baseline;justify-content:space-between;gap:12px}.name{font-weight:600}
.chip{font:12px/1.6 "Geist Mono Variable",ui-monospace,Menlo,monospace;background:var(--soft);border-radius:999px;padding:1px 9px;color:var(--muted)}
.chip.ok{color:var(--ok)}.chip.bad{color:var(--bad)}
input[type=password]{width:100%;margin-top:10px;font:16px "Geist Mono Variable",ui-monospace,Menlo,monospace;padding:9px 11px;border:1px solid var(--border);border-radius:9px;background:var(--bg);color:var(--fg)}
input[type=password]:focus{outline:2px solid var(--voice);outline-offset:1px}
a{color:var(--voice);text-decoration:none}a:hover{text-decoration:underline}
button{font:inherit;font-weight:600;background:var(--primary);color:var(--primary-fg);border:0;border-radius:9px;padding:10px 18px;cursor:pointer;margin-top:6px}
ul{padding-left:18px;margin:6px 0}li{margin:2px 0}`;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="strict-origin"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;
}
const chipOf = (s) => (s.source === 'missing' ? '<span class="chip bad">missing</span>' : `<span class="chip ok">${esc(sourceText(s))} ${esc(s.last4 || '')}</span>`);

/** The form page: each provider, where its key comes from now, an empty password field. Never a value. */
export function formPage({ token, status, message = '', results = [] }) {
  const envNote = status.some((s) => s.source === 'env')
    ? `<p class="muted">A key exported in your shell (env) wins over the keychain: after saving here, remove the export from your shell profile so the saved key is the one used, and agent shells no longer see it.</p>` : '';
  const rows = status.map((s) => {
    const P = PROVIDERS[s.provider];
    return `<div class="card"><div class="row"><span class="name">${esc(P.label)}</span>${chipOf(s)}</div>
<div class="muted">${esc(P.use[0].toUpperCase() + P.use.slice(1))}. <a href="${esc(P.url)}" target="_blank" rel="noopener noreferrer">Get a key</a></div>
<input type="password" name="${esc(s.provider)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="${s.source === 'missing' ? 'Paste the key here' : 'Leave empty to keep the current key'}" aria-label="${esc(P.label)} API key"></div>`;
  }).join('\n');
  return page('Conn Live: API keys', `<h1>Conn Live: API keys</h1>
<p class="muted">Keys go straight into your macOS login keychain (service <code>${SERVICE}</code>). This page never shows a key again, and no key is sent to an agent or written to a log: each is checked with one read-only call to its provider, then only its status and last 4 characters are reported.</p>
${results.length ? resultsList(results) : ''}${message ? `<p>${esc(message)}</p>` : ''}${envNote}
<form method="post" action="/keys/save" autocomplete="off"><input type="hidden" name="t" value="${esc(token)}">
${rows}
<button type="submit">Save and check</button></form>
<p class="muted">Fill in only the keys you want to add or replace. This form stops working once the keys are saved, or after a few minutes; run <code>conn-live keys</code> again for a new one.</p>`);
}
const resultsList = (results) => `<div class="card"><ul>${results.map((r) => `<li><span class="name">${esc(PROVIDERS[r.provider].label)}</span>: ${r.saved ? 'saved' : 'not saved'}, ${esc(r.status)}${r.note ? ` (${esc(r.note)})` : ''} ${esc(r.last4 || '')}</li>`).join('')}</ul></div>`;
const donePage = (results) => page('Conn Live: keys saved', `<h1>Keys saved</h1>${resultsList(results)}<p>You can close this tab and go back to your agent. It sees only what is above: where each key lives, its last 4 characters and whether it works.</p>`);
const refusedPage = (why) => page('Conn Live: link expired', `<h1>This link is not valid</h1><p>${esc(why)}</p><p class="muted">Run <code>conn-live keys</code> again for a new one.</p>`);

/**
 * Start the form. deps: status() -> [{provider, source, name, last4}], verify(provider, key, { signal }) -> {status, note?}
 * (signal aborts when the form expires), save(provider, key) -> Promise (throws with a message that never holds the key),
 * open(url) (optional).
 * Resolves to { url, port, token, done, close }; done resolves { reason: 'saved'|'timeout'|'closed', results } once any
 * write in flight has settled, results frozen.
 */
export async function startKeysForm({ status, verify, save, open = null, timeoutMs = 10 * 60_000, log = () => {} }) {
  const token = crypto.randomBytes(24).toString('base64url');
  let port = 0; let finished = false; let resolveDone; let timer = null;
  const done = new Promise((r) => { resolveDone = r; });
  const allResults = [];
  // S24 review (4, 5): one submission at a time (reserved before anything is checked, so two posts with the token can
  // never both write); the form's expiry aborts a pending check and is re-checked before every write
  let busy = null; // the submission in flight (a promise), or null
  const expiry = new AbortController();
  const hostOk = (h) => h === `127.0.0.1:${port}` || h === `localhost:${port}`;
  const originOk = (o) => o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}`;
  const send = (res, code, html, extra = {}) => {
    res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': REFERRER_POLICY, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", ...extra });
    res.end(html);
  };
  const finish = (reason) => {
    if (finished) return; finished = true; clearTimeout(timer);
    expiry.abort();
    // a write already running is let finish (a keychain write cannot be taken back half way) and reported as it ended;
    // the result is built after it and never changes afterwards
    Promise.resolve(busy).catch(() => {}).then(() => {
      setTimeout(() => { server.close(); server.closeAllConnections?.(); }, 300).unref?.();
      resolveDone(Object.freeze({ reason, results: Object.freeze(allResults.map((r) => Object.freeze({ ...r }))) }));
    });
  };
  /** One submission: each key checked, then written only while the form is still open. */
  async function submit(form) {
    const results = [];
    const expired = (p, key) => results.push({ provider: p, saved: false, status: 'expired', note: 'the form expired before it was saved', ...(key ? { last4: last4(key) } : {}) });
    for (const p of PROVIDER_IDS) {
      const key = (form.get(p) || '').trim();
      if (!key) continue;
      if (finished) { expired(p, key); continue; }
      const bad = keyShapeError(p, key);
      if (bad) { results.push({ provider: p, saved: false, status: 'not a key', note: bad }); continue; }
      const v = await verify(p, key, { signal: expiry.signal });
      if (finished) { expired(p, key); continue; } // expired while it was checked: nothing is written
      if (v.status === 'invalid') { results.push({ provider: p, saved: false, status: 'invalid', last4: last4(key), note: 'the provider refused it; not saved' }); continue; }
      if (v.status === 'wrong provider') { results.push({ provider: p, saved: false, status: 'not a key', note: v.note }); continue; }
      try { await save(p, key); results.push({ provider: p, saved: true, status: v.status, ...(v.note ? { note: v.note } : {}), last4: last4(key) }); } catch (e) { results.push({ provider: p, saved: false, status: 'error', note: String(e.message || 'not stored').slice(0, 200), last4: last4(key) }); }
    }
    for (const r of results) { allResults.push(r); log(r); }
    return results;
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!hostOk(req.headers.host)) return send(res, 403, refusedPage('Wrong host.'));
      const origin = req.headers.origin;
      if (origin !== undefined && !originOk(origin)) return send(res, 403, refusedPage('Wrong origin.'));
      const site = req.headers['sec-fetch-site'];
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      if (req.method === 'GET' && url.pathname === '/keys') {
        if (site && !['none', 'same-origin'].includes(site)) return send(res, 403, refusedPage('Open the link directly.'));
        if (finished || !sameToken(url.searchParams.get('t'), token)) return send(res, 403, refusedPage('The link has expired or its token is wrong.'));
        return send(res, 200, formPage({ token, status: status() }));
      }
      if (req.method === 'POST' && url.pathname === '/keys/save') {
        if (!originOk(origin)) return send(res, 403, refusedPage('A save must come from this page.'));
        if (site && site !== 'same-origin') return send(res, 403, refusedPage('A save must come from this page.'));
        if (!/^application\/x-www-form-urlencoded\b/i.test(req.headers['content-type'] || '')) return send(res, 415, refusedPage('Unexpected form encoding.'));
        let size = 0; const chunks = [];
        for await (const c of req) { size += c.length; if (size > MAX_BODY) return send(res, 413, refusedPage('Too much data.')); chunks.push(c); }
        const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        if (finished || !sameToken(form.get('t'), token)) return send(res, 403, refusedPage('The link has expired or its token is wrong.'));
        // the reservation: taken synchronously, right after the token check, before any key is checked or written
        if (busy) return send(res, 409, refusedPage('A save with this link is already running. Wait for its answer in the other tab.'));
        const run = submit(form);
        busy = run;
        let results;
        try { results = await run; } catch (e) { busy = null; throw e; }
        if (finished) return send(res, 410, page('Conn Live: link expired', `<h1>This form expired</h1>${results.length ? resultsList(results) : ''}<p class="muted">Run <code>conn-live keys</code> again for a new one.</p>`));
        if (results.some((r) => r.saved) && results.every((r) => r.saved)) { send(res, 200, donePage(results)); return finish('saved'); } // the token is spent: busy stays set
        busy = null; // a retryable outcome (nothing entered, a key refused or not stored): the link takes another try
        if (!results.length) return send(res, 200, formPage({ token, status: status(), message: 'Nothing was entered.' }));
        return send(res, 200, formPage({ token, status: status(), results, message: 'Fix the keys marked "not saved" and save again.' }));
      }
      return send(res, 404, refusedPage('Not found.'));
    } catch {
      try { send(res, 500, refusedPage('Something went wrong; nothing was shown or logged.')); } catch { /* closed */ }
    }
  });
  server.headersTimeout = 20_000; server.requestTimeout = 60_000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  port = server.address().port;
  timer = setTimeout(() => finish('timeout'), timeoutMs); timer.unref?.();
  const url = `http://127.0.0.1:${port}/keys?t=${token}`;
  if (open) { try { open(url); } catch { /* the link is printed too */ } }
  return { url, port, token, done, close: () => finish('closed') };
}
