import type { Comment } from '@stetline/review';
import { SqliteReviewStore } from '@stetline/sqlite';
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
  pending: false,
  replies: [],
  readUpTo: 0,
  origin: { path: 'a.ts', oldLines: null, newLines: [1, 1], excerpt: [], state: 's' },
});

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stetline-sqlite-'));
  path = join(dir, 'stetline', 'stetline.db');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('SqliteReviewStore', () => {
  test('REQ-SQLITE-CONCURRENT: updates from two connections to one file are both kept', async () => {
    const first = SqliteReviewStore.open(path);
    const second = SqliteReviewStore.open(path);
    try {
      await first.addReviewed(['a'], 1, 'user');
      await second.addReviewed(['b'], 1, 'user');
      await first.removeReviewed(['a']);
      await second.addReviewed(['c'], 1, 'user');
      expect([...(await first.reviewedKeys()).keys()].toSorted()).toEqual(['b', 'c']);
      expect([...(await second.reviewedKeys()).keys()].toSorted()).toEqual(['b', 'c']);
    } finally {
      first.close();
      second.close();
    }
  });

  test('REQ-SQLITE-PERSIST: data survive closing and opening again', async () => {
    const store = SqliteReviewStore.open(path);
    await store.addReviewed(['a'], 1, 'user');
    await store.observeSnapshot('/w', { tree: 't', head: 'h' }, 1);
    store.close();
    const reopened = SqliteReviewStore.open(path);
    try {
      expect([...(await reopened.reviewedKeys()).keys()]).toEqual(['a']);
      expect(await reopened.snapshots('/w')).toHaveLength(1);
    } finally {
      reopened.close();
    }
  });

  test('REQ-SQLITE-COMPATIBLE: a database grown by a newer version stays usable and keeps what it added', async () => {
    const store = SqliteReviewStore.open(path);
    await store.addReviewed(['a'], 1, 'user');
    await store.saveComment('/w', comment('1'), 1);
    store.close();

    // What a newer version might add: a table, a column with a default, and a comment field.
    const newer = new DatabaseSync(path);
    newer.exec("CREATE TABLE future (x TEXT); INSERT INTO future VALUES ('kept')");
    newer.exec("ALTER TABLE reviewed ADD COLUMN future TEXT NOT NULL DEFAULT 'none'");
    newer.exec("UPDATE reviewed SET future = 'kept' WHERE key = 'a'");
    newer.exec("UPDATE workspace_comments SET comment = json_set(comment, '$.future', 'kept')");
    newer.close();

    const older = SqliteReviewStore.open(path);
    await older.addReviewed(['b'], 2, 'user');
    await older.saveComment('/w', { ...comment('1'), body: 'edited' }, 2);
    expect([...(await older.reviewedKeys()).keys()].toSorted()).toEqual(['a', 'b']);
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
      check
        .prepare("SELECT json_extract(comment, '$.future') AS future FROM workspace_comments")
        .get(),
    ).toEqual({ future: 'kept' });
    check.close();
  });

  test('REQ-SQLITE-COMPATIBLE: comments of versions that kept them by working tree move to their workspaces once', async () => {
    // A version before workspaces kept comments by working tree, with the branch they were
    // written on; one that kept drafts wrote a state and no resolved field.
    SqliteReviewStore.open(path).close();
    const legacy = new DatabaseSync(path);
    legacy.exec("DELETE FROM migrations WHERE name = 'workspaces'");
    const { resolved: _resolved, replies: _replies, ...draft } = comment('1');
    const insert = legacy.prepare(
      'INSERT INTO comments (worktree, id, comment, last_used) VALUES (?, ?, ?, 1)',
    );
    insert.run(
      '/w',
      '1',
      JSON.stringify({ ...draft, state: 'draft', origin: { ...draft.origin, branch: 'feature' } }),
    );
    insert.run(
      '/w',
      '2',
      JSON.stringify({ ...comment('2'), origin: { ...draft.origin, branch: null } }),
    );
    legacy
      .prepare("INSERT INTO comment_replies (worktree, comment_id, reply) VALUES ('/w', '1', ?)")
      .run(JSON.stringify({ author: 'agent', body: 'done', at: 2 }));
    // Damaged rows are left behind rather than keeping the database from opening.
    insert.run('/w', 'broken', 'not json');
    legacy
      .prepare(
        "INSERT INTO comment_replies (worktree, comment_id, reply) VALUES ('/w', 'broken', 'x'), ('/w', '1', 'not json')",
      )
      .run();
    legacy.close();

    const store = SqliteReviewStore.open(path);
    try {
      expect(await store.comments('refs/heads/feature')).toMatchObject([
        { id: '1', resolved: false, replies: [{ author: 'agent', body: 'done' }] },
      ]);
      expect(await store.comments('worktree:/w')).toMatchObject([{ id: '2' }]);
      // Moved once: a deleted comment does not come back when the database is opened again.
      await store.deleteComment('refs/heads/feature', '1');
    } finally {
      store.close();
    }
    const reopened = SqliteReviewStore.open(path);
    try {
      expect(await reopened.comments('refs/heads/feature')).toEqual([]);
    } finally {
      reopened.close();
    }
  });
});
