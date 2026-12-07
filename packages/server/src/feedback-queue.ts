import type { FeedbackSink } from '@kaiko/application';

export type Feedback = { readonly text: string; readonly mode: 'fill' | 'submit' };

/** Feedback from the Web UI, kept until an adapter or an agent takes it. */
export class FeedbackQueue implements FeedbackSink {
  #pending: Feedback[] = [];
  #waiters: (() => void)[] = [];

  fill(text: string): Promise<void> {
    this.#push({ text, mode: 'fill' });
    return Promise.resolve();
  }

  submit(text: string): Promise<void> {
    this.#push({ text, mode: 'submit' });
    return Promise.resolve();
  }

  /** Returns the pending feedback and empties the queue. */
  take(): readonly Feedback[] {
    const taken = this.#pending;
    this.#pending = [];
    return taken;
  }

  /**
   * Waits until feedback is pending, then takes it; gives up after `timeoutMs` and returns
   * nothing. Lets an adapter receive feedback as soon as it is sent without polling.
   */
  async waitAndTake(timeoutMs: number): Promise<readonly Feedback[]> {
    if (this.#pending.length === 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, timeoutMs);
        const waiters = this.#waiters;
        function done() {
          clearTimeout(timer);
          const index = waiters.indexOf(done);
          if (index !== -1) {
            waiters.splice(index, 1);
          }
          resolve();
        }
        waiters.push(done);
      });
    }
    return this.take();
  }

  #push(feedback: Feedback): void {
    this.#pending.push(feedback);
    for (const wake of [...this.#waiters]) {
      wake();
    }
  }
}
