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

beforeEach(async () => {
  repo = new GitFixture();
  const base = repo.commit('base', { 'a.ts': lines('a', 3) });
  repo.setMainline(base);
  repo.git('checkout', '--quiet', '-b', 'feature');
  repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'] });
  server = await startServer({ cwd: repo.dir });
  api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
});

afterEach(async () => {
  await server.close();
  repo.dispose();
});

describe('review API', () => {
  test('shows the branch changes by default; rows come per file, with full hunk headers', async () => {
    const review = await api.review.get();
    expect(review.target).toEqual({ kind: 'local', mode: 'mainline' });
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
    const diff = await api.review.file({ file: 0 });
    expect(diff.hunks.map((hunk) => hunk.header)).toEqual(['@@ -1,3 +1,3 @@']);
    expect(diff.rows.filter((row) => row.kind !== 'context').map((row) => row.text)).toEqual([
      'a2',
      'A2',
    ]);
  });

  test('a mark returns only the rows it changed, and the change is kept in the database', async () => {
    const rows = (await api.review.file({ file: 0 })).rows;
    const row = rows.findIndex((r) => r.text === 'A2');
    const after = await api.review.mark({ file: 0, first: row, last: row, reviewed: true });
    expect(after.changes).toEqual([{ file: 0, first: row, last: row, reviewed: true }]);
    expect(after.review.files[0]?.progress).toEqual({ reviewed: 1, total: 2 });

    const all = await api.review.mark({ file: 0, first: 0, last: rows.length - 1, reviewed: true });
    expect(all.changes).toEqual([{ file: 0, first: row - 1, last: row - 1, reviewed: true }]);
    const cleared = await api.review.mark({
      file: 0,
      first: 0,
      last: rows.length - 1,
      reviewed: false,
    });
    expect(cleared.changes).toEqual([{ file: 0, first: row - 1, last: row, reviewed: false }]);
    await api.review.mark({ file: 0, first: row, last: row, reviewed: true });

    await server.close();
    server = await startServer({ cwd: repo.dir });
    api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    expect((await api.review.file({ file: 0 })).rows[row]?.reviewed).toBe(true);
  });

  test('rejects a mark outside the file or with a reversed range', async () => {
    await expect(
      api.review.mark({ file: 0, first: 0, last: 99, reviewed: true }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(
      api.review.mark({ file: 0, first: 2, last: 1, reviewed: true }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  test('rejects a file out of range', async () => {
    await expect(api.review.file({ file: 5 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  test('sends draft comments to the feedback queue', async () => {
    await api.comments.add({ file: 0, first: 1, last: 2, body: 'Why?' });
    const review = await api.comments.submit({ mode: 'fill' });
    expect(review.comments.map((comment) => [comment.body, comment.state])).toEqual([
      ['Why?', 'sent'],
    ]);
    const [feedback] = server.feedback.take();
    expect(feedback?.mode).toBe('fill');
    expect(feedback?.text).toContain('Why?');
  });

  test('reads the sides of a file from the revisions of the review', async () => {
    const { revisions, files } = await api.review.get();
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

  test('reports a target that cannot be shown', async () => {
    await expect(
      api.review.open({ target: { kind: 'commits', from: 'ffff', to: 'ffff' } }),
    ).rejects.toMatchObject({ code: 'TARGET_UNAVAILABLE' });
  });

  test('rejects invalid input', async () => {
    await expect(
      api.review.mark({ file: -1, first: 0, last: 0, reviewed: true }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
