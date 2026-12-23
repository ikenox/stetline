import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { TokenizeWorker, WorkerReply, WorkerRequest } from './tokenize-in-worker';
import { createWorkerTokenizer } from './tokenize-in-worker';

/** Workers that answer only when told to. */
const fakeWorkers = () => {
  const started: {
    readonly worker: TokenizeWorker;
    readonly asked: string[];
    terminated: boolean;
  }[] = [];
  const start = (): TokenizeWorker => {
    const worker: TokenizeWorker = {
      onmessage: null,
      onerror: null,
      postMessage: (request: WorkerRequest) => {
        entry.asked.push(request.text);
      },
      terminate: () => {
        entry.terminated = true;
      },
    };
    const entry = { worker, asked: [] as string[], terminated: false };
    started.push(entry);
    return worker;
  };
  const reply = (index: number, data: WorkerReply) =>
    started[index]?.worker.onmessage?.(new MessageEvent('message', { data }));
  return { started, start, reply };
};

const settle = () => vi.advanceTimersByTimeAsync(0);
const done = (content: string): WorkerReply => ({
  kind: 'done',
  lines: [[{ content, color: undefined, dark: undefined }]],
});

describe('createWorkerTokenizer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('highlights one text at a time, in order, in one worker', async () => {
    const { started, start, reply } = fakeWorkers();
    const tokenize = createWorkerTokenizer(start, 100);
    const first = tokenize('a', 'ts');
    const second = tokenize('b', 'ts');
    await settle();
    expect(started[0]?.asked).toEqual(['a']);
    reply(0, done('a'));
    await expect(first).resolves.toEqual([[{ content: 'a', color: undefined, dark: undefined }]]);
    await settle();
    expect(started[0]?.asked).toEqual(['a', 'b']);
    reply(0, done('b'));
    await expect(second).resolves.toEqual([[{ content: 'b', color: undefined, dark: undefined }]]);
    expect(started).toHaveLength(1);
  });

  test('REQ-WEB-HIGHLIGHT: gives up a text over the limit, and highlights the next in a new worker', async () => {
    const { started, start, reply } = fakeWorkers();
    const tokenize = createWorkerTokenizer(start, 100);
    const slow = tokenize('slow', 'ts');
    const next = tokenize('next', 'ts');
    await vi.advanceTimersByTimeAsync(99);
    expect(started[0]?.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(slow).resolves.toBeUndefined();
    expect(started[0]?.terminated).toBe(true);
    // The time spent waiting for the slow one does not count.
    await vi.advanceTimersByTimeAsync(99);
    expect(started[1]?.asked).toEqual(['next']);
    reply(1, done('next'));
    await expect(next).resolves.toBeDefined();
  });

  test('rejects when highlighting fails, and keeps the worker', async () => {
    const { started, start, reply } = fakeWorkers();
    const tokenize = createWorkerTokenizer(start, 100);
    const failed = expect(tokenize('a', 'ts')).rejects.toThrow('no grammar');
    const next = tokenize('b', 'ts');
    await settle();
    reply(0, { kind: 'failed', reason: 'no grammar' });
    await failed;
    await settle();
    reply(0, done('b'));
    await expect(next).resolves.toBeDefined();
    expect(started).toHaveLength(1);
  });

  test('rejects when the worker breaks, and starts another for the next text', async () => {
    const { started, start, reply } = fakeWorkers();
    const tokenize = createWorkerTokenizer(start, 100);
    const failed = expect(tokenize('a', 'ts')).rejects.toThrow('did not load');
    await settle();
    started[0]?.worker.onerror?.(new ErrorEvent('error', { message: 'did not load' }));
    await failed;
    expect(started[0]?.terminated).toBe(true);
    const next = tokenize('b', 'ts');
    await settle();
    reply(1, done('b'));
    await expect(next).resolves.toBeDefined();
  });
});
