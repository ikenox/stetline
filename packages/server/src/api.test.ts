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
  test('shows the branch changes by default, with full hunk headers', async () => {
    const review = await api.review.get();
    expect(review.target).toEqual({ kind: 'local', mode: 'mainline' });
    const [file] = review.files;
    expect(file?.path).toBe('a.ts');
    expect(file?.hunks.map((hunk) => hunk.header)).toEqual(['@@ -1,3 +1,3 @@']);
    expect(file?.rows.filter((row) => row.kind !== 'context').map((row) => row.text)).toEqual([
      'a2',
      'A2',
    ]);
    expect(file?.progress).toEqual({ reviewed: 0, total: 2 });
  });

  test('toggles a line and keeps it in the database', async () => {
    const row = (await api.review.get()).files[0]?.rows.findIndex((r) => r.text === 'A2') ?? -1;
    const after = await api.review.click({ file: 0, row });
    expect(after.files[0]?.rows[row]?.reviewed).toBe(true);
    expect(after.anchor).toEqual({ file: 0, row });

    await server.close();
    server = await startServer({ cwd: repo.dir });
    api = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    expect((await api.review.get()).files[0]?.rows[row]?.reviewed).toBe(true);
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
    await expect(api.review.click({ file: -1, row: 0 })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });
});
