import type { ApiClient } from '@kaiko/api';
import { GitFixture, lines } from '@kaiko/git/test-support';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { appendFileSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { bundleRelay } from './bundle';

const root = join(import.meta.dirname, '../../..');

let repo: GitFixture;
let client: Client;
let bundleDir: string;

beforeAll(async () => {
  // A working tree that runs this checkout's Kaiko: its packages and dependencies, linked in.
  repo = new GitFixture();
  repo.setMainline(repo.commit('base', { 'a.ts': lines('a', 3) }));
  repo.git('checkout', '--quiet', '-b', 'feature');
  repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'] });
  for (const name of ['packages', 'node_modules']) {
    symlinkSync(join(root, name), join(repo.dir, name));
  }
  appendFileSync(join(repo.dir, '.git/info/exclude'), 'packages\nnode_modules\n');

  // The relay as the plugin runs it: bundled, away from this checkout and its node_modules, as in
  // the copy Claude Code makes of the plugin.
  bundleDir = mkdtempSync(join(tmpdir(), 'kaiko-dev-relay-'));
  await bundleRelay(join(bundleDir, 'relay.js'));
  client = new Client({ name: 'relay-test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(bundleDir, 'relay.js')],
      cwd: bundleDir,
      stderr: 'pipe',
    }),
  );
}, 60_000);

afterAll(async () => {
  await client.close();
  repo.dispose();
  rmSync(bundleDir, { recursive: true, force: true });
});

const text = (result: Awaited<ReturnType<Client['callTool']>>): string =>
  JSON.stringify(result.content);

describe('the kaiko-dev relay', () => {
  test('offers the same tools as kaiko mcp', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).toSorted()).toEqual([
      'kaiko_open',
      'kaiko_reply',
      'kaiko_take_feedback',
    ]);
  });

  test("kaiko_open runs the working tree's own Kaiko, serving the Web UI from its source", async () => {
    const result = await client.callTool({ name: 'kaiko_open', arguments: { cwd: repo.dir } });
    const url = /http:\/\/127\.0\.0\.1:\d+\/[^"\\]+/.exec(text(result))?.[0];
    expect(url).toBeDefined();
    const page = await (await fetch(String(url))).text();
    expect(page).toContain('@vite/client');

    // The feedback sent from that Web UI comes through kaiko_take_feedback.
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${url}rpc` }));
    const added = await api.comments.add({ file: 0, first: 1, last: 1, body: 'Through the relay' });
    const taken = await client.callTool({
      name: 'kaiko_take_feedback',
      arguments: { wait_seconds: 20 },
    });
    expect(taken.structuredContent).toMatchObject({ feedback: [{ mode: 'submit' }] });
    expect(JSON.stringify(taken.structuredContent)).toContain('Through the relay');

    // A reply through the relay reaches the comment.
    const id = added.comments[0]?.id ?? '';
    const replied = await client.callTool({
      name: 'kaiko_reply',
      arguments: { comment_id: id, body: 'Through the relay too' },
    });
    expect(replied.isError).not.toBe(true);
    expect((await api.review.get()).comments[0]?.replies).toMatchObject([
      { author: 'agent', body: 'Through the relay too' },
    ]);

    // Opened again, it runs a new server of the working tree, at the same URL.
    const again = await client.callTool({ name: 'kaiko_open', arguments: { cwd: repo.dir } });
    expect(text(again)).toContain(String(url));
    expect((await fetch(String(url))).status).toBe(200);
  }, 60_000);

  test('kaiko_open refuses a working tree that is not Kaiko', async () => {
    const other = new GitFixture();
    try {
      const result = await client.callTool({ name: 'kaiko_open', arguments: { cwd: other.dir } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('pnpm install');
    } finally {
      other.dispose();
    }
  });
});
