import type { Comment, Reply } from './comments';

// The messages sent to the agent session for a comment and for the reviewer's reply to it
// (REQ-APP-COMMENT-FORMAT): as little as Claude's own diff comments carry, the file, the lines,
// the code and the words, with the comment's ID to reply by.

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
 * REQ-APP-COMMENT-FORMAT, REQ-APP-COMMENT-MARKER): the marker, then where it is with its ID, the
 * excerpt with the sign of each line, and the comment.
 */
export const formatComment = (comment: Comment): string =>
  [
    marker('comment', comment, firstLine(comment.body)),
    `In ${where(comment)} (Kaiko comment ${comment.id}):`,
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
export const formatReply = (comment: Comment, reply: Reply): string =>
  [
    marker('reply', comment, firstLine(reply.body)),
    `Reply to Kaiko comment ${comment.id} in ${where(comment)}:`,
    comment.body
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n'),
    '',
    reply.body,
  ].join('\n');
