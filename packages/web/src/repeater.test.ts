import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { createRepeater } from './repeater';
import type { Repeater } from './repeater';

/** The page, as far as the repeater sees it. */
const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
const setVisibility = (state: 'visible' | 'hidden') => {
  page.visibilityState = state;
  page.dispatchEvent(new Event('visibilitychange'));
};

let repeater: Repeater;
const run = vi.fn<() => void>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', page);
  page.visibilityState = 'visible';
  run.mockReset();
  repeater = createRepeater({ run, every: 1000, soon: 100 });
});

afterEach(() => {
  repeater.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('createRepeater', () => {
  test('runs a while after each run ended, and not while one runs', () => {
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
    repeater.started();
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
    repeater.ended();
    vi.advanceTimersByTime(999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('runs sooner when hastened, but not closer to the last run', () => {
    repeater.started();
    repeater.ended();
    vi.advanceTimersByTime(50);
    repeater.hasten();
    // Hastened again and again, it is not put off.
    vi.advanceTimersByTime(49);
    repeater.hasten();
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);

    // Hastened while one runs, the next one is due sooner; the one after is not.
    repeater.started();
    repeater.hasten();
    repeater.ended();
    vi.advanceTimersByTime(100);
    expect(run).toHaveBeenCalledTimes(2);
    repeater.started();
    repeater.ended();
    vi.advanceTimersByTime(999);
    expect(run).toHaveBeenCalledTimes(2);
  });

  test('runs nothing while the page is hidden, and soon once it is visible again', () => {
    repeater.started();
    repeater.ended();
    setVisibility('hidden');
    repeater.hasten();
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
    setVisibility('visible');
    vi.advanceTimersByTime(0);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('runs nothing once closed', () => {
    repeater.started();
    repeater.ended();
    repeater.close();
    repeater.hasten();
    setVisibility('visible');
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
  });
});
