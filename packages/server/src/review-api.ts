import { EventPublisher, implement } from '@orpc/server';
import { contract } from '@stetline/api';
import type {
  Comment,
  Editor,
  FileDiff,
  FileSummary,
  Group,
  GroupFile,
  Grouping,
  GroupRun,
  Hunk,
  LineProgress,
  Note,
  Review,
  ReviewChange,
  RowChange,
} from '@stetline/api';
import {
  CommentNotFoundError,
  pullRequestOf,
  readSource,
  ReviewSession,
  TargetUnavailableError,
} from '@stetline/application';
import type {
  CommentView,
  Dependencies,
  MarkedLines,
  PullRequests,
  TargetSpec,
} from '@stetline/application';
import { MainlineUnknownError } from '@stetline/git';
import type { DisplayedFile, DisplayedHunk } from '@stetline/lineage';
import {
  filesOfGroup,
  groupOfKeys,
  groupProgress,
  InvalidRangeError,
  placeRows,
  RowOutOfRangeError,
} from '@stetline/review';
import type {
  ChangedRun,
  GroupCreation,
  GroupPatch,
  GroupInput,
  Group as StoredGroup,
  ListedGroup,
  MovedLines,
  NoteInput,
  Reviewed,
} from '@stetline/review';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { EDITOR_COMMANDS, EditorUnavailableError, lineToOpen, openInEditor } from './editor';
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

/** The version of a file's diff (REQ-SERVER-STALE). */
type VersionOf = (file: DisplayedFile) => string;

/**
 * Tells the version of a file's diff (REQ-SERVER-STALE): a hash of everything its rows are made
 * of, apart from which are reviewed, so that the same version always has the same rows. It names
 * the paths too, so that no two files of a diff have the same version. Each file is hashed once.
 */
const createVersions = (): VersionOf => {
  const versions = new WeakMap<DisplayedFile, string>();
  return (file) => {
    let version = versions.get(file);
    if (version === undefined) {
      const { oldPath, newPath, status, binary, modeChange, hunks, rows } = file;
      version = createHash('sha256')
        .update(JSON.stringify({ oldPath, newPath, status, binary, modeChange, hunks, rows }))
        .digest('base64url');
      versions.set(file, version);
    }
    return version;
  };
};

const toSummary = (
  versionOf: VersionOf,
  session: ReviewSession,
  file: DisplayedFile,
  index: number,
): FileSummary => ({
  version: versionOf(file),
  path: file.path,
  oldPath: file.oldPath,
  newPath: file.newPath,
  status: file.status,
  binary: file.binary,
  modeChange: file.modeChange,
  oldBlob: file.oldBlob,
  newBlob: file.newBlob,
  generated: session.generated(index),
  rowCount: file.rows.length,
  additions: file.rows.filter((row) => row.kind === 'add').length,
  deletions: file.rows.filter((row) => row.kind === 'del').length,
  progress: (({ reviewed, total }) => ({ reviewed, total }))(session.progress(index)),
});

const toFileDiff = (session: ReviewSession, file: DisplayedFile): FileDiff => ({
  hunks: file.hunks.map((hunk): Hunk => ({
    header: hunkHeader(file, hunk),
    firstRow: hunk.firstRow,
    rowCount: hunk.rowCount,
  })),
  rows: file.rows.map((row) => ({
    kind: row.kind,
    text: row.text,
    oldLine: row.oldLine,
    newLine: row.newLine,
    checkable: row.key !== null,
    markedBy: row.key === null ? null : (session.reviewed.get(row.key) ?? null),
    trackable: row.trackable,
    anchor: row.anchor,
  })),
});

/** The runs of rows of a file whose review state differs between two states. */
const rowChanges = (
  versionOf: VersionOf,
  file: DisplayedFile,
  before: Reviewed,
  after: Reviewed,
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
      changes.push({ version: versionOf(file), first: rowIndex, last: rowIndex, reviewed });
    }
  });
  return changes;
};

/**
 * The index of the file at `path`, or -1: the file that has it as its path now, or else the one
 * that had it before a move. A path can be both, when one file moved away and another moved in.
 */
const fileAt = (files: readonly DisplayedFile[], path: string): number => {
  const now = files.findIndex((file) => file.path === path || file.newPath === path);
  return now !== -1 ? now : files.findIndex((file) => file.oldPath === path);
};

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

/** The grouping of a target's workspace as the agent reads it. */
export type AgentGrouping = {
  /** The groups in order, or null when none were posted. */
  readonly groups: readonly ListedGroup[] | null;
  /** The runs of changed lines no group holds. */
  readonly ungrouped: readonly ChangedRun[];
  /**
   * The changed lines that went to another group: named for a later group as well, when the whole
   * was posted, or taken by the change of one group.
   */
  readonly moved: readonly MovedLines[];
};

/**
 * The agent's grouping as it falls on the diff shown (REQ-WEB-GROUP): each group with the files it
 * has lines in now, first those its items named, in their order, and then any other
 * (e.g. a file renamed since); the files with lines no group holds; and the runs of each file's
 * changed rows by group.
 */
const toGrouping = (session: ReviewSession): Grouping | null => {
  const { grouping, files, reviewed } = session;
  if (grouping === null) {
    return null;
  }
  const groupOf = groupOfKeys(grouping);
  const perFile = files.map((file) => groupProgress(groupOf, reviewed, file));
  const toGroup = (group: StoredGroup, index: number): Group => {
    const groupFiles = filesOfGroup(group, files).flatMap((held) => {
      const file = files.indexOf(held);
      const progress = perFile[file]?.get(index);
      return progress === undefined ? [] : [{ file, progress }];
    });
    return { title: group.title, summary: group.summary, files: groupFiles };
  };
  const ungrouped: GroupFile[] = [];
  let ungroupedLines = 0;
  const runs = files.map((file, index) => {
    const places = placeRows(groupOf, file);
    const fileRuns: GroupRun[] = [];
    let progress: LineProgress = { reviewed: 0, total: 0 };
    places.forEach((group, row) => {
      if (group === undefined) {
        return;
      }
      if (group === null) {
        // An untrackable line cannot be grouped, so it is not counted as one left out.
        const key = file.rows[row]?.key ?? null;
        if (key !== null) {
          ungroupedLines++;
          progress = {
            reviewed: progress.reviewed + (reviewed.has(key) ? 1 : 0),
            total: progress.total + 1,
          };
        }
      }
      const last = fileRuns.at(-1);
      if (last !== undefined && last.last === row - 1 && last.group === group) {
        fileRuns[fileRuns.length - 1] = { ...last, last: row };
      } else {
        fileRuns.push({ first: row, last: row, group });
      }
    });
    if (fileRuns.some((run) => run.group === null)) {
      ungrouped.push({ file: index, progress });
    }
    return fileRuns;
  });
  return { groups: grouping.groups.map(toGroup), ungrouped, ungroupedLines, runs };
};

const toNotes = (session: ReviewSession): Note[] => {
  const postedAt = session.notesPostedAt ?? 0;
  return session.notes.map(({ body, location }) => ({ body, postedAt, ...location }));
};

const toReview = (versionOf: VersionOf, session: ReviewSession): Review => ({
  target: session.target,
  base: session.base,
  label: session.label,
  files: session.files.map((file, index) => toSummary(versionOf, session, file, index)),
  comments: session.comments.map((comment) => toComment(comment, session.files)),
  grouping: toGrouping(session),
  groupingAwaited: session.groupingAwaited,
  notes: toNotes(session),
  notesAwaited: session.notesAwaited,
  errors: session.errors,
});

export type ReviewApiOptions = {
  /**
   * Watches what a review is loaded from, calling `onChange` after a change (REQ-SERVER-WATCH).
   * Without it, a review is not loaded again.
   */
  readonly watch?: (onChange: () => Promise<void>) => Watcher;
  /** Where a failure apart from a call is told, e.g. one while following a change. */
  readonly log?: (message: string) => void;
  /** Where the target's pull request is looked up (REQ-WEB-PULL-REQUEST); none when absent. */
  readonly pullRequests?: PullRequests;
  /** Opens a URL in the user's default browser (REQ-SERVER-OPEN-LINK). */
  readonly openBrowser: (url: string) => void;
  /** Where the default editor to open lines in is kept (REQ-WEB-EDITOR-DEFAULT). */
  readonly editors: {
    /** The one set, as it was written; null when none is. */
    readonly default: () => Promise<string | null>;
    readonly setDefault: (editor: Editor) => Promise<void>;
  };
};

const isEditor = (name: string): name is Editor => Object.hasOwn(EDITOR_COMMANDS, name);

/**
 * The API of one app server: one review at a time, of the repository the server was started in;
 * the way to open another target or base on it; and the agent's way to reply to its comments.
 */
export const createReviewApi = (
  deps: Dependencies,
  initial: TargetSpec = DEFAULT_SPEC,
  options: ReviewApiOptions,
) => {
  let spec = initial;
  let current: ReviewSession | undefined;
  /** Tells open Web UIs that the review changed apart from their own calls. */
  const changes = new EventPublisher<{
    review: { readonly kind: 'loaded' | 'marked' | 'comments' };
  }>();
  /** Watches what the review is loaded from, once one is. */
  let watcher: Watcher | undefined;
  /** Why the pull request could not be looked up last, or undefined when it could. */
  let lookupFailure: string | undefined;
  /** Whether the API was closed: a review loaded after does not start watching. */
  let closed = false;

  const os = implement(contract);

  /**
   * The end of the last call on the review. Calls run one after another, so that loading the
   * review again never interleaves with a call that reads or changes it: a call sees one load of
   * the review from its start to its end.
   */
  let last: Promise<unknown> = Promise.resolve();
  const serially = <T>(call: () => Promise<T>): Promise<T> => {
    const next = last.then(call);
    last = next.catch(() => undefined);
    return next;
  };

  /** The review as the API answers it. */
  const versionOf = createVersions();
  const view = (session: ReviewSession): Review => toReview(versionOf, session);

  /**
   * Loads the review again after a change, when that would show something else, and tells open
   * Web UIs (REQ-SERVER-WATCH). Loading runs apart from the calls, which are answered with the
   * review shown meanwhile; only putting what was loaded in its place takes its turn among them. A
   * failure (e.g. git holds a lock) is logged and left for the next
   * change.
   */
  const follow = async (): Promise<void> => {
    try {
      // Again when a call loaded the review meanwhile, or another target was opened.
      let shown = false;
      while (!shown) {
        const reviewing = current;
        if (reviewing === undefined || closed || !(await reviewing.moved())) {
          return;
        }
        const show = await reviewing.load();
        shown = await serially(async () => !closed && current === reviewing && (await show()));
      }
      changes.publish('review', { kind: 'loaded' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.log?.(`could not load the review again: ${message}`);
    }
  };

  /** Makes a session the review shown, and watches what it is loaded from. */
  const show = (session: ReviewSession): ReviewSession => {
    current = session;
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
  const open = (next: TargetSpec): Promise<void> =>
    serially(async () => {
      show(await ReviewSession.open(deps, next));
      spec = next;
      changes.publish('review', { kind: 'loaded' });
    });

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
   * The session, and the index of the file of a version (REQ-SERVER-STALE): a file that changed or
   * left the diff since the call's row numbers were read from it has the version no more.
   */
  const fileOf = async (
    version: string,
    errors: { readonly TARGET_UNAVAILABLE: Raise; readonly STALE: Raise },
  ): Promise<{
    readonly reviewing: ReviewSession;
    readonly file: DisplayedFile;
    readonly index: number;
  }> => {
    const reviewing = await loading(errors, loaded);
    const index = reviewing.files.findIndex((file) => versionOf(file) === version);
    const file = reviewing.files[index];
    if (file === undefined) {
      throw errors.STALE({
        message: 'The file changed or left the diff since it was read; read the review again.',
      });
    }
    return { reviewing, file, index };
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
    const before = reviewing.reviewed;
    await inRange(errors, () => apply(reviewing));
    const file = reviewing.files[fileIndex];
    return {
      review: view(reviewing),
      changes: file === undefined ? [] : rowChanges(versionOf, file, before, reviewing.reviewed),
    };
  };

  /** Runs a call on a comment by its ID, raising an unknown ID as the contract's error. */
  const onComment = (
    errors: { readonly TARGET_UNAVAILABLE: Raise; readonly COMMENT_NOT_FOUND: Raise },
    call: (reviewing: ReviewSession) => Promise<void>,
  ): Promise<Review> =>
    serially(async () => {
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
    });

  /**
   * The agent's reply to a comment (REQ-MCP-REPLY). Returns false when the workspace has no
   * comment with the ID.
   */
  const reply = async (id: string, body: string): Promise<boolean> => {
    try {
      await serially(async () => (await loaded()).reply(id, 'agent', body));
    } catch (error) {
      if (error instanceof CommentNotFoundError) {
        return false;
      }
      throw error;
    }
    changes.publish('review', { kind: 'comments' });
    return true;
  };

  /** Does something for the agent that loads the target again, and answers the grouping after it. */
  const withGrouping = async (
    action: (reviewing: ReviewSession) => Promise<readonly MovedLines[] | void>,
  ): Promise<AgentGrouping> => {
    try {
      return await serially(async () => {
        const reviewing = await loaded();
        const moved = (await action(reviewing)) ?? [];
        return { groups: reviewing.listedGroups, ungrouped: reviewing.ungrouped, moved };
      });
    } finally {
      // The target is loaded again, whether the action succeeds or not.
      changes.publish('review', { kind: 'loaded' });
    }
  };

  /**
   * Puts the agent's grouping in place of the workspace's (REQ-MCP-GROUP), and has open Web UIs
   * show it. Throws a `GroupingError` naming the problems when the diff does not have what it
   * names.
   */
  const group = (groups: readonly GroupInput[]): Promise<AgentGrouping> =>
    withGrouping((reviewing) => reviewing.group(groups));

  /** Adds a group to the workspace's grouping (REQ-MCP-CREATE-GROUP), as `group` posts it. */
  const createGroup = (input: GroupCreation): Promise<AgentGrouping> =>
    withGrouping((reviewing) => reviewing.createGroup(input));

  /** Changes a group of the workspace's grouping (REQ-MCP-UPDATE-GROUP), as `group` posts it. */
  const updateGroup = (id: string, patch: GroupPatch): Promise<AgentGrouping> =>
    withGrouping((reviewing) => reviewing.updateGroup(id, patch));

  /** Removes a group from the workspace's grouping (REQ-MCP-DELETE-GROUP). */
  const deleteGroup = (id: string): Promise<AgentGrouping> =>
    withGrouping((reviewing) => reviewing.deleteGroup(id));

  /** The workspace's grouping, by the lines as they are now (REQ-MCP-GET-GROUPS). */
  const getGroups = (): Promise<AgentGrouping> => withGrouping((reviewing) => reviewing.refresh());

  /**
   * Puts the agent's notes in place of the workspace's (REQ-MCP-NOTE), and has open Web UIs show
   * them. Throws a `NotesError` naming the problems when the diff does not have what they name.
   */
  const annotate = async (notes: readonly NoteInput[]): Promise<void> => {
    try {
      await serially(async () => (await loaded()).annotate(notes));
    } finally {
      // Posting loads the target again, whether the notes are taken or not.
      changes.publish('review', { kind: 'loaded' });
    }
  };

  /**
   * Marks the changed lines the agent names as reviewed, or clears them (REQ-MCP-MARK), and has open
   * Web UIs show it. Throws a `MarkError` naming the problems when the diff does not have what the
   * items name.
   */
  const mark = async (items: readonly string[], reviewed: boolean): Promise<MarkedLines> => {
    try {
      return await serially(async () => (await loaded()).markItems(items, reviewed));
    } finally {
      // Marking loads the target again, whether the lines are marked or not.
      changes.publish('review', { kind: 'marked' });
    }
  };

  /** The default editor; null also for a name Stetline does not know. */
  const defaultEditor = async (): Promise<Editor | null> => {
    const name = await options.editors.default();
    return name !== null && isEditor(name) ? name : null;
  };

  const router = os.router({
    review: {
      get: os.review.get.handler(({ errors }) =>
        serially(async () => view(await loading(errors, loaded))),
      ),
      file: os.review.file.handler(({ input, errors }) =>
        serially(async () => {
          const { reviewing, file } = await fileOf(input.version, errors);
          return toFileDiff(reviewing, file);
        }),
      ),
      mark: os.review.mark.handler(({ input, errors }) =>
        serially(async () => {
          const { reviewing, index } = await fileOf(input.version, errors);
          return change(reviewing, index, errors, (session) =>
            session.mark(index, input.ranges, input.reviewed),
          );
        }),
      ),
      reset: os.review.reset.handler(({ errors }) =>
        serially(async () => {
          const reviewing = await loading(errors, loaded);
          await reviewing.reset();
          return view(reviewing);
        }),
      ),
      pullRequest: os.review.pullRequest.handler(async ({ errors }) => {
        const reviewing = await loading(errors, loaded);
        const { pullRequests } = options;
        if (pullRequests === undefined) {
          return null;
        }
        try {
          const found = await pullRequestOf(
            deps.local,
            pullRequests,
            reviewing.target,
            reviewing.base.name,
          );
          lookupFailure = undefined;
          return found;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // Looked up again and again, it fails the same way each time (no `gh`, not signed in,
          // not on GitHub): logged once.
          if (message !== lookupFailure) {
            lookupFailure = message;
            options.log?.(`could not look up the pull request: ${message}`);
          }
          throw errors.PULL_REQUEST_UNAVAILABLE({ message });
        }
      }),
      changes: os.review.changes.handler(async function* ({ signal }) {
        for await (const change of changes.subscribe('review', { signal })) {
          yield change;
        }
      }),
    },
    comments: {
      add: os.comments.add.handler(({ input, errors }) =>
        serially(async () => {
          const { reviewing, index } = await fileOf(input.version, errors);
          await inRange(errors, () =>
            reviewing.addComment(
              index,
              input.first,
              input.last,
              input.body,
              input.pending === true,
            ),
          );
          return view(reviewing);
        }),
      ),
      reply: os.comments.reply.handler(({ input, errors }) =>
        onComment(errors, (reviewing) =>
          reviewing.reply(input.id, 'user', input.body, input.readUpTo, input.pending === true),
        ),
      ),
      resolve: os.comments.resolve.handler(({ input, errors }) =>
        onComment(errors, (reviewing) =>
          reviewing.resolve(input.id, input.resolved, input.readUpTo),
        ),
      ),
      delete: os.comments.delete.handler(({ input, errors }) =>
        onComment(errors, (reviewing) => reviewing.deleteComment(input.id)),
      ),
      send: os.comments.send.handler(({ input, errors }) =>
        onComment(errors, async (reviewing) => {
          const { id, at } = input;
          await reviewing.sendPending(
            id === undefined ? undefined : at === undefined ? { id } : { id, at },
          );
        }),
      ),
      deleteReply: os.comments.deleteReply.handler(({ input, errors }) =>
        onComment(errors, (reviewing) => reviewing.deleteReply(input.id, input.at)),
      ),
      read: os.comments.read.handler(({ input, errors }) =>
        serially(async () => {
          const reviewing = await loading(errors, loaded);
          await reviewing.markRead(input.reads);
          return view(reviewing);
        }),
      ),
    },
    grouping: {
      request: os.grouping.request.handler(({ errors }) =>
        serially(async () => {
          const reviewing = await loading(errors, loaded);
          await reviewing.requestGrouping();
          return view(reviewing);
        }),
      ),
    },
    browser: {
      open: os.browser.open.handler(({ input }) => {
        options.openBrowser(input.url);
      }),
    },
    editor: {
      getDefault: os.editor.getDefault.handler(defaultEditor),
      setDefault: os.editor.setDefault.handler(({ input }) =>
        options.editors.setDefault(input.editor),
      ),
      open: os.editor.open.handler(async ({ input, errors }) => {
        const place = await serially(async () => {
          const { reviewing, file } = await fileOf(input.version, errors);
          const { target } = reviewing;
          if (target.kind !== 'worktree' || file.newPath === null) {
            throw errors.OUT_OF_RANGE({ message: 'The file is not in a working tree shown.' });
          }
          return {
            worktree: target.worktree,
            path: join(target.worktree, file.newPath),
            line: await inRange(errors, async () => lineToOpen(file, input.row)),
          };
        });
        const editor = input.editor ?? (await defaultEditor());
        if (editor === null) {
          throw errors.NO_DEFAULT_EDITOR({ message: 'No default editor is set to open lines in.' });
        }
        // Apart from the calls on the review, which do not wait for the editor to start.
        try {
          await openInEditor(EDITOR_COMMANDS[editor], place);
        } catch (error) {
          if (error instanceof EditorUnavailableError) {
            throw errors.EDITOR_UNAVAILABLE({ message: error.message });
          }
          throw error;
        }
      }),
    },
    source: {
      read: os.source.read.handler(({ input }) => readSource(deps.local, input.blob, input.lines)),
    },
  });

  return {
    router,
    reply,
    group,
    createGroup,
    updateGroup,
    deleteGroup,
    getGroups,
    annotate,
    mark,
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
