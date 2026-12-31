/**
 * Smoke test: boots the MCP server over stdio, lists tools and calls one tool
 * with an invalid API key to verify error handling does not crash the server.
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.join(here, '..', 'src', 'index.js');

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverEntry],
  env: { ...process.env, MIZFA_API_KEY: 'invalid-test-key' },
  stderr: 'pipe',
});

const client = new Client({ name: 'mizfatools-mcp-smoke', version: '1.0.0' });
await client.connect(transport);

const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
console.log(`tools (${names.length}):`, names.join(', '));

const expected = [
  'mizfa_bulk_search_volume',
  'mizfa_domain_keywords_summary',
  'mizfa_domain_opportunities',
  'mizfa_find_domain',
  'mizfa_get_languages',
  'mizfa_get_locations',
  'mizfa_keyword_planner_live',
  'mizfa_keyword_planner_task_post',
  'mizfa_keyword_planner_task_ready',
  'mizfa_keyword_research',
  'mizfa_list_all_related_keywords',
  'mizfa_list_domain_keywords',
  'mizfa_list_domains',
  'mizfa_list_related_keywords',
  'mizfa_lookup_codes',
  'mizfa_search_volume_live',
  'mizfa_search_volume_task_post',
  'mizfa_search_volume_task_ready',
];
for (const name of expected) assert.ok(names.includes(name), `missing tool ${name}`);

for (const tool of tools) {
  assert.ok(tool.description && tool.description.length > 20, `${tool.name} has no description`);
  assert.ok(tool.inputSchema?.type === 'object', `${tool.name} has no object input schema`);
}

// Calling with an invalid key must return an isError result (HTTP 401 from the real API),
// not throw or kill the server.
const res = await client.callTool({ name: 'mizfa_get_languages', arguments: {} });
assert.equal(res.isError, true);
const text = res.content?.[0]?.text || '';
assert.match(text, /401|API key/i);
console.log('401 error handled gracefully:', text.replace(/\s+/g, ' ').slice(0, 160));

// Server is still alive after the error.
const { tools: again } = await client.listTools();
assert.equal(again.length, tools.length);

await client.close();
console.log('smoke test passed');
