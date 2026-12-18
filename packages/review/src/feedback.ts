import type { Comment, Reply } from './comments';

/** A human-readable description of the reviewed target, e.g. a branch or the working tree. */
export type TargetDescription = {
  readonly label: string;
  /** Where the target is: a working tree and its branch, or a branch of a repository. */
  readonly place:
    | {
        readonly kind: 'worktree';
        /** The root of the working tree. */
        readonly worktree: string;
        /** The branch checked out in that working tree, or null when HEAD is detached. */
        readonly branch: string | null;
      }
    | {
        readonly kind: 'branch';
        /** The root of the working tree the repository was opened from. */
        readonly repository: string;
        readonly branch: string;
      };
};

/** The MCP tool an agent replies to a comment with (REQ-MCP-REPLY). */
const REPLY_TOOL = 'kaiko_reply';

const MARKERS = { context: ' ', add: '+', del: '-' } as const;

const span = (lines: readonly [number, number] | null): string | null => {
  if (lines === null) {
    return null;
  }
  const [first, last] = lines;
  return first === last ? `L${first}` : `L${first}-L${last}`;
};

const describeState = (state: string): string =>
  state.startsWith('snapshot:') ? 'the working tree (uncommitted changes)' : `commit ${state}`;

const describePlace = ({ place }: TargetDescription): string =>
  place.kind === 'branch'
    ? `in the repository ${place.repository} (branch ${place.branch})`
    : `in the working tree ${place.worktree} (${
        place.branch === null ? 'detached HEAD' : `branch ${place.branch}`
      })`;

/** The file and the line ranges on both sides, e.g. `src/a.ts (new L2, old L2-L3)`. */
const place = (comment: Comment): string => {
  const { origin } = comment;
  const lines = [
    origin.newLines === null ? null : `new ${span(origin.newLines)}`,
    origin.oldLines === null ? null : `old ${span(origin.oldLines)}`,
  ]
    .filter((part): part is string => part !== null)
    .join(', ');
  return `${origin.path} (${lines})`;
};

const howToReply = (comment: Comment): string =>
  `When you have addressed it, or to answer it, reply with the ${REPLY_TOOL} tool (comment_id "${comment.id}"). Only the reviewer resolves it.`;

/** The first line of what the reviewer wrote that is not blank. */
const firstLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '') ?? '';

/**
 * The line that tells an adapter what the message is about, so that it can draw the message
 * without reading its prose (REQ-APP-COMMENT-MARKER): JSON in an HTML comment, right before the
 * heading of the file. What follows the heading is what the reviewer wrote, with the excerpt.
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
 * REQ-APP-COMMENT-FORMAT, REQ-APP-COMMENT-MARKER): its ID and how to reply, where the target is
 * (the working tree or the repository) and its branch, the reviewed state, then the marker, the
 * file with the line ranges on both sides, an excerpt with the sign of the lines, and the comment
 * itself.
 */
export const formatComment = (target: TargetDescription, comment: Comment): string =>
  [
    `Review comment ${comment.id} on ${target.label}, ${describePlace(target)}. Please address it. ${howToReply(comment)}`,
    '',
    `Reviewed state: ${describeState(comment.origin.state)}`,
    '',
    marker('comment', comment, firstLine(comment.body)),
    `## ${place(comment)}`,
    '',
    '```diff',
    comment.origin.excerpt.map((line) => `${MARKERS[line.kind]}${line.text}`).join('\n'),
    '```',
    '',
    comment.body,
  ].join('\n');

/**
 * Formats the reviewer's reply to a comment as the message sent for it (REQ-APP-COMMENT-THREAD,
 * REQ-APP-COMMENT-MARKER): which comment it continues and how to reply, then the marker, where
 * that comment is, its body, and the reply.
 */
export const formatReply = (target: TargetDescription, comment: Comment, reply: Reply): string =>
  [
    `A reply to review comment ${comment.id} on ${target.label}, ${describePlace(target)}. ${howToReply(comment)}`,
    '',
    marker('reply', comment, firstLine(reply.body)),
    `## ${place(comment)}`,
    '',
    comment.body
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n'),
    '',
    reply.body,
  ].join('\n');
