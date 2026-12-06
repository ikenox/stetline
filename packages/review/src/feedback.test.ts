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

describe('formatFeedback', () => {
  test('REQ-CORE-COMMENT-FORMAT: names the target, file, lines, excerpt, state and comment', () => {
    expect(formatFeedback({ label: 'owner/repo#1 (Title)' }, [comment({})])).toBe(
      [
        'Review comments on owner/repo#1 (Title). Please address each of them.',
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

  test('REQ-CORE-COMMENT-FORMAT: omits a side the range does not touch and names the working tree', () => {
    const text = formatFeedback({ label: 'x' }, [
      comment({ oldLines: null, state: 'snapshot:t:h' }),
    ]);
    expect(text).toContain('## 1. src/a.ts (new L2)');
    expect(text).toContain('Reviewed state: the working tree (uncommitted changes)');
  });

  test('REQ-CORE-COMMENT-BATCH: numbers several comments in one message', () => {
    const text = formatFeedback({ label: 'x' }, [
      comment({}, 'first'),
      comment({ path: 'b.ts' }, 'second'),
    ]);
    expect(text).toContain('## 1. src/a.ts');
    expect(text).toContain('## 2. b.ts');
    expect(text.indexOf('first')).toBeLessThan(text.indexOf('second'));
  });
});
