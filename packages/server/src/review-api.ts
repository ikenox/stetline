import type {
  Comment,
  FileDiff,
  FileSummary,
  Hunk,
  Review,
  ReviewChange,
  RowChange,
  Target,
} from '@kaiko/api';
import { contract } from '@kaiko/api';
import type { CommentView, Dependencies } from '@kaiko/application';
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

const DEFAULT_TARGET: Target = { kind: 'local', mode: 'mainline' };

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
  target: session.spec,
  label: session.label,
  worktree: session.worktree,
  branch: session.branch,
  revisions: session.revisions,
  files: session.files.map((file, index) => toSummary(session, file, index)),
  comments: session.comments.map((comment) => toComment(comment, session.files)),
  errors: session.errors,
});

/**
 * The API of one app server: one review at a time, of the repository the server was started in;
 * and the agent's way to reply to its comments.
 */
export const createReviewApi = (deps: Dependencies) => {
  let current: ReviewSession | undefined;
  /** Tells open Web UIs that the comments changed apart from their own calls. */
  const changes = new EventPublisher<{ comments: Record<string, never> }>();

  const os = implement(contract);

  const open = async (target: Target): Promise<ReviewSession> => {
    try {
      current = await ReviewSession.open(deps, target);
      return current;
    } catch (error) {
      if (error instanceof TargetUnavailableError || error instanceof MainlineUnknownError) {
        throw new ORPCError('TARGET_UNAVAILABLE', { message: error.message });
      }
      throw error;
    }
  };
  const session = async (): Promise<ReviewSession> => current ?? open(DEFAULT_TARGET);

  /**
   * The session, provided its diff is the one a call's file and row numbers were read from
   * (REQ-SERVER-STALE): after a refresh they may name other files and rows.
   */
  const sessionOf = async (
    revisions: { readonly old: string; readonly new: string },
    // The handler's own constructors of the contract's errors, so that the error is typed and
    // marked as defined for the client (`isDefinedError`).
    errors: { readonly STALE: (options: { readonly message: string }) => Error },
  ): Promise<ReviewSession> => {
    const reviewing = await session();
    if (reviewing.revisions.old !== revisions.old || reviewing.revisions.new !== revisions.new) {
      throw errors.STALE({
        message: 'The review was loaded again since it was read; read it again.',
      });
    }
    return reviewing;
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
    changes.publish('comments', {});
    return true;
  };

  const router = os.router({
    review: {
      get: os.review.get.handler(async () => toReview(await session())),
      open: os.review.open.handler(async ({ input }) => toReview(await open(input.target))),
      refresh: os.review.refresh.handler(async () => {
        const reviewing = await session();
        await reviewing.refresh();
        return toReview(reviewing);
      }),
      file: os.review.file.handler(async ({ input, errors }) => {
        const reviewing = await sessionOf(input.revisions, errors);
        const file = reviewing.files[input.file];
        if (file === undefined) {
          throw new ORPCError('BAD_REQUEST', { message: `file ${input.file} is out of range` });
        }
        return toFileDiff(reviewing, file);
      }),
      mark: os.review.mark.handler(async ({ input, errors }) =>
        change(await sessionOf(input.revisions, errors), input.file, (reviewing) =>
          reviewing.mark(input.file, input.first, input.last, input.reviewed),
        ),
      ),
      reset: os.review.reset.handler(async () => {
        const reviewing = await session();
        await reviewing.reset();
        return toReview(reviewing);
      }),
    },
    comments: {
      add: os.comments.add.handler(async ({ input, errors }) => {
        const reviewing = await sessionOf(input.revisions, errors);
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
      changes: os.comments.changes.handler(async function* ({ signal }) {
        for await (const _change of changes.subscribe('comments', { signal })) {
          yield {};
        }
      }),
    },
    source: {
      read: os.source.read.handler(({ input }) =>
        readSource(deps.local, input.revision, input.path, input.lines),
      ),
    },
  });

  return { router, reply };
};
