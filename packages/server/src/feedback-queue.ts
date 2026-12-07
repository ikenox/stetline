import type { FeedbackSink } from '@kaiko/application';

export type Feedback = { readonly text: string; readonly mode: 'fill' | 'submit' };

/** Feedback from the Web UI, kept until an adapter or an agent takes it. */
export class FeedbackQueue implements FeedbackSink {
  #pending: Feedback[] = [];

  fill(text: string): Promise<void> {
    this.#pending.push({ text, mode: 'fill' });
    return Promise.resolve();
  }

  submit(text: string): Promise<void> {
    this.#pending.push({ text, mode: 'submit' });
    return Promise.resolve();
  }

  /** Returns the pending feedback and empties the queue. */
  take(): readonly Feedback[] {
    const taken = this.#pending;
    this.#pending = [];
    return taken;
  }
}
