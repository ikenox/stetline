import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { GitFixture, lines } from '@stetline/git/test-support';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '../../..');

let client: Client;
let repo: GitFixture;

beforeAll(async () => {
  repo = new GitFixture();
  repo.setMainline(repo.commit('base', { 'a.ts': lines('a', 3) }));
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

describe('stetline mcp', () => {
  test('REQ-CLI-MCP: serves MCP tools on stdio', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain('stetline_open');
  });
});
