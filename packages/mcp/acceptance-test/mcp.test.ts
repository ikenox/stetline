import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import type { ApiClient } from '@stetline/api';
import { GhFixture, GitFixture, lines, Tripwire } from '@stetline/git/test-support';
import { importingLoader, serveMcp } from '@stetline/mcp';
import type { McpLoader } from '@stetline/mcp';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';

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
  from_pr?: number;
  remote?: boolean;
};

const openUrl = async (args: OpenArgs = {}): Promise<string> => {
  const result = await client.callTool({ name: 'stetline_open', arguments: args });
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

/** The URL `stetline_feedback_feed` answers: null while nothing is open. */
const feedUrlOrNull = async (mcp: Client = client): Promise<string | null> => {
  const result = await mcp.callTool({ name: 'stetline_feedback_feed', arguments: {} });
  expect(result.isError).not.toBe(true);
  return z.object({ url: z.string().nullable() }).parse(result.structuredContent).url;
};

const feedUrl = async (mcp: Client = client): Promise<string> => {
  const url = await feedUrlOrNull(mcp);
  if (url === null) {
    throw new Error('nothing is open');
  }
  return url;
};

const FeedRead = z.object({
  feedback: z.array(z.object({ text: z.string(), cursor: z.string() })),
  cursor: z.string(),
});
type FeedRead = z.infer<typeof FeedRead>;

/** One read of the feed at `url`, after `after`, waiting up to `wait` seconds. */
const readFeed = async (url: string, after?: string, wait = 0): Promise<FeedRead> => {
  const query = new URLSearchParams({ wait: String(wait) });
  if (after !== undefined) {
    query.set('after', after);
  }
  const response = await fetch(`${url}?${query.toString()}`);
  expect(response.status).toBe(200);
  return FeedRead.parse(await response.json());
};

/** Where `sent` last read the feed. */
let seen: string | undefined;
/** The texts of the feedback sent since the last call, as an adapter reads them. */
const sent = async (): Promise<string[]> => {
  const read = await readFeed(await feedUrl(), seen);
  seen = read.cursor;
  return read.feedback.map((item) => item.text);
};

describe("Stetline's MCP server", () => {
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

  test('REQ-MCP-OPEN: with from_pr, shows the target and the base of a pull request', async () => {
    const gh = new GhFixture();
    vi.stubEnv('PATH', gh.path);
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    try {
      const tip = repo.git('rev-parse', 'other');
      repo.git('update-ref', 'refs/remotes/origin/other', tip);
      gh.pullRequest(12, 'other', 'main', tip);
      // The working tree the branch is checked out in, not the caller's.
      expect(await openUrl({ from_pr: 12 })).toBe(await openUrl({ worktree: other }));
      expect(await openUrl({ from_pr: 12, remote: true })).toBe(
        await openUrl({ branch: 'origin/other' }),
      );
      for (const args of [
        { from_pr: 13 },
        { from_pr: 12, base: 'main' },
        { from_pr: 12, branch: 'other' },
        { from_pr: 12, worktree: other },
        { remote: true },
      ]) {
        const result = await client.callTool({ name: 'stetline_open', arguments: args });
        expect(result.isError, JSON.stringify(args)).toBe(true);
      }
    } finally {
      repo.git('remote', 'remove', 'origin');
      repo.setMainline(repo.git('rev-parse', 'main'));
      vi.unstubAllEnvs();
      gh.dispose();
    }
  });

  test('REQ-MCP-OPEN: shows the working tree that holds the given directory', async () => {
    const root = repo.git('-C', other, 'rev-parse', '--show-toplevel');
    const url = await openUrl({ cwd: other });
    expect(url).not.toBe(await openUrl());
    expect(await openUrl({ cwd: root })).toBe(url);
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${url}rpc` }));
    const review = await api.review.get();
    expect(review.target).toMatchObject({ kind: 'worktree', worktree: root, branch: 'other' });
    expect(review.files.map((file) => file.path)).toEqual(['b.ts']);
  });

  test('REQ-MCP-OPEN: without a directory, shows the working tree the server was started in', async () => {
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${await openUrl()}rpc` }));
    expect((await api.review.get()).target).toMatchObject({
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
      name: 'stetline_open',
      arguments: { worktree: '.', branch: 'feature' },
    });
    expect(both.isError).toBe(true);
    const missing = await client.callTool({
      name: 'stetline_open',
      arguments: { branch: 'nothing' },
    });
    expect(missing).toMatchObject({ isError: true });
    expect(JSON.stringify(missing.content)).toContain('nothing is not a branch');
  });

  test('REQ-GIT-NO-REPOSITORY-CODE: stetline_open does not take a directory shaped like a bare repository for one', async () => {
    const planted = new GitFixture();
    const tripwire = new Tripwire();
    try {
      planted.commit('one', { 'a.ts': ['a'] });
      const evil = tripwire.plantBareRepository(planted, 'evil');
      const result = await client.callTool({ name: 'stetline_open', arguments: { cwd: evil } });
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
      return { review, taken: (await sent()).join('\n') };
    };
    const away = await commentOn({ cwd: repo.dir, worktree: `../${other.split('/').at(-1)}` });
    expect(away.review.target).toMatchObject({ kind: 'worktree' });
    const tree = away.review.target.kind === 'worktree' ? away.review.target.worktree : '';
    expect(away.taken).toContain(`in the working tree ${tree} on branch other:`);
    const own = await commentOn({ cwd: other });
    expect(own.taken).not.toContain('in the working tree');
  });

  test('REQ-MCP-FEEDBACK-FEED: the feed has the feedback from every target opened, in the order sent', async () => {
    await sent();
    for (const [args, body] of [
      [{ cwd: other }, 'In the other tree'],
      [{}, 'In this tree'],
    ] as const) {
      const api: ApiClient = createORPCClient(new RPCLink({ url: `${await openUrl(args)}rpc` }));
      await api.comments.add({
        version: (await api.review.get()).files[0]?.version ?? '',
        first: 0,
        last: 0,
        body,
      });
    }
    const texts = await sent();
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain('In the other tree');
    expect(texts[1]).toContain('In this tree');
  });

  test('REQ-MCP-FEEDBACK-FEED: a read answers a comment as soon as it is sent, and none after its wait', async () => {
    const url = await feedUrl();
    const { cursor } = await readFeed(url);
    expect(await readFeed(url, cursor)).toEqual({ feedback: [], cursor });
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${await openUrl()}rpc` }));
    const waiting = readFeed(url, cursor, 20);
    const started = Date.now();
    await api.comments.add({
      version: (await api.review.get()).files[0]?.version ?? '',
      first: 1,
      last: 2,
      body: 'Why this change?',
    });
    const read = await waiting;
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(read.feedback).toHaveLength(1);
    expect(read.feedback[0]?.text).toContain('Why this change?');
    expect((await readFeed(url, read.cursor)).feedback).toEqual([]);
  });

  test('REQ-MCP-FEEDBACK-FEED: reading takes nothing away, so every reader gets all of it', async () => {
    const url = await feedUrl();
    const { cursor } = await readFeed(url);
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${await openUrl()}rpc` }));
    await api.comments.add({
      version: (await api.review.get()).files[0]?.version ?? '',
      first: 0,
      last: 0,
      body: 'Read twice',
    });
    // An agent calling the tool and reading the feed by mistake, then the adapter.
    const byMistake = await readFeed(await feedUrl(), cursor);
    const byAdapter = await readFeed(url, cursor);
    expect(byAdapter).toEqual(byMistake);
    expect(byAdapter.feedback.map((item) => item.text).join()).toContain('Read twice');
    // Without a cursor, or with one of another server's feed, a read starts from the first.
    const all = await readFeed(url);
    expect(await readFeed(url, 'another-feed.3')).toEqual(all);
    expect(all.feedback.length).toBeGreaterThan(byAdapter.feedback.length);
  });

  test('REQ-MCP-FEEDBACK-FEED: the feed answers only at its URL, with its token', async () => {
    await openUrl();
    const url = new URL(await feedUrl());
    expect(url.hostname).toBe('127.0.0.1');
    const [, token] = url.pathname.split('/');
    expect(token?.length).toBeGreaterThanOrEqual(32);
    expect((await fetch(new URL(url.pathname.replace(token ?? '', 'wrong'), url))).status).toBe(
      404,
    );
  });

  test("REQ-MCP-REPLY: stetline_reply adds the agent's reply to the comment with the ID, without resolving it", async () => {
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
    await sent();
    const result = await client.callTool({
      name: 'stetline_reply',
      arguments: { comment_id: id, body: 'Renamed it.' },
    });
    expect(result.isError).not.toBe(true);
    const comment = (await api.review.get()).comments.find((shown) => shown.id === id);
    expect(comment).toMatchObject({
      resolved: false,
      replies: [{ author: 'agent', body: 'Renamed it.' }],
    });
    // The agent's own reply is not sent back to it.
    expect(await sent()).toEqual([]);
  });

  test('REQ-MCP-REPLY: stetline_reply reports a comment that does not exist', async () => {
    await openUrl();
    const result = await client.callTool({
      name: 'stetline_reply',
      arguments: { comment_id: 'missing', body: 'x' },
    });
    expect(result.isError).toBe(true);
  });

  test('REQ-MCP-GROUP: stetline_group shows the changes in the groups it names, keeping the base', async () => {
    const api: ApiClient = createORPCClient(
      new RPCLink({ url: `${await openUrl({ base: 'feature~1' })}rpc` }),
    );
    const result = await client.callTool({
      name: 'stetline_group',
      arguments: {
        cwd: repo.dir,
        groups: [{ title: 'Core', summary: '**A2**', items: ['a.ts:2'] }],
      },
    });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result.content)).toContain('Every changed line is in a group.');
    // It asks the agent to keep the groups up to date from then on.
    expect(JSON.stringify(result.content)).toMatch(
      /When you change the code .* with stetline_update_group/,
    );
    const review = await api.review.get();
    expect(review.base.name).toBe('feature~1');
    expect(review.grouping?.groups).toMatchObject([
      { title: 'Core', summary: '**A2**', files: [{ file: 0 }] },
    ]);
    expect(review.grouping?.ungroupedLines).toBe(0);
  });

  test('REQ-MCP-GROUP: stetline_group puts a line named for two groups in the later one, and says so', async () => {
    const result = await client.callTool({
      name: 'stetline_group',
      arguments: {
        cwd: repo.dir,
        groups: [
          { title: 'One', summary: '', items: ['a.ts:2'] },
          { title: 'Two', summary: '', items: ['a.ts'] },
        ],
      },
    });
    expect(result.isError).not.toBe(true);
    const text = JSON.stringify(result.content);
    expect(text).toContain('Named for \\"One\\", but in a later group');
    expect(text).toContain('- a.ts:2');
    expect(text).toContain(': One (no changed lines now)');
  });

  test('REQ-MCP-GROUP: stetline_group names what the diff does not have, and keeps the grouping there was', async () => {
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${await openUrl()}rpc` }));
    const before = (await api.review.get()).grouping;
    const result = await client.callTool({
      name: 'stetline_group',
      arguments: {
        cwd: repo.dir,
        groups: [{ title: 'Missing', summary: '', items: ['missing.ts'] }],
      },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('missing.ts is not a changed file');
    expect((await api.review.get()).grouping).toEqual(before);
  });

  test('REQ-MCP-GET-GROUPS, REQ-MCP-CREATE-GROUP, REQ-MCP-UPDATE-GROUP, REQ-MCP-DELETE-GROUP: the groups are read and changed by their IDs, keeping the base', async () => {
    const api: ApiClient = createORPCClient(
      new RPCLink({ url: `${await openUrl({ base: 'feature~1' })}rpc` }),
    );
    const read = async () => {
      const result = await client.callTool({
        name: 'stetline_get_groups',
        arguments: { cwd: repo.dir },
      });
      const [first] = z.array(z.object({ text: z.string() })).parse(result.content);
      return z
        .object({
          groups: z.array(z.object({ id: z.string(), title: z.string(), items: z.unknown() })),
          ungrouped: z.array(z.string()),
        })
        .parse(JSON.parse(first?.text ?? ''));
    };
    await client.callTool({
      name: 'stetline_group',
      arguments: { cwd: repo.dir, groups: [{ title: 'Core', summary: '', items: ['a.ts'] }] },
    });
    repo.write({ 'a.ts': ['a1', 'A2', 'a3', 'a4'] });
    try {
      const before = await read();
      expect(before).toMatchObject({
        groups: [{ title: 'Core', items: ['a.ts:2'] }],
        ungrouped: ['a.ts:4'],
      });
      const id = before.groups[0]?.id ?? '';
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: { cwd: repo.dir, ...args } });
        return { isError: result.isError === true, text: JSON.stringify(result.content) };
      };
      const updated = await call('stetline_update_group', {
        id,
        title: 'Center',
        add_items: ['a.ts:4'],
        file_order: [{ file: 'a.ts' }],
      });
      expect(updated.isError).toBe(false);
      expect(updated.text).toContain('Every changed line is in a group.');
      expect(updated.text).toContain(`- ${id}: Center`);
      const created = await call('stetline_create_group', {
        title: 'New',
        summary: '',
        items: ['a.ts:4'],
        before: id,
      });
      expect(created.isError).toBe(false);
      expect(created.text).toContain('Moved here from \\"Center\\":\\n- a.ts:4');
      const review = await api.review.get();
      expect(review.base.name).toBe('feature~1');
      expect(review.grouping?.groups.map((group) => group.title)).toEqual(['New', 'Center']);
      expect((await read()).groups).toMatchObject([{ items: ['a.ts:4'] }, { items: ['a.ts:2'] }]);
      expect(await call('stetline_delete_group', { id })).toMatchObject({
        isError: false,
        text: expect.stringContaining('- a.ts:2'),
      });
      expect((await api.review.get()).grouping?.groups).toMatchObject([{ title: 'New' }]);
      const [left] = (await read()).groups;
      // What the tool does not have is not passed over.
      const misspelled = await call('stetline_update_group', { id: left?.id, items: ['a.ts:2'] });
      expect(misspelled).toMatchObject({ isError: true, text: expect.stringContaining('items') });
      // A group whose lines all moved stays, and is told from the others.
      const emptied = await call('stetline_create_group', {
        title: 'All',
        summary: '',
        items: ['a.ts'],
      });
      expect(emptied.text).toContain(`- ${left?.id}: New (no changed lines now)`);
      await call('stetline_delete_group', { id: (await read()).groups[1]?.id });
      // The group is gone: nothing can be done with it, and what is there stays.
      for (const refused of [
        await call('stetline_update_group', { id, title: 'x' }),
        await call('stetline_create_group', {
          title: 'x',
          summary: '',
          items: ['a.ts'],
          before: id,
        }),
        await call('stetline_delete_group', { id }),
      ]) {
        expect(refused).toMatchObject({
          isError: true,
          text: expect.stringContaining('there is no group with this ID'),
        });
      }
      expect((await read()).groups).toMatchObject([{ title: 'New' }]);
    } finally {
      repo.write({ 'a.ts': ['a1', 'A2', 'a3'] });
    }
  });

  test.each([
    { name: 'stetline_group', args: { groups: [{ title: 'x', summary: '', items: ['a.ts'] }] } },
    { name: 'stetline_annotate', args: { notes: [] } },
    { name: 'stetline_mark', args: { items: ['a.ts'] } },
    { name: 'stetline_get_groups', args: {} },
    { name: 'stetline_create_group', args: { title: 'x', summary: '', items: ['a.ts'] } },
    { name: 'stetline_update_group', args: { id: 'x', title: 'x' } },
    { name: 'stetline_delete_group', args: { id: 'x' } },
  ])(
    'REQ-MCP-GROUP, REQ-MCP-NOTE, REQ-MCP-MARK, REQ-MCP-GET-GROUPS, REQ-MCP-CREATE-GROUP, REQ-MCP-UPDATE-GROUP, REQ-MCP-DELETE-GROUP: $name needs cwd, as an absolute path',
    async ({ name, args }) => {
      for (const given of [args, { ...args, cwd: '.' }]) {
        const result = await client.callTool({ name, arguments: given });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain('cwd');
      }
    },
  );

  test('REQ-MCP-GET-GROUPS: says when there is no grouping', async () => {
    const result = await client.callTool({
      name: 'stetline_get_groups',
      arguments: { cwd: other },
    });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result.content)).toContain('groups\\": null');
  });

  test('REQ-MCP-NOTE: stetline_annotate shows the notes on their lines, keeping the base, and an empty list removes them', async () => {
    const api: ApiClient = createORPCClient(
      new RPCLink({ url: `${await openUrl({ base: 'feature~1' })}rpc` }),
    );
    const result = await client.callTool({
      name: 'stetline_annotate',
      arguments: { cwd: repo.dir, notes: [{ at: 'a.ts:2', body: 'Read by **b**' }] },
    });
    expect(result.isError).not.toBe(true);
    const review = await api.review.get();
    expect(review.base.name).toBe('feature~1');
    expect(review.notes).toMatchObject([{ body: 'Read by **b**', file: 0, outdated: false }]);
    await client.callTool({ name: 'stetline_annotate', arguments: { cwd: repo.dir, notes: [] } });
    expect((await api.review.get()).notes).toEqual([]);
  });

  test('REQ-MCP-NOTE: stetline_annotate names what the diff does not have', async () => {
    await openUrl();
    const result = await client.callTool({
      name: 'stetline_annotate',
      arguments: { cwd: repo.dir, notes: [{ at: 'missing.ts', body: 'x' }] },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('missing.ts is not a changed file');
    const both = await client.callTool({
      name: 'stetline_annotate',
      arguments: { cwd: repo.dir, worktree: '.', branch: 'feature', notes: [] },
    });
    expect(both.isError).toBe(true);
  });

  test('REQ-MCP-MARK: stetline_mark marks the lines it names as reviewed and back, keeping the base, and says how many', async () => {
    const api: ApiClient = createORPCClient(
      new RPCLink({ url: `${await openUrl({ base: 'feature~1' })}rpc` }),
    );
    const mark = async (args: Record<string, unknown>) => {
      const result = await client.callTool({
        name: 'stetline_mark',
        arguments: { cwd: repo.dir, ...args },
      });
      return { isError: result.isError === true, text: JSON.stringify(result.content) };
    };
    // The removed line shown before a.ts:2 goes with it.
    expect(await mark({ items: ['a.ts:2'] })).toMatchObject({
      isError: false,
      text: expect.stringContaining('Marked 2 changed lines as reviewed.'),
    });
    const review = await api.review.get();
    expect(review.base.name).toBe('feature~1');
    expect(review.files[0]?.progress).toEqual({ reviewed: 2, total: 2 });
    expect((await mark({ items: ['a.ts'] })).text).toContain(
      'Marked 0 changed lines as reviewed. 2 already were.',
    );
    expect((await mark({ items: ['a.ts'], reviewed: false })).text).toContain(
      'Marked 2 changed lines as unreviewed.',
    );
    expect((await api.review.get()).files[0]?.progress).toEqual({ reviewed: 0, total: 2 });
  });

  test('REQ-MCP-MARK: stetline_mark names what the diff does not have, and an argument it does not have, marking nothing', async () => {
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${await openUrl()}rpc` }));
    for (const { args, problem } of [
      { args: { items: ['a.ts', 'missing.ts'] }, problem: 'missing.ts is not a changed file' },
      { args: { items: ['a.ts'], review: false }, problem: 'review' },
      { args: { items: ['a.ts'], worktree: '.', branch: 'feature' }, problem: 'branch' },
    ]) {
      const result = await client.callTool({
        name: 'stetline_mark',
        arguments: { cwd: repo.dir, ...args },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain(problem);
    }
    expect((await api.review.get()).files[0]?.progress.reviewed).toBe(0);
  });

  test.todo('REQ-MCP-OPEN: opens the default browser on request');
  test.todo(
    'REQ-MCP-SESSION-BINDING: feedback reaches only the MCP server that opened the Web UI, even when another opens the same working tree',
  );
  test.todo(
    'REQ-MCP-COMMENTS: returns the comments with their places, excerpts, replies and whether they are resolved',
  );
});

describe("Stetline's MCP server, before it opens anything", () => {
  test('REQ-MCP-FEEDBACK-FEED: there is no feed until a target is opened, and then there is', async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await serveMcp(serverSide, {
      version: '0.0.0',
      cwd: repo.dir,
      serve: { dev: false },
      openBrowser: () => undefined,
      loader: importingLoader(),
    });
    const fresh = new Client({ name: 'acceptance-test', version: '0.0.0' });
    await fresh.connect(clientSide);
    try {
      expect(await feedUrlOrNull(fresh)).toBeNull();
      await fresh.callTool({ name: 'stetline_open', arguments: {} });
      expect((await readFeed(await feedUrl(fresh))).feedback).toEqual([]);
    } finally {
      await fresh.close();
    }
  });
});

describe("Stetline's MCP server, when its code changes", () => {
  test('REQ-MCP-RELOAD, REQ-MCP-FEEDBACK-FEED: registers the tools again and starts the app servers again with the new code, at the same URL, telling the client that the tools changed; the feedback feed stays as it was', async () => {
    // The code as imported, whose change the test tells, counting what is done with it.
    const code = await importingLoader().load();
    let changed: () => void = () => undefined;
    let started = 0;
    let registered = 0;
    const loader: McpLoader = {
      load: async () => ({
        startAppServer: async (options) => {
          started += 1;
          return code.startAppServer(options);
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
        const result = await reloading.callTool({ name: 'stetline_open', arguments: {} });
        return JSON.stringify(result.content);
      };
      const before = await open();
      const url = /http:\/\/127\.0\.0\.1:\d+\/[^"\\]+/.exec(before)?.[0] ?? '';
      expect({ started, registered }).toEqual({ started: 1, registered: 1 });
      const feed = await feedUrl(reloading);
      const { cursor } = await readFeed(feed);

      changed();
      // The restart runs in the background: wait for the new server.
      await expect.poll(() => started, { timeout: 10_000 }).toBe(2);
      expect(registered).toBe(2);
      await expect.poll(() => toldChanged, { timeout: 10_000 }).toBeGreaterThan(0);
      expect((await reloading.listTools()).tools.map((tool) => tool.name)).toContain(
        'stetline_open',
      );
      expect(await open()).toContain(url);
      const api: ApiClient = createORPCClient(new RPCLink({ url: `${url}rpc` }));
      await expect
        .poll(async () => (await api.review.get()).target.branch, { timeout: 10_000 })
        .toBe('feature');
      // The feed keeps its URL and where a reader was: what the new server sends follows on.
      expect(await feedUrl(reloading)).toBe(feed);
      await api.comments.add({
        version: (await api.review.get()).files[0]?.version ?? '',
        first: 0,
        last: 0,
        body: 'After the reload',
      });
      const read = await readFeed(feed, cursor);
      expect(read.feedback).toHaveLength(1);
      expect(read.feedback[0]?.text).toContain('After the reload');
    } finally {
      await reloading.close();
    }
  }, 30_000);
});
