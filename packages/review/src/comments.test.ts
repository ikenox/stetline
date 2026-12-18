import type { DisplayedFile, Row } from '@kaiko/lineage';
import { describe, expect, test } from 'vitest';

import { createComment, InvalidRangeError, isOnBranch, locateComment } from './comments';

const row = (
  kind: Row['kind'],
  anchor: string | null,
  oldLine: number | null,
  newLine: number | null,
): Row => ({
  kind,
  text: `${kind}:${anchor}`,
  oldLine,
  newLine,
  key: kind === 'context' ? null : anchor,
  anchor,
  trackable: anchor !== null,
});

const makeFile = (path: string, rows: Row[]): DisplayedFile => ({
  oldPath: path,
  newPath: path,
  path,
  status: 'modified',
  binary: false,
  hunks: [{ oldStart: 1, newStart: 1, section: '', firstRow: 0, rowCount: rows.length }],
  rows,
});

const file = makeFile('f', [
  row('context', 'c1', 1, 1),
  row('del', 'd2', 2, null),
  row('add', 'a2', null, 2),
  row('context', 'c3', 3, 3),
]);

describe('createComment', () => {
  test('REQ-APP-COMMENT-RANGE: records anchors, line spans and an excerpt of the range', () => {
    const comment = createComment({
      id: '1',
      file,
      first: 0,
      last: 2,
      body: 'why?',
      state: 'T',
      branch: 'b',
    });
    expect(comment).toEqual({
      id: '1',
      anchors: ['c1', 'd2', 'a2'],
      body: 'why?',
      resolved: false,
      replies: [],
      readUpTo: 0,
      origin: {
        path: 'f',
        oldLines: [1, 2],
        newLines: [1, 2],
        excerpt: [
          { kind: 'context', text: 'context:c1' },
          { kind: 'del', text: 'del:d2' },
          { kind: 'add', text: 'add:a2' },
        ],
        state: 'T',
        branch: 'b',
      },
    });
  });

  test('has no line span for a side the range does not touch', () => {
    const comment = createComment({
      id: '1',
      file,
      first: 1,
      last: 1,
      body: 'x',
      state: 'T',
      branch: 'b',
    });
    expect(comment.origin.newLines).toBeNull();
    expect(comment.origin.oldLines).toEqual([2, 2]);
  });

  test('rejects an invalid range', () => {
    expect(() =>
      createComment({ id: '1', file, first: 2, last: 1, body: '', state: 'T', branch: 'b' }),
    ).toThrow(InvalidRangeError);
    expect(() =>
      createComment({ id: '1', file, first: 0, last: 4, body: '', state: 'T', branch: 'b' }),
    ).toThrow(InvalidRangeError);
  });
});

describe('locateComment', () => {
  const comment = createComment({
    id: '1',
    file,
    first: 1,
    last: 2,
    body: 'x',
    state: 'T',
    branch: 'b',
  });

  test('REQ-APP-COMMENT-ANCHOR: follows the rows when they move', () => {
    const moved = makeFile('f', [
      row('add', 'new', null, 1),
      row('context', 'c1', 1, 2),
      row('del', 'd2', 2, null),
      row('add', 'a2', null, 3),
    ]);
    expect(
      locateComment(comment, [makeFile('other', [row('context', 'zz', 1, 1)]), moved]),
    ).toEqual({ kind: 'current', path: 'f', firstRow: 2, lastRow: 3 });
  });

  test('REQ-APP-COMMENT-OUTDATED: is outdated when a row of the range is gone', () => {
    const rewritten = makeFile('f', [
      row('context', 'c1', 1, 1),
      row('del', 'd2', 2, null),
      row('add', 'other', null, 2),
    ]);
    expect(locateComment(comment, [rewritten])).toEqual({ kind: 'outdated' });
  });

  test('REQ-APP-COMMENT-OUTDATED: is outdated when the rows are no longer consecutive', () => {
    const split = makeFile('f', [
      row('del', 'd2', 2, null),
      row('add', 'x', null, 2),
      row('add', 'a2', null, 3),
    ]);
    expect(locateComment(comment, [split])).toEqual({ kind: 'outdated' });
  });

  test('a comment on an untrackable row cannot be located', () => {
    const untrackable = makeFile('f', [row('add', null, null, 1)]);
    const onUntrackable = createComment({
      id: '2',
      file: untrackable,
      first: 0,
      last: 0,
      body: 'x',
      state: 'T',
      branch: null,
    });
    expect(locateComment(onUntrackable, [untrackable])).toEqual({ kind: 'outdated' });
  });
});

describe('isOnBranch', () => {
  const on = (branch: string | null | undefined) => {
    const comment = createComment({
      id: '1',
      file,
      first: 0,
      last: 0,
      body: '',
      state: 'T',
      branch: null,
    });
    const { branch: _, ...origin } = comment.origin;
    return { ...comment, origin: branch === undefined ? origin : { ...origin, branch } };
  };

  test('REQ-APP-COMMENT-BRANCH: a comment belongs to the branch it was written on', () => {
    expect(isOnBranch(on('feature'), 'feature')).toBe(true);
    expect(isOnBranch(on('feature'), 'other')).toBe(false);
    expect(isOnBranch(on('feature'), null)).toBe(false);
  });

  test('REQ-APP-COMMENT-BRANCH: a comment written on a detached HEAD belongs to a detached HEAD', () => {
    expect(isOnBranch(on(null), null)).toBe(true);
    expect(isOnBranch(on(null), 'feature')).toBe(false);
  });

  test('a comment without a recorded branch belongs to every branch', () => {
    expect(isOnBranch(on(undefined), 'feature')).toBe(true);
    expect(isOnBranch(on(undefined), null)).toBe(true);
  });
});
