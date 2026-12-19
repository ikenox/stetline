import { describe, expect, test } from 'vitest';

import { DiffParseError, parseUnifiedDiff, unquote } from './diff';

const join = (...lines: string[]) => `${lines.join('\n')}\n`;

describe('parseUnifiedDiff', () => {
  test('parses a modified file with context, additions and deletions', () => {
    const files = parseUnifiedDiff(
      join(
        'diff --git a/src/a.ts b/src/a.ts',
        'index 1111111..2222222 100644',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1,3 +1,3 @@ function foo() {',
        ' one',
        '-two',
        '+TWO',
        ' three',
      ),
    );
    expect(files).toEqual([
      {
        oldPath: 'src/a.ts',
        newPath: 'src/a.ts',
        status: 'modified',
        binary: false,
        modeChange: null,
        oldBlob: '1111111',
        newBlob: '2222222',
        hunks: [
          {
            oldStart: 1,
            oldLines: 3,
            newStart: 1,
            newLines: 3,
            section: 'function foo() {',
            lines: [
              { kind: 'context', text: 'one', oldLine: 1, newLine: 1 },
              { kind: 'del', text: 'two', oldLine: 2 },
              { kind: 'add', text: 'TWO', newLine: 2 },
              { kind: 'context', text: 'three', oldLine: 3, newLine: 3 },
            ],
          },
        ],
      },
    ]);
  });

  test('parses several files and several hunks', () => {
    const files = parseUnifiedDiff(
      join(
        'diff --git a/a b/a',
        '--- a/a',
        '+++ b/a',
        '@@ -1 +1 @@',
        '-x',
        '+y',
        '@@ -10,0 +11,2 @@',
        '+p',
        '+q',
        'diff --git a/b b/b',
        '--- a/b',
        '+++ b/b',
        '@@ -3,2 +2,0 @@',
        '-r',
        '-s',
      ),
    );
    expect(files.map((file) => file.newPath)).toEqual(['a', 'b']);
    expect(
      files[0]?.hunks.map((hunk) => [hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines]),
    ).toEqual([
      [1, 1, 1, 1],
      [10, 0, 11, 2],
    ]);
    expect(files[1]?.hunks[0]?.lines).toEqual([
      { kind: 'del', text: 'r', oldLine: 3 },
      { kind: 'del', text: 's', oldLine: 4 },
    ]);
  });

  test('parses added and deleted files', () => {
    const files = parseUnifiedDiff(
      join(
        'diff --git a/new.txt b/new.txt',
        'new file mode 100644',
        'index 0000000..1111111',
        '--- /dev/null',
        '+++ b/new.txt',
        '@@ -0,0 +1,2 @@',
        '+a',
        '+b',
        'diff --git a/old.txt b/old.txt',
        'deleted file mode 100644',
        'index 1111111..0000000',
        '--- a/old.txt',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-gone',
      ),
    );
    expect(files[0]).toMatchObject({ oldPath: null, newPath: 'new.txt', status: 'added' });
    expect(files[1]).toMatchObject({ oldPath: 'old.txt', newPath: null, status: 'deleted' });
  });

  test('parses an empty added file from the header line', () => {
    const files = parseUnifiedDiff(
      join('diff --git a/empty b/empty', 'new file mode 100644', 'index 0000000..e69de29'),
    );
    expect(files).toEqual([
      {
        oldPath: null,
        newPath: 'empty',
        status: 'added',
        binary: false,
        modeChange: null,
        // git's all-zero name stands for the side the file does not exist on.
        oldBlob: null,
        newBlob: 'e69de29',
        hunks: [],
      },
    ]);
  });

  test('parses a pure rename and a rename with changes', () => {
    const files = parseUnifiedDiff(
      join(
        'diff --git a/from b/to',
        'similarity index 100%',
        'rename from from',
        'rename to to',
        'diff --git a/x/old name.ts b/x/new name.ts',
        'similarity index 90%',
        'rename from x/old name.ts',
        'rename to x/new name.ts',
        '--- a/x/old name.ts',
        '+++ b/x/new name.ts',
        '@@ -1 +1 @@',
        '-a',
        '+b',
      ),
    );
    expect(files[0]).toMatchObject({
      oldPath: 'from',
      newPath: 'to',
      status: 'renamed',
      hunks: [],
    });
    expect(files[1]).toMatchObject({
      oldPath: 'x/old name.ts',
      newPath: 'x/new name.ts',
      status: 'renamed',
    });
  });

  test('parses a mode change without content changes', () => {
    const files = parseUnifiedDiff(
      join('diff --git a/run.sh b/run.sh', 'old mode 100644', 'new mode 100755'),
    );
    expect(files).toEqual([
      {
        oldPath: 'run.sh',
        newPath: 'run.sh',
        status: 'modified',
        binary: false,
        modeChange: { old: '100644', new: '100755' },
        // No content changed: the diff names no blob.
        oldBlob: null,
        newBlob: null,
        hunks: [],
      },
    ]);
  });

  test('reads the full names of the blobs, with or without the mode after them', () => {
    const old = '1'.repeat(40);
    const next = '2'.repeat(64);
    const files = parseUnifiedDiff(
      join(
        'diff --git a/a b/a',
        `index ${old}..${next}`,
        'diff --git a/b b/b',
        'deleted file mode 100644',
        `index ${old}..${'0'.repeat(40)}`,
      ),
    );
    expect(files.map(({ oldBlob, newBlob }) => ({ oldBlob, newBlob }))).toEqual([
      { oldBlob: old, newBlob: next },
      { oldBlob: old, newBlob: null },
    ]);
  });

  test('marks binary files', () => {
    const files = parseUnifiedDiff(
      join(
        'diff --git a/img.png b/img.png',
        'index 1111111..2222222 100644',
        'Binary files a/img.png and b/img.png differ',
      ),
    );
    expect(files[0]).toMatchObject({ newPath: 'img.png', binary: true, hunks: [] });
  });

  test('decodes quoted paths', () => {
    const files = parseUnifiedDiff(
      join(
        'diff --git "a/tab\\there" "b/tab\\there"',
        '--- "a/tab\\there"',
        '+++ "b/tab\\there"',
        '@@ -1 +1 @@',
        '-a',
        '+b',
      ),
    );
    expect(files[0]?.newPath).toBe('tab\there');
  });

  test('ignores "No newline at end of file" markers', () => {
    const files = parseUnifiedDiff(
      join(
        'diff --git a/a b/a',
        '--- a/a',
        '+++ b/a',
        '@@ -1 +1 @@',
        '-old',
        '\\ No newline at end of file',
        '+new',
        '\\ No newline at end of file',
      ),
    );
    expect(files[0]?.hunks[0]?.lines).toEqual([
      { kind: 'del', text: 'old', oldLine: 1 },
      { kind: 'add', text: 'new', newLine: 1 },
    ]);
  });

  test('treats an empty line inside a hunk as an empty context line', () => {
    const files = parseUnifiedDiff(
      join('diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -1,2 +1,2 @@', '', '-x', '+y'),
    );
    expect(files[0]?.hunks[0]?.lines[0]).toEqual({
      kind: 'context',
      text: '',
      oldLine: 1,
      newLine: 1,
    });
  });

  test('returns no files for an empty diff', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });

  test('rejects text that is not a git diff', () => {
    expect(() => parseUnifiedDiff('hello\n')).toThrow(DiffParseError);
  });

  test('rejects a hunk shorter than its header', () => {
    expect(() =>
      parseUnifiedDiff(join('diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -1,2 +1,2 @@', ' x')),
    ).toThrow(DiffParseError);
  });

  test('rejects an invalid line inside a hunk', () => {
    expect(() =>
      parseUnifiedDiff(join('diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -1 +1 @@', '*x', '+y')),
    ).toThrow(DiffParseError);
  });

  test('rejects paths without the a/ and b/ prefixes', () => {
    expect(() =>
      parseUnifiedDiff(join('diff --git x y', '--- x', '+++ y', '@@ -1 +1 @@', '-a', '+b')),
    ).toThrow(DiffParseError);
  });
});

describe('unquote', () => {
  test('returns unquoted text as is', () => {
    expect(unquote('plain/path')).toBe('plain/path');
  });

  test('decodes C escapes', () => {
    expect(unquote('"a\\\\b\\"c\\nd"')).toBe('a\\b"c\nd');
  });

  test('decodes octal-escaped UTF-8 bytes', () => {
    expect(unquote('"\\346\\227\\245\\346\\234\\254.txt"')).toBe('日本.txt');
  });

  test('keeps non-ASCII characters that are not escaped', () => {
    expect(unquote('"日本\\t😀"')).toBe('日本\t😀');
  });
});
