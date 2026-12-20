import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { startFeedbackFeed } from './feedback-feed';
import type { FeedbackFeed } from './feedback-feed';
import { FeedbackLog } from './feedback-log';
import type { FeedbackRead } from './feedback-log';

const isRead = (value: unknown): value is FeedbackRead =>
  typeof value === 'object' &&
  value !== null &&
  'cursor' in value &&
  typeof value.cursor === 'string' &&
  'feedback' in value &&
  Array.isArray(value.feedback);

/** The body of a read, which must be a read of the log. */
const readOf = async (response: Response): Promise<FeedbackRead> => {
  const value: unknown = await response.json();
  if (!isRead(value)) {
    throw new Error(`not a read: ${JSON.stringify(value)}`);
  }
  return value;
};

describe('startFeedbackFeed', () => {
  let log: FeedbackLog;
  let feed: FeedbackFeed;

  beforeEach(async () => {
    log = new FeedbackLog();
    feed = await startFeedbackFeed(log);
  });

  afterEach(async () => {
    await feed.close();
  });

  const read = async (query: string): Promise<FeedbackRead> => {
    const response = await fetch(`${feed.url}${query}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return readOf(response);
  };

  test('answers the feedback after the cursor, and the cursor to go on from', async () => {
    await log.send('a');
    const first = await read('?wait=0');
    expect(first.feedback).toEqual([{ text: 'a', cursor: first.cursor }]);
    await log.send('b');
    const second = await read(`?after=${first.cursor}&wait=0`);
    expect(second.feedback).toEqual([{ text: 'b', cursor: second.cursor }]);
    expect(await read(`?after=${second.cursor}&wait=0`)).toEqual({
      feedback: [],
      cursor: second.cursor,
    });
  });

  test('waits for feedback, and answers as soon as it is sent', async () => {
    const { cursor } = await read('?wait=0');
    const started = Date.now();
    const answer = read(`?after=${cursor}&wait=10`);
    setTimeout(() => void log.send('c'), 50);
    expect((await answer).feedback.map((item) => item.text)).toEqual(['c']);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test('rejects a wait that is not a number of seconds up to 55', async () => {
    for (const wait of ['', 'x', '-1', '56']) {
      expect((await fetch(`${feed.url}?wait=${wait}`)).status).toBe(400);
    }
  });

  test('answers only GET of the feed, under its token', async () => {
    expect((await fetch(feed.url, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${feed.url}/more?wait=0`)).status).toBe(404);
    expect((await fetch(feed.url.replace(/\/[^/]+\/feedback$/, '/wrong/feedback'))).status).toBe(
      404,
    );
  });

  test('ends the reads still waiting when it closes', async () => {
    const { cursor } = await read('?wait=0');
    const answer = fetch(`${feed.url}?after=${cursor}&wait=50`).then(readOf, () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const started = Date.now();
    await feed.close();
    await answer;
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
