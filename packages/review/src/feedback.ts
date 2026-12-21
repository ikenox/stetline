import type { Comment, Reply } from './comments';
import type { Grouping, UngroupedRun } from './grouping';
import { formatRun } from './grouping';

// The messages sent to the agent session for a comment and for the reviewer's reply to it
// (REQ-APP-COMMENT-FORMAT): as little as Claude's own diff comments carry, the file, the lines,
// the code and the words, with the comment's ID to reply by; and where the target is, only when it
// is not the working tree the session works in.

/** Where the target is, when it is not the session's own working tree. */
export type Elsewhere =
  | {
      readonly kind: 'worktree';
      /** The root of the working tree. */
      readonly worktree: string;
      /** The branch checked out in it, or null when HEAD is detached. */
      readonly branch: string | null;
    }
  | {
      readonly kind: 'branch';
      readonly branch: string;
      /** The tip of the branch. */
      readonly commit: string;
      /** The root of the working tree the repository was opened from; null when it is the session's. */
      readonly repository: string | null;
    };

/** `, in the working tree /w on branch b` or `, on branch b at abc1234`, or nothing. */
const elsewhereOf = (place: Elsewhere | undefined): string => {
  if (place === undefined) {
    return '';
  }
  if (place.kind === 'worktree') {
    const head = place.branch === null ? 'at a detached HEAD' : `on branch ${place.branch}`;
    return `, in the working tree ${place.worktree} ${head}`;
  }
  const repository = place.repository === null ? '' : ` of the repository ${place.repository}`;
  return `, on branch ${place.branch} at ${place.commit.slice(0, 12)}${repository}`;
};

const MARKERS = { context: ' ', add: '+', del: '-' } as const;

const span = ([first, last]: readonly [number, number]): string =>
  first === last ? `line ${first}` : `lines ${first}-${last}`;

/**
 * Where the comment is, e.g. `` `src/a.ts` at lines 2-3 ``: the new side's lines, or the old
 * side's for lines that were removed.
 */
const where = ({ origin }: Comment): string => {
  const lines =
    origin.newLines !== null
      ? span(origin.newLines)
      : origin.oldLines !== null
        ? `removed ${span(origin.oldLines)}`
        : null;
  return lines === null ? `\`${origin.path}\`` : `\`${origin.path}\` at ${lines}`;
};

/** The first line of what the reviewer wrote that is not blank. */
const firstLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '') ?? '';

/**
 * The line that tells an adapter what the message is about, so that it can draw the message
 * without reading its prose (REQ-APP-COMMENT-MARKER): JSON in an HTML comment, first in the
 * message. The line after it says what the message is; then comes what the reviewer wrote.
 * A `<` or `>` in the JSON is escaped, so the comment cannot close early.
 */
const marker = (kind: 'comment' | 'reply', comment: Comment, summary: string): string => {
  const { path, newLines, oldLines } = comment.origin;
  const json = JSON.stringify({ kind, id: comment.id, path, newLines, oldLines, summary })
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e');
  return `<!-- kaiko-feedback ${json} -->`;
};

/**
 * Formats a review comment as the message sent for it (REQ-APP-COMMENT-SEND,
 * REQ-APP-COMMENT-FORMAT, REQ-APP-COMMENT-MARKER): the marker, then where it is with its ID (and
 * the target's `place` when it is not the session's working tree), the excerpt with the sign of
 * each line, and the comment.
 */
export const formatComment = (comment: Comment, place?: Elsewhere): string =>
  [
    marker('comment', comment, firstLine(comment.body)),
    `In ${where(comment)} (Kaiko comment ${comment.id})${elsewhereOf(place)}:`,
    '```diff',
    comment.origin.excerpt.map((line) => `${MARKERS[line.kind]}${line.text}`).join('\n'),
    '```',
    comment.body,
  ].join('\n');

/**
 * Formats the reviewer's reply to a comment as the message sent for it (REQ-APP-COMMENT-THREAD,
 * REQ-APP-COMMENT-MARKER): the marker, then which comment it continues and where that is, the
 * comment quoted, and the reply.
 */
export const formatReply = (comment: Comment, reply: Reply, place?: Elsewhere): string =>
  [
    marker('reply', comment, firstLine(reply.body)),
    `Reply to Kaiko comment ${comment.id} in ${where(comment)}${elsewhereOf(place)}:`,
    comment.body
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n'),
    '',
    reply.body,
  ].join('\n');

/** The most ungrouped runs a request names; the rest are counted. */
const MAX_RUNS = 50;

/**
 * Formats the reviewer's request to group the changes (REQ-APP-GROUP-REQUEST): where the target
 * is when it is not the session's working tree, and, when a grouping was posted, the changed lines
 * that no group holds now. How to group is the tool's to say, not the message's.
 */
export const formatGroupRequest = (
  grouping: Grouping | null,
  ungrouped: readonly UngroupedRun[],
  place?: Elsewhere,
): string => {
  const ask =
    grouping === null
      ? `The reviewer asks you to group the changes under review in Kaiko${elsewhereOf(place)} with kaiko_group.`
      : `The reviewer asks you to post the grouping of the changes under review in Kaiko${elsewhereOf(place)} again with kaiko_group.`;
  if (grouping === null || ungrouped.length === 0) {
    return ask;
  }
  const shown = ungrouped.slice(0, MAX_RUNS).map((run) => `- ${formatRun(run)}`);
  const more = ungrouped.length - shown.length;
  return [
    ask,
    'These changed lines are in no group now:',
    ...shown,
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join('\n');
};
