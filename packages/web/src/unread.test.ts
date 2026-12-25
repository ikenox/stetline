import type { Comment, Reply } from '@stetline/api';
import { describe, expect, test } from 'vitest';

import { arrivals, lastAgentReplyAt } from './unread';

const thread = (id: string, replies: readonly Reply[]): Comment => ({
  id,
  body: 'b',
  resolved: false,
  pending: false,
  replies,
  unread: false,
  location: { kind: 'outdated', file: null },
  origin: { path: 'a.ts', oldLines: null, newLines: [1, 1], excerpt: [] },
});
const agent = (at: number, body = `at ${at}`): Reply => ({ author: 'agent', body, at });
const user = (at: number): Reply => ({ author: 'user', body: 'u', at });

describe('lastAgentReplyAt', () => {
  test("is the time of the agent's last reply, or 0 without one", () => {
    expect(lastAgentReplyAt(thread('1', []))).toBe(0);
    expect(lastAgentReplyAt(thread('1', [agent(2), user(3)]))).toBe(2);
  });
});

describe('arrivals', () => {
  test('REQ-WEB-COMMENT-NOTIFY: reports the replies that arrived, not those there when first seen', () => {
    const seen = new Map<string, number>();
    expect(arrivals(seen, [thread('1', [agent(1)]), thread('2', [])])).toEqual([]);
    // Seen again unchanged: nothing arrived.
    expect(arrivals(seen, [thread('1', [agent(1)]), thread('2', [])])).toEqual([]);
    // The last of several replies is reported, once per thread; the reviewer's are not.
    const replied = thread('1', [agent(1), agent(2), agent(3, 'last'), user(4)]);
    expect(arrivals(seen, [replied, thread('2', [user(5)])])).toEqual([
      { comment: replied, reply: agent(3, 'last') },
    ]);
    expect(arrivals(seen, [replied])).toEqual([]);
    // A thread first seen with the agent's replies was not replied to here.
    expect(arrivals(seen, [replied, thread('3', [agent(6)])])).toEqual([]);
  });
});
