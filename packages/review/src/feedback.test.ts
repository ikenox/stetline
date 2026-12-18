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
        'Review comment c1 on owner/repo#1 (Title), in the working tree /repo (branch feature). Please address it.',
        '',
        '## src/a.ts (new L2, old L2-L3)',
        '',
        'Reviewed state: commit abc123',
        '',
        '```diff',
        ' keep',
        '-old',
        '+new',
        '```',
        '',
        'Fix this',
        '',
        'When you have addressed it, or to answer it, reply with the kaiko_reply tool (comment_id "c1"). Only the reviewer resolves it.',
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
        'A reply to review comment c1 on x, in the working tree /repo (branch feature).',
        '',
        '## src/a.ts (new L2, old L2-L3)',
        '',
        '> Fix this',
        '> and that',
        '',
        'Not like that',
        '',
        'When you have addressed it, or to answer it, reply with the kaiko_reply tool (comment_id "c1"). Only the reviewer resolves it.',
      ].join('\n'),
    );
  });
});
