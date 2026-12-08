import type { Comment } from './comments';

/** A human-readable description of the reviewed target, e.g. a pull request or the working tree. */
export type TargetDescription = {
  readonly label: string;
  /** The root of the working tree the target was reviewed in. */
  readonly worktree: string;
  /** The branch checked out in that working tree, or null when HEAD is detached. */
  readonly branch: string | null;
};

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

/**
 * Formats review comments as one feedback message (REQ-APP-COMMENT-BATCH, REQ-APP-COMMENT-FORMAT): for
 * the working tree and its branch, then for each comment, the file, the line ranges on both sides, the sign of the lines, an excerpt, the
 * reviewed state and the comment itself.
 */
export const formatFeedback = (target: TargetDescription, comments: readonly Comment[]): string => {
  const sections = comments.map((comment, index) => {
    const { origin } = comment;
    const lines = [
      origin.newLines === null ? null : `new ${span(origin.newLines)}`,
      origin.oldLines === null ? null : `old ${span(origin.oldLines)}`,
    ]
      .filter((part): part is string => part !== null)
      .join(', ');
    const excerpt = origin.excerpt.map((line) => `${MARKERS[line.kind]}${line.text}`).join('\n');
    return [
      `## ${index + 1}. ${origin.path} (${lines})`,
      '',
      `Reviewed state: ${describeState(origin.state)}`,
      '',
      '```diff',
      excerpt,
      '```',
      '',
      comment.body,
    ].join('\n');
  });
  return [
    `Review comments on ${target.label}, in the working tree ${target.worktree} (${
      target.branch === null ? 'detached HEAD' : `branch ${target.branch}`
    }). Please address each of them.`,
    '',
    sections.join('\n\n'),
  ].join('\n');
};
