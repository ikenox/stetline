import type { Source } from '@stetline/api';
import { describe, expect, test } from 'vitest';

import type { Highlighted, SourceRequest } from './highlight';
import { highlight, languageOf, sameRequest, tokensOfLine } from './highlight';
import { tokenize } from './tokenize';

const request = (overrides: Partial<SourceRequest> = {}): SourceRequest => ({
  blob: 'a'.repeat(40),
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
    expect(sameRequest(request(), request({ blob: 'b'.repeat(40) }))).toBe(false);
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
    const asked = request({ blob: 'c'.repeat(40) });
    const first = await highlight(asked, read, tokenize);
    expect(first?.request).toBe(asked);
    expect(first?.lines.map((line) => line.map((token) => token.content).join(''))).toEqual([
      'const a = 1;',
    ]);
    await expect(highlight({ ...asked }, read, tokenize)).resolves.toBe(first);
    expect(reads).toHaveLength(1);
  });

  test('REQ-WEB-HIGHLIGHT: leaves a source that cannot be read whole plain', async () => {
    for (const [index, source] of (
      [{ kind: 'too-large' }, { kind: 'missing' }] as const
    ).entries()) {
      const { read } = reader(source);
      await expect(
        highlight(request({ blob: String(index).repeat(40) }), read, tokenize),
      ).resolves.toBeUndefined();
    }
  });

  test('leaves a source plain when it cannot be read, and tries again later', async () => {
    const asked = request({ blob: 'e'.repeat(40) });
    let reads = 0;
    const failing = () => {
      reads++;
      return Promise.resolve(undefined);
    };
    await expect(highlight(asked, failing, tokenize)).resolves.toBeUndefined();
    await expect(highlight(asked, failing, tokenize)).resolves.toBeUndefined();
    expect(reads).toBe(2);
  });

  test('REQ-WEB-HIGHLIGHT: leaves a source that takes too long plain, and does not try it again', async () => {
    const { read, reads } = reader({ kind: 'text', text: 'const a = 1;' });
    const asked = request({ blob: 'f'.repeat(40) });
    const tooSlow = () => Promise.resolve(undefined);
    await expect(highlight(asked, read, tooSlow)).resolves.toBeUndefined();
    await expect(highlight(asked, read, tooSlow)).resolves.toBeUndefined();
    expect(reads).toHaveLength(1);
  });

  test('leaves a source plain when highlighting fails, and tries again later', async () => {
    const { read, reads } = reader({ kind: 'text', text: 'const a = 1;' });
    const asked = request({ blob: '9'.repeat(40) });
    const failing = () => Promise.reject(new Error('no grammar'));
    await expect(highlight(asked, read, failing)).resolves.toBeUndefined();
    await expect(highlight(asked, read, failing)).resolves.toBeUndefined();
    expect(reads).toHaveLength(2);
  });
});
