#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

async function main() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[mizfatools-mcp] v1.0.0 ready on stdio (API key ${process.env.MIZFA_API_KEY ? 'detected' : 'NOT set'})`);
}

main().catch((err) => {
  console.error('[mizfatools-mcp] fatal:', err);
  process.exit(1);
});
