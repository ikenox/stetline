import type { DisplayedFile, Row } from '../lineage/display';

export type CommentState = 'draft' | 'sent';

/** Where a comment was written, kept for showing outdated comments and for the feedback message. */
export type CommentOrigin = {
  readonly path: string;
  readonly oldLines: readonly [number, number] | null;
  readonly newLines: readonly [number, number] | null;
  readonly excerpt: readonly { readonly kind: Row['kind']; readonly text: string }[];
  /** The displayed new-side state, e.g. a commit SHA or a working tree snapshot. */
  readonly state: string;
};

export type Comment = {
  readonly id: string;
  /**
   * Anchors of the rows of the range (REQ-CORE-COMMENT-ANCHOR). `null` stands for an untrackable row,
   * which can never be located again.
   */
  readonly anchors: readonly (string | null)[];
  readonly body: string;
  readonly state: CommentState;
  readonly origin: CommentOrigin;
};

export type CommentLocation =
  | {
      readonly kind: 'current';
      readonly path: string;
      readonly firstRow: number;
      readonly lastRow: number;
    }
  | { readonly kind: 'outdated' };

export class InvalidRangeError extends Error {
  override readonly name = 'InvalidRangeError';
}

/** Builds a comment on rows `first ..= last` of a file (REQ-CORE-COMMENT-RANGE). */
export const createComment = (params: {
  readonly id: string;
  readonly file: DisplayedFile;
  readonly first: number;
  readonly last: number;
  readonly body: string;
  readonly state: string;
}): Comment => {
  const { file, first, last } = params;
  if (first > last || first < 0 || last >= file.rows.length) {
    throw new InvalidRangeError(`invalid row range ${first}..${last} for ${file.path}`);
  }
  const rows = file.rows.slice(first, last + 1);
  return {
    id: params.id,
    anchors: rows.map((row) => row.anchor),
    body: params.body,
    state: 'draft',
    origin: {
      path: file.path,
      oldLines: lineSpan(rows.map((row) => row.oldLine)),
      newLines: lineSpan(rows.map((row) => row.newLine)),
      excerpt: rows.map((row) => ({ kind: row.kind, text: row.text })),
      state: params.state,
    },
  };
};

const lineSpan = (lines: readonly (number | null)[]): readonly [number, number] | null => {
  const present = lines.filter((line): line is number => line !== null);
  const first = present[0];
  const last = present.at(-1);
  return first === undefined || last === undefined ? null : [first, last];
};

/**
 * Finds a comment in the displayed files. It is current while every row of its range is still
 * displayed, consecutively, in one file; otherwise it is outdated (REQ-CORE-COMMENT-OUTDATED).
 */
export const locateComment = (
  comment: Comment,
  files: readonly DisplayedFile[],
): CommentLocation => {
  const [firstAnchor] = comment.anchors;
  if (firstAnchor === undefined || comment.anchors.some((anchor) => anchor === null)) {
    return { kind: 'outdated' };
  }
  for (const file of files) {
    const start = file.rows.findIndex((row) => row.anchor === firstAnchor);
    if (start === -1) {
      continue;
    }
    const matches = comment.anchors.every(
      (anchor, offset) => file.rows[start + offset]?.anchor === anchor,
    );
    if (matches) {
      return {
        kind: 'current',
        path: file.path,
        firstRow: start,
        lastRow: start + comment.anchors.length - 1,
      };
    }
  }
  return { kind: 'outdated' };
};
