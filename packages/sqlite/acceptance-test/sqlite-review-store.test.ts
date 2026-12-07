import { SqliteReviewStore, UnsupportedFormatError } from '@kaiko/sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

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
    await store.addSnapshot('/w', { tree: 't', head: 'h' }, 1);
    store.close();
    const reopened = SqliteReviewStore.open(path);
    try {
      expect([...(await reopened.reviewedKeys())]).toEqual(['a']);
      expect(await reopened.snapshots('/w')).toHaveLength(1);
    } finally {
      reopened.close();
    }
  });

  test('REQ-SQLITE-FORMAT: a database of another format is refused', () => {
    SqliteReviewStore.open(path).close();
    const raw = new DatabaseSync(path);
    raw.prepare("UPDATE meta SET value = '999' WHERE key = 'format'").run();
    raw.close();
    expect(() => SqliteReviewStore.open(path)).toThrow(UnsupportedFormatError);
  });
});
