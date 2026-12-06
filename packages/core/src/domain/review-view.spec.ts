import { describe, expect, test } from 'vitest';

import { parseUnifiedDiff } from './diff';
import type { StateNode } from './line-identity';
import { BirthResolver } from './line-identity';
import { anchorOf, buildDisplay, reviewKey } from './review-view';

const parse = (...lines: string[]) => parseUnifiedDiff(`${lines.join('\n')}\n`);

const edge = parse(
  'diff --git a/a b/a',
  '--- a/a',
  '+++ b/a',
  '@@ -1,3 +1,3 @@',
  ' one',
  '-two',
  '+TWO',
  ' three',
);
const nodes: StateNode[] = [
  { id: 'O', edges: [] },
  { id: 'T', edges: [{ parent: 'O', diff: { kind: 'known', files: edge } }] },
];

describe('reviewKey', () => {
  test('LID-REVIEW-KEY: distinguishes the sign and every part of the birth', () => {
    const birth = { state: 'S', path: 'p', line: 1 };
    const keys = new Set([
      reviewKey('+', birth),
      reviewKey('-', birth),
      reviewKey('+', { ...birth, state: 'S2' }),
      reviewKey('+', { ...birth, path: 'p2' }),
      reviewKey('+', { ...birth, line: 2 }),
    ]);
    expect(keys.size).toBe(5);
  });

  test('LID-REVIEW-KEY: is stable for equal births', () => {
    expect(reviewKey('+', { state: 'S', path: 'p', line: 1 })).toBe(
      reviewKey('+', { state: 'S', path: 'p', line: 1 }),
    );
  });
});

describe('buildDisplay', () => {
  test('LID-LOOKUP-ADD and LID-LOOKUP-DEL: change lines are keyed by position in T and O', () => {
    const { files, violations } = buildDisplay(edge, new BirthResolver(nodes), {
      old: 'O',
      new: 'T',
    });
    expect(violations).toEqual([]);
    expect(files[0]?.rows).toEqual([
      {
        kind: 'context',
        text: 'one',
        oldLine: 1,
        newLine: 1,
        key: null,
        anchor: anchorOf(' ', { state: 'O', path: 'a', line: 1 }),
        trackable: true,
      },
      {
        kind: 'del',
        text: 'two',
        oldLine: 2,
        newLine: null,
        key: reviewKey('-', { state: 'O', path: 'a', line: 2 }),
        anchor: anchorOf('-', { state: 'O', path: 'a', line: 2 }),
        trackable: true,
      },
      {
        kind: 'add',
        text: 'TWO',
        oldLine: null,
        newLine: 2,
        key: reviewKey('+', { state: 'T', path: 'a', line: 2 }),
        anchor: anchorOf('+', { state: 'T', path: 'a', line: 2 }),
        trackable: true,
      },
      {
        kind: 'context',
        text: 'three',
        oldLine: 3,
        newLine: 3,
        key: null,
        anchor: anchorOf(' ', { state: 'O', path: 'a', line: 3 }),
        trackable: true,
      },
    ]);
    expect(files[0]).toMatchObject({
      path: 'a',
      status: 'modified',
      hunks: [{ oldStart: 1, newStart: 1, section: '', firstRow: 0, rowCount: 4 }],
    });
  });

  test('LID-DISPLAY-INDEPENDENCE: the displayed diff decides which lines are changes', () => {
    // The displayed diff shows line 1 as added even though the graph says it came from O.
    const display = parse('diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -0,0 +1 @@', '+one');
    const { files } = buildDisplay(display, new BirthResolver(nodes), { old: 'O', new: 'T' });
    expect(files[0]?.rows[0]).toMatchObject({
      kind: 'add',
      key: reviewKey('+', { state: 'O', path: 'a', line: 1 }),
      trackable: true,
    });
  });

  test('LID-INVARIANT-CONTENT: a line whose born text differs is untrackable and reported', () => {
    const display = parse(
      'diff --git a/a b/a',
      '--- a/a',
      '+++ b/a',
      '@@ -2 +2 @@',
      '-two',
      '+DIFFERENT',
    );
    const { files, violations } = buildDisplay(display, new BirthResolver(nodes), {
      old: 'O',
      new: 'T',
    });
    expect(files[0]?.rows[1]).toMatchObject({
      kind: 'add',
      key: null,
      anchor: null,
      trackable: false,
    });
    expect(violations).toEqual([
      { path: 'a', line: 2, sign: '+', expected: 'TWO', actual: 'DIFFERENT' },
    ]);
  });

  test('LID-UNTRACKABLE: every change line is untrackable when the target is', () => {
    const { files } = buildDisplay(
      edge,
      new BirthResolver(nodes),
      { old: 'O', new: 'T' },
      { untrackable: true },
    );
    expect(
      files[0]?.rows.filter((row) => row.kind !== 'context').map((row) => row.trackable),
    ).toEqual([false, false]);
  });

  test('uses the old path for a deleted file', () => {
    const display = parse(
      'diff --git a/gone b/gone',
      'deleted file mode 100644',
      '--- a/gone',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-x',
    );
    const { files } = buildDisplay(display, new BirthResolver(nodes), { old: 'O', new: 'T' });
    expect(files[0]).toMatchObject({ path: 'gone', newPath: null });
    expect(files[0]?.rows[0]?.key).toBe(reviewKey('-', { state: 'O', path: 'gone', line: 1 }));
  });
});
