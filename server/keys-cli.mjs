// `conn-live keys [status|check|set|remove|migrate]`: the CLI side of docs/keys.md. Everything it prints is safe for an
// agent to relay: where each key lives, its last 4 characters, whether it works; never a value.
import fs from 'node:fs';
import tty from 'node:tty';
import { spawn } from 'node:child_process';
import { PROVIDERS, PROVIDER_IDS, AGENT_NOTE, resolveKey, keyReport, reportLine, envWarnings, verifyKey, writeKeychain, deleteKeychain,
  readHidden, keyShapeError, last4, readKeychain } from './keys.mjs';
import { startKeysForm } from './keys-form.mjs';

const USAGE = 'usage: conn-live keys [status [--check] | check | set <openai|gemini|elevenlabs> | remove <provider> | migrate] [--no-open] [--timeout <minutes>]';

/** The user's own terminal, opened directly (never stdin: a pipe or an agent's shell has none). */
export function openTty() {
  const fd = fs.openSync('/dev/tty', 'r+');
  const input = new tty.ReadStream(fd);
  if (!input.isTTY) { input.destroy(); throw new Error('not a terminal'); }
  const output = new tty.WriteStream(fs.openSync('/dev/tty', 'w'));
  return { input, output, close: () => { try { input.destroy(); } catch { /* closed */ } try { output.destroy(); } catch { /* closed */ } } };
}

/**
 * Run a keys subcommand; returns the exit code. deps (tests): env, read, spawnImpl, fetchImpl, openTty, open, platform,
 * startForm, timeoutMs, out, err.
 */
export async function keysCommand(pos = [], fl = {}, deps = {}) {
  const out = deps.out || ((s) => console.log(s));
  const err = deps.err || ((s) => console.error(s));
  const env = deps.env || process.env;
  const platform = deps.platform || process.platform;
  const read = deps.read || readKeychain;
  const kc = { ...(deps.spawnImpl ? { spawnImpl: deps.spawnImpl } : {}), read };
  const vf = deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {};
  const resolveOpts = { env, read, ...(platform !== 'darwin' ? { keychain: false } : {}) };
  const report = async (check) => keyReport({ check, env, read, ...vf, ...(platform !== 'darwin' ? { keychain: false } : {}) });
  const sub = pos[0] || 'form';

  // a key typed on the command line is already exposed (shell history, the process list): refuse it and say so
  const WORDS = new Set(['form', 'status', 'check', 'set', 'remove', 'migrate', ...PROVIDER_IDS]);
  const argvKey = ['key', 'value', 'secret', 'password', ...PROVIDER_IDS].some((k) => fl[k] !== undefined && fl[k] !== true)
    || (sub === 'set' || sub === 'remove' ? pos.length > 2 : false) || pos.some((x) => !WORDS.has(x) && String(x).length >= 16);
  if (argvKey) {
    err('Refused: a key never goes on the command line (it lands in your shell history and in the process list). Nothing was stored or printed.');
    err('If that was a real key, rotate it at the provider, then run `conn-live keys` (a browser form) or, in your own Terminal window, `conn-live keys set <provider>` and type it at the hidden prompt.');
    err(AGENT_NOTE);
    return 2;
  }

  if (sub === 'status' || sub === 'check') {
    const rows = await report(sub === 'check' || !!fl.check);
    for (const r of rows) out(reportLine(r));
    for (const w of envWarnings(rows)) out(w);
    if (rows.some((r) => r.source === 'missing')) out('Missing keys: run `conn-live keys` to add them in a one-time browser form.');
    if (rows.some((r) => r.source === 'legacy')) out('Keys in legacy keychain items work as they are; `conn-live keys migrate` copies them to the conn-live items.');
    out(AGENT_NOTE);
    return 0;
  }

  if (platform !== 'darwin') {
    err('The keys form and `keys set` store keys in the macOS keychain, which this system does not have. Export them in your own shell profile instead (OPENAI_API_KEY, GEMINI_API_KEY, ELEVENLABS_API_KEY); docs/keys.md explains what that exposes to agent shells.');
    err(AGENT_NOTE);
    return 1;
  }

  if (sub === 'set') {
    const p = pos[1];
    if (!PROVIDERS[p]) { err(`usage: conn-live keys set <${PROVIDER_IDS.join('|')}>`); return 2; }
    let t;
    try { t = (deps.openTty || openTty)(); } catch {
      err('No terminal here (an agent\'s shell has none). Open your own Terminal window, not this chat, and run:');
      err(`  conn-live keys set ${p}`);
      err('or run `conn-live keys` for the browser form.');
      err(AGENT_NOTE);
      return 1;
    }
    let key;
    try {
      t.output.write(`Paste your ${PROVIDERS[p].label} API key (${PROVIDERS[p].url}). Nothing is shown while you type or paste.\n`);
      key = await readHidden(`${PROVIDERS[p].label} key: `, { input: t.input, output: t.output });
    } catch { t.close(); err('Cancelled; nothing stored.'); return 1; }
    t.close();
    if (!key) { err('Nothing entered; nothing stored.'); return 1; }
    const bad = keyShapeError(p, key);
    if (bad) { err(`Not stored: ${bad}.`); return 1; }
    const v = await verifyKey(p, key, vf);
    if (v.status === 'invalid') { out(`${p.padEnd(11)} not saved: ${PROVIDERS[p].label} refused the key ${last4(key)} (invalid). Check you copied all of it.`); out(AGENT_NOTE); return 1; }
    try { await writeKeychain(p, key, kc); } catch (e) { err(`${p}: ${e.message}`); return 1; }
    out(`${p.padEnd(11)} saved to the keychain (conn-live), ${last4(key)}, ${v.status}${v.note ? ` (${v.note})` : ''}`);
    // S24 review (22): every exported alias, not only the one that wins
    for (const n of PROVIDERS[p].env) if (env[n]?.trim()) out(`warning  ${n} is exported in this shell and wins over the keychain: remove the export from your shell profile.`);
    out(AGENT_NOTE);
    return 0;
  }

  if (sub === 'remove') {
    const p = pos[1];
    if (!PROVIDERS[p]) { err(`usage: conn-live keys remove <${PROVIDER_IDS.join('|')}>`); return 2; }
    // S24 review (7): not found (security exit 44) is not a failure; a locked keychain, a denial or a timeout is, and
    // "removed" is said only once a second look finds the item gone
    const d = deleteKeychain(p, deps.deleteRun ? { run: deps.deleteRun } : {});
    if (d.status === 'failed') {
      err(`${p.padEnd(11)} could not remove the conn-live keychain item: ${d.note}. Unlock the login keychain (Keychain Access) and run it again.`);
      out(AGENT_NOTE);
      return 1;
    }
    out(d.status === 'removed' ? `${p.padEnd(11)} removed the conn-live keychain item` : `${p.padEnd(11)} no conn-live keychain item to remove`);
    const r = resolveKey(p, resolveOpts);
    if (r.source === 'keychain') { err(`${p.padEnd(11)} the conn-live keychain item is still there`); out(AGENT_NOTE); return 1; }
    if (r.source !== 'missing') out(`${p.padEnd(11)} still found: ${r.source === 'env' ? `env ${r.name}` : `legacy keychain item "${r.name}"`} (Conn Live never deletes those; remove it yourself if you mean to)`);
    out(AGENT_NOTE);
    return 0;
  }

  if (sub === 'migrate') {
    let n = 0;
    for (const p of PROVIDER_IDS) {
      const r = resolveKey(p, { ...resolveOpts, env: {} });
      if (r.source !== 'legacy') { out(`${p.padEnd(11)} ${r.source === 'keychain' ? 'already in conn-live' : 'no legacy item'}`); continue; }
      try { await writeKeychain(p, r.value, kc); n++; out(`${p.padEnd(11)} copied legacy item "${r.name}" to conn-live, ${last4(r.value)} (the legacy item is left as is)`); } catch (e) { err(`${p}: ${e.message}`); }
    }
    out(`${n} key${n === 1 ? '' : 's'} copied.`);
    out(AGENT_NOTE);
    return 0;
  }

  if (sub !== 'form') { err(USAGE); return 2; }

  // the form (the default)
  const before = await report(false);
  for (const r of before) out(reportLine(r));
  const timeoutMs = deps.timeoutMs ?? (Number(fl.timeout) > 0 ? Number(fl.timeout) * 60_000 : 10 * 60_000);
  const openUrl = fl['no-open'] ? null : (deps.open || ((url) => spawn('open', [url], { stdio: 'ignore', detached: true }).unref()));
  const form = await (deps.startForm || startKeysForm)({
    status: () => PROVIDER_IDS.map((p) => { const r = resolveKey(p, resolveOpts); return { provider: p, source: r.source, name: r.name, last4: last4(r.value) }; }),
    verify: (p, key, { signal } = {}) => verifyKey(p, key, { ...vf, ...(signal ? { signal } : {}) }), // signal: the form expired
    save: (p, key) => writeKeychain(p, key, kc),
    open: openUrl,
    timeoutMs,
  });
  out(`\nA one-time key form is ${openUrl ? 'open in your browser' : 'ready'}: ${form.url}`);
  out('Enter the keys there, in the browser. Only this machine can reach it; it shows no key back and closes once they are saved');
  out(`(or in ${Math.round(timeoutMs / 60_000)} minutes). Fallback without a browser, in your own Terminal window: conn-live keys set <openai|gemini|elevenlabs>`);
  out(AGENT_NOTE);
  const res = await form.done;
  for (const r of res.results) out(`${r.provider.padEnd(11)} ${r.saved ? 'saved' : 'not saved'}  ${r.last4 || ''}  ${r.status}${r.note ? ` (${r.note})` : ''}`);
  if (res.reason !== 'saved') out(res.results.some((r) => r.saved) ? 'The form closed; the keys marked saved are stored.' : 'The form closed without saving a key. Run `conn-live keys` again when ready.');
  const after = await report(false);
  for (const w of envWarnings(after)) out(w);
  return res.results.some((r) => r.saved) ? 0 : 1;
}
