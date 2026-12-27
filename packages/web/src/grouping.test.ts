import type { Group, Grouping } from '@stetline/api';
import { describe, expect, test } from 'vitest';

import { groupedEntries, ownRuns, placeKey, rowGroups } from './grouping';

const progress = { reviewed: 0, total: 1 };
const group = (title: string, files: number[]): Group => ({
  title,
  summary: '',
  files: files.map((file) => ({ file, progress })),
});

const grouping: Grouping = {
  groups: [group('Core', [2, 0]), group('Follow', [0, 1])],
  ungrouped: [
    { file: 1, progress },
    { file: 3, progress },
  ],
  ungroupedLines: 2,
  runs: [
    [
      { first: 1, last: 2, group: 0 },
      { first: 4, last: 4, group: null },
    ],
    [],
    [],
    [],
  ],
};

describe('groupedEntries', () => {
  test('REQ-WEB-GROUP: shows each group with the files it has lines in, a file in each place it has lines in, then the ungrouped and the rest', () => {
    const entries = groupedEntries(grouping, 5);
    expect([...entries.keys()]).toEqual([
      'g:0',
      'f:2:g0',
      'f:0:g0',
      'g:1',
      'f:0:g1',
      'f:1:g1',
      'u',
      'f:1:u',
      'f:3:u',
      'r',
      'f:4:r',
    ]);
    expect(entries.get('g:1')).toMatchObject({
      kind: 'group',
      group: { title: 'Follow' },
      index: 1,
    });
    expect(entries.get('f:0:g1')).toEqual({ kind: 'file', file: 0, place: 1 });
    expect(entries.get('f:3:u')).toEqual({ kind: 'file', file: 3, place: null });
    expect(entries.get('f:4:r')).toEqual({ kind: 'file', file: 4, place: 'rest' });
  });

  test('REQ-WEB-GROUP: leaves out a group without lines in the diff, the others keeping their numbers', () => {
    const some: Grouping = { ...grouping, groups: [group('Gone', []), group('Core', [0])] };
    expect([...groupedEntries(some, 1).keys()]).toEqual(['g:1', 'f:0:g1', 'u', 'f:1:u', 'f:3:u']);
  });

  test('has no ungrouped or rest header when there is nothing under it', () => {
    const all: Grouping = { ...grouping, ungrouped: [], ungroupedLines: 0 };
    expect([...groupedEntries(all, 3).keys()]).not.toContain('u');
    expect([...groupedEntries(all, 3).keys()]).not.toContain('r');
  });
});

describe('placeKey', () => {
  test('spells a group, the lines in no group and the rest apart', () => {
    expect([placeKey(0), placeKey(12), placeKey(null), placeKey('rest')]).toEqual([
      'g0',
      'g12',
      'u',
      'r',
    ]);
  });
});

describe('rowGroups', () => {
  test('gives each changed row of a file its group, or null when in none', () => {
    expect([...rowGroups(grouping, 0)]).toEqual([
      [1, 0],
      [2, 0],
      [4, null],
    ]);
    expect(rowGroups(grouping, 9).size).toBe(0);
  });
});

describe('ownRuns', () => {
  test('REQ-WEB-GROUP: splits rows into the runs a section keeps, leaving out the others', () => {
    const own = new Set([1, 2, 4, 6, 7]);
    expect(ownRuns(0, 8, (row) => own.has(row))).toEqual([
      { first: 1, last: 2 },
      { first: 4, last: 4 },
      { first: 6, last: 7 },
    ]);
    expect(ownRuns(3, 3, (row) => own.has(row))).toEqual([]);
  });
});
