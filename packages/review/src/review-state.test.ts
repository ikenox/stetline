import type { DisplayedFile, Row } from '@stetline/lineage';
import { describe, expect, test } from 'vitest';

import {
  checkableKeys,
  fileProgress,
  isCheckable,
  isFileComplete,
  isReviewed,
  markRows,
  RowOutOfRangeError,
  setKeys,
} from './review-state';

const add = (key: string | null): Row => ({
  kind: 'add',
  text: key ?? '',
  oldLine: null,
  newLine: 1,
  key,
  anchor: key,
  trackable: key !== null,
});
const ctx: Row = {
  kind: 'context',
  text: '',
  oldLine: 1,
  newLine: 1,
  key: null,
  anchor: 'c',
  trackable: true,
};

// rows: 0 ctx, 1 a, 2 b, 3 ctx | 4 c, 5 untrackable, 6 d
const file: DisplayedFile = {
  oldPath: 'f',
  newPath: 'f',
  path: 'f',
  status: 'modified',
  binary: false,
  modeChange: null,
  oldBlob: null,
  newBlob: null,
  hunks: [
    { oldStart: 1, newStart: 1, section: '', firstRow: 0, rowCount: 4 },
    { oldStart: 10, newStart: 10, section: '', firstRow: 4, rowCount: 3 },
  ],
  rows: [ctx, add('a'), add('b'), ctx, add('c'), add(null), add('d')],
};

describe('isCheckable / isReviewed', () => {
  test('only trackable change lines are checkable', () => {
    expect(file.rows.map(isCheckable)).toEqual([false, true, true, false, true, false, true]);
  });

  test('a row is reviewed when its key is among the reviewed', () => {
    expect(isReviewed(new Map([['a', 'user']] as const), add('a'))).toBe(true);
    expect(isReviewed(new Map([['a', 'user']] as const), add('b'))).toBe(false);
    expect(isReviewed(new Map([['a', 'user']] as const), ctx)).toBe(false);
  });
});

describe('setKeys', () => {
  test('adds and removes keys without mutating the input', () => {
    const original = new Map([['a', 'user']] as const);
    expect([...setKeys(original, ['b'], 'agent').keys()].toSorted()).toEqual(['a', 'b']);
    expect([...setKeys(original, ['a'], null).keys()]).toEqual([]);
    expect([...original.keys()]).toEqual(['a']);
  });
});

describe('setKeys, by whom', () => {
  test('keeps who marked a key first, until it is cleared', () => {
    const byAgent = setKeys(new Map(), ['a'], 'agent');
    const both = setKeys(byAgent, ['a', 'b'], 'user');
    expect([...both]).toEqual([
      ['a', 'agent'],
      ['b', 'user'],
    ]);
    expect(setKeys(setKeys(both, ['a'], null), ['a'], 'user').get('a')).toBe('user');
  });
});

describe('markRows', () => {
  test('REQ-APP-MARK: marks and clears the change lines of a range', () => {
    const marked = markRows(new Map(), file, { first: 1, last: 6 }, 'user');
    expect([...marked.keys()].toSorted()).toEqual(['a', 'b', 'c', 'd']);
    expect([...markRows(marked, file, { first: 2, last: 4 }, null).keys()].toSorted()).toEqual([
      'a',
      'd',
    ]);
  });

  test('REQ-APP-MARK: a range of one row marks that row', () => {
    expect([...markRows(new Map(), file, { first: 1, last: 1 }, 'user').keys()]).toEqual(['a']);
  });

  test('leaves context and untrackable lines as they are', () => {
    expect(markRows(new Map(), file, { first: 0, last: 0 }, 'user').size).toBe(0);
    expect(markRows(new Map(), file, { first: 5, last: 5 }, 'user').size).toBe(0);
  });

  test('keeps lines that are already in the asked state, without mutating the input', () => {
    const original = new Map([['a', 'user']] as const);
    expect([...markRows(original, file, { first: 1, last: 2 }, 'user').keys()].toSorted()).toEqual([
      'a',
      'b',
    ]);
    expect([...original.keys()]).toEqual(['a']);
  });

  test('REQ-APP-MARK: rejects rows outside the file and reversed ranges', () => {
    expect(() => markRows(new Map(), file, { first: 1, last: 7 }, 'user')).toThrow(
      RowOutOfRangeError,
    );
    expect(() => markRows(new Map(), file, { first: -1, last: 2 }, 'user')).toThrow(
      RowOutOfRangeError,
    );
    expect(() => markRows(new Map(), file, { first: 3, last: 2 }, 'user')).toThrow(
      RowOutOfRangeError,
    );
  });
});

describe('checkableKeys', () => {
  test('lists the keys of checkable rows in order', () => {
    expect(checkableKeys(file.rows)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('fileProgress / isFileComplete', () => {
  test('REQ-APP-FILE-PROGRESS: counts reviewed, total and untrackable change lines', () => {
    expect(
      fileProgress(
        new Map([
          ['a', 'user'],
          ['c', 'agent'],
        ] as const),
        file,
      ),
    ).toEqual({ reviewed: 2, total: 4, untrackable: 1 });
  });

  test('a file is complete only with every line reviewed and none untrackable', () => {
    expect(isFileComplete({ reviewed: 4, total: 4, untrackable: 0 })).toBe(true);
    expect(isFileComplete({ reviewed: 4, total: 4, untrackable: 1 })).toBe(false);
    expect(isFileComplete({ reviewed: 3, total: 4, untrackable: 0 })).toBe(false);
    expect(isFileComplete({ reviewed: 0, total: 0, untrackable: 0 })).toBe(false);
  });
});
