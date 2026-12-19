import type {
  Comment,
  FileDiff,
  FileSummary,
  Hunk,
  Review,
  ReviewChange,
  RowChange,
} from '@kaiko/api';
import { contract } from '@kaiko/api';
import type { CommentView, Dependencies, PullRequests, TargetSpec } from '@kaiko/application';
import {
  CommentNotFoundError,
  pullRequestOf,
  readSource,
  ReviewSession,
  TargetUnavailableError,
} from '@kaiko/application';
import { MainlineUnknownError } from '@kaiko/git';
import type { DisplayedFile, DisplayedHunk } from '@kaiko/lineage';
import { InvalidRangeError, RowOutOfRangeError } from '@kaiko/review';
import { EventPublisher, implement } from '@orpc/server';

import type { Watcher } from './working-tree-watcher';

/** The target opened when none was asked for: the working tree against the mainline. */
export const DEFAULT_SPEC: TargetSpec = { target: { kind: 'worktree' } };

/**
 * A handler's constructor of one of the errors its call declares (`errors.X`). Errors are raised
 * only through these, so that each is one the contract declares for the call (REQ-SERVER-ERRORS).
 */
type Raise = (options: { readonly message: string }) => Error;

const hunkHeader = (file: DisplayedFile, hunk: DisplayedHunk): string => {
  const rows = file.rows.slice(hunk.firstRow, hunk.firstRow + hunk.rowCount);
  const oldCount = rows.filter((row) => row.kind !== 'add').length;
  const newCount = rows.filter((row) => row.kind !== 'del').length;
  const section = hunk.section === '' ? '' : ` ${hunk.section}`;
  return `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@${section}`;
};

const toSummary = (session: ReviewSession, file: DisplayedFile, index: number): FileSummary => ({
  path: file.path,
  oldPath: file.oldPath,
  newPath: file.newPath,
  status: file.status,
  binary: file.binary,
  modeChange: file.modeChange,
  generated: session.generated(index),
  rowCount: file.rows.length,
  additions: file.rows.filter((row) => row.kind === 'add').length,
  deletions: file.rows.filter((row) => row.kind === 'del').length,
  progress: (({ reviewed, total }) => ({ reviewed, total }))(session.progress(index)),
});

const toFileDiff = (session: ReviewSession, file: DisplayedFile): FileDiff => ({
  hunks: file.hunks.map(
    (hunk): Hunk => ({
      header: hunkHeader(file, hunk),
      firstRow: hunk.firstRow,
      rowCount: hunk.rowCount,
    }),
  ),
  rows: file.rows.map((row) => ({
    kind: row.kind,
    text: row.text,
    oldLine: row.oldLine,
    newLine: row.newLine,
    checkable: row.key !== null,
    reviewed: row.key !== null && session.reviewed.has(row.key),
    trackable: row.trackable,
  })),
});

/** The runs of rows of a file whose review state differs between two reviewed sets. */
const rowChanges = (
  file: DisplayedFile,
  index: number,
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
): RowChange[] => {
  const changes: RowChange[] = [];
  file.rows.forEach((row, rowIndex) => {
    if (row.key === null || before.has(row.key) === after.has(row.key)) {
      return;
    }
    const reviewed = after.has(row.key);
    const last = changes.at(-1);
    if (last !== undefined && last.last === rowIndex - 1 && last.reviewed === reviewed) {
      changes[changes.length - 1] = { ...last, last: rowIndex };
    } else {
      changes.push({ file: index, first: rowIndex, last: rowIndex, reviewed });
    }
  });
  return changes;
};

/** The index of the file at `path`, on either side, or -1. */
const fileAt = (files: readonly DisplayedFile[], path: string): number =>
  files.findIndex((file) => file.path === path || file.oldPath === path || file.newPath === path);

const toComment = (comment: CommentView, files: readonly DisplayedFile[]): Comment => {
  const { location } = comment;
  const current = location.kind === 'current' ? fileAt(files, location.path) : -1;
  const written = fileAt(files, comment.origin.path);
  return {
    id: comment.id,
    body: comment.body,
    resolved: comment.resolved,
    pending: comment.pending,
    replies: comment.replies,
    unread: comment.unread,
    location:
      location.kind === 'current' && current !== -1
        ? { kind: 'current', file: current, firstRow: location.firstRow, lastRow: location.lastRow }
        : { kind: 'outdated', file: written === -1 ? null : written },
    origin: {
      path: comment.origin.path,
      oldLines: comment.origin.oldLines,
      newLines: comment.origin.newLines,
      excerpt: comment.origin.excerpt,
    },
  };
};

const toReview = (session: ReviewSession, outdated: boolean): Review => ({
  target: session.target,
  base: session.base,
  label: session.label,
  revisions: session.revisions,
  files: session.files.map((file, index) => toSummary(session, file, index)),
  comments: session.comments.map((comment) => toComment(comment, session.files)),
  errors: session.errors,
  outdated,
});

export type ReviewApiOptions = {
  /**
   * Watches what a review is loaded from, calling `onChange` after a change (REQ-SERVER-WATCH).
   * Without it, a review is loaded again only when asked.
   */
  readonly watch?: (onChange: () => Promise<void>) => Watcher;
  /** Where a failure apart from a call is told, e.g. one while following a change. */
  readonly log?: (message: string) => void;
  /** Where the target's pull request is looked up (REQ-WEB-PULL-REQUEST); none when absent. */
  readonly pullRequests?: PullRequests;
  /** Opens a URL in the user's default browser (REQ-SERVER-OPEN-LINK); nothing when absent. */
  readonly openBrowser?: (url: string) => void;
};

/**
 * The API of one app server: one review at a time, of the repository the server was started in;
 * the way to open another target or base on it; and the agent's way to reply to its comments.
 */
export const createReviewApi = (
  deps: Dependencies,
  initial: TargetSpec = DEFAULT_SPEC,
  options: ReviewApiOptions = {},
) => {
  let spec = initial;
  let current: ReviewSession | undefined;
  /** Tells open Web UIs that the review changed apart from their own calls. */
  const changes = new EventPublisher<{
    review: { readonly kind: 'comments' | 'reopened' | 'outdated' };
  }>();
  /** Watches what the review is loaded from, once one is. */
  let watcher: Watcher | undefined;
  /** Whether the API was closed: a review loaded after does not start watching. */
  let closed = false;
  /** How many times a review was loaded, so that a look begun before a load is not taken after. */
  let loads = 0;

  const os = implement(contract);

  /**
   * Whether the working tree or a branch moved since the review shown was loaded. The review is
   * not loaded again on its own (REQ-SERVER-WATCH): the reviewer does, when they choose.
   */
  let outdated = false;
  const setOutdated = (next: boolean): void => {
    if (next !== outdated) {
      outdated = next;
      changes.publish('review', { kind: 'outdated' });
    }
  };
  /** Notes that the review shown was loaded (again): it is current. */
  const reloaded = (): void => {
    loads++;
    setOutdated(false);
  };
  /** The review as the API answers it. */
  const view = (session: ReviewSession): Review => toReview(session, outdated);

  /**
   * Tells whether the review shown is outdated after a change, and tells open Web UIs when that
   * changes (REQ-SERVER-WATCH). An edit undone makes it current again. A failure (e.g. git holds
   * a lock) is logged and left for the next change, or for a refresh to show.
   */
  const follow = async (): Promise<void> => {
    try {
      // A look begun before the review was loaded again would compare with what it replaced: it
      // is looked again.
      for (;;) {
        const reviewing = current;
        const load = loads;
        if (reviewing === undefined || closed) {
          return;
        }
        const moved = await reviewing.moved();
        if (load === loads) {
          setOutdated(moved);
          return;
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.log?.(`could not tell whether the review is outdated: ${message}`);
    }
  };

  /** Makes a session the review shown, and watches what it is loaded from. */
  const show = (session: ReviewSession): ReviewSession => {
    current = session;
    reloaded();
    if (!closed) {
      watcher ??= options.watch?.(follow);
    }
    return session;
  };

  /** The session, opening the target when none is open yet. */
  const loaded = async (): Promise<ReviewSession> =>
    current ?? show(await ReviewSession.open(deps, spec));

  /**
   * Opens a target with its base in place of the current one (REQ-MCP-OPEN), and tells open Web
   * UIs to read it. A target that cannot be shown is thrown, and the current one stays.
   */
  const open = async (next: TargetSpec): Promise<void> => {
    show(await ReviewSession.open(deps, next));
    spec = next;
    changes.publish('review', { kind: 'reopened' });
  };

  /**
   * Runs a call that loads the target, raising a target that cannot be shown as the contract's
   * error. The constructors are the handler's own, made from the errors its call declares: a call
   * that does not declare the error cannot pass them.
   */
  const loading = async <T>(
    errors: { readonly TARGET_UNAVAILABLE: Raise },
    call: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof TargetUnavailableError || error instanceof MainlineUnknownError) {
        throw errors.TARGET_UNAVAILABLE({ message: error.message });
      }
      throw error;
    }
  };

  /**
   * The session, provided its diff is the one a call's file and row numbers were read from
   * (REQ-SERVER-STALE): after a refresh they may name other files and rows.
   */
  const sessionOf = async (
    revisions: { readonly old: string; readonly new: string },
    errors: { readonly TARGET_UNAVAILABLE: Raise; readonly STALE: Raise },
  ): Promise<ReviewSession> => {
    const reviewing = await loading(errors, loaded);
    if (reviewing.revisions.old !== revisions.old || reviewing.revisions.new !== revisions.new) {
      throw errors.STALE({
        message: 'The review was loaded again since it was read; read it again.',
      });
    }
    return reviewing;
  };

  /** Runs a call on files and rows, raising ones the diff does not have as the contract's error. */
  const inRange = async <T>(
    errors: { readonly OUT_OF_RANGE: Raise },
    call: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      if (
        error instanceof RowOutOfRangeError ||
        error instanceof InvalidRangeError ||
        error instanceof RangeError
      ) {
        throw errors.OUT_OF_RANGE({ message: error.message });
      }
      throw error;
    }
  };

  /** Runs a mark on one file and returns the review with the rows of that file it changed. */
  const change = async (
    reviewing: ReviewSession,
    fileIndex: number,
    errors: { readonly OUT_OF_RANGE: Raise },
    apply: (reviewing: ReviewSession) => Promise<void>,
  ): Promise<ReviewChange> => {
    const before = new Set(reviewing.reviewed);
    await inRange(errors, () => apply(reviewing));
    const file = reviewing.files[fileIndex];
    return {
      review: view(reviewing),
      changes: file === undefined ? [] : rowChanges(file, fileIndex, before, reviewing.reviewed),
    };
  };

  /** Runs a call on a comment by its ID, raising an unknown ID as the contract's error. */
  const onComment = async (
    errors: { readonly TARGET_UNAVAILABLE: Raise; readonly COMMENT_NOT_FOUND: Raise },
    call: (reviewing: ReviewSession) => Promise<void>,
  ): Promise<Review> => {
    const reviewing = await loading(errors, loaded);
    try {
      await call(reviewing);
    } catch (error) {
      if (error instanceof CommentNotFoundError) {
        throw errors.COMMENT_NOT_FOUND({ message: error.message });
      }
      throw error;
    }
    return view(reviewing);
  };

  /**
   * The agent's reply to a comment (REQ-MCP-REPLY). Returns false when the workspace has no
   * comment with the ID.
   */
  const reply = async (id: string, body: string): Promise<boolean> => {
    try {
      await (await loaded()).reply(id, 'agent', body);
    } catch (error) {
      if (error instanceof CommentNotFoundError) {
        return false;
      }
      throw error;
    }
    changes.publish('review', { kind: 'comments' });
    return true;
  };

  const router = os.router({
    review: {
      get: os.review.get.handler(async ({ errors }) => view(await loading(errors, loaded))),
      refresh: os.review.refresh.handler(async ({ errors }) => {
        const reviewing = await loading(errors, loaded);
        await loading(errors, () => reviewing.refresh());
        reloaded();
        return view(reviewing);
      }),
      file: os.review.file.handler(async ({ input, errors }) => {
        const reviewing = await sessionOf(input.revisions, errors);
        const file = reviewing.files[input.file];
        if (file === undefined) {
          throw errors.OUT_OF_RANGE({ message: `file ${input.file} is out of range` });
        }
        return toFileDiff(reviewing, file);
      }),
      mark: os.review.mark.handler(async ({ input, errors }) =>
        change(await sessionOf(input.revisions, errors), input.file, errors, (reviewing) =>
          reviewing.mark(input.file, input.first, input.last, input.reviewed),
        ),
      ),
      reset: os.review.reset.handler(async ({ errors }) => {
        const reviewing = await loading(errors, loaded);
        await reviewing.reset();
        return view(reviewing);
      }),
      pullRequest: os.review.pullRequest.handler(async ({ errors }) => {
        const reviewing = await loading(errors, loaded);
        const { pullRequests } = options;
        if (pullRequests === undefined) {
          return null;
        }
        // A pull request that cannot be looked up (no `gh`, not signed in, not on GitHub) is not
        // shown: it is logged, and the review is shown without it.
        try {
          return await pullRequestOf(
            deps.local,
            pullRequests,
            reviewing.target,
            reviewing.base.name,
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          options.log?.(`could not look up the pull request: ${message}`);
          return null;
        }
      }),
      changes: os.review.changes.handler(async function* ({ signal }) {
        for await (const change of changes.subscribe('review', { signal })) {
          yield change;
        }
      }),
    },
    comments: {
      add: os.comments.add.handler(async ({ input, errors }) => {
        const reviewing = await sessionOf(input.revisions, errors);
        await inRange(errors, () =>
          reviewing.addComment(
            input.file,
            input.first,
            input.last,
            input.body,
            input.pending === true,
          ),
        );
        return view(reviewing);
      }),
      reply: os.comments.reply.handler(async ({ input, errors }) =>
        onComment(errors, (reviewing) =>
          reviewing.reply(input.id, 'user', input.body, input.readUpTo, input.pending === true),
        ),
      ),
      resolve: os.comments.resolve.handler(async ({ input, errors }) =>
        onComment(errors, (reviewing) =>
          reviewing.resolve(input.id, input.resolved, input.readUpTo),
        ),
      ),
      delete: os.comments.delete.handler(async ({ input, errors }) =>
        onComment(errors, (reviewing) => reviewing.deleteComment(input.id)),
      ),
      send: os.comments.send.handler(async ({ input, errors }) =>
        onComment(errors, async (reviewing) => {
          const { id, at } = input;
          await reviewing.sendPending(
            id === undefined ? undefined : at === undefined ? { id } : { id, at },
          );
        }),
      ),
      deleteReply: os.comments.deleteReply.handler(async ({ input, errors }) =>
        onComment(errors, (reviewing) => reviewing.deleteReply(input.id, input.at)),
      ),
      read: os.comments.read.handler(async ({ input, errors }) => {
        const reviewing = await loading(errors, loaded);
        await reviewing.markRead(input.reads);
        return view(reviewing);
      }),
    },
    browser: {
      open: os.browser.open.handler(({ input }) => {
        options.openBrowser?.(input.url);
      }),
    },
    source: {
      read: os.source.read.handler(({ input }) =>
        readSource(deps.local, input.revision, input.path, input.lines),
      ),
    },
  });

  return {
    router,
    reply,
    open,
    /**
     * Releases what the API holds apart from the HTTP server, so that closing an app server
     * leaves nothing behind (close.test.ts). Today that is the watcher of the working tree.
     */
    close: (): void => {
      closed = true;
      watcher?.close();
      watcher = undefined;
    },
  };
};
