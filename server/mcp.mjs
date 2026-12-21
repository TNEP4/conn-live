// The MCP face of the action registry: one tool per action an agent may call. Server construction is separate
// from the transport (stdio today; a streamable HTTP transport can attach to createMcpServer later).
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { ACTIONS, toolName, fromToolName } from './actions.mjs';

// call(actionName, args) -> result; throws on error
export function createMcpServer({ call, version = '1.0.0' }) {
  const server = new Server({ name: 'conn-live', version }, { capabilities: { tools: {} } });
  const tools = ACTIONS.filter((a) => a.who.includes('agent'));
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((a) => ({ name: toolName(a.name), description: `${a.description} (action ${a.name})`, inputSchema: a.schema,
      ...(a.readonly ? { annotations: { readOnlyHint: true } } : {}) })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = fromToolName(req.params.name);
    if (!name || !tools.some((a) => a.name === name)) return { isError: true, content: [{ type: 'text', text: `unknown tool ${req.params.name}` }] };
    try {
      const out = await call(name, req.params.arguments || {});
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
    } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; }
  });
  return server;
}

export async function runStdio(opts) {
  const server = createMcpServer(opts);
  await server.connect(new StdioServerTransport());
  return server;
}
