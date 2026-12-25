import { describe, expect, test } from 'vitest';

import { parseUnifiedDiff } from './diff';
import { BirthResolver, CyclicGraphError, UnknownStateError, unchangedRuns } from './line-identity';
import type { EdgeDiff, StateNode } from './line-identity';

const diff = (...lines: string[]): EdgeDiff => ({
  kind: 'known',
  files: parseUnifiedDiff(`${lines.join('\n')}\n`),
});
const noChange: EdgeDiff = { kind: 'known', files: [] };
const root = (id: string): StateNode => ({ id, edges: [] });
const node = (id: string, ...edges: [string, EdgeDiff][]): StateNode => ({
  id,
  edges: edges.map(([parent, edgeDiff]) => ({ parent, diff: edgeDiff })),
});

const fileHeader = (path: string) => [
  `diff --git a/${path} b/${path}`,
  `--- a/${path}`,
  `+++ b/${path}`,
];

describe('unchangedRuns', () => {
  test('maps everything when there are no hunks', () => {
    const [file] = parseUnifiedDiff('diff --git a/a b/a\nold mode 100644\nnew mode 100755\n');
    expect(file && unchangedRuns(file)).toEqual([{ newStart: 1, oldStart: 1, length: Infinity }]);
  });

  test('includes context lines, gaps between hunks and the tail', () => {
    const [file] = parseUnifiedDiff(
      [
        ...fileHeader('a'),
        '@@ -2,3 +2,3 @@',
        ' b',
        '-c',
        '+C',
        ' d',
        '@@ -10,0 +11 @@',
        '+n',
        '',
      ].join('\n'),
    );
    expect(file && unchangedRuns(file)).toEqual([
      { newStart: 1, oldStart: 1, length: 2 },
      { newStart: 4, oldStart: 4, length: 7 },
      { newStart: 12, oldStart: 11, length: Infinity },
    ]);
  });

  test('handles an insertion at the top of the file', () => {
    const [file] = parseUnifiedDiff(
      [...fileHeader('a'), '@@ -0,0 +1,2 @@', '+x', '+y', ''].join('\n'),
    );
    expect(file && unchangedRuns(file)).toEqual([{ newStart: 3, oldStart: 1, length: Infinity }]);
  });

  test('handles a deletion that leaves no lines on the new side', () => {
    const [file] = parseUnifiedDiff(
      [...fileHeader('a'), '@@ -3,2 +2,0 @@', '-x', '-y', ''].join('\n'),
    );
    expect(file && unchangedRuns(file)).toEqual([
      { newStart: 1, oldStart: 1, length: 2 },
      { newStart: 3, oldStart: 5, length: Infinity },
    ]);
  });
});

describe('BirthResolver', () => {
  test('every line of a root is born at the root', () => {
    const resolver = new BirthResolver([root('R')]);
    expect(resolver.birthOf('R', 'a.ts', 1)).toEqual({ state: 'R', path: 'a.ts', line: 1 });
    expect(resolver.birthOf('R', 'a.ts', 500)).toEqual({ state: 'R', path: 'a.ts', line: 500 });
  });

  test('lines that no edge maps are born at the state with their own line numbers', () => {
    const resolver = new BirthResolver([
      root('R'),
      node('C', ['R', diff(...fileHeader('a'), '@@ -1 +1,2 @@', '-x', '+X', '+Y')]),
    ]);
    expect(resolver.birthOf('C', 'a', 1)).toEqual({ state: 'C', path: 'a', line: 1 });
    expect(resolver.birthOf('C', 'a', 2)).toEqual({ state: 'C', path: 'a', line: 2 });
  });

  test('unchanged lines keep their birth when their line numbers shift', () => {
    const resolver = new BirthResolver([
      root('R'),
      node('C1', ['R', diff(...fileHeader('a'), '@@ -0,0 +1,2 @@', '+p', '+q')]),
      node('C2', ['C1', diff(...fileHeader('a'), '@@ -5 +4,0 @@', '-r5')]),
    ]);
    // R:1 is C1:3 and C2:3; R:3 (C1:5) was deleted by C2, so R:4 (C1:6) is C2:5.
    expect(resolver.birthOf('C2', 'a', 3)).toEqual({ state: 'R', path: 'a', line: 1 });
    expect(resolver.birthOf('C2', 'a', 5)).toEqual({ state: 'R', path: 'a', line: 4 });
    expect(resolver.birthOf('C2', 'a', 1)).toEqual({ state: 'C1', path: 'a', line: 1 });
    expect(resolver.birthOf('C2', 'a', 100)).toEqual({ state: 'R', path: 'a', line: 99 });
  });

  test('files that an edge does not touch inherit unchanged', () => {
    const resolver = new BirthResolver([root('R'), node('C', ['R', noChange])]);
    expect(resolver.birthOf('C', 'untouched', 7)).toEqual({
      state: 'R',
      path: 'untouched',
      line: 7,
    });
  });

  test('a merge inherits from the first parent before the second', () => {
    // M's line 1 is unchanged from both parents; the first parent wins.
    // M's line 2 is unchanged only from the second parent.
    // M's line 3 is unchanged from neither and is born at M (conflict resolution).
    const resolver = new BirthResolver([
      root('P1'),
      root('P2'),
      node(
        'M',
        ['P1', diff(...fileHeader('a'), '@@ -2 +2,2 @@', '-one', '+two', '+three')],
        ['P2', diff(...fileHeader('a'), '@@ -3 +3 @@', '-other', '+three')],
      ),
    ]);
    expect(resolver.birthOf('M', 'a', 1)).toEqual({ state: 'P1', path: 'a', line: 1 });
    expect(resolver.birthOf('M', 'a', 2)).toEqual({ state: 'P2', path: 'a', line: 2 });
    expect(resolver.birthOf('M', 'a', 3)).toEqual({ state: 'M', path: 'a', line: 3 });
  });

  test('lines inherit through a rename', () => {
    const resolver = new BirthResolver([
      root('R'),
      node('C', [
        'R',
        diff(
          'diff --git a/old b/new',
          'rename from old',
          'rename to new',
          '--- a/old',
          '+++ b/new',
          '@@ -1 +1 @@',
          '-x',
          '+X',
        ),
      ]),
    ]);
    expect(resolver.birthOf('C', 'new', 2)).toEqual({ state: 'R', path: 'old', line: 2 });
    expect(resolver.birthOf('C', 'new', 1)).toEqual({ state: 'C', path: 'new', line: 1 });
  });

  test('every line of an added file is born at the state', () => {
    const resolver = new BirthResolver([
      root('R'),
      node('C', [
        'R',
        diff(
          'diff --git a/n b/n',
          'new file mode 100644',
          '--- /dev/null',
          '+++ b/n',
          '@@ -0,0 +1 @@',
          '+n',
        ),
      ]),
    ]);
    expect(resolver.birthOf('C', 'n', 1)).toEqual({ state: 'C', path: 'n', line: 1 });
  });

  test('births far beyond the hunks are computed without file contents', () => {
    const resolver = new BirthResolver([
      root('R'),
      node('C', ['R', diff(...fileHeader('a'), '@@ -1,2 +1 @@', '-x', '-y', '+z')]),
    ]);
    expect(resolver.birthOf('C', 'a', 10_000)).toEqual({ state: 'R', path: 'a', line: 10_001 });
  });

  test('REQ-APP-UNTRACKABLE: an unknown edge makes the lines it would decide untrackable', () => {
    const resolver = new BirthResolver([
      root('P1'),
      root('P2'),
      node(
        'M',
        ['P1', diff(...fileHeader('a'), '@@ -2 +2 @@', '-x', '+y')],
        ['P2', { kind: 'unknown', reason: 'too large' }],
      ),
    ]);
    expect(resolver.birthOf('M', 'a', 1)).toEqual({ state: 'P1', path: 'a', line: 1 });
    expect(resolver.birthOf('M', 'a', 2)).toBe('untrackable');
  });

  test('untrackable lines stay untrackable in descendants', () => {
    const resolver = new BirthResolver([
      root('R'),
      node('C', ['R', { kind: 'unknown', reason: 'too large' }]),
      node('D', ['C', noChange]),
    ]);
    expect(resolver.birthOf('D', 'a', 1)).toBe('untrackable');
  });

  test('REQ-APP-UNTRACKABLE: binary files are untrackable', () => {
    const resolver = new BirthResolver([
      root('R'),
      node('C', [
        'R',
        diff('diff --git a/b.png b/b.png', 'Binary files a/b.png and b/b.png differ'),
      ]),
    ]);
    expect(resolver.birthOf('C', 'b.png', 1)).toBe('untrackable');
  });

  test('throws for a state outside the graph', () => {
    expect(() => new BirthResolver([root('R')]).birthOf('X', 'a', 1)).toThrow(UnknownStateError);
  });

  test('throws for an edge whose parent is outside the graph', () => {
    expect(() =>
      new BirthResolver([node('C', ['missing', noChange])]).birthOf('C', 'a', 1),
    ).toThrow(UnknownStateError);
  });

  test('resolves a history deeper than the call stack', () => {
    const depth = 50_000;
    const nodes = [root('S0')];
    for (let index = 1; index <= depth; index++) {
      nodes.push(node(`S${index}`, [`S${index - 1}`, noChange]));
    }
    const resolver = new BirthResolver(nodes);
    expect(resolver.birthOf(`S${depth}`, 'a', 7)).toEqual({ state: 'S0', path: 'a', line: 7 });
  });

  test('throws for a cycle instead of resolving forever', () => {
    const insert = diff(...fileHeader('a'), '@@ -0,0 +1 @@', '+new');
    const resolver = new BirthResolver([
      root('R'),
      node('A', ['R', insert], ['B', noChange]),
      node('B', ['R', insert], ['A', noChange]),
    ]);
    expect(() => resolver.birthOf('A', 'a', 1)).toThrow(CyclicGraphError);
  });

  describe('bornText', () => {
    const resolver = new BirthResolver([
      root('R'),
      node('C', ['R', diff(...fileHeader('a'), '@@ -1 +1 @@', '-x', '+hello')]),
    ]);

    test('returns the text of a line born by an edge diff', () => {
      expect(resolver.bornText({ state: 'C', path: 'a', line: 1 })).toBe('hello');
    });

    test('returns undefined for a line born at a root', () => {
      expect(resolver.bornText({ state: 'R', path: 'a', line: 1 })).toBeUndefined();
    });

    test('returns undefined for a line the diff does not show', () => {
      expect(resolver.bornText({ state: 'C', path: 'a', line: 9 })).toBeUndefined();
    });
  });
});
