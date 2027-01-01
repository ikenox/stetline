import { eventIterator, oc, type } from '@orpc/contract';
import type { ContractRouterClient } from '@orpc/contract';
import { z } from 'zod';

/** What is reviewed: a working tree, or a branch of the repository. */
export type Target =
  | {
      readonly kind: 'worktree';
      /** The root of the working tree. */
      readonly worktree: string;
      /** The branch checked out in the working tree, or null when HEAD is detached. */
      readonly branch: string | null;
      /** The commit of HEAD. */
      readonly commit: string;
      /** Whether the working tree has uncommitted changes, untracked files included. */
      readonly uncommitted: boolean;
      /** Whether HEAD has commits not pushed to its branch on the remote. */
      readonly unpushed: boolean;
    }
  | {
      readonly kind: 'branch';
      /** The root of the working tree the repository was opened from. */
      readonly repository: string;
      /** The branch's name without the prefix of its kind, e.g. `origin/feature`. */
      readonly branch: string;
      /** The full name of the ref, e.g. `refs/remotes/origin/feature`. */
      readonly ref: string;
      /** The tip of the branch. */
      readonly commit: string;
      /** Whether a local branch has commits not pushed to it on the remote. */
      readonly unpushed: boolean;
    };

export type MarkedBy = 'user' | 'agent';

/** An editor lines can be opened in (REQ-WEB-EDITOR). */
export type Editor = z.infer<typeof editor>;

export type Row = {
  readonly kind: 'context' | 'add' | 'del';
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
  /** Whether the row is a change line whose review state can be toggled. */
  readonly checkable: boolean;
  /**
   * Who marked the row reviewed: the reviewer, or the agent for them (REQ-APP-MARK-AGENT); `null`
   * while it is not reviewed.
   */
  readonly markedBy: MarkedBy | null;
  /** Whether the line could be tracked; untrackable change lines cannot be checked. */
  readonly trackable: boolean;
  /**
   * The line's identity, the same in every load that shows the line, which comments are placed by
   * (REQ-APP-COMMENT-ANCHOR); `null` when the line is untrackable. Opaque.
   */
  readonly anchor: string | null;
};

export type Hunk = {
  /** `@@ -a,b +c,d @@ section`, in full. */
  readonly header: string;
  /** Index of the hunk's first row in the file's rows. */
  readonly firstRow: number;
  readonly rowCount: number;
};

/** A changed file as the file list shows it, without its rows. */
export type FileSummary = {
  /**
   * Names the file's diff as shown (REQ-SERVER-STALE): its paths, hunks and rows, apart from which
   * rows are reviewed. The same version always has the same rows; a file whose diff changed has
   * another. Opaque.
   */
  readonly version: string;
  /** The new path, or the old path of a deleted file. */
  readonly path: string;
  readonly oldPath: string | null;
  readonly newPath: string | null;
  readonly status: 'added' | 'deleted' | 'modified' | 'renamed';
  readonly binary: boolean;
  /**
   * The blobs of the old and the new side, by full object name, to read the sides from
   * (`source.read`); `null` on a side the file is not on, and on both for a file without lines.
   */
  readonly oldBlob: string | null;
  readonly newBlob: string | null;
  /** The file's mode before and after (`100644`, `100755`), when it changed (REQ-WEB-MODE). */
  readonly modeChange: { readonly old: string; readonly new: string } | null;
  /** Whether the new side's attributes mark the file as generated (`linguist-generated`). */
  readonly generated: boolean;
  /** How many rows the file's diff has, to size it before its rows are loaded. */
  readonly rowCount: number;
  /** How many lines the file's diff adds and deletes. */
  readonly additions: number;
  readonly deletions: number;
  readonly progress: { readonly reviewed: number; readonly total: number };
};

/** A file's diff: its hunks and rows, loaded when the file is shown. */
export type FileDiff = { readonly hunks: readonly Hunk[]; readonly rows: readonly Row[] };

/**
 * Rows `first ..= last` of a file whose review state a call of the reviewer's changed to `reviewed`.
 */
export type RowChange = {
  /** The version of the file the rows are of. */
  readonly version: string;
  readonly first: number;
  readonly last: number;
  readonly reviewed: boolean;
};

export type Reply = {
  readonly author: 'user' | 'agent';
  readonly body: string;
  /** Milliseconds since the epoch. */
  readonly at: number;
  /** Whether the reviewer's reply is kept to send later (REQ-APP-COMMENT-PENDING). */
  readonly pending?: boolean;
};

/** A comment and its replies: a thread. */
export type Comment = {
  readonly id: string;
  readonly body: string;
  readonly resolved: boolean;
  /** Whether it is kept to send later (REQ-APP-COMMENT-PENDING). */
  readonly pending: boolean;
  readonly replies: readonly Reply[];
  /** Whether the agent replied after what the reviewer has read (REQ-APP-COMMENT-READ). */
  readonly unread: boolean;
  /**
   * Where the commented rows are now, or `outdated` when they were rewritten, with the file of the
   * path it was written on if that file is in the diff.
   */
  readonly location:
    | {
        readonly kind: 'current';
        readonly file: number;
        readonly firstRow: number;
        readonly lastRow: number;
      }
    | { readonly kind: 'outdated'; readonly file: number | null };
  /** Where the comment was written, with the rows it was written on. */
  readonly origin: {
    readonly path: string;
    readonly oldLines: readonly [number, number] | null;
    readonly newLines: readonly [number, number] | null;
    readonly excerpt: readonly { readonly kind: Row['kind']; readonly text: string }[];
  };
};

/** The first lines of a file of a commit or a tree (REQ-WEB-HIGHLIGHT). */
export type Source =
  | { readonly kind: 'text'; readonly text: string }
  /** The file is too large to be read for highlighting. */
  | { readonly kind: 'too-large' }
  | { readonly kind: 'missing' };

/** A pull request on GitHub of the target into the base (REQ-WEB-PULL-REQUEST). */
export type PullRequest = {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: 'open' | 'closed' | 'merged';
  /** Whether it has commits the target does not have. */
  readonly unpulled: boolean;
};

/** Reviewed and total trackable changed lines. */
export type LineProgress = { readonly reviewed: number; readonly total: number };

/** A file's lines in a group, and their progress. */
export type GroupFile = { readonly file: number; readonly progress: LineProgress };

/** A group of changes the agent posted (REQ-WEB-GROUP): the files it has lines in. */
export type Group = {
  readonly title: string;
  /** Markdown. */
  readonly summary: string;
  /** The files it has lines in now, in the agent's order. */
  readonly files: readonly GroupFile[];
};

/** Rows `first ..= last` of a file, all changed lines of one group (its index), or of none (`null`). */
export type GroupRun = {
  readonly first: number;
  readonly last: number;
  readonly group: number | null;
};

/** The agent's grouping of the changes, as it falls on the diff shown (REQ-APP-GROUP-TRACK). */
export type Grouping = {
  readonly groups: readonly Group[];
  /** The files with changed lines no group holds, with the progress of those lines. */
  readonly ungrouped: readonly GroupFile[];
  /** How many trackable changed lines no group holds: those the agent can still group. */
  readonly ungroupedLines: number;
  /** For each file of the review, by index, the runs of its changed rows by group. */
  readonly runs: readonly (readonly GroupRun[])[];
};

/** A note of the agent's on changed lines (REQ-WEB-NOTE). */
export type Note = {
  /** Markdown. */
  readonly body: string;
  /** When it was posted, in milliseconds since the epoch. */
  readonly postedAt: number;
  /** The file it is on, by index, and the first and the last of its lines in the diff. */
  readonly file: number;
  readonly firstRow: number;
  readonly lastRow: number;
  /** Whether its lines are no longer those it was posted on (REQ-APP-NOTE-TRACK). */
  readonly outdated: boolean;
};

/**
 * The review of the target, without any file's rows: what the file list, the comments and the
 * notices show. Rows are loaded per file with `review.file`.
 */
export type Review = {
  readonly target: Target;
  /** The base: its name as given, or the mainline's, and the commit it stands for. */
  readonly base: { readonly name: string; readonly commit: string };
  readonly label: string;
  readonly files: readonly FileSummary[];
  readonly comments: readonly Comment[];
  /** The agent's grouping of the changes (REQ-WEB-GROUP), or null when it posted none. */
  readonly grouping: Grouping | null;
  /** Whether the agent was asked for a grouping and has not posted it yet. */
  readonly groupingAwaited: boolean;
  /** The agent's notes with lines in the diff, in the order it posted them. */
  readonly notes: readonly Note[];
  /** Whether the agent was asked for notes and has not posted them yet. */
  readonly notesAwaited: boolean;
  /** Why lines cannot be tracked, and broken invariants. */
  readonly errors: readonly string[];
};

/** What a mark changed: the review after it, and the rows whose state changed. */
export type ReviewChange = { readonly review: Review; readonly changes: readonly RowChange[] };

const editor = z.enum(['vscode', 'cursor', 'zed']);
const review = type<Review>();
const change = type<ReviewChange>();
const fileDiff = type<FileDiff>();
const index = z.number().int().nonnegative();
/** Rows `first ..= last` of a file. */
const rowRange = z
  .object({ first: index, last: index })
  .refine((range) => range.first <= range.last, 'first must not be after last');
/** A full object name, whose content never changes. */
const objectName = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

/**
 * The version of the file a call's row numbers were read from (REQ-SERVER-STALE): the same version
 * always has the same rows.
 */
const version = z.string().min(1);

/**
 * The errors of the API's own, each declared on the calls that raise it, so that a client knows
 * from its types which errors a call may answer. Other errors (a broken connection, input the
 * contract refuses, a fault of the server) are not declared.
 */
const errors = {
  /** The target cannot be shown, e.g. the mainline is unknown or a branch does not exist. */
  TARGET_UNAVAILABLE: {},
  /**
   * No file of the review has the version the call's row numbers were read from: the file changed
   * or left the diff since; the review is to be read again (REQ-SERVER-STALE).
   */
  STALE: {},
  /** A file or rows the review's diff does not have. */
  OUT_OF_RANGE: {},
  /** No comment of the workspace has the ID, e.g. it was deleted. */
  COMMENT_NOT_FOUND: {},
  /** The pull request cannot be looked up, e.g. without `gh`, signed out of it or offline. */
  PULL_REQUEST_UNAVAILABLE: {},
  /** No default editor is set to open lines in (REQ-WEB-EDITOR-DEFAULT). */
  NO_DEFAULT_EDITOR: {},
  /** The editor could not be started, e.g. its command is not installed. */
  EDITOR_UNAVAILABLE: {},
} as const;

/** A call on the review, which opens the default target when none is open yet. */
const onReview = oc.errors({ TARGET_UNAVAILABLE: errors.TARGET_UNAVAILABLE });
/** A call that names a file by its version, and its rows by number. */
const onRows = onReview.errors({ STALE: errors.STALE, OUT_OF_RANGE: errors.OUT_OF_RANGE });
/**
 * The time of the last of the agent's replies to a comment that the Web UI showed, up to which the
 * reviewer has read them (REQ-APP-COMMENT-READ).
 */
const readUpTo = z.number().int().nonnegative();
/** The most comments one call reads. */
const MAX_READS = 1000;

/** A call on a comment by its ID. */
const onComment = onReview.errors({ COMMENT_NOT_FOUND: errors.COMMENT_NOT_FOUND });

/**
 * The API between the app server and the Web UI. Calls return the review as it is after the
 * call, without rows; marks return only the rows they changed, so a call stays small however
 * large the diff is. Calls that name rows by number name the version of their file too.
 */
export const contract = {
  review: {
    get: onReview.output(review),
    /** The rows of one file of the review, by its version. */
    file: onRows.input(z.object({ version })).output(fileDiff),
    /** Marks the change lines among ranges of rows of a file as reviewed, or clears them. */
    mark: onRows
      .input(z.object({ version, ranges: z.array(rowRange).min(1), reviewed: z.boolean() }))
      .output(change),
    reset: onReview.output(review),
    /**
     * The pull request of the target into the base, or null when there is none
     * (REQ-WEB-PULL-REQUEST). Asked apart from the review, as looking it up takes long.
     */
    pullRequest: onReview
      .errors({ PULL_REQUEST_UNAVAILABLE: errors.PULL_REQUEST_UNAVAILABLE })
      .output(type<PullRequest | null>()),
    /**
     * An event each time the review changes apart from the Web UI's own calls, to read it again.
     * `loaded`: the review was loaded again (REQ-SERVER-WATCH), or the target or the base was
     * opened anew, so its files and rows may have changed. `marked`: it was loaded again and the
     * agent marked lines, so which rows are reviewed may have changed also in files whose version
     * did not. `comments`: only the comments changed, e.g. the agent replied.
     */
    changes: oc.output(eventIterator(z.object({ kind: z.enum(['loaded', 'marked', 'comments']) }))),
  },
  comments: {
    /** Adds a comment, sent to the agent at once or, with `pending`, kept to send later. */
    add: onRows
      .input(
        z.object({
          version,
          first: index,
          last: index,
          body: z.string().min(1),
          pending: z.boolean().optional(),
        }),
      )
      .output(review),
    /**
     * Adds a reply of the reviewer's, which is sent to the agent or, with `pending`, kept to send
     * later, and reads the agent's replies up to `readUpTo`.
     */
    reply: onComment
      .input(
        z.object({
          id: z.string(),
          body: z.string().min(1),
          readUpTo,
          pending: z.boolean().optional(),
        }),
      )
      .output(review),
    /**
     * Sends what is pending (REQ-APP-COMMENT-PENDING): everything, a thread's (`id`), or a thread's
     * up to its reply written at `at`.
     */
    send: onComment
      .input(z.object({ id: z.string().optional(), at: z.number().int().nonnegative().optional() }))
      .output(review),
    /** Resolves a comment or opens it again; resolving it reads the agent's replies up to `readUpTo`. */
    resolve: onComment
      .input(z.object({ id: z.string(), resolved: z.boolean(), readUpTo }))
      .output(review),
    delete: onComment.input(z.object({ id: z.string() })).output(review),
    /** Deletes a reply of the reviewer's to a comment, the one written at `at`. */
    deleteReply: onComment
      .input(z.object({ id: z.string(), at: z.number().int().nonnegative() }))
      .output(review),
    /**
     * Records that the reviewer has read each comment's replies written up to `upTo`: the time of
     * the last of the agent's replies the Web UI showed (REQ-APP-COMMENT-READ), no further than the
     * agent's last reply. A comment deleted meanwhile is left out.
     */
    read: onReview
      .input(
        z.object({
          reads: z.array(z.object({ id: z.string().max(100), upTo: readUpTo })).max(MAX_READS),
        }),
      )
      .output(review),
  },
  grouping: {
    /**
     * Asks the agent to group the changes and post its notes on them, or to post both again with
     * the lines no group holds (REQ-WEB-GROUP-REQUEST).
     */
    request: onReview.output(review),
  },
  browser: {
    /**
     * Opens a page outside Stetline in the user's default browser, whatever browser shows the Web
     * UI (REQ-SERVER-OPEN-LINK). Only `http:` and `https:` URLs.
     */
    open: oc.input(z.object({ url: z.url({ protocol: /^https?$/ }) })),
  },
  editor: {
    /** The default editor to open lines in, or null when none is set (REQ-WEB-EDITOR-DEFAULT). */
    getDefault: oc.output(type<Editor | null>()),
    /** Sets the default editor to open lines in, for the repository. */
    setDefault: oc.input(z.object({ editor })),
    /**
     * Opens a file of a working tree target in an editor, or without one in the default
     * (REQ-SERVER-OPEN-EDITOR): at a row, or without one at its first change.
     */
    open: onRows
      .errors({
        NO_DEFAULT_EDITOR: errors.NO_DEFAULT_EDITOR,
        EDITOR_UNAVAILABLE: errors.EDITOR_UNAVAILABLE,
      })
      .input(z.object({ version, row: index.optional(), editor: editor.optional() })),
  },
  source: {
    /**
     * Lines `1 ..= lines` of a blob, a side of a file (`FileSummary`). The same input always
     * returns the same output, whatever is being reviewed.
     */
    read: oc
      .input(z.object({ blob: objectName, lines: z.number().int().positive() }))
      .output(type<Source>()),
  },
};

export type Contract = typeof contract;

/** A client of the API, as the Web UI uses it. */
export type ApiClient = ContractRouterClient<Contract>;
