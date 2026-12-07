import type { Comment } from '@kaiko/review';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { SqliteReviewStore } from './sqlite-review-store';

let store: SqliteReviewStore;

beforeEach(() => {
  store = SqliteReviewStore.open(':memory:');
});

afterEach(() => {
  store.close();
});

const comment = (id: string, body = 'b'): Comment => ({
  id,
  anchors: ['x'],
  body,
  state: 'draft',
  origin: { path: 'a.ts', oldLines: null, newLines: [1, 1], excerpt: [], state: 's' },
});

describe('reviewed keys', () => {
  test('adds, removes and lists keys', async () => {
    await store.addReviewed(['a', 'b'], 1);
    await store.removeReviewed(['a', 'missing']);
    expect([...(await store.reviewedKeys())]).toEqual(['b']);
  });

  test('adding a key again keeps its time; touching moves it', async () => {
    await store.addReviewed(['a', 'b'], 1);
    await store.addReviewed(['a'], 100);
    await store.touchReviewed(['b'], 100);
    await store.prune(50);
    expect([...(await store.reviewedKeys())]).toEqual(['b']);
  });
});

describe('comments', () => {
  test('saves, replaces, lists in order and deletes per working tree', async () => {
    await store.saveComment('/w', comment('1'), 1);
    await store.saveComment('/w', comment('2'), 1);
    await store.saveComment('/other', comment('3'), 1);
    await store.saveComment('/w', comment('1', 'edited'), 1);
    expect((await store.comments('/w')).map((c) => [c.id, c.body])).toEqual([
      ['1', 'edited'],
      ['2', 'b'],
    ]);
    await store.deleteComment('/w', '1');
    expect((await store.comments('/w')).map((c) => c.id)).toEqual(['2']);
    expect((await store.comments('/other')).map((c) => c.id)).toEqual(['3']);
  });

  test('prunes comments by their own last use', async () => {
    await store.saveComment('/w', comment('old'), 1);
    await store.saveComment('/w', comment('touched'), 1);
    await store.saveComment('/w', comment('new'), 100);
    await store.touchComments('/w', ['touched'], 100);
    await store.prune(50);
    expect((await store.comments('/w')).map((c) => c.id)).toEqual(['touched', 'new']);
  });
});

describe('snapshots', () => {
  test('records snapshots in observation order per working tree', async () => {
    const first = await store.addSnapshot('/w', { tree: 't1', head: 'h' }, 1);
    const second = await store.addSnapshot('/w', { tree: 't2', head: 'h' }, 2);
    await store.addSnapshot('/other', { tree: 't3', head: 'h' }, 3);
    expect(second.seq).toBeGreaterThan(first.seq);
    expect(await store.snapshots('/w')).toEqual([
      { seq: first.seq, tree: 't1', head: 'h', observedAt: 1 },
      { seq: second.seq, tree: 't2', head: 'h', observedAt: 2 },
    ]);
  });

  test('prunes snapshots by their last observation and releases refs no one uses', async () => {
    const kept = await store.addSnapshot('/w', { tree: 't1', head: 'h' }, 1);
    await store.addSnapshot('/w', { tree: 't2', head: 'h' }, 1);
    await store.addSnapshot('/w', { tree: 't3', head: 'h' }, 1);
    await store.addSnapshot('/other', { tree: 't3', head: 'h' }, 100);
    await store.touchSnapshot('/w', kept.seq, 100);
    expect(await store.prune(50)).toEqual([{ tree: 't2', head: 'h' }]);
    expect((await store.snapshots('/w')).map((s) => s.tree)).toEqual(['t1']);
  });
});
