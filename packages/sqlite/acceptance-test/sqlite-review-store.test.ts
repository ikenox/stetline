import type { Comment } from '@kaiko/review';
import { SqliteReviewStore } from '@kaiko/sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const comment = (id: string): Comment => ({
  id,
  anchors: ['x'],
  body: 'b',
  resolved: false,
  replies: [],
  readUpTo: 0,
  origin: { path: 'a.ts', oldLines: null, newLines: [1, 1], excerpt: [], state: 's' },
});

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kaiko-sqlite-'));
  path = join(dir, 'kaiko', 'kaiko.db');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('SqliteReviewStore', () => {
  test('REQ-SQLITE-CONCURRENT: updates from two connections to one file are both kept', async () => {
    const first = SqliteReviewStore.open(path);
    const second = SqliteReviewStore.open(path);
    try {
      await first.addReviewed(['a'], 1);
      await second.addReviewed(['b'], 1);
      await first.removeReviewed(['a']);
      await second.addReviewed(['c'], 1);
      expect([...(await first.reviewedKeys())].toSorted()).toEqual(['b', 'c']);
      expect([...(await second.reviewedKeys())].toSorted()).toEqual(['b', 'c']);
    } finally {
      first.close();
      second.close();
    }
  });

  test('REQ-SQLITE-PERSIST: data survive closing and opening again', async () => {
    const store = SqliteReviewStore.open(path);
    await store.addReviewed(['a'], 1);
    await store.observeSnapshot('/w', { tree: 't', head: 'h' }, 1);
    store.close();
    const reopened = SqliteReviewStore.open(path);
    try {
      expect([...(await reopened.reviewedKeys())]).toEqual(['a']);
      expect(await reopened.snapshots('/w')).toHaveLength(1);
    } finally {
      reopened.close();
    }
  });

  test('REQ-SQLITE-COMPATIBLE: a database grown by a newer version stays usable and keeps what it added', async () => {
    const store = SqliteReviewStore.open(path);
    await store.addReviewed(['a'], 1);
    await store.saveComment('/w', comment('1'), 1);
    store.close();

    // What a newer version might add: a table, a column with a default, and a comment field.
    const newer = new DatabaseSync(path);
    newer.exec("CREATE TABLE future (x TEXT); INSERT INTO future VALUES ('kept')");
    newer.exec("ALTER TABLE reviewed ADD COLUMN future TEXT NOT NULL DEFAULT 'none'");
    newer.exec("UPDATE reviewed SET future = 'kept' WHERE key = 'a'");
    newer.exec("UPDATE comments SET comment = json_set(comment, '$.future', 'kept')");
    newer.close();

    const older = SqliteReviewStore.open(path);
    await older.addReviewed(['b'], 2);
    await older.saveComment('/w', { ...comment('1'), body: 'edited' }, 2);
    expect([...(await older.reviewedKeys())].toSorted()).toEqual(['a', 'b']);
    expect((await older.comments('/w')).map((c) => c.body)).toEqual(['edited']);
    older.close();

    const check = new DatabaseSync(path);
    expect(check.prepare('SELECT x FROM future').get()).toEqual({ x: 'kept' });
    expect(check.prepare("SELECT future FROM reviewed WHERE key = 'a'").get()).toEqual({
      future: 'kept',
    });
    expect(check.prepare("SELECT future FROM reviewed WHERE key = 'b'").get()).toEqual({
      future: 'none',
    });
    expect(
      check.prepare("SELECT json_extract(comment, '$.future') AS future FROM comments").get(),
    ).toEqual({ future: 'kept' });
    check.close();
  });

  test('REQ-SQLITE-COMPATIBLE: comments stay readable to versions that kept drafts, and theirs to this one', async () => {
    const store = SqliteReviewStore.open(path);
    await store.saveComment('/w', comment('1'), 1);
    store.close();

    // A version that kept drafts reads only comments whose state is draft or sent, and writes
    // comments with a state and without the resolved field.
    const older = new DatabaseSync(path);
    expect(
      older.prepare("SELECT json_extract(comment, '$.state') AS state FROM comments").get(),
    ).toEqual({ state: 'sent' });
    const { resolved: _resolved, replies: _replies, ...draft } = comment('2');
    older
      .prepare("INSERT INTO comments (worktree, id, comment, last_used) VALUES ('/w', '2', ?, 1)")
      .run(JSON.stringify({ ...draft, state: 'draft' }));
    older.close();

    const reopened = SqliteReviewStore.open(path);
    try {
      expect(await reopened.comments('/w')).toMatchObject([
        { id: '1', resolved: false, replies: [] },
        { id: '2', resolved: false, replies: [] },
      ]);
    } finally {
      reopened.close();
    }
  });
});
