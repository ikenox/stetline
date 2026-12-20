import { describe, expect, test } from 'vitest';

import { readFeed } from './feedback-feed';
import { FeedbackLog } from './feedback-log';
import type { FeedbackRead } from './feedback-log';

const FEED = 'http://127.0.0.1:1/token/feedback';

const isRead = (value: unknown): value is FeedbackRead =>
  typeof value === 'object' &&
  value !== null &&
  'cursor' in value &&
  typeof value.cursor === 'string' &&
  'feedback' in value &&
  Array.isArray(value.feedback);

/** One read of `log`'s feed with `query`, which must answer a read of the log. */
const read = async (
  log: FeedbackLog,
  query: string,
  signal = new AbortController().signal,
): Promise<FeedbackRead> => {
  const response = await readFeed(new Request(`${FEED}${query}`), log, signal);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const value: unknown = await response.json();
  if (!isRead(value)) {
    throw new Error(`not a read: ${JSON.stringify(value)}`);
  }
  return value;
};

describe('readFeed', () => {
  test('answers the feedback after the cursor, and the cursor to go on from', async () => {
    const log = new FeedbackLog();
    await log.send('a');
    const first = await read(log, '?wait=0');
    expect(first.feedback).toEqual([{ text: 'a', cursor: first.cursor }]);
    await log.send('b');
    const second = await read(log, `?after=${first.cursor}&wait=0`);
    expect(second.feedback).toEqual([{ text: 'b', cursor: second.cursor }]);
    expect(await read(log, `?after=${second.cursor}&wait=0`)).toEqual({
      feedback: [],
      cursor: second.cursor,
    });
  });

  test('waits for feedback, and answers as soon as it is sent', async () => {
    const log = new FeedbackLog();
    const { cursor } = await read(log, '?wait=0');
    const started = Date.now();
    const answer = read(log, `?after=${cursor}&wait=10`);
    setTimeout(() => void log.send('c'), 50);
    expect((await answer).feedback.map((item) => item.text)).toEqual(['c']);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test('rejects a wait that is not a number of seconds up to 55', async () => {
    const log = new FeedbackLog();
    for (const wait of ['', 'x', '-1', '56']) {
      const response = await readFeed(
        new Request(`${FEED}?wait=${wait}`),
        log,
        new AbortController().signal,
      );
      expect(response.status).toBe(400);
    }
  });

  test('answers only GET', async () => {
    const response = await readFeed(
      new Request(FEED, { method: 'POST' }),
      new FeedbackLog(),
      new AbortController().signal,
    );
    expect(response.status).toBe(405);
  });

  test('answers none at once when the signal aborts', async () => {
    const log = new FeedbackLog();
    const { cursor } = await read(log, '?wait=0');
    const closing = new AbortController();
    const started = Date.now();
    const answer = read(log, `?after=${cursor}&wait=50`, closing.signal);
    closing.abort();
    expect((await answer).feedback).toEqual([]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
