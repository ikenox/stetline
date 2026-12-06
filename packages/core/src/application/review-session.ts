import type { FileDiff } from '../lineage/diff';
import type { DisplayedFile, InvariantViolation } from '../lineage/display';
import { buildDisplay } from '../lineage/display';
import type { Commit, SnapshotRecord } from '../lineage/graph';
import { buildGraph, snapshotId } from '../lineage/graph';
import type { EdgeDiff } from '../lineage/line-identity';
import { BirthResolver } from '../lineage/line-identity';
import type { Comment, CommentLocation } from '../review/comments';
import { createComment, locateComment } from '../review/comments';
import { formatFeedback } from '../review/feedback';
import type { Progress, Reviewed } from '../review/review-state';
import {
  applyRange,
  checkableKeys,
  fileProgress,
  setKeys,
  toggleHunk,
  toggleRow,
} from '../review/review-state';
import { DiffCache } from './diff-cache';
import { asRecord } from './json';
import type { Clock, FeedbackSink, LocalRepository, Storage } from './ports';

/** What to review (REQ-TARGET-LOCAL-HEAD, REQ-TARGET-LOCAL-MAINLINE, REQ-TARGET-COMMITS). */
export type TargetSpec =
  /** The working tree against HEAD, or the branch and the working tree against the mainline. */
  | { readonly kind: 'local'; readonly mode: 'head' | 'mainline' }
  /** Commits `from ..= to` of the current branch, given by their SHAs or SHA prefixes. */
  | { readonly kind: 'commits'; readonly from: string; readonly to: string };

export type Dependencies = {
  readonly storage: Storage;
  readonly feedback: FeedbackSink;
  readonly clock: Clock;
  readonly local: LocalRepository;
  /** Caches edge diffs between sessions (docs/design/data-sources.md). */
  readonly diffCache?: DiffCache;
};

export type CommentView = Comment & { readonly location: CommentLocation };

export class TargetUnavailableError extends Error {
  override readonly name = 'TargetUnavailableError';
}

/** Data are kept for 90 days after a target was last opened (ADR 0009). */
export const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

const REVIEWED_KEY = 'reviewed';
const TARGETS_KEY = 'targets';
const commentsKey = (targetId: string) => `comments:${targetId}`;
const snapshotsKey = (root: string) => `snapshots:${root}`;

type Loaded = {
  readonly targetId: string;
  readonly label: string;
  readonly ends: { readonly old: string; readonly new: string };
  readonly files: readonly DisplayedFile[];
  readonly violations: readonly InvariantViolation[];
  readonly untrackableReason: string | undefined;
};

const asNumberRecord = (value: unknown): Record<string, number> =>
  Object.fromEntries(
    Object.entries(asRecord(value)).filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number',
    ),
  );

const isComment = (value: unknown): value is Comment => {
  const record = asRecord(value);
  return (
    typeof record['id'] === 'string' &&
    typeof record['body'] === 'string' &&
    Array.isArray(record['anchors']) &&
    (record['state'] === 'draft' || record['state'] === 'sent') &&
    typeof record['origin'] === 'object'
  );
};

const isSnapshotRecord = (value: unknown): value is SnapshotRecord => {
  const record = asRecord(value);
  return (
    typeof record['tree'] === 'string' &&
    typeof record['head'] === 'string' &&
    typeof record['seq'] === 'number' &&
    typeof record['observedAt'] === 'number'
  );
};

const knownDiff = (diff: EdgeDiff, what: string): readonly FileDiff[] => {
  if (diff.kind === 'unknown') {
    throw new TargetUnavailableError(`the diff of ${what} is not available: ${diff.reason}`);
  }
  return diff.files;
};

/** A review of one target: its displayed diff, review state and comments. */
export class ReviewSession {
  readonly #deps: Dependencies;
  readonly #spec: TargetSpec;
  #loaded: Loaded;
  #reviewed: Reviewed;
  #touched: Record<string, number>;
  #comments: Comment[];
  #anchor: { readonly file: number; readonly row: number } | undefined;
  #nextCommentId = 0;

  private constructor(
    deps: Dependencies,
    spec: TargetSpec,
    loaded: Loaded,
    touched: Record<string, number>,
    comments: Comment[],
  ) {
    this.#deps = deps;
    this.#spec = spec;
    this.#loaded = loaded;
    this.#touched = touched;
    this.#reviewed = new Set(Object.keys(touched));
    this.#comments = comments;
  }

  /** Opens a target: loads it and prunes expired data. */
  static async open(deps: Dependencies, spec: TargetSpec): Promise<ReviewSession> {
    const now = await deps.clock.now();
    await prune(deps, now);
    const loaded = await load(deps, spec, now);
    const touched = asNumberRecord(await deps.storage.get(REVIEWED_KEY));
    const comments = (await readArray(deps.storage, commentsKey(loaded.targetId))).filter(
      isComment,
    );
    const session = new ReviewSession(deps, spec, loaded, touched, comments);
    await session.#touchTarget(now);
    return session;
  }

  get label(): string {
    return this.#loaded.label;
  }

  get spec(): TargetSpec {
    return this.#spec;
  }

  get files(): readonly DisplayedFile[] {
    return this.#loaded.files;
  }

  get reviewed(): Reviewed {
    return this.#reviewed;
  }

  /** Problems to show: why the target is untrackable, and broken invariants (LID-INVARIANT-CONTENT). */
  get errors(): readonly string[] {
    const errors: string[] = [];
    if (this.#loaded.untrackableReason !== undefined) {
      errors.push(`Lines cannot be tracked: ${this.#loaded.untrackableReason}`);
    }
    for (const violation of this.#loaded.violations) {
      errors.push(
        `Invariant violated at ${violation.path}:${violation.line} (${violation.sign}): expected ${JSON.stringify(violation.expected)}, displayed ${JSON.stringify(violation.actual)}`,
      );
    }
    return errors;
  }

  get anchor(): { readonly file: number; readonly row: number } | undefined {
    return this.#anchor;
  }

  progress(fileIndex: number): Progress {
    return fileProgress(this.#reviewed, this.#file(fileIndex));
  }

  get comments(): readonly CommentView[] {
    return this.#comments.map((comment) => ({
      ...comment,
      location: locateComment(comment, this.#loaded.files),
    }));
  }

  /**
   * A click on a change line (REQ-RANGE-ANCHOR, REQ-RANGE-SHIFT). Without `shift`, toggles the line
   * and makes it the anchor. With `shift` and an anchor in the same file, applies the range.
   */
  async clickRow(
    fileIndex: number,
    row: number,
    options: { readonly shift?: boolean } = {},
  ): Promise<void> {
    const file = this.#file(fileIndex);
    if (options.shift === true && this.#anchor !== undefined && this.#anchor.file === fileIndex) {
      await this.#setReviewed(applyRange(this.#reviewed, file, this.#anchor.row, row));
    } else {
      await this.#setReviewed(toggleRow(this.#reviewed, file, row));
      this.#anchor = { file: fileIndex, row };
    }
  }

  /** REQ-HUNK-TOGGLE. */
  async toggleHunk(fileIndex: number, hunkIndex: number): Promise<void> {
    await this.#setReviewed(toggleHunk(this.#reviewed, this.#file(fileIndex), hunkIndex));
  }

  /** REQ-RESET: clears the review state of every change line of the target. */
  async reset(): Promise<void> {
    const keys = this.#loaded.files.flatMap((file) => checkableKeys(file.rows));
    await this.#setReviewed(setKeys(this.#reviewed, keys, false));
    this.#anchor = undefined;
  }

  /** REQ-COMMENT-RANGE: adds a draft comment on rows `first ..= last` of a file. */
  async addComment(fileIndex: number, first: number, last: number, body: string): Promise<string> {
    const now = await this.#deps.clock.now();
    const id = `${now.toString(36)}-${(this.#nextCommentId++).toString(36)}`;
    const comment = createComment({
      id,
      file: this.#file(fileIndex),
      first,
      last,
      body,
      state: this.#loaded.ends.new,
    });
    this.#comments = [...this.#comments, comment];
    await this.#saveComments();
    return id;
  }

  async deleteComment(id: string): Promise<void> {
    this.#comments = this.#comments.filter((comment) => comment.id !== id);
    await this.#saveComments();
  }

  /**
   * Sends every draft comment as one message (REQ-COMMENT-BATCH) to the prompt box
   * (REQ-COMMENT-FILL) or as a prompt (REQ-COMMENT-SUBMIT), then marks them sent
   * (REQ-COMMENT-SENT). Returns the number of comments sent.
   */
  async submitComments(mode: 'fill' | 'submit'): Promise<number> {
    const drafts = this.#comments.filter((comment) => comment.state === 'draft');
    if (drafts.length === 0) {
      return 0;
    }
    await this.#send(mode, drafts);
    const sent = new Set(drafts.map((comment) => comment.id));
    this.#comments = this.#comments.map((comment) =>
      sent.has(comment.id) ? { ...comment, state: 'sent' } : comment,
    );
    await this.#saveComments();
    return drafts.length;
  }

  /** REQ-COMMENT-SENT: sends a comment again. */
  async resendComment(id: string, mode: 'fill' | 'submit'): Promise<void> {
    const comment = this.#comments.find((candidate) => candidate.id === id);
    if (comment !== undefined) {
      await this.#send(mode, [comment]);
    }
  }

  /** Reloads the target, taking a new snapshot for local changes (LID-SNAPSHOT-OBSERVE). */
  async refresh(): Promise<void> {
    const now = await this.#deps.clock.now();
    this.#loaded = await load(this.#deps, this.#spec, now);
    this.#anchor = undefined;
    await this.#touchTarget(now);
  }

  async #send(mode: 'fill' | 'submit', comments: readonly Comment[]): Promise<void> {
    const text = formatFeedback({ label: this.#loaded.label }, comments);
    if (mode === 'fill') {
      await this.#deps.feedback.fill(text);
    } else {
      await this.#deps.feedback.submit(text);
    }
  }

  #file(fileIndex: number): DisplayedFile {
    const file = this.#loaded.files[fileIndex];
    if (file === undefined) {
      throw new RangeError(`file ${fileIndex} is out of range`);
    }
    return file;
  }

  async #setReviewed(next: Reviewed): Promise<void> {
    const now = await this.#deps.clock.now();
    const touched: Record<string, number> = {};
    for (const key of next) {
      touched[key] = this.#touched[key] ?? now;
    }
    this.#reviewed = next;
    this.#touched = touched;
    await this.#deps.storage.set(REVIEWED_KEY, touched);
  }

  /** Records that the target and its reviewed lines were used now, for retention. */
  async #touchTarget(now: number): Promise<void> {
    const targets = asNumberRecord(await this.#deps.storage.get(TARGETS_KEY));
    targets[this.#loaded.targetId] = now;
    await this.#deps.storage.set(TARGETS_KEY, targets);
    const displayedKeys = this.#loaded.files.flatMap((file) => checkableKeys(file.rows));
    let changed = false;
    for (const key of displayedKeys) {
      if (this.#reviewed.has(key)) {
        this.#touched[key] = now;
        changed = true;
      }
    }
    if (changed) {
      await this.#deps.storage.set(REVIEWED_KEY, this.#touched);
    }
  }

  async #saveComments(): Promise<void> {
    await this.#deps.storage.set(commentsKey(this.#loaded.targetId), this.#comments);
  }
}

const readArray = async (storage: Storage, key: string): Promise<unknown[]> => {
  const value = await storage.get(key);
  return Array.isArray(value) ? value : [];
};

/** Deletes data of targets, reviewed lines and snapshots unused for 90 days (ADR 0009). */
export const prune = async (deps: Dependencies, now: number): Promise<void> => {
  const limit = now - RETENTION_MS;
  const targets = asNumberRecord(await deps.storage.get(TARGETS_KEY));
  let targetsChanged = false;
  for (const [targetId, touchedAt] of Object.entries(targets)) {
    if (touchedAt < limit) {
      await deps.storage.delete(commentsKey(targetId));
      delete targets[targetId];
      targetsChanged = true;
    }
  }
  if (targetsChanged) {
    await deps.storage.set(TARGETS_KEY, targets);
  }

  const reviewed = asNumberRecord(await deps.storage.get(REVIEWED_KEY));
  const kept = Object.fromEntries(
    Object.entries(reviewed).filter(([, touchedAt]) => touchedAt >= limit),
  );
  if (Object.keys(kept).length !== Object.keys(reviewed).length) {
    await deps.storage.set(REVIEWED_KEY, kept);
  }

  const root = await deps.local.root();
  const snapshots = (await readArray(deps.storage, snapshotsKey(root))).filter(isSnapshotRecord);
  const fresh = snapshots.filter((snapshot) => snapshot.observedAt >= limit);
  if (fresh.length !== snapshots.length) {
    for (const snapshot of snapshots.filter((candidate) => candidate.observedAt < limit)) {
      await deps.local.release(snapshot);
    }
    await deps.storage.set(snapshotsKey(root), fresh);
  }
};

/**
 * Loads a target. Every target of a repository shares one tracking graph: the commits of the
 * current branch since the mainline, so that the review state is shared between the views
 * (REQ-SHARE-RANGE).
 */
const load = async (deps: Dependencies, spec: TargetSpec, now: number): Promise<Loaded> => {
  const { local } = deps;
  const root = await local.root();
  const head = await local.head();
  const base = await local.mergeBase(await local.mainline(), head);
  const commits: readonly Commit[] = await local.commits(base, head);

  let old: string;
  let next: string;
  let snapshot: SnapshotRecord | undefined;
  let label: string;
  if (spec.kind === 'local') {
    snapshot = await recordSnapshot(
      deps.storage,
      local,
      root,
      { tree: await local.snapshot(), head },
      now,
    );
    old = spec.mode === 'head' ? head : base;
    next = snapshot.tree;
    label =
      spec.mode === 'head'
        ? 'the uncommitted changes of the working tree'
        : 'the changes of the current branch, including uncommitted changes';
  } else {
    const from = commitByPrefix(commits, spec.from);
    const to = commitByPrefix(commits, spec.to);
    const parent = from.parents[0];
    if (parent === undefined) {
      throw new TargetUnavailableError(`commit ${from.sha} has no parent`);
    }
    old = parent;
    next = to.sha;
    label =
      from.sha === to.sha
        ? `commit ${short(from.sha)}`
        : `commits ${short(from.sha)}..${short(to.sha)}`;
  }

  const cache = deps.diffCache ?? new DiffCache();
  const diff = (from: string, to: string) => cache.get(from, to, () => local.diff(from, to));
  const graph = await buildGraph({
    commits,
    displayOld: old,
    snapshots: await readSnapshots(deps),
    ...(snapshot === undefined ? {} : { displaySnapshot: snapshot }),
    ancestry: (a, b) => local.ancestry(a, b),
    commitDiff: diff,
    localDiff: diff,
    hasLocalCommit: () => Promise.resolve(true),
  });
  const display = knownDiff(await local.diff(old, next), `${old}..${next}`);
  return finish({
    targetId: `local:${root}`,
    label,
    ends: { old, new: snapshot === undefined ? next : snapshotId(snapshot) },
    display,
    graph,
  });
};

const readSnapshots = async (deps: Dependencies): Promise<readonly SnapshotRecord[]> =>
  (await readArray(deps.storage, snapshotsKey(await deps.local.root()))).filter(isSnapshotRecord);

/**
 * Records a snapshot unless it is the same as the last one observed on the same HEAD
 * (LID-SNAPSHOT-DEDUP), and keeps it reachable (LID-SNAPSHOT-RETAIN).
 */
const recordSnapshot = async (
  storage: Storage,
  local: LocalRepository,
  root: string,
  ref: { readonly tree: string; readonly head: string },
  now: number,
): Promise<SnapshotRecord> => {
  const snapshots = (await readArray(storage, snapshotsKey(root))).filter(isSnapshotRecord);
  const last = snapshots.filter((snapshot) => snapshot.head === ref.head).at(-1);
  if (last !== undefined && last.tree === ref.tree) {
    const touched = snapshots.map((snapshot) =>
      snapshot.seq === last.seq ? { ...snapshot, observedAt: now } : snapshot,
    );
    await storage.set(snapshotsKey(root), touched);
    return { ...last, observedAt: now };
  }
  const seq = Math.max(0, ...snapshots.map((snapshot) => snapshot.seq)) + 1;
  const record: SnapshotRecord = { ...ref, seq, observedAt: now };
  await local.retain(record);
  await storage.set(snapshotsKey(root), [...snapshots, record]);
  return record;
};

const short = (sha: string) => sha.slice(0, 7);

/** The one commit of the current branch whose SHA starts with `prefix`. */
const commitByPrefix = (commits: readonly Commit[], prefix: string): Commit => {
  const matches = commits.filter((commit) => commit.sha.startsWith(prefix.toLowerCase()));
  const [match] = matches;
  if (match === undefined || matches.length > 1) {
    throw new TargetUnavailableError(
      matches.length > 1
        ? `${prefix} matches several commits of the current branch`
        : `${prefix} is not a commit of the current branch since the mainline`,
    );
  }
  return match;
};

const finish = (params: {
  readonly targetId: string;
  readonly label: string;
  readonly ends: { readonly old: string; readonly new: string };
  readonly display: readonly FileDiff[];
  readonly graph: Awaited<ReturnType<typeof buildGraph>>;
}): Loaded => {
  const untrackableReason =
    params.graph.kind === 'precondition-failed' ? params.graph.reason : undefined;
  const resolver = new BirthResolver(params.graph.kind === 'ok' ? params.graph.nodes : []);
  const { files, violations } = buildDisplay(params.display, resolver, params.ends, {
    untrackable: untrackableReason !== undefined,
  });
  return {
    targetId: params.targetId,
    label: params.label,
    ends: params.ends,
    files,
    violations,
    untrackableReason,
  };
};
