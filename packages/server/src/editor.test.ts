import type { DisplayedFile } from '@stetline/lineage';
import { describe, expect, test } from 'vitest';

import { EditorUnavailableError, lineToOpen, openInEditor } from './editor';

/** A file of hunks given as their new start and a sign for each row. */
const fileOf = (...hunks: readonly (readonly [number, string])[]): DisplayedFile => {
  const rows: DisplayedFile['rows'][number][] = [];
  const displayed = hunks.map(([newStart, signs]) => {
    const firstRow = rows.length;
    let line = newStart;
    for (const sign of signs) {
      rows.push({
        kind: sign === '+' ? 'add' : sign === '-' ? 'del' : 'context',
        text: '',
        oldLine: null,
        newLine: sign === '-' ? null : line++,
        key: null,
        anchor: null,
        trackable: true,
      });
    }
    return { oldStart: 1, newStart, section: '', firstRow, rowCount: signs.length };
  });
  return {
    oldPath: 'a',
    newPath: 'a',
    path: 'a',
    status: 'modified',
    binary: false,
    modeChange: null,
    oldBlob: null,
    newBlob: null,
    hunks: displayed,
    rows,
  };
};

describe('lineToOpen', () => {
  test('REQ-WEB-EDITOR: a row still there is its own line', () => {
    expect(lineToOpen(fileOf([5, ' + ']), 0)).toBe(5);
    expect(lineToOpen(fileOf([5, ' + ']), 1)).toBe(6);
  });

  test('REQ-WEB-EDITOR: a deleted row is the next one still there in its hunk, or else the one before', () => {
    expect(lineToOpen(fileOf([5, ' --+ ']), 1)).toBe(6);
    expect(lineToOpen(fileOf([5, '  --'], [50, ' +']), 2)).toBe(6);
  });

  test('REQ-WEB-EDITOR: a hunk that leaves no line is where it was, from line 1', () => {
    expect(lineToOpen(fileOf([0, '--']), 1)).toBe(1);
    expect(lineToOpen(fileOf([7, '--']), 0)).toBe(7);
  });

  test('REQ-WEB-EDITOR: without a row, the first change, if there is any', () => {
    expect(lineToOpen(fileOf([5, '  +']))).toBe(7);
    expect(lineToOpen(fileOf())).toBeUndefined();
  });

  test('a row the file does not have is refused', () => {
    expect(() => lineToOpen(fileOf([1, '+']), 1)).toThrow(RangeError);
  });
});

describe('openInEditor', () => {
  const place = { worktree: '/w', path: '/w/a', line: 1 };
  const args = () => [];

  test('uses the first executable there is', async () => {
    await expect(
      openInEditor({ executables: ['/nowhere/editor', 'true'], args }, place),
    ).resolves.toBeUndefined();
  });

  test('tells that none was found, and that one failed', async () => {
    await expect(openInEditor({ executables: ['/nowhere/editor'], args }, place)).rejects.toThrow(
      EditorUnavailableError,
    );
    await expect(openInEditor({ executables: ['false'], args }, place)).rejects.toThrow(
      'false failed (1).',
    );
  });
});
