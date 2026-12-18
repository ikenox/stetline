import type { DisplayedFile, Row } from '@kaiko/lineage';

/** Who wrote a reply: the reviewer in the Web UI, or the agent the comments were sent to. */
export type ReplyAuthor = 'user' | 'agent';

export type Reply = {
  readonly author: ReplyAuthor;
  readonly body: string;
  /** When it was written, in milliseconds since the epoch. */
  readonly at: number;
};

/** Where a comment was written, kept for showing outdated comments and for the feedback message. */
export type CommentOrigin = {
  readonly path: string;
  readonly oldLines: readonly [number, number] | null;
  readonly newLines: readonly [number, number] | null;
  readonly excerpt: readonly { readonly kind: Row['kind']; readonly text: string }[];
  /** The displayed new-side state, e.g. a commit SHA or a working tree snapshot. */
  readonly state: string;
  /**
   * The branch checked out in the working tree, or null on a detached HEAD. A comment without it
   * belongs to every branch of its working tree.
   */
  readonly branch?: string | null;
};

/** A comment and the replies to it: a thread, which only the reviewer resolves. */
export type Comment = {
  readonly id: string;
  /**
   * Anchors of the rows of the range (REQ-APP-COMMENT-ANCHOR). `null` stands for an untrackable row,
   * which can never be located again.
   */
  readonly anchors: readonly (string | null)[];
  readonly body: string;
  readonly origin: CommentOrigin;
  readonly resolved: boolean;
  /** In the order they were written. */
  readonly replies: readonly Reply[];
  /**
   * When the last of the agent's replies the reviewer has read was written, or 0 when none was
   * read (REQ-APP-COMMENT-READ).
   */
  readonly readUpTo: number;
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

/** Builds a comment on rows `first ..= last` of a file (REQ-APP-COMMENT-RANGE). */
export const createComment = (params: {
  readonly id: string;
  readonly file: DisplayedFile;
  readonly first: number;
  readonly last: number;
  readonly body: string;
  readonly state: string;
  readonly branch: string | null;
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
    resolved: false,
    replies: [],
    readUpTo: 0,
    origin: {
      path: file.path,
      oldLines: lineSpan(rows.map((row) => row.oldLine)),
      newLines: lineSpan(rows.map((row) => row.newLine)),
      excerpt: rows.map((row) => ({ kind: row.kind, text: row.text })),
      state: params.state,
      branch: params.branch,
    },
  };
};

/**
 * Whether a comment belongs to the branch checked out in its working tree (null: a detached HEAD),
 * so that comments on other branches of the same working tree are not shown (REQ-APP-COMMENT-BRANCH).
 */
export const isOnBranch = (comment: Comment, branch: string | null): boolean =>
  comment.origin.branch === undefined || comment.origin.branch === branch;

/** When the last of the agent's replies to a comment was written, or 0 when it has none. */
export const lastAgentReplyAt = (comment: Pick<Comment, 'replies'>): number =>
  Math.max(
    0,
    ...comment.replies.filter((reply) => reply.author === 'agent').map((reply) => reply.at),
  );

/**
 * Whether the agent replied to a comment after what the reviewer has read (REQ-APP-COMMENT-READ).
 * A reply of the reviewer's reads the agent's replies before it.
 */
export const isUnread = (comment: Pick<Comment, 'replies' | 'readUpTo'>): boolean => {
  const read = Math.max(
    comment.readUpTo,
    ...comment.replies.filter((reply) => reply.author === 'user').map((reply) => reply.at),
  );
  return comment.replies.some((reply) => reply.author === 'agent' && reply.at > read);
};

const lineSpan = (lines: readonly (number | null)[]): readonly [number, number] | null => {
  const present = lines.filter((line): line is number => line !== null);
  const first = present[0];
  const last = present.at(-1);
  return first === undefined || last === undefined ? null : [first, last];
};

/**
 * Finds a comment in the displayed files. It is current while every row of its range is still
 * displayed, consecutively, in one file; otherwise it is outdated (REQ-APP-COMMENT-OUTDATED).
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
