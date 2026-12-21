import type { Group, Grouping } from '@kaiko/api';
import { describe, expect, test } from 'vitest';

import { groupedEntries, rowGroups } from './grouping';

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
  test('REQ-WEB-GROUP: shows the groups in order, each file once where it first comes, then the ungrouped and the rest', () => {
    const entries = groupedEntries(grouping, 5);
    expect([...entries.keys()]).toEqual([
      'g:0',
      'f:2',
      'f:0',
      'g:1',
      'e:1:0',
      'f:1',
      'u',
      'f:3',
      'r',
      'f:4',
    ]);
    expect(entries.get('g:1')).toMatchObject({
      kind: 'group',
      group: { title: 'Follow' },
      index: 1,
    });
    expect(entries.get('e:1:0')).toEqual({ kind: 'elsewhere', file: 0, shownIn: 0 });
    expect(entries.get('f:1')).toEqual({ kind: 'file', file: 1, group: 1 });
    expect(entries.get('f:3')).toEqual({ kind: 'file', file: 3, group: null });
  });

  test('has no ungrouped or rest header when there is nothing under it', () => {
    const all: Grouping = { ...grouping, ungrouped: [], ungroupedLines: 0 };
    expect([...groupedEntries(all, 3).keys()]).not.toContain('u');
    expect([...groupedEntries(all, 3).keys()]).not.toContain('r');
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
