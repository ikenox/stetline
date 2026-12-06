import type { Clock, FeedbackSink, Storage } from '@kaiko/core/application/ports';

/** An in-memory store that keeps values as JSON, as hosts do. */
export class MemoryStorage implements Storage {
  readonly #values = new Map<string, string>();

  get(key: string): Promise<unknown> {
    const value = this.#values.get(key);
    return Promise.resolve(value === undefined ? undefined : JSON.parse(value));
  }

  set(key: string, value: unknown): Promise<void> {
    this.#values.set(key, JSON.stringify(value));
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.#values.delete(key);
    return Promise.resolve();
  }

  keys(): Promise<string[]> {
    return Promise.resolve([...this.#values.keys()]);
  }
}

export class RecordingFeedback implements FeedbackSink {
  readonly filled: string[] = [];
  readonly submitted: string[] = [];

  fill(text: string): Promise<void> {
    this.filled.push(text);
    return Promise.resolve();
  }

  submit(text: string): Promise<void> {
    this.submitted.push(text);
    return Promise.resolve();
  }
}

export class ManualClock implements Clock {
  time = Date.UTC(2026, 10, 30);

  now(): Promise<number> {
    return Promise.resolve(this.time);
  }

  advanceDays(days: number): void {
    this.time += days * 24 * 60 * 60 * 1000;
  }
}
