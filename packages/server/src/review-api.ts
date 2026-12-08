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
import { readSource, ReviewSession, TargetUnavailableError } from '@kaiko/application';
import { MainlineUnknownError } from '@kaiko/git';
import type { DisplayedFile, DisplayedHunk } from '@kaiko/lineage';
import { RowOutOfRangeError } from '@kaiko/review';
import { implement, ORPCError } from '@orpc/server';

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

const toComment = (comment: CommentView, files: readonly DisplayedFile[]): Comment => {
  const { location } = comment;
  const file = location.kind === 'current' ? files.findIndex((f) => f.path === location.path) : -1;
  return {
    id: comment.id,
    body: comment.body,
    state: comment.state,
    location:
      location.kind === 'current' && file !== -1
        ? { kind: 'current', file, firstRow: location.firstRow, lastRow: location.lastRow }
        : { kind: 'outdated' },
    origin: {
      path: comment.origin.path,
      oldLines: comment.origin.oldLines,
      newLines: comment.origin.newLines,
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

/** The API of one app server: one review at a time, of the repository the server was started in. */
export const createReviewApi = (deps: Dependencies) => {
  let current: ReviewSession | undefined;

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

  return os.router({
    review: {
      get: os.review.get.handler(async () => toReview(await session())),
      open: os.review.open.handler(async ({ input }) => toReview(await open(input.target))),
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
    },
    comments: {
      add: os.comments.add.handler(async ({ input }) => {
        const reviewing = await session();
        await reviewing.addComment(input.file, input.first, input.last, input.body);
        return toReview(reviewing);
      }),
      delete: os.comments.delete.handler(async ({ input }) => {
        const reviewing = await session();
        await reviewing.deleteComment(input.id);
        return toReview(reviewing);
      }),
      submit: os.comments.submit.handler(async ({ input }) => {
        const reviewing = await session();
        await reviewing.submitComments(input.mode);
        return toReview(reviewing);
      }),
      resend: os.comments.resend.handler(async ({ input }) => {
        const reviewing = await session();
        await reviewing.resendComment(input.id, input.mode);
        return toReview(reviewing);
      }),
    },
    source: {
      read: os.source.read.handler(({ input }) =>
        readSource(deps.local, input.revision, input.path, input.lines),
      ),
    },
  });
};
