import { describe, expect, test } from 'vitest';

import { hangingIndent } from './hanging-indent';

describe('hangingIndent', () => {
  test('counts the sign and its space alone for a line without indentation', () => {
    expect(hangingIndent('const a = 1;')).toBe(2);
  });

  test('counts the sign, its space and the leading spaces', () => {
    expect(hangingIndent('    return a;')).toBe(6);
  });

  test('advances a tab to the next tab stop', () => {
    expect(hangingIndent('\treturn a;')).toBe(10);
    expect(hangingIndent('  \treturn a;')).toBe(10);
  });

  test('stops at the first character that is not whitespace', () => {
    expect(hangingIndent('  a  b')).toBe(4);
  });

  test('counts the whitespace of a line that is only whitespace', () => {
    expect(hangingIndent('   ')).toBe(5);
  });
});
