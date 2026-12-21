import type { Group, Grouping } from '@kaiko/api';
import { describe, expect, test } from 'vitest';

import { groupedEntries, leafTitles, rowGroups } from './grouping';

const progress = { reviewed: 0, total: 1 };
const leaf = (title: string, leafIndex: number, files: number[]): Group => ({
  title,
  summary: '',
  groups: [],
  leaf: leafIndex,
  files: files.map((file) => ({ file, progress })),
  progress,
});

const grouping: Grouping = {
  groups: [
    {
      title: 'Purpose',
      summary: '',
      groups: [leaf('Core', 0, [2, 0]), leaf('Follow', 1, [0, 1])],
      leaf: null,
      files: [],
      progress,
    },
  ],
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
  test('REQ-WEB-GROUP: shows the groups depth first, each file once where it first comes, then the ungrouped and the rest', () => {
    const entries = groupedEntries(grouping, 5);
    expect([...entries.keys()]).toEqual([
      'g:0',
      'g:0.0',
      'f:2',
      'f:0',
      'g:0.1',
      'e:1:0',
      'f:1',
      'u',
      'f:3',
      'r',
      'f:4',
    ]);
    expect(entries.get('g:0.1')).toMatchObject({ kind: 'group', parents: ['Purpose'] });
    expect(entries.get('e:1:0')).toEqual({ kind: 'elsewhere', file: 0, shownIn: 0 });
    expect(entries.get('f:1')).toEqual({ kind: 'file', file: 1, leaf: 1 });
    expect(entries.get('f:3')).toEqual({ kind: 'file', file: 3, leaf: null });
  });

  test('has no ungrouped or rest header when there is nothing under it', () => {
    const all: Grouping = { ...grouping, ungrouped: [], ungroupedLines: 0 };
    expect([...groupedEntries(all, 3).keys()]).not.toContain('u');
    expect([...groupedEntries(all, 3).keys()]).not.toContain('r');
  });
});

describe('leafTitles', () => {
  test('names the leaf groups by their number', () => {
    expect(leafTitles(grouping)).toEqual(['Core', 'Follow']);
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
