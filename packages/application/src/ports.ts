import type { Ancestry, Commit, SnapshotRecord, SnapshotRef } from '@stetline/lineage';
import type { EdgeDiff, ReviewKey } from '@stetline/lineage';
import type {
  Comment,
  Grouping,
  MarkedBy,
  Notes,
  Reply,
  ReplyAuthor,
  Reviewed,
} from '@stetline/review';

export type CommandResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /** Whether the output was cut short by the host. */
  readonly truncated?: boolean;
};

export type CommandOptions = {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: string;
};

/** Runs a command without a shell. `argv[0]` is the executable. */
export interface CommandRunner {
  run(argv: readonly string[], options?: CommandOptions): Promise<CommandResult>;
}

/**
 * Where the review state is kept. Writes from several processes on the same repository must not
 * lose each other's updates. `workspace` names a workspace (REQ-APP-WORKSPACE), for data that
 * belong to one; `worktree` is a working tree's root, for data that belong to one working tree.
 */
export interface ReviewStore {
  /** The review keys marked as reviewed, with who marked each. */
  reviewedKeys(): Promise<Reviewed>;
  /**
   * Marks keys as reviewed, recording who did. Keys that already are keep their time and who marked
   * them first.
   */
  addReviewed(keys: readonly ReviewKey[], now: number, by: MarkedBy): Promise<void>;
  removeReviewed(keys: readonly ReviewKey[]): Promise<void>;
  /** Records that reviewed keys were used (displayed) now. */
  touchReviewed(keys: readonly ReviewKey[], now: number): Promise<void>;

  /** The comments of a workspace, in the order they were written, with their replies. */
  comments(workspace: string): Promise<Comment[]>;
  /**
   * Adds or replaces a comment, without its replies and what of them was read (`markRead`), and
   * records that it was used now. Replies are
   * added with `addReply` only.
   */
  saveComment(workspace: string, comment: Comment, now: number): Promise<void>;
  /**
   * Adds a reply to a comment, and records that the comment was used now. Replies from several
   * processes at once are all kept.
   */
  addReply(workspace: string, id: string, reply: Reply, now: number): Promise<void>;
  /**
   * Records, as one step, that the reviewer has read each comment's replies written up to its
   * `upTo` (REQ-APP-COMMENT-READ), and that the comments were used now. What was read before is
   * kept when it is later. An unknown ID is ignored.
   */
  markRead(
    workspace: string,
    reads: readonly { readonly id: string; readonly upTo: number }[],
    now: number,
  ): Promise<void>;
  /** Deletes a comment and its replies. */
  deleteComment(workspace: string, id: string): Promise<void>;
  /**
   * Records that the reviewer's reply to a comment written at `at` was sent
   * (REQ-APP-COMMENT-PENDING). A comment or a reply that is not there is ignored.
   */
  markReplySent(workspace: string, id: string, at: number): Promise<void>;
  /**
   * Deletes the replies of `author` to a comment written at `at`. A comment or a reply that is not
   * there is ignored.
   */
  deleteReply(workspace: string, id: string, author: ReplyAuthor, at: number): Promise<void>;
  /** Records that comments were used (displayed on their lines) now. */
  touchComments(workspace: string, ids: readonly string[], now: number): Promise<void>;

  /** The grouping the agent last posted for a workspace (REQ-APP-GROUP), or null when none. */
  grouping(workspace: string): Promise<Grouping | null>;
  /** Puts a grouping in place of the workspace's, and records that it was used now. */
  saveGrouping(workspace: string, grouping: Grouping, now: number): Promise<void>;
  /**
   * Puts what `change` makes of the workspace's grouping in its place (null removes it), and returns
   * it, as one atomic step: what another session stores meanwhile is never lost. When `change`
   * throws, the grouping stays as it was.
   */
  updateGrouping(
    workspace: string,
    change: (grouping: Grouping | null) => Grouping | null,
    now: number,
  ): Promise<Grouping | null>;
  /** Records that the workspace's grouping was used (displayed) now. */
  touchGrouping(workspace: string, now: number): Promise<void>;

  /** The notes the agent last posted for a workspace (REQ-APP-NOTE), or null when none. */
  notes(workspace: string): Promise<Notes | null>;
  /** Puts notes in place of the workspace's, and records that they were used now. */
  saveNotes(workspace: string, notes: Notes, now: number): Promise<void>;
  /** Records that the workspace's notes were used (displayed) now. */
  touchNotes(workspace: string, now: number): Promise<void>;

  /** Snapshots observed on a working tree, in observation order. */
  snapshots(worktree: string): Promise<SnapshotRecord[]>;
  /**
   * Records an observation of a working tree as one atomic step: when the last snapshot on the
   * same HEAD has the same contents, it is marked observed now; otherwise a new snapshot is
   * added. Observations that run at once therefore never record the same snapshot twice in a row.
   */
  observeSnapshot(
    worktree: string,
    snapshot: SnapshotRef,
    now: number,
  ): Promise<{ readonly snapshot: SnapshotRecord; readonly added: boolean }>;

  /**
   * Deletes data last used before `limit`, and returns the snapshots that no remaining record
   * refers to, whose refs can be released.
   */
  prune(limit: number): Promise<readonly SnapshotRef[]>;
}

/** Where feedback messages go: the agent session (REQ-APP-COMMENT-SEND). */
export interface FeedbackSink {
  /** Sends the text to the session, which takes it in even while it is working. */
  send(text: string): Promise<void>;
}

/** A pull request of the repository's host, e.g. GitHub (REQ-APP-PULL-REQUEST). */
export type PullRequest = {
  /** Its number, which is larger for a newer one. */
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: 'open' | 'closed' | 'merged';
  /** The last commit of its head branch. */
  readonly commit: string;
};

/** What a pull request is from and into (REQ-APP-TARGET-FROM-PR). */
export type PullRequestBranches = {
  /** Its head branch, named as on the remote. */
  readonly head: string;
  /** Its base branch, named as on the remote. */
  readonly base: string;
  /** The last commit of its head branch. */
  readonly commit: string;
  /** Whether its head branch is in another repository. */
  readonly fromFork: boolean;
};

/** A local branch, and the working trees it is checked out in. */
export type LocalBranch = {
  /** Its full ref, e.g. `refs/heads/feature`. */
  readonly ref: string;
  /** The roots of the working trees; git lets there be more than one only when forced to. */
  readonly worktrees: readonly string[];
};

/** The pull requests of the repository's host, e.g. GitHub. */
export interface PullRequests {
  /**
   * The pull requests, of any state, from the branch `head` into the branch `base`, both named as
   * on the remote. Throws when they cannot be looked up.
   */
  find(head: string, base: string): Promise<readonly PullRequest[]>;
  /** The branches of the pull request `number`. Throws when it cannot be looked up. */
  branches(number: number): Promise<PullRequestBranches>;
}

export interface Clock {
  /** Milliseconds since the epoch. */
  now(): Promise<number>;
}

/** A file's content, as `LocalRepository.readBlob` finds it. */
export type FileContent =
  | { readonly kind: 'text'; readonly text: string }
  /** The file is longer than the limit it was read with; its content is not read. */
  | { readonly kind: 'too-large' }
  /** There is no file at the path, or it is not a blob (a directory or a submodule). */
  | { readonly kind: 'missing' };

/** The mainline (REQ-GIT-MAINLINE): the base when none is given. */
export type Mainline = {
  /** Its name as configured, e.g. `origin/main`. */
  readonly name: string;
  readonly commit: string;
};

/** What a name stands for as a commit (`git rev-parse <name>^{commit}`). */
export type CommitLookup =
  | { readonly kind: 'commit'; readonly sha: string }
  /** The name matches several refs, which git would take the first of. */
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'missing' };

/** What a name stands for as a ref (`git rev-parse --symbolic-full-name`). */
export type RefLookup =
  /** The full name of the ref, e.g. `refs/remotes/origin/feature`. */
  | { readonly kind: 'ref'; readonly ref: string }
  /** The name matches several refs. */
  | { readonly kind: 'ambiguous' }
  /** The name stands for an object but not for a ref, e.g. a SHA. */
  | { readonly kind: 'not-a-ref' }
  | { readonly kind: 'missing' };

/** Access to the local git repository. */
export interface LocalRepository {
  /** The absolute path of the working tree's top-level directory. */
  root(): Promise<string>;
  /** The checked-out branch's short name, or null when HEAD is detached. */
  branch(): Promise<string | null>;
  head(): Promise<string>;
  /** The mainline (the remote's default branch, unless configured). */
  mainline(): Promise<Mainline>;
  /** The commit a name stands for, as git resolves it. */
  commit(name: string): Promise<CommitLookup>;
  /** The ref a name stands for, as git resolves it. */
  ref(name: string): Promise<RefLookup>;
  /**
   * The branch's name on its remote, for a full ref: `feature` for a remote-tracking branch
   * `refs/remotes/origin/feature`, and for a local branch the name of its upstream on its remote.
   * Null for a local branch without an upstream on a remote, a remote-tracking ref of no configured
   * remote, and a ref that is not a branch.
   */
  remoteBranch(ref: string): Promise<string | null>;
  /**
   * The local branches whose name on the remote is `name`: that of the upstream when it is a branch
   * on a remote (`remoteBranch`), or else the branch's own.
   */
  localBranches(name: string): Promise<readonly LocalBranch[]>;
  /** The full refs of the remote-tracking branches of the branch `name`, of every remote. */
  trackingBranches(name: string): Promise<readonly string[]>;
  /**
   * Whether `commit`, the tip of a local branch given by its full ref, has commits that the branch
   * on its remote did not have when last pushed or fetched: the branch's upstream, or without an
   * upstream on a remote, the branches of its name on the remotes. False when there is no such
   * branch to tell from, and for a ref that is not a local branch.
   */
  unpushed(ref: string, commit: string): Promise<boolean>;
  /** The best common ancestor of two commits, or null when they have none. */
  mergeBase(a: string, b: string): Promise<string | null>;
  /** Commits reachable from `to` but not from `from`, with their parents. */
  commits(from: string, to: string): Promise<readonly Commit[]>;
  /** Writes the working tree, untracked files included, as a tree object. */
  snapshot(): Promise<string>;
  /** Whether a snapshot taken now would differ from the snapshot `tree`, without writing one. */
  snapshotDiffers(tree: string): Promise<boolean>;
  /** Keeps a snapshot reachable. */
  retain(snapshot: SnapshotRef): Promise<void>;
  release(snapshot: SnapshotRef): Promise<void>;
  /** The diff between two tree-ish objects (commits or trees). */
  diff(from: string, to: string): Promise<EdgeDiff>;
  ancestry(a: string, b: string): Promise<Ancestry>;
  hasCommit(sha: string): Promise<boolean>;
  /** The content of a blob, by its full object name, if it is at most `maxBytes` long. */
  readBlob(blob: string, maxBytes: number): Promise<FileContent>;
  /**
   * The paths among `paths` (from the repository root) that the attributes of a tree-ish object
   * mark as generated (`linguist-generated`).
   */
  generated(revision: string, paths: readonly string[]): Promise<ReadonlySet<string>>;
}
