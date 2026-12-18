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

const target = (label: string, branch: string | null = 'feature') => ({
  label,
  place: { kind: 'worktree' as const, worktree: '/repo', branch },
});

describe('formatComment', () => {
  test('REQ-APP-COMMENT-FORMAT: names the comment, target, working tree, branch, file, lines, excerpt, state and comment', () => {
    expect(formatComment(target('owner/repo#1 (Title)'), comment({}))).toBe(
      [
        'Review comment c1 on owner/repo#1 (Title), in the working tree /repo (branch feature). Please address it. When you have addressed it, or to answer it, reply with the kaiko_reply tool (comment_id "c1"). Only the reviewer resolves it.',
        '',
        'Reviewed state: commit abc123',
        '',
        '<!-- kaiko-feedback {"kind":"comment","id":"c1","path":"src/a.ts","newLines":[2,2],"oldLines":[2,3],"summary":"Fix this"} -->',
        '## src/a.ts (new L2, old L2-L3)',
        '',
        '```diff',
        ' keep',
        '-old',
        '+new',
        '```',
        '',
        'Fix this',
      ].join('\n'),
    );
  });

  test('REQ-APP-COMMENT-FORMAT: names the repository and the branch of a branch target', () => {
    const text = formatComment(
      { label: 'x', place: { kind: 'branch', repository: '/repo', branch: 'origin/feature' } },
      comment({}),
    );
    expect(text).toContain('in the repository /repo (branch origin/feature)');
    expect(text).toContain('Reviewed state: commit abc123');
  });

  test('REQ-APP-COMMENT-FORMAT: omits a side the range does not touch and names the working tree', () => {
    const text = formatComment(target('x'), comment({ oldLines: null, state: 'snapshot:t:h' }));
    expect(text).toContain('## src/a.ts (new L2)');
    expect(text).toContain('Reviewed state: the working tree (uncommitted changes)');
  });

  test('REQ-APP-COMMENT-FORMAT: says when HEAD is detached', () => {
    expect(formatComment(target('x', null), comment({}))).toContain(
      'in the working tree /repo (detached HEAD)',
    );
  });
});

describe('formatReply', () => {
  test('REQ-APP-COMMENT-THREAD: names the comment it continues, quotes it and adds the reply', () => {
    expect(
      formatReply(target('x'), comment({}, 'Fix this\nand that'), {
        author: 'user',
        body: 'Not like that',
        at: 0,
      }),
    ).toBe(
      [
        'A reply to review comment c1 on x, in the working tree /repo (branch feature). When you have addressed it, or to answer it, reply with the kaiko_reply tool (comment_id "c1"). Only the reviewer resolves it.',
        '',
        '<!-- kaiko-feedback {"kind":"reply","id":"c1","path":"src/a.ts","newLines":[2,2],"oldLines":[2,3],"summary":"Not like that"} -->',
        '## src/a.ts (new L2, old L2-L3)',
        '',
        '> Fix this',
        '> and that',
        '',
        'Not like that',
      ].join('\n'),
    );
  });
});

describe('the marker', () => {
  const markerOf = (text: string): unknown =>
    JSON.parse(/^<!-- kaiko-feedback (.*) -->$/m.exec(text)?.[1] ?? 'null');

  test('REQ-APP-COMMENT-MARKER: holds the first line of what the reviewer wrote, and a removed range alone', () => {
    expect(
      markerOf(formatComment(target('x'), comment({ newLines: null }, '\n  First line  \nmore'))),
    ).toEqual({
      kind: 'comment',
      id: 'c1',
      path: 'src/a.ts',
      newLines: null,
      oldLines: [2, 3],
      summary: 'First line',
    });
  });

  test('REQ-APP-COMMENT-MARKER: cannot be closed early by what the reviewer wrote', () => {
    const text = formatComment(target('x'), comment({}, 'a --> b <!-- c'));
    const line = text.split('\n').find((part) => part.startsWith('<!-- kaiko-feedback '));
    expect(line?.indexOf('-->')).toBe((line?.length ?? 0) - 3);
    expect(markerOf(text)).toMatchObject({ summary: 'a --> b <!-- c' });
  });
});
