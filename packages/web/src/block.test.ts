import type { Hunk, Row } from '@stetline/api';
import { describe, expect, test } from 'vitest';

import { blockAt } from './block';

/** Rows from lines: `+` adds, `-` deletes, and anything else is unchanged. */
const rowsOf = (...lines: string[]): Row[] =>
  lines.map((line) => {
    const kind = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'context';
    return {
      kind,
      text: kind === 'context' ? line : line.slice(1),
      oldLine: null,
      newLine: null,
      checkable: kind !== 'context',
      reviewed: false,
      trackable: true,
      anchor: null,
    };
  });

const hunkOf = (rows: readonly Row[]): Hunk => ({
  header: '@@',
  firstRow: 0,
  rowCount: rows.length,
});

describe('blockAt', () => {
  test('takes a run of change lines between unchanged ones', () => {
    const rows = rowsOf('a', '-b', '+B', '+C', 'd', '-e', '+E', 'f');
    const hunk = hunkOf(rows);
    expect(blockAt(rows, hunk, 1)).toEqual({ first: 1, last: 3 });
    expect(blockAt(rows, hunk, 3)).toEqual({ first: 1, last: 3 });
    expect(blockAt(rows, hunk, 6)).toEqual({ first: 5, last: 6 });
  });

  test('puts an unchanged line in no block', () => {
    const rows = rowsOf('a', '+b', 'c');
    expect(blockAt(rows, hunkOf(rows), 0)).toBeUndefined();
    expect(blockAt(rows, hunkOf(rows), 2)).toBeUndefined();
  });

  test('cuts a run at blank lines, giving them to the block before', () => {
    const rows = rowsOf('+a1', '+a2', '+', '+b1', '+  ', '+', '+c1');
    const hunk = hunkOf(rows);
    expect(blockAt(rows, hunk, 0)).toEqual({ first: 0, last: 2 });
    expect(blockAt(rows, hunk, 2)).toEqual({ first: 0, last: 2 });
    expect(blockAt(rows, hunk, 3)).toEqual({ first: 3, last: 5 });
    expect(blockAt(rows, hunk, 5)).toEqual({ first: 3, last: 5 });
    expect(blockAt(rows, hunk, 6)).toEqual({ first: 6, last: 6 });
  });

  test('gives blank lines that open a run its first block', () => {
    const rows = rowsOf('});', '+', '+test(', '+});', '});');
    const hunk = hunkOf(rows);
    expect(blockAt(rows, hunk, 1)).toEqual({ first: 1, last: 3 });
    expect(blockAt(rows, hunk, 2)).toEqual({ first: 1, last: 3 });
  });

  test('cuts at blank deleted lines too', () => {
    const rows = rowsOf('-a', '-', '-b', '+c');
    const hunk = hunkOf(rows);
    expect(blockAt(rows, hunk, 0)).toEqual({ first: 0, last: 1 });
    expect(blockAt(rows, hunk, 3)).toEqual({ first: 2, last: 3 });
  });

  test('stays inside the hunk', () => {
    const rows = rowsOf('+x', '+y', '+z');
    expect(blockAt(rows, { header: '@@', firstRow: 1, rowCount: 1 }, 1)).toEqual({
      first: 1,
      last: 1,
    });
  });
});
