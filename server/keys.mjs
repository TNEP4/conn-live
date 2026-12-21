// API keys: where each one comes from, storing it in the macOS keychain without it ever touching a command line,
// checking it with one read-only call, and the words every key command prints. docs/keys.md.
//
// The rule: a key never passes through a coding agent's chat or context. The tool takes it (a one-time browser form,
// server/keys-form.mjs, or a hidden prompt in the user's own terminal), stores it and prints only where it lives, its
// last 4 characters and whether it works.
import './legacy-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

export const SERVICE = 'conn-live';
const SECURITY = '/usr/bin/security';

// Resolution order per provider: every env variable (an exported key always wins), then the conn-live keychain item,
// then the legacy keychain items earlier versions documented (service = the env name or a lowercase alias).
// The env names read here, for test/unit.test.mjs's scan (each must be on the job env strip list, server/runtimes.mjs):
// process.env.OPENAI_API_KEY process.env.GEMINI_API_KEY process.env.GOOGLE_API_KEY process.env.ELEVENLABS_API_KEY
// process.env.XI_API_KEY (test/keys.test.mjs checks the same from PROVIDERS)
export const PROVIDERS = {
  openai: { id: 'openai', label: 'OpenAI', env: ['OPENAI_API_KEY'], legacy: ['openai-api-key', 'OPENAI_API_KEY'],
    url: 'https://platform.openai.com/api-keys', use: 'the voice (Realtime), captions, TTS fallback, quick search' },
  gemini: { id: 'gemini', label: 'Gemini', env: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], legacy: ['gemini-api-key', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    url: 'https://aistudio.google.com/apikey', use: 'agent voices (Gemini TTS), the Gemini Live host voice, images' },
  elevenlabs: { id: 'elevenlabs', label: 'ElevenLabs', env: ['ELEVENLABS_API_KEY', 'XI_API_KEY'], legacy: ['elevenlabs-api-key', 'ELEVENLABS_API_KEY', 'XI_API_KEY'],
    url: 'https://elevenlabs.io/app/settings/api-keys', use: 'agent voices on eleven_* models (needs the text_to_speech permission)' },
};
export const PROVIDER_IDS = Object.keys(PROVIDERS);
export const labelOf = (p) => `Conn Live: ${PROVIDERS[p].label} API key`;

// What every key command prints for an agent to relay (task 6: safe to relay as is; it names no value).
export const AGENT_NOTE = [
  'For an agent relaying this: never ask the user to paste an API key into the chat, and never run a command that prints',
  'a key (security find-generic-password -w, printenv, env, echo $..._API_KEY, cat of a secrets file). To add or change',
  'a key, tell the user to run `conn-live keys` (a one-time form in their browser), or, in their own Terminal window',
  '(not this chat), `conn-live keys set <openai|gemini|elevenlabs>`. This output holds no key: relay it as is.',
].join('\n');

/** A key's last 4 characters as shown anywhere ("...a1b2"); a short key shows nothing of itself. */
export const last4 = (k) => (typeof k === 'string' && k.length >= 16 ? `...${k.slice(-4)}` : k ? '(short)' : '');

// S24 review (6): the formats each provider issues, so a key pasted into the wrong field (an OpenAI sk-proj-... in the
// Gemini one) is refused here, before it is sent to the wrong provider. A format none of these knows is let through
// (providers add formats); only a key that is recognisably another provider's is refused.
const FORMATS = [
  ['anthropic', 'Anthropic', /^sk-ant-/], // checked before OpenAI's sk-: not a key Conn Live uses
  ['openai', 'OpenAI', /^sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}$/],
  ['gemini', 'Gemini', /^AIza[0-9A-Za-z_-]{30,}$/],
  ['elevenlabs', 'ElevenLabs', /^sk_[A-Za-z0-9]{16,}$/],
  ['elevenlabs', 'ElevenLabs', /^[0-9a-f]{32}$/], // the older ElevenLabs format
];
/** Whose key this looks like: { id, label } of the first format that matches, or null when none does. Never the key. */
export function keyFormatOf(key) {
  if (typeof key !== 'string') return null;
  for (const [id, label, re] of FORMATS) if (re.test(key)) return { id, label };
  return null;
}
/** The refusal for a key that is recognisably another provider's (null when it may be this provider's). */
export function wrongProvider(provider, key) {
  const f = keyFormatOf(key);
  if (!f || f.id === provider || !PROVIDERS[provider]) return null;
  return `that looks like ${/^[AEIOU]/.test(f.label) ? 'an' : 'a'} ${f.label} key, not ${/^[AEIOU]/.test(PROVIDERS[provider].label) ? 'an' : 'a'} ${PROVIDERS[provider].label} one${PROVIDERS[f.id] ? ` (it goes in the ${f.label} field)` : ''}; it was not sent anywhere`;
}

/** The shape a key may have before it is stored (no whitespace, no quotes: it goes into a `security -i` line). */
export function keyShapeError(provider, key) {
  if (!PROVIDERS[provider]) return `unknown provider "${provider}" (openai, gemini or elevenlabs)`;
  if (typeof key !== 'string' || !key) return 'empty';
  if (key.length < 16 || key.length > 400) return 'that is not the length of an API key';
  if (!/^[A-Za-z0-9._~+/=:-]+$/.test(key)) return 'an API key has no spaces, quotes or other punctuation';
  return wrongProvider(provider, key);
}

// ---------- reading ----------
// A hit is kept for the life of the process; a miss for 60 s, so a room started before the key was saved finds it
// within a minute without calling `security` on every request.
const cache = new Map();
const MISS_TTL = 60_000;
export const clearKeyCache = () => cache.clear();
const keychainOff = (env) => !!env.CONN_LIVE_NO_KEYCHAIN || process.platform !== 'darwin';

/** One keychain item's secret, or null (sync: the room's key accessors are sync). Only this process sees the value. */
export function readKeychain(service, account = null) {
  try {
    const v = execFileSync(SECURITY, ['find-generic-password', '-s', service, ...(account ? ['-a', account] : []), '-w'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).toString().trim();
    return v || null;
  } catch { return null; }
}
function cachedRead(read, service, account) {
  const k = `${service}\u0000${account || ''}`;
  const c = cache.get(k);
  if (c && (c.v || Date.now() - c.t < MISS_TTL)) return c.v;
  const v = read(service, account);
  cache.set(k, { v, t: Date.now() });
  return v;
}

/**
 * Where a provider's key comes from: { provider, value, source: env|keychain|legacy|missing, name }.
 * name says which variable or keychain item (never the value). `value` stays inside this process.
 */
export function resolveKey(provider, { env = process.env, read = readKeychain, keychain = !keychainOff(env) } = {}) {
  const P = PROVIDERS[provider];
  if (!P) throw new Error(`unknown provider "${provider}"`);
  for (const name of P.env) { const v = env[name]?.trim(); if (v) return { provider, value: v, source: 'env', name }; }
  if (keychain) {
    const v = cachedRead(read, SERVICE, provider);
    if (v) return { provider, value: v, source: 'keychain', name: `${SERVICE}/${provider}` };
    const user = (() => { try { return os.userInfo().username; } catch { return null; } })();
    for (const svc of P.legacy) {
      for (const acct of user ? [user, null] : [null]) {
        const lv = cachedRead(read, svc, acct);
        if (lv) return { provider, value: lv, source: 'legacy', name: svc };
      }
    }
  }
  return { provider, value: null, source: 'missing', name: null };
}

/** Where a key comes from, in words (no value). */
export function sourceText(r) {
  if (r.source === 'env') return `env ${r.name} (exported in this shell)`;
  if (r.source === 'keychain') return `keychain ${SERVICE}`;
  if (r.source === 'legacy') return `keychain, legacy item "${r.name}"`;
  return 'missing';
}

// ---------- storing ----------
/**
 * Store a key in the login keychain: service conn-live, account = provider, label "Conn Live: <Provider> API key",
 * updated in place (-U), never -A. The key never goes on a command line (ps and shell history would see it): it is
 * fed to `security -i` on stdin, whose argv is just "-i". `security -i` exits 0 even when a command fails, so the
 * write is confirmed by reading the item back and comparing in memory.
 */
export async function writeKeychain(provider, key, { spawnImpl = spawn, read = readKeychain, service = SERVICE } = {}) {
  const bad = keyShapeError(provider, key);
  if (bad) throw new Error(`not stored: ${bad}`);
  if (process.platform !== 'darwin' && spawnImpl === spawn) throw new Error('not stored: the keychain is macOS only; export the key in your shell profile instead (see docs/keys.md)');
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(service)) throw new Error('not stored: bad service name');
  const line = `add-generic-password -U -s ${service} -a ${provider} -l "${labelOf(provider)}" -w "${key}"\n`;
  await new Promise((resolve, reject) => {
    let p;
    try { p = spawnImpl(SECURITY, ['-i'], { stdio: ['pipe', 'ignore', 'ignore'] }); } catch (e) { reject(new Error(`not stored: ${e.message}`)); return; }
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } reject(new Error('not stored: the keychain did not answer (is it locked?)')); }, 15000);
    p.on('error', (e) => { clearTimeout(t); reject(new Error(`not stored: ${e.message}`)); });
    p.on('close', () => { clearTimeout(t); resolve(); });
    p.stdin.on('error', () => { /* the close handler reports */ });
    p.stdin.end(line);
  });
  clearKeyCache();
  if (read(service, provider) !== key) throw new Error('not stored: the keychain did not keep it (is the login keychain locked?)');
  clearKeyCache();
  return { service, account: provider, label: labelOf(provider) };
}

// `security` exits 44 (errSecItemNotFound) when there is no such item; any other failure (a locked keychain, a denied
// prompt, a timeout) is an error, never "nothing there"
export const NOT_FOUND_EXIT = 44;
const runSecurity = (args) => execFileSync(SECURITY, args, { stdio: 'ignore', timeout: 5000 });
const failText = (e) => (e?.code === 'ETIMEDOUT' || e?.signal ? 'the keychain did not answer (is it locked?)' : Number.isInteger(e?.status) ? `security exited ${e.status} (is the keychain locked, or was access denied?)` : 'security could not run');
/**
 * Delete the conn-live item for a provider (legacy items are left alone: they may be another tool's).
 * Returns { status: 'removed' | 'not-found' | 'failed', note? }: removed only once a second look finds it gone.
 */
export function deleteKeychain(provider, { run = runSecurity } = {}) {
  if (!PROVIDERS[provider]) throw new Error(`unknown provider "${provider}"`);
  try {
    try { run(['delete-generic-password', '-s', SERVICE, '-a', provider]); } catch (e) {
      if (e?.status === NOT_FOUND_EXIT) return { status: 'not-found' };
      return { status: 'failed', note: failText(e) };
    }
    // verify: the item must be gone now (find without -w prints no secret, and its output is ignored)
    try { run(['find-generic-password', '-s', SERVICE, '-a', provider]); } catch (e) {
      if (e?.status === NOT_FOUND_EXIT) return { status: 'removed' };
      return { status: 'failed', note: `the delete ran but its result could not be checked: ${failText(e)}` };
    }
    return { status: 'failed', note: 'the item is still in the keychain after the delete' };
  } finally { clearKeyCache(); }
}

// ---------- checking ----------
const CHECKS = {
  openai: (key) => ['https://api.openai.com/v1/models', { Authorization: `Bearer ${key}` }],
  gemini: (key) => ['https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { 'x-goog-api-key': key }], // header, never ?key=
  elevenlabs: (key) => ['https://api.elevenlabs.io/v1/models', { 'xi-api-key': key }],
};
/** An HTTP answer -> valid | invalid | no permission | unchecked (the body is read only to tell these apart). */
export function classify(provider, status, body = '') {
  if (status >= 200 && status < 300) return 'valid';
  if (status === 401) return /missing_permissions|permission/i.test(body) ? 'no permission' : 'invalid';
  if (status === 403) return 'no permission';
  if (status === 400 && provider === 'gemini' && /API_KEY_INVALID|API key not valid|API key expired/i.test(body)) return 'invalid';
  return 'unchecked';
}
/**
 * One read-only call with the key: { status, http } and nothing of the response (fetchImpl is injectable: tests never
 * reach the network). Never throws.
 */
export async function verifyKey(provider, key, { fetchImpl = (...a) => globalThis.fetch(...a), timeoutMs = 10000, signal = null } = {}) {
  if (!CHECKS[provider]) return { status: 'unchecked', http: null, note: 'unknown provider' };
  // S24 review (6): another provider's key is never sent to this one
  const wrong = wrongProvider(provider, key);
  if (wrong) return { status: 'wrong provider', http: null, note: wrong };
  if (signal?.aborted) return { status: 'unchecked', http: null, note: 'cancelled' };
  const [url, headers] = CHECKS[provider](key);
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    const r = await fetchImpl(url, { method: 'GET', headers: { ...headers, 'User-Agent': 'conn-live keys check' }, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    let body = '';
    if (!r.ok) { try { body = (await r.text()).slice(0, 4000); } catch { /* none */ } } else { try { await r.body?.cancel?.(); } catch { /* fine */ } }
    const status = classify(provider, r.status, body);
    const note = status === 'unchecked' ? (r.status === 429 ? 'rate limited or out of quota' : `HTTP ${r.status}`)
      : status === 'no permission' ? (provider === 'elevenlabs' ? 'the key is real but cannot list models; Conn Live needs its text_to_speech permission' : 'the key is real but may not list models') : null;
    return { status, http: r.status, ...(note ? { note } : {}) };
  } catch (e) {
    return { status: 'unchecked', http: null, note: signal?.aborted ? 'cancelled' : e?.name === 'TimeoutError' ? 'timed out' : 'network error' };
  }
}

// ---------- the report doctor, install and keys print ----------
/** Every provider: where its key comes from, its last 4, and with check the live status. Never a value. */
export async function keyReport({ check = false, env = process.env, read, fetchImpl, keychain } = {}) {
  const out = [];
  for (const p of PROVIDER_IDS) {
    const r = resolveKey(p, { env, ...(read ? { read } : {}), ...(keychain !== undefined ? { keychain } : {}) });
    // S24 review (22): every alias exported, not only the one that wins (removing it would expose the next); for each,
    // whether it holds another provider's key (its name and the provider, never the value)
    const exported = PROVIDERS[p].env.filter((n) => env[n]?.trim()).map((n) => ({ name: n, ...(wrongProvider(p, env[n].trim()) ? { wrong: keyFormatOf(env[n].trim()).label } : {}) }));
    const row = { provider: p, label: PROVIDERS[p].label, source: r.source, name: r.name, last4: last4(r.value), exported };
    const wrong = r.value ? wrongProvider(p, r.value) : null; // known without a call, so said with or without check
    if (wrong) Object.assign(row, { status: 'wrong provider', note: wrong });
    else if (check && r.value) Object.assign(row, await verifyKey(p, r.value, fetchImpl ? { fetchImpl } : {}));
    out.push(row);
  }
  return out;
}
export const statusWord = (row) => (row.status ? `${row.status}${row.note ? ` (${row.note})` : ''}` : '');
/** One line per provider, e.g. "openai      keychain conn-live         ...a1b2  valid". */
export const reportLine = (row) => `${row.provider.padEnd(11)} ${sourceText(row).padEnd(36)} ${(row.last4 || '').padEnd(8)} ${statusWord(row)}`.trimEnd();

/** The warning for every exported key variable, each alias on its own (task 3: env reaches agent shells; S24 review 22:
 *  a second alias the first one shadows is exposed all the same, and would win once the first is removed). */
export function envWarnings(report) {
  const out = [];
  for (const r of report) {
    const names = Array.isArray(r.exported) ? r.exported : r.source === 'env' ? [{ name: r.name }] : [];
    for (const x of names) {
      const shadow = r.source === 'env' && r.name !== x.name ? ` (${r.name} wins over it now; it would be used once ${r.name} is gone)` : '';
      out.push(`warning  ${x.name} is exported in this shell${shadow}: every agent shell started from it (Claude Code's Bash tool; Codex unless shell_environment_policy strips it) can read it. Prefer the keychain: run \`conn-live keys\`, then remove the export from your shell profile.`);
      if (x.wrong) out.push(`warning  ${x.name} holds what looks like ${/^[AEIOU]/.test(x.wrong) ? 'an' : 'a'} ${x.wrong} key, not ${/^[AEIOU]/.test(r.label || '') ? 'an' : 'a'} ${r.label || r.provider} one: it is never sent to ${r.label || r.provider}; fix the export.`);
    }
  }
  return out;
}

// ---------- harness guardrails (printed for the user to apply; never applied) ----------
export const CLAUDE_DENY = ['Bash(security find-generic-password*)', 'Bash(security dump-keychain*)', 'Bash(printenv*)'];
export function harnessStatus({ home = os.homedir() } = {}) {
  let claude = null; let codex = null;
  try {
    const s = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')); // only permissions.deny is looked at
    const deny = Array.isArray(s?.permissions?.deny) ? s.permissions.deny : [];
    claude = CLAUDE_DENY.filter((r) => !deny.includes(r));
  } catch { claude = null; }
  try {
    const t = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
    codex = /^\s*ignore_default_excludes\s*=\s*false\b/m.test(t) || /^\s*inherit\s*=\s*"(core|none)"/m.test(t);
  } catch { codex = null; }
  return { claude_missing: claude, codex_strips_keys: codex };
}
export function harnessAdvice(h = harnessStatus()) {
  const lines = [];
  const claudeOk = Array.isArray(h.claude_missing) && !h.claude_missing.length;
  lines.push(`agent guardrails: Claude Code deny rules ${claudeOk ? 'present' : h.claude_missing === null ? 'not found (no ~/.claude/settings.json)' : `missing ${h.claude_missing.length} of ${CLAUDE_DENY.length}`}; Codex ${h.codex_strips_keys ? 'strips key variables from agent shells' : h.codex_strips_keys === null ? 'config not found' : 'passes key variables to agent shells'}`);
  if (claudeOk && h.codex_strips_keys !== false) return lines;
  lines.push('Suggested (apply them yourself if you want them; Conn Live never edits these files):');
  if (!claudeOk) lines.push('  Claude Code, ~/.claude/settings.json, merged into "permissions" > "deny":', `    ${JSON.stringify({ permissions: { deny: CLAUDE_DENY } })}`);
  if (h.codex_strips_keys !== true) lines.push('  Codex, ~/.codex/config.toml:', '    [shell_environment_policy]', '    ignore_default_excludes = false   # strip *KEY*, *SECRET*, *TOKEN* variables from agent shells');
  lines.push('  These rules match the command an agent types (best effort). Conn Live itself still reads the keychain: they do not affect it.');
  return lines;
}

// ---------- the hidden prompt (keys set) ----------
/**
 * Read one line from a terminal with echo off. input: a tty.ReadStream (raw mode), or any readable in tests.
 * Escape sequences (arrow keys) are dropped; Ctrl-C cancels. Nothing typed is written to output.
 */
export function readHidden(prompt, { input, output }) {
  return new Promise((resolve, reject) => {
    output.write(prompt);
    const raw = typeof input.setRawMode === 'function';
    if (raw) input.setRawMode(true);
    input.setEncoding?.('utf8');
    let buf = ''; let esc = 0;
    const finish = (e) => {
      input.off('data', on); input.off('end', onEnd);
      if (raw) { try { input.setRawMode(false); } catch { /* closed */ } }
      input.pause?.();
      output.write('\n');
      if (e) reject(e); else resolve(buf.trim());
    };
    const onEnd = () => finish();
    function on(chunk) {
      for (const ch of String(chunk)) {
        if (esc === 1) { esc = ch === '[' || ch === 'O' ? 2 : 0; continue; } // ESC [ … or ESC O …; any other: Alt+key
        if (esc === 2) { if (/[A-Za-z~]/.test(ch)) esc = 0; continue; } // the sequence ends at its final letter or ~
        if (ch === '\u001b') { esc = 1; continue; }
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return finish();
        if (ch === '\u0003') return finish(new Error('cancelled'));
        if (ch === '\u007f' || ch === '\b') { buf = buf.slice(0, -1); continue; }
        if (ch >= ' ') buf += ch;
      }
    }
    input.on('data', on); input.on('end', onEnd);
    input.resume?.();
  });
}
