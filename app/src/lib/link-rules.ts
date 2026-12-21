// Pure link rules (contract v1.5): which links open inside Conn without asking, which sites refuse being framed,
// how a typed address becomes a URL. No imports, so the unit tests load it as TypeScript.

export type LinkKind = "artifact" | "local" | "tailnet" | "external" | "other";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** hosts that refuse to be shown in a frame (X-Frame-Options / CSP frame-ancestors), when no probe answered */
export const UNFRAMABLE = [
  "google.com", "youtube.com", "github.com", "gitlab.com", "x.com", "twitter.com", "linkedin.com", "facebook.com", "instagram.com",
  "notion.so", "slack.com", "stripe.com", "apple.com", "amazon.com", "openai.com", "chatgpt.com", "claude.ai", "figma.com",
  "railway.com", "railway.app", "vercel.com", "atlassian.net", "zoom.us", "microsoft.com", "office.com", "live.com", "dropbox.com",
];

/** a Markdown link title that tells Conn to open the link on the stage: [Deck](http://... "stage") */
export const STAGE_MARK = /^(stage|conn)$/i;

export function parseUrl(url: string, base?: string): URL | null {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
}

/** the artifact a room URL points at (/artifacts/<name>), else null; `origins` are the room's own */
export function artifactIn(url: string, base: string, origins: string[]): string | null {
  const u = parseUrl(url, base);
  if (!u || !origins.includes(u.origin)) return null;
  const m = /^\/artifacts\/([^/?#]+)$/.exec(u.pathname);
  return m ? decodeURIComponent(m[1]) : null;
}

/** artifact: a room artifact; local: this machine; tailnet: *.ts.net or the room's origin; external: the web */
export function kindIn(url: string, base: string, origins: string[]): LinkKind {
  const u = parseUrl(url, base);
  if (!u || !/^https?:$/.test(u.protocol)) return "other";
  if (artifactIn(url, base, origins)) return "artifact";
  if (LOCAL_HOSTS.has(u.hostname)) return "local";
  if (u.hostname.endsWith(".ts.net") || origins.includes(u.origin)) return "tailnet";
  return "external";
}

export function knownUnframable(url: string): boolean {
  const h = parseUrl(url)?.hostname.toLowerCase() ?? "";
  return UNFRAMABLE.some((d) => h === d || h.endsWith(`.${d}`));
}

/** a typed address: a missing scheme gets http:// for this machine's hosts, https:// for the rest */
export function normalizeTyped(input: string): string | null {
  const t = input.trim();
  if (!t || /\s/.test(t)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$|#|\?)/i.test(t) ? `http://${t}` : `https://${t}`;
  const u = parseUrl(withScheme);
  return u && /^https?:$/.test(u.protocol) && u.hostname && (u.hostname.includes(".") || LOCAL_HOSTS.has(u.hostname)) ? u.href : null;
}
