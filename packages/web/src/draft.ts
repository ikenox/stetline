import type { FileSummary, Row } from '@stetline/api';

import type { RowRange } from './block';

/**
 * A file's identity across loads of the review (REQ-WEB-FOLLOW): its paths before and after. A
 * file's version changes with its diff, and its index with the files before it; its paths do not.
 */
export const fileKey = (file: Pick<FileSummary, 'oldPath' | 'newPath'>): string =>
  JSON.stringify([file.oldPath, file.newPath]);

/**
 * A comment being written (REQ-WEB-COMMENT), not sent yet. The rows it is on are held as they were
 * chosen, by position in the version of the file they were chosen in, and by the lines' anchors,
 * which find the same lines in another version (REQ-WEB-FOLLOW).
 */
export type Draft = {
  /** The file, by `fileKey`. */
  readonly file: string;
  /** The version of the file the rows were chosen in. */
  readonly version: string;
  readonly first: number;
  readonly last: number;
  /** The anchors of rows `first ..= last`. */
  readonly anchors: readonly (string | null)[];
  readonly body: string;
};

/** A draft on rows `first ..= last` of a version of a file, keeping `body`. */
export const draftOn = (
  file: string,
  version: string,
  rows: readonly Row[],
  range: RowRange,
  body: string,
): Draft => ({
  file,
  version,
  first: range.first,
  last: range.last,
  anchors: rows.slice(range.first, range.last + 1).map((row) => row.anchor),
  body,
});

/**
 * Where a draft's rows are in a version of its file: the same positions in the version they were
 * chosen in; in another, the rows with its anchors, one after another, as a comment is placed
 * (REQ-APP-COMMENT-ANCHOR). `undefined` when they are not there: a line was rewritten, or one was
 * untrackable and has no anchor to be found by.
 */
export const placeDraft = (
  draft: Draft,
  version: string,
  rows: readonly Row[],
): RowRange | undefined => {
  if (version === draft.version) {
    return { first: draft.first, last: draft.last };
  }
  const [first] = draft.anchors;
  if (first === undefined || first === null || draft.anchors.includes(null)) {
    return undefined;
  }
  const start = rows.findIndex((row) => row.anchor === first);
  if (start === -1) {
    return undefined;
  }
  const found = draft.anchors.every((anchor, offset) => rows[start + offset]?.anchor === anchor);
  return found ? { first: start, last: start + draft.anchors.length - 1 } : undefined;
};
