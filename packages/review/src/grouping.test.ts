import type { DisplayedFile, Row } from '@stetline/lineage';
import { describe, expect, test } from 'vitest';

import type { GroupInput } from './grouping';
import {
  formatRun,
  listRuns,
  groupOfKeys,
  GroupingError,
  groupProgress,
  placeRows,
  resolveGrouping,
  ungroupedRuns,
} from './grouping';

const row = (
  kind: Row['kind'],
  key: string | null,
  oldLine: number | null,
  newLine: number | null,
): Row => ({
  kind,
  text: `${kind}:${key}`,
  oldLine,
  newLine,
  key: kind === 'context' ? null : key,
  anchor: key,
  trackable: key !== null,
});

const makeFile = (path: string, rows: Row[], status: DisplayedFile['status'] = 'modified') => ({
  oldPath: status === 'added' ? null : path,
  newPath: status === 'deleted' ? null : path,
  path,
  status,
  binary: false,
  modeChange: null,
  oldBlob: null,
  newBlob: null,
  hunks: [{ oldStart: 1, newStart: 1, section: '', firstRow: 0, rowCount: rows.length }],
  rows,
});

// a.ts: 1 unchanged, 2 replaced, 3 unchanged, 4-5 added, 6 unchanged
const a = makeFile('src/a.ts', [
  row('context', 'c1', 1, 1),
  row('del', 'd2', 2, null),
  row('add', 'a2', null, 2),
  row('context', 'c3', 3, 3),
  row('add', 'a4', null, 4),
  row('add', 'a5', null, 5),
  row('context', 'c6', 4, 6),
]);
const b = makeFile('src/b.ts', [row('add', 'b1', null, 1), row('add', null, null, 2)], 'added');
const gone = makeFile('src/gone.ts', [row('del', 'g1', 1, null)], 'deleted');
const files = [a, b, gone];

const leaf = (title: string, items: string[]): GroupInput => ({ title, summary: '', items });

describe('resolveGrouping', () => {
  test('REQ-APP-GROUP-RESOLVE: a file names its changed lines, a range those of its new-side lines and the removed lines between', () => {
    const grouping = resolveGrouping(
      [
        { title: 'Core', summary: 'why', items: ['src/a.ts:2-3'] },
        leaf('Rest', ['src/a.ts:4', 'src/gone.ts']),
        leaf('New', ['src/b.ts']),
      ],
      files,
    );
    expect(grouping.groups.map((group) => group.items)).toEqual([
      // The line removed in its place is shown before it, and goes with it.
      [{ path: 'src/a.ts', keys: ['d2', 'a2'] }],
      [
        { path: 'src/a.ts', keys: ['a4'] },
        { path: 'src/gone.ts', keys: ['g1'] },
      ],
      // An untrackable line has no key: it joins no group.
      [{ path: 'src/b.ts', keys: ['b1'] }],
    ]);
    expect(grouping.groups[0]?.summary).toBe('why');
  });

  test('REQ-APP-GROUP-RESOLVE: a range takes the removed lines inside it and right before it', () => {
    const grouping = resolveGrouping([leaf('All', ['src/a.ts:2'])], files);
    expect(grouping.groups[0]?.items).toEqual([{ path: 'src/a.ts', keys: ['d2', 'a2'] }]);
  });

  test('REQ-APP-GROUP-RESOLVE: a range that ends the file takes the removed lines after it', () => {
    const tail = makeFile('t.ts', [
      row('context', 'c1', 1, 1),
      row('add', 'a2', null, 2),
      row('context', 'c3', 2, 3),
      row('del', 'd3', 3, null),
      row('del', 'd4', 4, null),
    ]);
    const grouping = resolveGrouping([leaf('Tail', ['t.ts:1-3'])], [tail]);
    expect(grouping.groups[0]?.items).toEqual([{ path: 't.ts', keys: ['a2', 'd3', 'd4'] }]);
  });

  test('REQ-APP-GROUP-RESOLVE: a path is the file that has it now before the one that had it', () => {
    const movedAway = { ...makeFile('a.ts', [row('add', 'x', null, 1)]), oldPath: 'b.ts' };
    const movedIn = { ...makeFile('b.ts', [row('add', 'y', null, 1)]), oldPath: 'c.ts' };
    const grouping = resolveGrouping([leaf('B', ['b.ts:1'])], [movedAway, movedIn]);
    expect(grouping.groups[0]?.items).toEqual([{ path: 'b.ts', keys: ['y'] }]);
  });

  test('REQ-APP-GROUP-RESOLVE: an item whose changed lines are all untrackable is refused', () => {
    expect(() => resolveGrouping([leaf('B', ['src/b.ts:2'])], files)).toThrow('cannot be tracked');
  });

  test('REQ-APP-GROUP-RESOLVE: a path with a colon is a path when the diff has it', () => {
    const odd = makeFile('a:1', [row('add', 'x', null, 1)], 'added');
    const grouping = resolveGrouping([leaf('Odd', ['a:1'])], [odd]);
    expect(grouping.groups[0]?.items).toEqual([{ path: 'a:1', keys: ['x'] }]);
  });

  test('REQ-APP-GROUP-RESOLVE: names every problem and takes nothing', () => {
    const problems = (() => {
      try {
        resolveGrouping(
          [
            leaf('One', ['src/a.ts', 'missing.ts', 'src/a.ts:1', 'src/a.ts:5-4']),
            leaf('Two', ['src/a.ts:4-5', 'src/gone.ts:1']),
            leaf('Empty', []),
          ],
          files,
        );
      } catch (error) {
        return error instanceof GroupingError ? error.problems : [];
      }
      return [];
    })();
    expect(problems).toEqual([
      'missing.ts: missing.ts is not a changed file of the diff.',
      'src/a.ts:1: the lines hold no changed line of the diff (name a removed file by its path alone).',
      'src/a.ts:5-4: lines 5-4 are not a range.',
      'src/gone.ts:1: the lines hold no changed line of the diff (name a removed file by its path alone).',
      'Empty: the group is empty.',
      'src/a.ts: a changed line is in both "One" and "Two".',
    ]);
  });

  test('REQ-APP-GROUP-RESOLVE: a grouping without groups is refused', () => {
    expect(() => resolveGrouping([], files)).toThrow(GroupingError);
  });

  test('REQ-APP-GROUP-RESOLVE: a line named twice in one group is refused', () => {
    expect(() => resolveGrouping([leaf('One', ['src/a.ts', 'src/a.ts:2'])], files)).toThrow(
      'named twice',
    );
  });
});

describe('placeRows', () => {
  test('REQ-APP-GROUP-TRACK: a changed line is in the group that holds its key, any other is ungrouped', () => {
    const grouping = resolveGrouping(
      [leaf('Core', ['src/a.ts:2']), leaf('B', ['src/b.ts'])],
      files,
    );
    const groupOf = groupOfKeys(grouping);
    expect(placeRows(groupOf, a)).toEqual([undefined, 0, 0, undefined, null, null, undefined]);
    expect(placeRows(groupOf, b)).toEqual([1, null]);
  });

  test('REQ-APP-GROUP-TRACK: a line written later between lines of a group is ungrouped', () => {
    const grouping = resolveGrouping([leaf('All', ['src/a.ts'])], files);
    const later = makeFile('src/a.ts', [
      row('add', 'a4', null, 4),
      row('add', 'new', null, 5),
      row('add', 'a5', null, 6),
    ]);
    expect(placeRows(groupOfKeys(grouping), later)).toEqual([0, null, 0]);
  });
});

describe('groupProgress', () => {
  test('counts the reviewed and trackable changed lines of each group in a file', () => {
    const grouping = resolveGrouping(
      [leaf('One', ['src/a.ts:1-2']), leaf('Two', ['src/a.ts:4-5'])],
      files,
    );
    const progress = groupProgress(groupOfKeys(grouping), new Set(['a2', 'a4']), a);
    expect([...progress]).toEqual([
      [0, { reviewed: 1, total: 2 }],
      [1, { reviewed: 1, total: 2 }],
    ]);
  });
});

describe('ungroupedRuns', () => {
  test('REQ-APP-GROUP-RESOLVE: lists the runs of trackable changed lines no group holds', () => {
    const grouping = resolveGrouping([leaf('Core', ['src/a.ts:2'])], files);
    expect(ungroupedRuns(grouping, files).map(formatRun)).toEqual([
      'src/a.ts:4-5',
      // The untrackable line of b.ts is left out: it cannot be grouped.
      'src/b.ts:1',
      'src/gone.ts (removed old lines 1)',
    ]);
  });

  test('REQ-APP-GROUP-REQUEST: names a run that only removes lines by the line a range takes it with', () => {
    const middle = makeFile('m.ts', [
      row('context', 'c1', 1, 1),
      row('del', 'd2', 2, null),
      row('del', 'd3', 3, null),
      row('context', 'c4', 4, 2),
      row('del', 'd5', 5, null),
    ]);
    expect(ungroupedRuns(null, [middle]).map(formatRun)).toEqual([
      'm.ts:2 (removed old lines 2-3, shown before line 2)',
      'm.ts:2 (removed old lines 5, shown after line 2, the last)',
    ]);
  });

  test('without a grouping, every changed line is ungrouped', () => {
    expect(ungroupedRuns(null, [gone]).map(formatRun)).toEqual([
      'src/gone.ts (removed old lines 1)',
    ]);
  });
});

describe('listRuns', () => {
  test('lists at most 50 runs and counts the rest', () => {
    const runs = Array.from({ length: 52 }, (_, index) => ({
      path: 'a.ts',
      newLines: [index + 1, index + 1] as const,
      oldLines: null,
      shown: null,
    }));
    const listed = listRuns(runs);
    expect(listed).toHaveLength(51);
    expect(listed.at(-2)).toBe('- a.ts:50');
    expect(listed.at(-1)).toBe('- and 2 more');
  });
});
