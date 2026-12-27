import type { DisplayedFile, ReviewKey } from '@stetline/lineage';

import { resolveItem } from './items';

/** The agent asked to mark something the displayed diff does not have. */
export class MarkError extends Error {
  override readonly name = 'MarkError';
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(problems.join('\n'));
    this.problems = problems;
  }
}

/**
 * The review keys of the changed lines the agent names to mark, each item as in a grouping
 * (REQ-APP-MARK-AGENT). Throws a `MarkError` naming every problem, so that either all of the lines
 * are marked or none.
 */
export const resolveMarked = (
  items: readonly string[],
  files: readonly DisplayedFile[],
): ReadonlySet<ReviewKey> => {
  const problems: string[] = [];
  const keys = items.flatMap((item) => resolveItem(item, files, problems)?.keys ?? []);
  if (problems.length > 0) {
    throw new MarkError([...new Set(problems)]);
  }
  return new Set(keys);
};
