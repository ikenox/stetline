import type { Clock, FeedbackSink } from '@kaiko/application';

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
