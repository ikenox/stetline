import type { DisplayedFile } from '@kaiko/lineage';
import type { Comment, CommentLocation } from '@kaiko/review';
import { createComment, isOnBranch, locateComment } from '@kaiko/review';
import { formatFeedback } from '@kaiko/review';
import type { Progress, Reviewed } from '@kaiko/review';
import { checkableKeys, markRows, fileProgress, setKeys } from '@kaiko/review';

import type { DiffCache } from './diff-cache';
import type { Clock, FeedbackSink, LocalRepository, ReviewStore } from './ports';
import { prune } from './retention';
import type { LoadedTarget, TargetSpec } from './target';
import { loadTarget } from './target';

export type Dependencies = {
  readonly store: ReviewStore;
  readonly feedback: FeedbackSink;
  readonly clock: Clock;
  readonly local: LocalRepository;
  /** Caches edge diffs between sessions. */
  readonly diffCache?: DiffCache;
};

export type CommentView = Comment & { readonly location: CommentLocation };

/** The comments of the loaded target's working tree that belong to its checked-out branch. */
const commentsOf = async (
  deps: Pick<Dependencies, 'store'>,
  loaded: LoadedTarget,
): Promise<Comment[]> =>
  (await deps.store.comments(loaded.worktree)).filter((comment) =>
    isOnBranch(comment, loaded.branch),
  );

/** A review of one target: its displayed diff, review state and comments. */
export class ReviewSession {
  readonly #deps: Dependencies;
  readonly #spec: TargetSpec;
  #loaded: LoadedTarget;
  #reviewed: Reviewed;
  #comments: Comment[];
  #nextCommentId = 0;

  private constructor(
    deps: Dependencies,
    spec: TargetSpec,
    loaded: LoadedTarget,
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
    const loaded = await loadTarget(deps, spec, now);
    const reviewed = await deps.store.reviewedKeys();
    const comments = await commentsOf(deps, loaded);
    const session = new ReviewSession(deps, spec, loaded, reviewed, comments);
    await session.#touchDisplayed(now);
    return session;
  }

  get label(): string {
    return this.#loaded.label;
  }

  /** The root of the working tree under review. */
  get worktree(): string {
    return this.#loaded.worktree;
  }

  /** The branch checked out in the working tree, or null when HEAD is detached. */
  get branch(): string | null {
    return this.#loaded.branch;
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
   * Marks the change lines among rows `first ..= last` of a file as reviewed, or clears them
   * (REQ-APP-MARK).
   */
  async mark(fileIndex: number, first: number, last: number, reviewed: boolean): Promise<void> {
    await this.#setReviewed(
      markRows(this.#reviewed, this.#file(fileIndex), { first, last }, reviewed),
    );
  }

  /** REQ-APP-RESET: clears the review state of every change line of the target. */
  async reset(): Promise<void> {
    const keys = this.#loaded.files.flatMap((file) => checkableKeys(file.rows));
    await this.#setReviewed(setKeys(this.#reviewed, keys, false));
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
      branch: this.#loaded.branch,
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
    this.#loaded = await loadTarget(this.#deps, this.#spec, now);
    this.#reviewed = await this.#deps.store.reviewedKeys();
    this.#comments = await commentsOf(this.#deps, this.#loaded);
    await this.#touchDisplayed(now);
  }

  async #send(mode: 'fill' | 'submit', comments: readonly Comment[]): Promise<void> {
    const text = formatFeedback(
      { label: this.#loaded.label, worktree: this.#loaded.worktree, branch: this.#loaded.branch },
      comments,
    );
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
