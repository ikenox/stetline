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
import type { CommentView, Dependencies, TargetSpec } from '@kaiko/application';
import {
  CommentNotFoundError,
  readSource,
  ReviewSession,
  TargetUnavailableError,
} from '@kaiko/application';
import { MainlineUnknownError } from '@kaiko/git';
import type { DisplayedFile, DisplayedHunk } from '@kaiko/lineage';
import { RowOutOfRangeError } from '@kaiko/review';
import { EventPublisher, implement, ORPCError } from '@orpc/server';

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
    replies: comment.replies,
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

const toReview = (session: ReviewSession): Review => ({
  target: session.target,
  base: session.base,
  label: session.label,
  revisions: session.revisions,
  files: session.files.map((file, index) => toSummary(session, file, index)),
  comments: session.comments.map((comment) => toComment(comment, session.files)),
  errors: session.errors,
});

/** The target opened when none was asked for: the working tree against the mainline. */
export const DEFAULT_SPEC: TargetSpec = { target: { kind: 'worktree' } };

/**
 * The API of one app server: one review at a time, of the repository the server was started in;
 * the way to open another target or base on it; and the agent's way to reply to its comments.
 */
export const createReviewApi = (deps: Dependencies, initial: TargetSpec = DEFAULT_SPEC) => {
  let spec = initial;
  let current: Promise<ReviewSession> | undefined;
  /** Tells open Web UIs that the review changed apart from their own calls. */
  const changes = new EventPublisher<{ review: { reopened: boolean } }>();

  const os = implement(contract);

  const load = async (): Promise<ReviewSession> => {
    try {
      return await ReviewSession.open(deps, spec);
    } catch (error) {
      if (error instanceof TargetUnavailableError || error instanceof MainlineUnknownError) {
        throw new ORPCError('TARGET_UNAVAILABLE', { message: error.message });
      }
      throw error;
    }
  };
  /** The session of the target, opened on first use; one that failed to open is tried again. */
  const session = async (): Promise<ReviewSession> => {
    const opening = current ?? load();
    current = opening;
    try {
      return await opening;
    } catch (error) {
      if (current === opening) {
        current = undefined;
      }
      throw error;
    }
  };

  /**
   * Opens a target with its base in place of the current one (REQ-MCP-OPEN), and tells open Web
   * UIs to read it. A target that cannot be shown is reported, and the current one stays.
   */
  const open = async (next: TargetSpec): Promise<void> => {
    const previous = spec;
    spec = next;
    current = undefined;
    try {
      await session();
    } catch (error) {
      spec = previous;
      current = undefined;
      throw error instanceof ORPCError ? new Error(error.message) : error;
    }
    changes.publish('review', { reopened: true });
  };

  /** Runs a mark on one file and returns the review with the rows of that file it changed. */
  const change = async (
    reviewing: ReviewSession,
    fileIndex: number,
    apply: (reviewing: ReviewSession) => Promise<void>,
  ): Promise<ReviewChange> => {
    const before = new Set(reviewing.reviewed);
    try {
      await apply(reviewing);
    } catch (error) {
      if (error instanceof RowOutOfRangeError || error instanceof RangeError) {
        throw new ORPCError('BAD_REQUEST', { message: error.message });
      }
      throw error;
    }
    const file = reviewing.files[fileIndex];
    return {
      review: toReview(reviewing),
      changes: file === undefined ? [] : rowChanges(file, fileIndex, before, reviewing.reviewed),
    };
  };

  /** Runs a call on a comment, reporting an unknown comment as a bad request. */
  const onComment = async (call: (reviewing: ReviewSession) => Promise<void>): Promise<Review> => {
    const reviewing = await session();
    try {
      await call(reviewing);
    } catch (error) {
      if (error instanceof CommentNotFoundError) {
        throw new ORPCError('NOT_FOUND', { message: error.message });
      }
      throw error;
    }
    return toReview(reviewing);
  };

  /**
   * The agent's reply to a comment (REQ-MCP-REPLY). Returns false when the working tree has no
   * comment with the ID.
   */
  const reply = async (id: string, body: string): Promise<boolean> => {
    try {
      await (await session()).reply(id, 'agent', body);
    } catch (error) {
      if (error instanceof CommentNotFoundError) {
        return false;
      }
      throw error;
    }
    changes.publish('review', { reopened: false });
    return true;
  };

  const router = os.router({
    review: {
      get: os.review.get.handler(async () => toReview(await session())),
      refresh: os.review.refresh.handler(async () => {
        const reviewing = await session();
        await reviewing.refresh();
        return toReview(reviewing);
      }),
      file: os.review.file.handler(async ({ input }) => {
        const reviewing = await session();
        const file = reviewing.files[input.file];
        if (file === undefined) {
          throw new ORPCError('BAD_REQUEST', { message: `file ${input.file} is out of range` });
        }
        return toFileDiff(reviewing, file);
      }),
      mark: os.review.mark.handler(async ({ input }) =>
        change(await session(), input.file, (reviewing) =>
          reviewing.mark(input.file, input.first, input.last, input.reviewed),
        ),
      ),
      reset: os.review.reset.handler(async () => {
        const reviewing = await session();
        await reviewing.reset();
        return toReview(reviewing);
      }),
      changes: os.review.changes.handler(async function* ({ signal }) {
        for await (const change of changes.subscribe('review', { signal })) {
          yield change;
        }
      }),
    },
    comments: {
      add: os.comments.add.handler(async ({ input }) => {
        const reviewing = await session();
        await reviewing.addComment(input.file, input.first, input.last, input.body);
        return toReview(reviewing);
      }),
      reply: os.comments.reply.handler(async ({ input }) =>
        onComment((reviewing) => reviewing.reply(input.id, 'user', input.body)),
      ),
      resolve: os.comments.resolve.handler(async ({ input }) =>
        onComment((reviewing) => reviewing.resolve(input.id, input.resolved)),
      ),
      delete: os.comments.delete.handler(async ({ input }) =>
        onComment((reviewing) => reviewing.deleteComment(input.id)),
      ),
    },
    source: {
      read: os.source.read.handler(({ input }) =>
        readSource(deps.local, input.revision, input.path, input.lines),
      ),
    },
  });

  return { router, reply, open };
};
