import type { ReviewStore } from '@kaiko/application';
import type { SnapshotRecord, SnapshotRef } from '@kaiko/lineage';
import { observeWorkingTree } from '@kaiko/lineage';
import type { Comment, Reply } from '@kaiko/review';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Different versions of Kaiko may use the same database at once (the plugin pins one version,
 * `npx kaiko` runs another), so the schema only ever grows: tables and columns with defaults may
 * be added, but none may be removed or change meaning. Queries name their columns, so a version
 * ignores what it does not know. A change that cannot keep this goes to a new database file.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS reviewed (key TEXT PRIMARY KEY, last_used INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS comments (
  worktree TEXT NOT NULL,
  id TEXT NOT NULL,
  comment TEXT NOT NULL,
  last_used INTEGER NOT NULL,
  PRIMARY KEY (worktree, id)
);
CREATE TABLE IF NOT EXISTS comment_replies (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  worktree TEXT NOT NULL,
  comment_id TEXT NOT NULL,
  reply TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS comment_replies_by_comment ON comment_replies (worktree, comment_id);
CREATE TABLE IF NOT EXISTS snapshots (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  worktree TEXT NOT NULL,
  tree TEXT NOT NULL,
  head TEXT NOT NULL,
  observed_at INTEGER NOT NULL
);
`;

type StoredComment = Omit<Comment, 'resolved' | 'replies' | 'readUpTo'> & {
  readonly resolved?: unknown;
  readonly readUpTo?: unknown;
};

const isStoredComment = (value: unknown): value is StoredComment =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  'body' in value &&
  typeof value.body === 'string' &&
  'anchors' in value &&
  Array.isArray(value.anchors) &&
  'origin' in value &&
  typeof value.origin === 'object';

const isReply = (value: unknown): value is Reply =>
  typeof value === 'object' &&
  value !== null &&
  'author' in value &&
  (value.author === 'user' || value.author === 'agent') &&
  'body' in value &&
  typeof value.body === 'string' &&
  'at' in value &&
  typeof value.at === 'number';

const toSnapshot = (row: Record<string, unknown>): SnapshotRecord => ({
  seq: Number(row['seq']),
  tree: String(row['tree']),
  head: String(row['head']),
  observedAt: Number(row['observed_at']),
});

/**
 * The review state in a SQLite database. Several processes may use the same file: each write is
 * a transaction, and a process waits while another one writes.
 */
export class SqliteReviewStore implements ReviewStore {
  readonly #db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Opens (or creates) the database at `path`; `:memory:` keeps it in memory. */
  static open(path: string): SqliteReviewStore {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true });
    }
    const db = new DatabaseSync(path, { timeout: 5000 });
    db.exec('PRAGMA journal_mode = WAL');
    const store = new SqliteReviewStore(db);
    store.#transaction(() => {
      db.exec(SCHEMA);
    });
    return store;
  }

  close(): void {
    this.#db.close();
  }

  reviewedKeys(): Promise<ReadonlySet<string>> {
    const rows = this.#db.prepare('SELECT key FROM reviewed').all();
    return Promise.resolve(new Set(rows.map((row) => String(row['key']))));
  }

  addReviewed(keys: readonly string[], now: number): Promise<void> {
    const insert = this.#db.prepare(
      'INSERT INTO reviewed (key, last_used) VALUES (?, ?) ON CONFLICT (key) DO NOTHING',
    );
    this.#transaction(() => {
      for (const key of keys) {
        insert.run(key, now);
      }
    });
    return Promise.resolve();
  }

  removeReviewed(keys: readonly string[]): Promise<void> {
    const remove = this.#db.prepare('DELETE FROM reviewed WHERE key = ?');
    this.#transaction(() => {
      for (const key of keys) {
        remove.run(key);
      }
    });
    return Promise.resolve();
  }

  touchReviewed(keys: readonly string[], now: number): Promise<void> {
    const touch = this.#db.prepare('UPDATE reviewed SET last_used = ? WHERE key = ?');
    this.#transaction(() => {
      for (const key of keys) {
        touch.run(now, key);
      }
    });
    return Promise.resolve();
  }

  comments(worktree: string): Promise<Comment[]> {
    const rows = this.#db
      .prepare('SELECT comment FROM comments WHERE worktree = ? ORDER BY rowid')
      .all(worktree);
    const replies = new Map<string, Reply[]>();
    for (const row of this.#db
      .prepare('SELECT comment_id, reply FROM comment_replies WHERE worktree = ? ORDER BY seq')
      .all(worktree)) {
      const reply: unknown = JSON.parse(String(row['reply']));
      if (isReply(reply)) {
        const id = String(row['comment_id']);
        replies.set(id, [...(replies.get(id) ?? []), reply]);
      }
    }
    return Promise.resolve(
      rows
        .map((row): unknown => JSON.parse(String(row['comment'])))
        .filter(isStoredComment)
        .map((stored) => ({
          id: stored.id,
          anchors: stored.anchors,
          body: stored.body,
          origin: stored.origin,
          resolved: stored.resolved === true,
          replies: replies.get(stored.id) ?? [],
          readUpTo: typeof stored.readUpTo === 'number' ? stored.readUpTo : 0,
        })),
    );
  }

  /**
   * Fields of a stored comment that this version does not know are kept, for newer versions. The
   * comment is stored with `state: 'sent'`, which versions that kept unsent drafts require. What
   * was read is kept as it is stored, so that a comment read since it was loaded is not set back.
   */
  saveComment(worktree: string, comment: Comment, now: number): Promise<void> {
    const { replies: _replies, readUpTo: _readUpTo, ...stored } = comment;
    this.#db
      .prepare(
        `INSERT INTO comments (worktree, id, comment, last_used) VALUES (?, ?, ?, ?)
         ON CONFLICT (worktree, id) DO UPDATE
           SET comment = json_patch(comments.comment, excluded.comment), last_used = excluded.last_used`,
      )
      .run(worktree, comment.id, JSON.stringify({ ...stored, state: 'sent' }), now);
    return Promise.resolve();
  }

  addReply(worktree: string, id: string, reply: Reply, now: number): Promise<void> {
    this.#transaction(() => {
      this.#db
        .prepare('INSERT INTO comment_replies (worktree, comment_id, reply) VALUES (?, ?, ?)')
        .run(worktree, id, JSON.stringify(reply));
      this.#db
        .prepare('UPDATE comments SET last_used = ? WHERE worktree = ? AND id = ?')
        .run(now, worktree, id);
    });
    return Promise.resolve();
  }

  markRead(worktree: string, id: string, upTo: number, now: number): Promise<void> {
    this.#db
      .prepare(
        `UPDATE comments
         SET comment = json_set(comment, '$.readUpTo', max(coalesce(json_extract(comment, '$.readUpTo'), 0), ?)),
             last_used = ?
         WHERE worktree = ? AND id = ?`,
      )
      .run(upTo, now, worktree, id);
    return Promise.resolve();
  }

  deleteComment(worktree: string, id: string): Promise<void> {
    this.#transaction(() => {
      this.#db.prepare('DELETE FROM comments WHERE worktree = ? AND id = ?').run(worktree, id);
      this.#db
        .prepare('DELETE FROM comment_replies WHERE worktree = ? AND comment_id = ?')
        .run(worktree, id);
    });
    return Promise.resolve();
  }

  touchComments(worktree: string, ids: readonly string[], now: number): Promise<void> {
    const touch = this.#db.prepare(
      'UPDATE comments SET last_used = ? WHERE worktree = ? AND id = ?',
    );
    this.#transaction(() => {
      for (const id of ids) {
        touch.run(now, worktree, id);
      }
    });
    return Promise.resolve();
  }

  snapshots(worktree: string): Promise<SnapshotRecord[]> {
    return Promise.resolve(this.#snapshots(worktree));
  }

  observeSnapshot(
    worktree: string,
    snapshot: SnapshotRef,
    now: number,
  ): Promise<{ readonly snapshot: SnapshotRecord; readonly added: boolean }> {
    const result = this.#transaction(() => {
      const observation = observeWorkingTree(this.#snapshots(worktree), snapshot);
      if (observation.kind === 'same') {
        this.#db
          .prepare('UPDATE snapshots SET observed_at = ? WHERE seq = ?')
          .run(now, observation.snapshot.seq);
        return { snapshot: { ...observation.snapshot, observedAt: now }, added: false };
      }
      const row = this.#db
        .prepare(
          'INSERT INTO snapshots (worktree, tree, head, observed_at) VALUES (?, ?, ?, ?) RETURNING seq, tree, head, observed_at',
        )
        .get(worktree, snapshot.tree, snapshot.head, now);
      if (row === undefined) {
        throw new Error('the snapshot was not recorded');
      }
      return { snapshot: toSnapshot(row), added: true };
    });
    return Promise.resolve(result);
  }

  prune(limit: number): Promise<readonly SnapshotRef[]> {
    const released = this.#transaction(() => {
      this.#db.prepare('DELETE FROM reviewed WHERE last_used < ?').run(limit);
      this.#db.prepare('DELETE FROM comments WHERE last_used < ?').run(limit);
      this.#db
        .prepare(
          `DELETE FROM comment_replies WHERE NOT EXISTS (
             SELECT 1 FROM comments
             WHERE comments.worktree = comment_replies.worktree AND comments.id = comment_replies.comment_id
           )`,
        )
        .run();
      const expired = this.#db
        .prepare('DELETE FROM snapshots WHERE observed_at < ? RETURNING tree, head')
        .all(limit)
        .map((row) => ({ tree: String(row['tree']), head: String(row['head']) }));
      const stillUsed = this.#db.prepare(
        'SELECT 1 FROM snapshots WHERE tree = ? AND head = ? LIMIT 1',
      );
      const unique = new Map(expired.map((ref) => [`${ref.head}:${ref.tree}`, ref]));
      return [...unique.values()].filter((ref) => stillUsed.get(ref.tree, ref.head) === undefined);
    });
    return Promise.resolve(released);
  }

  #snapshots(worktree: string): SnapshotRecord[] {
    return this.#db
      .prepare('SELECT seq, tree, head, observed_at FROM snapshots WHERE worktree = ? ORDER BY seq')
      .all(worktree)
      .map(toSnapshot);
  }

  #transaction<T>(body: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = body();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }
}
