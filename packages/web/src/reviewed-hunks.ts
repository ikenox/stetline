import type { FileDiff } from '@stetline/api';

import type { RowRange } from './block';

/** A hunk whose changed lines are all reviewed. */
export type ReviewedHunk = {
  readonly hunk: number;
  /** Names the hunk in every version of the file, by the anchor of its first changed line. */
  readonly id: string;
};

/** Reviewed hunks shown next to each other, folded and opened as one (REQ-WEB-HUNK-COLLAPSE). */
export type ReviewedRun = readonly ReviewedHunk[];

/**
 * The runs of reviewed hunks of a file or, with `owns`, of its part under a group: there, only the
 * hunks with lines of the group are shown, and only those lines count. A hunk with an untrackable
 * line is in no run, as that line cannot be reviewed; nor is one with rows in `kept`, those of a
 * comment being written.
 */
export const reviewedRuns = (
  diff: FileDiff,
  isReviewed: (row: number) => boolean,
  owns: ((row: number) => boolean) | undefined,
  kept: RowRange | undefined,
): readonly ReviewedRun[] => {
  const runs: ReviewedHunk[][] = [];
  let run: ReviewedHunk[] | undefined;
  diff.hunks.forEach(({ firstRow, rowCount }, hunk) => {
    const end = firstRow + rowCount;
    let id: string | undefined;
    let reviewed = kept === undefined || kept.last < firstRow || kept.first >= end;
    for (let index = firstRow; index < end; index++) {
      const row = diff.rows[index];
      if (row === undefined || row.kind === 'context') {
        continue;
      }
      if (!row.trackable) {
        reviewed = false;
      }
      if (owns === undefined || owns(index)) {
        id ??= row.anchor ?? `#${index}`;
        reviewed &&= isReviewed(index);
      }
    }
    if (id === undefined) {
      // Not shown under the group: the hunks around it are next to each other.
      return;
    }
    if (!reviewed) {
      run = undefined;
      return;
    }
    if (run === undefined) {
      run = [];
      runs.push(run);
    }
    run.push({ hunk, id });
  });
  return runs;
};

/** Whether two results of `reviewedRuns` are the same runs of the same hunks. */
export const sameRuns = (a: readonly ReviewedRun[], b: readonly ReviewedRun[]): boolean =>
  a.length === b.length &&
  a.every((run, index) => {
    const other = b[index];
    return (
      run.length === other?.length &&
      run.every(({ hunk, id }, at) => hunk === other[at]?.hunk && id === other[at].id)
    );
  });
