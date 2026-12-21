// REST calls to the Conn Live server. Everything that changes shared state is an action:
// POST /api/do/<name> { args, by, reason? } with the session token (contract, decisions 1, 6, 14). Revision
// checks (expected_rev) travel inside args: every action schema is closed (additionalProperties: false).
// Separate endpoints remain only for SSE, realtime session minting, /api/rt, voice tools, uploads and artifact bytes.
// The controlling tab holds a lease (from /api/session or room.take_control) and sends it as x-conn-lease.
import type { Attachment, ConfigResponse, View } from "./types";

export class HttpError extends Error {
  constructor(public status: number, message: string, public body?: any) {
    super(message);
  }
}

// the served index.html carries the token: window.__CONN_LIVE__ (and a meta tag); __FERMI__ is the early name
const w = window as unknown as { __CONN_LIVE__?: { token?: string }; __FERMI__?: { token?: string } };
let token: string | undefined =
  w.__CONN_LIVE__?.token || w.__FERMI__?.token || document.querySelector<HTMLMetaElement>('meta[name="conn-live-token"]')?.content || undefined;
export const setToken = (t: string | undefined) => {
  if (t && !token) token = t;
};
export const hasToken = () => !!token;

/** the controller lease (decision 12): only the controlling tab has one */
let lease: string | undefined;
export const setLease = (l: string | undefined) => (lease = l);
export const hasLease = () => !!lease;

const authHeaders = (): Record<string, string> => ({ ...(token ? { "x-conn-token": token, Authorization: `Bearer ${token}` } : {}), ...(lease ? { "x-conn-lease": lease } : {}) });

async function json<T>(res: Response): Promise<T> {
  const t = await res.text().catch(() => "");
  let body: any = {};
  try {
    body = t ? JSON.parse(t) : {};
  } catch {
    body = { raw: t };
  }
  if (!res.ok) throw new HttpError(res.status, `${res.status} ${res.statusText}: ${String(body?.error || t).slice(0, 300)}`, body);
  return body as T;
}

export const post = <T = Record<string, never>>(path: string, body: unknown) =>
  fetch(path, { method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify(body) }).then((r) => json<T>(r));

/** Who the app acts as. Display only: the server derives capabilities from the channel (decision 6). */
let actor = "human";
export const setActor = (id: string) => (actor = id);

export type ActionResult = { ok?: boolean; result?: any; view?: View; rev?: number; applied?: boolean; [k: string]: unknown };

/** POST /api/do/<name> */
export function doAction(name: string, args: Record<string, unknown> = {}, opts: { expected_rev?: number; reason?: string; by?: string } = {}): Promise<ActionResult> {
  return post<ActionResult>(`/api/do/${encodeURIComponent(name)}`, {
    args: opts.expected_rev !== undefined ? { ...args, expected_rev: opts.expected_rev } : args,
    by: opts.by ?? actor,
    ...(opts.reason ? { reason: opts.reason } : {}),
  });
}

export const api = {
  config: () => fetch("/api/config", { headers: authHeaders(), cache: "no-store" }).then((r) => json<ConfigResponse>(r)),
  /** mint an ephemeral realtime key for one voice participant; 409 = another tab controls the room. The caller
   * stores the returned lease (only if its connection attempt is still current). */
  session: (body: { captions: boolean; transcription: boolean; participant?: string; host?: boolean; tab: string; mic?: "near_field" | "far_field" }) =>
    post<{ client_secret: string | { value: string }; model: string; voice?: string; lease?: string; patience_ms?: number; live?: string; mode?: "conversational" | "router" | "thin"; thin?: { model: string; turn_detection: string; brain: string | null }; provider?: "openai" | "gemini"; gemini?: { token: string; url: string; model: string; instructions?: string; eagerness?: string; uses?: number; turns?: "gemini" | "hybrid"; transcribe?: boolean; max_output_tokens?: number | "inf"; ears_turn_detection?: Record<string, unknown> | null } }>("/api/session", body),
  /** mint the live-captions key (a transcription-only session; contract "Live captions"); needs the lease */
  captionsSession: (body: { tab: string }) =>
    post<{ client_secret: string | { value: string }; model: string; commit: "client" | "server"; expires_at?: number; session?: string }>("/api/session/captions", body),
  /** the captions session's usage (contract v1.2 gaps, 2): per item, and the seconds streamed once it closes; never text */
  captionsUsage: (body: { session?: string; model: string; items?: { item_id: string; usage: unknown }[]; streamed_s?: number }) => post("/api/captions/usage", body),
  /** relay the human's live caption line to the other tabs (contract v1.2 gaps, 3); never logged */
  captionsLive: (body: { turn: string; text: string; end?: boolean }) => post("/api/captions/live", body),
  /** make this tab the controller: the server revokes the old lease and pushes SSE `control` */
  takeControl: (tab: string) =>
    doAction("room.take_control", { tab }).then((r) => {
      if (typeof r.lease === "string") lease = r.lease;
      return r;
    }),
  rt: (events: unknown[], participant: string) => post("/api/rt", { events, participant }),
  /** a voice tool call; the server maps voice names onto actions */
  tool: (name: string, args: string, call_id: string, participant?: string) =>
    post<{ output: unknown }>("/api/tool", { name, arguments: args, call_id, ...(participant ? { participant } : {}) }),
  /** to: agent ids for a private thread (never the voice); omit for the room */
  chat: (text: string, attachments?: string[], to?: string[]) => doAction("room.chat", { text, ...(attachments?.length ? { attachments } : {}), ...(to?.length ? { to } : {}) }),
  attach: (file: File) =>
    fetch("/api/attach", {
      method: "POST",
      headers: { "x-filename": /^[\x20-\x7e]*$/.test(file.name) ? file.name : encodeURIComponent(file.name), "Content-Type": file.type || "application/octet-stream", ...authHeaders() },
      body: file,
    }).then((r) => json<Attachment>(r)),
  correct: (item_id: string, text: string) => doAction("room.correct", { item_id, text }),
  settings: (patch: Record<string, unknown>) => doAction("settings.set", { patch }).then((r) => (r.result ?? r) as { ok?: boolean; applies?: "now" | "next_session" }),
  /** artifact bytes: PUT with the base version; 409 = changed since (decision 1) */
  saveArtifact: (file: string, body: string, base: number) =>
    fetch(`/api/artifacts/${encodeURIComponent(file)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "x-base-version": String(base), "If-Match": `"${base}"`, ...authHeaders() },
      body,
    }).then((r) => json<{ version: number }>(r)),
};

/** "/artifacts/board.excalidraw" -> "board.excalidraw" */
export const artifactFile = (url: string) => decodeURIComponent(url.replace(/^.*\/artifacts\//, "").split("?")[0]);
export const withVersion = (url: string, v: number) => `${url}${url.includes("?") ? "&" : "?"}v=${v}`;
