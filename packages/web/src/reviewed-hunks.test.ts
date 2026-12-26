import type { FileDiff, Row } from '@stetline/api';
import { describe, expect, test } from 'vitest';

import { reviewedRuns, sameRuns } from './reviewed-hunks';

/**
 * A diff from its hunks' lines: `+` adds, `?` adds a line that cannot be tracked, and anything else
 * is unchanged. The anchor of a line is its text.
 */
const diffOf = (...hunks: string[][]): FileDiff => {
  let firstRow = 0;
  return {
    hunks: hunks.map((lines) => {
      const hunk = { header: '@@', firstRow, rowCount: lines.length };
      firstRow += lines.length;
      return hunk;
    }),
    rows: hunks.flat().map((line): Row => {
      const trackable = !line.startsWith('?');
      const kind = /^[+?]/.test(line) ? 'add' : 'context';
      return {
        kind,
        text: line,
        oldLine: null,
        newLine: null,
        checkable: kind !== 'context',
        reviewed: false,
        trackable,
        anchor: trackable ? line : null,
      };
    }),
  };
};

/** The hunks of each run. */
const hunksOf = (...args: Parameters<typeof reviewedRuns>) =>
  reviewedRuns(...args).map((run) => run.map(({ hunk }) => hunk));

const among =
  (...rows: number[]) =>
  (row: number) =>
    rows.includes(row);

describe('reviewedRuns', () => {
  // Rows: a 0, +b 1 | +c 2, d 3 | +e 4, +f 5 | +g 6
  const diff = diffOf(['a', '+b'], ['+c', 'd'], ['+e', '+f'], ['+g']);

  test('REQ-WEB-HUNK-COLLAPSE: joins reviewed hunks next to each other, apart from the others', () => {
    expect(hunksOf(diff, among(), undefined, undefined)).toEqual([]);
    expect(hunksOf(diff, among(1, 2, 6), undefined, undefined)).toEqual([[0, 1], [3]]);
    expect(hunksOf(diff, among(1, 2, 4, 5, 6), undefined, undefined)).toEqual([[0, 1, 2, 3]]);
  });

  test('REQ-WEB-HUNK-COLLAPSE: leaves a hunk reviewed in part', () => {
    expect(hunksOf(diff, among(4), undefined, undefined)).toEqual([]);
  });

  test('names a hunk by its first changed line', () => {
    expect(reviewedRuns(diff, among(1), undefined, undefined)).toEqual([[{ hunk: 0, id: '+b' }]]);
  });

  test('REQ-WEB-HUNK-COLLAPSE: leaves a hunk with an untrackable line', () => {
    const mixed = diffOf(['+a'], ['+b', '?c'], ['+d']);
    expect(hunksOf(mixed, () => true, undefined, undefined)).toEqual([[0], [2]]);
  });

  test('REQ-WEB-HUNK-COLLAPSE: leaves the hunks of a comment being written', () => {
    const all = () => true;
    expect(hunksOf(diff, all, undefined, { first: 3, last: 3 })).toEqual([[0], [2, 3]]);
    expect(hunksOf(diff, all, undefined, { first: 1, last: 4 })).toEqual([[3]]);
  });

  test('REQ-WEB-HUNK-COLLAPSE: counts only the lines of the group, and skips the hunks without one', () => {
    expect(hunksOf(diff, among(1, 5), among(1, 5), undefined)).toEqual([[0, 2]]);
    expect(reviewedRuns(diff, among(5), among(5), undefined)).toEqual([[{ hunk: 2, id: '+f' }]]);
  });
});

describe('sameRuns', () => {
  const a = { hunk: 0, id: 'a' };
  const b = { hunk: 1, id: 'b' };

  test('tells runs apart by how they are divided, their hunks and their names', () => {
    expect(sameRuns([], [])).toBe(true);
    expect(sameRuns([[a, b]], [[{ ...a }, { ...b }]])).toBe(true);
    expect(sameRuns([[a, b]], [[a], [b]])).toBe(false);
    expect(sameRuns([[a]], [[a, b]])).toBe(false);
    expect(sameRuns([[a]], [[{ ...a, hunk: 2 }]])).toBe(false);
    expect(sameRuns([[a]], [[{ ...a, id: 'z' }]])).toBe(false);
  });
});
