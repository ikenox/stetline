import { describe, expect, test } from 'vitest';

import type { Comment } from './comments';
import { formatComment, formatReply } from './feedback';

const comment = (overrides: Partial<Comment['origin']>, body = 'Fix this'): Comment => ({
  id: 'c1',
  anchors: [],
  body,
  resolved: false,
  replies: [],
  readUpTo: 0,
  origin: {
    path: 'src/a.ts',
    oldLines: [2, 3],
    newLines: [2, 2],
    excerpt: [
      { kind: 'context', text: 'keep' },
      { kind: 'del', text: 'old' },
      { kind: 'add', text: 'new' },
    ],
    state: 'abc123',
    ...overrides,
  },
});

const markerOf = (text: string): unknown =>
  JSON.parse(/^<!-- kaiko-feedback (.*) -->$/m.exec(text)?.[1] ?? 'null');

describe('formatComment', () => {
  test('REQ-APP-COMMENT-FORMAT: names the file, the lines and the ID, then the excerpt and the comment', () => {
    expect(formatComment(comment({}))).toBe(
      [
        '<!-- kaiko-feedback {"kind":"comment","id":"c1","path":"src/a.ts","newLines":[2,2],"oldLines":[2,3],"summary":"Fix this"} -->',
        'In `src/a.ts` at line 2 (Kaiko comment c1):',
        '```diff',
        ' keep',
        '-old',
        '+new',
        '```',
        'Fix this',
      ].join('\n'),
    );
  });

  test('REQ-APP-COMMENT-FORMAT: names a range of lines, and the old side for removed lines alone', () => {
    expect(formatComment(comment({ newLines: [4, 6] }))).toContain(
      'In `src/a.ts` at lines 4-6 (Kaiko comment c1):',
    );
    expect(formatComment(comment({ newLines: null }))).toContain(
      'In `src/a.ts` at removed lines 2-3 (Kaiko comment c1):',
    );
  });
});

describe('formatReply', () => {
  test('REQ-APP-COMMENT-THREAD: names the comment it continues, quotes it and adds the reply', () => {
    expect(
      formatReply(comment({}, 'Fix this\nand that'), {
        author: 'user',
        body: 'Not like that',
        at: 0,
      }),
    ).toBe(
      [
        '<!-- kaiko-feedback {"kind":"reply","id":"c1","path":"src/a.ts","newLines":[2,2],"oldLines":[2,3],"summary":"Not like that"} -->',
        'Reply to Kaiko comment c1 in `src/a.ts` at line 2:',
        '> Fix this',
        '> and that',
        '',
        'Not like that',
      ].join('\n'),
    );
  });
});

describe('the marker', () => {
  test('REQ-APP-COMMENT-MARKER: holds the first line of what the reviewer wrote, and a removed range alone', () => {
    expect(markerOf(formatComment(comment({ newLines: null }, '\n  First line  \nmore')))).toEqual({
      kind: 'comment',
      id: 'c1',
      path: 'src/a.ts',
      newLines: null,
      oldLines: [2, 3],
      summary: 'First line',
    });
  });

  test('REQ-APP-COMMENT-MARKER: cannot be closed early by what the reviewer wrote', () => {
    const text = formatComment(comment({}, 'a --> b <!-- c'));
    const line = text.split('\n')[0] ?? '';
    expect(line.indexOf('-->')).toBe(line.length - 3);
    expect(markerOf(text)).toMatchObject({ summary: 'a --> b <!-- c' });
  });
});
