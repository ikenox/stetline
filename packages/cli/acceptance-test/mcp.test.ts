import type { ApiClient } from '@kaiko/api';
import { GitFixture, lines } from '@kaiko/git/test-support';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '../../..');

let client: Client;
let repo: GitFixture;
/** A second working tree of the repository, on the branch `other`. */
let other: string;

beforeAll(async () => {
  repo = new GitFixture();
  const base = repo.commit('base', { 'a.ts': lines('a', 3) });
  repo.setMainline(base);
  repo.git('checkout', '--quiet', '-b', 'feature');
  repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'] });
  other = `${repo.dir}-other`;
  repo.git('worktree', 'add', '--quiet', '-b', 'other', other, base);
  writeFileSync(join(other, 'b.ts'), 'b1\n');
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
  rmSync(other, { recursive: true, force: true });
  repo.dispose();
});

const openUrl = async (args: { cwd?: string } = {}): Promise<string> => {
  const result = await client.callTool({ name: 'kaiko_open', arguments: args });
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

  test('REQ-MCP-OPEN: shows the working tree that holds the given directory', async () => {
    const root = repo.git('-C', other, 'rev-parse', '--show-toplevel');
    const url = await openUrl({ cwd: other });
    expect(url).not.toBe(await openUrl());
    expect(await openUrl({ cwd: root })).toBe(url);
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${url}rpc` }));
    const review = await api.review.get();
    expect(review).toMatchObject({ worktree: root, branch: 'other' });
    expect(review.files.map((file) => file.path)).toEqual(['b.ts']);
  });

  test('REQ-MCP-OPEN: without a directory, shows the working tree the server was started in', async () => {
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${await openUrl()}rpc` }));
    expect(await api.review.get()).toMatchObject({
      worktree: repo.git('rev-parse', '--show-toplevel'),
      branch: 'feature',
    });
  });

  test('kaiko_take_feedback hands over feedback from every working tree opened', async () => {
    const api: ApiClient = createORPCClient(
      new RPCLink({ url: `${await openUrl({ cwd: other })}rpc` }),
    );
    await api.comments.add({ file: 0, first: 0, last: 0, body: 'In the other tree' });
    const result = await client.callTool({
      name: 'kaiko_take_feedback',
      arguments: { wait_seconds: 0 },
    });
    expect(result.structuredContent).toMatchObject({ feedback: [{ mode: 'submit' }] });
    expect(JSON.stringify(result.structuredContent)).toContain('In the other tree');
  });

  test('kaiko_take_feedback hands over comments sent from the Web UI as soon as they are sent', async () => {
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${await openUrl()}rpc` }));
    const waiting = client.callTool({
      name: 'kaiko_take_feedback',
      arguments: { wait_seconds: 20 },
    });
    const started = Date.now();
    await api.comments.add({ file: 0, first: 1, last: 2, body: 'Why this change?' });
    const result = await waiting;
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.structuredContent).toMatchObject({ feedback: [{ mode: 'submit' }] });
    expect(JSON.stringify(result.structuredContent)).toContain('Why this change?');
  });

  test('kaiko_take_feedback returns nothing when no feedback arrives in time', async () => {
    const result = await client.callTool({
      name: 'kaiko_take_feedback',
      arguments: { wait_seconds: 0 },
    });
    expect(result.structuredContent).toEqual({ feedback: [] });
  });

  test("REQ-MCP-REPLY: kaiko_reply adds the agent's reply to the comment with the ID, without resolving it", async () => {
    const api: ApiClient = createORPCClient(
      new RPCLink({ url: `${await openUrl({ cwd: other })}rpc` }),
    );
    const added = await api.comments.add({ file: 0, first: 0, last: 0, body: 'Rename this' });
    const id = added.comments.at(-1)?.id ?? '';
    await client.callTool({ name: 'kaiko_take_feedback', arguments: { wait_seconds: 0 } });
    const result = await client.callTool({
      name: 'kaiko_reply',
      arguments: { comment_id: id, body: 'Renamed it.' },
    });
    expect(result.isError).not.toBe(true);
    const comment = (await api.review.get()).comments.find((shown) => shown.id === id);
    expect(comment).toMatchObject({
      resolved: false,
      replies: [{ author: 'agent', body: 'Renamed it.' }],
    });
    // The agent's own reply is not sent back to it.
    const taken = await client.callTool({
      name: 'kaiko_take_feedback',
      arguments: { wait_seconds: 0 },
    });
    expect(taken.structuredContent).toEqual({ feedback: [] });
  });

  test('REQ-MCP-REPLY: kaiko_reply reports a comment that does not exist', async () => {
    await openUrl();
    const result = await client.callTool({
      name: 'kaiko_reply',
      arguments: { comment_id: 'missing', body: 'x' },
    });
    expect(result.isError).toBe(true);
  });

  test.todo('REQ-MCP-OPEN: chooses the target to show and opens the default browser on request');
  test.todo(
    'REQ-MCP-COMMENTS: returns the comments with their places, excerpts, replies and whether they are resolved',
  );
});
