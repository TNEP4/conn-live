// B260, B264 (17 Dec, Test 6, 16:12:08 to 16:13:12): the human asked Conn to "open band.ai as a web artifact tab". Conn had no
// tool for it, called set_view on "band.ai" (an error: no such artifact), then said "You've got the latest board v20".
// The director said the room could not show a live website, while a link the human clicks in the chat already opens one as a
// tab. page.open is that same path for everyone who is not clicking: Conn (voice tool open_page), the director and live
// agents (the action), and a read-only job (its room block's "page" field, server/directives.mjs).
// Pure helpers here; the action itself is in server/actions.mjs (it shares artifact.open_url's steps).

// the file kinds the room keeps as artifacts: "notes.md" or "deck.html" is a doc, never a website (".md" is a real TLD)
const FILE_EXT = /\.(?:md|markdown|txt|html?|excalidraw|url|json|csv|tsv|ya?ml|pdf|png|jpe?g|gif|webp|svg|mmd|mermaid|js|mjs|ts|tsx|py|sh|log|xml|docx?|xlsx?|pptx?|key|mp3|mp4|wav|webm)$/i;

/**
 * A web address as the human says it: "band.ai", "www.band.ai/pricing", "https://band.ai". A missing scheme gets
 * http:// for this machine's hosts and https:// for the rest (lib/link-rules.ts normalizeTyped, the stage bar's rule).
 * null for anything that is not an http(s) address with a dotted host (or localhost), or that carries a user or password.
 */
export function pageAddress(input) {
  const raw = String(input ?? '').trim();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  // a spoken address may end in the sentence's own mark ("band.ai."); a written URL keeps its own ("#!", "?q=yes!")
  const t = scheme ? raw : raw.replace(/[.,;:!?]+$/, '');
  if (!t || /\s/.test(t)) return null;
  if (!scheme && /^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[^:/]+:\d/.test(t)) return null; // mailto:, javascript:, data:
  const href = scheme ? t : /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$|#|\?)/i.test(t) ? `http://${t}` : `https://${t}`;
  let u; try { u = new URL(href); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password) return null;
  if (!u.hostname.includes('.') && !['localhost', '[::1]'].includes(u.hostname)) return null;
  return u.href;
}

/**
 * set_view was asked to focus something that is no artifact and no panel tab: is it a website the human named? (Test 6:
 * Conn's set_view focus "band.ai"). An address with a scheme or www is one; a bare name is one when it ends in a top-level
 * domain and not in a file kind the room keeps ("notes.md", "board.excalidraw" are docs that do not exist yet).
 */
export function siteIn(focus) {
  const f = String(focus ?? '').trim();
  if (!f || f.length > 300) return null;
  if (!/^(?:https?:\/\/|www\.)/i.test(f) && (FILE_EXT.test(f.replace(/[?#].*$/, '')) || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}(?::\d+)?(?:[/?#]\S*)?$/i.test(f))) return null;
  return pageAddress(f);
}

/** "band.ai": the address as people read it */
export const siteLabel = (url) => { try { const u = new URL(url); return `${u.hostname.replace(/^www\./, '')}${u.pathname.length > 1 && u.pathname.length <= 40 ? u.pathname.replace(/\/+$/, '') : ''}`; } catch { return String(url); } };

/** Hosts that refuse to be framed when no probe answered: the same list as the stage's (app/src/lib/link-rules.ts
 *  UNFRAMABLE; test/s18-room.test.mjs keeps the two equal), so page.open and the tab agree (review P2) */
export const UNFRAMABLE = [
  'google.com', 'youtube.com', 'github.com', 'gitlab.com', 'x.com', 'twitter.com', 'linkedin.com', 'facebook.com', 'instagram.com',
  'notion.so', 'slack.com', 'stripe.com', 'apple.com', 'amazon.com', 'openai.com', 'chatgpt.com', 'claude.ai', 'figma.com',
  'railway.com', 'railway.app', 'vercel.com', 'atlassian.net', 'zoom.us', 'microsoft.com', 'office.com', 'live.com', 'dropbox.com',
];
export function knownUnframable(url) {
  let h = ''; try { h = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return UNFRAMABLE.some((d) => h === d || h.endsWith(`.${d}`));
}

// B260 review (P1): a read-only job's "page" opens a website only on the human's own, affirmative ask. Keywords alone are
// not one: "Do not open any websites" and "We have three open questions" ask nothing. One clause of his must be a
// request whose verb opens or shows something, with no negation in it.
const LEAD = String.raw`(?:(?:can|could|would|will) you|please|let'?s|let me|(?:can|could|may) (?:i|we)|go ahead and|just|you can|i (?:want|need|would like|'d like) (?:you )?to|(?:my|the) (?:request|ask)(?: here)? is(?: that)?(?: you)?(?: to)?)`;
const VERB = String.raw`(?:open(?: up)?|pull up|bring up|put up|show|browse|visit|load|go to|navigate to|take (?:me|us) to|see|look at|check out)`;
const ASK_OPEN = new RegExp(`^(?:${LEAD}\\s+)*${VERB}\\b`, 'i');
const FILL = /^(?:(?:hey|hi|ok|okay|so|and|now|then|alright|all right|right|yes|yeah|also|um+|uh+|actually)\b[\s,]*)+/i;
const NEG = /\b(?:don'?t|do not|never|no need|not|without|stop|no)\b/i;
/** his words ask, affirmatively, to open or see something now. `names`: the agents' names, said as vocatives */
export function asksToOpen(text, names = []) {
  const voc = names.filter(Boolean).map((n) => n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const vocRe = voc.length ? new RegExp(`^(?:@?(?:${voc.join('|')}|con|conn)\\b[\\s,]*)+`, 'i') : /^(?:@?(?:con|conn)\b[\s,]*)+/i;
  return String(text || '').replace(/[’]/g, "'").split(/[.;!?\n]+|,\s*/).some((c) => {
    let x = c.trim();
    for (let i = 0; i < 3; i++) x = x.replace(FILL, '').replace(vocRe, '').trim();
    return !!x && !NEG.test(x) && ASK_OPEN.test(x);
  });
}

// S23 B315 (21 Dec, 11:37:16): conn.live answers 308 to www.conn.live, whose TLS handshake fails, and the room said only
// "the room could not check where it leads". Why a page could not be checked, in plain words, from where the chain broke
// (safe-fetch.mjs marks the address and how many redirects came before it).
// S23 review P3 (page-open.mjs:79-87): a redirect to secure.example that failed with "could not resolve secure.example:
// ENOTFOUND" was reported as a failed security handshake (the hostname matched "secure"). The error's code says what
// broke, first (its cause's too: fetch wraps them); the message is read only after, with every address taken out of it.
const CODE_WHY = [
  [/^(?:ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_NODATA|ENODATA|ESERVFAIL|ENXDOMAIN)$/, 'has no address on the internet'],
  [/^(?:ERR_TLS_\w+|ERR_SSL_\w+|EPROTO|CERT_\w+|\w*_CERT(?:_\w+)?|UNABLE_TO_\w+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|HOSTNAME_MISMATCH)$/, "doesn't answer securely"],
  [/^ECONNREFUSED$/, 'refuses the connection'],
  [/^(?:ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|ABORT_ERR|TimeoutError|AbortError)$/, 'did not answer in time'],
  [/^(?:EHOSTUNREACH|ENETUNREACH)$/, 'cannot be reached from here'],
];
const TLS_WORDS = /\b(?:TLS|SSL|certificate|self[- ]signed|secure (?:TLS )?connection)\b/i;
// S24 B326 (21 Dec, 13:11:20): spacex.com (CSP frame-ancestors) and openai.com (X-Frame-Options) refused to be framed,
// and Conn said only "Spacex.com refuses to open inside the room"; the human: "Why is it refusing? Because it's a working
// website." Why, in plain words: the site's own setting forbids it, not a fault of the room. And a page that does frame
// to offer instead: its Wikipedia article (Wikipedia framed fine in the same room).
/** -> "spacex.com forbids being shown inside other apps (its own setting, not a fault of the room)" */
export const refusedWhy = (site) => `${site} forbids being shown inside other apps (its own setting, not a fault of the room)`;
/** A page that can show inside the room about the same site: its Wikipedia article (Wikipedia's search goes straight to
 *  the article on a match). -> { site, url } or null (Wikipedia itself, a local or unreadable address) */
export function framableAlternative(url) {
  let h = ''; try { h = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
  if (!h || /(?:^|\.)wikipedia\.org$/.test(h) || isLocalHost(h)) return null;
  const name = siteName(h);
  if (!name || /^\d+$/.test(name)) return null;
  return { site: 'en.wikipedia.org', url: `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(name)}&go=Go` };
}
// S24 review 23 (page-open.mjs:102): every short second-to-last label was taken for a public suffix, so help.x.com searched
// Wikipedia for "help" and news.bbc.com for "news". The registrable domain is read with a small public-suffix list: the
// second-level suffixes in common use under country codes (co.uk, com.au, co.jp...); under a generic top-level domain
// (com, org, io, ai...) the label before it is the name. A country code whose second level is short and not on the list
// is a guess either way: the whole host name is searched then.
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'ltd', 'plc', 'me', 'nhs', 'police', 'sch', 'mil', 'nic', 'gob', 'go', 'or', 'ne', 'gr', 'lg', 'ad', 'ed', 'in', 'res', 'nom', 'asn', 'id', 'info', 'biz', 'firm', 'gen', 'ind', 'kiwi', 'geek', 'school', 'govt', 'health', 'iwi', 'maori', 'parliament', 'cri']);
const CC_SECOND = { uk: ['co', 'org', 'me', 'ltd', 'plc', 'net', 'sch', 'ac', 'gov', 'nhs', 'police'], au: ['com', 'net', 'org', 'edu', 'gov', 'asn', 'id'], nz: ['co', 'org', 'net', 'ac', 'govt', 'geek', 'kiwi', 'school', 'health', 'iwi', 'maori', 'parliament', 'cri', 'gen', 'mil'], jp: ['co', 'or', 'ne', 'ac', 'ad', 'ed', 'go', 'gr', 'lg'], kr: ['co', 'or', 'ne', 'ac', 'go', 're'], za: ['co', 'org', 'net', 'gov', 'ac', 'edu', 'nom'], in: ['co', 'net', 'org', 'gov', 'ac', 'edu', 'res', 'gen', 'firm', 'ind', 'nic'], br: ['com', 'net', 'org', 'gov', 'edu', 'mil'], mx: ['com', 'org', 'gob', 'edu', 'net'], cn: ['com', 'net', 'org', 'gov', 'edu', 'ac'], hk: ['com', 'org', 'net', 'gov', 'edu', 'idv'], sg: ['com', 'org', 'net', 'gov', 'edu'], tw: ['com', 'org', 'net', 'gov', 'edu', 'idv'], ar: ['com', 'org', 'net', 'gob', 'edu'], tr: ['com', 'org', 'net', 'gov', 'edu', 'gen'], il: ['co', 'org', 'net', 'ac', 'gov'], my: ['com', 'org', 'net', 'gov', 'edu'], id: ['co', 'or', 'ac', 'go', 'web', 'net'], th: ['co', 'or', 'ac', 'go', 'in'], ph: ['com', 'org', 'net', 'gov', 'edu'], pk: ['com', 'org', 'net', 'gov', 'edu'], ng: ['com', 'org', 'net', 'gov', 'edu'], eg: ['com', 'org', 'net', 'gov', 'edu'], ua: ['com', 'org', 'net', 'gov', 'edu'], vn: ['com', 'org', 'net', 'gov', 'edu'], sa: ['com', 'org', 'net', 'gov', 'edu'], es: ['com', 'org', 'nom', 'gob', 'edu'], pl: ['com', 'org', 'net', 'gov', 'edu'], fr: ['gouv', 'asso', 'com'], co: ['com', 'org', 'net', 'gov', 'edu'] };
/** -> the name of a host's registrable domain ("help.x.com" -> "x", "news.bbc.co.uk" -> "bbc"), or the whole host when
 *  the suffix is a guess */
export function siteName(host) {
  const parts = String(host || '').toLowerCase().replace(/^www\./, '').replace(/\.$/, '').split('.').filter(Boolean);
  if (parts.length < 2) return parts[0] || '';
  const tld = parts.at(-1); const second = parts.at(-2);
  if (tld.length !== 2 || parts.length === 2) return second; // a generic TLD (com, io, ai...) or a bare name.cc
  if (CC_SECOND[tld]?.includes(second)) return parts.length > 2 ? parts.at(-3) : second; // bbc.co.uk
  if (CC_SECOND[tld] || second.length > 3 || !SECOND_LEVEL.has(second)) return second; // news.lemonde.fr, spiegel.de
  return parts.join('.'); // unsure (a short known second level under an unlisted country code): the whole host
}
const isLocalHost = (h) => h === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.endsWith('.local') || h.endsWith('.ts.net') || h.includes(':');

/** -> "its address redirects to www.conn.live, which doesn't answer securely", "it doesn't answer securely", ... */
export function unreachableWhy(start, e) {
  const host = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
  const at = host(e?.at || start); const moved = !!e?.hops && !!at && at !== host(start);
  if (e?.loop) return 'its address redirects too many times';
  const codes = [e?.code, e?.cause?.code, e?.name !== 'Error' ? e?.name : null, e?.cause?.name].filter((c) => typeof c === 'string' && c);
  const byCode = (c) => CODE_WHY.find(([re]) => re.test(c))?.[1] || null;
  // (an ECONNRESET mid-handshake is a TLS failure: its message says so; checked below)
  let what = codes.map(byCode).find(Boolean) || null;
  if (!what) {
    const said = [e?.message, e?.cause?.message].filter(Boolean).join(' ')
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ').replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi, ' '); // (no hostname is read as a word)
    what = TLS_WORDS.test(said) ? "doesn't answer securely"
      : /could not resolve|getaddrinfo|no such host/i.test(said) ? 'has no address on the internet'
        : /timed out|timeout/i.test(said) ? 'did not answer in time'
          : codes.includes('ECONNRESET') || /socket hang up|connection reset/i.test(said) ? 'cut the connection'
            : /aborted/i.test(said) ? 'did not answer in time'
              : null;
  }
  if (moved) return `its address redirects to ${at}, which ${what || 'could not be reached'}`;
  return what ? `it ${what}` : 'the room could not check where it leads';
}

// S23 B315 (21 Dec, 11:38:45 to 11:38:58): "open up the web page of marver.design" (the transcript right: Marver is in
// the room's vocabulary); Conn, on the audio, opened marvel.design, then tried marva.design. An address the host builds
// from speech is spelled as the room spells its names: a site name that is no word of the room's but within a letter or
// two of one (two for names of six letters or more) is that word; failing that, the site the human's own transcript
// names. Never when his words have the host's spelling themselves, and never on a tie.
const lev = (a, b) => {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; }
  }
  return d[b.length];
};
const near = (name, w) => { const n = lev(name, w); return n > 0 && n <= (w.length >= 6 ? 2 : 1) ? n : 0; };
// S23 review P1 (page-open.mjs:126): with Lumens in the vocabulary, a transcript saying lumina.io and a host opening
// lumena.io/invite?code=example went to lumens.io/invite?code=example: the vocabulary beat his own words, and the
// parameters went to a site nobody named. His words come first: the latest address his transcript spells near the
// host's is the one (a host that spelled it so already: nothing to change); the room's vocabulary is used only when he
// spelled no address at all. A changed address keeps no query or fragment (and no path that could carry a token): the
// host says the address it opened, aloud, so he can correct it (actions.mjs openPage).
const SITE_IN_WORDS = /(?:^|[^a-z0-9.-])((?:www\.)?[a-z0-9-]{2,}(?:\.[a-z0-9-]{2,})*\.[a-z]{2,}(?:\.[a-z]{2,})?)(?![a-z0-9-])/g;
const TLDS = new Set('com live design io ai app dev org net co so sh xyz me tv uk fr de us ca info biz site tech cloud page studio gg fm to ly is'.split(' '));
/** the web addresses his words spell, in order ("open lumina.io" -> ["lumina.io"]) */
export function sitesSaid(said) {
  return [...String(said || '').toLowerCase().matchAll(SITE_IN_WORDS)].map((m) => m[1].replace(/^www\./, '')).filter((h) => TLDS.has(h.split('.').at(-1)));
}
const vocabWords = (vocab) => [...new Set(vocab.flatMap((v) => String(v || '').toLowerCase().split(/[^\p{L}\p{N}-]+/u)).filter((w) => w.length >= 4 && /^[a-z0-9-]+$/.test(w)))];
const SAFE_PATH = /^(?:\/[a-z-]{1,30})*\/?$/i;
// S25 review P1 (page-open.mjs:175-179): SAFE_PATH let a token of letters through ("/invite/SecretInviteToken"). A site
// nobody named (the room's spelling, 'vocab') gets its root only: a path goes there once he confirms the site. A site his
// own words spell keeps a plain path ("marver.design/docs").
const rehome = (u, host, { root = false } = {}) => {
  const next = new URL(u.href);
  next.hostname = host; next.search = ''; next.hash = '';
  if (root || !SAFE_PATH.test(next.pathname)) next.pathname = '/';
  return next.href;
};
/** S25 B331: the words his speech spells out letter by letter ("C O N N dot live" -> ["conn"]) */
export function lettersSaid(said) {
  return (String(said || '').toLowerCase().match(/\b[a-z](?:[\s.-]+[a-z]\b)+/g) || []).map((r) => r.replace(/[^a-z]/g, ''));
}
/** -> { url, from, to, by } (the address respelled; from and to are the sites as read; by: 'transcript' or 'vocab') or
 *  null */
export function respellSite(url, { vocab = [], said = '' } = {}) {
  let u; try { u = new URL(url); } catch { return null; }
  const www = /^www\./i.test(u.hostname); const bare = u.hostname.toLowerCase().replace(/^www\./, '');
  const labels = bare.split('.'); if (labels.length < 2) return null;
  const name = labels[0]; const tld = labels.slice(1).join('.');
  if (name.length < 3 || !/^[a-z0-9-]+$/.test(name)) return null;
  const text = String(said || '').toLowerCase();
  // his own words first: the latest address he spelled that is the host's, or within a letter or two of it
  const sites = sitesSaid(text);
  if (sites.length) {
    for (const site of [...sites].reverse()) {
      if (site === bare) return null; // spelled as he spelled it
      if (vocabWords(vocab).includes(name)) return null; // the host's is the room's own spelling ("conn.live" for a transcript's "con.live")
      const n = site.split('.')[0];
      if (n === name || near(name, n) || near(bare, site)) return { url: rehome(u, `${www ? 'www.' : ''}${site}`), from: bare, to: site, by: 'transcript' };
    }
    return null; // he spelled addresses, none like this one: not the room's to guess
  }
  const words = vocabWords(vocab);
  if (words.includes(name)) return null; // spelled as the room spells it
  if (lettersSaid(text).includes(name)) return null; // S25 B331: he spelled it out letter by letter ("C O N dot live"): his
  if (new RegExp(`(^|[^a-z0-9-])${name.replace(/-/g, '\\-')}([^a-z0-9-]|$)`).test(text)) return null; // his own words spell it so
  const hits = words.map((w) => [w, near(name, w)]).filter(([, n]) => n).sort((a, b) => a[1] - b[1]);
  const to = hits.length && !(hits[1] && hits[1][1] === hits[0][1] && hits[1][0] !== hits[0][0]) ? hits[0][0] : null;
  if (!to) return null;
  const pathHeld = u.pathname.replace(/\/+$/, '') !== '' || !!u.search || !!u.hash;
  return { url: rehome(u, `${www ? 'www.' : ''}${to}.${tld}`, { root: true }), from: bare, to: `${to}.${tld}`, by: 'vocab', ...(pathHeld ? { path_held: true } : {}) };
}
