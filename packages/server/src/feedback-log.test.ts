import { describe, expect, test } from 'vitest';

import { FeedbackLog } from './feedback-log';
import type { FeedbackRead } from './feedback-log';

const texts = (read: FeedbackRead) => read.feedback.map((item) => item.text);

describe('FeedbackLog', () => {
  test('reads all the feedback in order without a cursor, and nothing more after the cursor', async () => {
    const log = new FeedbackLog();
    await log.send('a');
    await log.send('b');
    const first = log.read();
    expect(first.feedback.map((item) => item.text)).toEqual(['a', 'b']);
    expect(log.read(first.cursor).feedback).toEqual([]);
    await log.send('c');
    expect(texts(log.read(first.cursor))).toEqual(['c']);
  });

  test('each piece of feedback carries the cursor just after it', async () => {
    const log = new FeedbackLog();
    await log.send('a');
    await log.send('b');
    const [a, b] = log.read().feedback;
    expect(texts(log.read(a?.cursor))).toEqual(['b']);
    expect(b?.cursor).toBe(log.read().cursor);
  });

  test('reading takes nothing away: every reader reads all of it', async () => {
    const log = new FeedbackLog();
    await log.send('a');
    expect(texts(log.read())).toEqual(['a']);
    expect(texts(log.read())).toEqual(['a']);
  });

  test('a cursor of the empty log reads what comes after', async () => {
    const log = new FeedbackLog();
    const { cursor } = log.read();
    await log.send('a');
    expect(texts(log.read(cursor))).toEqual(['a']);
  });

  test('a cursor of another log, or not a cursor at all, reads from the start', async () => {
    const other = new FeedbackLog();
    await other.send('x');
    const log = new FeedbackLog();
    await log.send('a');
    const read = log.read();
    for (const cursor of [
      other.read().cursor,
      '',
      'nonsense',
      `${read.cursor.split('.')[0]}.9`,
      `${read.cursor.split('.')[0]}.-1`,
      `${read.cursor.split('.')[0]}.`,
    ]) {
      expect(texts(log.read(cursor))).toEqual(['a']);
    }
  });

  test('wait answers at once when there is feedback after the cursor', async () => {
    const log = new FeedbackLog();
    await log.send('a');
    expect(texts(await log.wait(undefined, 10_000))).toEqual(['a']);
  });

  test('wait answers as soon as feedback is sent', async () => {
    const log = new FeedbackLog();
    const { cursor } = log.read();
    const started = Date.now();
    const read = log.wait(cursor, 10_000);
    setTimeout(() => void log.send('b'), 50);
    expect(texts(await read)).toEqual(['b']);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test('wait answers nothing after the timeout', async () => {
    const log = new FeedbackLog();
    const { cursor } = log.read();
    expect(await log.wait(cursor, 20)).toEqual({ feedback: [], cursor });
  });

  test('wait answers nothing once the signal aborts, or at once when it has', async () => {
    const log = new FeedbackLog();
    const { cursor } = log.read();
    const controller = new AbortController();
    const read = log.wait(cursor, 10_000, controller.signal);
    controller.abort();
    expect((await read).feedback).toEqual([]);
    expect((await log.wait(cursor, 10_000, controller.signal)).feedback).toEqual([]);
  });
});
