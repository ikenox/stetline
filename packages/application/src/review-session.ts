import type { FileDiff } from '@kaiko/lineage';
import type { DisplayedFile, InvariantViolation } from '@kaiko/lineage';
import { buildDisplay } from '@kaiko/lineage';
import type { Commit, SnapshotRecord, SnapshotRef } from '@kaiko/lineage';
import { buildGraph, snapshotId } from '@kaiko/lineage';
import type { EdgeDiff } from '@kaiko/lineage';
import { BirthResolver } from '@kaiko/lineage';
import type { Comment, CommentLocation } from '@kaiko/review';
import { createComment, locateComment } from '@kaiko/review';
import { formatFeedback } from '@kaiko/review';
import type { Progress, Reviewed } from '@kaiko/review';
import {
  applyRange,
  checkableKeys,
  fileProgress,
  setKeys,
  toggleHunk,
  toggleRow,
} from '@kaiko/review';

import { DiffCache } from './diff-cache';
import type { Clock, FeedbackSink, LocalRepository, ReviewStore } from './ports';

/** What to review (REQ-APP-TARGET-LOCAL-HEAD, REQ-APP-TARGET-LOCAL-MAINLINE, REQ-APP-TARGET-COMMITS). */
export type TargetSpec =
  /** The working tree against HEAD, or the branch and the working tree against the mainline. */
  | { readonly kind: 'local'; readonly mode: 'head' | 'mainline' }
  /** Commits `from ..= to` of the current branch, given by their SHAs or SHA prefixes. */
  | { readonly kind: 'commits'; readonly from: string; readonly to: string };

export type Dependencies = {
  readonly store: ReviewStore;
  readonly feedback: FeedbackSink;
  readonly clock: Clock;
  readonly local: LocalRepository;
  /** Caches edge diffs between sessions. */
  readonly diffCache?: DiffCache;
};

export type CommentView = Comment & { readonly location: CommentLocation };

export class TargetUnavailableError extends Error {
  override readonly name = 'TargetUnavailableError';
}

/** Data are kept for 90 days after they were last used (REQ-APP-RETENTION). */
export const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

type Loaded = {
  /** The working tree's root, which owns comments and snapshots. */
  readonly worktree: string;
  readonly label: string;
  readonly ends: { readonly old: string; readonly new: string };
  /** The objects (commits or trees) the displayed diff is between, by full name. */
  readonly revisions: { readonly old: string; readonly new: string };
  readonly files: readonly DisplayedFile[];
  readonly violations: readonly InvariantViolation[];
  readonly untrackableReason: string | undefined;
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
  #comments: Comment[];
  #anchor: { readonly file: number; readonly row: number } | undefined;
  #nextCommentId = 0;

  private constructor(
    deps: Dependencies,
    spec: TargetSpec,
    loaded: Loaded,
    reviewed: Reviewed,
    comments: Comment[],
  ) {
    this.#deps = deps;
    this.#spec = spec;
    this.#loaded = loaded;
    this.#reviewed = reviewed;
    this.#comments = comments;
  }

  /** Opens a target: loads it and prunes expired data. */
  static async open(deps: Dependencies, spec: TargetSpec): Promise<ReviewSession> {
    const now = await deps.clock.now();
    await prune(deps, now);
    const loaded = await load(deps, spec, now);
    const reviewed = await deps.store.reviewedKeys();
    const comments = await deps.store.comments(loaded.worktree);
    const session = new ReviewSession(deps, spec, loaded, reviewed, comments);
    await session.#touchDisplayed(now);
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

  /** The objects (commits or trees) the displayed diff is between, to read its files from. */
  get revisions(): { readonly old: string; readonly new: string } {
    return this.#loaded.revisions;
  }

  get reviewed(): Reviewed {
    return this.#reviewed;
  }

  /** Problems to show: why the target is untrackable, and broken invariants. */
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
   * A click on a change line (REQ-APP-RANGE-ANCHOR, REQ-APP-RANGE-SHIFT). Without `shift`, toggles the line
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

  /** REQ-APP-HUNK-TOGGLE. */
  async toggleHunk(fileIndex: number, hunkIndex: number): Promise<void> {
    await this.#setReviewed(toggleHunk(this.#reviewed, this.#file(fileIndex), hunkIndex));
  }

  /** REQ-APP-RESET: clears the review state of every change line of the target. */
  async reset(): Promise<void> {
    const keys = this.#loaded.files.flatMap((file) => checkableKeys(file.rows));
    await this.#setReviewed(setKeys(this.#reviewed, keys, false));
    this.#anchor = undefined;
  }

  /** REQ-APP-COMMENT-RANGE: adds a draft comment on rows `first ..= last` of a file. */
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
    await this.#deps.store.saveComment(this.#loaded.worktree, comment, now);
    return id;
  }

  async deleteComment(id: string): Promise<void> {
    this.#comments = this.#comments.filter((comment) => comment.id !== id);
    await this.#deps.store.deleteComment(this.#loaded.worktree, id);
  }

  /**
   * Sends every draft comment as one message (REQ-APP-COMMENT-BATCH) to the prompt box
   * (REQ-APP-COMMENT-SEND-MODE) or as a prompt (REQ-APP-COMMENT-SEND-MODE), then marks them sent
   * (REQ-APP-COMMENT-SENT). Returns the number of comments sent.
   */
  async submitComments(mode: 'fill' | 'submit'): Promise<number> {
    const drafts = this.#comments.filter((comment) => comment.state === 'draft');
    if (drafts.length === 0) {
      return 0;
    }
    await this.#send(mode, drafts);
    const now = await this.#deps.clock.now();
    const sent = new Set(drafts.map((comment) => comment.id));
    this.#comments = this.#comments.map((comment) =>
      sent.has(comment.id) ? { ...comment, state: 'sent' } : comment,
    );
    for (const comment of this.#comments.filter((candidate) => sent.has(candidate.id))) {
      await this.#deps.store.saveComment(this.#loaded.worktree, comment, now);
    }
    return drafts.length;
  }

  /** REQ-APP-COMMENT-SENT: sends a comment again. */
  async resendComment(id: string, mode: 'fill' | 'submit'): Promise<void> {
    const comment = this.#comments.find((candidate) => candidate.id === id);
    if (comment !== undefined) {
      await this.#send(mode, [comment]);
    }
  }

  /** Reloads the target, taking a new snapshot for local changes. */
  async refresh(): Promise<void> {
    const now = await this.#deps.clock.now();
    this.#loaded = await load(this.#deps, this.#spec, now);
    this.#reviewed = await this.#deps.store.reviewedKeys();
    this.#comments = await this.#deps.store.comments(this.#loaded.worktree);
    this.#anchor = undefined;
    await this.#touchDisplayed(now);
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
    const added = [...next].filter((key) => !this.#reviewed.has(key));
    const removed = [...this.#reviewed].filter((key) => !next.has(key));
    if (added.length > 0) {
      await this.#deps.store.addReviewed(added, await this.#deps.clock.now());
    }
    if (removed.length > 0) {
      await this.#deps.store.removeReviewed(removed);
    }
    this.#reviewed = next;
  }

  /** Records that the reviewed lines and comments on the displayed lines were used now. */
  async #touchDisplayed(now: number): Promise<void> {
    const displayedKeys = this.#loaded.files
      .flatMap((file) => checkableKeys(file.rows))
      .filter((key) => this.#reviewed.has(key));
    if (displayedKeys.length > 0) {
      await this.#deps.store.touchReviewed(displayedKeys, now);
    }
    const current = this.comments
      .filter((comment) => comment.location.kind === 'current')
      .map((comment) => comment.id);
    if (current.length > 0) {
      await this.#deps.store.touchComments(this.#loaded.worktree, current, now);
    }
  }
}

/** Deletes reviewed lines, comments and snapshots unused for 90 days (REQ-APP-RETENTION). */
export const prune = async (deps: Dependencies, now: number): Promise<void> => {
  for (const snapshot of await deps.store.prune(now - RETENTION_MS)) {
    await deps.local.release(snapshot);
  }
};

/**
 * Loads a target. Every target of a repository shares one tracking graph: the commits of the
 * current branch since the mainline, so that the review state is shared between the views
 * (REQ-APP-SHARE-RANGE).
 */
const load = async (deps: Dependencies, spec: TargetSpec, now: number): Promise<Loaded> => {
  const { local } = deps;
  const worktree = await local.root();
  const head = await local.head();
  const base = await local.mergeBase(await local.mainline(), head);
  const commits: readonly Commit[] = await local.commits(base, head);

  let old: string;
  let next: string;
  let snapshot: SnapshotRecord | undefined;
  let label: string;
  if (spec.kind === 'local') {
    snapshot = await recordSnapshot(deps, worktree, { tree: await local.snapshot(), head }, now);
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
    snapshots: await deps.store.snapshots(worktree),
    ...(snapshot === undefined ? {} : { displaySnapshot: snapshot }),
    ancestry: (a, b) => local.ancestry(a, b),
    commitDiff: diff,
    localDiff: diff,
    hasLocalCommit: () => Promise.resolve(true),
  });
  const display = knownDiff(await local.diff(old, next), `${old}..${next}`);
  return finish({
    worktree,
    label,
    ends: { old, new: snapshot === undefined ? next : snapshotId(snapshot) },
    revisions: { old, new: next },
    display,
    graph,
  });
};

/**
 * Records a snapshot unless it is the same as the last one observed on the same HEAD, and keeps
 * it reachable.
 */
const recordSnapshot = async (
  deps: Dependencies,
  worktree: string,
  ref: SnapshotRef,
  now: number,
): Promise<SnapshotRecord> => {
  const last = (await deps.store.snapshots(worktree))
    .filter((snapshot) => snapshot.head === ref.head)
    .at(-1);
  if (last !== undefined && last.tree === ref.tree) {
    await deps.store.touchSnapshot(worktree, last.seq, now);
    return { ...last, observedAt: now };
  }
  await deps.local.retain(ref);
  return deps.store.addSnapshot(worktree, ref, now);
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
  readonly worktree: string;
  readonly label: string;
  readonly ends: { readonly old: string; readonly new: string };
  readonly revisions: { readonly old: string; readonly new: string };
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
    worktree: params.worktree,
    label: params.label,
    ends: params.ends,
    revisions: params.revisions,
    files,
    violations,
    untrackableReason,
  };
};
