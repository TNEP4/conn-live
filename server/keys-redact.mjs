// Redaction for anything the room writes down (events.jsonl, feed.log, the SSE stream, chat.md, usage telemetry built
// from them): a key-shaped string becomes "[redacted]" before it is logged. docs/keys.md. No imports: the bus loads this.

// Provider key shapes. The look-behind keeps a word that merely ends in "sk" ("task-…", "desk_…") out of it.
const SHAPES = [
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}/g, // OpenAI (sk-…, sk-proj-…, sk-svcacct-…), Anthropic (sk-ant-…)
  /(?<![A-Za-z0-9_-])sk_[A-Za-z0-9]{16,}/g, // ElevenLabs (sk_…), Stripe-style secrets
  /(?<![A-Za-z0-9_-])xi-[A-Za-z0-9_-]{16,}/g, // xi- style tokens
  /AIza[0-9A-Za-z_-]{30,}/g, // Google / Gemini
];
// The names a secret goes by, as a header, a variable or a field: Authorization, x-goog-api-key, xi-api-key, api_key,
// OPENAI_API_KEY, APP_TOKEN, CLIENT_SECRET, password.
const NAME = String.raw`(?:proxy-authorization|authorization|x-goog-api-key|xi-api-key|x-api-key|api[_-]?key|passw(?:or)?d|client[_-]?secret|secret|[A-Za-z0-9_]*(?:API_KEY|_SECRET|_TOKEN))`;
// A secret after such a name, in every written form: NAME=value, NAME: value, NAME="value", "NAME":"value",
// NAME = 'value', Authorization: Bearer <t>. The value is replaced, the name is kept. (S24 review 3: values from 16
// characters, the shortest key the key form accepts; looksSecret keeps ordinary words out.)
const NAMED = new RegExp(String.raw`(?<![A-Za-z0-9_-])(["']?${NAME}["']?\s*[:=]\s*["']?(?:Bearer\s+|Basic\s+|Token\s+)?)([A-Za-z0-9._~+/=-]{16,})`, 'gi');
const FIELD = new RegExp(`^${NAME}$`, 'i');
const QUICK = /sk-|sk_|xi-|AIza|authorization|api-key|api_key|apikey|secret|_TOKEN|passw/i;

/**
 * Whether a value after a credential's name is a secret rather than a word: 16+ characters, and not only letters in
 * words ("your-api-key-goes-here", "required_for_every_request"); a single run of letters counts from 32 characters.
 */
export function looksSecret(v) {
  const s = String(v ?? '');
  if (s.length < 16) return false;
  const parts = s.split(/[-_.~+/=]+/).filter(Boolean);
  if (parts.every((p) => /^[A-Za-z]+$/.test(p))) return parts.length === 1 && s.length >= 32;
  return true;
}

/** A string with every key-shaped token replaced by "[redacted]" (cheap when there is nothing to redact). */
export function redactSecrets(s) {
  const str = String(s ?? '');
  if (!QUICK.test(str)) return str;
  let out = str.replace(NAMED, (m, name, val) => (looksSecret(val) ? `${name}[redacted]` : m));
  for (const re of SHAPES) out = out.replace(re, '[redacted]');
  return out;
}

// a credential field's value: its scheme kept ("Bearer [redacted]"), the rest replaced when it is more than a word
function redactField(v) {
  const m = /^(\s*(?:Bearer|Basic|Token)\s+)?(\S+)\s*$/i.exec(v);
  if (!m) return redactSecrets(v);
  return m[2].length >= 8 && !/^\[redacted\]$/.test(m[2]) ? `${m[1] || ''}[redacted]` : redactSecrets(v);
}

/**
 * The same for a JSON-able value (an event's data): every string inside it redacted on its own (never the serialized
 * JSON, whose escaped quotes hid NAME="value"), and a credential field's string value replaced whole. Returned
 * unchanged (the same object) when nothing matched; only the changed branches are copied.
 */
export function redactData(v, depth = 0, seen = new WeakSet()) {
  if (v === undefined || v === null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return redactSecrets(v);
  if (typeof v !== 'object' || depth > 64 || seen.has(v)) return v;
  seen.add(v);
  try {
    if (Array.isArray(v)) {
      let out = null;
      for (let i = 0; i < v.length; i++) {
        const r = redactData(v[i], depth + 1, seen);
        if (r !== v[i]) { out ||= v.slice(); out[i] = r; }
      }
      return out || v;
    }
    if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) return v; // a Date, a Buffer: as JSON has them
    let out = null;
    for (const k of Object.keys(v)) {
      const x = v[k];
      const r = typeof x === 'string' && FIELD.test(k) ? redactField(x) : redactData(x, depth + 1, seen);
      if (r !== x) { out ||= { ...v }; out[k] = r; }
    }
    return out || v;
  } finally { seen.delete(v); }
}

/** What the room tells the human when a key-looking string was taken out of what they wrote. */
export const KEY_REMOVED_NOTE = 'A key-looking string was removed from your message before it was saved, shown or sent to anyone. If it was a real API key, treat it as exposed: rotate it at the provider, then add the new one with `conn-live keys` (a one-time form in your browser), never in the chat.';
