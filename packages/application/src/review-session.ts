import type { DisplayedFile } from '@kaiko/lineage';
import type { Comment, CommentLocation, Reply, ReplyAuthor } from '@kaiko/review';
import {
  createComment,
  isOnBranch,
  isUnread,
  lastAgentReplyAt,
  locateComment,
} from '@kaiko/review';
import { formatComment, formatReply } from '@kaiko/review';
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

export type CommentView = Comment & {
  readonly location: CommentLocation;
  /** Whether the agent replied after what the reviewer has read (REQ-APP-COMMENT-READ). */
  readonly unread: boolean;
};

/** There is no comment with the ID in the working tree. */
export class CommentNotFoundError extends Error {
  override readonly name = 'CommentNotFoundError';
}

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

  /**
   * Whether a file is generated, as the attributes (`linguist-generated`) of the new side say
   * (REQ-APP-GENERATED).
   */
  generated(fileIndex: number): boolean {
    return this.#loaded.generated.has(this.#file(fileIndex).path);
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
      unread: isUnread(comment),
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

  /**
   * Adds a comment on rows `first ..= last` of a file (REQ-APP-COMMENT-RANGE) and sends it at once
   * (REQ-APP-COMMENT-SEND). Returns its ID.
   */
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
    await this.#deps.feedback.send(formatComment(this.#target, comment));
    return id;
  }

  /**
   * Adds a reply to a comment of the working tree, whichever branch it was written on
   * (REQ-APP-COMMENT-THREAD). The reviewer's replies are sent to the agent; the agent's are not.
   * Neither resolves the comment.
   */
  async reply(id: string, author: ReplyAuthor, body: string): Promise<void> {
    const comment = (await this.#deps.store.comments(this.#loaded.worktree)).find(
      (candidate) => candidate.id === id,
    );
    if (comment === undefined) {
      throw new CommentNotFoundError(`there is no comment ${id} in ${this.#loaded.worktree}`);
    }
    const now = await this.#deps.clock.now();
    const reply: Reply = { author, body, at: now };
    await this.#deps.store.addReply(this.#loaded.worktree, id, reply, now);
    this.#comments = await commentsOf(this.#deps, this.#loaded);
    if (author === 'user') {
      await this.#deps.feedback.send(formatReply(this.#target, comment, reply));
    }
  }

  /**
   * REQ-APP-COMMENT-RESOLVE: resolves a comment, or opens it again. Resolving it reads the replies
   * shown with it (REQ-APP-COMMENT-READ).
   */
  async resolve(id: string, resolved: boolean): Promise<void> {
    const comment = this.#comments.find((candidate) => candidate.id === id);
    if (comment === undefined) {
      throw new CommentNotFoundError(`there is no comment ${id} in ${this.#loaded.worktree}`);
    }
    const now = await this.#deps.clock.now();
    await this.#deps.store.saveComment(this.#loaded.worktree, { ...comment, resolved }, now);
    if (resolved) {
      await this.#deps.store.markRead(this.#loaded.worktree, id, lastAgentReplyAt(comment), now);
    }
    this.#comments = await commentsOf(this.#deps, this.#loaded);
  }

  /**
   * REQ-APP-COMMENT-READ: records that the reviewer has read each comment's replies written up to
   * its `upTo`: the replies the Web UI showed, so that one that arrived since stays unread. A
   * comment deleted meanwhile is left out.
   */
  async markRead(reads: readonly { readonly id: string; readonly upTo: number }[]): Promise<void> {
    const now = await this.#deps.clock.now();
    for (const { id, upTo } of reads) {
      await this.#deps.store.markRead(this.#loaded.worktree, id, upTo, now);
    }
    this.#comments = await commentsOf(this.#deps, this.#loaded);
  }

  /** REQ-APP-COMMENT-DELETE: deletes a comment with its replies. */
  async deleteComment(id: string): Promise<void> {
    this.#comments = this.#comments.filter((comment) => comment.id !== id);
    await this.#deps.store.deleteComment(this.#loaded.worktree, id);
  }

  /** Reloads the target, taking a new snapshot for local changes. */
  async refresh(): Promise<void> {
    const now = await this.#deps.clock.now();
    this.#loaded = await loadTarget(this.#deps, this.#spec, now);
    this.#reviewed = await this.#deps.store.reviewedKeys();
    this.#comments = await commentsOf(this.#deps, this.#loaded);
    await this.#touchDisplayed(now);
  }

  get #target() {
    return {
      label: this.#loaded.label,
      worktree: this.#loaded.worktree,
      branch: this.#loaded.branch,
    };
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
