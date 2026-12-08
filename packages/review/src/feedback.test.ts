import { describe, expect, test } from 'vitest';

import type { Comment } from './comments';
import { formatFeedback } from './feedback';

const comment = (overrides: Partial<Comment['origin']>, body = 'Fix this'): Comment => ({
  id: '1',
  anchors: [],
  body,
  state: 'draft',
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
  worktree: '/repo',
  branch,
});

describe('formatFeedback', () => {
  test('REQ-APP-COMMENT-FORMAT: names the target, working tree, branch, file, lines, excerpt, state and comment', () => {
    expect(formatFeedback(target('owner/repo#1 (Title)'), [comment({})])).toBe(
      [
        'Review comments on owner/repo#1 (Title), in the working tree /repo (branch feature). Please address each of them.',
        '',
        '## 1. src/a.ts (new L2, old L2-L3)',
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
      ].join('\n'),
    );
  });

  test('REQ-APP-COMMENT-FORMAT: omits a side the range does not touch and names the working tree', () => {
    const text = formatFeedback(target('x'), [comment({ oldLines: null, state: 'snapshot:t:h' })]);
    expect(text).toContain('## 1. src/a.ts (new L2)');
    expect(text).toContain('Reviewed state: the working tree (uncommitted changes)');
  });

  test('REQ-APP-COMMENT-FORMAT: says when HEAD is detached', () => {
    expect(formatFeedback(target('x', null), [comment({})])).toContain(
      'in the working tree /repo (detached HEAD)',
    );
  });

  test('REQ-APP-COMMENT-BATCH: numbers several comments in one message', () => {
    const text = formatFeedback(target('x'), [
      comment({}, 'first'),
      comment({ path: 'b.ts' }, 'second'),
    ]);
    expect(text).toContain('## 1. src/a.ts');
    expect(text).toContain('## 2. b.ts');
    expect(text.indexOf('first')).toBeLessThan(text.indexOf('second'));
  });
});
