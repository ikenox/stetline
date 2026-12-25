import type { FeedbackSink } from '@stetline/application';

/** A message for the agent session, to be sent to it as a prompt. */
export type Feedback = { readonly text: string };

/**
 * What a read of the log answers: the feedback after the cursor read from, each with the cursor
 * just after it, so that a reader that stops halfway through can go on from there; and the cursor
 * after all of it.
 */
export type FeedbackRead = {
  readonly feedback: readonly (Feedback & { readonly cursor: string })[];
  /** The cursor to read from next: after the feedback answered. */
  readonly cursor: string;
};

/**
 * Feedback from the Web UI, in the order sent, for every reader to read from where it is. Reading
 * takes nothing away, so a reader that is not the adapter (an agent that reads by mistake) cannot
 * keep feedback from it.
 *
 * A cursor names the log and a position in it. Positions count from the start of the log, which
 * lives as long as the object, so a reader that keeps its cursor neither misses nor repeats
 * feedback, however it reconnects. A cursor of another log (an earlier MCP server's) reads from the
 * start of this one.
 */
export class FeedbackLog implements FeedbackSink {
  readonly #id = crypto.randomUUID();
  readonly #sent: Feedback[] = [];
  readonly #waiters = new Set<() => void>();

  send(text: string): Promise<void> {
    this.#sent.push({ text });
    for (const wake of [...this.#waiters]) {
      wake();
    }
    return Promise.resolve();
  }

  /** The feedback after `cursor`, at once; from the start of the log without a cursor of it. */
  read(cursor?: string): FeedbackRead {
    const from = this.#position(cursor);
    return {
      feedback: this.#sent
        .slice(from)
        .map((feedback, index) => ({ ...feedback, cursor: this.#cursor(from + index + 1) })),
      cursor: this.#cursor(this.#sent.length),
    };
  }

  /**
   * As `read`, but waits for feedback while there is none after `cursor`: answers as soon as some
   * is sent, or with none after `timeoutMs` or once `signal` aborts.
   */
  async wait(
    cursor: string | undefined,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<FeedbackRead> {
    if (this.#position(cursor) === this.#sent.length && signal?.aborted !== true) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', done);
          this.#waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        signal?.addEventListener('abort', done);
        this.#waiters.add(done);
      });
    }
    return this.read(cursor);
  }

  #cursor(position: number): string {
    return `${this.#id}.${position}`;
  }

  /** Where `cursor` points in this log: 0 when it is absent or is not a cursor of this log. */
  #position(cursor: string | undefined): number {
    const [id, position] = cursor?.split('.') ?? [];
    if (id !== this.#id || position === undefined || !/^\d+$/.test(position)) {
      return 0;
    }
    const at = Number(position);
    return at <= this.#sent.length ? at : 0;
  }
}
