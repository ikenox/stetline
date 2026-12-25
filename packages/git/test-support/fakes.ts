import type { Clock, FeedbackSink } from '@stetline/application';

export class RecordingFeedback implements FeedbackSink {
  readonly sent: string[] = [];

  send(text: string): Promise<void> {
    this.sent.push(text);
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
