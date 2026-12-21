// The tool was called fermi-live before its first public release. Environment variables under the old prefix
// (FERMI_LIVE_*) still work: each is copied to its CONN_LIVE_* name when that name is unset. Every module that reads a
// CONN_LIVE_* variable imports this first, so the copy happens before any read (the import is idempotent).
const OLD = 'FERMI_LIVE_';
for (const [k, v] of Object.entries(process.env)) {
  if (!k.startsWith(OLD)) continue;
  const name = `CONN_LIVE_${k.slice(OLD.length)}`;
  if (process.env[name] === undefined) process.env[name] = v;
}
