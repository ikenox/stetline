import type { DisplayedFile } from '@stetline/lineage';
import { createComment, isUnread, lastAgentReplyAt, locateComment } from '@stetline/review';
import { formatComment, formatReply } from '@stetline/review';
import {
  createGroup,
  deleteGroup,
  formatGroupRequest,
  listGroups,
  movedLines,
  resolveGrouping,
  ungroupedRuns,
  updateGroup,
} from '@stetline/review';
import { checkableKeys, markRows, fileProgress, setKeys } from '@stetline/review';
import { locateNote, resolveMarked, resolveNotes } from '@stetline/review';
import type { Comment, CommentLocation, Reply, ReplyAuthor } from '@stetline/review';
import type { Elsewhere } from '@stetline/review';
import type { MarkedBy, Progress, Reviewed } from '@stetline/review';
import type {
  ChangedRun,
  GroupCreation,
  GroupInput,
  Grouping,
  GroupPatch,
  ListedGroup,
  MovedLines,
} from '@stetline/review';
import type { Note, NoteInput, NoteLocation, Notes } from '@stetline/review';

import type { DiffCache } from './diff-cache';
import type { Clock, FeedbackSink, LocalRepository, ReviewStore } from './ports';
import { prune } from './retention';
import { loadTarget, targetMoved } from './target';
import type { LoadedTarget, TargetPlace, TargetSpec } from './target';

export type Dependencies = {
  readonly store: ReviewStore;
  readonly feedback: FeedbackSink;
  readonly clock: Clock;
  /**
   * An ID never given before, for a group: an update by the ID of a group since replaced must fail.
   */
  readonly newId: () => string;
  readonly local: LocalRepository;
  /** Caches edge diffs between sessions. */
  readonly diffCache?: DiffCache;
};

export type CommentView = Comment & {
  readonly location: CommentLocation;
  /** Whether the agent replied after what the reviewer has read (REQ-APP-COMMENT-READ). */
  readonly unread: boolean;
};

export type NoteView = Note & { readonly location: NoteLocation };

/** What the agent's marking did, in changed lines. */
export type MarkedLines = {
  /** The lines whose state it changed. */
  readonly changed: number;
  /** The lines that were in that state already. */
  readonly unchanged: number;
};

/** There is no comment with the ID in the workspace. */
export class CommentNotFoundError extends Error {
  override readonly name = 'CommentNotFoundError';
}

/** The comments of the loaded target's workspace (REQ-APP-COMMENT-WORKSPACE). */
const commentsOf = async (
  deps: Pick<Dependencies, 'store'>,
  loaded: LoadedTarget,
): Promise<Comment[]> => deps.store.comments(loaded.workspace);

/** A review of one target: its displayed diff, review state and comments. */
export class ReviewSession {
  readonly #deps: Dependencies;
  readonly #spec: TargetSpec;
  #loaded: LoadedTarget;
  #reviewed: Reviewed;
  #comments: Comment[];
  #grouping: Grouping | null;
  /** The workspace the agent was asked to group the changes of and has not since, if any. */
  #groupingAwaited: string | null = null;
  #notes: Notes | null;
  /** The workspace the agent was asked for notes on and has not posted any since, if any. */
  #notesAwaited: string | null = null;

  private constructor(
    deps: Dependencies,
    spec: TargetSpec,
    loaded: LoadedTarget,
    reviewed: Reviewed,
    comments: Comment[],
    grouping: Grouping | null,
    notes: Notes | null,
  ) {
    this.#deps = deps;
    this.#spec = spec;
    this.#loaded = loaded;
    this.#reviewed = reviewed;
    this.#comments = comments;
    this.#grouping = grouping;
    this.#notes = notes;
  }

  /** Opens a target: loads it and prunes expired data. */
  static async open(deps: Dependencies, spec: TargetSpec): Promise<ReviewSession> {
    const now = await deps.clock.now();
    await prune(deps, now);
    const loaded = await loadTarget(deps, spec, now);
    const reviewed = await deps.store.reviewedKeys();
    const comments = await commentsOf(deps, loaded);
    const grouping = await deps.store.grouping(loaded.workspace);
    const notes = await deps.store.notes(loaded.workspace);
    const session = new ReviewSession(deps, spec, loaded, reviewed, comments, grouping, notes);
    await session.#touchDisplayed(now);
    return session;
  }

  get label(): string {
    return this.#loaded.label;
  }

  /** Where the target is: a working tree, or a branch of the repository. */
  get target(): TargetPlace {
    return this.#loaded.target;
  }

  /** The base, by the name it was given (or the mainline's), and the commit it stands for. */
  get base(): { readonly name: string; readonly commit: string } {
    return this.#loaded.base;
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

  /** The grouping the agent last posted for the workspace (REQ-APP-GROUP), or null when none. */
  get grouping(): Grouping | null {
    return this.#grouping;
  }

  /** Whether the agent was asked for a grouping and has not posted it yet (REQ-APP-GROUP-REQUEST). */
  get groupingAwaited(): boolean {
    return this.#groupingAwaited === this.#loaded.workspace;
  }

  /**
   * The agent's notes with lines in the diff, in the order posted, and where they are
   * (REQ-APP-NOTE-TRACK).
   */
  get notes(): readonly NoteView[] {
    return (this.#notes?.notes ?? []).flatMap((note) => {
      const location = locateNote(note, this.#loaded.files);
      return location === null ? [] : [{ ...note, location }];
    });
  }

  /** When the agent's notes were posted, or null when there are none. */
  get notesPostedAt(): number | null {
    return this.#notes?.postedAt ?? null;
  }

  /** Whether the agent was asked for notes and has not posted them yet (REQ-APP-GROUP-REQUEST). */
  get notesAwaited(): boolean {
    return this.#notesAwaited === this.#loaded.workspace;
  }

  /** The groups with the lines each holds now (REQ-APP-GROUP-READ), or null without a grouping. */
  get listedGroups(): readonly ListedGroup[] | null {
    return this.#grouping === null ? null : listGroups(this.#grouping, this.#loaded.files);
  }

  /** The runs of changed lines that no group holds (REQ-APP-GROUP-TRACK). */
  get ungrouped(): readonly ChangedRun[] {
    return ungroupedRuns(this.#grouping, this.#loaded.files);
  }

  /**
   * Puts the agent's grouping in place of the workspace's (REQ-APP-GROUP): loads the target again,
   * so that the agent's line numbers are read against the target as it is now, and resolves the
   * grouping against that diff (REQ-APP-GROUP-RESOLVE). Throws a `GroupingError` and keeps the
   * grouping there was when it names something the diff does not have. Returns the changed lines
   * named for a group that a later one has.
   */
  async group(groups: readonly GroupInput[]): Promise<readonly MovedLines[]> {
    await this.refresh();
    const { grouping, moved } = resolveGrouping(groups, this.#loaded.files, this.#deps.newId);
    await this.#deps.store.saveGrouping(
      this.#loaded.workspace,
      grouping,
      await this.#deps.clock.now(),
    );
    this.#grouping = grouping;
    this.#groupingAwaited = null;
    return moved;
  }

  /** Adds a group to the workspace's grouping, or starts one with it (REQ-APP-GROUP-EDIT). */
  createGroup(input: GroupCreation): Promise<readonly MovedLines[]> {
    return this.#editGrouping((grouping) =>
      createGroup(grouping, input, this.#loaded.files, this.#deps.newId),
    );
  }

  /** Changes a group of the workspace's grouping by what the patch names (REQ-APP-GROUP-EDIT). */
  updateGroup(id: string, patch: GroupPatch): Promise<readonly MovedLines[]> {
    return this.#editGrouping((grouping) => updateGroup(grouping, id, patch, this.#loaded.files));
  }

  /** Removes a group from the workspace's grouping (REQ-APP-GROUP-EDIT). */
  deleteGroup(id: string): Promise<readonly MovedLines[]> {
    return this.#editGrouping((grouping) => deleteGroup(grouping, id));
  }

  /**
   * Edits the grouping as it is now, read against the target as it is now, as `group` does. When
   * `edit` throws a `GroupingError`, the grouping stays as it was. Returns the changed lines that
   * went from one group to another.
   */
  async #editGrouping(
    edit: (grouping: Grouping | null) => Grouping | null,
  ): Promise<readonly MovedLines[]> {
    await this.refresh();
    let before: Grouping | null = null;
    this.#grouping = await this.#deps.store.updateGrouping(
      this.#loaded.workspace,
      (stored) => {
        before = stored;
        return edit(stored);
      },
      await this.#deps.clock.now(),
    );
    this.#groupingAwaited = null;
    return movedLines(before, this.#grouping, this.#loaded.files);
  }

  /**
   * Puts the agent's notes in place of the workspace's (REQ-APP-NOTE), read against the target as it
   * is now, as `group` does. Throws a `NotesError` and keeps the notes there were when one names
   * something the diff does not have (REQ-APP-NOTE-RESOLVE).
   */
  async annotate(inputs: readonly NoteInput[]): Promise<void> {
    await this.refresh();
    const resolved = resolveNotes(inputs, this.#loaded.files);
    const now = await this.#deps.clock.now();
    const notes = { postedAt: now, notes: resolved };
    await this.#deps.store.saveNotes(this.#loaded.workspace, notes, now);
    this.#notes = notes;
    this.#notesAwaited = null;
  }

  /**
   * Asks the agent to group the changes and post its notes on them, or to post both again with the
   * lines no group holds (REQ-APP-GROUP-REQUEST).
   */
  async requestGrouping(): Promise<void> {
    // The lines it names are read as the agent will read them: from the files as they are now.
    await this.refresh();
    await this.#deps.feedback.send(
      formatGroupRequest(this.#grouping, this.ungrouped, this.#elsewhere),
    );
    this.#groupingAwaited = this.#loaded.workspace;
    this.#notesAwaited = this.#loaded.workspace;
  }

  /**
   * Marks the change lines among ranges of rows (`first ..= last`) of a file as reviewed, or clears
   * them, all in one step (REQ-APP-MARK).
   */
  async mark(
    fileIndex: number,
    ranges: readonly { readonly first: number; readonly last: number }[],
    reviewed: boolean,
  ): Promise<void> {
    const file = this.#file(fileIndex);
    await this.#setReviewed(
      ranges.reduce(
        (marked, range) => markRows(marked, file, range, reviewed ? 'user' : null),
        this.#reviewed,
      ),
      'user',
    );
  }

  /**
   * Marks the changed lines the agent names as reviewed, or clears them (REQ-APP-MARK-AGENT), read
   * against the target as it is now, as `group` does. Throws a `MarkError` and marks nothing when an
   * item names something the diff does not have.
   */
  async markItems(items: readonly string[], reviewed: boolean): Promise<MarkedLines> {
    await this.refresh();
    const keys = resolveMarked(items, this.#loaded.files);
    const changed = [...keys].filter((key) => this.#reviewed.has(key) !== reviewed).length;
    await this.#setReviewed(setKeys(this.#reviewed, keys, reviewed ? 'agent' : null), 'agent');
    return { changed, unchanged: keys.size - changed };
  }

  /** REQ-APP-RESET: clears the review state of every change line of the target. */
  async reset(): Promise<void> {
    const keys = this.#loaded.files.flatMap((file) => checkableKeys(file.rows));
    await this.#setReviewed(setKeys(this.#reviewed, keys, null), 'user');
  }

  /**
   * Adds a comment on rows `first ..= last` of a file (REQ-APP-COMMENT-RANGE) and sends it at once
   * (REQ-APP-COMMENT-SEND), or keeps it to send later when `pending` (REQ-APP-COMMENT-PENDING).
   * Returns its ID.
   */
  async addComment(
    fileIndex: number,
    first: number,
    last: number,
    body: string,
    pending = false,
  ): Promise<string> {
    const now = await this.#deps.clock.now();
    // Unique across the sessions that write to one workspace, even at the same time.
    const id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const comment = createComment({
      id,
      file: this.#file(fileIndex),
      first,
      last,
      body,
      state: this.#loaded.ends.new,
      pending,
    });
    this.#comments = [...this.#comments, comment];
    await this.#deps.store.saveComment(this.#loaded.workspace, comment, now);
    if (!pending) {
      await this.#deps.feedback.send(formatComment(comment, this.#elsewhere));
    }
    return id;
  }

  /**
   * Adds a reply to a comment of the workspace (REQ-APP-COMMENT-THREAD). The reviewer's replies are
   * sent to the agent, after the comment when it is still pending, or kept to send later when
   * `pending` (REQ-APP-COMMENT-PENDING); the agent's are not. Neither resolves the comment. The
   * reviewer's reply reads the agent's replies up to `readUpTo`, those the Web UI showed with the
   * comment (REQ-APP-COMMENT-READ).
   */
  async reply(
    id: string,
    author: ReplyAuthor,
    body: string,
    readUpTo: number | null = null,
    pending = false,
  ): Promise<void> {
    const comment = (await this.#deps.store.comments(this.#loaded.workspace)).find(
      (candidate) => candidate.id === id,
    );
    if (comment === undefined) {
      throw new CommentNotFoundError(`there is no comment ${id} in ${this.#loaded.workspace}`);
    }
    const now = await this.#deps.clock.now();
    const kept = author === 'user' && pending;
    const reply: Reply = kept
      ? { author, body, at: now, pending: true }
      : { author, body, at: now };
    await this.#deps.store.addReply(this.#loaded.workspace, id, reply, now);
    if (readUpTo !== null) {
      await this.#read([{ id, upTo: readUpTo }], now);
    }
    if (author === 'user' && !kept) {
      // Nothing arrives before what it continues: what of the thread is pending goes first.
      await this.#sendThread(comment, now);
      await this.#deps.feedback.send(formatReply(comment, reply, this.#elsewhere));
    }
    this.#comments = await commentsOf(this.#deps, this.#loaded);
  }

  /**
   * REQ-APP-COMMENT-PENDING: sends what is pending, in the order it was written: everything, a
   * thread's pending comment and replies (`id`), or a thread's pending comment and replies up to
   * the reply written at `at`, so that nothing arrives before what it continues. Returns how many
   * messages were sent.
   */
  async sendPending(target?: { readonly id: string; readonly at?: number }): Promise<number> {
    const comments = await this.#deps.store.comments(this.#loaded.workspace);
    if (target !== undefined && !comments.some((comment) => comment.id === target.id)) {
      throw new CommentNotFoundError(
        `there is no comment ${target.id} in ${this.#loaded.workspace}`,
      );
    }
    let sent = 0;
    for (const comment of comments) {
      if (target === undefined || comment.id === target.id) {
        sent += await this.#sendThread(comment, target?.at ?? Infinity);
      }
    }
    this.#comments = await commentsOf(this.#deps, this.#loaded);
    return sent;
  }

  /**
   * Sends what of a thread is pending, its comment and then its replies written up to `upTo`, and
   * records them as sent. Returns how many messages were sent.
   */
  async #sendThread(comment: Comment, upTo: number): Promise<number> {
    let sent = 0;
    if (comment.pending) {
      const now = await this.#deps.clock.now();
      await this.#deps.store.saveComment(
        this.#loaded.workspace,
        { ...comment, pending: false },
        now,
      );
      await this.#deps.feedback.send(formatComment(comment, this.#elsewhere));
      sent++;
    }
    for (const reply of comment.replies) {
      if (reply.pending === true && reply.at <= upTo) {
        await this.#deps.store.markReplySent(this.#loaded.workspace, comment.id, reply.at);
        await this.#deps.feedback.send(formatReply(comment, reply, this.#elsewhere));
        sent++;
      }
    }
    return sent;
  }

  /**
   * REQ-APP-COMMENT-RESOLVE: resolves a comment, or opens it again. Resolving it reads the agent's
   * replies up to `readUpTo`, those the Web UI showed with it (REQ-APP-COMMENT-READ).
   */
  async resolve(id: string, resolved: boolean, readUpTo: number | null = null): Promise<void> {
    const comment = this.#comments.find((candidate) => candidate.id === id);
    if (comment === undefined) {
      throw new CommentNotFoundError(`there is no comment ${id} in ${this.#loaded.workspace}`);
    }
    const now = await this.#deps.clock.now();
    await this.#deps.store.saveComment(this.#loaded.workspace, { ...comment, resolved }, now);
    if (resolved && readUpTo !== null) {
      await this.#read([{ id, upTo: readUpTo }], now);
    }
    this.#comments = await commentsOf(this.#deps, this.#loaded);
  }

  /**
   * REQ-APP-COMMENT-READ: records that the reviewer has read each comment's replies written up to
   * its `upTo`: the replies the Web UI showed, so that one that arrived since stays unread. A
   * comment deleted meanwhile is left out.
   */
  async markRead(reads: readonly { readonly id: string; readonly upTo: number }[]): Promise<void> {
    await this.#read(reads, await this.#deps.clock.now());
    this.#comments = await commentsOf(this.#deps, this.#loaded);
  }

  /**
   * Records reads of comments the store has, each no further than the agent's last reply to it, so
   * that no reply yet to come is taken as read.
   */
  async #read(
    reads: readonly { readonly id: string; readonly upTo: number }[],
    now: number,
  ): Promise<void> {
    const stored = new Map(
      (await this.#deps.store.comments(this.#loaded.workspace)).map((comment) => [
        comment.id,
        comment,
      ]),
    );
    const bounded = reads.flatMap(({ id, upTo }) => {
      const comment = stored.get(id);
      return comment === undefined ? [] : [{ id, upTo: Math.min(upTo, lastAgentReplyAt(comment)) }];
    });
    await this.#deps.store.markRead(this.#loaded.workspace, bounded, now);
  }

  /** REQ-APP-COMMENT-DELETE: deletes a comment with its replies. */
  async deleteComment(id: string): Promise<void> {
    this.#comments = this.#comments.filter((comment) => comment.id !== id);
    await this.#deps.store.deleteComment(this.#loaded.workspace, id);
  }

  /**
   * REQ-APP-COMMENT-DELETE: deletes a reply of the reviewer's to a comment, by when it was written.
   * The agent's replies stay: the agent still has them in its session.
   */
  async deleteReply(id: string, at: number): Promise<void> {
    if (!this.#comments.some((comment) => comment.id === id)) {
      throw new CommentNotFoundError(`there is no comment ${id} in ${this.#loaded.workspace}`);
    }
    await this.#deps.store.deleteReply(this.#loaded.workspace, id, 'user', at);
    this.#comments = await commentsOf(this.#deps, this.#loaded);
  }

  /**
   * Whether loading the target again would show something else: whether what it was loaded from
   * moved since (`targetMoved`). Writes and records nothing (REQ-APP-OBSERVE).
   */
  moved(): Promise<boolean> {
    return targetMoved(this.#deps.local, this.#spec, this.#loaded.loadedFrom);
  }

  /** Reloads the target, taking a new snapshot for local changes. */
  async refresh(): Promise<void> {
    const now = await this.#deps.clock.now();
    await this.#show(await loadTarget(this.#deps, this.#spec, now), now);
  }

  /**
   * Loads the target again without changing the session, which goes on with what it shows, as
   * loading takes long. Returns how to show what was loaded, which takes a moment. That returns
   * false, and shows nothing, when the session was refreshed since: what it shows is newer.
   */
  async load(): Promise<() => Promise<boolean>> {
    const before = this.#loaded;
    const now = await this.#deps.clock.now();
    const loaded = await loadTarget(this.#deps, this.#spec, now);
    return async () => {
      if (this.#loaded !== before) {
        return false;
      }
      await this.#show(loaded, now);
      return true;
    };
  }

  /** Shows a target loaded, with the review state and the comments as they are now. */
  async #show(loaded: LoadedTarget, now: number): Promise<void> {
    this.#loaded = loaded;
    this.#reviewed = await this.#deps.store.reviewedKeys();
    this.#comments = await commentsOf(this.#deps, this.#loaded);
    this.#grouping = await this.#deps.store.grouping(this.#loaded.workspace);
    this.#notes = await this.#deps.store.notes(this.#loaded.workspace);
    await this.#touchDisplayed(now);
  }

  /**
   * Where the target is, for a message to name, when it is not the working tree the agent session
   * works in (REQ-APP-COMMENT-FORMAT): a branch is always named, as it is not a working tree; with
   * no session's working tree known, so is any working tree.
   */
  get #elsewhere(): Elsewhere | undefined {
    const { home } = this.#spec;
    const { target } = this.#loaded;
    if (target.kind === 'worktree') {
      return target.worktree === home ? undefined : target;
    }
    const { branch, commit, repository } = target;
    return { kind: 'branch', branch, commit, repository: repository === home ? null : repository };
  }

  #file(fileIndex: number): DisplayedFile {
    const file = this.#loaded.files[fileIndex];
    if (file === undefined) {
      throw new RangeError(`file ${fileIndex} is out of range`);
    }
    return file;
  }

  async #setReviewed(next: Reviewed, by: MarkedBy): Promise<void> {
    const added = [...next.keys()].filter((key) => !this.#reviewed.has(key));
    const removed = [...this.#reviewed.keys()].filter((key) => !next.has(key));
    if (added.length > 0) {
      await this.#deps.store.addReviewed(added, await this.#deps.clock.now(), by);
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
      await this.#deps.store.touchComments(this.#loaded.workspace, current, now);
    }
    if (this.#grouping !== null) {
      await this.#deps.store.touchGrouping(this.#loaded.workspace, now);
    }
    if (this.#notes !== null) {
      await this.#deps.store.touchNotes(this.#loaded.workspace, now);
    }
  }
}
