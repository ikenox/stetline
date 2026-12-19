import type { ApiClient } from '@kaiko/api';
import { GitFixture, lines, Tripwire } from '@kaiko/git/test-support';
import { importingLoader, serveMcp } from '@kaiko/mcp';
import type { McpLoader } from '@kaiko/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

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
  // The MCP server as an entry starts it, in the repository, over a transport in this process.
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await serveMcp(serverSide, {
    version: '0.0.0',
    cwd: repo.dir,
    serve: { dev: false },
    openBrowser: () => undefined,
    loader: importingLoader(),
  });
  client = new Client({ name: 'acceptance-test', version: '0.0.0' });
  await client.connect(clientSide);
});

afterAll(async () => {
  await client.close();
  rmSync(other, { recursive: true, force: true });
  repo.dispose();
});

type OpenArgs = {
  cwd?: string;
  worktree?: string;
  branch?: string;
  base?: string;
  embedded?: boolean;
};

const openUrl = async (args: OpenArgs = {}): Promise<string> => {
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

describe("Kaiko's MCP server", () => {
  test('REQ-MCP-OPEN: returns the URL of the Web UI', async () => {
    const response = await fetch(await openUrl());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
  });

  test('REQ-MCP-OPEN: with embedded, returns a URL whose Web UI opens links in the default browser', async () => {
    const plain = new URL(await openUrl());
    const embedded = new URL(await openUrl({ embedded: true }));
    expect(embedded.pathname).toBe(plain.pathname);
    expect(embedded.searchParams.get('links')).toBe('default-browser');
    expect(plain.searchParams.get('links')).toBeNull();
    expect((await fetch(embedded)).status).toBe(200);
  });

  test('REQ-MCP-OPEN: shows the working tree that holds the given directory', async () => {
    const root = repo.git('-C', other, 'rev-parse', '--show-toplevel');
    const url = await openUrl({ cwd: other });
    expect(url).not.toBe(await openUrl());
    expect(await openUrl({ cwd: root })).toBe(url);
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${url}rpc` }));
    const review = await api.review.get();
    expect(review.target).toEqual({ kind: 'worktree', worktree: root, branch: 'other' });
    expect(review.files.map((file) => file.path)).toEqual(['b.ts']);
  });

  test('REQ-MCP-OPEN: without a directory, shows the working tree the server was started in', async () => {
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${await openUrl()}rpc` }));
    expect((await api.review.get()).target).toEqual({
      kind: 'worktree',
      worktree: repo.git('rev-parse', '--show-toplevel'),
      branch: 'feature',
    });
  });

  test('REQ-MCP-OPEN: shows the working tree given by worktree, relative to cwd', async () => {
    const api: ApiClient = createORPCClient(
      new RPCLink({
        url: `${await openUrl({ cwd: repo.dir, worktree: `../${other.split('/').at(-1)}` })}rpc`,
      }),
    );
    expect((await api.review.get()).target).toMatchObject({ kind: 'worktree', branch: 'other' });
  });

  test("REQ-MCP-OPEN: shows a branch of cwd's repository given by branch", async () => {
    const url = await openUrl({ cwd: other, branch: 'feature' });
    expect(url).not.toBe(await openUrl({ cwd: other }));
    // One branch is one app server, however it is named.
    expect(await openUrl({ cwd: repo.dir, branch: 'refs/heads/feature' })).toBe(url);
    expect(await openUrl({ cwd: repo.dir, branch: 'heads/feature' })).toBe(url);
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${url}rpc` }));
    const review = await api.review.get();
    expect(review.target).toMatchObject({ kind: 'branch', branch: 'feature' });
    expect(review.files.map((file) => file.path)).toEqual(['a.ts']);
  });

  test('REQ-MCP-OPEN: opening a target again with another base changes the open Web UI', async () => {
    const url = await openUrl({ cwd: other, base: 'other' });
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${url}rpc` }));
    expect((await api.review.get()).base.name).toBe('other');
    expect(await openUrl({ cwd: other })).toBe(url);
    expect((await api.review.get()).base.name).toBe('origin/main');
  });

  test('REQ-MCP-OPEN: reports both worktree and branch, and a target that cannot be shown', async () => {
    const both = await client.callTool({
      name: 'kaiko_open',
      arguments: { worktree: '.', branch: 'feature' },
    });
    expect(both.isError).toBe(true);
    const missing = await client.callTool({ name: 'kaiko_open', arguments: { branch: 'nothing' } });
    expect(missing).toMatchObject({ isError: true });
    expect(JSON.stringify(missing.content)).toContain('nothing is not a branch');
  });

  test('REQ-GIT-NO-REPOSITORY-CODE: kaiko_open does not take a directory shaped like a bare repository for one', async () => {
    const planted = new GitFixture();
    const tripwire = new Tripwire();
    try {
      planted.commit('one', { 'a.ts': ['a'] });
      const evil = tripwire.plantBareRepository(planted, 'evil');
      const result = await client.callTool({ name: 'kaiko_open', arguments: { cwd: evil } });
      expect(result.isError).toBe(true);
      expect(tripwire.ran).toEqual([]);
    } finally {
      tripwire.dispose();
      planted.dispose();
    }
  });

  test("REQ-MCP-OPEN: a comment on a working tree other than cwd's names it, and one on cwd's own does not", async () => {
    const commentOn = async (args: OpenArgs) => {
      const api: ApiClient = createORPCClient(new RPCLink({ url: `${await openUrl(args)}rpc` }));
      const review = await api.review.get();
      await api.comments.add({
        version: review.files[0]?.version ?? '',
        first: 0,
        last: 0,
        body: 'x',
      });
      const taken = await client.callTool({
        name: 'kaiko_take_feedback',
        arguments: { wait_seconds: 0 },
      });
      return { review, taken: JSON.stringify(taken.structuredContent) };
    };
    const away = await commentOn({ cwd: repo.dir, worktree: `../${other.split('/').at(-1)}` });
    expect(away.review.target).toMatchObject({ kind: 'worktree' });
    const tree = away.review.target.kind === 'worktree' ? away.review.target.worktree : '';
    expect(away.taken).toContain(`in the working tree ${tree} on branch other:`);
    const own = await commentOn({ cwd: other });
    expect(own.taken).not.toContain('in the working tree');
  });

  test('kaiko_take_feedback hands over feedback from every working tree opened', async () => {
    const api: ApiClient = createORPCClient(
      new RPCLink({ url: `${await openUrl({ cwd: other })}rpc` }),
    );
    await api.comments.add({
      version: (await api.review.get()).files[0]?.version ?? '',
      first: 0,
      last: 0,
      body: 'In the other tree',
    });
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
    await api.comments.add({
      version: (await api.review.get()).files[0]?.version ?? '',
      first: 1,
      last: 2,
      body: 'Why this change?',
    });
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
    const added = await api.comments.add({
      version: (await api.review.get()).files[0]?.version ?? '',
      first: 0,
      last: 0,
      body: 'Rename this',
    });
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

  test.todo('REQ-MCP-OPEN: opens the default browser on request');
  test.todo(
    'REQ-MCP-SESSION-BINDING: feedback reaches only the MCP server that opened the Web UI, even when another opens the same working tree',
  );
  test.todo(
    'REQ-MCP-COMMENTS: returns the comments with their places, excerpts, replies and whether they are resolved',
  );
});

describe("Kaiko's MCP server, when its code changes", () => {
  test('REQ-MCP-RELOAD: registers the tools again and starts the app servers again with the new code, at the same URL, telling the client that the tools changed', async () => {
    // The code as imported, whose change the test tells, counting what is done with it.
    const code = await importingLoader().load();
    let changed: () => void = () => undefined;
    let started = 0;
    let registered = 0;
    const loader: McpLoader = {
      load: async () => ({
        startServer: async (options) => {
          started += 1;
          return code.startServer(options);
        },
        registerTools: (mcp, session) => {
          registered += 1;
          return code.registerTools(mcp, session);
        },
      }),
      onChange: (listener) => {
        changed = listener;
      },
      close: async () => undefined,
    };
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await serveMcp(serverSide, {
      version: '0.0.0',
      cwd: repo.dir,
      serve: { dev: false },
      openBrowser: () => undefined,
      loader: loader,
    });
    const reloading = new Client({ name: 'acceptance-test', version: '0.0.0' });
    let toldChanged = 0;
    reloading.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      toldChanged += 1;
    });
    await reloading.connect(clientSide);
    try {
      const open = async () => {
        const result = await reloading.callTool({ name: 'kaiko_open', arguments: {} });
        return JSON.stringify(result.content);
      };
      const before = await open();
      const url = /http:\/\/127\.0\.0\.1:\d+\/[^"\\]+/.exec(before)?.[0] ?? '';
      expect({ started, registered }).toEqual({ started: 1, registered: 1 });

      changed();
      // The restart runs in the background: wait for the new server.
      await expect.poll(() => started, { timeout: 10_000 }).toBe(2);
      expect(registered).toBe(2);
      await expect.poll(() => toldChanged, { timeout: 10_000 }).toBeGreaterThan(0);
      expect((await reloading.listTools()).tools.map((tool) => tool.name)).toContain('kaiko_open');
      expect(await open()).toContain(url);
      const api: ApiClient = createORPCClient(new RPCLink({ url: `${url}rpc` }));
      await expect
        .poll(async () => (await api.review.get()).target.branch, { timeout: 10_000 })
        .toBe('feature');
    } finally {
      await reloading.close();
    }
  }, 30_000);
});
