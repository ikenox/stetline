import type { DisplayedFile, Row } from '@stetline/lineage';
import { describe, expect, test } from 'vitest';

import { locateNote, NotesError, resolveNotes } from './notes';

/** A row named by its key; `null` for an untrackable line. */
const row = (kind: Row['kind'], key: string | null, newLine: number | null): Row => ({
  kind,
  text: String(key),
  oldLine: null,
  newLine,
  key: kind === 'context' ? null : key,
  anchor: key,
  trackable: key !== null,
});

const makeFile = (path: string, rows: Row[]): DisplayedFile => ({
  oldPath: path,
  newPath: path,
  path,
  status: 'modified',
  binary: false,
  modeChange: null,
  oldBlob: null,
  newBlob: null,
  hunks: [{ oldStart: 1, newStart: 1, section: '', firstRow: 0, rowCount: rows.length }],
  rows,
});

const a = makeFile('a.ts', [
  row('context', 'c1', 1),
  row('del', 'd2', null),
  row('add', 'a2', 2),
  row('context', 'c3', 3),
  row('add', 'a4', 4),
]);
const b = makeFile('b.ts', [row('add', 'b1', 1), row('add', null, 2)]);

describe('resolveNotes', () => {
  test('holds the changed lines a range or a path names, with the body', () => {
    expect(
      resolveNotes(
        [
          { at: 'a.ts:2', body: 'one' },
          { at: 'a.ts', body: 'all' },
        ],
        [a, b],
      ),
    ).toEqual([
      { path: 'a.ts', keys: ['d2', 'a2'], body: 'one' },
      { path: 'a.ts', keys: ['d2', 'a2', 'a4'], body: 'all' },
    ]);
  });

  test('takes no notes at all', () => {
    expect(resolveNotes([], [a])).toEqual([]);
  });

  test('names every problem', () => {
    const post = () =>
      resolveNotes(
        [
          { at: 'a.ts:2', body: ' \n' },
          { at: 'x.ts', body: 'x' },
          { at: 'a.ts:3', body: 'x' },
          { at: 'b.ts:2', body: 'x' },
        ],
        [a, b],
      );
    expect(post).toThrow(NotesError);
    let problems: readonly string[] = [];
    try {
      post();
    } catch (error) {
      problems = error instanceof NotesError ? error.problems : [];
    }
    expect(problems).toEqual([
      'a.ts:2: the note is empty.',
      'x.ts: x.ts is not a changed file of the diff.',
      expect.stringContaining('a.ts:3: the lines hold no changed line'),
      'b.ts:2: its changed lines cannot be tracked, so they cannot be named.',
    ]);
  });
});

describe('locateNote', () => {
  const note = { path: 'a.ts', keys: ['d2', 'a2', 'a4'], body: 'x' };

  test('finds its lines, over unchanged and untrackable ones, also in a file moved since', () => {
    expect(locateNote(note, [b, a])).toEqual({ file: 1, firstRow: 1, lastRow: 4, outdated: false });
    const moved = makeFile('moved.ts', [
      ...a.rows.slice(0, 4),
      row('add', null, 4),
      ...a.rows.slice(4),
    ]);
    expect(locateNote(note, [moved])).toMatchObject({ file: 0, lastRow: 5, outdated: false });
  });

  test('is outdated once a line of its own is gone, on those left', () => {
    const left = makeFile('a.ts', a.rows.slice(0, 4));
    expect(locateNote(note, [left])).toEqual({ file: 0, firstRow: 1, lastRow: 2, outdated: true });
  });

  test('is outdated once another changed line is among its own, not beside them', () => {
    const added = row('add', 'new', 9);
    const among = makeFile('a.ts', [...a.rows.slice(0, 4), added, ...a.rows.slice(4)]);
    expect(locateNote(note, [among])?.outdated).toBe(true);
    const beside = makeFile('a.ts', [added, ...a.rows, row('add', 'after', 10)]);
    expect(locateNote(note, [beside])?.outdated).toBe(false);
  });

  test('is nowhere once none of its lines is left', () => {
    expect(locateNote(note, [b])).toBeNull();
  });
});
