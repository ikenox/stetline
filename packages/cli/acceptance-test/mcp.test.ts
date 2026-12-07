import { GitFixture } from '@kaiko/git/test-support';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '../../..');

let client: Client;
let repo: GitFixture;

beforeAll(async () => {
  repo = new GitFixture();
  client = new Client({ name: 'acceptance-test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: join(root, 'node_modules/.bin/tsx'),
      args: [join(root, 'packages/cli/src/cli.ts'), 'mcp'],
      cwd: repo.dir,
      stderr: 'pipe',
    }),
  );
});

afterAll(async () => {
  await client.close();
  repo.dispose();
});

const openUrl = async (): Promise<string> => {
  const result = await client.callTool({ name: 'kaiko_open', arguments: {} });
  const [first] = Array.isArray(result.content) ? result.content : [];
  if (
    typeof first !== 'object' ||
    first === null ||
    !('text' in first) ||
    typeof first.text !== 'string'
  ) {
    throw new Error(`unexpected result: ${JSON.stringify(result)}`);
  }
  return first.text;
};

describe('kaiko mcp', () => {
  test('REQ-CLI-MCP: serves MCP tools on stdio', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain('kaiko_open');
  });

  test('REQ-MCP-OPEN: returns the URL of the Web UI', async () => {
    const response = await fetch(await openUrl());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
  });

  test.todo('REQ-MCP-OPEN: chooses the target to show and opens the default browser on request');
  test.todo('REQ-MCP-COMMENTS: returns draft and sent comments with their places and excerpts');
});
