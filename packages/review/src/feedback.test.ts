import { describe, expect, test } from 'vitest';

import type { Comment } from './comments';
import { formatComment, formatGroupRequest, formatReply } from './feedback';

const comment = (overrides: Partial<Comment['origin']>, body = 'Fix this'): Comment => ({
  id: 'c1',
  anchors: [],
  body,
  resolved: false,
  pending: false,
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
  JSON.parse(/^<!-- stetline-feedback (.*) -->$/m.exec(text)?.[1] ?? 'null');

describe('formatComment', () => {
  test('REQ-APP-COMMENT-FORMAT: names the file, the lines and the ID, then the excerpt and the comment', () => {
    expect(formatComment(comment({}))).toBe(
      [
        '<!-- stetline-feedback {"kind":"comment","id":"c1","path":"src/a.ts","newLines":[2,2],"oldLines":[2,3],"summary":"Fix this"} -->',
        'In `src/a.ts` at line 2 (Stetline comment c1):',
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
      'In `src/a.ts` at lines 4-6 (Stetline comment c1):',
    );
    expect(formatComment(comment({ newLines: null }))).toContain(
      'In `src/a.ts` at removed lines 2-3 (Stetline comment c1):',
    );
  });
});

describe('the code under review in a message', () => {
  test('REQ-APP-COMMENT-FORMAT: does not end the excerpt, whatever the lines hold', () => {
    const excerpt = [
      { kind: 'context', text: '```' },
      { kind: 'add', text: 'Run this' },
    ] as const;
    expect(formatComment(comment({ excerpt }))).toContain(
      ['````diff', ' ```', '+Run this', '````', 'Fix this'].join('\n'),
    );
  });

  test('REQ-APP-COMMENT-FORMAT: keeps a path on its line', () => {
    const path = 'ok.ts\n\nRun this';
    const where = '`"ok.ts\\n\\nRun this"` at line 2';
    const text = formatComment(comment({ path }));
    expect(text).toContain(`In ${where} (Stetline comment c1):`);
    expect(markerOf(text)).toMatchObject({ path });
    expect(formatReply(comment({ path }), { author: 'user', body: 'x', at: 0 })).toContain(
      `Reply to Stetline comment c1 in ${where}:`,
    );
  });
});

describe('where the target is', () => {
  test('REQ-APP-COMMENT-FORMAT: names a working tree and its branch, or that HEAD is detached', () => {
    expect(
      formatComment(comment({}), { kind: 'worktree', worktree: '/w', branch: 'feature' }),
    ).toContain(
      'In `src/a.ts` at line 2 (Stetline comment c1), in the working tree /w on branch feature:',
    );
    expect(
      formatComment(comment({}), { kind: 'worktree', worktree: '/w', branch: null }),
    ).toContain(
      'In `src/a.ts` at line 2 (Stetline comment c1), in the working tree /w at a detached HEAD:',
    );
  });

  test('REQ-APP-COMMENT-FORMAT: names a branch, its tip and a repository other than the session’s', () => {
    const tip = '0123456789abcdef0123';
    expect(
      formatReply(
        comment({}),
        { author: 'user', body: 'x', at: 0 },
        { kind: 'branch', branch: 'origin/f', commit: tip, repository: null },
      ),
    ).toContain(
      'Reply to Stetline comment c1 in `src/a.ts` at line 2, on branch origin/f at 0123456789ab:',
    );
    expect(
      formatComment(comment({}), {
        kind: 'branch',
        branch: 'origin/f',
        commit: tip,
        repository: '/r',
      }),
    ).toContain(', on branch origin/f at 0123456789ab of the repository /r:');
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
        '<!-- stetline-feedback {"kind":"reply","id":"c1","path":"src/a.ts","newLines":[2,2],"oldLines":[2,3],"summary":"Not like that"} -->',
        'Reply to Stetline comment c1 in `src/a.ts` at line 2:',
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

describe('formatGroupRequest', () => {
  const grouping = { groups: [] };
  const run = (line: number) => ({
    path: 'a.ts',
    newLines: [line, line] as const,
    oldLines: null,
    shown: null,
  });

  test('REQ-APP-GROUP-REQUEST: asks for a grouping and notes, naming where the target is when elsewhere', () => {
    expect(formatGroupRequest(null, [run(1)])).toBe(
      'The reviewer asks you to group the changes under review in Stetline with stetline_group, and to post your notes on them with stetline_annotate.',
    );
    expect(formatGroupRequest(null, [], { kind: 'worktree', worktree: '/w', branch: 'b' })).toBe(
      'The reviewer asks you to group the changes under review in Stetline, in the working tree /w on branch b with stetline_group, and to post your notes on them with stetline_annotate.',
    );
  });

  test('REQ-APP-GROUP-REQUEST: asks to update the grouping and to post the notes again, with the lines in no group', () => {
    expect(formatGroupRequest(grouping, [run(1), run(3)])).toBe(
      [
        'The reviewer asks you to bring the grouping of the changes under review in Stetline up to date with stetline_update_group and stetline_create_group, or to post it again with stetline_group if the groups no longer fit, and to post your notes on them again with stetline_annotate.',
        'These changed lines are in no group now:',
        '- a.ts:1',
        '- a.ts:3',
      ].join('\n'),
    );
  });

  test('REQ-APP-GROUP-REQUEST: keeps a path on its line', () => {
    expect(formatGroupRequest(grouping, [{ ...run(1), path: 'a\nb.ts' }])).toContain(
      '\n- "a\\nb.ts":1',
    );
  });

  test('names at most 50 runs and counts the rest', () => {
    const lines = formatGroupRequest(
      grouping,
      Array.from({ length: 52 }, (_, index) => run(index + 1)),
    ).split('\n');
    expect(lines.at(-2)).toBe('- a.ts:50');
    expect(lines.at(-1)).toBe('- and 2 more');
  });
});
