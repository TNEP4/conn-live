#!/usr/bin/env node
// B261 (17 Dec, Test 6, 15:53:14): Neon (Antigravity) could not check a domain: "RDAP unverified (read-only here, no
// HTTP/RDAP client, web-screened for obvious collisions only). Codex should run RDAP ...". Its engine has web search
// but no way to GET a URL, so every availability check went to Codex. This is the room's own MCP server for Antigravity
// jobs (AGENT_MCP "fetch", keyless, on for every antigravity agent): one tool, fetch_url, a GET to the public internet
// through server/safe-fetch.mjs (no private, loopback, link-local or tailnet address, at most 3 redirects, each hop
// vetted again), text only, capped. Read-only by construction: GET and HEAD, no body, no headers of the agent's own.
//
//   node fetch-mcp.mjs          (stdio; the antigravity bridge starts it: server/engines/agy-acp.mjs --mcp fetch)
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { safeFetch, readLimited } from '../safe-fetch.mjs';

export const FETCH_MAX_BYTES = 400_000; // what is read off the wire
export const FETCH_MAX_CHARS = 60_000; // what goes back to the model
const TEXTUAL = /^(?:text\/|application\/(?:[\w.+-]*\+)?(?:json|xml|javascript|rdap\+json|x-www-form-urlencoded)|application\/(?:rss|atom)\+xml)/i;

export const FETCH_TOOL = {
  name: 'fetch_url',
  description: 'GET a public http(s) URL and read its text: a page, a JSON API, an RDAP record (domain availability: https://rdap.org/domain/<name>.<tld>, a 404 means no record, so likely unregistered), a GitHub or npm registry lookup (https://registry.npmjs.org/<name>). Public internet only; text only; long bodies are cut.',
  inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'http(s) URL' }, method: { type: 'string', enum: ['GET', 'HEAD'], description: 'GET (default) or HEAD (status and headers only)' } }, required: ['url'], additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: true },
};

/** One fetch, as the tool answers it -> { text, isError } (exported for the tests; `fetchImpl` stands in for safeFetch) */
export async function fetchUrl({ url, method = 'GET' } = {}, { fetchImpl = safeFetch, timeoutMs = 8000 } = {}) {
  if (typeof url !== 'string' || !url.trim()) return { isError: true, text: 'url is required' };
  if (!['GET', 'HEAD'].includes(method)) return { isError: true, text: 'method must be GET or HEAD' };
  try {
    const r = await fetchImpl(url.trim(), { method, timeoutMs, headers: { accept: 'text/html,application/json,application/rdap+json,text/plain;q=0.9,*/*;q=0.5', 'user-agent': 'conn-live-fetch/1.0' } });
    const type = r.headers?.get?.('content-type') || '';
    const head = `HTTP ${r.status}${type ? ` ${type.split(';')[0]}` : ''}`;
    if (method === 'HEAD') { try { await r.body?.cancel?.(); } catch { /* none */ } return { isError: false, text: head }; }
    if (type && !TEXTUAL.test(type)) { try { await r.body?.cancel?.(); } catch { /* none */ } return { isError: false, text: `${head}\n(not text: the body is not read)` }; }
    let body = (await readLimited(r, FETCH_MAX_BYTES)).toString('utf8');
    if (/html/i.test(type)) body = body.replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n');
    const cut = body.length > FETCH_MAX_CHARS;
    return { isError: false, text: `${head}\n\n${cut ? `${body.slice(0, FETCH_MAX_CHARS)}\n(cut at ${FETCH_MAX_CHARS} characters)` : body}`.trim() };
  } catch (e) {
    return { isError: true, text: e.blocked ? e.message : `fetch failed: ${e.message}` };
  }
}

export function createFetchServer(opts = {}) {
  const server = new Server({ name: 'fetch', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [FETCH_TOOL] }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    if (req.params.name !== FETCH_TOOL.name) return { isError: true, content: [{ type: 'text', text: `unknown tool ${req.params.name}` }] };
    const r = await fetchUrl(req.params.arguments || {}, opts);
    return { ...(r.isError ? { isError: true } : {}), content: [{ type: 'text', text: r.text }] };
  });
  return server;
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) await createFetchServer().connect(new StdioServerTransport());
