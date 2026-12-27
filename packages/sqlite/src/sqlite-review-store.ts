import type { ReviewStore } from '@stetline/application';
import { observeWorkingTree } from '@stetline/lineage';
import type { SnapshotRecord, SnapshotRef } from '@stetline/lineage';
import type {
  Comment,
  Group,
  GroupItem,
  Grouping,
  MarkedBy,
  Notes,
  Reply,
  ReplyAuthor,
  Reviewed,
} from '@stetline/review';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Different versions of Stetline may use the same database at once (the plugin pins one version,
 * `npx stetline` runs another), so the schema only ever grows: tables and columns with
 * defaults may be added, but none may be removed or change meaning. Queries name their columns,
 * so a version ignores what it does not know. A change that cannot keep this goes to a new database
 * file.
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
CREATE TABLE IF NOT EXISTS workspace_comments (
  workspace TEXT NOT NULL,
  id TEXT NOT NULL,
  comment TEXT NOT NULL,
  last_used INTEGER NOT NULL,
  PRIMARY KEY (workspace, id)
);
CREATE TABLE IF NOT EXISTS workspace_comment_replies (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace TEXT NOT NULL,
  comment_id TEXT NOT NULL,
  reply TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workspace_comment_replies_by_comment
  ON workspace_comment_replies (workspace, comment_id);
CREATE TABLE IF NOT EXISTS workspace_groupings (
  workspace TEXT PRIMARY KEY,
  grouping TEXT NOT NULL,
  last_used INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workspace_notes (
  workspace TEXT PRIMARY KEY,
  notes TEXT NOT NULL,
  last_used INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS snapshots (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  worktree TEXT NOT NULL,
  tree TEXT NOT NULL,
  head TEXT NOT NULL,
  observed_at INTEGER NOT NULL
);
`;

/**
 * Who marked a line (`MarkedBy`), added to databases of versions that did not record it. Those
 * versions, which may still write to the same database, only have marks of the reviewer's.
 */
const ADD_MARKED_BY = "ALTER TABLE reviewed ADD COLUMN marked_by TEXT NOT NULL DEFAULT 'user'";

/**
 * The workspace of a comment kept by working tree (the tables `comments` and
 * `comment_replies`, of versions before workspaces): the branch it was written on, or else its
 * working tree.
 */
const LEGACY_WORKSPACE = `CASE WHEN json_type(c.comment, '$.origin.branch') = 'text'
  THEN 'refs/heads/' || json_extract(c.comment, '$.origin.branch')
  ELSE 'worktree:' || c.worktree END`;

/**
 * Copies the comments kept by working tree into their workspaces, once per database. A comment
 * or a reply that is not JSON (a damaged row) is left behind, with the replies to such a comment,
 * so that it cannot keep the database from opening.
 */
const MIGRATE_TO_WORKSPACES = `
INSERT OR IGNORE INTO workspace_comments (workspace, id, comment, last_used)
  SELECT ${LEGACY_WORKSPACE}, c.id, c.comment, c.last_used FROM comments c
  WHERE json_valid(c.comment)
  ORDER BY c.rowid;
INSERT INTO workspace_comment_replies (workspace, comment_id, reply)
  SELECT ${LEGACY_WORKSPACE}, r.comment_id, r.reply
  FROM comment_replies r JOIN comments c ON c.worktree = r.worktree AND c.id = r.comment_id
  WHERE json_valid(c.comment) AND json_valid(r.reply)
  ORDER BY r.seq;
`;

type StoredComment = Omit<Comment, 'resolved' | 'pending' | 'replies' | 'readUpTo'> & {
  readonly resolved?: unknown;
  /** `draft` while it is kept to send later; `sent`, or absent, once sent. */
  readonly state?: unknown;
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Whether a value names lines as an item of a grouping and a note do. */
const isItem = (value: unknown): value is GroupItem =>
  isRecord(value) &&
  typeof value['path'] === 'string' &&
  Array.isArray(value['keys']) &&
  value['keys'].every((key) => typeof key === 'string');

/** A grouping as stored: versions before the IDs of groups store none. */
type StoredGrouping = {
  readonly groups: readonly (Omit<Group, 'id'> & { readonly id?: string })[];
};

/**
 * Gives an ID to each group stored without one, made of what is stored: the same at every read, and
 * another once such a version stores another grouping.
 */
const withIds = (stored: StoredGrouping): Grouping => ({
  groups: stored.groups.map((group, index) => ({
    ...group,
    id:
      group.id ??
      createHash('sha256')
        .update(JSON.stringify([index, group]))
        .digest('hex'),
  })),
});

/**
 * Whether a stored grouping has the shape this version reads; one of another shape (e.g. of an
 * earlier development version) is not read, so that it cannot keep the review from opening.
 */
const isGrouping = (value: unknown): value is StoredGrouping =>
  isRecord(value) &&
  Array.isArray(value['groups']) &&
  value['groups'].every(
    (group) =>
      isRecord(group) &&
      (group['id'] === undefined || typeof group['id'] === 'string') &&
      typeof group['title'] === 'string' &&
      typeof group['summary'] === 'string' &&
      Array.isArray(group['items']) &&
      group['items'].every(isItem),
  );

/** Whether stored notes have the shape this version reads, as for a grouping. */
const isNotes = (value: unknown): value is Notes =>
  isRecord(value) &&
  typeof value['postedAt'] === 'number' &&
  Array.isArray(value['notes']) &&
  value['notes'].every((note) => isItem(note) && 'body' in note && typeof note.body === 'string');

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
      const recordsMarkedBy = db
        .prepare("SELECT 1 FROM pragma_table_info('reviewed') WHERE name = 'marked_by'")
        .get();
      if (recordsMarkedBy === undefined) {
        db.exec(ADD_MARKED_BY);
      }
      const migrated = db
        .prepare("INSERT OR IGNORE INTO migrations (name) VALUES ('workspaces')")
        .run();
      if (migrated.changes > 0) {
        db.exec(MIGRATE_TO_WORKSPACES);
      }
    });
    return store;
  }

  close(): void {
    this.#db.close();
  }

  reviewedKeys(): Promise<Reviewed> {
    const rows = this.#db.prepare('SELECT key, marked_by FROM reviewed').all();
    return Promise.resolve(
      new Map(
        rows.map((row) => [String(row['key']), row['marked_by'] === 'agent' ? 'agent' : 'user']),
      ),
    );
  }

  addReviewed(keys: readonly string[], now: number, by: MarkedBy): Promise<void> {
    const insert = this.#db.prepare(
      'INSERT INTO reviewed (key, last_used, marked_by) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING',
    );
    this.#transaction(() => {
      for (const key of keys) {
        insert.run(key, now, by);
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

  comments(workspace: string): Promise<Comment[]> {
    const rows = this.#db
      .prepare('SELECT comment FROM workspace_comments WHERE workspace = ? ORDER BY rowid')
      .all(workspace);
    const replies = new Map<string, Reply[]>();
    for (const row of this.#db
      .prepare(
        'SELECT comment_id, reply FROM workspace_comment_replies WHERE workspace = ? ORDER BY seq',
      )
      .all(workspace)) {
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
          pending: stored.state === 'draft',
          replies: replies.get(stored.id) ?? [],
          readUpTo: typeof stored.readUpTo === 'number' ? stored.readUpTo : 0,
        })),
    );
  }

  /**
   * Fields of a stored comment that this version does not know are kept, for newer versions. A
   * pending comment is stored with `state: 'draft'` and a sent one with `state: 'sent'`, as the
   * versions that kept unsent drafts wrote and require them. What was read is kept as it is
   * stored, so that a comment read since it was loaded is not set back.
   */
  saveComment(workspace: string, comment: Comment, now: number): Promise<void> {
    const { replies: _replies, readUpTo: _readUpTo, pending, ...stored } = comment;
    this.#db
      .prepare(
        `INSERT INTO workspace_comments (workspace, id, comment, last_used) VALUES (?, ?, ?, ?)
         ON CONFLICT (workspace, id) DO UPDATE
           SET comment = json_patch(workspace_comments.comment, excluded.comment), last_used = excluded.last_used`,
      )
      .run(
        workspace,
        comment.id,
        JSON.stringify({ ...stored, state: pending ? 'draft' : 'sent' }),
        now,
      );
    return Promise.resolve();
  }

  addReply(workspace: string, id: string, reply: Reply, now: number): Promise<void> {
    this.#transaction(() => {
      this.#db
        .prepare(
          'INSERT INTO workspace_comment_replies (workspace, comment_id, reply) VALUES (?, ?, ?)',
        )
        .run(workspace, id, JSON.stringify(reply));
      this.#db
        .prepare('UPDATE workspace_comments SET last_used = ? WHERE workspace = ? AND id = ?')
        .run(now, workspace, id);
    });
    return Promise.resolve();
  }

  markRead(
    workspace: string,
    reads: readonly { readonly id: string; readonly upTo: number }[],
    now: number,
  ): Promise<void> {
    const read = this.#db.prepare(
      `UPDATE workspace_comments
       SET comment = json_set(comment, '$.readUpTo',
             max(coalesce(json_extract(comment, '$.readUpTo'), 0), CAST(? AS INTEGER))),
           last_used = ?
       WHERE workspace = ? AND id = ?`,
    );
    this.#transaction(() => {
      for (const { id, upTo } of reads) {
        read.run(upTo, now, workspace, id);
      }
    });
    return Promise.resolve();
  }

  deleteComment(workspace: string, id: string): Promise<void> {
    this.#transaction(() => {
      this.#db
        .prepare('DELETE FROM workspace_comments WHERE workspace = ? AND id = ?')
        .run(workspace, id);
      this.#db
        .prepare('DELETE FROM workspace_comment_replies WHERE workspace = ? AND comment_id = ?')
        .run(workspace, id);
    });
    return Promise.resolve();
  }

  markReplySent(workspace: string, id: string, at: number): Promise<void> {
    this.#db
      .prepare(
        `UPDATE workspace_comment_replies SET reply = json_remove(reply, '$.pending')
          WHERE workspace = ? AND comment_id = ?
            AND json_extract(reply, '$.author') = 'user' AND json_extract(reply, '$.at') = ?`,
      )
      .run(workspace, id, at);
    return Promise.resolve();
  }

  deleteReply(workspace: string, id: string, author: ReplyAuthor, at: number): Promise<void> {
    this.#db
      .prepare(
        `DELETE FROM workspace_comment_replies
          WHERE workspace = ? AND comment_id = ?
            AND json_extract(reply, '$.author') = ? AND json_extract(reply, '$.at') = ?`,
      )
      .run(workspace, id, author, at);
    return Promise.resolve();
  }

  touchComments(workspace: string, ids: readonly string[], now: number): Promise<void> {
    const touch = this.#db.prepare(
      'UPDATE workspace_comments SET last_used = ? WHERE workspace = ? AND id = ?',
    );
    this.#transaction(() => {
      for (const id of ids) {
        touch.run(now, workspace, id);
      }
    });
    return Promise.resolve();
  }

  grouping(workspace: string): Promise<Grouping | null> {
    return Promise.resolve(this.#grouping(workspace));
  }

  saveGrouping(workspace: string, grouping: Grouping, now: number): Promise<void> {
    this.#saveGrouping(workspace, grouping, now);
    return Promise.resolve();
  }

  // Async, so that what `change` throws rejects the promise.
  async updateGrouping(
    workspace: string,
    change: (grouping: Grouping | null) => Grouping | null,
    now: number,
  ): Promise<Grouping | null> {
    return this.#transaction(() => {
      const grouping = change(this.#grouping(workspace));
      if (grouping === null) {
        this.#db.prepare('DELETE FROM workspace_groupings WHERE workspace = ?').run(workspace);
      } else {
        this.#saveGrouping(workspace, grouping, now);
      }
      return grouping;
    });
  }

  touchGrouping(workspace: string, now: number): Promise<void> {
    this.#db
      .prepare('UPDATE workspace_groupings SET last_used = ? WHERE workspace = ?')
      .run(now, workspace);
    return Promise.resolve();
  }

  notes(workspace: string): Promise<Notes | null> {
    const row = this.#db
      .prepare('SELECT notes FROM workspace_notes WHERE workspace = ?')
      .get(workspace);
    const notes: unknown = row === undefined ? null : JSON.parse(String(row['notes']));
    return Promise.resolve(isNotes(notes) ? notes : null);
  }

  saveNotes(workspace: string, notes: Notes, now: number): Promise<void> {
    this.#db
      .prepare(
        `INSERT INTO workspace_notes (workspace, notes, last_used) VALUES (?, ?, ?)
         ON CONFLICT (workspace) DO UPDATE
           SET notes = excluded.notes, last_used = excluded.last_used`,
      )
      .run(workspace, JSON.stringify(notes), now);
    return Promise.resolve();
  }

  touchNotes(workspace: string, now: number): Promise<void> {
    this.#db
      .prepare('UPDATE workspace_notes SET last_used = ? WHERE workspace = ?')
      .run(now, workspace);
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
      this.#db.prepare('DELETE FROM workspace_comments WHERE last_used < ?').run(limit);
      this.#db.prepare('DELETE FROM workspace_groupings WHERE last_used < ?').run(limit);
      this.#db.prepare('DELETE FROM workspace_notes WHERE last_used < ?').run(limit);
      this.#db
        .prepare(
          `DELETE FROM workspace_comment_replies WHERE NOT EXISTS (
             SELECT 1 FROM workspace_comments AS c
             WHERE c.workspace = workspace_comment_replies.workspace
               AND c.id = workspace_comment_replies.comment_id
           )`,
        )
        .run();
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

  #grouping(workspace: string): Grouping | null {
    const row = this.#db
      .prepare('SELECT grouping FROM workspace_groupings WHERE workspace = ?')
      .get(workspace);
    const grouping: unknown = row === undefined ? null : JSON.parse(String(row['grouping']));
    return isGrouping(grouping) ? withIds(grouping) : null;
  }

  #saveGrouping(workspace: string, grouping: Grouping, now: number): void {
    this.#db
      .prepare(
        `INSERT INTO workspace_groupings (workspace, grouping, last_used) VALUES (?, ?, ?)
         ON CONFLICT (workspace) DO UPDATE
           SET grouping = excluded.grouping, last_used = excluded.last_used`,
      )
      .run(workspace, JSON.stringify(grouping), now);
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
