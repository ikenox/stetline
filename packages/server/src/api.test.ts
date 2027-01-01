import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { createRouterClient } from '@orpc/server';
import type { ApiClient } from '@stetline/api';
import { GitRepository } from '@stetline/git';
import { GitFixture, lines } from '@stetline/git/test-support';
import { SqliteReviewStore } from '@stetline/sqlite';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { startAppServer } from './index';
import type { AppServer, PullRequest } from './index';
import { nodeCommandRunner } from './node-command-runner';
import { createReviewApi } from './review-api';

let repo: GitFixture;
let server: AppServer;
/** Where `sent` last read the server's feedback log; another server's log reads from its start. */
let cursor: string | undefined;
/** The feedback the server sent since the last call, as an adapter reads it. */
const sent = () => {
  const read = server.feedback.read(cursor);
  cursor = read.cursor;
  return read.feedback;
};
let api: ApiClient;
/** The version of the file the tests' row numbers are read from. */
let version: string;

beforeEach(async () => {
  repo = new GitFixture();
  const base = repo.commit('base', { 'a.ts': lines('a', 3) });
  repo.setMainline(base);
  repo.git('checkout', '--quiet', '-b', 'feature');
  repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'] });
  server = await startAppServer({ openBrowser: () => undefined, cwd: repo.dir });
  api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
  const review = await api.review.get();
  version = review.files[0]?.version ?? '';
});

afterEach(async () => {
  await server.close();
  repo.dispose();
});

describe('review API', () => {
  test('shows the branch changes by default; rows come per file, with full hunk headers', async () => {
    const review = await api.review.get();
    expect(review.target).toEqual({
      kind: 'worktree',
      worktree: repo.git('rev-parse', '--show-toplevel'),
      branch: 'feature',
      commit: repo.git('rev-parse', 'HEAD'),
      uncommitted: false,
      unpushed: false,
    });
    expect(review.base).toEqual({
      name: 'origin/main',
      commit: repo.git('rev-parse', 'origin/main'),
    });
    expect(review.files).toEqual([
      expect.objectContaining({
        path: 'a.ts',
        rowCount: 4,
        additions: 1,
        deletions: 1,
        progress: { reviewed: 0, total: 2 },
      }),
    ]);
    expect(JSON.stringify(review)).not.toContain('A2');
    const diff = await api.review.file({ version });
    expect(diff.hunks.map((hunk) => hunk.header)).toEqual(['@@ -1,3 +1,3 @@']);
    expect(diff.rows.filter((row) => row.kind !== 'context').map((row) => row.text)).toEqual([
      'a2',
      'A2',
    ]);
  });

  test('a mark returns only the rows it changed, and the change is kept in the database', async () => {
    const rows = (await api.review.file({ version })).rows;
    const row = rows.findIndex((r) => r.text === 'A2');
    const after = await api.review.mark({
      version,
      ranges: [{ first: row, last: row }],
      reviewed: true,
    });
    expect(after.changes).toEqual([{ version, first: row, last: row, reviewed: true }]);
    expect(after.review.files[0]?.progress).toEqual({ reviewed: 1, total: 2 });

    const all = await api.review.mark({
      version,
      ranges: [{ first: 0, last: rows.length - 1 }],
      reviewed: true,
    });
    expect(all.changes).toEqual([{ version, first: row - 1, last: row - 1, reviewed: true }]);
    const cleared = await api.review.mark({
      version,
      ranges: [{ first: 0, last: rows.length - 1 }],
      reviewed: false,
    });
    expect(cleared.changes).toEqual([{ version, first: row - 1, last: row, reviewed: false }]);
    await api.review.mark({ version, ranges: [{ first: row, last: row }], reviewed: true });

    await server.close();
    server = await startAppServer({ openBrowser: () => undefined, cwd: repo.dir });
    api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    expect((await api.review.file({ version })).rows[row]?.markedBy).toBe('user');
  });

  test('rejects a mark outside the file or with a reversed range', async () => {
    await expect(
      api.review.mark({ version, ranges: [{ first: 0, last: 99 }], reviewed: true }),
    ).rejects.toMatchObject({ code: 'OUT_OF_RANGE' });
    await expect(
      api.review.mark({ version, ranges: [{ first: 2, last: 1 }], reviewed: true }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  test('rejects a version no file of the review has', async () => {
    await expect(api.review.file({ version: 'nothing' })).rejects.toMatchObject({ code: 'STALE' });
  });

  test('gives each file a version that names its diff, and each row its anchor', async () => {
    // The same diff loaded again has the same version, and its rows the same anchors.
    const rows = (await api.review.file({ version })).rows;
    expect(rows.every((row) => row.anchor !== null)).toBe(true);
    await server.close();
    server = await startAppServer({ openBrowser: () => undefined, cwd: repo.dir });
    api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    expect((await api.review.get()).files[0]?.version).toBe(version);
    expect((await api.review.file({ version })).rows.map((row) => row.anchor)).toEqual(
      rows.map((row) => row.anchor),
    );
    // A review mark is no part of the version.
    await api.review.mark({
      version,
      ranges: [{ first: 0, last: rows.length - 1 }],
      reviewed: true,
    });
    expect((await api.review.get()).files[0]?.version).toBe(version);
  });

  test("sends a comment and the reviewer's replies to the feedback log at once", async () => {
    const added = await api.comments.add({ version, first: 1, last: 2, body: 'Why?' });
    const id = added.comments[0]?.id ?? '';
    expect(sent()).toMatchObject([{ text: expect.stringContaining('Why?') as unknown }]);
    await api.comments.reply({ id, body: 'Not that', readUpTo: 0 });
    expect(sent()).toMatchObject([{ text: expect.stringContaining('Not that') as unknown }]);
    await expect(
      api.comments.reply({ id: 'missing', body: 'x', readUpTo: 0 }),
    ).rejects.toMatchObject({ code: 'COMMENT_NOT_FOUND' });
  });

  test('resolves and deletes comments', async () => {
    const added = await api.comments.add({ version, first: 1, last: 2, body: 'Why?' });
    const id = added.comments[0]?.id ?? '';
    expect(
      (await api.comments.resolve({ id, resolved: true, readUpTo: 0 })).comments[0]?.resolved,
    ).toBe(true);
    expect((await api.comments.delete({ id })).comments).toEqual([]);
  });

  test("an agent's reply shows in the review and tells open Web UIs that the comments changed", async () => {
    const added = await api.comments.add({ version, first: 1, last: 2, body: 'Why?' });
    const id = added.comments[0]?.id ?? '';
    const controller = new AbortController();
    const changes = await api.review.changes(undefined, { signal: controller.signal });
    const next = changes.next();
    expect(await server.reply(id, 'Fixed.')).toBe(true);
    expect(await next).toEqual({ done: false, value: { kind: 'comments' } });
    controller.abort();
    expect((await api.review.get()).comments[0]?.replies).toMatchObject([
      { author: 'agent', body: 'Fixed.' },
    ]);
    expect(sent()).toHaveLength(1);
    expect(await server.reply('missing', 'x')).toBe(false);
  });

  test('a comment whose rows were rewritten is outdated in the file it was written on', async () => {
    const added = await api.comments.add({ version, first: 2, last: 2, body: 'Why?' });
    expect(added.comments[0]?.location).toEqual({
      kind: 'current',
      file: 0,
      firstRow: 2,
      lastRow: 2,
    });
    const controller = new AbortController();
    const changes = await api.review.changes(undefined, { signal: controller.signal });
    const next = changes.next();
    repo.commit('rewrite', { 'a.ts': ['a1', 'B2', 'a3'] });
    expect(await next).toEqual({ done: false, value: { kind: 'loaded' } });
    controller.abort();
    expect((await api.review.get()).comments[0]).toMatchObject({
      location: { kind: 'outdated', file: 0 },
      origin: { path: 'a.ts', excerpt: [{ kind: 'add', text: 'A2' }] },
    });
  });

  test('reads the sides of a file from their blobs', async () => {
    const [file] = (await api.review.get()).files;
    expect(file?.oldBlob).toBe(repo.git('rev-parse', 'origin/main:a.ts').trim());
    expect(file?.newBlob).toBe(repo.git('rev-parse', 'HEAD:a.ts').trim());
    const read = (blob: string, lines: number) => api.source.read({ blob, lines });
    await expect(read(file?.oldBlob ?? '', 2)).resolves.toEqual({ kind: 'text', text: 'a1\na2' });
    await expect(read(file?.newBlob ?? '', 3)).resolves.toEqual({
      kind: 'text',
      text: 'a1\nA2\na3',
    });
    // A commit is no blob.
    await expect(read(repo.git('rev-parse', 'HEAD').trim(), 1)).resolves.toEqual({
      kind: 'missing',
    });
    await expect(read('HEAD', 1)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(read(file?.newBlob ?? '', 0)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  test('names no blob on a side a file is not on', async () => {
    repo.commit('add b', { 'b.ts': ['b1'] });
    repo.git('rm', '--quiet', 'a.ts');
    repo.git('commit', '--quiet', '-m', 'remove a');
    await server.close();
    server = await startAppServer({ openBrowser: () => undefined, cwd: repo.dir });
    api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    const files = (await api.review.get()).files;
    expect(
      files.map(({ path, oldBlob, newBlob }) => [path, oldBlob === null, newBlob === null]),
    ).toEqual([
      ['a.ts', false, true],
      ['b.ts', true, false],
    ]);
  });

  test('opens another base or target and tells open Web UIs to read it again', async () => {
    const controller = new AbortController();
    const changes = await api.review.changes(undefined, { signal: controller.signal });
    const next = changes.next();
    await server.open({ base: 'HEAD', target: { kind: 'worktree' } });
    expect(await next).toEqual({ done: false, value: { kind: 'loaded' } });
    controller.abort();
    const review = await api.review.get();
    expect(review.base.name).toBe('HEAD');
    expect(review.files).toEqual([]);
  });

  test('reports a target that cannot be shown, and keeps the one shown', async () => {
    await expect(server.open({ target: { kind: 'branch', name: 'nothing' } })).rejects.toThrow(
      'nothing is not a branch',
    );
    expect((await api.review.get()).target.kind).toBe('worktree');
    await server.close();
    server = await startAppServer({
      openBrowser: () => undefined,
      cwd: repo.dir,
      spec: { base: 'nothing', target: { kind: 'worktree' } },
    });
    api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    await expect(api.review.get()).rejects.toMatchObject({ code: 'TARGET_UNAVAILABLE' });
  });

  test('tells a pull request that cannot be looked up from there being none', async () => {
    let found: () => Promise<readonly PullRequest[]> = () => Promise.resolve([]);
    await server.close();
    server = await startAppServer({
      openBrowser: () => undefined,
      cwd: repo.dir,
      pullRequests: { find: () => found(), branches: () => Promise.reject(new Error('not used')) },
    });
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    await expect(api.review.pullRequest()).resolves.toBeNull();
    found = () => Promise.reject(new Error('offline'));
    await expect(api.review.pullRequest()).rejects.toMatchObject({
      code: 'PULL_REQUEST_UNAVAILABLE',
      message: 'offline',
    });
  });

  test('rejects invalid input', async () => {
    await expect(
      api.review.mark({ version, ranges: [{ first: -1, last: 0 }], reviewed: true }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

describe('loading the review again', () => {
  test('REQ-SERVER-WATCH: answers calls with the review as it was while it loads, and keeps their marks', async () => {
    /** While set, taking a snapshot waits for it, as a load that takes long. */
    let held: PromiseWithResolvers<undefined> | undefined;
    const loading = Promise.withResolvers<undefined>();
    const local = new GitRepository(
      {
        run: async (argv, options) => {
          if (held !== undefined && argv.includes('read-tree')) {
            loading.resolve(undefined);
            await held.promise;
          }
          return nodeCommandRunner.run(argv, options);
        },
      },
      repo.dir,
    );
    const store = SqliteReviewStore.open(join(repo.dir, '.git', 'other.db'));
    let changed: (() => Promise<void>) | undefined;
    const { router, close } = createReviewApi(
      {
        local,
        store,
        feedback: { send: () => Promise.resolve() },
        clock: { now: () => Promise.resolve(Date.now()) },
        newId: () => crypto.randomUUID(),
      },
      undefined,
      {
        openBrowser: () => undefined,
        editors: { default: () => Promise.resolve(null), setDefault: () => Promise.resolve() },
        watch: (onChange) => {
          changed = onChange;
          return { close: () => undefined, watching: () => [] };
        },
      },
    );
    const direct = createRouterClient(router);
    try {
      const shown = await direct.review.get();
      const file = shown.files[0];
      repo.write({ 'b.ts': ['b1'] });
      held = Promise.withResolvers<undefined>();
      const followed = changed?.();
      await loading.promise;

      const { review } = await direct.review.mark({
        version: file?.version ?? '',
        ranges: [{ first: 0, last: (file?.rowCount ?? 0) - 1 }],
        reviewed: true,
      });
      expect(review.files.map((each) => [each.path, each.progress.reviewed])).toEqual([
        ['a.ts', 2],
      ]);

      held.resolve(undefined);
      await followed;
      const after = await direct.review.get();
      expect(after.files.map((each) => [each.path, each.progress.reviewed])).toEqual([
        ['a.ts', 2],
        ['b.ts', 0],
      ]);
    } finally {
      held?.resolve(undefined);
      close();
      store.close();
    }
  });
});
