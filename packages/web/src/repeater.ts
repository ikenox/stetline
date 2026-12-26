export type RepeaterOptions = {
  /** Runs what is repeated, calling `started` and `ended` around it. */
  readonly run: () => void;
  /** How long after a run ended the next one starts, in milliseconds. */
  readonly every: number;
  /** The same once `hasten` was called: how close to each other runs are at most. */
  readonly soon: number;
};

export type Repeater = {
  /** A run started, by the repeater or not: none is due until it ends. */
  started(): void;
  /** A run ended: the next one is due after a while. */
  ended(): void;
  /** What a run reads may have changed: the next one is due sooner. */
  hasten(): void;
  close(): void;
};

/**
 * Repeats a run for as long as the page is visible: a while after each run ended, sooner when
 * hastened. While the page is hidden nothing runs; it is hastened when it is visible again.
 */
export const createRepeater = ({ run, every, soon }: RepeaterOptions): Repeater => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When the last run ended, or undefined while one runs and before the first. */
  let endedAt: number | undefined;
  let hastened = false;
  let closed = false;

  const schedule = () => {
    clearTimeout(timer);
    if (closed || endedAt === undefined || document.visibilityState !== 'visible') {
      return;
    }
    timer = setTimeout(run, Math.max(0, endedAt + (hastened ? soon : every) - Date.now()));
  };
  const hasten = () => {
    hastened = true;
    schedule();
  };
  const onVisibility = () => {
    if (document.visibilityState === 'visible') {
      hasten();
    } else {
      clearTimeout(timer);
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    started: () => {
      clearTimeout(timer);
      endedAt = undefined;
      hastened = false;
    },
    ended: () => {
      endedAt = Date.now();
      schedule();
    },
    hasten,
    close: () => {
      closed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
};
