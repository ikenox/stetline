import type { Comment } from '@stetline/review';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
  resolved: false,
  pending: false,
  replies: [],
  readUpTo: 0,
  origin: { path: 'a.ts', oldLines: null, newLines: [1, 1], excerpt: [], state: 's' },
});

describe('reviewed keys', () => {
  test('adds, removes and lists keys', async () => {
    await store.addReviewed(['a', 'b'], 1, 'user');
    await store.removeReviewed(['a', 'missing']);
    expect([...(await store.reviewedKeys()).keys()]).toEqual(['b']);
  });

  test('adding a key again keeps its time; touching moves it', async () => {
    await store.addReviewed(['a', 'b'], 1, 'user');
    await store.addReviewed(['a'], 100, 'user');
    await store.touchReviewed(['b'], 100);
    await store.prune(50);
    expect([...(await store.reviewedKeys()).keys()]).toEqual(['b']);
  });

  test("records who marked a key first, until it is cleared; those of a database without it are the user's", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stetline-sqlite-'));
    const path = join(dir, 'state.db');
    const old = new DatabaseSync(path);
    old.exec('CREATE TABLE reviewed (key TEXT PRIMARY KEY, last_used INTEGER NOT NULL)');
    old.exec("INSERT INTO reviewed (key, last_used) VALUES ('old', 1)");
    old.close();
    const opened = SqliteReviewStore.open(path);
    const db = new DatabaseSync(path);
    try {
      await opened.addReviewed(['a', 'b'], 1, 'agent');
      await opened.addReviewed(['a', 'old', 'c'], 2, 'user');
      await opened.removeReviewed(['b']);
      await opened.addReviewed(['b'], 3, 'user');
      await opened.addReviewed(['c'], 3, 'agent');
      // An earlier version, which does not know who marks, still writes to it.
      db.exec("INSERT INTO reviewed (key, last_used) VALUES ('earlier', 3)");
      // Opening it again adds nothing.
      SqliteReviewStore.open(path).close();
      expect(await opened.reviewedKeys()).toEqual(
        new Map([
          ['a', 'agent'],
          ['b', 'user'],
          ['c', 'user'],
          ['earlier', 'user'],
          ['old', 'user'],
        ]),
      );
    } finally {
      db.close();
      opened.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('comments', () => {
  test('saves, replaces, lists in order and deletes per workspace', async () => {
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

  test('keeps a pending comment and reply as pending, and records them as sent', async () => {
    await store.saveComment('/w', { ...comment('1'), pending: true }, 1);
    await store.addReply('/w', '1', { author: 'user', body: 'r', at: 10, pending: true }, 10);
    expect(await store.comments('/w')).toMatchObject([
      { id: '1', pending: true, replies: [{ body: 'r', pending: true }] },
    ]);
    await store.saveComment('/w', { ...comment('1'), pending: false }, 2);
    await store.markReplySent('/w', '1', 10);
    const [sent] = await store.comments('/w');
    expect(sent?.pending).toBe(false);
    expect(sent?.replies).toEqual([{ author: 'user', body: 'r', at: 10 }]);
  });

  test('deletes a reply by its author and when it was written, leaving the others', async () => {
    await store.saveComment('/w', comment('1'), 1);
    await store.addReply('/w', '1', { author: 'user', body: 'first', at: 10 }, 10);
    await store.addReply('/w', '1', { author: 'agent', body: 'same time', at: 10 }, 10);
    await store.addReply('/w', '1', { author: 'agent', body: 'second', at: 20 }, 20);
    await store.deleteReply('/w', '1', 'user', 10);
    await store.deleteReply('/w', 'missing', 'agent', 20);
    expect((await store.comments('/w'))[0]?.replies.map((reply) => reply.body)).toEqual([
      'same time',
      'second',
    ]);
  });

  test('prunes comments by their own last use', async () => {
    await store.saveComment('/w', comment('old'), 1);
    await store.saveComment('/w', comment('touched'), 1);
    await store.saveComment('/w', comment('new'), 100);
    await store.touchComments('/w', ['touched'], 100);
    await store.prune(50);
    expect((await store.comments('/w')).map((c) => c.id)).toEqual(['touched', 'new']);
  });

  test('keeps replies apart from the comment, in the order they were added', async () => {
    await store.saveComment('/w', comment('1'), 1);
    await store.saveComment('/w', comment('2'), 1);
    await store.addReply('/w', '1', { author: 'agent', body: 'done', at: 2 }, 2);
    await store.addReply('/w', '1', { author: 'user', body: 'thanks', at: 3 }, 3);
    // Saving the comment again, e.g. to resolve it, keeps its replies.
    await store.saveComment('/w', { ...comment('1'), resolved: true }, 4);
    expect(await store.comments('/w')).toMatchObject([
      {
        id: '1',
        resolved: true,
        replies: [
          { author: 'agent', body: 'done', at: 2 },
          { author: 'user', body: 'thanks', at: 3 },
        ],
      },
      { id: '2', resolved: false, replies: [] },
    ]);
  });

  test('a reply records that the comment was used', async () => {
    await store.saveComment('/w', comment('1'), 1);
    await store.addReply('/w', '1', { author: 'agent', body: 'done', at: 100 }, 100);
    await store.prune(50);
    expect((await store.comments('/w')).map((c) => c.replies.length)).toEqual([1]);
  });

  test('deleting or pruning a comment deletes its replies', async () => {
    await store.saveComment('/w', comment('1'), 1);
    await store.addReply('/w', '1', { author: 'agent', body: 'a', at: 1 }, 1);
    await store.deleteComment('/w', '1');
    await store.saveComment('/w', comment('1'), 1);
    expect((await store.comments('/w'))[0]?.replies).toEqual([]);
    await store.addReply('/w', '1', { author: 'agent', body: 'b', at: 1 }, 1);
    await store.prune(50);
    await store.saveComment('/w', comment('1'), 100);
    expect((await store.comments('/w'))[0]?.replies).toEqual([]);
  });

  test('records what was read, never back, and keeps it when the comment is saved again', async () => {
    await store.saveComment('/w', comment('1'), 1);
    await store.saveComment('/w', comment('2'), 1);
    expect((await store.comments('/w')).map((c) => c.readUpTo)).toEqual([0, 0]);
    await store.markRead('/w', [{ id: '1', upTo: 20 }], 2);
    await store.markRead('/w', [{ id: '1', upTo: 10 }], 3);
    // Saving a comment loaded before it was read, e.g. to resolve it, does not set it back.
    await store.saveComment('/w', { ...comment('1'), resolved: true }, 4);
    await store.markRead('/w', [{ id: 'missing', upTo: 30 }], 5);
    expect((await store.comments('/w')).map((c) => [c.id, c.resolved, c.readUpTo])).toEqual([
      ['1', true, 20],
      ['2', false, 0],
    ]);
  });

  test('reads several comments as one step', async () => {
    await store.saveComment('/w', comment('1'), 1);
    await store.saveComment('/w', comment('2'), 1);
    await store.markRead(
      '/w',
      [
        { id: '1', upTo: 5 },
        { id: '2', upTo: 7 },
      ],
      2,
    );
    const stored = await store.comments('/w');
    expect(stored.map((c) => c.readUpTo)).toEqual([5, 7]);
  });

  test('reading a comment records that it was used', async () => {
    await store.saveComment('/w', comment('1'), 1);
    await store.markRead('/w', [{ id: '1', upTo: 1 }], 100);
    await store.prune(50);
    expect((await store.comments('/w')).map((c) => c.id)).toEqual(['1']);
  });

  test('reads a comment stored without the resolved field as unresolved', async () => {
    await store.saveComment('/w', comment('1'), 1);
    expect((await store.comments('/w'))[0]?.resolved).toBe(false);
  });
});

describe('groupings', () => {
  const grouping = (title: string) => ({
    groups: [{ id: title, title, summary: 's', items: [{ path: 'a.ts', keys: ['k'] }] }],
  });

  test('replaces the grouping of a workspace, apart from the others', async () => {
    expect(await store.grouping('w1')).toBeNull();
    await store.saveGrouping('w1', grouping('first'), 1);
    await store.saveGrouping('w1', grouping('second'), 2);
    await store.saveGrouping('w2', grouping('other'), 2);
    expect(await store.grouping('w1')).toEqual(grouping('second'));
    expect(await store.grouping('w2')).toEqual(grouping('other'));
  });

  test('updates a grouping from what is stored, and keeps it when the change throws', async () => {
    await store.saveGrouping('w1', grouping('first'), 1);
    const updated = await store.updateGrouping(
      'w1',
      (stored) => ({ groups: [...(stored?.groups ?? []), ...grouping('second').groups] }),
      2,
    );
    expect(updated?.groups.map((group) => group.title)).toEqual(['first', 'second']);
    expect(await store.grouping('w1')).toEqual(updated);
    await expect(
      store.updateGrouping(
        'w1',
        () => {
          throw new Error('refused');
        },
        3,
      ),
    ).rejects.toThrow('refused');
    expect(await store.grouping('w1')).toEqual(updated);
    expect(await store.updateGrouping('none', (stored) => stored ?? grouping('new'), 3)).toEqual(
      grouping('new'),
    );
    expect(await store.updateGrouping('w1', () => null, 4)).toBeNull();
    expect(await store.grouping('w1')).toBeNull();
  });

  test('reads a stored grouping of another shape as none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stetline-store-'));
    const path = join(dir, 'stetline.db');
    const onFile = SqliteReviewStore.open(path);
    // As an earlier development version stored it: groups of groups.
    const other = new DatabaseSync(path);
    other
      .prepare('INSERT INTO workspace_groupings (workspace, grouping, last_used) VALUES (?, ?, ?)')
      .run('w', JSON.stringify({ groups: [{ title: 't', summary: '', groups: [] }] }), 1);
    other.close();
    expect(await onFile.grouping('w')).toBeNull();
    onFile.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('gives the groups stored without an ID, as by an earlier version, one that stays until another grouping is stored', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stetline-store-'));
    const path = join(dir, 'stetline.db');
    const onFile = SqliteReviewStore.open(path);
    const other = new DatabaseSync(path);
    const storeWithoutIds = (summary: string) => {
      const group = { title: 't', summary, items: [{ path: 'a.ts', keys: ['k'] }] };
      other
        .prepare(
          'INSERT OR REPLACE INTO workspace_groupings (workspace, grouping, last_used) VALUES (?, ?, ?)',
        )
        .run('w', JSON.stringify({ groups: [group, group] }), 1);
    };
    const ids = async () => (await onFile.grouping('w'))?.groups.map((group) => group.id) ?? [];
    storeWithoutIds('first');
    const first = await ids();
    expect(new Set(first).size).toBe(2);
    expect(await ids()).toEqual(first);
    storeWithoutIds('second');
    expect((await ids()).some((id) => first.includes(id))).toBe(false);
    other.close();
    onFile.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('prunes a grouping by its last use', async () => {
    await store.saveGrouping('old', grouping('old'), 1);
    await store.saveGrouping('touched', grouping('touched'), 1);
    await store.touchGrouping('touched', 100);
    await store.prune(50);
    expect(await store.grouping('old')).toBeNull();
    expect(await store.grouping('touched')).toEqual(grouping('touched'));
  });
});

describe('notes', () => {
  const notes = (body: string) => ({ postedAt: 1, notes: [{ path: 'a.ts', keys: ['k'], body }] });

  test('replaces the notes of a workspace, apart from the others', async () => {
    expect(await store.notes('w1')).toBeNull();
    await store.saveNotes('w1', notes('first'), 1);
    await store.saveNotes('w1', notes('second'), 2);
    await store.saveNotes('w2', notes('other'), 2);
    expect(await store.notes('w1')).toEqual(notes('second'));
    expect(await store.notes('w2')).toEqual(notes('other'));
  });

  test('reads stored notes of another shape as none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stetline-store-'));
    const path = join(dir, 'stetline.db');
    const onFile = SqliteReviewStore.open(path);
    const other = new DatabaseSync(path);
    other
      .prepare('INSERT INTO workspace_notes (workspace, notes, last_used) VALUES (?, ?, ?)')
      .run('w', JSON.stringify({ postedAt: 1, notes: [{ path: 'a.ts', body: 'x' }] }), 1);
    other.close();
    expect(await onFile.notes('w')).toBeNull();
    onFile.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('prunes notes by their last use', async () => {
    await store.saveNotes('old', notes('old'), 1);
    await store.saveNotes('touched', notes('touched'), 1);
    await store.touchNotes('touched', 100);
    await store.prune(50);
    expect(await store.notes('old')).toBeNull();
    expect(await store.notes('touched')).toEqual(notes('touched'));
  });
});

describe('snapshots', () => {
  const observe = async (worktree: string, tree: string, head: string, now: number) =>
    store.observeSnapshot(worktree, { tree, head }, now);

  test('records snapshots in observation order per working tree', async () => {
    const first = await observe('/w', 't1', 'h', 1);
    const second = await observe('/w', 't2', 'h', 2);
    await observe('/other', 't3', 'h', 3);
    expect([first.added, second.added]).toEqual([true, true]);
    expect(second.snapshot.seq).toBeGreaterThan(first.snapshot.seq);
    expect(await store.snapshots('/w')).toEqual([
      { seq: first.snapshot.seq, tree: 't1', head: 'h', observedAt: 1 },
      { seq: second.snapshot.seq, tree: 't2', head: 'h', observedAt: 2 },
    ]);
  });

  test('marks the last snapshot on the same HEAD observed again when the contents are the same', async () => {
    const first = await observe('/w', 't1', 'h', 1);
    await observe('/w', 't2', 'g', 2);
    expect(await observe('/w', 't1', 'h', 3)).toEqual({
      snapshot: { ...first.snapshot, observedAt: 3 },
      added: false,
    });
    expect((await store.snapshots('/w')).map((s) => [s.tree, s.observedAt])).toEqual([
      ['t1', 3],
      ['t2', 2],
    ]);
  });

  test('records contents again when they differ from the last snapshot on the same HEAD', async () => {
    await observe('/w', 't1', 'h', 1);
    await observe('/w', 't2', 'h', 2);
    expect((await observe('/w', 't1', 'h', 3)).added).toBe(true);
    expect((await store.snapshots('/w')).map((s) => s.tree)).toEqual(['t1', 't2', 't1']);
  });

  test('prunes snapshots by their last observation and releases refs no one uses', async () => {
    await observe('/w', 't1', 'g', 1);
    await observe('/w', 't2', 'h', 1);
    await observe('/w', 't3', 'h', 1);
    await observe('/other', 't3', 'h', 100);
    await observe('/w', 't1', 'g', 100);
    expect(await store.prune(50)).toEqual([{ tree: 't2', head: 'h' }]);
    expect((await store.snapshots('/w')).map((s) => s.tree)).toEqual(['t1']);
  });
});
