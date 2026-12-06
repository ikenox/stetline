import { describe, expect, test } from 'vitest';

import type { DisplayedFile, Row } from '../lineage/display';
import {
  applyRange,
  checkableKeys,
  fileProgress,
  isCheckable,
  isFileComplete,
  isReviewed,
  RowOutOfRangeError,
  setKeys,
  toggleHunk,
  toggleRow,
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

  test('a row is reviewed when its key is in the set', () => {
    expect(isReviewed(new Set(['a']), add('a'))).toBe(true);
    expect(isReviewed(new Set(['a']), add('b'))).toBe(false);
    expect(isReviewed(new Set(['a']), ctx)).toBe(false);
  });
});

describe('setKeys', () => {
  test('adds and removes keys without mutating the input', () => {
    const original = new Set(['a']);
    expect([...setKeys(original, ['b'], true)].toSorted()).toEqual(['a', 'b']);
    expect([...setKeys(original, ['a'], false)]).toEqual([]);
    expect([...original]).toEqual(['a']);
  });
});

describe('toggleRow', () => {
  test('REQ-CORE-LINE-TOGGLE: toggles a change line', () => {
    const once = toggleRow(new Set(), file, 1);
    expect([...once]).toEqual(['a']);
    expect([...toggleRow(once, file, 1)]).toEqual([]);
  });

  test('leaves context and untrackable lines as they are', () => {
    expect(toggleRow(new Set(), file, 0).size).toBe(0);
    expect(toggleRow(new Set(), file, 5).size).toBe(0);
  });

  test('throws for a row out of range', () => {
    expect(() => toggleRow(new Set(), file, 99)).toThrow(RowOutOfRangeError);
  });
});

describe('applyRange', () => {
  test('REQ-CORE-RANGE-SHIFT: sets the range to the new state of the clicked line', () => {
    expect([...applyRange(new Set(), file, 1, 6)].toSorted()).toEqual(['a', 'b', 'c', 'd']);
    expect([...applyRange(new Set(['a', 'b', 'c', 'd']), file, 1, 4)]).toEqual(['d']);
  });

  test('REQ-CORE-RANGE-SHIFT: works when the target is above the anchor', () => {
    expect([...applyRange(new Set(), file, 4, 2)].toSorted()).toEqual(['b', 'c']);
  });

  test('REQ-CORE-RANGE-SHIFT: follows the target even when the range is mixed', () => {
    expect([...applyRange(new Set(['a']), file, 1, 2)].toSorted()).toEqual(['a', 'b']);
    expect([...applyRange(new Set(['b']), file, 1, 2)]).toEqual([]);
  });

  test('REQ-CORE-RANGE-FILE-SCOPE: rejects rows outside the file', () => {
    expect(() => applyRange(new Set(), file, 1, 7)).toThrow(RowOutOfRangeError);
    expect(() => applyRange(new Set(), file, -1, 2)).toThrow(RowOutOfRangeError);
  });
});

describe('toggleHunk', () => {
  test('REQ-CORE-HUNK-TOGGLE: marks every change line of the hunk', () => {
    expect([...toggleHunk(new Set(['a']), file, 0)].toSorted()).toEqual(['a', 'b']);
  });

  test('REQ-CORE-HUNK-TOGGLE: clears the hunk when every change line is reviewed', () => {
    expect([...toggleHunk(new Set(['a', 'b', 'c']), file, 0)]).toEqual(['c']);
  });

  test('throws for a hunk out of range', () => {
    expect(() => toggleHunk(new Set(), file, 2)).toThrow(RowOutOfRangeError);
  });
});

describe('checkableKeys', () => {
  test('lists the keys of checkable rows in order', () => {
    expect(checkableKeys(file.rows)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('fileProgress / isFileComplete', () => {
  test('REQ-CORE-FILE-PROGRESS: counts reviewed, total and untrackable change lines', () => {
    expect(fileProgress(new Set(['a', 'c']), file)).toEqual({
      reviewed: 2,
      total: 4,
      untrackable: 1,
    });
  });

  test('a file is complete only with every line reviewed and none untrackable', () => {
    expect(isFileComplete({ reviewed: 4, total: 4, untrackable: 0 })).toBe(true);
    expect(isFileComplete({ reviewed: 4, total: 4, untrackable: 1 })).toBe(false);
    expect(isFileComplete({ reviewed: 3, total: 4, untrackable: 0 })).toBe(false);
    expect(isFileComplete({ reviewed: 0, total: 0, untrackable: 0 })).toBe(false);
  });
});
