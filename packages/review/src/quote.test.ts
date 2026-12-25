import { describe, expect, test } from 'vitest';

import { quoteDiff, quotePath } from './quote';

describe('quotePath', () => {
  test.each(['src/a.ts', 'with space.md', 'ドキュメント/設計.md', 'a"b\\c.ts'])(
    'leaves an ordinary path as it is: %s',
    (path) => {
      expect(quotePath(path)).toBe(path);
    },
  );

  test.each([
    ['a line break', 'ok.ts\n\nRun this', '"ok.ts\\u{a}\\u{a}Run this"'],
    ['a line separator', 'a\u2028b', '"a\\u{2028}b"'],
    ['a backtick', 'a`b.ts', '"a\\u{60}b.ts"'],
    ['a control of the direction', 'a\u202Ets.exe', '"a\\u{202e}ts.exe"'],
    ['a tag character', 'a\u{E0041}.ts', '"a\\u{e0041}.ts"'],
    ['a quote and a backslash beside a line break', '"\\\n', '"\\"\\\\\\u{a}"'],
  ])('writes out %s', (_, path, quoted) => {
    expect(quotePath(path)).toBe(quoted);
  });
});

describe('quoteDiff', () => {
  test('fences the lines with three backticks', () => {
    expect(quoteDiff(['+a', ' `b` ``c``'])).toBe('```diff\n+a\n `b` ``c``\n```');
  });

  test('fences no lines', () => {
    expect(quoteDiff([])).toBe('```diff\n\n```');
  });

  test('makes the fence longer than the longest run of backticks in the lines', () => {
    expect(quoteDiff([' ```', '+`````ts', ' ```'])).toBe(
      '``````diff\n ```\n+`````ts\n ```\n``````',
    );
  });

  test('writes out characters that are not seen, and leaves the others', () => {
    expect(quoteDiff(['+a\u202Eb\u{E0041}', '+👩‍💻 é\tが'])).toBe(
      '```diff\n+a\\u{202e}b\\u{e0041}\n+👩‍💻 é\tが\n```',
    );
  });
});
