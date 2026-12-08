import type { Comment, File, Hunk, Review, Target } from '@kaiko/api';
import { contract } from '@kaiko/api';
import type { CommentView, Dependencies } from '@kaiko/application';
import { readSource, ReviewSession, TargetUnavailableError } from '@kaiko/application';
import { MainlineUnknownError } from '@kaiko/git';
import type { DisplayedFile, DisplayedHunk } from '@kaiko/lineage';
import { implement, ORPCError } from '@orpc/server';

const DEFAULT_TARGET: Target = { kind: 'local', mode: 'mainline' };

const hunkHeader = (file: DisplayedFile, hunk: DisplayedHunk): string => {
  const rows = file.rows.slice(hunk.firstRow, hunk.firstRow + hunk.rowCount);
  const oldCount = rows.filter((row) => row.kind !== 'add').length;
  const newCount = rows.filter((row) => row.kind !== 'del').length;
  const section = hunk.section === '' ? '' : ` ${hunk.section}`;
  return `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@${section}`;
};

const toFile = (session: ReviewSession, file: DisplayedFile, index: number): File => ({
  path: file.path,
  oldPath: file.oldPath,
  newPath: file.newPath,
  status: file.status,
  binary: file.binary,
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
  progress: (({ reviewed, total }) => ({ reviewed, total }))(session.progress(index)),
});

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
  revisions: session.revisions,
  files: session.files.map((file, index) => toFile(session, file, index)),
  comments: session.comments.map((comment) => toComment(comment, session.files)),
  errors: session.errors,
  anchor: session.anchor ?? null,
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

  return os.router({
    review: {
      get: os.review.get.handler(async () => toReview(await session())),
      open: os.review.open.handler(async ({ input }) => toReview(await open(input.target))),
      refresh: os.review.refresh.handler(async () => {
        const reviewing = await session();
        await reviewing.refresh();
        return toReview(reviewing);
      }),
      click: os.review.click.handler(async ({ input }) => {
        const reviewing = await session();
        await reviewing.clickRow(input.file, input.row, { shift: input.shift });
        return toReview(reviewing);
      }),
      toggleHunk: os.review.toggleHunk.handler(async ({ input }) => {
        const reviewing = await session();
        await reviewing.toggleHunk(input.file, input.hunk);
        return toReview(reviewing);
      }),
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
