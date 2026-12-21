// The room's server, played back: answers the app's calls from fixtures/room.json, recorded from the real server by
// fixtures/record.mjs. Import this before anything from the app. Nothing here reaches the network or a real room.
import raw from "../fixtures/room.json";
import shot from "../fixtures/page.json"; // one page and the room's page frame (fixtures/page.mjs)
import { WEB_PAGE } from "../fixtures/web-page.ts"; // an outside page, recorded (https://example.com/...)

type Json = Record<string, any>;
// the recording moves to now: a 24-minute meeting that is still running
const delta = Date.now() - Date.parse(raw.recorded_at);
export const room: Json = JSON.parse(JSON.stringify(raw).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, (x) => new Date(Date.parse(x) + delta).toISOString()));
export const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();

const files = room.files as Record<string, string>;
const key = (name: string, args: Json = {}) => `${name} ${JSON.stringify(Object.fromEntries(Object.entries(args).sort(([a], [b]) => (a < b ? -1 : 1))))}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** what a frame changes in the snapshot before the app boots */
export const boot: { patch: (history: Json) => void; tailnet: { url: string } | null; answers: Record<string, unknown> } = { patch: () => {}, tailnet: null, answers: {} };

const QR = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 25 25" shape-rendering="crispEdges"><rect width="25" height="25" fill="#fff"/><path fill="#000" d="${(() => {
  let d = ""; const eye = (x: number, y: number) => `M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5zM${x + 2} ${y + 2}h3v3h-3z`;
  for (let y = 0; y < 25; y++) for (let x = 0; x < 25; x++) { const corner = (x < 8 && y < 8) || (x > 16 && y < 8) || (x < 8 && y > 16); if (!corner && (x * 7 + y * 13 + x * y) % 3 === 0) d += `M${x} ${y}h1v1h-1z`; }
  return d + eye(0, 0) + eye(18, 0) + eye(0, 18);
})()}" fill-rule="evenodd"/></svg>`;

function action(name: string, args: Json): Response {
  if (name in boot.answers) return json(boot.answers[name]);
  const hit = room.actions[key(name, args)] ?? (name === "usage.summary" ? room.actions[key(name)] : undefined);
  if (hit) return json(hit);
  if (name === "device.pair") return json({ url: "https://room.your-tailnet.ts.net/pair", code: "KTRWMPZH", expires_at: new Date(Date.now() + 290_000).toISOString(), svg: QR });
  if (name === "artifact.page") return json(shot.page);
  if (name === "artifact.probe_url") return json({ framable: !/github\.com|google\.com/.test(String(args.url)) });
  if (/^(comment\.list)$/.test(name)) return json({ comments: [] });
  if (/^artifact\.history$/.test(name)) return json({ versions: [] });
  return json({ ok: true }); // a click: the app's own optimistic change stays, the canvas has no room to change
}

const real = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  if (url.origin !== location.origin) return /openai\.com$/.test(url.hostname) ? json({ error: "the design canvas has no voice" }, 400) : real(input, init);
  const p = url.pathname;
  if (p === "/api/config") {
    const c = structuredClone(room.config); const s = structuredClone(room.snapshot);
    c.history = { ...c.history, ...s, events: c.history.events, artifacts: s.artifacts.filter((a: Json) => a.id !== "brief.md") };
    c.tailnet = boot.tailnet; c.control = { tab: null };
    boot.patch(c.history); c.view = c.history.view; c.room = c.history.room_override ?? c.room; c.status = c.room.status; c.ended = c.status === "ended";
    return json(c);
  }
  if (p.startsWith("/api/do/")) return action(decodeURIComponent(p.slice(8)), JSON.parse(String(init?.body || "{}")).args || {});
  if (p.startsWith("/artifacts/")) { const f = decodeURIComponent(p.slice(11)); return f in files ? new Response(files[f]) : new Response("not found", { status: 404 }); }
  if (p === "/api/session" || p.startsWith("/api/session/")) return json({ error: "this is the design canvas: there is no room to join here" }, 503);
  if (p.startsWith("/api/")) return json({});
  return real(input, init);
};

// the live stream: open, and silent
class QuietStream { static CONNECTING = 0; static OPEN = 1; static CLOSED = 2; readyState = 1; onopen: (() => void) | null = null; onmessage = null; onerror = null; constructor() { setTimeout(() => this.onopen?.(), 0); } close() { this.readyState = 2; } addEventListener() {} removeEventListener() {} }
(window as unknown as { EventSource: unknown }).EventSource = QuietStream;

// frames share a board, not a room: to the app they would look like tabs fighting over one call
class OwnChannel extends EventTarget { onmessage = null; constructor(public name: string) { super(); } postMessage() {} close() {} }
(window as unknown as { BroadcastChannel: unknown }).BroadcastChannel = OwnChannel;
// and a frame that takes the focus must not close a menu that is open in its neighbour
addEventListener("blur", (e) => { if (e.target === window) e.stopImmediatePropagation(); }, true);
addEventListener("focusout", (e) => { if (!e.relatedTarget && !document.hasFocus()) e.stopImmediatePropagation(); }, true);

// an artifact's own iframe (/artifacts/page.html, a local app) shows its recorded file
const set = Element.prototype.setAttribute;
Element.prototype.setAttribute = function (name: string, value: string) {
  if (name === "src" && this.tagName === "IFRAME") {
    if (value.startsWith("/page-frame")) return set.call(this, "srcdoc", shot.frame);
    if (/^https:\/\/example\.com\//.test(value)) return set.call(this, "srcdoc", WEB_PAGE);
    const m = /^\/artifacts\/([^?]+)/.exec(value); const local = /^https?:\/\/localhost:/.test(value) ? "pricing-page.html" : m ? decodeURIComponent(m[1]) : null;
    if (local && files[local]) return set.call(this, "srcdoc", files[local]);
    // s18-room/01-band-tab: band.ai refuses being framed; its tab mounts the frame before the probe says so, and the canvas
    // never reaches the real site (mocked data only)
    if (/^https:\/\/(?:www\.)?band\.ai\//i.test(value)) return set.call(this, "srcdoc", "<!doctype html><title>band.ai (not loaded on the canvas)</title>");
  }
  return set.call(this, name, value);
};
