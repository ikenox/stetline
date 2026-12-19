import type { ApiClient } from '@kaiko/api';
import { GitFixture, lines } from '@kaiko/git/test-support';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { startServer } from './index';
import type { KaikoServer } from './index';

let repo: GitFixture;
let server: KaikoServer;
let api: ApiClient;
/** The revisions of the review the tests' file and row numbers are read from. */
let revisions: { readonly old: string; readonly new: string };

beforeEach(async () => {
  repo = new GitFixture();
  const base = repo.commit('base', { 'a.ts': lines('a', 3) });
  repo.setMainline(base);
  repo.git('checkout', '--quiet', '-b', 'feature');
  repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'] });
  server = await startServer({ openBrowser: () => undefined, cwd: repo.dir });
  api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
  ({ revisions } = await api.review.get());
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
    const diff = await api.review.file({ revisions, file: 0 });
    expect(diff.hunks.map((hunk) => hunk.header)).toEqual(['@@ -1,3 +1,3 @@']);
    expect(diff.rows.filter((row) => row.kind !== 'context').map((row) => row.text)).toEqual([
      'a2',
      'A2',
    ]);
  });

  test('a mark returns only the rows it changed, and the change is kept in the database', async () => {
    const rows = (await api.review.file({ revisions, file: 0 })).rows;
    const row = rows.findIndex((r) => r.text === 'A2');
    const after = await api.review.mark({
      revisions,
      file: 0,
      first: row,
      last: row,
      reviewed: true,
    });
    expect(after.changes).toEqual([{ file: 0, first: row, last: row, reviewed: true }]);
    expect(after.review.files[0]?.progress).toEqual({ reviewed: 1, total: 2 });

    const all = await api.review.mark({
      revisions,
      file: 0,
      first: 0,
      last: rows.length - 1,
      reviewed: true,
    });
    expect(all.changes).toEqual([{ file: 0, first: row - 1, last: row - 1, reviewed: true }]);
    const cleared = await api.review.mark({
      revisions,
      file: 0,
      first: 0,
      last: rows.length - 1,
      reviewed: false,
    });
    expect(cleared.changes).toEqual([{ file: 0, first: row - 1, last: row, reviewed: false }]);
    await api.review.mark({ revisions, file: 0, first: row, last: row, reviewed: true });

    await server.close();
    server = await startServer({ openBrowser: () => undefined, cwd: repo.dir });
    api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    expect((await api.review.file({ revisions, file: 0 })).rows[row]?.reviewed).toBe(true);
  });

  test('rejects a mark outside the file or with a reversed range', async () => {
    await expect(
      api.review.mark({ revisions, file: 0, first: 0, last: 99, reviewed: true }),
    ).rejects.toMatchObject({ code: 'OUT_OF_RANGE' });
    await expect(
      api.review.mark({ revisions, file: 0, first: 2, last: 1, reviewed: true }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  test('rejects a file out of range', async () => {
    await expect(api.review.file({ revisions, file: 5 })).rejects.toMatchObject({
      code: 'OUT_OF_RANGE',
    });
  });

  test("sends a comment and the reviewer's replies to the feedback queue at once", async () => {
    const added = await api.comments.add({ revisions, file: 0, first: 1, last: 2, body: 'Why?' });
    const id = added.comments[0]?.id ?? '';
    expect(server.feedback.take()).toEqual([
      { mode: 'submit', text: expect.stringContaining('Why?') as unknown },
    ]);
    await api.comments.reply({ id, body: 'Not that', readUpTo: 0 });
    expect(server.feedback.take()).toEqual([
      { mode: 'submit', text: expect.stringContaining('Not that') as unknown },
    ]);
    await expect(
      api.comments.reply({ id: 'missing', body: 'x', readUpTo: 0 }),
    ).rejects.toMatchObject({ code: 'COMMENT_NOT_FOUND' });
  });

  test('resolves and deletes comments', async () => {
    const added = await api.comments.add({ revisions, file: 0, first: 1, last: 2, body: 'Why?' });
    const id = added.comments[0]?.id ?? '';
    expect(
      (await api.comments.resolve({ id, resolved: true, readUpTo: 0 })).comments[0]?.resolved,
    ).toBe(true);
    expect((await api.comments.delete({ id })).comments).toEqual([]);
  });

  test("an agent's reply shows in the review and tells open Web UIs that the comments changed", async () => {
    const added = await api.comments.add({ revisions, file: 0, first: 1, last: 2, body: 'Why?' });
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
    expect(server.feedback.take()).toHaveLength(1);
    expect(await server.reply('missing', 'x')).toBe(false);
  });

  test('a comment whose rows were rewritten is outdated in the file it was written on', async () => {
    const added = await api.comments.add({ revisions, file: 0, first: 2, last: 2, body: 'Why?' });
    expect(added.comments[0]?.location).toEqual({
      kind: 'current',
      file: 0,
      firstRow: 2,
      lastRow: 2,
    });
    repo.commit('rewrite', { 'a.ts': ['a1', 'B2', 'a3'] });
    const refreshed = await api.review.refresh();
    expect(refreshed.comments[0]).toMatchObject({
      location: { kind: 'outdated', file: 0 },
      origin: { path: 'a.ts', excerpt: [{ kind: 'add', text: 'A2' }] },
    });
  });

  test('reads the sides of a file from the revisions of the review', async () => {
    const { files } = await api.review.get();
    const [file] = files;
    expect(revisions.old).toBe(repo.git('rev-parse', 'origin/main'));
    const read = (revision: string, lines: number) =>
      api.source.read({ revision, path: file?.path ?? '', lines });
    await expect(read(revisions.old, 2)).resolves.toEqual({ kind: 'text', text: 'a1\na2' });
    await expect(read(revisions.new, 3)).resolves.toEqual({ kind: 'text', text: 'a1\nA2\na3' });
    await expect(
      api.source.read({ revision: revisions.new, path: 'nothing.ts', lines: 1 }),
    ).resolves.toEqual({ kind: 'missing' });
    await expect(read('HEAD', 1)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(read(revisions.new, 0)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  test('opens another base or target and tells open Web UIs to read it again', async () => {
    const controller = new AbortController();
    const changes = await api.review.changes(undefined, { signal: controller.signal });
    const next = changes.next();
    await server.open({ base: 'HEAD', target: { kind: 'worktree' } });
    expect(await next).toEqual({ done: false, value: { kind: 'reopened' } });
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
    server = await startServer({
      openBrowser: () => undefined,
      cwd: repo.dir,
      spec: { base: 'nothing', target: { kind: 'worktree' } },
    });
    api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    await expect(api.review.get()).rejects.toMatchObject({ code: 'TARGET_UNAVAILABLE' });
  });

  test('rejects invalid input', async () => {
    await expect(
      api.review.mark({ revisions, file: -1, first: 0, last: 0, reviewed: true }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
