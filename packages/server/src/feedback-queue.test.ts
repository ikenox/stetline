import { describe, expect, test } from 'vitest';

import { FeedbackQueue } from './feedback-queue';

describe('FeedbackQueue', () => {
  test('takes pending feedback in order and empties the queue', async () => {
    const queue = new FeedbackQueue();
    await queue.fill('a');
    await queue.submit('b');
    expect(queue.take()).toEqual([
      { text: 'a', mode: 'fill' },
      { text: 'b', mode: 'submit' },
    ]);
    expect(queue.take()).toEqual([]);
  });

  test('waitAndTake returns pending feedback at once', async () => {
    const queue = new FeedbackQueue();
    await queue.fill('a');
    expect(await queue.waitAndTake(10_000)).toEqual([{ text: 'a', mode: 'fill' }]);
  });

  test('waitAndTake returns as soon as feedback arrives', async () => {
    const queue = new FeedbackQueue();
    const started = Date.now();
    const taken = queue.waitAndTake(10_000);
    setTimeout(() => void queue.submit('b'), 50);
    expect(await taken).toEqual([{ text: 'b', mode: 'submit' }]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test('waitAndTake returns nothing after the timeout', async () => {
    const queue = new FeedbackQueue();
    expect(await queue.waitAndTake(20)).toEqual([]);
    await queue.fill('later');
    expect(queue.take()).toEqual([{ text: 'later', mode: 'fill' }]);
  });
});
