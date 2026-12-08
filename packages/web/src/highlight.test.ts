import type { Source } from '@kaiko/api';
import { describe, expect, test } from 'vitest';

import type { Highlighted, SourceRequest } from './highlight';
import { highlight, languageOf, sameRequest, tokenize, tokensOfLine } from './highlight';

const request = (overrides: Partial<SourceRequest> = {}): SourceRequest => ({
  revision: 'a'.repeat(40),
  path: 'a.ts',
  lines: 3,
  language: 'ts',
  ...overrides,
});

describe('languageOf', () => {
  test('REQ-WEB-HIGHLIGHT: takes the language from the extension', () => {
    expect(languageOf('a.ts')).toBe('ts');
    expect(languageOf('dir/b.test.PY')).toBe('py');
    expect(languageOf('style.css')).toBe('css');
  });

  test('takes the language from the whole name of a file without an extension', () => {
    expect(languageOf('Dockerfile')).toBe('dockerfile');
    expect(languageOf('sub/Makefile')).toBe('makefile');
  });

  test('REQ-WEB-HIGHLIGHT: names no language when the name names none', () => {
    expect(languageOf('README')).toBeUndefined();
    expect(languageOf('a.unknown-extension')).toBeUndefined();
    expect(languageOf('.gitignore')).toBeUndefined();
    expect(languageOf('dir.ts/')).toBeUndefined();
    expect(languageOf('')).toBeUndefined();
    expect(languageOf('a.constructor')).toBeUndefined();
  });
});

describe('sameRequest', () => {
  test('compares every part of a request', () => {
    expect(sameRequest(request(), request())).toBe(true);
    expect(sameRequest(undefined, undefined)).toBe(true);
    expect(sameRequest(request(), undefined)).toBe(false);
    expect(sameRequest(undefined, request())).toBe(false);
    expect(sameRequest(request(), request({ revision: 'b'.repeat(40) }))).toBe(false);
    expect(sameRequest(request(), request({ path: 'b.ts' }))).toBe(false);
    expect(sameRequest(request(), request({ lines: 4 }))).toBe(false);
    expect(sameRequest(request(), request({ language: 'js' }))).toBe(false);
  });
});

describe('tokensOfLine', () => {
  const highlighted: Highlighted = {
    request: request(),
    lines: [
      [
        { content: 'const', color: '#d73a49', dark: '#f97583' },
        { content: ' a', color: undefined, dark: undefined },
      ],
      [],
    ],
  };

  test('gives the tokens of a line by its number from 1', () => {
    expect(tokensOfLine(highlighted, 1, 'const a')).toBe(highlighted.lines[0]);
    expect(tokensOfLine(highlighted, 2, '')).toBe(highlighted.lines[1]);
  });

  test('accepts a \\r that ends the displayed line', () => {
    expect(tokensOfLine(highlighted, 1, 'const a\r')).toBe(highlighted.lines[0]);
  });

  test('gives no tokens that do not spell out the displayed line', () => {
    expect(tokensOfLine(highlighted, 1, 'const b')).toBeUndefined();
    expect(tokensOfLine(highlighted, 1, 'const a\r\r')).toBeUndefined();
    expect(tokensOfLine(highlighted, 3, '')).toBeUndefined();
    expect(tokensOfLine(highlighted, 0, '')).toBeUndefined();
    expect(tokensOfLine(highlighted, null, 'const a')).toBeUndefined();
    expect(tokensOfLine(undefined, 1, 'const a')).toBeUndefined();
  });
});

describe('tokenize', () => {
  test('REQ-WEB-HIGHLIGHT: carries a construct across lines', async () => {
    const lines = await tokenize('/*\nconst inComment = 1;\n*/\nconst code = 1;', 'ts');
    expect(lines.map((line) => line.map((token) => token.content).join(''))).toEqual([
      '/*',
      'const inComment = 1;',
      '*/',
      'const code = 1;',
    ]);
    const colorOf = (line: number, content: string) =>
      lines[line]?.find((token) => token.content.includes(content))?.color;
    expect(colorOf(1, 'const')).toBe(colorOf(0, '/*'));
    expect(colorOf(3, 'const')).not.toBe(colorOf(0, '/*'));
  });

  test('colors each token for the light and the dark color scheme', async () => {
    const [line] = await tokenize('const a = 1;', 'ts');
    const keyword = line?.find((token) => token.content === 'const');
    expect(keyword?.color).toBeDefined();
    expect(keyword?.dark).toBeDefined();
    expect(keyword?.dark).not.toBe(keyword?.color);
  });
});

describe('highlight', () => {
  const reader = (source: Source) => {
    const reads: SourceRequest[] = [];
    const read = (asked: SourceRequest) => {
      reads.push(asked);
      return Promise.resolve(source);
    };
    return { read, reads };
  };

  test('highlights a source once and keeps it', async () => {
    const { read, reads } = reader({ kind: 'text', text: 'const a = 1;' });
    const asked = request({ revision: 'c'.repeat(40) });
    const first = await highlight(asked, read);
    expect(first?.request).toBe(asked);
    expect(first?.lines.map((line) => line.map((token) => token.content).join(''))).toEqual([
      'const a = 1;',
    ]);
    await expect(highlight({ ...asked }, read)).resolves.toBe(first);
    expect(reads).toHaveLength(1);
  });

  test('REQ-WEB-HIGHLIGHT: leaves a source that cannot be read whole plain', async () => {
    for (const [index, source] of (
      [{ kind: 'too-large' }, { kind: 'missing' }] as const
    ).entries()) {
      const { read } = reader(source);
      await expect(
        highlight(request({ revision: String(index).repeat(40) }), read),
      ).resolves.toBeUndefined();
    }
  });

  test('leaves a source plain when it cannot be read, and tries again later', async () => {
    const asked = request({ revision: 'e'.repeat(40) });
    let reads = 0;
    const failing = () => {
      reads++;
      return Promise.reject(new Error('the server is gone'));
    };
    await expect(highlight(asked, failing)).resolves.toBeUndefined();
    await expect(highlight(asked, failing)).resolves.toBeUndefined();
    expect(reads).toBe(2);
  });
});
